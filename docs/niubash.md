# Niubash 1.5.8 离线包

只接受 [v1.5.8 官方发行页](https://github.com/unixwin/niubash/releases/tag/v1.5.8) 的固定版本 `.tar.gz`，不用安装器和滚动别名。[发行记录](https://api.github.com/repos/unixwin/niubash/releases/tags/v1.5.8) 的资产摘要和独立计算的内容摘要固定在 [niu-runtime.ts](../src/niu-runtime.ts)。构建与运行都不下载引擎。

| 打包参数 | `dist/niubash/` 下的输入文件 |
| --- | --- |
| `win32-x64 --local` | `niubash-v1.5.8-win-x64.tar.gz` |
| `win32-arm64` | `niubash-v1.5.8-win-arm64.tar.gz` |
| `linux-x64` | `niubash-v1.5.8-linux-x86_64.tar.gz` |
| `linux-arm64` | `niubash-v1.5.8-linux-aarch64.tar.gz` |
| `darwin-x64` | `niubash-v1.5.8-macos-x86_64.tar.gz` |
| `darwin-arm64` | `niubash-v1.5.8-macos-aarch64.tar.gz` |

在没有 `runtime/` 的干净构建目录内运行 `node scripts/pack-runtime.mjs linux-x64`，其他目标按表替换参数。脚本先校验归档，再隔离解包并核对完整文件树，然后原样输出到 `runtime/`。每个构建目录只打一个平台；最终插件包必须保留这个目录并打入 `tar` 依赖。普通源码构建不等于平台离线包。

## 许可和发布条件

保留官方包内的 `LICENSE`、说明及 Windows `licenses/` 下各组件的许可和来源。树摘要覆盖每个目录和文件，包括这些文本：相对于版本目录，目录记为 `路径 -`，普通文件和硬链接记为 `路径 文件SHA-256`，按整行排序，每行以 LF 结束，再取 UTF-8 全文的 SHA-256。

**Windows x64 只允许本地验收，不能发布。** 该归档包含 niugit、gawk 和配套动态库；上游提供的来源指针不能替代本项目核实、提供相应 GPL/LGPL 配套源码及构建材料。脚本默认阻断该目标，`--local` 不构成分发许可，也不能阻止外部打包命令收取本地文件。发布前必须在干净目录另行构建。Windows ARM64 官方包只有 WinuxCmd 一组工具，不包含 x64 的完整工具集合；Linux 和 macOS 使用系统工具。跨平台解包通过不代表真机验收或获准发布。

## 运行与排错

宿主调用 `await resolveNiubash()`。仅从插件相对位置读取当前平台归档，在已存在的绝对 `DSH_HOME`（未设时为主目录下的 `.dsh`）下准备 `dsh-daydream/runtime/<版本和平台>/niu[.exe]`。确保该目录只允许当前用户写入、位于工作区外，Windows 需支持硬链接。解析器拒绝当前进程工作目录内的缓存；它不知道远程工作区，调用方须先确认是同一台本地主机。解析器不读取工作区引擎配置、不更改 PATH、不执行命令。

同进程并发共享一次准备，跨进程通过版本锁串行化。归档与缓存均校验；损坏的版本只尝试从完整归档重建一次，经临时目录验证后改名启用。仅允许指向归档内已出现普通文件的硬链接。缺包、校验失败、锁超时或权限不足时返回 `undefined`。如进程异常退出留下 `<版本和平台>.lock`，先确认没有正在准备的进程，再手工移走该空锁目录。显式指定引擎时不能静默替换，拒批和启动状态不明时不得重试。

运行 `node --test test/niubash*.test.ts` 检查损坏归档、并发复用、缓存重建、路径和许可。真机测试另设隔离的 `DSH_HOME`、`HOME`、`USERPROFILE` 和临时工作区，先解析再运行 `--version`，预期为 `1.5.8`、`rubash git 4baeefabb85c`。
