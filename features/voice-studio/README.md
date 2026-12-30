# Voice Studio（本地声音录制与管理）

在浏览器里录制、上传、试听、管理自己的声音样本，并可直接用某个声音生成试听。配合 `skills/voice-tts` 使用：这里管样本，合成推理交给 `voice-tts` 的脚本。

## 启动

```bash
bun features/voice-studio/studio.ts              # 默认 http://127.0.0.1:47831
bun features/voice-studio/studio.ts --port 9000  # 换端口（也可用环境变量 PORT）

# 也可以从 voice-tts 的命令行入口启动，--open 会自动用默认浏览器打开界面
bun skills/voice-tts/scripts/voice.ts studio
bun skills/voice-tts/scripts/voice.ts studio --port 9000 --open
```

默认端口 `47831`，故意选了不常用的端口，避开 3000、5173、8000、8080、8765 这类开发工具常用端口，减少冲突。启动后在浏览器打开终端打印的地址（只监听 `127.0.0.1`，不对局域网开放）。按 `Ctrl+C` 停止。

依赖：`bun`（Node.js 22.18+ 也能运行）、`ffmpeg` 与 `ffprobe`（转码与音量检测）。录音/上传/管理不依赖推理环境；页面上的「生成试听」「回听校验」需要先按 `skills/voice-tts/SKILL.md` 运行过 `voice.ts setup`。

## 界面功能

- **录制新声音**：上方有提词器，内置 4 段不同场景的示例文稿（通用口播、日常分享、产品介绍、故事片段），可「换一段」或选「自定义…」自己输入文字；旁边按字数估算朗读时长（约每秒 4 字），偏短/偏长会提示。选择麦克风后点「开始录音」，有 3 秒准备倒计时再开始；录音时显示计时、电平条和时长进度条（10–30 秒推荐区为绿色，超过 30 秒变提示色），并实时提示「再读约几秒」「时长合适」「可以停止」；最长 60 秒自动停止。录完可回放、填写名称和备注后保存，或重录/放弃。
- **上传已有音频**：点「上传已有音频」选择文件，或把 wav / m4a / mp3 拖到录音卡片里。
- **自动清理与检查**：保存时先将原始转码文件备份到 `samples/_raw/<id>.wav`，再自动裁去头尾空白与孤立杂音脉冲、做 `85 Hz` 二阶高通、峰值归一化到 `-3 dBFS`，并给出时长、平均音量、峰值、信噪比（`snrDb`）、`55 Hz` 轰鸣（`hum55Pct`）与窄带电子音提示（提示不影响保存）。**先清理再跑 Whisper 转写**逐字稿存入 `text` 字段（保证音文严格一致，供 `qwen` 克隆使用，转写失败不影响保存）。
- **我的声音**：列出所有样本（含文稿），可播放、重命名、改备注/文稿、删除（会连同音频文件一起删）。
- **用声音生成试听**：选声音、模型（`voxcpm` / `qwen` / `zonos`）、输入文字，生成后可直接播放；点「回听校验」用 Whisper 转写，检查有没有念错。`qwen` 克隆需要参考音频的逐字稿，保存样本时会自动用 Whisper 转写并存入 `text` 字段，可在「重命名 / 改备注 / 文稿」里修改。

## 存储位置

所有文件都在 `$VOICE_HOME`（默认 `~/voice_tools`）下：

| 路径 | 内容 |
|---|---|
| `samples/<id>.wav` | 清理后的样本音频（48kHz 单声道 wav，已高通、裁头尾并归一化） |
| `samples/_raw/<id>.wav` | 原始转码备份（方便无损回退或重处理；删样本时会一并删除） |
| `samples.json` | 样本清单（唯一数据源，由 studio.ts 修改） |
| `out/preview-*.wav` | 生成的试听音频，启动时自动清理超过 24 小时的 |

声音样本是本机个人资产（体积大、不进 git），所以放在 `VOICE_HOME` 而不是仓库的 `data/`。

### samples.json 字段

```json
{
  "version": 1,
  "samples": [
    {
      "id": "s-mxx0h4ua-8ac2",
      "name": "口播-日常",
      "file": "samples/s-mxx0h4ua-8ac2.wav",
      "note": "普通话、正常语速",
      "text": "大家好，欢迎收听今天的口播。……",
      "createdAt": "2026-12-21T08:26:50.546Z",
      "durationSec": 18.4,
      "sampleRate": 48000,
      "channels": 1,
      "meanVolumeDb": -19.2,
      "maxVolumeDb": -1.8,
      "warnings": []
    }
  ]
}
```

| 字段 | 说明 |
|---|---|
| `id` | 自动生成，文件名用它，重命名不改文件名 |
| `name` | 显示名，清单内唯一，最多 40 字；`voice.ts --sample` 用它 |
| `file` | 相对 `VOICE_HOME` 的路径 |
| `note` | 备注，最多 80 字 |
| `text` | 参考音频的逐字稿（保存时用 Whisper 自动转写，可改），最多 500 字；`qwen` 克隆必填 |
| `createdAt` | ISO 时间 |
| `durationSec` / `sampleRate` / `channels` | 保存时探测 |
| `meanVolumeDb` / `maxVolumeDb` | 保存时用 ffmpeg volumedetect 测的音量 |
| `warnings` | 保存时给出的质量提示 |

## 与命令行配合

```bash
# 列出声音库里的样本
bun skills/voice-tts/scripts/voice.ts samples

# 直接按名称用某个声音克隆
bun skills/voice-tts/scripts/voice.ts gen --model voxcpm --text-file script.txt --sample 口播-日常

# 用文件路径也可以
bun skills/voice-tts/scripts/voice.ts gen --model voxcpm --text "大家好。" --ref ~/voice_tools/samples/<id>.wav
```

## HTTP 接口

界面用的接口，脚本化调用也可用（返回 JSON，出错时 `{ "error": "中文说明" }`）：

| 方法与路径 | 说明 |
|---|---|
| `GET /api/status` | 环境与模型状态（即 `voice.ts status --json`） |
| `GET /api/samples` | 样本列表，附 `fileExists` |
| `POST /api/samples` | 上传音频：请求体为音频二进制，`Content-Type` 为 `audio/webm`、`audio/wav`、`audio/mp4` 等；`X-Sample-Name`、`X-Sample-Note` 为 URL 编码的请求头；保存时自动转写逐字稿存入 `text` |
| `PATCH /api/samples/<id>` | 修改 `name` / `note` / `text`（逐字稿，最多 500 字），JSON 请求体 |
| `DELETE /api/samples/<id>` | 删除样本及音频文件 |
| `GET /api/samples/<id>/audio` | 播放样本 wav，支持 Range |
| `POST /api/preview` | 生成试听：`{ sampleId, model, text, instruct? }`；`model` 为 `voxcpm` / `qwen` / `zonos`，`qwen` 要求样本已有 `text` 逐字稿，缺失返回 400 |
| `POST /api/verify` | 回听校验：`{ file }`（`out/` 下的 wav 文件名） |
| `GET /api/outputs/<file>` | 播放 `out/` 下的试听 wav |

## 约束

- 只监听 `127.0.0.1`；服务不做登录鉴权，不要改成对外监听。
- 上传音频超过 90 秒直接拒绝；建议 10–30 秒。
- 样本名称唯一，重名返回 409。
- 同一时间只处理一个试听生成任务，重复点击返回 409。
- 只录制本人或已获授权的音色；对外发布 AI 合成内容时标注。
- 删除样本不可恢复，界面会二次确认；脚本里删 `samples/` 下文件前先征得用户同意。
