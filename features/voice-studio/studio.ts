#!/usr/bin/env bun
/**
 * Voice Studio：本地声音录制与管理。
 * 在浏览器里录参考音频、上传已有音频、试听、命名、删除，并可用选中的声音生成试听。
 * 运行：bun features/voice-studio/studio.ts [--port 47831]
 * 环境：VOICE_HOME 默认 ~/voice_tools，样本存在 samples/ 与 samples.json。
 */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = process.env.AGENT_TOOLBOX_HOME || path.resolve(scriptDir, "..", "..");
const voiceTs = path.join(repoRoot, "skills", "voice-tts", "scripts", "voice.ts");
const audioQcPy = path.join(repoRoot, "skills", "voice-tts", "scripts", "audio_qc.py");

const voiceHome = process.env.VOICE_HOME || path.join(os.homedir(), "voice_tools");
const venvPython = path.join(voiceHome, ".venv", "bin", "python");
const samplesDir = path.join(voiceHome, "samples");
const rawSamplesDir = path.join(samplesDir, "_raw");
const samplesFile = path.join(voiceHome, "samples.json");
const outDir = path.join(voiceHome, "out");
const indexFile = path.join(scriptDir, "index.html");

const DEFAULT_PORT = 47831;
const MAX_BODY_BYTES = 200 * 1024 * 1024;
const MAX_UPLOAD_SECONDS = 90;
const MAX_TEXT_CHARS = 2000;
const PREVIEW_MODELS = ["voxcpm", "qwen", "zonos"];

const USAGE = `用法：bun studio.ts [--port <端口>]

启动本地声音管理界面，只监听 127.0.0.1。
选项：
  --port <端口>    监听端口，默认 47831（不常用的端口，也可用环境变量 PORT）
  --help           显示本帮助

环境变量：
  VOICE_HOME       语音工具目录，默认 ~/voice_tools
`;

type Sample = {
  id: string;
  name: string;
  file: string;
  rawFile?: string;
  note: string;
  text?: string;
  createdAt: string;
  durationSec: number;
  sampleRate: number;
  channels: number;
  meanVolumeDb: number | null;
  maxVolumeDb: number | null;
  snrDb?: number | null;
  hum55Pct?: number | null;
  warnings: string[];
};

type Store = { version: number; samples: Sample[] };

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function readStore(): Store {
  if (!existsSync(samplesFile)) return { version: 1, samples: [] };
  let data: unknown;
  try {
    data = JSON.parse(readFileSync(samplesFile, "utf8"));
  } catch (e) {
    throw new HttpError(500, `声音样本清单损坏，无法读取 ${samplesFile}：${e instanceof Error ? e.message : e}`);
  }
  const s = data as Partial<Store>;
  if (!s || !Array.isArray(s.samples)) throw new HttpError(500, `声音样本清单格式不对：${samplesFile}`);
  return { version: typeof s.version === "number" ? s.version : 1, samples: s.samples };
}

function writeStore(store: Store) {
  mkdirSync(voiceHome, { recursive: true });
  const tmp = `${samplesFile}.tmp`;
  writeFileSync(tmp, JSON.stringify(store, null, 2) + "\n", "utf8");
  renameSync(tmp, samplesFile);
}

// 所有对 samples.json 的读改写同步执行，避免并发请求互相覆盖
function mutateStore<T>(fn: (store: Store) => T): T {
  const store = readStore();
  const result = fn(store);
  writeStore(store);
  return result;
}

function runCapture(cmd: string, args: string[], timeoutMs = 600000): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], env: process.env });
    } catch (e) {
      resolve({ code: -1, stdout: "", stderr: e instanceof Error ? e.message : String(e) });
      return;
    }
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d) => (stdout += d.toString()));
    child.stderr?.on("data", (d) => (stderr += d.toString()));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      resolve({ code: -1, stdout, stderr: e.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function runVoice(args: string[], timeoutMs = 600000) {
  return runCapture(process.execPath, [voiceTs, ...args], timeoutMs);
}

// voice.ts 的 --json 有的输出单行、有的多行缩进，这里都兼容：整体能解析就整体解析，否则从后往前找最后一个 JSON 起点
function parseJsonOutput(text: string): any | null {
  const t = text.trim();
  if (!t) return null;
  try {
    return JSON.parse(t);
  } catch {
    // 继续尝试从某一行开始解析
  }
  const lines = t.split("\n");
  let offset = 0;
  const starts: number[] = [];
  for (const line of lines) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      starts.push(offset + (line.length - trimmed.length));
    }
    offset += line.length + 1;
  }
  for (let i = starts.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(t.slice(starts[i]));
    } catch {
      // 试上一个
    }
  }
  return null;
}

