---
name: voice-tts
description: 在本机用开源模型把文字转成语音（TTS），也支持用一段参考音频克隆音色。可以只给文字直接生成口播（默认音色、内置音色，或用文字描述音色和风格），也可以给参考音频做声音克隆；支持中文、英文、日文、韩文等 10–43 种语言，并可用 Whisper 回听校验有没有念错、把音频或视频识别成带时间轴的字幕（SRT/VTT）。用户提到文字转语音、文本生成语音、TTS、配音、口播、朗读、念稿、生成音频、做音频、克隆声音、复刻音色、换音色、多语言配音、本地语音合成、检查语音有没有念对、生成字幕、字幕文件、SRT、VTT、时间轴、视频字幕、语音转文字、转写、听写时使用。
agent_created: true
---

# 本地文本转语音与声音克隆

用本机的 Apple Silicon MLX 模型把文字合成为 wav 音频：直接给文字就能生成，也可以提供参考音频克隆音色。推理和参数处理都在脚本里，按下面的命令调用即可。

## 检测与安装

以下命令都在本 skill 目录（仓库里是 `skills/voice-tts/`）下执行。环境准备分「检测 → 装依赖 → 装模型」三步，凡是要写用户机器、联网下载的操作，先向用户说明并征得同意。

1. **检测**：运行 `status`，一次看完平台、`uv`、`ffmpeg`、虚拟环境与 `mlx-audio` 版本、磁盘可用空间、模型目录与输出目录以及每个模型是否已下载：

   ```bash
   bun scripts/voice.ts status
   ```

2. **装系统依赖**：只在 Apple Silicon Mac 上可用。`status` 显示 `uv` 或 `ffmpeg` 未安装时，按 env-check skill 的修复命令安装（`brew install uv`、`brew install ffmpeg`）；脚本本身需要 `bun`。
3. **装推理环境**：`status` 显示虚拟环境未创建时运行 `setup`，在 `~/voice_tools/.venv` 创建 Python 3.12 虚拟环境并安装 `mlx-audio`（约 480 MB）：

   ```bash
   bun scripts/voice.ts setup
   ```

4. **装模型**：不需要单独安装。首次用某个模型 `gen` 时自动下载权重（1.3–3.2 GB），开始前告诉用户大概多大、需要等待；下载完成后可再跑 `status` 确认已就绪。

文件都在哪：

所有文件都在 `~/voice_tools` 下（环境变量 `VOICE_HOME` 可整体改到别处）：

| 内容 | 路径 |
|---|---|
| 虚拟环境（`mlx-audio` 和 Python 依赖） | `$VOICE_HOME/.venv` |
| 模型权重 | `$VOICE_HOME/models/models--<组织>--<模型>`（脚本通过 `HF_HUB_CACHE` 指到这里，不用 `~/.cache/huggingface`） |
| 默认输出音频 | `$VOICE_HOME/out/`（`--out` 可指定别处） |
| 声音样本（录音/上传的参考音频） | `$VOICE_HOME/samples/` 与清单 `$VOICE_HOME/samples.json`，由 voice-studio 管理 |
| `uv` 包缓存 | `~/.cache/uv`，各项目共用，可删但下次会重新下载 |

`VOICE_HOME` 默认 `~/voice_tools`。删模型就是删 `$VOICE_HOME/models/` 下对应的 `models--*` 目录。

## 用法一：直接生成语音（不需要参考音频）

只给文字，模型用自己的默认音色或内置音色：

```bash
# 默认音色（不写 --out 时输出到 ~/voice_tools/out/voice-<时间>.wav）
bun scripts/voice.ts gen --model zonos --text "大家好，欢迎收听今天的口播。"

# zonos 选内置音色：先列出音色，中文有 meilin（女）、haoran（男）
bun scripts/voice.ts voices
bun scripts/voice.ts gen --model zonos --voice meilin --text "大家好，欢迎收听今天的口播。"

# voxcpm 用文字描述音色或风格
bun scripts/voice.ts gen --model voxcpm --instruct "温柔知性的女声，语速稍慢" --text "大家好，欢迎收听今天的口播。"

# 长文稿从文件读入，--out 指定输出文件
bun scripts/voice.ts gen --model voxcpm --text-file script.txt --out ~/voice_tools/out/episode.wav
```

## 用法二：克隆音色（给参考音频）

加 `--ref <音频>` 即可，参考音频 10–30 秒干净人声：

```bash
bun scripts/voice.ts gen --model voxcpm --text-file script.txt --ref ~/voice-sample.wav --out ~/voice_tools/out/episode.wav
bun scripts/voice.ts gen --model voxcpm --text "这是我的口播稿。" --ref ~/voice-sample.wav
bun scripts/voice.ts gen --model zonos --text "这是我的口播稿。" --ref ~/voice-sample.wav
# qwen 必须同时给参考音频的逐字稿（--ref-text），脚本会自动做响度归一化
bun scripts/voice.ts gen --model qwen --text "这是我的口播稿。" --ref ~/voice-sample.wav --ref-text "参考音频里的原话"
```

用户在声音库里管理过自己的声音（用 `features/voice-studio` 录制或上传，见其 README）时，可以按名称直接调用，不用记文件路径（保存样本时会自动用 Whisper 转写逐字稿）：

```bash
bun scripts/voice.ts samples                                   # 列出已有声音样本
bun scripts/voice.ts gen --model voxcpm --text-file script.txt --sample 口播-日常
bun scripts/voice.ts gen --model qwen --text-file script.txt --sample 口播-日常
```

## 回听校验

