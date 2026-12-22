# 模型对比与实测记录

数据来自 2026-12-21 在 Apple Silicon M4 / 32 GB 内存、macOS 27.2.1、mlx-audio 0.6.12 上的实测。RTF = 生成耗时 ÷ 音频时长，越低越快；小于 1 表示快于实时。

测试句：`大家好，欢迎收听今天的口播。今天我们来聊一聊，本地语音克隆到底能做到什么程度。`（约 35 字，音频 6–8 秒）

## 支持的模型

| `--model` | Hugging Face 仓库 | 体积 | 输出 | 语种 | 协议 | 实测 RTF | 语音识别回听 |
|---|---|---|---|---|---|---|---|
| `moss` | `theoracleguy/MOSS-TTS-Local-Transformer-v1.5-4bit` + `OpenMOSS-Team/MOSS-Audio-Tokenizer-v2` | 10.3 GB（模型 2.4 GB + 分词器 7.9 GB） | 48kHz | 31 | Apache-2.0 | 1.15–1.7 | 基本正确，偶有错字 |
| `voxcpm` | `mlx-community/VoxCPM2-8bit` | 3.2 GB | 48kHz | 30 + 9 种中文方言 | Apache-2.0 | 0.85–1.7 | 逐字一致 |
| `zonos` | `mlx-community/ZONOS3-Mini` | 1.3 GB | 44.1kHz | 43 | Apache-2.0 | 0.22–0.72 | 中文、英文、日文逐字一致 |
| `moss-nano` | `mlx-community/MOSS-TTS-Nano-100M` + `OpenMOSS-Team/MOSS-Audio-Tokenizer-Nano` | 0.37 GB（模型 285 MB + 分词器 84 MB） | 48kHz 立体声 | 20 | 跟随上游 | 0.2–0.36 | 偶有错字 |

另外 `mlx-community/VoxCPM2-4bit`（2.3 GB）存在但未测；`mlx-community/VoxCPM2-bf16` 为 4.96 GB。

## 各模型特点

### moss（MOSS-TTS-Local-Transformer v1.5，4-bit）

- **实测不推荐（2026-12-22）**：用声音库样本 `01-TaoZi` 克隆和默认音色各测一次，生成的音频吐字含糊、像「哇哇哇」的含混人声，频谱模糊、谐波结构散，且语速明显偏慢（同一句 16 字，voxcpm 3.2 秒、moss 7.2–9.0 秒）。Whisper 回听仍能转出正确文字，所以 `verify` 通过不代表听感可用，交付前要人耳试听。参考音偏小（-33.8 dB）时输出更轻更糊；把参考音归一化到 -20 dB 后音量正常了，但含糊感没改善。**克隆优先用 `voxcpm`。**
- 原定位是中文口播（长文本、`[pause 3.2s]` 显式停顿、拼音混写纠音、时长控制），4-bit 量化后的实际听感达不到这个定位。
- 体积大头是音频分词器（7.9 GB），模型本身只有 2.4 GB。
- 对英文缩写（如把「MOSS」念对）和部分多音字会读错，交付前建议 `verify` 回听。
- 分段生成（`--chunk-chars`）正常，段间插 0.25 秒停顿。

### voxcpm（VoxCPM2，8-bit）

- 体积、速度、质量最均衡；输出 48kHz。
- 三种用法：默认音色、`--ref` 克隆、`--instruct` 用文字描述音色或风格；克隆不要求参考文字。
- 实测三种模式回听都逐字一致。
- 后续如需更高保真，可换 `VoxCPM2-bf16`（4.96 GB），但脚本的 `--model` 别名尚未加，需要直接用模型 id 调用 `tts.py`。

### zonos（ZONOS3-Mini）

- 体积最小、速度最快，原生 MLX，带 27 个内置音色和 43 种语言。
- 克隆不需要参考文字，直接 `--ref`；也能用 `--voice` 选内置音色（中文 `meilin`、`haoran`）。
- 多语言快速测试：英语、日语逐字一致，韩语一处错词（복제→복지）。
- 中文没有官方专项评测，音色自然度以试听为准。
- 单次最长可生成约 10 分钟音频；脚本默认分段 120 字，长文稿会自动按句切。

### moss-nano（MOSS-TTS-Nano 100M）

- 体积只有 0.37 GB，适合磁盘紧张或只需要草稿的场景。
- 只支持克隆模式，必须给 `--ref`；质量明显弱于前三个，回听出现过「克隆→克龙」「口播→恐波」。
- 预热后很快，首句需要几秒预热。

## 体积构成与已排除的方案

- **原版 MOSS 4B bf16**：17.6 GB（模型 9.1 GB + 分词器 8.5 GB），实测 RTF 33，7 秒音频要 4 分钟，已放弃。
- **MOSS 4-bit + int8 分词器**：社区有 2.4 GB 的 `theoracleguy/MOSS-Audio-Tokenizer-v2-MLX-int8`，但 mlx-audio 加载时报权重键不匹配，暂不可用；可用后总量可降到约 4.8 GB。
- **MOSS GGUF Q8_0**：模型 5.97 GB，但分词器仍要 8.49 GB，省得不多。
- **MOSS-TTS-Local-Transformer（1.7B，v1.0）**：约 3.4 GB 模型加分词器，估计 6–7 GB，未实测；中文相似度指标最高（79.62）。
- **OmniVoice**（小米，0.6B）：权重 CC-BY-NC，不可商用，口播变现场景不选。
- **IndexTTS 2.5**（B 站，0.8B）：协议限制商用且 Mac 只有社区 MLX 移植，未纳入。
- **CosyVoice 3.5**：只有百炼 API，未开源权重，不算本地方案。

## 怎么选

| 场景 | 选择 |
|---|---|
| 中文口播、克隆、要均衡质量 | `voxcpm` |
| 想用文字描述音色 | `voxcpm --instruct` |
| 多语言配音、快速出样、先用内置音色试听 | `zonos` |
| 磁盘很紧、只做草稿 | `moss-nano` |
| `moss` | 暂不推荐（4-bit 实测听感含糊，见上） |

机器内存 32 GB 时一次只跑一个模型；`moss` 加载后占用约 10 GB，`voxcpm` 约 3–4 GB，`zonos` 约 1–2 GB。
