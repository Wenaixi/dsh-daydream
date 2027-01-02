# Niubash 1.5.8：旧版离线包与分发限制

`dsh-daydream` 的 npm 包和 GitHub Release 都不含 Niubash。Windows 缺少该引擎时保留原生终端，Linux 和 macOS 默认使用系统 Bash。`dd_glob` 和 `dd_grep` 使用独立的[搜索引擎](search.md)，不依赖 Niubash。

旧版 Windows x64 归档包含 niugit、gawk 和配套动态库。上游提供了来源指针，但本项目尚未核实并备齐 GPL/LGPL 要求的对应源码和构建材料，不能上传或分发这份归档。旧脚本中的 `--local` 只用于当时的隔离验收，不能授予分发许可，也不能防止其他打包程序把文件收入包内。

## 当时核对的归档

初版为每个目标单独准备离线包。输入取自 [Niubash v1.5.8 官方发行页](https://github.com/unixwin/niubash/releases/tag/v1.5.8)，不用安装器或滚动版本别名。[上游记录](https://api.github.com/repos/unixwin/niubash/releases/tags/v1.5.8)中的归档摘要和独立计算的文件树摘要保存在[校验代码](../src/niu-runtime.ts)中。

| 目标 | 归档文件 |
|---|---|
| `win32-x64` | `niubash-v1.5.8-win-x64.tar.gz` |
| `win32-arm64` | `niubash-v1.5.8-win-arm64.tar.gz` |
| `linux-x64` | `niubash-v1.5.8-linux-x86_64.tar.gz` |
| `linux-arm64` | `niubash-v1.5.8-linux-aarch64.tar.gz` |
| `darwin-x64` | `niubash-v1.5.8-macos-x86_64.tar.gz` |
| `darwin-arm64` | `niubash-v1.5.8-macos-aarch64.tar.gz` |

六份归档都核过文件树，只有 Windows x64 做过[真机验证](verification.md)，版本标识为 `1.5.8`、`rubash git 4baeefabb85c`。Windows ARM64 包只带 WinuxCmd 一组工具，没有 x64 的完整工具集。Linux 和 macOS 使用系统工具。文件校验不证明目标机器能运行，也不代表已满足分发条件。

## 文件树如何校验

[旧打包脚本](../scripts/pack-runtime.mjs)从 `dist/niubash/` 读取单个归档，先核对 SHA-256，再解到临时目录。只有文件树、许可文件和可执行入口检查通过，才把原归档写入 `runtime/`。旧包还需要 `tar` 解包，构建和运行时都不下载引擎。

文件树包含 `LICENSE`、说明文件，以及 Windows `licenses/` 下的组件许可和来源。每个目录记作 `路径 -`，每个普通文件和硬链接记作 `路径 文件SHA-256`，路径相对于版本目录。每行以 LF 结束，按整行排序，再计算 UTF-8 全文的 SHA-256。只接受指向归档内已出现普通文件的硬链接，拒绝符号链接、外部硬链接和越界路径。

## 旧版如何选择引擎

[解析器](../src/niubash.ts)只查插件相对目录中与当前平台匹配的归档。它先校验归档，再核对缓存；单独留下旧缓存不能启用 Niubash。解析器不读取工作区里的引擎配置，不改 `PATH`，也不执行命令。

当时的缓存位于 `DSH_HOME` 下的 `dsh-daydream/runtime/<版本和平台>/`，入口为 `niu` 或 `niu.exe`。`DSH_HOME` 须为已存在的绝对路径，未设置时取用户主目录下的 `.dsh`。缓存须在工作区外，只有当前用户能写入；Windows 文件系统还需支持硬链接。解析器会排除当前进程工作目录内的缓存，但无法判断远程工作区，调用方须先确认目标为同一台本地主机。

同一进程内的并发请求共享一次准备，跨进程请求按版本加锁。缓存损坏时，只从校验通过的归档重建一次，在临时目录验完后改名启用。进程异常退出可能留下 `<版本和平台>.lock` 空目录，只有确认没有进程仍在准备该版本时才能移走它。

缺包、校验失败、锁超时或权限不足时，`resolveNiubash()` 返回 `undefined`。显式指定的引擎不可用时不自动换用其他引擎；拒批或启动状态不明时不重试命令。
