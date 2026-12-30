#!/usr/bin/env python3
"""参考音频与合成音频共用的声学清理与质量检测模块（供 studio.ts 与 tts.py 调用）。

CLI 用法：
  python audio_qc.py clean --in raw.wav --out clean.wav [--hp 85] [--peak-db -3.0]
  python audio_qc.py inspect --in sample.wav
"""
import argparse
import json
import sys
import wave
import numpy as np
from scipy.signal import butter, sosfiltfilt


def read_wav_mono(path: str):
    with wave.open(path, "rb") as w:
        sr = w.getframerate()
        ch = w.getnchannels()
        sw = w.getsampwidth()
        raw = w.readframes(w.getnframes())
    if sw == 2:
        x = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    elif sw == 4:
        x = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648.0
    else:
        raise ValueError(f"Unsupported sample width: {sw}")
    if ch > 1:
        x = x.reshape(-1, ch).mean(axis=1)
    return x, sr


def write_wav_mono(path: str, x: np.ndarray, sr: int):
    pcm = np.clip(x * 32767.0, -32768, 32767).astype(np.int16)
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sr)
        w.writeframes(pcm.tobytes())


def highpass(x: np.ndarray, sr: int, cutoff: float = 85.0) -> np.ndarray:
    if cutoff <= 0 or len(x) < 32:
        return x.astype(np.float32)
    sos = butter(2, cutoff / (sr / 2.0), btype="high", output="sos")
    return sosfiltfilt(sos, x).astype(np.float32)


