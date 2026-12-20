# 修复参考：各检查项的安装命令与验证方法

按检查项 id 查找。命令分为 macOS（用 Homebrew）和 Linux 两列；Linux 的包名以 Debian / Ubuntu 为准，其他发行版换成对应的包管理器。

| 检查项 | macOS | Linux（Debian / Ubuntu） | 验证 |
|---|---|---|---|
| `clt` 命令行工具 | `xcode-select --install` | `sudo apt install build-essential` | `xcode-select -p`（macOS）/ `cc --version` |
| `git` | `brew install git` | `sudo apt install git` | `git --version` |
| `node` | `brew install node` | `sudo apt install nodejs npm`，或用 nvm | `node --version && npm --version && npx --version` |
| `bun` | `brew install oven-sh/bun/bun`，或 `curl -fsSL https://bun.sh/install \| bash` | `curl -fsSL https://bun.sh/install \| bash` | `bun --version` |
| `python` | `brew install python` | `sudo apt install python3 python3-pip` | `python3 --version && pip3 --version` |
| `uv` | `brew install uv` | `curl -LsSf https://astral.sh/uv/install.sh \| sh` | `uv --version` |
| `pnpm` | `brew install pnpm`，或 `npm install -g pnpm` | `npm install -g pnpm` | `pnpm --version` |
| `gh` | `brew install gh`，装完执行 `gh auth login` | 按 GitHub 官方说明安装，装完执行 `gh auth login` | `gh --version && gh auth status` |
| `ffmpeg` | `brew install ffmpeg` | `sudo apt install ffmpeg` | `ffmpeg -version` |
| `docker` | 安装 OrbStack 或 Docker Desktop 后启动它 | 安装 Docker Engine 后执行 `sudo systemctl start docker` | `docker info --format '{{.ServerVersion}}'` |
| `java` | `brew install --cask temurin` | `sudo apt install openjdk-21-jdk` | `java -version` |
| `net-github` | 网络问题，没有安装命令 | 同左 | `curl -sI -m 8 https://github.com` |
| `net-npm` | 网络问题，没有安装命令 | 同左 | `curl -sI -m 8 https://registry.npmjs.org` |
| `disk` | 需要清理磁盘，没有安装命令 | 同左 | `df -h /` |

## 逐项说明

### 命令行工具（`clt`）

macOS 上只装 Xcode Command Line Tools，不要装完整的 Xcode。没有它时，`git`、`cc` 等系统自带的占位程序一运行就会弹出安装窗口。

### Bun（`bun`）

通过安装脚本安装后，可执行文件在 `~/.bun/bin`。如果安装后 `bun --version` 仍然找不到命令，说明 `~/.bun/bin` 不在当前 shell 的 PATH 里；告知用户，由用户决定是否加入 shell 配置。

### Docker（`docker`）

常见情况是已经安装但守护进程没有启动。先确认用户装的是 OrbStack 还是 Docker Desktop，再启动对应的应用。不要重装，不要动现有的容器和数据。

### Java（`java`）

macOS 自带的 `/usr/bin/java` 只是占位程序，运行它会弹出安装窗口，所以脚本先调用 `/usr/libexec/java_home` 判断。推荐安装 Temurin 21（长期支持版）。用户已有 JDK 时不要再装第二个。

### 网络不可达（`net-github`、`net-npm`）

先了解用户的代理设置，再判断是否是代理或 DNS 的问题。修改任何网络配置之前先说明打算改什么。不要修改 hosts 文件。

### 磁盘空间不足（`disk`）

只做只读分析：列出占用空间最大的目录交给用户，不要删除任何文件。
