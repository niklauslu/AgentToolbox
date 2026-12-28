---
name: screen-recording
description: 在 macOS 上看、录、操作本机的屏幕（多屏支持），用于录课、做教程、远程演示：截取指定显示器的静态画面、用 ffmpeg 录制带光标的屏幕视频、通过 ZCode Computer Use 语义级操控应用（读界面树、点击、输入、观察结果），并处理辅助功能/屏幕录制两类授权。用户提到录屏、屏幕录制、录制操作过程、录课、截屏、抓屏、操作屏幕上的应用、替我点一下、帮我操作软件、验证界面时使用。
agent_created: true
---

# 屏幕录制与远程操作（macOS 多屏）

三件事：**看**（截指定屏的静态图）、**录**（ffmpeg 录指定屏的带光标视频）、**操作**（ZCode Computer Use 语义级操控应用）。2026-12-23 在双屏环境（内建屏 + 5K 外接副屏）实测跑通。

## 0. 权限检查（两类授权，缺一不可）

| 授权 | 谁在用 | 不通的症状 |
|---|---|---|
| 屏幕录制 | 终端（ffmpeg / screencapture）+ ZCode Computer Use | 截图是桌面壁纸、录屏黑屏 |
| 辅助功能 | ZCode Computer Use（`ZCode Computer Use.app`） | 读应用界面树报 `accessibility: denied` |

检查：computer-use 的 `agent.computerUse.requestAccess()` 一次返回两类状态（字段 `accessibility` / `screen_recording`）。缺哪个，用下面的命令打开对应设置页，让用户手动开：

```bash
# 屏幕录制
open "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenRecording"
# 辅助功能
open "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"
```

**辅助功能列表里没有「ZCode Computer Use」时**（它没申请过就不会出现）：让用户点「+」，按 ⌘+Shift+G 粘贴 `/Users/lucong/.zcode/computer-use/`，选中 `ZCode Computer Use.app` 添加并打开开关。

## 1. 摸清屏幕

```bash
# 有几块屏、哪块是主屏、各屏分辨率
system_profiler SPDisplaysDataType | grep -E "Resolution|Main|Display Type"
# ffmpeg 侧的采集设备（"Capture screen 0/1/…"）
ffmpeg -f avfoundation -list_devices true -i "" 2>&1 | grep "Capture screen"
```

注意：`screencapture -D N` 的 N 从 1 起（`-D 2` = 第二块屏）；ffmpeg avfoundation 的设备索引从 0 起且**把摄像头也算进去**，屏幕是末尾几个 `Capture screen N`，输入串里用那个 N（如 `-i "5:0"`）。

## 2. 看：截指定屏

```bash
screencapture -D <屏号1基> -x /tmp/shot.png
```

`-x` 不出快门声。用 Read 工具查看截图前，建议先 `sips -Z 1200` 缩小，5K 原图有 17 MB。

## 3. 录：ffmpeg 录指定屏

用本 skill 的脚本（封装了设备号换算、光标捕获、编码参数、停止方式）：

```bash
# 录第二块屏 10 秒
bash scripts/record.sh 2 /tmp/demo.mp4 10
# 录第二块屏直到手动停止（脚本会打印提示，kill 该进程即停）
bash scripts/record.sh 2 /tmp/demo.mp4
```

实测参数（双屏、主屏 2560×1664、副屏 5120×2880）：录出的副屏视频 5120×2880@30fps、H.264、约 11.5 Mbps。**录完必须抽帧核一眼**：

```bash
ffprobe -v error -show_entries format=duration -show_entries stream=width,height -of default=noprint_wrappers=1 /tmp/demo.mp4
ffmpeg -y -v error -ss <中段秒数> -i /tmp/demo.mp4 -frames:v 1 -vf scale=1280:-1 /tmp/frame.jpg
```

## 4. 操作：ZCode Computer Use

每次调用都要先 bootstrap（Worker 每次全新，全局不存活；UI 状态存活，重新绑定即可）：

```js
const root = process.env.ZCODE_CUA_PLUGIN_ROOT ?? process.env.ZCODE_PLUGIN_ROOT ?? process.env.CLAUDE_PLUGIN_ROOT;
const { join } = await import("node:path");
const { pathToFileURL } = await import("node:url");
const { setupComputerUseRuntime } = await import(pathToFileURL(join(root, "scripts", "computer-use-client.mjs")).href);
await setupComputerUseRuntime({ globals: globalThis });
const app = await agent.computerUse.getApp({ pid: <pid>, window_id: <window_id> });
```

