#!/usr/bin/env python3
"""本地语音合成的推理入口，由 voice.ts 调用，运行在 VOICE_HOME/.venv 里。

负责：加载 mlx-audio 模型、按模型传参、长文本分句生成后拼接、写出 wav。
"""
import argparse
import atexit
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

import numpy as np
from mlx_audio.audio_io import write as audio_write
from mlx_audio.tts import load

SENTENCE_RE = re.compile(r"[^。！？!?；;\n]+[。！？!?；;\n]?", re.S)

_TEMP_FILES = []


def _cleanup_temp_files():
    for p in _TEMP_FILES:
        try:
            os.remove(p)
        except OSError:
            pass


atexit.register(_cleanup_temp_files)


def prepare_ref_for_qwen(ref: str) -> str:
    """Qwen3-TTS 对参考音音量敏感：响度归一化到 -20 dB，转 24kHz 单声道。
    不能截短音频：参考音频要和 ref_text 逐字对应，截了会音文不一致。"""
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        return ref
    fd, out = tempfile.mkstemp(prefix="voice-ref-", suffix=".wav")
    os.close(fd)
    cmd = [
        ffmpeg, "-y", "-hide_banner", "-loglevel", "error", "-i", ref,
        "-af", "loudnorm=I=-20:TP=-1.5:LRA=11",
        "-ar", "24000", "-ac", "1", "-c:a", "pcm_s16le", out,
    ]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True)
    except OSError:
        r = None
    if r is None or r.returncode != 0 or not os.path.getsize(out):
        try:
            os.remove(out)
        except OSError:
            pass
        return ref
    _TEMP_FILES.append(out)
    return out


def split_chunks(text: str, limit: int):
    text = text.strip()
    if limit <= 0 or len(text) <= limit:
        return [text]
    sentences = [s.strip() for s in SENTENCE_RE.findall(text) if s.strip()]
    chunks, cur = [], ""
    for s in sentences:
        if cur and len(cur) + len(s) > limit:
            chunks.append(cur)
            cur = s
        else:
            cur += s
    if cur:
        chunks.append(cur)
    return chunks or [text]


def build_kwargs(model_id: str, args):
    m = model_id.lower()
    kw = {}
    if "zonos3" in m:
        if args.voice:
            kw["voice"] = args.voice
        if args.ref:
            kw["ref_audio"] = args.ref
        if args.max_tokens:
            kw["max_tokens"] = args.max_tokens
    elif "qwen" in m:
        if not args.ref:
            raise ValueError("qwen 模型只支持克隆，需要 --ref 参考音频")
        if not args.ref_text:
            raise ValueError("qwen 模型需要 --ref-text（参考音频的逐字稿）")
        kw["ref_audio"] = prepare_ref_for_qwen(args.ref)
        kw["ref_text"] = args.ref_text
        if args.max_tokens:
            kw["max_tokens"] = args.max_tokens
    elif "voxcpm" in m:
        if args.ref:
            kw["ref_audio"] = args.ref
        if args.instruct:
            kw["instruct"] = args.instruct
        if args.timesteps:
            kw["inference_timesteps"] = args.timesteps
        if args.max_tokens:
            kw["max_tokens"] = args.max_tokens
    else:
        raise ValueError(f"不认识的模型：{model_id}")
    return kw


def fail(message: str, code: int = 1):
    print(f"错误：{message}", file=sys.stderr)
    sys.exit(code)


def main():
    ap = argparse.ArgumentParser(description="mlx-audio 本地语音合成")
    ap.add_argument("--model", required=True, help="Hugging Face 模型 id")
    ap.add_argument("--text", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--ref", help="参考音频路径（克隆用）")
    ap.add_argument("--ref-text", help="参考音频的逐字稿（qwen 克隆必填）")
    ap.add_argument("--voice", help="内置音色名（仅 zonos）")
    ap.add_argument("--instruct", help="风格或音色描述（仅 voxcpm）")
    ap.add_argument("--timesteps", type=int, help="扩散步数（仅 voxcpm，默认 10）")
    ap.add_argument("--max-tokens", type=int)
    ap.add_argument("--chunk-chars", type=int, default=120, help="超过该字数按句切分后拼接，0 表示不切")
    ap.add_argument("--json", action="store_true", help="以 JSON 输出结果")
    args = ap.parse_args()

    chunks = split_chunks(args.text, args.chunk_chars)
    try:
        kwargs = build_kwargs(args.model, args)
    except ValueError as e:
        fail(str(e))

    t0 = time.time()
    try:
        model = load(args.model)
    except Exception as e:  # noqa: BLE001
        msg = str(e)
        if "SSL" in msg or "ConnectError" in msg or "LocalEntryNotFound" in msg:
            fail("下载或连接模型仓库失败（网络或代理问题）。重试一次，或设置 HF_ENDPOINT=https://hf-mirror.com 后再试。")
        fail(f"加载模型失败：{type(e).__name__}: {msg}")
    load_sec = time.time() - t0

    t1 = time.time()
    pieces, sample_rate, failed = [], None, None
    for i, chunk in enumerate(chunks, 1):
        if len(chunks) > 1:
            print(f"[{i}/{len(chunks)}] {chunk[:30]}{'…' if len(chunk) > 30 else ''}", file=sys.stderr, flush=True)
        try:
            res = next(model.generate(chunk, **kwargs))
        except Exception as e:  # noqa: BLE001
            failed = f"第 {i} 段生成失败：{type(e).__name__}: {e}"
            break
        sample_rate = res.sample_rate
        pieces.append(np.asarray(res.audio, dtype=np.float32).reshape(-1))
    if failed:
        fail(failed)
    gen_sec = time.time() - t1

    if len(pieces) == 1:
        audio = pieces[0]
    else:
        gap = np.zeros(int(sample_rate * 0.25), dtype=np.float32)
        merged = []
        for idx, piece in enumerate(pieces):
            if idx:
                merged.append(gap)
            merged.append(piece)
        audio = np.concatenate(merged)

    try:
        audio_write(args.out, audio, sample_rate)
    except Exception as e:  # noqa: BLE001
        fail(f"写入音频失败：{type(e).__name__}: {e}")

    duration = len(audio) / sample_rate
    result = {
        "model": args.model,
        "out": args.out,
        "sampleRate": sample_rate,
        "durationSec": round(duration, 2),
        "loadSec": round(load_sec, 1),
        "genSec": round(gen_sec, 1),
        "rtf": round(gen_sec / duration, 2) if duration else None,
        "chunks": len(pieces),
    }
    if args.json:
        print(json.dumps(result, ensure_ascii=False))
    else:
        print(f"模型: {args.model}")
        print(f"生成: {result['genSec']}s，音频: {result['durationSec']}s，RTF {result['rtf']}，采样率 {sample_rate}Hz，分 {len(pieces)} 段")
        print(f"输出: {args.out}")


if __name__ == "__main__":
    main()
