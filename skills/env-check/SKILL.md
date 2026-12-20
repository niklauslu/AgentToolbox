---
name: env-check
description: 检查本机是否具备运行 AI Agent 及其技能所需的开发环境（Git、Node.js、Bun、Python、GitHub 与 npm registry 连通性，以及 uv、pnpm、ffmpeg、Docker、Java 等可选项），并在用户希望修复时给出对应系统的安装命令。用户提到检查环境、体检环境、环境是否就绪、缺什么工具、装不了某个技能、帮忙装某个开发工具时使用。
agent_created: true
---

# Agent 开发环境体检

逐项检查本机环境，给出缺失项和对应的修复方法。检查逻辑全部在脚本里，结果以固定格式输出，避免每次临时拼命令。

## 检查步骤

1. 运行体检脚本。脚本位于本 skill 的 `scripts/check.sh`：

   ```bash
   bash scripts/check.sh
   ```

   默认输出一段汇总加逐项结果。需要程序处理时加 `--tsv`，每行一项、制表符分隔，依次是：检查项 id、分组、名称、状态、结果、说明。

2. 只查部分项目时用 `--only` 或 `--skip`，参数是逗号分隔的检查项 id：

   ```bash
   bash scripts/check.sh --only git,node,bun
   bash scripts/check.sh --skip docker,java
   ```

3. 向用户汇报结果。先说未通过的必备项，再说可选项，信息项只在用户关心时提。不要逐行照抄脚本输出。

## 结果怎么读

| 状态 | 含义 |
|---|---|
| 通过 | 已就绪，结果一栏是版本号或耗时 |
| 缺失 | 没有安装，或者只有系统自带的占位程序 |
| 警告 | 已安装但不可用，说明一栏写了原因 |
| 失败 | 网络不可达 |

- **必备**（分组 `required`）：Git、Node.js / npm / npx、Bun、Python 3 / pip3、GitHub 可达、npm registry 可达。有任何一项未通过，脚本退出码为 1。
- **可选**（分组 `optional`）：uv、pnpm、GitHub CLI、ffmpeg、Docker、Java。按用户要做的事情判断是否需要。
- **信息**（分组 `info`）：系统版本、shell 与 PATH、代理变量、磁盘剩余空间、命令行工具。只展示，不算通过或不通过；磁盘剩余不足 10 GiB 时显示警告。

## 修复缺失项

用户希望修复时，按 `references/fixes.md` 给出对应系统的安装命令，遵守以下约束：

- 先告诉用户打算执行什么命令，得到同意后再执行。涉及 `sudo` 或系统级安装时必须确认。
- 不要修改用户 shell 配置里已有的 PATH，不要删除任何配置目录。
- 不要重复安装已有的工具；用户已有同类工具时先问是否保留（例如 Docker Desktop 与 OrbStack）。
- 安装完成后重新运行 `bash scripts/check.sh --only <检查项id>` 验证，并把输出原样贴给用户。

## 检查项 id

`os`、`shell`、`proxy`、`disk`、`clt`、`git`、`node`、`bun`、`python`、`net-github`、`net-npm`、`uv`、`pnpm`、`gh`、`ffmpeg`、`docker`、`java`

## 适用范围

脚本面向 macOS 和 Linux，只依赖 bash 3.2 及以上和系统自带的 `curl`、`df`。Windows 未适配。