def trim_main_speech(
    x: np.ndarray,
    sr: int,
    lead_pad_s: float = 0.12,
    tail_pad_s: float = 0.22,
    island_gap_s: float = 0.55,
    island_max_s: float = 0.45,
):
    """裁掉头尾纯静音，并剔除被 >island_gap_s 静音隔开的孤立短杂音（如按键声/磕碰/提示音）。"""
    fl = max(1, int(sr * 0.02))
    nfr = len(x) // fl
    if nfr < 4:
        return x.copy(), 0.0, 0.0

    frms = np.sqrt(np.mean(x[: nfr * fl].reshape(nfr, fl) ** 2, axis=1) + 1e-12)
    nz = frms[frms > 1e-4]
    if len(nz) == 0:
        return x.copy(), 0.0, 0.0
    speech_ref = float(np.percentile(nz, 88))
    thr = max(0.0015, min(0.008, speech_ref * 0.08))
    active = frms > thr
    if not np.any(active):
        return x.copy(), 0.0, 0.0

    # 将间隔 <= 0.20s 的有声帧合并为片段（runs）
    idx = np.where(active)[0]
    runs = []
    s = e = int(idx[0])
    merge_gap = int(0.20 / 0.02)
    for k in idx[1:]:
        k = int(k)
        if k - e <= merge_gap:
            e = k
        else:
            runs.append([s, e])
            s = e = k
    runs.append([s, e])

    # 剔除头尾的孤立短噪声脉冲（如鼠标点击、磕碰、短提示音）
    gap_frames = int(island_gap_s / 0.02)
    max_island_frames = int(island_max_s / 0.02)
    while len(runs) > 1 and (runs[0][1] - runs[0][0] + 1) <= max_island_frames and (runs[1][0] - runs[0][1]) >= gap_frames:
        runs.pop(0)
    while len(runs) > 1 and (runs[-1][1] - runs[-1][0] + 1) <= max_island_frames and (runs[-1][0] - runs[-2][1]) >= gap_frames:
        runs.pop()

    i0 = max(0, int(runs[0][0] * fl - lead_pad_s * sr))
    i1 = min(len(x), int((runs[-1][1] + 1) * fl + tail_pad_s * sr))
    y = x[i0:i1].copy()

    # 平滑淡入淡出
    fi = min(int(0.025 * sr), len(y) // 8)
    fo = min(int(0.060 * sr), len(y) // 8)
    if fi > 1:
        y[:fi] *= np.linspace(0.0, 1.0, fi, dtype=np.float32)
    if fo > 1:
        y[-fo:] *= np.linspace(1.0, 0.0, fo, dtype=np.float32)
    return y, i0 / sr, (len(x) - i1) / sr


def trim_chunk_edges(x: np.ndarray, sr: int, pad_s: float = 0.045) -> np.ndarray:
    """合成小块边缘轻裁（保留 45ms 自然气口），防止误吃清辅音。"""
    fl = max(1, int(sr * 0.02))
    nfr = len(x) // fl
    if nfr < 4:
        return x.copy()
    frms = np.sqrt(np.mean(x[: nfr * fl].reshape(nfr, fl) ** 2, axis=1) + 1e-12)
    rms_all = float(np.sqrt(np.mean(x ** 2) + 1e-12))
    thr = max(0.0012, min(0.005, rms_all * 0.06))
    active = np.where(frms > thr)[0]
    if len(active) == 0:
        return x.copy()
    i0 = max(0, int(active[0] * fl - pad_s * sr))
    i1 = min(len(x), int((active[-1] + 1) * fl + pad_s * sr))
    y = x[i0:i1].copy()
    fd = min(int(0.012 * sr), len(y) // 4)
    if fd > 1:
        y[:fd] *= np.linspace(0.0, 1.0, fd, dtype=np.float32)
        y[-fd:] *= np.linspace(1.0, 0.0, fd, dtype=np.float32)
    return y


def normalize_peak(x: np.ndarray, target_pk_db: float = -3.0) -> np.ndarray:
    pk = float(np.max(np.abs(x)))
    if pk < 1e-6:
        return x.astype(np.float32)
    target = 10.0 ** (target_pk_db / 20.0)
    return np.clip(x * (target / pk), -1.0, 1.0).astype(np.float32)


def normalize_active_rms(x: np.ndarray, target_rms: float = 0.11, max_peak: float = 0.78) -> np.ndarray:
    mask = np.abs(x) > 0.008
    if not np.any(mask):
        return x.astype(np.float32)
    rms = float(np.sqrt(np.mean(x[mask] ** 2) + 1e-12))
    y = x * (target_rms / max(rms, 1e-4))
    pk = float(np.max(np.abs(y)))
    if pk > max_peak:
        y = y * (max_peak / pk)
    return y.astype(np.float32)


def analyze_metrics(x: np.ndarray, sr: int, raw_x: np.ndarray | None = None):
    """计算完整声学体检指标；若传 raw_x，hum55 与 rawPkDb 取自滤波前原始信号。"""
    src_raw = raw_x if raw_x is not None else x
    dur = float(len(x) / sr)
    raw_pk_db = float(20.0 * np.log10(np.max(np.abs(src_raw)) + 1e-12))
    rms_db = float(20.0 * np.log10(np.sqrt(np.mean(x ** 2) + 1e-12)))

    fl = max(1, int(sr * 0.025))
    hl = max(1, int(sr * 0.010))
    if len(x) < fl + hl:
        return {"dur": round(dur, 2), "rmsDb": round(rms_db, 1), "pkDb": round(raw_pk_db, 1), "snrDb": 0.0}

    nfr = (len(x) - fl) // hl
    frames = np.lib.stride_tricks.sliding_window_view(x, fl)[::hl][:nfr]
    frms = np.sqrt(np.mean(frames ** 2, axis=1) + 1e-12)
    noise_floor = float(np.percentile(frms, 10))
    speech_p90 = float(np.percentile(frms, 90))
    snr_db = float(20.0 * np.log10((speech_p90 + 1e-12) / (noise_floor + 1e-12)))

    # 原始信号低频轰鸣占比（48-62Hz）
    sr_spec = np.abs(np.fft.rfft(src_raw * np.hanning(len(src_raw)))) ** 2
    sr_freqs = np.fft.rfftfreq(len(src_raw), 1.0 / sr)
    hum55_pct = float(100.0 * np.sum(sr_spec[(sr_freqs >= 48) & (sr_freqs <= 62)]) / (np.sum(sr_spec) + 1e-15))

    # 滤波后频段占比
    spec = np.abs(np.fft.rfft(x * np.hanning(len(x)))) ** 2
    freqs = np.fft.rfftfreq(len(x), 1.0 / sr)
    tot = float(np.sum(spec) + 1e-15)
    e880_pct = float(100.0 * np.sum(spec[(freqs >= 850) & (freqs <= 910)]) / tot)
    hi4k_pct = float(100.0 * np.sum(spec[freqs >= 4000]) / tot)

    # 静帧窄带纯音检测（抓电子嘟声/提示音）
    win = np.hanning(fl)
    fspec = np.abs(np.fft.rfft(frames * win, axis=1)) ** 2
    ff = np.fft.rfftfreq(fl, 1.0 / sr)
    q = frms <= np.percentile(frms, 25)
    q880_pct = 0.0
    tonal_ratio = 0.0
    tonal_hz = 0.0
    if np.any(q):
        qtot = np.sum(fspec[q], axis=1) + 1e-15
        q880_pct = float(100.0 * np.mean(np.sum(fspec[q][:, (ff >= 840) & (ff <= 900)], axis=1) / qtot))
        qmed = np.median(fspec[q], axis=0)
        mask = ff >= 200
        qf, qs = ff[mask], qmed[mask]
        if len(qs) > 16:
            pad = 8
            padded = np.pad(qs, pad, mode="edge")
            baseline = np.array([np.median(padded[i : i + 2 * pad + 1]) for i in range(len(qs))]) + 1e-15
            ratios = qs / baseline
            ti = int(np.argmax(ratios))
            tonal_ratio = float(ratios[ti])
            tonal_hz = float(qf[ti])

    # 前后半段音量跳变
    half = len(x) // 2
    r1 = float(np.sqrt(np.mean(x[:half] ** 2) + 1e-12))
    r2 = float(np.sqrt(np.mean(x[half:] ** 2) + 1e-12))
    drift_db = float(abs(20.0 * np.log10((r2 + 1e-9) / (r1 + 1e-9))))

    return {
        "dur": round(dur, 2),
        "rmsDb": round(rms_db, 1),
        "pkDb": round(raw_pk_db, 1),
        "snrDb": round(snr_db, 1),
        "hum55Pct": round(hum55_pct, 2),
        "e880Pct": round(e880_pct, 2),
        "q880Pct": round(q880_pct, 1),
        "hi4kPct": round(hi4k_pct, 1),
        "driftDb": round(drift_db, 1),
        "tonalRatio": round(tonal_ratio, 1),
        "tonalHz": round(tonal_hz, 0),
    }


def sample_warnings(m: dict, is_raw_check: bool = False) -> list[str]:
    w = []
    if m.get("snrDb", 99) < 22:
        w.append(f"信噪比偏低（{m['snrDb']} dB），环境底噪或杂音较明显，建议安静环境重录")
    if is_raw_check and m.get("hum55Pct", 0) >= 2.0:
        w.append(f"原始录音含低频轰鸣（55 Hz 占 {m['hum55Pct']}%），已自动高通滤除")
    elif not is_raw_check and m.get("hum55Pct", 0) >= 2.0:
        w.append(f"含低频轰鸣（55 Hz 占 {m['hum55Pct']}%），建议检查麦克风或电源干扰")
    if m.get("q880Pct", 0) >= 12.0 or m.get("e880Pct", 0) >= 8.0:
        w.append(f"疑似混有 880 Hz 电子提示音或蜂鸣（静帧占 {m['q880Pct']}%），克隆会带进底噪")
    elif m.get("tonalRatio", 0) >= 60.0 and m.get("tonalHz", 0) >= 400:
        w.append(f"静帧检测到明显窄带纯音（约 {int(m['tonalHz'])} Hz），疑似提示音或啸叫")
    if m.get("hi4kPct", 0) >= 25.0:
        w.append(f"高频占比偏高（4 kHz+ 占 {m['hi4kPct']}%），可能存在嘶嘶白噪")
    return w


def score_tts_chunk(raw_x: np.ndarray, sr: int, char_len: int):
    """合成单块声学门禁，返回 (passed, score, metrics, cleaned_x)。"""
    hp = highpass(raw_x, sr, 85.0)
    m = analyze_metrics(hp, sr, raw_x=raw_x)
    # 估算纯语速（忽略标点空白）
    spc = m["dur"] / max(1, char_len)
    m["spc"] = round(spc, 2)
    passed = (
        m["pkDb"] <= -0.8
        and m["snrDb"] >= 23.0
        and m["hum55Pct"] < 2.0
        and m["e880Pct"] < 8.0
        and m["q880Pct"] < 12.0
        and m["hi4kPct"] < 25.0
        and m["driftDb"] < 7.0
        and 0.12 <= spc <= 0.42
    )
    score = (
        min(m["snrDb"], 40.0)
        - max(0.0, m["pkDb"] + 2.0) * 8.0
        - m["hum55Pct"] * 4.0
        - m["q880Pct"] * 1.5
        - max(0.0, m["hi4kPct"] - 12.0) * 1.0
        - max(0.0, m["driftDb"] - 4.0) * 2.0
    )
    return passed, score, m, hp


def main():
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_clean = sub.add_parser("clean")
    p_clean.add_argument("--in", dest="inp", required=True)
    p_clean.add_argument("--out", required=True)
    p_clean.add_argument("--hp", type=float, default=85.0)
    p_clean.add_argument("--peak-db", type=float, default=-3.0)

    p_insp = sub.add_parser("inspect")
    p_insp.add_argument("--in", dest="inp", required=True)

    args = ap.parse_args()
    if args.cmd == "clean":
        raw_x, sr = read_wav_mono(args.inp)
        hp = highpass(raw_x, sr, args.hp)
        trimmed, cut_lead, cut_trail = trim_main_speech(hp, sr)
        normed = normalize_peak(trimmed, target_pk_db=args.peak_db)
        write_wav_mono(args.out, normed, sr)
        # 原始 hum55 + 清理后其它指标
        raw_m = analyze_metrics(hp, sr, raw_x=raw_x)
        clean_m = analyze_metrics(normed, sr, raw_x=normed)
        warns = []
        if raw_m["hum55Pct"] >= 2.0:
            warns.append(f"原始录音含低频轰鸣（55 Hz 占 {raw_m['hum55Pct']}%），已自动 85 Hz 高通滤除")
        warns.extend(sample_warnings(clean_m, is_raw_check=False))
        # 移除重复的 hum55 警告（若清理后已消失）
        res = {
            "inDur": round(len(raw_x) / sr, 2),
            "outDur": round(len(normed) / sr, 2),
            "cutLeadSec": round(cut_lead, 2),
            "cutTrailSec": round(cut_trail, 2),
            "sampleRate": sr,
            "metrics": clean_m,
            "rawHum55Pct": raw_m["hum55Pct"],
            "warnings": warns,
        }
        print(json.dumps(res, ensure_ascii=False))
    elif args.cmd == "inspect":
        x, sr = read_wav_mono(args.inp)
        m = analyze_metrics(x, sr, raw_x=x)
        print(json.dumps({"metrics": m, "warnings": sample_warnings(m, is_raw_check=False)}, ensure_ascii=False))


if __name__ == "__main__":
    main()
