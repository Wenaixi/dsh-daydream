# Niubash 1.5.10 与平台包

以下规则适用于六平台分包构建，不适用于已经发布的 0.1.0 通用包。引擎来自 [Niubash v1.5.10](https://github.com/unixwin/niubash/releases/tag/v1.5.10) 的版本化便携归档，不运行安装器，不修改系统 PATH。使用 DSH 所在的 Node 进程平台和架构，不读取浏览器平台。

| 平台包后缀 | Niubash 归档后缀 | 命令来源 |
| --- | --- | --- |
| `win32-x64` | `win-x64` | WinuxCmd、niugit、gawk、ripgrep、fd |
| `win32-arm64` | `win-arm64` | WinuxCmd 和命令转发器。该版本的实际归档没有另附 Git、gawk、rg 或 fd。 |
| `linux-x64` | `linux-x86_64` | glibc Linux，使用系统命令 |
| `linux-arm64` | `linux-aarch64` | glibc Linux，使用系统命令 |
| `darwin-x64` | `macos-x86_64` | Intel macOS，使用系统命令 |
| `darwin-arm64` | `macos-aarch64` | Apple Silicon macOS，使用系统命令 |

`dsh-daydream` 的平台依赖按包版本精确匹配。npm 和 pnpm 的锁文件可能包含六个平台的元数据；正常安装只需当前平台的实际载荷。禁用可选依赖（例如 `--omit=optional`）会跳过引擎。离线安装选 `dsh-daydream-<版本>-<平台包后缀>.tgz`，其中已包含本机所需引擎，不需要安装其他平台包。安装前核对同批 `SHA256SUMS`。无匹配包时保留原生终端；搜索引擎单独判定。

## 校验和准备

装配时核对官方 `SHA256SUMS`、固定归档摘要、解包树、可执行文件格式和架构。每个普通文件及硬链接按相对路径与内容摘要计入文件树；只接受指向已出现普通文件的归档内硬链接。拒绝符号链接、越界路径、外部硬链接及意外文件。Windows 缓存应放在支持硬链接的私有文件系统（例如 NTFS）。

首次使用从已安装的固定归档准备到 `DSH_HOME` 下的 `dsh-daydream/runtime/`，不联网。并发准备共用结果，跨进程按版本加锁。缓存损坏时至多重建一次，旧缓存不能代替缺失的安装包。准备失败、命令拒批或启动状态不明时不会换引擎重跑命令。

## 许可证与对应源码

Niubash 本身为 MIT，根目录 `LICENSE` 和 Windows 便携包的 `licenses/` 原样保留。Daydream 的 MIT 许可不替代第三方条款。核对依据为 [上游固定清单](https://github.com/unixwin/niubash/blob/v1.5.10/scripts/release/preinstall.json) 和[逐组件来源](https://github.com/unixwin/niubash/tree/v1.5.10/scripts/release/licenses)。WinuxCmd 及组件的具体条款见归档内各自的 `LICENSE`；fd 可选 MIT 或 Apache-2.0，ripgrep 可选 MIT 或 Unlicense。

**Windows x64 配套材料**：在与二进制同批的交付物中获取 `niubash-1.5.10-win32-x64-sources.tar`，其中 `SOURCES.txt` 给出每份原始资料的 SHA-256 和 URL。发布时须在[同版本下载页](https://github.com/Wenaixi/dsh-daydream/releases)提供同等可访问的源码；未配齐不得分发对应二进制。源码不参与运行时解包。

- niugit（GPL-2.0-only）：[Git for Windows v2.56.0.windows.4](https://github.com/git-for-windows/git/tree/v2.56.0.windows.4) 和 [niu-git v2.56.0.3](https://github.com/unixwin/niu-git/tree/v2.56.0.3) 的六份补丁、构建脚本及说明。
- gawk 5.4.2（GPL-3.0-or-later）：GNU 原始源码与 [build-gawk-ucrt.sh](https://github.com/unixwin/wpm-artifacts/releases/tag/gawk-5.4.2-unixwin1)。动态库源码包括 GMP 6.3.0、MPFR 4.2.2、Readline 8.3 和 ncurses 6.6。库的独立许可、ncurses 版权声明、MinGW-w64 winpthreads 许可和例外见归档内 `licenses/dll-closure/`。

旧 1.5.8 Windows 归档不用于本轮交付。基准脚本中 OPS 的旧引擎仅作为独立对照，不会装入 Daydream。
