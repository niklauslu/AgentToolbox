#!/usr/bin/env bash
# Agent 开发环境体检：逐项检查本机环境并输出结果。
# 适用 macOS / Linux，只依赖 bash 3.2+ 与系统自带命令（curl、df）。
# 用法：check.sh [--tsv] [--only id,id] [--skip id,id]
#   --tsv    每行一项，制表符分隔：id 分组 名称 状态 结果 说明
#   --only   只检查指定的 id
#   --skip   跳过指定的 id
# 退出码：0 = 必备项全部通过；1 = 有必备项未通过；2 = 参数错误
# 状态：ok 通过 / missing 缺失 / warn 警告 / fail 失败 / info 仅展示

set -u

FORMAT=text
ONLY=""
SKIP=""
while [ $# -gt 0 ]; do
  case "$1" in
    --tsv) FORMAT=tsv ;;
    --only) ONLY="$2"; shift ;;
    --skip) SKIP="$2"; shift ;;
    -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
    *) echo "不认识的参数：$1" >&2; exit 2 ;;
  esac
  shift
done

TMP=$(mktemp -t env-check)
trap 'rm -f "$TMP.rows" "$TMP.out" "$TMP.err"' EXIT
: > "$TMP.rows"

has() { case ",$2," in *",$1,"*) return 0 ;; esac; return 1; }
want() {
  if [ -n "$ONLY" ] && ! has "$1" "$ONLY"; then return 1; fi
  if [ -n "$SKIP" ] && has "$1" "$SKIP"; then return 1; fi
  return 0
}

# 记录一项结果：id 分组 名称 状态 结果 说明
emit() { printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "$4" "${5:-}" "${6:-}" >> "$TMP.rows"; }

# 带超时执行命令；输出合并后写入 OUT，退出码写入 RC（124 = 超时）
run() {
  local secs=$1 pid n=0
  shift
  : > "$TMP.out"
  : > "$TMP.err"
  "$@" >"$TMP.out" 2>"$TMP.err" &
  pid=$!
  while kill -0 "$pid" 2>/dev/null; do
    if [ "$n" -ge $((secs * 10)) ]; then
      kill "$pid" 2>/dev/null
      wait "$pid" 2>/dev/null
      OUT=""
      RC=124
      return
    fi
    sleep 0.1
    n=$((n + 1))
  done
  wait "$pid"
  RC=$?
  OUT=$(cat "$TMP.out" "$TMP.err")
}

# 输出里第一段形如 x.y 或 x.y.z 的版本号
first_version() { printf '%s' "$1" | grep -oE '[0-9]+\.[0-9]+(\.[0-9]+)?' | head -n 1; }

# 通用命令检查：每个命令都要在 PATH 里，并且能取到版本号
check_cmds() {
  local id=$1 tier=$2 name=$3 c v value=""
  shift 3
  for c in "$@"; do
    if ! command -v "$c" >/dev/null 2>&1; then
      emit "$id" "$tier" "$name" missing "" "命令 $c 不在 PATH 里"
      return
    fi
  done
  for c in "$@"; do
    run 3 "$c" --version
    v=$(first_version "$OUT")
    if [ "$RC" -ne 0 ] || [ -z "$v" ]; then
      run 3 "$c" -version
      v=$(first_version "$OUT")
    fi
    if [ "$RC" -ne 0 ] || [ -z "$v" ]; then
      emit "$id" "$tier" "$name" missing "" "命令 $c 在，但取不到版本（可能只是系统自带的占位程序）"
      return
    fi
    value="${value:+$value · }$v"
  done
  emit "$id" "$tier" "$name" ok "$value" ""
}

# 网络检查：能拿到小于 500 的 HTTP 状态码即视为可达
check_url() {
  local id=$1 tier=$2 name=$3 url=$4 code start
  start=$(date +%s)
  code=$(curl -s -o /dev/null -m 8 -w '%{http_code}' --max-redirs 0 "$url" 2>/dev/null)
  if [ $? -eq 0 ] && [ "${code:-000}" -lt 500 ]; then
    emit "$id" "$tier" "$name" ok "HTTP $code · $(( $(date +%s) - start )) 秒" ""
  else
    emit "$id" "$tier" "$name" fail "" "请求 $url 超时或失败"
  fi
}

