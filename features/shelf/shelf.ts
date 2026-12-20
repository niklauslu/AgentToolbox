#!/usr/bin/env bun
/**
 * 技能收藏清单管理：读写 data/shelf.json，安装时调用 skills.sh 官方命令行。
 * 运行：bun features/shelf/shelf.ts <命令> [选项]
 * 清单位置：仓库根目录下的 data/shelf.json；仓库根默认由脚本位置推导，可用环境变量 AGENT_TOOLBOX_HOME 覆盖。
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

interface ShelfItem {
  name: string;
  source: string;
  skill?: string;
  why: string;
  tags: string[];
  recommended: boolean;
  addedAt: string;
}

interface ShelfFile {
  version: number;
  items: ShelfItem[];
}

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = process.env.AGENT_TOOLBOX_HOME || path.resolve(scriptDir, "../..");
const shelfFile = path.join(repoRoot, "data", "shelf.json");
const REPO_RE = /^[\w.-]+\/[\w.-]+$/;

const USAGE = `用法：shelf.ts <命令> [选项]

命令：
  list [--tag <标签>] [--recommended] [--json]   列出收藏
  search <关键词> [--json]                        在收藏里搜索
  add <owner/repo> --why <理由> [选项]            添加一条收藏
      --skill <名称>     仓库内的技能名（省略表示整个仓库）
      --name <名称>      清单里的名字（默认取技能名或仓库名）
      --tag <标签>       可重复
      --recommended      标为推荐
  install <名称...> [--project] [--agent <列表>]   安装收藏的技能（默认装到全局、检测到的 Agent）
  install --recommended [--project] [--agent <列表>]  安装所有推荐项
      --agent <列表>    指定 Agent，逗号分隔（如 claude-code,cursor；'*' 表示全部已知 Agent）
  remove <名称>                                   从清单删除（不卸载已装到磁盘的技能）
  doc [--out <路径>]                              生成 Markdown 清单（默认 docs/shelf.md，按第一个标签分类）

退出码：0 成功；1 失败；2 参数错误`;

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function usageError(message: string): never {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
}

function load(): ShelfFile {
  if (!existsSync(shelfFile)) return { version: 1, items: [] };
  let data: ShelfFile;
  try {
    data = JSON.parse(readFileSync(shelfFile, "utf8")) as ShelfFile;
  } catch (cause) {
    fail(`shelf.json 不是合法的 JSON：${(cause as Error).message}`);
  }
  if (!Array.isArray(data.items)) fail("shelf.json 缺少 items 数组");
  return data;
}

function save(data: ShelfFile): void {
  writeFileSync(shelfFile, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function mdCell(text: string): string {
  return text.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
}

function mdTable(lines: string[], items: ShelfItem[]): void {
  lines.push("| 名称 | 推荐 | 来源 | 仓库内技能 | 收藏理由 | 标签 |");
  lines.push("|---|---|---|---|---|---|");
  for (const item of items) {
    const cells = [
      `\`${item.name}\``,
      item.recommended ? "是" : "—",
      `\`${item.source}\``,
      item.skill ? `\`${item.skill}\`` : "整个仓库",
      mdCell(item.why || "—"),
      item.tags.length ? item.tags.join("、") : "—",
    ];
    lines.push(`| ${cells.join(" | ")} |`);
  }
}

/** 生成 Markdown 清单：按第一个标签分类；有推荐项时顶部单列一节 */
function renderDoc(items: ShelfItem[]): { text: string; categories: number } {
  const groups = new Map<string, ShelfItem[]>();
  for (const item of items) {
    const category = item.tags[0] ?? "未分类";
    const list = groups.get(category);
    if (list) list.push(item);
    else groups.set(category, [item]);
  }
  const lines: string[] = [
    "# 技能收藏清单",
    "",
    "> 本文件由 `bun features/shelf/shelf.ts doc` 从 `data/shelf.json` 生成，不要手工编辑。",
    "",
  ];
  const recommended = items.filter((i) => i.recommended);
  if (!items.length) {
    lines.push("暂无收藏。", "");
    return { text: lines.join("\n"), categories: 0 };
  }
  lines.push(`共 ${items.length} 条收藏，${recommended.length} 条推荐，${groups.size} 个分类。`, "");
  if (recommended.length) {
    lines.push("## 推荐", "");
    mdTable(lines, recommended);
    lines.push("");
  }
  for (const [category, list] of groups) {
    lines.push(`## ${category}（${list.length}）`, "");
    mdTable(
      lines,
      [...list].sort((a, b) => a.name.localeCompare(b.name)),
    );
    lines.push("");
  }
  return { text: lines.join("\n"), categories: groups.size };
}

