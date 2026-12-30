#!/usr/bin/env bun
/**
 * 本地文本转语音与声音克隆：管理环境、模型，调用 mlx-audio 生成口播音频。
 * 运行：bun skills/voice-tts/scripts/voice.ts <命令> [选项]
 * 环境：VOICE_HOME 默认 ~/voice_tools，其下 .venv 虚拟环境、models 模型权重、out 输出音频，可用环境变量覆盖。
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = process.env.AGENT_TOOLBOX_HOME || path.resolve(scriptDir, "..", "..", "..");
const studioTs = path.join(repoRoot, "features", "voice-studio", "studio.ts");
const voiceHome = process.env.VOICE_HOME || path.join(os.homedir(), "voice_tools");
const venvPython = path.join(voiceHome, ".venv", "bin", "python");
const modelsDir = path.join(voiceHome, "models");
const outDir = path.join(voiceHome, "out");
const samplesDir = path.join(voiceHome, "samples");
const samplesFile = path.join(voiceHome, "samples.json");
// 让 mlx-audio 和 huggingface_hub 把权重下载到 modelsDir，而不是默认的 ~/.cache/huggingface/hub
const hfEnv = { ...process.env, HF_HUB_CACHE: modelsDir };
const ttsPy = path.join(scriptDir, "tts.py");
const subtitlePy = path.join(scriptDir, "subtitle.py");
const ASR_MODEL = "mlx-community/whisper-large-v3-turbo-asr-fp16";

const MODELS = [
  {
    alias: "voxcpm",
    id: "mlx-community/VoxCPM2-8bit",
    size: "3.2 GB",
    sampleRate: "48kHz",
    languages: 30,
    desc: "主力模型：克隆（不需要逐字稿）、文字描述音色（--instruct）、风格指令",
  },
  {
    alias: "qwen",
    id: "mlx-community/Qwen3-TTS-12Hz-1.7B-Base-8bit",
    size: "2.9 GB",
    sampleRate: "24kHz",
    languages: 10,
    desc: "Qwen3-TTS 1.7B 克隆：需要参考音频 + 逐字稿（--ref-text 或样本文稿），中文自然度高、速度快",
  },
  {
    alias: "zonos",
    id: "mlx-community/ZONOS3-Mini",
    size: "1.3 GB",
    sampleRate: "44.1kHz",
    languages: 43,
    requiresRef: false,
    desc: "最快最轻，多语言好；内置 27 个音色（中文 meilin / haoran），用 --voice 选择",
  },
];

const CACHE_REPOS = [
  ...MODELS.map((m) => m.id),
  ASR_MODEL,
];

const USAGE = `用法：bun voice.ts <命令> [选项]

命令：
  status                      检查环境与已下载的模型
  setup                       创建虚拟环境并安装 mlx-audio（需要 uv 和 Python 3.12）
  models                      列出可用模型
  voices                      列出 ZONOS3 内置音色
  samples                     列出已管理的声音样本（voice-studio 录制/上传）
  gen --model <名称> ...      合成语音（见下）
  verify --audio <文件>       用 Whisper 回听生成结果，检查是否念对
  subtitle --audio <文件>     用 Whisper 识别音频/视频，生成带时间轴的字幕（srt/vtt 等）
  studio                      启动本地声音管理界面（voice-studio，录制/管理样本）

gen 选项：
  --model <名称>              必填：voxcpm | qwen | zonos
  --text <文字>               要合成的文字（与 --text-file 二选一）
  --text-file <文件>          从 UTF-8 文本文件读入（与 --text 二选一）
  --out <文件>                输出 wav；默认 <VOICE_HOME>/out/voice-<时间>.wav
  --ref <音频>                参考音频，克隆音色用
  --ref-text <文字>           参考音频的逐字稿，仅 qwen（用 --sample 时自动取样本文稿）
  --sample <名称>             用声音样本克隆（voice-studio 管理的样本，与 --ref 二选一）
  --voice <名称>              内置音色，仅 zonos
  --instruct <描述>           音色或风格描述，仅 voxcpm
  --timesteps <数字>          扩散步数，仅 voxcpm，默认 10
  --chunk-chars <数字>        超过该字数按句切分后拼接（voxcpm 默认 60，其他默认 120；0 为不切）
  --no-gate                   关闭合成单块声学门禁与自动重抽
  --max-retries <数字>        门禁未通过时的最大尝试次数，默认 4
  --json                      输出 JSON

verify 选项：
  --audio <文件>              必填
  --lang <代码>               默认 zh
  --json                      输出 JSON

subtitle 选项：
  --audio <文件>              必填：音频或视频（mp4、mov、mp3、wav 等 ffmpeg 能读的格式）
  --out <路径>                输出路径基名，默认与输入同目录同名
  --format <格式>             srt（默认）、vtt、txt、json，可逗号组合，如 srt,vtt
  --lang <代码>               语言代码（zh、en、ja、ko 等），省略自动识别
  --max-chars <数字>          单条字幕最多字数，默认中文 18、其他 42
  --max-duration <秒>         单条字幕最长秒数，默认 6
  --prompt <文字>             提示词：写上专有名词、品牌名等，帮助识别写对
  --json                      输出 JSON（含每条字幕的时间与文字）

studio 选项：
  --port <端口>               监听端口，默认 47831
  --open                      启动后用默认浏览器打开界面（macOS）

示例：
  bun voice.ts status
  bun voice.ts gen --model zonos --voice meilin --text "大家好，欢迎收听今天的口播。"
  bun voice.ts gen --model voxcpm --text "这是我的口播稿。" --ref ~/voice-sample.wav --out ~/out.wav
  bun voice.ts gen --model qwen --text-file script.txt --sample 口播-日常
  bun voice.ts gen --model qwen --text "这是我的口播稿。" --ref ~/voice-sample.wav --ref-text "参考音频里的原话"
  bun voice.ts samples
  bun voice.ts gen --model voxcpm --text-file script.txt --sample 口播-日常
  bun voice.ts verify --audio ~/out.wav --lang zh
  bun voice.ts subtitle --audio episode.wav --lang zh
  bun voice.ts subtitle --audio video.mp4 --format srt,vtt --out video
  bun voice.ts studio --open
`;

class UsageError extends Error {}

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  const flags: Record<string, string | boolean> = {};
  const booleans = new Set(["json", "help", "open", "no-gate"]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const key = a.slice(2);
    if (booleans.has(key)) {
      flags[key] = true;
      continue;
    }
    const val = argv[i + 1];
    if (val === undefined || val.startsWith("--")) {
      throw new UsageError(`选项 --${key} 缺少取值`);
    }
    flags[key] = val;
    i++;
  }
  return { positional, flags };
}

function str(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" ? v : undefined;
}

function run(
  cmd: string,
  args: string[],
  opts: { cwd?: string; quiet?: boolean; env?: NodeJS.ProcessEnv } = {},
) {
  const r = spawnSync(cmd, args, {
    cwd: opts.cwd,
    env: opts.env,
    encoding: "utf8",
    stdio: opts.quiet ? ["ignore", "pipe", "pipe"] : ["inherit", "pipe", "pipe"],
  });
  if (r.error) {
    throw new Error(`无法执行 ${cmd}：${r.error.message}`);
  }
  return r;
}

function ensureAppleSilicon() {
  if (process.platform !== "darwin" || process.arch !== "arm64") {
    throw new Error("当前只支持 Apple Silicon（M 系列）Mac；其他平台请改用 PyTorch/CUDA 部署。");
  }
}

function ensureVenv() {
  if (!existsSync(venvPython)) {
    throw new Error(`还没有虚拟环境：${venvPython}。先运行 setup。`);
  }
}

function findModel(alias: string) {
  const m = MODELS.find((x) => x.alias === alias);
  if (!m) {
    throw new UsageError(`未知模型：${alias}。可选：${MODELS.map((x) => x.alias).join("、")}`);
  }
  return m;
}

type Sample = {
  id: string;
  name: string;
  file: string;
  note?: string;
  text?: string;
  createdAt?: string;
  durationSec?: number;
};

function readSamples(): Sample[] {
  if (!existsSync(samplesFile)) return [];
  try {
    const data = JSON.parse(readFileSync(samplesFile, "utf8"));
    return Array.isArray(data.samples) ? data.samples : [];
  } catch (e) {
    throw new Error(`声音样本清单无法读取：${samplesFile}（${e instanceof Error ? e.message : e}）`);
  }
}

function resolveSample(nameOrId: string): Sample {
  const samples = readSamples();
  const s = samples.find((x) => x.name === nameOrId) ?? samples.find((x) => x.id === nameOrId);
  if (!s) {
    const names = samples.map((x) => x.name).join("、") || "（还没有样本，用 voice-studio 录制或上传）";
    throw new UsageError(`找不到声音样本：${nameOrId}。可用样本：${names}`);
  }
  const abs = path.join(voiceHome, s.file);
  if (!existsSync(abs)) throw new Error(`样本文件不存在：${abs}`);
  return { ...s, file: abs };
}

function cmdSamples(flags: Record<string, string | boolean>) {
  const samples = readSamples();
  if (flags.json) {
    console.log(JSON.stringify(samples, null, 2));
    return;
  }
  if (samples.length === 0) {
    console.log(`还没有声音样本。运行 voice-studio 录制或上传，样本存放在 ${samplesDir}。`);
    return;
  }
  console.log("名称\t时长\t录制时间\t备注\t文件");
  for (const s of samples) {
    const exists = existsSync(path.join(voiceHome, s.file));
    const dur = typeof s.durationSec === "number" ? `${s.durationSec.toFixed(1)}s` : "-";
    console.log(`${s.name}\t${dur}\t${s.createdAt ? s.createdAt.slice(0, 10) : "-"}\t${s.note || "-"}\t${exists ? s.file : "文件缺失"}`);
  }
}

function cmdStatus(flags: Record<string, string | boolean>) {
  const appleSilicon = process.platform === "darwin" && process.arch === "arm64";
  const uv = run("uv", ["--version"], { quiet: true });
  const ffmpeg = run("ffmpeg", ["-version"], { quiet: true });
  let mlxAudio: string | null = null;
  if (existsSync(venvPython)) {
    const r = run(venvPython, ["-c", "from importlib.metadata import version; print(version('mlx-audio'))"], { quiet: true });
    if (r.status === 0) mlxAudio = r.stdout.trim();
  }
  const existing = existsSync(voiceHome) ? voiceHome : os.homedir();
  const df = run("df", ["-h", existing], { quiet: true });
  const diskFree = df.status === 0 ? df.stdout.trim().split("\n").pop()?.split(/\s+/)[3] ?? null : null;
  const cacheRoot = modelsDir;
  const cached = CACHE_REPOS.map((repo) => {
    const dir = path.join(cacheRoot, `models--${repo.replace("/", "--")}`);
    if (!existsSync(dir)) return { repo, size: null };
    const du = run("du", ["-sh", dir], { quiet: true });
    return { repo, size: du.status === 0 ? du.stdout.trim().split(/\s+/)[0] || "?" : "?" };
  });

  let sampleCount: number | null = null;
  try {
    sampleCount = readSamples().length;
  } catch {
    sampleCount = null;
  }

  const info = {
    voiceHome,
    platform: `${process.platform}/${process.arch}`,
    appleSilicon,
    uv: uv.status === 0 ? uv.stdout.trim() : null,
    ffmpeg: ffmpeg.status === 0 ? ffmpeg.stdout.split("\n")[0] : null,
    venv: existsSync(venvPython),
    mlxAudio,
    diskFree,
    cacheRoot,
    outDir,
    samplesDir,
    samples: sampleCount,
    cached,
  };
  if (flags.json) {
    console.log(JSON.stringify(info, null, 2));
    return;
  }
  console.log(`工作目录: ${info.voiceHome}`);
  console.log(`平台: ${info.platform}${appleSilicon ? "" : "（不支持，需要 Apple Silicon）"}`);
  console.log(`uv: ${info.uv ?? "未安装"}`);
  console.log(`ffmpeg: ${info.ffmpeg ?? "未安装"}`);
  console.log(`虚拟环境: ${info.venv ? `已就绪（mlx-audio ${info.mlxAudio ?? "?"}）` : "未创建，运行 setup"}`);
  console.log(`磁盘可用: ${info.diskFree ?? "?"}`);
  console.log(`模型目录: ${info.cacheRoot}`);
  console.log(`输出目录: ${info.outDir}`);
  console.log(`声音样本: ${info.samples === null ? "清单无法读取" : `${info.samples} 个（${info.samplesDir}）`}`);
  for (const c of info.cached) {
    console.log(`  ${c.size ? c.size.padStart(6) : "未下载".padStart(6)}  ${c.repo}`);
  }
}

function cmdSetup() {
  ensureAppleSilicon();
  mkdirSync(voiceHome, { recursive: true });
  if (!existsSync(venvPython)) {
    console.log(`创建虚拟环境：${path.join(voiceHome, ".venv")}（Python 3.12）`);
    const r = run("uv", ["venv", "--python", "3.12", ".venv"], { cwd: voiceHome });
    if (r.status !== 0) throw new Error("创建虚拟环境失败，请确认已安装 uv。");
  }
  console.log("安装 mlx-audio（已安装会升级到最新版）...");
  const r = run("uv", ["pip", "install", "--python", venvPython, "-U", "mlx-audio"]);
  if (r.status !== 0) throw new Error("安装 mlx-audio 失败，看上面的报错。");
  const v = run(venvPython, ["-c", "from importlib.metadata import version; print(version('mlx-audio'))"], { quiet: true });
  console.log(`完成，mlx-audio ${v.stdout.trim()}。下一步：运行 status 检查，再用 gen 生成（首次使用某模型会自动下载权重）。`);
}

function cmdModels(flags: Record<string, string | boolean>) {
  if (flags.json) {
    console.log(JSON.stringify(MODELS, null, 2));
    return;
  }
  console.log("名称\t体积\t采样率\t语种\t说明");
  for (const m of MODELS) {
    console.log(`${m.alias}\t${m.size}\t${m.sampleRate}\t${m.languages}\t${m.desc}`);
  }
}

function cmdVoices(flags: Record<string, string | boolean>) {
  ensureAppleSilicon();
  ensureVenv();
  const code =
    "from mlx_audio.tts import load; m = load('mlx-community/ZONOS3-Mini'); v = m.voices; names = sorted(v.keys()) if hasattr(v, 'keys') else sorted(str(x) for x in v); print(' '.join(names))";
  const r = run(venvPython, ["-c", code], { quiet: true, env: hfEnv });
  if (r.status !== 0) {
    throw new Error(`读取音色失败：${(r.stderr || "").trim().split("\n").pop()}`);
  }
  const voices = r.stdout.trim().split(/\s+/).filter(Boolean);
  if (flags.json) {
    console.log(JSON.stringify({ model: "mlx-community/ZONOS3-Mini", voices }, null, 2));
    return;
  }
  console.log(`ZONOS3 内置音色（${voices.length} 个）：`);
  console.log(voices.join("  "));
  console.log("中文音色：meilin（女）、haoran（男）");
}

function timestamp() {
  return new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
}

function cmdGen(flags: Record<string, string | boolean>) {
  ensureAppleSilicon();
  ensureVenv();
  const modelAlias = str(flags, "model");
  if (!modelAlias) throw new UsageError("gen 需要 --model");
  const model = findModel(modelAlias);

  const text = str(flags, "text");
  const textFile = str(flags, "text-file");
  if ((text && textFile) || (!text && !textFile)) {
    throw new UsageError("--text 与 --text-file 必须且只能给一个");
  }
  let content = text ?? "";
  if (textFile) {
    if (!existsSync(textFile)) throw new UsageError(`找不到文本文件：${textFile}`);
    content = readFileSync(textFile, "utf8");
  }
  if (!content.trim()) throw new UsageError("文本内容为空");

  const refFlag = str(flags, "ref");
  const sampleFlag = str(flags, "sample");
  if (refFlag && sampleFlag) throw new UsageError("--ref 与 --sample 只能给一个");
  const sample = sampleFlag ? resolveSample(sampleFlag) : null;
  const ref = sample ? sample.file : refFlag;
  if (ref && !existsSync(ref)) throw new UsageError(`找不到参考音频：${ref}`);
  const refTextFlag = str(flags, "ref-text");
  if (refTextFlag && model.alias !== "qwen") throw new UsageError("--ref-text 只对 qwen 有效");
  const refText = refTextFlag ?? sample?.text ?? "";
  if (model.alias === "qwen") {
    if (!ref) throw new UsageError("qwen 只支持克隆，必须给 --ref <参考音频> 或 --sample <声音名称>");
    if (!refText.trim()) {
      throw new UsageError("qwen 需要参考音频的逐字稿：给 --ref-text <文字>，或在 voice-studio 里为样本补上文稿");
    }
  }
  const voice = str(flags, "voice");
  if (voice && model.alias !== "zonos") throw new UsageError("--voice 只对 zonos 有效");
  const instruct = str(flags, "instruct");
  if (instruct && model.alias !== "voxcpm") throw new UsageError("--instruct 只对 voxcpm 有效");

  const out = path.resolve(str(flags, "out") ?? path.join(outDir, `voice-${timestamp()}.wav`));
  mkdirSync(path.dirname(out), { recursive: true });
  mkdirSync(modelsDir, { recursive: true });

  const args = [ttsPy, "--model", model.id, "--text", content, "--out", out];
  if (ref) args.push("--ref", path.resolve(ref));
  if (model.alias === "qwen") args.push("--ref-text", refText);
  if (voice) args.push("--voice", voice);
  if (instruct) args.push("--instruct", instruct);
  if (str(flags, "timesteps")) args.push("--timesteps", str(flags, "timesteps")!);
  if (str(flags, "chunk-chars")) args.push("--chunk-chars", str(flags, "chunk-chars")!);
  if (flags["no-gate"]) args.push("--no-gate");
  if (str(flags, "max-retries")) args.push("--max-retries", str(flags, "max-retries")!);
  if (flags.json) args.push("--json");

  mkdirSync(modelsDir, { recursive: true });
  const r = spawnSync(venvPython, args, { stdio: "inherit", env: hfEnv });
  if (r.status !== 0) {
    throw new Error(`生成失败（退出码 ${r.status ?? "未知"}）。首次使用某模型需要先下载权重，注意看上面的下载或网络报错。`);
  }
}

function cmdVerify(flags: Record<string, string | boolean>) {
  ensureAppleSilicon();
  ensureVenv();
  const audio = str(flags, "audio");
  if (!audio) throw new UsageError("verify 需要 --audio");
  if (!existsSync(audio)) throw new UsageError(`找不到音频文件：${audio}`);
  const lang = str(flags, "lang") ?? "zh";
  const tmp = mkdtempSync(path.join(os.tmpdir(), "voice-verify-"));
  const outBase = path.join(tmp, "out");
  try {
    const r = run(
      venvPython,
      [
        "-m",
        "mlx_audio.stt.generate",
        "--model",
        ASR_MODEL,
        "--audio",
        path.resolve(audio),
        "--output-path",
        outBase,
        "--format",
        "txt",
        "--language",
        lang,
      ],
      { quiet: true, env: hfEnv },
    );
    const txtPath = `${outBase}.txt`;
    if (r.status !== 0 || !existsSync(txtPath)) {
      const tail = (r.stderr || "").trim().split("\n").slice(-3).join("\n");
      throw new Error(`转写失败（退出码 ${r.status ?? "未知"}）：${tail}`);
    }
    const text = readFileSync(txtPath, "utf8").trim();
    if (flags.json) {
      console.log(JSON.stringify({ audio, lang, model: ASR_MODEL, text }, null, 2));
    } else {
      console.log(`回听结果（${lang}）：${text}`);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function cmdSubtitle(flags: Record<string, string | boolean>) {
  ensureAppleSilicon();
  ensureVenv();
  const audio = str(flags, "audio");
  if (!audio) throw new UsageError("subtitle 需要 --audio <音频或视频文件>");
  if (!existsSync(audio)) throw new UsageError(`找不到文件：${audio}`);
  const formatList = (str(flags, "format") ?? "srt")
    .toLowerCase()
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const allowed = ["srt", "vtt", "txt", "json"];
  for (const f of formatList) {
    if (!allowed.includes(f)) throw new UsageError(`未知字幕格式：${f}。可选：${allowed.join("、")}`);
  }
  if (formatList.length === 0) throw new UsageError("--format 不能为空");
  for (const [key, label] of [
    ["max-chars", "单条字幕最多字数"],
    ["max-duration", "单条字幕最长秒数"],
  ] as const) {
    const v = str(flags, key);
    if (v !== undefined && !(Number(v) > 0)) throw new UsageError(`${label}（--${key}）必须是正数：${v}`);
  }

  const inputAbs = path.resolve(audio);
  let outBase: string;
  const outFlag = str(flags, "out");
  if (outFlag) {
    outBase = path.resolve(outFlag);
    const ext = path.extname(outBase).toLowerCase();
    if ([".srt", ".vtt", ".txt", ".json"].includes(ext)) outBase = outBase.slice(0, -ext.length);
  } else {
    const parsed = path.parse(inputAbs);
    outBase = path.join(parsed.dir, parsed.name);
  }
  mkdirSync(path.dirname(outBase), { recursive: true });
  mkdirSync(modelsDir, { recursive: true });

  // 任意音频/视频先用 ffmpeg 抽成 16kHz 单声道 wav，再交给 Whisper
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "voice-subtitle-"));
  const wav = path.join(tmpDir, "audio.wav");
  try {
    const ff = run(
      "ffmpeg",
      ["-y", "-hide_banner", "-loglevel", "error", "-i", inputAbs, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav],
      { quiet: true },
    );
    if (ff.status !== 0) {
      const detail = (ff.stderr || "").trim().split("\n").slice(-2).join(" ");
      throw new Error(`无法从文件提取音频：${detail || "格式不支持"}`);
    }
    const args = [subtitlePy, "--model", ASR_MODEL, "--audio", wav, "--out", outBase, "--formats", formatList.join(",")];
    if (str(flags, "lang")) args.push("--lang", str(flags, "lang")!);
    if (str(flags, "max-chars")) args.push("--max-chars", str(flags, "max-chars")!);
    if (str(flags, "max-duration")) args.push("--max-duration", str(flags, "max-duration")!);
    if (str(flags, "prompt")) args.push("--prompt", str(flags, "prompt")!);
    if (flags.json) args.push("--json");
    const r = spawnSync(venvPython, args, { stdio: "inherit", env: hfEnv });
    if (r.status !== 0) throw new Error(`字幕生成失败（退出码 ${r.status ?? "未知"}）。`);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function cmdStudio(flags: Record<string, string | boolean>) {
  if (!existsSync(studioTs)) {
    throw new Error(`找不到 voice-studio：${studioTs}。它位于 AgentToolbox 仓库的 features/voice-studio/，请在仓库里运行（或用 AGENT_TOOLBOX_HOME 指定仓库位置）。`);
  }
  const port = str(flags, "port");
  const portNum = Number(port ?? process.env.PORT ?? 47831);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    throw new UsageError(`端口不合法：${port}`);
  }
  const args = [studioTs, "--port", String(portNum)];
  const child = spawn(process.execPath, args, { stdio: "inherit", env: process.env });
  child.on("error", (e) => {
    console.error(`错误：无法启动 voice-studio：${e.message}`);
    process.exit(1);
  });
  if (flags.open) {
    const url = `http://127.0.0.1:${portNum}`;
    const started = Date.now();
    const tryOpen = async () => {
      if (Date.now() - started > 15000) return;
      try {
        const res = await fetch(`${url}/api/status`);
        if (res.ok) {
          if (process.platform === "darwin") {
            spawn("open", [url], { stdio: "ignore", detached: true }).unref();
          } else {
            console.log(`界面已就绪，请在浏览器打开：${url}`);
          }
          return;
        }
      } catch {
        // 还没启动好，继续等
      }
      setTimeout(tryOpen, 300);
    };
    tryOpen();
  }
  child.on("exit", (code) => process.exit(code ?? 0));
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === "--help" || argv[0] === "-h") {
    console.log(USAGE);
    return;
  }
  const command = argv[0];
  const { flags } = parseArgs(argv.slice(1));
  if (flags.help) {
    console.log(USAGE);
    return;
  }
  switch (command) {
    case "status":
      return cmdStatus(flags);
    case "setup":
      return cmdSetup();
    case "models":
      return cmdModels(flags);
    case "voices":
      return cmdVoices(flags);
    case "samples":
      return cmdSamples(flags);
    case "gen":
      return cmdGen(flags);
    case "verify":
      return cmdVerify(flags);
    case "subtitle":
      return cmdSubtitle(flags);
    case "studio":
      return cmdStudio(flags);
    default:
      throw new UsageError(`未知命令：${command}`);
  }
}

try {
  main();
} catch (e) {
  const msg = e instanceof Error ? e.message : String(e);
  console.error(`错误：${msg}`);
  if (e instanceof UsageError) {
    console.error("运行 bun voice.ts --help 查看用法。");
    process.exit(2);
  }
  process.exit(1);
}