function runSync(cmd: string, args: string[]) {
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (r.error) throw new HttpError(500, `无法执行 ${cmd}：${r.error.message}。请确认已安装 ffmpeg。`);
  return r;
}

function newId(): string {
  return `s-${Date.now().toString(36)}-${randomBytes(2).toString("hex")}`;
}

function normalizeName(raw: unknown): string {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name) throw new HttpError(400, "声音名称不能为空");
  if (name.length > 40) throw new HttpError(400, "声音名称最多 40 个字");
  return name;
}

function assertNameFree(store: Store, name: string, exceptId?: string) {
  const dup = store.samples.find((s) => s.name === name && s.id !== exceptId);
  if (dup) throw new HttpError(409, `已存在同名声音：${name}，换个名称或先重命名旧的`);
}

function convertToWav(input: string, inputExt: string, outWav: string) {
  mkdirSync(path.dirname(outWav), { recursive: true });
  const r = runSync("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    input,
    "-vn",
    "-ac",
    "1",
    "-ar",
    "48000",
    "-c:a",
    "pcm_s16le",
    outWav,
  ]);
  if (r.status !== 0) {
    const msg = (r.stderr || "").trim().split("\n").slice(-2).join(" ") || `输入格式 ${inputExt} 无法识别`;
    throw new HttpError(400, `音频转码失败：${msg}`);
  }
}

// 清理参考音：优先调 audio_qc.py（去头尾空白/孤立杂音脉冲 + 85Hz 高通 + 峰值归一化 -3 dBFS + 频谱体检），无 venv 时退化为 ffmpeg
function cleanReferenceWav(rawWav: string, cleanWav: string): { warnings: string[]; snrDb: number | null; hum55Pct: number | null; cutLeadSec: number; cutTrailSec: number } {
  mkdirSync(path.dirname(cleanWav), { recursive: true });
  if (existsSync(venvPython) && existsSync(audioQcPy)) {
    const r = runSync(venvPython, [audioQcPy, "clean", "--in", rawWav, "--out", cleanWav, "--hp", "85", "--peak-db", "-3.0"]);
    if (r.status === 0) {
      const parsed = parseJsonOutput(r.stdout);
      if (parsed && parsed.metrics) {
        return {
          warnings: Array.isArray(parsed.warnings) ? parsed.warnings : [],
          snrDb: typeof parsed.metrics.snrDb === "number" ? parsed.metrics.snrDb : null,
          hum55Pct: typeof parsed.rawHum55Pct === "number" ? parsed.rawHum55Pct : null,
          cutLeadSec: Number(parsed.cutLeadSec ?? 0),
          cutTrailSec: Number(parsed.cutTrailSec ?? 0),
        };
      }
    }
  }
  // 无 venv 兜底：85Hz 高通 + 去头尾静音 + 轻微淡入
  const r = runSync("ffmpeg", [
    "-y",
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    rawWav,
    "-af",
    "highpass=f=85:poles=2,silenceremove=start_periods=1:start_threshold=-42dB:start_silence=0.12,areverse,silenceremove=start_periods=1:start_threshold=-42dB:start_silence=0.20,areverse",
    "-ar",
    "48000",
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    cleanWav,
  ]);
  if (r.status !== 0 || !existsSync(cleanWav) || statSync(cleanWav).size <= 100) {
    // 实在失败则退回原始转码文件，不阻断保存
    writeFileSync(cleanWav, readFileSync(rawWav));
    return { warnings: ["未能自动裁去头尾静音和高通滤波，已保留原始音频"], snrDb: null, hum55Pct: null, cutLeadSec: 0, cutTrailSec: 0 };
  }
  return { warnings: [], snrDb: null, hum55Pct: null, cutLeadSec: 0, cutTrailSec: 0 };
}

