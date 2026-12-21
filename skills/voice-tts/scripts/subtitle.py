#!/usr/bin/env python3
"""音频转字幕：用 Whisper 识别语音并按时间轴切成字幕条，输出 srt / vtt / txt / json。

由 voice.ts 的 subtitle 命令调用，运行在 VOICE_HOME/.venv 里。
"""
import argparse
import json
import os
import re
import sys
import time

from mlx_audio.stt.utils import load_model

SENTENCE_END = "。！？!?；;…"
PAUSE_BREAK = 0.6  # 词间停顿超过该秒数就另起一条
MIN_CUE_DUR = 0.8  # 单条字幕最短显示时间


def fail(message: str, code: int = 1):
    print(f"错误：{message}", file=sys.stderr)
    sys.exit(code)


def is_cjk(ch: str) -> bool:
    return "\u4e00" <= ch <= "\u9fff" or "\u3040" <= ch <= "\u30ff" or "\uac00" <= ch <= "\ud7af"


def visible_len(text: str) -> int:
    return len(re.sub(r"\s+", "", text))


def normalize_punct(text: str, lang: str) -> str:
    """中文/日文字幕把半角逗号问号等换成全角，更符合观看习惯。"""
    if not (lang.startswith("zh") or lang.startswith("ja")):
        return text
    table = {",": "，", "?": "？", "!": "！", ";": "；", ":": "："}
    out = []
    for i, ch in enumerate(text):
        if ch in table:
            prev = text[i - 1] if i > 0 else ""
            nxt = text[i + 1] if i + 1 < len(text) else ""
            # 数字里的 3,000 或 10:30 不动
            if ch in ",:" and prev.isdigit() and nxt.isdigit():
                out.append(ch)
            else:
                out.append(table[ch])
        else:
            out.append(ch)
    return "".join(out)


def join_words(words):
    text = ""
    for w in words:
        part = w["word"]
        if not text:
            text = part.lstrip() if part.strip() else ""
            continue
        prev_ch = text[-1]
        cur_ch = part.lstrip()[:1]
        if part.startswith(" "):
            text += part
        elif prev_ch.isascii() and prev_ch.isalnum() and cur_ch.isascii() and cur_ch.isalnum():
            text += " " + part
        else:
            text += part
    return text.strip()


def word_units(segments):
    """把模型输出的分段展开成词序列；没有词时间戳的分段退化为整段一条。"""
    units = []
    for seg in segments or []:
        words = seg.get("words")
        if words:
            for w in words:
                word = (w.get("word") or "").strip()
                if not word:
                    continue
                units.append({"word": word, "start": float(w["start"]), "end": float(w["end"])})
        else:
            text = (seg.get("text") or "").strip()
            if text and seg.get("start") is not None and seg.get("end") is not None:
                units.append({"word": text, "start": float(seg["start"]), "end": float(seg["end"])})
    units.sort(key=lambda u: (u["start"], u["end"]))
    return units


def split_sentences(units):
    """先按句末标点和停顿切成句子，句子内部再按长度均分。"""
    runs = []
    cur = []
    for u in units:
        if cur:
            gap = u["start"] - cur[-1]["end"]
            if gap > PAUSE_BREAK:
                runs.append(cur)
                cur = []
        cur.append(u)
        word = u["word"]
        end_sentence = (word and word[-1] in SENTENCE_END) or (
            word.endswith(".") and not re.search(r"\d\.$", word)
        )
        if end_sentence:
            runs.append(cur)
            cur = []
    if cur:
        runs.append(cur)
    return runs