function writeDoc(outPath?: string): { file: string; categories: number; count: number } {
  const target = outPath ? path.resolve(outPath) : path.join(repoRoot, "docs", "shelf.md");
  const items = load().items;
  const { text, categories } = renderDoc(items);
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, text, "utf8");
  return { file: target, categories, count: items.length };
}

function cmdDoc(rest: string[]): void {
  let outPath: string | undefined;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--out") {
      outPath = rest[(i += 1)];
      if (!outPath) usageError("--out 需要一个路径");
    } else if (arg.startsWith("--")) usageError(`不认识的参数：${arg}`);
    else usageError(`多余的参数：${arg}`);
  }
  const r = writeDoc(outPath);
  console.log(`已生成 ${path.relative(repoRoot, r.file)}（${r.count} 条，${r.categories} 个分类）`);
}

function today(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function label(item: ShelfItem): string {
  const src = item.skill ? `${item.source} / ${item.skill}` : `${item.source}（整个仓库）`;
  const tags = item.tags.length ? `  [${item.tags.join("、")}]` : "";
  const rec = item.recommended ? "[推荐] " : "";
  return `  ${rec}${item.name}  ${src}  —— ${item.why}${tags}`;
}

function filterItems(items: ShelfItem[], opts: { tag?: string; recommended?: boolean }): ShelfItem[] {
  return items.filter((item) => {
    if (opts.recommended && !item.recommended) return false;
    if (opts.tag && !item.tags.includes(opts.tag)) return false;
    return true;
  });
}

function cmdList(rest: string[]): void {
  let tag: string | undefined;
  let recommended = false;
  let json = false;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--tag") tag = rest[(i += 1)];
    else if (arg === "--recommended") recommended = true;
    else if (arg === "--json") json = true;
    else usageError(`不认识的参数：${arg}`);
  }
  const all = load().items;
  const items = filterItems(all, { tag, recommended });
  if (json) {
    console.log(JSON.stringify(items, null, 2));
    return;
  }
  if (!items.length) {
    console.log(all.length ? "没有符合条件的收藏。" : "清单还是空的。用 add 命令添加第一条收藏。");
    return;
  }
  const recCount = items.filter((i) => i.recommended).length;
  console.log(`收藏 ${items.length} 条（推荐 ${recCount} 条）`);
  for (const item of items) console.log(label(item));
}

function cmdSearch(rest: string[]): void {
  const query = rest.find((a) => !a.startsWith("--"));
  const json = rest.includes("--json");
  if (!query) usageError("search 需要一个关键词");
  const q = query.toLowerCase();
  const items = load().items.filter((item) =>
    [item.name, item.source, item.skill ?? "", item.why, ...item.tags].some((field) =>
      field.toLowerCase().includes(q),
    ),
  );
  if (json) {
    console.log(JSON.stringify(items, null, 2));
    return;
  }
  if (!items.length) {
    console.log(`收藏里没有匹配「${query}」的条目。`);
    return;
  }
  console.log(`匹配 ${items.length} 条`);
  for (const item of items) console.log(label(item));
}