function probeAudio(wav: string): { durationSec: number; sampleRate: number; channels: number; meanVolumeDb: number | null; maxVolumeDb: number | null } {
  const p = runSync("ffprobe", [
    "-v",
    "error",
    "-show_entries",
    "format=duration:stream=sample_rate,channels",
    "-of",
    "json",
    wav,
  ]);
  let durationSec = 0;
  let sampleRate = 48000;
  let channels = 1;
  try {
    const info = JSON.parse(p.stdout);
    durationSec = Number(info?.format?.duration ?? 0);
    sampleRate = Number(info?.streams?.[0]?.sample_rate ?? 48000);
    channels = Number(info?.streams?.[0]?.channels ?? 1);
  } catch {
    // 读不到就用默认值
  }
  let meanVolumeDb: number | null = null;
  let maxVolumeDb: number | null = null;
  const vol = runSync("ffmpeg", ["-hide_banner", "-nostats", "-i", wav, "-af", "volumedetect", "-f", "null", "-"]);
  const meanMatch = /mean_volume:\s*(-?[\d.]+)\s*dB/.exec(vol.stderr || "");
  const maxMatch = /max_volume:\s*(-?[\d.]+)\s*dB/.exec(vol.stderr || "");
  if (meanMatch) meanVolumeDb = Number(meanMatch[1]);
  if (maxMatch) maxVolumeDb = Number(maxMatch[1]);
  return { durationSec, sampleRate, channels, meanVolumeDb, maxVolumeDb };
}

function qualityWarnings(d: { durationSec: number; meanVolumeDb: number | null; maxVolumeDb: number | null }): string[] {
  const warnings: string[] = [];
  if (d.durationSec > 0 && d.durationSec < 10) warnings.push(`时长 ${d.durationSec.toFixed(1)} 秒，偏短，建议 10–30 秒`);
  if (d.durationSec > 30) warnings.push(`时长 ${d.durationSec.toFixed(1)} 秒，偏长，10–30 秒即可`);
  if (d.maxVolumeDb !== null && d.maxVolumeDb >= -0.2) warnings.push(`峰值 ${d.maxVolumeDb} dB，可能削波，建议离麦克风远一点或调低输入音量重录`);
  if (d.meanVolumeDb !== null && d.meanVolumeDb < -32) warnings.push(`平均音量 ${d.meanVolumeDb} dB，偏小，建议靠近麦克风重录`);
  if (d.meanVolumeDb !== null && d.meanVolumeDb > -12) warnings.push(`平均音量 ${d.meanVolumeDb} dB，偏大，建议离麦克风远一点`);
  return warnings;
}

function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (c: Buffer) => {
      total += c.length;
      if (total > limit) {
        reject(new HttpError(413, "上传内容太大"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", (e) => reject(new HttpError(400, `读取请求失败：${e.message}`)));
  });
}

async function readJson(req: http.IncomingMessage): Promise<any> {
  const buf = await readBody(req, 1024 * 1024);
  if (buf.length === 0) return {};
  try {
    return JSON.parse(buf.toString("utf8"));
  } catch {
    throw new HttpError(400, "请求内容不是合法的 JSON");
  }
}

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  const body = Buffer.from(JSON.stringify(data), "utf8");
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length, "Cache-Control": "no-store" });
  res.end(body);
}

