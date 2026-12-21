# 参考音频、文稿与排错

## 参考音频怎么录

- 时长 10–30 秒，一段自然连贯的话即可；太短音色不稳，太长没有必要。
- 安静房间，用平时口播的麦克风，正常语速和音量，不要加背景音乐或音效。
- 单人说话，不要有其他人声；避免喷麦、削波和明显混响。
- 格式 wav / m4a / mp3 都行，脚本会自动重采样。样本内容最好包含你平时口播的常见词。
- 克隆自己的声音或已获授权的音色；生成内容对外发布时建议标注 AI 合成。

## 文稿怎么准备

- 用正常标点断句，句号、问号、感叹号、分号、换行都会作为分段点。
- 数字、单位、英文缩写可能读错：交付前用 `bun scripts/voice.ts verify --audio <文件> --lang zh` 回听。
- 读错的词先换同义说法重生成；`moss` 还支持拼音混写纠音，例如把「量化」写成 `liang4 hua4`。
- 长文稿默认每 120 字切一段（`--chunk-chars` 可调，0 表示不切），逐段生成后自动拼接，段间 0.25 秒停顿。
- 分段生成时给参考音频（或 `zonos --voice`、`voxcpm --instruct`），保证各段音色一致；不提供参考时默认音色可能每段不同。

## 常见问题

| 现象 | 处理 |
|---|---|
| 下载报 SSL / ConnectError / LocalEntryNotFound | 重试一次；仍失败执行 `export HF_ENDPOINT=https://hf-mirror.com` 后重试 |
| 提示还没有虚拟环境 | 运行 `bun scripts/voice.ts setup`，需要已安装 `uv` |
| 内存不足、系统卡顿或极慢 | 关闭其他占内存程序；换小模型：`moss` → `voxcpm` → `zonos` → `moss-nano`；确认没有同时跑多个模型 |
| 生成很慢但能出结果 | 正常现象：`moss`、`voxcpm` 的 RTF 约 1，7 秒音频等 8–10 秒；`zonos` 最快 |
| 声音不像或音色漂移 | 检查参考音频是否干净；用 `moss` 或 `voxcpm` 克隆；长文分段时固定参考音频 |
| 某个字读错 | 换同义词重生成；`moss` 用拼音混写；生成后 `verify` 回听 |
| 想清理磁盘 | 模型在 `$VOICE_HOME/models/models--*`（默认 `~/voice_tools/models`），删除不再用的目录；先向用户确认 |

## 语言代码（`verify --lang`）

常用：`zh` 中文、`en` 英文、`ja` 日文、`ko` 韩文。`gen --lang` 目前只对 `moss` 生效，默认 `Chinese`；其他模型按文本自动判断。

## 目录与缓存

- `VOICE_HOME` 默认 `~/voice_tools`，可用环境变量整体改到别处。其下：`.venv/` 虚拟环境、`models/` 模型权重、`out/` 默认输出、`samples/` 与 `samples.json` 声音样本。
- 模型权重放在 `$VOICE_HOME/models/models--<组织>--<模型>`，由脚本设置 `HF_HUB_CACHE` 指过去，不使用 `~/.cache/huggingface/hub`；删模型直接删对应的 `models--*` 目录。
- 想录和管理自己的声音样本，用 `bun scripts/voice.ts studio --open`（或 `bun features/voice-studio/studio.ts`）打开本地界面（录制、上传、试听、命名、删除），然后用 `voice.ts gen --sample <名称>` 或 `voice.ts samples` 调用。
- 首次用某模型会下载：`moss` 约 10.3 GB、`voxcpm` 约 3.2 GB、`zonos` 约 1.3 GB、`moss-nano` 约 0.37 GB；`verify` 首次还需下载 Whisper 约 1.5 GB。