工作循环（每次一个 cell，动作和观察放一起）：

1. `app.getScreenshot()` —— 拿当前光栅（返回 `frame_id`、宽高），**坐标只能从这张图上取**，别把树里的窗口 bounds 当坐标用；
2. `app.click([x, y])` / `typeText()` / `pressKey()` / `scroll()` —— 在同一 cell 里做完一组动作；
3. `app.getAXState()` —— 观察结果，确认动作生效再走下一步。

**要点**：

- **先点一下再读树**：Electron 应用（如 WorkBuddy）初始 AX 树只有菜单栏十来个元素；第一次成功交互后网页内容区会完整暴露（实测从 11 个元素变成 87 个），之后优先用语义元素索引点击，比坐标稳。
- **多屏窗口是负坐标**：副屏窗口 bounds 可能是 `[1311, -1227, …]`，正常，观察和操作不受影响；不要试图「挪回主屏」。
- 绑定窗口用 `getApp({ pid, window_id })`，pid 从 `getAXState` 返回的 `app` 字段拿。
- 完整 API 文档在 `nodeRepl.write(await agent.documentation.get("computer-use"))`。

## 5. 踩坑清单（实测）

| 坑 | 症状 | 处理 |
|---|---|---|
| 授权后 Helper 没重读 | 树读不到、报 TCC | 重启 Helper：`pkill -f "ZCode Computer Use"` 再重试 |
| `stop()` 过一次 | 之后全报 "Computer control was stopped"，`guard.stopped=true` 杀进程也清不掉 | **守卫记在 ZCode 桌面端会话里，重启 ZCode（新开会话）才能清**；授权没通之前不要随手 `stop()` |
| 本机无 cliclick / 系统 Python 无 Quartz | 临时想挪鼠标没工具 | 不绕路，走 computer-use 正式通道 |
| ffmpeg 屏幕索引想当然 | 「屏号-1」实际录到了摄像头（avfoundation 索引把摄像头排在屏幕前面） | `Capture screen N` 的真实索引要从设备列表解析，record.sh 已内置；手写命令前先跑第 1 节的列表命令 |
| 列设备导致脚本静默退出 | `set -euo pipefail` 下 ffmpeg 列设备（报错式输出、退出码 1）把管线判负，`set -e` 无声杀掉脚本 | 管线里给 ffmpeg 加 `|| true` 兜底；脚本里已修 |
| 设备行有日志前缀 | sed 用 `^\[` 锚点匹配不到 | 行首是 `[AVFoundation indev @ 0x…]`，匹配要用 `.*\[` |
| **停止录制用 pkill/SIGTERM** | mp4 缺 moov 索引，文件不可播放（`moov atom not found`） | **必须 `kill -INT`（SIGINT）停 ffmpeg**，它才会写完索引收尾；record.sh 已把 pid 记在 `/tmp/record_ffmpeg.pid` |
| 粘贴/打字进 Electron 应用失败 | setValue 写入了但 UI 不认、发送钮仍灰 | AX setValue 不触发网页输入事件；**必须在应用前台用 event 策略真键击**（`computer.key({strategy:"event"})`），前台与否用「frontmost 进程的 unix id」核实；⌘V 粘贴中文比逐字打字靠谱 |
| 剪贴板内容重复叠加 | 输入框里同一段出现 2–3 遍 | 之前「失败」的粘贴其实排队生效了；用 ⌘A 全选 + Delete 清空后再粘一次 |
| 机器上有多个同名/同类应用抢前台 | event 键击全被拒（`not frontmost`），或键进错了应用 | 按 pid 精确激活：`set frontmost of (first process whose unix id is N) to true`，再用 `frontmost is true` 核实 pid |
| 桌面图标不在目标屏 | 副屏壁纸干净但没有图标 | macOS 桌面图标铺在主屏；多屏录「桌面」画面时先确认图标在哪块屏 |
| 5K 录屏文件大 | 5 秒约 7 MB | 长时间录制前确认磁盘；课程成片后期会缩到 1080p，原素材保留全分辨率；截图素材用 2560 宽 JPG（~1 MB） |

## 6. 录课/做教程的可读性纪律

录之前：系统通知开勿扰（录屏别弹消息）；窗口和字体放大到 125%–150%（1080p 与手机端看得清）；准备好虚构演示素材，不碰真实工作内容；录完抽帧检查光标和画面。