# ---- 信息项 ----
check_os() {
  local v
  v="$(uname -s) $(uname -r) · $(uname -m)"
  [ "$(uname -s)" = "Darwin" ] && v="macOS $(sw_vers -productVersion 2>/dev/null) · $(uname -m)"
  emit os info "系统与芯片架构" info "$v" ""
}
check_shell() {
  local n
  n=$(printf '%s' "${PATH:-}" | tr ':' '\n' | grep -c .)
  emit shell info "shell 与 PATH" info "${SHELL:-未知} · PATH 共 $n 项" ""
}
check_proxy() {
  local k set=0 names=""
  for k in HTTP_PROXY HTTPS_PROXY http_proxy https_proxy ALL_PROXY all_proxy; do
    if [ -n "${!k:-}" ]; then set=$((set + 1)); names="${names:+$names }$k"; fi
  done
  if [ "$set" -gt 0 ]; then emit proxy info "代理环境变量" info "已设置 $set 项" "$names"
  else emit proxy info "代理环境变量" info "未设置" ""; fi
}
check_clt() {
  local p
  if [ "$(uname -s)" = "Darwin" ]; then
    run 3 xcode-select -p
    p=$(printf '%s' "$OUT" | head -n 1)
    if [ "$RC" -eq 0 ] && [ -n "$p" ]; then emit clt info "命令行工具" info "Xcode" "$p"
    else emit clt info "命令行工具" missing "" "xcode-select -p 没有返回路径"; fi
    return
  fi
  run 3 cc --version
  if [ "$RC" -eq 0 ]; then emit clt info "命令行工具" info "$(printf '%s' "$OUT" | head -n 1)" ""
  else emit clt info "命令行工具" missing "" "没有找到 cc"; fi
}
check_disk() {
  local best=0 mount="" line avail m gib
  while IFS= read -r line; do
    avail=$(printf '%s' "$line" | awk '{print $4}')
    m=$(printf '%s' "$line" | awk '{print $NF}')
    case "$m" in /System/Volumes/*|devfs) continue ;; esac
    case "$avail" in ''|*[!0-9]*) continue ;; esac
    if [ "$avail" -gt "$best" ]; then best=$avail; mount=$m; fi
  done < <(df -k 2>/dev/null | tail -n +2)
  if [ "$best" -eq 0 ]; then emit disk info "磁盘剩余空间" info "" "取不到磁盘信息"; return; fi
  gib=$((best / 1024 / 1024))
  if [ "$gib" -ge 10 ]; then emit disk info "磁盘剩余空间" info "${gib} GiB（${mount}）" ""
  else emit disk info "磁盘剩余空间" warn "" "剩余不足 10 GiB（${mount}）"; fi
}
check_docker() {
  run 3 docker info --format '{{.ServerVersion}}'
  if ! command -v docker >/dev/null 2>&1; then emit docker optional Docker missing "" "命令 docker 不在 PATH 里"; return; fi
  if [ "$RC" -eq 0 ] && [ -n "$(printf '%s' "$OUT" | tr -d '[:space:]')" ]; then
    emit docker optional Docker ok "$(printf '%s' "$OUT" | tr -d '[:space:]')" ""
  else
    emit docker optional Docker warn "" "命令在，但连不上守护进程（可能没启动）"
  fi
}
check_java() {
  local v raw
  # macOS：先问 java_home，避免运行系统自带的占位程序时弹出安装窗口
  if [ "$(uname -s)" = "Darwin" ]; then
    run 3 /usr/libexec/java_home -V
    if [ "$RC" -ne 0 ]; then emit java optional Java missing "" "没有安装 JDK（/usr/bin/java 只是系统自带的占位程序）"; return; fi
  fi
  run 3 java -version
  raw=$(printf '%s' "$OUT" | grep -oE 'version "?[0-9][0-9._]*"?' | head -n 1 | grep -oE '[0-9][0-9._]*')
  if [ "$RC" -eq 0 ] && [ -n "$raw" ]; then emit java optional Java ok "$(printf '%s' "$raw" | tr '_' '.')" ""
  else emit java optional Java missing "" "取不到 java 版本（可能只是系统自带的占位程序）"; fi
}

# ---- 执行 ----
want os && check_os
want shell && check_shell
want proxy && check_proxy
want disk && check_disk
want clt && check_clt
want git && check_cmds git required Git git
want node && check_cmds node required "Node.js / npm / npx" node npm npx
want bun && check_cmds bun required Bun bun
want python && check_cmds python required "Python 3 / pip3" python3 pip3
want net-github && check_url net-github required "GitHub 可达" https://github.com
want net-npm && check_url net-npm required "npm registry 可达" https://registry.npmjs.org
want uv && check_cmds uv optional uv uv
want pnpm && check_cmds pnpm optional pnpm pnpm
want gh && check_cmds gh optional "GitHub CLI" gh
want ffmpeg && check_cmds ffmpeg optional ffmpeg ffmpeg
want docker && check_docker
want java && check_java

if [ "$FORMAT" = tsv ]; then
  cat "$TMP.rows"
  exit 0
fi

# 文本输出：先汇总，再逐项列出
awk -F'\t' '
  {
    n[$2]++
    if ($4=="ok" || $4=="info") p[$2]++
    if ($2=="required" && $4!="ok") bad=bad (bad?"、":"") $3
  }
  END {
    printf("必备 %d 项：通过 %d\n", n["required"], p["required"])
    printf("可选 %d 项：通过 %d\n", n["optional"], p["optional"])
    printf("信息 %d 项\n", n["info"])
    if (bad!="") printf("未通过的必备项：%s\n", bad)
  }
' "$TMP.rows" > "$TMP.out"
cat "$TMP.out"
echo "----"
awk -F'\t' '
  BEGIN { label["ok"]="通过"; label["missing"]="缺失"; label["warn"]="警告"; label["fail"]="失败"; label["info"]="信息"
          gn["info"]="信息"; gn["required"]="必备"; gn["optional"]="可选" }
  {
    line = sprintf("  %s  %s（%s）", label[$4], $3, gn[$2])
    if ($5!="") line = line "  " $5
    if ($6!="") line = line "  —— " $6
    print line
  }
' "$TMP.rows"

# 有必备项未通过时退出码为 1
if awk -F'\t' '$2=="required" && $4!="ok"' "$TMP.rows" | grep -q .; then exit 1; fi
exit 0