交付前用 Whisper 转写生成的音频，和原稿对照是否念错：

```bash
bun scripts/voice.ts verify --audio ~/voice_tools/out/episode.wav --lang zh
```

## 音频转字幕（带时间轴）

把音频或视频里的人声识别成带时间轴的字幕，可导入剪映、Premiere、Final Cut 等剪辑软件：

```bash
# 默认输出与输入同目录同名的 .srt
bun scripts/voice.ts subtitle --audio ~/voice_tools/out/episode.wav --lang zh

# 视频文件直接识别，同时输出 srt 和 vtt，指定输出基名
bun scripts/voice.ts subtitle --audio video.mp4 --lang zh --format srt,vtt --out ~/voice_tools/out/video

# 不写 --lang 自动识别语言；专有名词用 --prompt 提示
bun scripts/voice.ts subtitle --audio video.mp4 --prompt "品牌名、产品名"
```

默认按句切分，中文单条最多 18 字、其他语言 42 字，单条最长 6 秒；`--max-chars`、`--max-duration` 可调，`--json` 输出每条时间与文字。识别偶尔有同音字或句尾多词，交付前提醒用户核对；细节见 `references/subtitles.md`。

## 选模型

| 模型 | 体积 | 语种 | 什么时候用 |
|---|---|---|---|
| `voxcpm` | 3.2 GB | 30 | 主力（推荐）：中文口播和克隆默认用它，克隆不需要逐字稿，支持 `--instruct` 描述音色 |
| `qwen` | 2.9 GB | 10 | Qwen3-TTS 1.7B 克隆：中文自然度高、速度快，但**必须给参考音频的逐字稿**（`--ref-text` 或样本文稿），输出 24kHz |
| `zonos` | 1.3 GB | 43 | 最快最轻，多语言、内置音色试听 |

用户没说选哪个时：中文口播和克隆默认用 `voxcpm`；用户点名要 qwen / Qwen3-TTS，或追求更自然的克隆效果时用 `qwen`（先用 `voice.ts samples` 确认样本文稿，没有就用 `--ref-text` 补上）；多语言或想快速出样用 `zonos`。细节见 `references/models.md`。

## 参数速查

- `--model`：必填，`voxcpm` / `qwen` / `zonos`。
- `--text` 与 `--text-file`：二选一，UTF-8 文本。
- `--out`：输出 wav，省略时写到 `$VOICE_HOME/out/voice-<时间>.wav`（`VOICE_HOME` 默认 `~/voice_tools`）。
- `--ref`：参考音频（克隆用）；`--sample <名称>`：用声音库里的样本克隆，与 `--ref` 二选一。
- `--ref-text`：参考音频的逐字稿，仅 `qwen`；用 `--sample` 时自动取样本文稿。
- `--voice`：内置音色，仅 `zonos`；`--instruct`：音色或风格描述，仅 `voxcpm`。
- `--timesteps`：扩散步数，仅 `voxcpm`，默认 10。
- `--chunk-chars`：超过该字数按句切分再拼接（`voxcpm` 默认 **`60`**，其他默认 `120`；0 为不切；单句超长时按 `，：、` 二次切分）。
- `--no-gate`：关闭合成单块声学门禁与自动重抽（默认开启：`85 Hz` 高通 + 检查削波、信噪比、55 Hz 轰鸣、880 Hz 窄带电子音、高频嘶噪与音量漂移，不达标自动重抽）。
- `--max-retries`：门禁未通过时的最大尝试次数，默认 `4`。
- `--json`：输出 JSON（`gen` 含 `out`、`durationSec`、`rtf`、`chunks`、`retries`、`warnings` 等）。
- 退出码：0 成功，1 执行失败，2 参数错误。

## 规则

- 执行 `setup`、首次下载模型权重、删除 `$VOICE_HOME/models/` 或 `$VOICE_HOME/samples/` 下任何目录/样本前先向用户说明并征得同意。
- 要录制或管理用户自己的声音，引导用户运行 `bun scripts/voice.ts studio --open` 打开本地界面（默认 http://127.0.0.1:47831；`--port` 可换端口，详见 `features/voice-studio/README.md`）。
- 一次只跑一个模型；内存不足时从 `voxcpm` 换到更小的 `zonos`。
- 长文稿默认分段生成；要各段音色一致，给参考音频或 `zonos --voice`、`voxcpm --instruct`。
- 生成后向用户报告输出文件路径、时长和 RTF；中文长稿建议 `verify` 回听。**注意 Whisper 分辨不了同字多音字**（如「长/重/得/数/弹」读错仍会转写成原字），高风险句需人耳听审；若 `verify` 发现句首/句尾多出幻觉虚字、吞字或读错词，换同义说法（或只改 TTS 文本用单音同音字）重生成。
- 生成字幕后提醒用户核对同音字和句尾多词；专有名词听错时加 `--prompt` 重跑，不要静默交付未核对的长字幕。
- 克隆只用本人或已获授权的音色；对外发布提醒用户标注 AI 合成。
- 下载报 SSL / ConnectError / LocalEntryNotFound 时，先重试一次，仍失败则 `export HF_ENDPOINT=https://hf-mirror.com` 后再试。

## 参考

- `references/models.md`：模型对比、实测数据、已排除方案。
- `references/voice-sample.md`：参考音频怎么录、文稿怎么准备、常见问题排错、目录与缓存。
- `references/subtitles.md`：字幕命令选项、切分规则、实测速度、校对与排错。
- `features/voice-studio/README.md`：录制与管理声音样本的本地界面。
