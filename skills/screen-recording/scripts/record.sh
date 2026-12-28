#!/bin/bash
# 录制指定显示器（带光标）。用法：
#   record.sh <屏号1基，同 screencapture -D 的 N> <输出.mp4> [秒数]
# 不给秒数则一直录，kill 本进程即停。录完务必抽帧检查画面。
#
# 注意：ffmpeg avfoundation 的设备索引把摄像头也排在屏幕前面，
# 不能用「屏号-1」！先解析设备列表找到 "Capture screen <屏号-1>" 的真实索引。
set -euo pipefail

DISP="${1:?用法: record.sh <屏号1基> <输出.mp4> [秒数]}"
OUT="${2:?缺少输出路径}"
SECS="${3:-}"

TARGET=$((DISP - 1))  # screencapture -D 的 N-1 = avfoundation 里 "Capture screen N-1" 的编号

# 从设备列表解析该屏幕的真实 avfoundation 索引：找 "[N] Capture screen <TARGET>" 行，取 N
# （ffmpeg 列设备是「报错式输出」、退出码 1，需 || true 兜住 pipefail）
AV_IDX=$( { ffmpeg -f avfoundation -list_devices true -i "" 2>&1 || true; } \
  | sed -n "s/.*\[\([0-9]\{1,\}\)\] Capture screen ${TARGET}\$/\1/p" \
  | head -1)

if [[ -z "${AV_IDX}" ]]; then
  echo "错误：没找到 Capture screen $TARGET。设备列表：" >&2
  ffmpeg -f avfoundation -list_devices true -i "" 2>&1 | grep "Capture screen" >&2
  exit 1
fi
echo "屏 $DISP -> Capture screen $TARGET -> avfoundation 索引 $AV_IDX"

mkdir -p "$(dirname "$OUT")"

FFMPEG_ARGS=(-y -f avfoundation -framerate 30 -capture_cursor 1 -i "${AV_IDX}:0" -pix_fmt uyvy422 -c:v libx264 -preset ultrafast)

if [[ -n "$SECS" ]]; then
  ffmpeg "${FFMPEG_ARGS[@]}" -t "$SECS" "$OUT" 2> /tmp/record_last.log
else
  # 手动停止：必须给 ffmpeg 发 SIGINT（Ctrl+C 同款），它才会写完 mp4 的 moov 索引；
  # SIGTERM/pkill -9 硬杀会得到不可播放的残缺文件。脚本把 ffmpeg pid 记在 /tmp/record_ffmpeg.pid
  ffmpeg "${FFMPEG_ARGS[@]}" "$OUT" 2> /tmp/record_last.log &
  FFMPEG_PID=$!
  echo "$FFMPEG_PID" > /tmp/record_ffmpeg.pid
  echo "录制中…停止: kill -INT \$(cat /tmp/record_ffmpeg.pid)  （不要用 pkill -9）"
  wait "$FFMPEG_PID"
fi

echo "完成: $OUT"
ffprobe -v error -show_entries format=duration -show_entries stream=width,height -of default=noprint_wrappers=1 "$OUT"
echo "抽帧检查: ffmpeg -y -ss 1 -i \"$OUT\" -frames:v 1 -vf scale=1280:-1 /tmp/frame.jpg"
