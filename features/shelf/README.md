# 技能收藏（shelf）

管理收藏和推荐的 Agent 技能：清单存在 `data/shelf.json`，通过 `shelf.ts` 查看、搜索、添加，安装时调用 skills.sh 官方命令行（`npx skills`）。这是工具箱的一个功能，不是 skill；Agent 也可以直接调用这个脚本，规则见「给 Agent 的约束」。

## 用法

```bash
bun features/shelf/shelf.ts <命令> [选项]
```

脚本只依赖 Bun（Node.js 22.18 及以上也能直接运行），不需要安装依赖。仓库被移动或克隆到别处时，设置环境变量 `AGENT_TOOLBOX_HOME` 指向仓库根目录。

### list：列出收藏

```bash
bun features/shelf/shelf.ts list                 # 全部
bun features/shelf/shelf.ts list --recommended   # 只看推荐
bun features/shelf/shelf.ts list --tag 文档      # 按标签筛选
bun features/shelf/shelf.ts list --json          # 机器可读输出
```

### search：在收藏里搜索

```bash
bun features/shelf/shelf.ts search pdf
```

在名称、来源、技能名、收藏理由和标签里做不区分大小写的包含匹配。

### add：添加一条收藏

```bash
bun features/shelf/shelf.ts add <owner/repo> --why "收藏理由" [选项]
```

| 选项 | 说明 |
|---|---|
| `--why <理由>` | 必填，一句话写清为什么收藏 |
| `--skill <名称>` | 仓库内的技能名；省略表示整个仓库 |
| `--name <名称>` | 清单里的名字；默认取技能名，没有技能名时取仓库名 |
| `--tag <标签>` | 可重复，添加多个标签 |
| `--recommended` | 标为推荐 |

示例：

```bash
bun features/shelf/shelf.ts add anthropics/skills --skill pdf --why "处理 PDF 文档的官方技能" --tag 文档 --recommended
bun features/shelf/shelf.ts add vercel-labs/skills --skill find-skills --why "帮你找合适的技能" --tag 元技能 --recommended
bun features/shelf/shelf.ts add anthropics/skills --why "官方技能合集" --tag 文档
```

同一个来源的同一个技能不能重复添加，名称也不能重复；不确定技能名时，先用 `npx -y skills@latest add <owner/repo> -l` 列出仓库里的技能。

### install：安装

```bash
bun features/shelf/shelf.ts install pdf                    # 安装指定收藏
bun features/shelf/shelf.ts install pdf find-skills        # 一次安装多个
bun features/shelf/shelf.ts install --recommended          # 安装全部推荐项
bun features/shelf/shelf.ts install pdf --project          # 装到当前项目（默认全局）
bun features/shelf/shelf.ts install pdf --agent claude-code,cursor
```

脚本实际执行的是：

```
npx -y skills@latest add <source> -s <skill> -g -y
```

- 不指定 `--agent` 时由 skills.sh 决定装到哪些 Agent（检测到的 Agent 或上次选择过的）；`--agent '*'` 表示全部已知 Agent。
- 条目没有 `skill`（整个仓库）时，`-s` 传 `*`。
- 每一项单独调用一次，任何一项失败即停止并返回非零退出码。

### remove：从清单删除

```bash
bun features/shelf/shelf.ts remove pdf
```

只删除清单里的记录，不会卸载已经装到磁盘上的技能；卸载用 `npx -y skills@latest remove <名称>`。

### doc：生成 Markdown 清单

```bash
bun features/shelf/shelf.ts doc                 # 写到 docs/shelf.md
bun features/shelf/shelf.ts doc --out /tmp/a.md # 写到指定位置
```

按条目的第一个标签分类，每类一张表（名称、推荐、来源、仓库内技能、收藏理由、标签），有推荐项时顶部单列一节「推荐」，没有标签的条目归入「未分类」。`add` 和 `remove` 执行后会自动同步 `docs/shelf.md`，不需要手动运行。

Markdown 只是给人看的视图，`data/shelf.json` 是唯一数据源；要调整分类或理由，改 JSON 后重新运行 `doc`，或删除后用 `add` 重新添加。

## 数据文件

`data/shelf.json` 是唯一数据源，`docs/shelf.md` 是由脚本生成的 Markdown 视图。字段说明见根目录 [README](../../README.md#数据文件) 与 [docs/CONVENTIONS.md](../../docs/CONVENTIONS.md#6-数据文件)。只通过脚本修改，不要手工编辑。

## 输出与退出码

- 默认输出给人读的文本；`list`、`search` 支持 `--json`。
- 退出码：`0` 成功；`1` 执行失败（清单里没有该条目、添加重复、安装失败等）；`2` 参数错误。错误信息写到标准错误。

## 给 Agent 的约束

Agent 可以按 `SKILL.md` 之外的方式直接调用本脚本时，遵守以下规则：

- `install`、`remove` 之前先把要操作的条目（名称、来源）列给用户，得到同意后再执行；`list`、`search`、`add` 可以直接做，但 `add` 之前同样要让用户确认收藏理由。
- `remove` 只删清单，不卸载磁盘上的技能。
- 找不到新技能时，用 `npx -y skills@latest find` 在 skills.sh 上搜索。