function sendFile(res: http.ServerResponse, file: string, contentType: string, req: http.IncomingMessage) {
  if (!existsSync(file)) throw new HttpError(404, "文件不存在");
  const stat = statSync(file);
  const total = stat.size;
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (m) {
      const start = m[1] ? Number(m[1]) : 0;
      const end = m[2] ? Math.min(Number(m[2]), total - 1) : total - 1;
      if (start > end || start >= total) {
        res.writeHead(416, { "Content-Range": `bytes */${total}` });
        res.end();
        return;
      }
      res.writeHead(206, {
        "Content-Type": contentType,
        "Content-Length": end - start + 1,
        "Content-Range": `bytes ${start}-${end}/${total}`,
        "Accept-Ranges": "bytes",
        "Cache-Control": "no-store",
      });
      createReadStream(file, { start, end }).pipe(res);
      return;
    }
  }
  res.writeHead(200, { "Content-Type": contentType, "Content-Length": total, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
  createReadStream(file).pipe(res);
}

function cleanupOldPreviews() {
  if (!existsSync(outDir)) return;
  const cutoff = Date.now() - 24 * 3600 * 1000;
  for (const name of readdirSync(outDir)) {
    if (!/^preview-.*\.wav$/.test(name)) continue;
    const p = path.join(outDir, name);
    try {
      if (statSync(p).mtimeMs < cutoff) unlinkSync(p);
    } catch {
      // 忽略清理失败
    }
  }
}

const EXT_BY_TYPE: Record<string, string> = {
  "audio/webm": ".webm",
  "audio/ogg": ".ogg",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/aac": ".aac",
  "audio/flac": ".flac",
};

// 用 Whisper 转写样本音频，作为 qwen 克隆要的逐字稿；失败返回空串，不影响保存
async function transcribeSample(wav: string): Promise<string> {
  const r = await runVoice(["verify", "--audio", wav, "--lang", "zh", "--json"], 2 * 60 * 1000);
  const parsed = parseJsonOutput(r.stdout);
  return r.code === 0 && parsed && typeof parsed.text === "string" ? parsed.text.trim() : "";
}

async function createSample(req: http.IncomingMessage): Promise<{ sample: Sample; warnings: string[] }> {
  const rawName = req.headers["x-sample-name"];
  const rawNote = req.headers["x-sample-note"];
  let name: string;
  let note = "";
  try {
    name = normalizeName(decodeURIComponent(typeof rawName === "string" ? rawName : ""));
  } catch (e) {
    if (e instanceof HttpError) throw e;
    throw new HttpError(400, "声音名称无法解码");
  }
  if (typeof rawNote === "string" && rawNote) {
    try {
      note = decodeURIComponent(rawNote).trim().slice(0, 80);
    } catch {
      note = "";
    }
  }
  const contentType = String(req.headers["content-type"] || "audio/webm").split(";")[0].trim().toLowerCase();
  const ext = EXT_BY_TYPE[contentType] || ".webm";
  const body = await readBody(req, MAX_BODY_BYTES);
  if (body.length === 0) throw new HttpError(400, "没有收到音频内容");

  const id = newId();
  const tmpIn = path.join(os.tmpdir(), `voice-studio-${id}${ext}`);
  const rawWav = path.join(rawSamplesDir, `${id}.wav`);
  const outWav = path.join(samplesDir, `${id}.wav`);
  try {
    writeFileSync(tmpIn, body);
    // 先把原始录音转为 48kHz 单声道备份到 samples/_raw/，方便无损回退
    convertToWav(tmpIn, ext, rawWav);
    const rawProbed = probeAudio(rawWav);
    if (!rawProbed.durationSec || rawProbed.durationSec <= 0) throw new HttpError(400, "音频时长读不出来，可能文件已损坏");
    if (rawProbed.durationSec > MAX_UPLOAD_SECONDS) throw new HttpError(400, `音频 ${rawProbed.durationSec.toFixed(0)} 秒，太长了，请截取 10–30 秒再上传`);

    // 清理参考音（去头尾空白/孤立杂音脉冲 + 85Hz 高通 + 峰值归一化 -3 dBFS + 频谱检测）
    const cleaned = cleanReferenceWav(rawWav, outWav);
    const probed = probeAudio(outWav);
    if (!probed.durationSec || probed.durationSec <= 0) throw new HttpError(400, "清理后音频为空，请确认录音里有清晰人声");

    const warnings = [...qualityWarnings(probed), ...cleaned.warnings];
    // 先清理再转写，确保逐字稿（qwen 克隆用）与最终样本音频严格对应
    const text = await transcribeSample(outWav);
    const sample: Sample = {
      id,
      name,
      file: `samples/${id}.wav`,
      rawFile: `samples/_raw/${id}.wav`,
      note,
      text,
      createdAt: new Date().toISOString(),
      durationSec: Math.round(probed.durationSec * 100) / 100,
      sampleRate: probed.sampleRate,
      channels: probed.channels,
      meanVolumeDb: probed.meanVolumeDb,
      maxVolumeDb: probed.maxVolumeDb,
      snrDb: cleaned.snrDb,
      hum55Pct: cleaned.hum55Pct,
      warnings,
    };
    mutateStore((store) => {
      assertNameFree(store, name);
      store.samples.push(sample);
    });
    return { sample, warnings };
  } catch (e) {
    for (const p of [outWav, rawWav]) {
      if (existsSync(p)) {
        try {
          unlinkSync(p);
        } catch {
          // 忽略
        }
      }
    }
    throw e;
  } finally {
    rmSync(tmpIn, { force: true });
  }
}

let generating = false;

async function createPreview(body: any): Promise<any> {
  const sampleId = typeof body.sampleId === "string" ? body.sampleId : "";
  const model = typeof body.model === "string" ? body.model : "";
  const text = typeof body.text === "string" ? body.text.trim() : "";
  const instruct = typeof body.instruct === "string" ? body.instruct.trim() : "";
  if (!PREVIEW_MODELS.includes(model)) throw new HttpError(400, `未知模型：${model || "（空）"}`);
  if (!text) throw new HttpError(400, "请先输入要生成的文字");
  if (text.length > MAX_TEXT_CHARS) throw new HttpError(400, `文字最多 ${MAX_TEXT_CHARS} 字`);
  const store = readStore();
  const sample = store.samples.find((s) => s.id === sampleId);
  if (!sample) throw new HttpError(404, "找不到这个声音样本");
  const refFile = path.join(voiceHome, sample.file);
  if (!existsSync(refFile)) throw new HttpError(500, `样本文件不存在：${refFile}`);
  if (generating) throw new HttpError(409, "正在生成中，等这一条完成再试");

  mkdirSync(outDir, { recursive: true });
  const fileName = `preview-${sample.id}-${Date.now()}.wav`;
  const outFile = path.join(outDir, fileName);
  const args = ["gen", "--model", model, "--text", text, "--ref", refFile, "--out", outFile, "--json"];
  if (model === "voxcpm" && instruct) args.push("--instruct", instruct);
  if (model === "qwen") {
    if (!sample.text || !sample.text.trim()) {
      throw new HttpError(400, "qwen 克隆需要参考音频的逐字稿：请先在样本的「重命名 / 改备注」里补上文稿");
    }
    args.push("--ref-text", sample.text.trim());
  }

  generating = true;
  try {
    const r = await runVoice(args, 15 * 60 * 1000);
    const parsed = parseJsonOutput(r.stdout);
    if (r.code !== 0 || !parsed) {
      const detail = (r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" ");
      throw new HttpError(500, `生成失败：${detail || `退出码 ${r.code}`}`);
    }
    return {
      file: fileName,
      url: `/api/outputs/${encodeURIComponent(fileName)}`,
      model: parsed.model,
      durationSec: parsed.durationSec,
      rtf: parsed.rtf,
      chunks: parsed.chunks,
    };
  } finally {
    generating = false;
  }
}

async function route(req: http.IncomingMessage, res: http.ServerResponse) {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  const pathname = url.pathname;
  const method = req.method || "GET";

  if (method === "GET" && (pathname === "/" || pathname === "/index.html")) {
    if (!existsSync(indexFile)) throw new HttpError(500, `缺少界面文件：${indexFile}`);
    const html = readFileSync(indexFile);
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Length": html.length, "Cache-Control": "no-store" });
    res.end(html);
    return;
  }

  if (method === "GET" && pathname === "/api/status") {
    const r = await runVoice(["status", "--json"], 30000);
    const info = parseJsonOutput(r.stdout);
    if (r.code !== 0 || !info) {
      const detail = (r.stderr || "").trim().split("\n").slice(-2).join(" ");
      throw new HttpError(500, `读取环境状态失败：${detail || `退出码 ${r.code}`}`);
    }
    sendJson(res, 200, info);
    return;
  }

  if (method === "GET" && pathname === "/api/samples") {
    const store = readStore();
    sendJson(res, 200, {
      samples: store.samples.map((s) => ({ ...s, fileExists: existsSync(path.join(voiceHome, s.file)) })),
    });
    return;
  }

  if (method === "POST" && pathname === "/api/samples") {
    const result = await createSample(req);
    sendJson(res, 201, result);
    return;
  }

  let m = /^\/api\/samples\/([^/]+)\/audio$/.exec(pathname);
  if (method === "GET" && m) {
    const id = decodeURIComponent(m[1]);
    const sample = readStore().samples.find((s) => s.id === id);
    if (!sample) throw new HttpError(404, "找不到这个声音样本");
    await sendFile(res, path.join(voiceHome, sample.file), "audio/wav", req);
    return;
  }

  m = /^\/api\/samples\/([^/]+)$/.exec(pathname);
  if (m && (method === "PATCH" || method === "DELETE")) {
    const id = decodeURIComponent(m[1]);
    if (method === "PATCH") {
      const body = await readJson(req);
      const updated = mutateStore((store) => {
        const sample = store.samples.find((s) => s.id === id);
        if (!sample) throw new HttpError(404, "找不到这个声音样本");
        if (body.name !== undefined) {
          const name = normalizeName(body.name);
          assertNameFree(store, name, id);
          sample.name = name;
        }
        if (body.note !== undefined) sample.note = String(body.note ?? "").trim().slice(0, 80);
        if (body.text !== undefined) sample.text = String(body.text ?? "").trim().slice(0, 500);
        return sample;
      });
      sendJson(res, 200, { sample: updated });
      return;
    }
    const removed = mutateStore((store) => {
      const idx = store.samples.findIndex((s) => s.id === id);
      if (idx === -1) throw new HttpError(404, "找不到这个声音样本");
      return store.samples.splice(idx, 1)[0];
    });
    const file = path.join(voiceHome, removed.file);
    for (const target of [file, removed.rawFile ? path.join(voiceHome, removed.rawFile) : ""]) {
      if (target && existsSync(target)) {
        try {
          unlinkSync(target);
        } catch {
          // 文件删不掉时清单已移除，记录即可
        }
      }
    }
    sendJson(res, 200, { ok: true, removed });
    return;
  }

  if (method === "POST" && pathname === "/api/preview") {
    const body = await readJson(req);
    const result = await createPreview(body);
    sendJson(res, 200, result);
    return;
  }

  if (method === "POST" && pathname === "/api/verify") {
    const body = await readJson(req);
    const file = typeof body.file === "string" ? path.basename(body.file) : "";
    if (!file || !/^[\w.-]+\.wav$/.test(file)) throw new HttpError(400, "缺少要校验的音频文件名");
    const abs = path.join(outDir, file);
    if (!existsSync(abs)) throw new HttpError(404, "音频文件不存在");
    const r = await runVoice(["verify", "--audio", abs, "--lang", "zh", "--json"], 5 * 60 * 1000);
    const parsed = parseJsonOutput(r.stdout);
    if (r.code !== 0 || !parsed) {
      const detail = (r.stderr || r.stdout || "").trim().split("\n").slice(-3).join(" ");
      throw new HttpError(500, `回听失败：${detail || `退出码 ${r.code}`}`);
    }
    sendJson(res, 200, { file, text: parsed.text });
    return;
  }

  m = /^\/api\/outputs\/([^/]+)$/.exec(pathname);
  if (method === "GET" && m) {
    const name = path.basename(decodeURIComponent(m[1]));
    if (!/^[\w.-]+\.wav$/.test(name)) throw new HttpError(400, "文件名不合法");
    await sendFile(res, path.join(outDir, name), "audio/wav", req);
    return;
  }

  throw new HttpError(404, "没有这个接口");
}

function parsePort(argv: string[]): number {
  const i = argv.indexOf("--port");
  const raw = i >= 0 ? argv[i + 1] : process.env.PORT;
  if (raw === undefined || raw === "") return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new HttpError(400, `端口不合法：${raw}`);
  }
  return port;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log(USAGE);
    return;
  }
  let port: number;
  try {
    port = parsePort(argv);
  } catch (e) {
    console.error(`错误：${e instanceof Error ? e.message : e}`);
    process.exit(2);
  }
  if (!existsSync(voiceTs)) {
    console.error(`错误：找不到 ${voiceTs}。请确认 voice-studio 位于 AgentToolbox 仓库的 features/ 下。`);
    process.exit(1);
  }
  const ffmpeg = spawnSync("ffmpeg", ["-version"], { encoding: "utf8" });
  if (ffmpeg.error) {
    console.error("错误：没有找到 ffmpeg，无法转码音频。先运行 brew install ffmpeg。");
    process.exit(1);
  }
  mkdirSync(samplesDir, { recursive: true });
  mkdirSync(outDir, { recursive: true });
  cleanupOldPreviews();

  const server = http.createServer((req, res) => {
    route(req, res).catch((e) => {
      const status = e instanceof HttpError ? e.status : 500;
      const message = e instanceof Error ? e.message : String(e);
      if (!res.headersSent) {
        sendJson(res, status, { error: message });
      } else {
        res.end();
      }
      if (status === 500) console.error(`[error] ${req.method} ${req.url}: ${message}`);
    });
  });
  server.on("error", (e: NodeJS.ErrnoException) => {
    if (e.code === "EADDRINUSE") {
      console.error(`错误：端口 ${port} 已被占用，换一个端口：bun studio.ts --port ${port + 1}`);
    } else {
      console.error(`错误：无法启动服务：${e.message}`);
    }
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => {
    console.log(`Voice Studio 已启动：http://127.0.0.1:${port}`);
    console.log(`语音目录：${voiceHome}`);
    console.log(`样本清单：${samplesFile}`);
    console.log("按 Ctrl+C 停止。");
  });
}

try {
  main();
} catch (e) {
  console.error(`错误：${e instanceof Error ? e.message : e}`);
  process.exit(1);
}
