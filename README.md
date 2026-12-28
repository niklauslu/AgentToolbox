# AgentToolbox

给 AI Agent 用的工具箱仓库：脚本、skill 和文档都放在仓库里，跟着 git 走。目前包含环境体检、技能收藏和本地语音工具。

仓库里有两类内容，按用途区分：

- **`skills/`**：给 Agent 的指导，告诉 Agent 某件事该怎么做。每个 skill 可以单独用 skills.sh 安装到 Agent 的技能目录。
- **`features/`**：工具箱自身的功能，由脚本加说明文档组成，不安装、直接运行。

## 仓库结构

```
AgentToolbox/
├── README.md                  本文件：仓库说明、内容索引、用法
├── docs/
│   ├── CONVENTIONS.md         仓库约定：skill 怎么写、脚本用什么语言、数据怎么存
│   └── shelf.md               技能收藏清单（Markdown 视图，由脚本生成）
├── data/
│   └── shelf.json             技能收藏清单（唯一数据源）
├── features/                  工具箱功能（脚本 + 文档，不是 skill）
│   ├── shelf/
│   │   ├── README.md          技能收藏的完整用法
│   │   └── shelf.ts
│   └── voice-studio/
│       ├── README.md          声音录制与管理的完整用法
│       ├── index.html         界面
│       └── studio.ts          本地服务（只监听 127.0.0.1）
└── skills/                    给 Agent 的 skill，可单独安装
    ├── env-check/
    │   ├── SKILL.md
    │   ├── scripts/check.sh
    │   └── references/fixes.md
    ├── voice-tts/
    │   ├── SKILL.md
    │   ├── scripts/voice.ts   环境、模型管理与合成入口
    │   ├── scripts/tts.py     推理脚本（在虚拟环境里运行）
    │   ├── scripts/subtitle.py 语音识别与字幕生成
    │   └── references/
    │       ├── models.md      模型对比与实测
    │       ├── voice-sample.md 录音、文稿与排错
    │       └── subtitles.md   字幕选项、切分规则与校对
    └── screen-recording/
        ├── SKILL.md           看、录、操作屏幕的完整流程与踩坑
        └── scripts/record.sh  ffmpeg 录制指定显示器（带光标）
```

## 内容一览

| 名称 | 类型 | 状态 | 做什么 | 入口 |
|---|---|---|---|---|
| `env-check` | skill | 可用 | 检查本机开发环境（Git、Node.js、Bun、Python、网络等），给出修复命令 | `skills/env-check/SKILL.md` |
| `shelf` | 功能 | 可用 | 技能收藏：查看、搜索、添加、标推荐，安装收藏的技能 | `features/shelf/README.md` |
| `voice-tts` | skill | 可用 | 本地文本转语音与声音克隆（Apple Silicon MLX：VoxCPM2、Qwen3-TTS、ZONOS3-Mini），含回听校验与音频/视频转带时间轴字幕（SRT/VTT） | `skills/voice-tts/SKILL.md` |
| `screen-recording` | skill | 可用 | macOS 多屏的看（截指定屏）、录（ffmpeg 带光标录屏）、操作（ZCode Computer Use 语义级操控应用），含两类授权引导与实测踩坑 | `skills/screen-recording/SKILL.md` |
| `voice-studio` | 功能 | 可用 | 本地声音管理界面：浏览器录音、上传、试听、命名、删除，用选中的声音生成试听 | `features/voice-studio/README.md` |

## 怎么用

### skill：让 Agent 使用

方式一，Agent 直接读仓库里的 `SKILL.md`。在对话里把仓库路径告诉 Agent（默认位置 `~/CODE/github.com/niklauslu/AgentToolbox`），Agent 读对应 skill 后按说明运行脚本。适合本机使用，改动立即生效。

方式二，推送到 GitHub 之后，按单个 skill 安装到 Agent 的技能目录：

```bash
npx skills add <GitHub 账号>/AgentToolbox --skill env-check -g -y
```

环境体检：

```bash
bash skills/env-check/scripts/check.sh            # 文本结果
bash skills/env-check/scripts/check.sh --tsv      # 制表符分隔，供程序处理
bash skills/env-check/scripts/check.sh --only git,bun
```

本地语音（文本转语音与声音克隆）：