function cmdAdd(rest: string[]): void {
  const positionals: string[] = [];
  const tags: string[] = [];
  let skill: string | undefined;
  let name: string | undefined;
  let why: string | undefined;
  let recommended = false;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--skill") skill = rest[(i += 1)];
    else if (arg === "--name") name = rest[(i += 1)];
    else if (arg === "--why") why = rest[(i += 1)];
    else if (arg === "--tag") {
      const t = rest[(i += 1)];
      if (t) tags.push(t);
    } else if (arg === "--recommended") recommended = true;
    else if (arg.startsWith("--")) usageError(`不认识的参数：${arg}`);
    else positionals.push(arg);
  }
  const source = positionals[0];
  if (!source) usageError("add 需要仓库名（owner/repo）");
  if (!REPO_RE.test(source)) fail(`仓库格式是 owner/repo，收到：${source}`);
  if (!why || !why.trim()) usageError("add 需要用 --why 写明收藏理由");

  const data = load();
  const cleanedSkill = skill?.trim() || undefined;
  const dup = data.items.find((i) => i.source === source && i.skill === cleanedSkill);
  if (dup) fail(`已经在清单里了：${dup.name}（${source}${cleanedSkill ? ` / ${cleanedSkill}` : ""}）`);
  const finalName = (name ?? cleanedSkill ?? source.split("/")[1]).trim();
  if (data.items.some((i) => i.name === finalName)) fail(`清单里已有同名条目：${finalName}，用 --name 换一个名字`);

  const item: ShelfItem = {
    name: finalName,
    source,
    ...(cleanedSkill ? { skill: cleanedSkill } : {}),
    why: why.trim(),
    tags,
    recommended,
    addedAt: today(),
  };
  data.items.push(item);
  save(data);
  const doc = writeDoc();
  console.log(`已添加：${label(item).trim()}`);
  console.log(`已同步 ${path.relative(repoRoot, doc.file)}`);
}

function runSkillsAdd(item: ShelfItem, project: boolean, agent?: string): number {
  const scope = project ? "-p" : "-g";
  const args = [
    "-y",
    "skills@latest",
    "add",
    item.source,
    "-s",
    item.skill ?? "*",
    scope,
    "-y",
    ...(agent ? ["-a", agent] : []),
  ];
  console.log(`> npx ${args.join(" ")}`);
  const result = spawnSync("npx", args, {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  return result.status ?? 1;
}

function cmdInstall(rest: string[]): void {
  const project = rest.includes("--project");
  const allRecommended = rest.includes("--recommended");
  let agent: string | undefined;
  const names: string[] = [];
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    if (arg === "--project" || arg === "--recommended") continue;
    if (arg === "--agent") {
      agent = rest[(i += 1)];
      if (!agent) usageError("--agent 需要一个值");
    } else if (arg.startsWith("--")) usageError(`不认识的参数：${arg}`);
    else names.push(arg);
  }
  if (allRecommended && names.length) usageError("install 不能同时指定名称和 --recommended");
  if (!allRecommended && !names.length) usageError("install 需要技能名，或使用 --recommended");

  const data = load();
  let targets: ShelfItem[];
  if (allRecommended) {
    targets = data.items.filter((i) => i.recommended);
    if (!targets.length) fail("清单里还没有推荐项（add 时加 --recommended）");
  } else {
    targets = [];
    for (const name of names) {
      const item = data.items.find((i) => i.name === name);
      if (!item) {
        const available = data.items.map((i) => i.name).join("、") || "（空）";
        fail(`收藏里没有：${name}。现有条目：${available}`);
      }
      targets.push(item);
    }
  }
  for (const item of targets) {
    const code = runSkillsAdd(item, project, agent);
    if (code !== 0) fail(`安装 ${item.name} 失败（退出码 ${code}）`);
  }
  console.log(`已安装 ${targets.length} 项：${targets.map((t) => t.name).join("、")}`);
}

function cmdRemove(rest: string[]): void {
  const name = rest.find((a) => !a.startsWith("--"));
  if (!name) usageError("remove 需要条目名称");
  const data = load();
  const before = data.items.length;
  data.items = data.items.filter((i) => i.name !== name);
  if (data.items.length === before) fail(`收藏里没有：${name}`);
  save(data);
  const doc = writeDoc();
  console.log(`已从清单删除：${name}（已装到磁盘的技能不受影响，卸载请用 npx skills remove）`);
  console.log(`已同步 ${path.relative(repoRoot, doc.file)}`);
}

const [command, ...rest] = process.argv.slice(2);
if (!command || command === "--help" || command === "-h") {
  console.log(USAGE);
  process.exit(command ? 0 : 2);
}
switch (command) {
  case "list":
  case "ls":
    cmdList(rest);
    break;
  case "search":
    cmdSearch(rest);
    break;
  case "add":
    cmdAdd(rest);
    break;
  case "install":
    cmdInstall(rest);
    break;
  case "remove":
    cmdRemove(rest);
    break;
  case "doc":
    cmdDoc(rest);
    break;
  default:
    usageError(`不认识的命令：${command}`);
}
