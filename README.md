# AgentToolbox

给 AI Agent 用的工具箱仓库：脚本、skill 和文档都放在仓库里，跟着 git 走。目前包含环境体检和技能收藏，后续继续增加语音工具等。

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
│   └── shelf/
│       ├── README.md          技能收藏的完整用法
│       └── shelf.ts
└── skills/                    给 Agent 的 skill，可单独安装
    └── env-check/
        ├── SKILL.md
        ├── scripts/check.sh
        └── references/fixes.md
```

## 内容一览

| 名称 | 类型 | 状态 | 做什么 | 入口 |
|---|---|---|---|---|
| `env-check` | skill | 可用 | 检查本机开发环境（Git、Node.js、Bun、Python、网络等），给出修复命令 | `skills/env-check/SKILL.md` |
| `shelf` | 功能 | 可用 | 技能收藏：查看、搜索、添加、标推荐，安装收藏的技能 | `features/shelf/README.md` |
| 语音工具 | 待定 | 规划中 | 开源本地语音项目的使用指导与配套检查 | — |

## 怎么用

### skill：让 Agent 使用

方式一，Agent 直接读仓库里的 `SKILL.md`。在对话里把仓库路径告诉 Agent（默认位置 `~/Library/Mobile Documents/com~apple~CloudDocs/AgentToolbox`），Agent 读对应 skill 后按说明运行脚本。适合本机使用，改动立即生效。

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

## 规划

- 开源：后续开源到 GitHub；开源后本仓库地址作为唯一入口，原 easy-creation-hub 里的工具箱废弃说明直接链接到这里。
- 语音工具：为选定的开源本地语音项目编写使用指导，按内容性质放进 `skills/` 或 `features/`。
- 更多内容按需增加，各自独立目录，互不影响。