def split_long_run(run, max_chars: int, max_duration: float):
    total_chars = visible_len(join_words(run))
    span = run[-1]["end"] - run[0]["start"]
    parts = max(1, -(-total_chars // max_chars), -(-int(span * 1000) // int(max_duration * 1000)))
    if parts == 1:
        return [run]
    target = total_chars / parts
    chunks = []
    cur = []
    for u in run:
        if cur:
            cand_len = visible_len(join_words(cur + [u]))
            cur_len = visible_len(join_words(cur))
            if cand_len > max_chars or (cur_len >= target and len(chunks) < parts - 1):
                chunks.append(cur)
                cur = []
        cur.append(u)
    if cur:
        chunks.append(cur)
    return chunks


def split_cues(units, max_chars: int, max_duration: float):
    cues = []
    for run in split_sentences(units):
        cues.extend(split_long_run(run, max_chars, max_duration))
    return cues


def finalize_cues(raw_cues, lang: str):
    cues = []
    for i, words in enumerate(raw_cues):
        text = normalize_punct(join_words(words), lang)
        if not text.strip():
            continue
        start = max(0.0, words[0]["start"])
        end = max(words[-1]["end"], start + 0.05)
        cues.append({"start": start, "end": end, "text": text})
    # 时间修正：不重叠、最短显示时间、尽量不留空隙给下一条压住
    for i, c in enumerate(cues):
        if i > 0:
            prev = cues[i - 1]
            if c["start"] < prev["end"]:
                c["start"] = prev["end"]
            if c["end"] <= c["start"]:
                c["end"] = c["start"] + 0.3
        if c["end"] - c["start"] < MIN_CUE_DUR:
            limit = cues[i + 1]["start"] if i + 1 < len(cues) else c["start"] + MIN_CUE_DUR
            c["end"] = max(c["end"], min(c["start"] + MIN_CUE_DUR, max(limit, c["start"] + 0.3)))
    # 去掉时间修正后可能产生的完全重复或空条
    result = []
    for c in cues:
        if result and c["start"] >= c["end"]:
            continue
        result.append(c)
    return result


def fmt_ts(sec: float, decimal: str) -> str:
    ms = int(round(max(0.0, sec) * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1_000)
    return f"{h:02d}:{m:02d}:{s:02d}{decimal}{ms:03d}"


def write_srt(path: str, cues):
    with open(path, "w", encoding="utf-8") as f:
        for i, c in enumerate(cues, 1):
            f.write(f"{i}\n{fmt_ts(c['start'], ',')} --> {fmt_ts(c['end'], ',')}\n{c['text']}\n\n")


def write_vtt(path: str, cues):
    with open(path, "w", encoding="utf-8") as f:
        f.write("WEBVTT\n\n")
        for i, c in enumerate(cues, 1):
            f.write(f"{i}\n{fmt_ts(c['start'], '.')} --> {fmt_ts(c['end'], '.')}\n{c['text']}\n\n")


def write_txt(path: str, cues):
    with open(path, "w", encoding="utf-8") as f:
        for c in cues:
            f.write(c["text"] + "\n")


def main():
    ap = argparse.ArgumentParser(description="用 Whisper 生成带时间轴的字幕")
    ap.add_argument("--model", required=True, help="Whisper 模型 id")
    ap.add_argument("--audio", required=True, help="已提取好的 wav 路径")
    ap.add_argument("--out", required=True, help="输出文件基名（不含扩展名）")
    ap.add_argument("--formats", default="srt", help="输出格式，逗号分隔：srt,vtt,txt,json")
    ap.add_argument("--lang", default="", help="语言代码，留空自动识别")
    ap.add_argument("--max-chars", type=int, default=0, help="单条字幕最多字数，0 为按语种自动")
    ap.add_argument("--max-duration", type=float, default=6.0, help="单条字幕最长秒数")
    ap.add_argument("--prompt", default="", help="提示词：写上专有名词、品牌名等，帮助识别写对")
    ap.add_argument("--json", action="store_true", help="标准输出打印 JSON 结果")
    args = ap.parse_args()

    formats = [x.strip().lower() for x in args.formats.split(",") if x.strip()]
    for fmt in formats:
        if fmt not in {"srt", "vtt", "txt", "json"}:
            fail(f"不支持的格式：{fmt}（可选 srt、vtt、txt、json）", 2)

    t0 = time.time()
    try:
        model = load_model(args.model)
    except Exception as e:  # noqa: BLE001
        msg = str(e)
        if "SSL" in msg or "ConnectError" in msg or "LocalEntryNotFound" in msg:
            fail("下载或连接模型仓库失败（网络或代理问题）。重试一次，或设置 HF_ENDPOINT=https://hf-mirror.com 后再试。")
        fail(f"加载模型失败：{type(e).__name__}: {msg}")
    load_sec = time.time() - t0

    t1 = time.time()
    try:
        gen_kwargs = {
            "language": args.lang or None,
            "word_timestamps": True,
            "return_timestamps": True,
        }
        if args.prompt.strip():
            gen_kwargs["initial_prompt"] = args.prompt.strip()
        result = model.generate(args.audio, **gen_kwargs)
    except Exception as e:  # noqa: BLE001
        fail(f"识别失败：{type(e).__name__}: {e}")
    gen_sec = time.time() - t1

    lang = (args.lang or getattr(result, "language", "") or "").strip().lower()
    max_chars = args.max_chars if args.max_chars > 0 else (18 if lang in {"zh", "ja", "ko"} or lang.startswith("zh") else 42)
    units = word_units(getattr(result, "segments", None) or [])
    if not units and getattr(result, "text", "").strip():
        units = [{"word": result.text.strip(), "start": 0.0, "end": 0.0}]
    raw = split_cues(units, max_chars, args.max_duration)
    cues = finalize_cues(raw, lang)
    if not cues:
        fail("没有识别出任何文字，确认音频里有人声。")

    duration = max((c["end"] for c in cues), default=0.0)
    files = []
    for fmt in formats:
        path = f"{args.out}.{fmt}"
        if fmt == "srt":
            write_srt(path, cues)
        elif fmt == "vtt":
            write_vtt(path, cues)
        elif fmt == "txt":
            write_txt(path, cues)
        elif fmt == "json":
            with open(path, "w", encoding="utf-8") as f:
                json.dump({"language": lang, "cues": cues}, f, ensure_ascii=False, indent=2)
        files.append(path)

    summary = {
        "model": args.model,
        "language": lang,
        "audio": args.audio,
        "cues": len(cues),
        "durationSec": round(duration, 2),
        "loadSec": round(load_sec, 1),
        "genSec": round(gen_sec, 1),
        "files": files,
        "subtitles": cues,
    }
    if args.json:
        print(json.dumps(summary, ensure_ascii=False))
    else:
        print(f"语言: {lang or '自动'}，共 {len(cues)} 条字幕，覆盖 {summary['durationSec']}s，识别耗时 {summary['genSec']}s")
        for p in files:
            print(f"输出: {os.path.abspath(p)}")


if __name__ == "__main__":
    main()
