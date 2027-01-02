# 终端对照：先看层级，再看耗时

从 [GitHub Actions](https://github.com/Wenaixi/dsh-daydream/actions) 手动运行终端对照，选择要验证的提交所在分支。每个平台单独查看任务摘要；不要把不同机器、不同层级的毫秒数相除。没有成功样本时，`N/A` 表示未测，不是零耗时或通过。

## 对照范围

| 层级 | 平台与入口 | 时间包含什么 |
|---|---|---|
| 工具 | Linux、macOS：DSH `bash` 与本次构建的 Daydream `dd_bash` | 两个隔离的 Cordis 测试宿主，共用同一工作目录。均经 `ctx.tools.execute()`、本机 Bash 执行器、真实子进程和工具渲染，不计安装与插件加载。 |
| 进程 | 系统 Bash（Windows 固定使用 Git for Windows 的 `bin/bash.exe`，不使用 WSL）、`pwsh`；Windows x64 另测下表程序 | 每次直接新建进程，直到取完 stdout、stderr 和退出状态。没有插件、预热池、审批或模型往返。 |

Windows 正式包不含 Niubash，保留原生 `pwsh`，不把独立引擎当作 `dd_bash`。Linux、macOS 下的 Daydream 使用系统 Bash，因此进程表不重复列一个 Daydream。此处不衡量完整 OPS 或 Flash 预设，也不比较后台任务与沙箱开销。

| Windows x64 进程 | 固定公开来源 | 核对方式 |
|---|---|---|
| OPS 的 `niu.exe` | [dsh-ops 0.5.14](https://github.com/T-Auto/dsh-ops/releases/tag/v0.5.14) | 校验 tgz 摘要、包名和版本，取出包内 [Niubash 1.5.8](https://github.com/unixwin/niubash/releases/tag/v1.5.8) 归档，核对[摘要和文件树](https://github.com/Wenaixi/dsh-daydream/blob/main/src/niu-runtime.ts)后运行。 |
| Flash 的 `flash-sh.exe` | [Flash 0.4.6-alpha2 发行说明](https://github.com/LarryE135/dsh-flash-presets/releases/tag/v0.4.6-alpha2) 指定的 [fl-bash 1.2.9 独立程序](https://github.com/LarryE135/fl-bash/releases/tag/v1.2.9) | 校验 EXE 摘要和版本，使用一次性命令模式，不启用 `--standby`。 |

## 正确性和读数

- 短命令输出 `ready` 并返回 0；错误命令只向 stderr 写 `failed` 并返回 17；长命令从带空格的路径读取 600 行日志，返回 17。Bash 使用 `cat`，PowerShell 用 `.NET` 读取同一文件。每次精确比较两条输出流和退出码，只将 CRLF 归一成 LF。错误、截断、超时或校验不符使任务失败，不删掉慢样本再试。
- 工具层还核对每次实际启动的参数和次数，要求摘要保留错误位置，使用 `dd_read` 凭引用取回第 301 行，不重跑命令；在原生 `bash` 入口拒绝执行时，两边都必须零启动。这是前台测试宿主的验证，不是完整权限矩阵。
- 同一用例串行轮换起始位置；每个入口的第 0 轮单列，随后 `DD_SAMPLES` 轮取中位数（偶数取中间两项均值）和 P95（升序第 `ceil(0.95 × n)` 项）。版本探测与下载不计时，首样本不是冷磁盘统计。默认 30，范围 5 到 100；少于 30 次只作快速检查。
- [脚本](https://github.com/Wenaixi/dsh-daydream/blob/main/scripts/bench-shell.mjs)把摘要写入 `dist/shell-benchmark.md` 并追加到 `GITHUB_STEP_SUMMARY`。`dist/shell-samples.json` 记录提交、平台、版本、已验证下载的 URL 和 SHA-256、轮次、顺序、耗时、退出码和字节数。`bytes` 是工具首个文本块或进程两条流的 UTF-8 字节数，不是 Token；`hostCpuUs` 与 `rssBytes` 是 Node 宿主 CPU 增量和采样时的常驻内存，不含子进程，不能用来比较引擎资源消耗。

在 [Benchmark](https://github.com/Wenaixi/dsh-daydream/actions/workflows/benchmark.yml) 中选 `suite=shell` 即可。工作流用 Node 26 和锁定依赖，不给对照程序传令牌，不运行上游安装脚本。外部文件、测试用户目录和工作区会在任务结束时清理。平台不支持或非 Windows 缺少 `pwsh` 会标为 `N/A`；必测程序缺失、下载失败或摘要不符会让该平台失败。只上传上述报告，不上传引擎、临时目录或外部归档。