```bash
bun skills/voice-tts/scripts/voice.ts status                                     # 检查环境与已下载模型
bun skills/voice-tts/scripts/voice.ts setup                                      # 首次创建虚拟环境并安装 mlx-audio
bun skills/voice-tts/scripts/voice.ts models                                     # 列出模型
bun skills/voice-tts/scripts/voice.ts voices                                     # ZONOS3 内置音色
bun skills/voice-tts/scripts/voice.ts gen --model zonos --voice meilin --text "大家好，欢迎收听今天的口播。"
bun skills/voice-tts/scripts/voice.ts gen --model voxcpm --instruct "温柔知性的女声" --text "大家好。"
bun skills/voice-tts/scripts/voice.ts samples                                    # 列出声音库里的样本
bun skills/voice-tts/scripts/voice.ts gen --model voxcpm --text-file script.txt --sample 口播-日常
bun skills/voice-tts/scripts/voice.ts gen --model voxcpm --text-file script.txt --ref ~/voice-sample.wav --out ~/voice_tools/out/episode.wav
bun skills/voice-tts/scripts/voice.ts gen --model qwen --text "这是我的口播稿。" --ref ~/voice-sample.wav --ref-text "参考音频里的原话"
bun skills/voice-tts/scripts/voice.ts verify --audio ~/voice_tools/out/episode.wav --lang zh     # Whisper 回听校验
bun skills/voice-tts/scripts/voice.ts subtitle --audio ~/voice_tools/out/episode.wav --lang zh   # 生成带时间轴的 srt 字幕
bun skills/voice-tts/scripts/voice.ts subtitle --audio video.mp4 --format srt,vtt --out ~/voice_tools/out/video
```

完整说明见 [skills/voice-tts/SKILL.md](skills/voice-tts/SKILL.md)。

### 功能：直接运行脚本

技能收藏：

```bash
bun features/shelf/shelf.ts list
bun features/shelf/shelf.ts add anthropics/skills --skill pdf --why "处理 PDF 文档" --tag 文档 --recommended
bun features/shelf/shelf.ts install pdf
bun features/shelf/shelf.ts install --recommended
bun features/shelf/shelf.ts doc                   # 重新生成 docs/shelf.md
```

完整命令见 [features/shelf/README.md](features/shelf/README.md)。

声音录制与管理（Web UI）：

```bash
bun features/voice-studio/studio.ts              # 启动后浏览器打开 http://127.0.0.1:47831
bun features/voice-studio/studio.ts --port 9000  # 换端口
bun skills/voice-tts/scripts/voice.ts studio --open   # 等价入口：从 voice-tts CLI 启动并自动打开浏览器
```

完整说明见 [features/voice-studio/README.md](features/voice-studio/README.md)。

## 数据文件

`data/shelf.json` 是收藏清单的唯一数据源，只通过 `shelf.ts` 修改；`docs/shelf.md` 是它按分类生成的 Markdown 视图，方便人直接阅读，`add`、`remove` 后自动同步。分类取条目的第一个标签，没有标签的归入「未分类」。

```json
{
  "version": 1,
  "items": [
    {
      "name": "pdf",
      "source": "anthropics/skills",
      "skill": "pdf",
      "why": "处理 PDF 文档",
      "tags": ["文档"],
      "recommended": true,
      "addedAt": "2026-12-20"
    }
  ]
}
```

| 字段 | 必填 | 含义 |
|---|---|---|
| `name` | 是 | 清单内唯一名称，默认取技能名或仓库名 |
| `source` | 是 | 来源仓库，`owner/repo` |
| `skill` | 否 | 仓库内的技能名；省略表示整个仓库 |
| `why` | 是 | 收藏理由，一句话 |
| `tags` | 是 | 标签数组，可为空 |
| `recommended` | 是 | 是否推荐 |
| `addedAt` | 是 | 加入日期，`YYYY-MM-DD` |

## 新增内容

- 给 Agent 的指导 → 做成 skill，放 `skills/<名称>/`。
- 自己用的工具 → 做成功能，放 `features/<名称>/`。
- 需要持久化数据 → 放 `data/<名称>.json`。
- 最后更新本文件的「内容一览」表。

判断标准和详细规范见 [docs/CONVENTIONS.md](docs/CONVENTIONS.md)。

## 运行环境

- `env-check` 的脚本：macOS / Linux，bash 3.2 及以上，只用系统自带命令。
- 其余脚本：TypeScript，用 Bun 运行（Node.js 22.18 及以上也可直接运行），无第三方依赖。
- 安装技能需要 `npx`（随 Node.js 安装）和 `git`。
- `voice-tts`：需要 Apple Silicon（M 系列）Mac、`uv`、`ffmpeg`；所有文件放在 `~/voice_tools`（可用环境变量 `VOICE_HOME` 覆盖）：`.venv` 虚拟环境、`models` 模型权重、`out` 默认输出、`samples` 声音样本与 `samples.json` 清单。
- `voice-studio`：用 Bun 运行，需要 `ffmpeg`（含 `ffprobe`）；只监听 `127.0.0.1`，生成试听时调用 `voice-tts` 的虚拟环境。

## 与容易工具箱的关系

本仓库是**仓库形态**的 Agent 技能与脚本（skills.sh 可整包安装：`npx skills add niklauslu/AgentToolbox`）；「容易工具箱」（easy-creation-hub 的 `apps/toolbox`）是**本机 Web 服务**，管理本机技能目录、从 skills.sh 登记与安装集合。技能收藏的正本能力在容易工具箱，本仓库的 `features/shelf` 是它的轻量过渡实现。

## 规划

- 更多内容按需增加，各自独立目录，互不影响。
