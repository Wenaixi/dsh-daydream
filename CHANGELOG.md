# Changelog

本文记录白日梦（`dsh-daydream`）面向用户的变化，格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### Changed

- 最低 DSH 版本提高到 `0.4.0-rc.2`。RC1 及更旧版本需要先升级宿主。
- 平台包按系统与架构提供 Niubash 1.5.10 和 Rust 搜索程序。六种目标默认使用 Niubash；解释器未就绪时保留 DSH 原工具。
- 移除四个工具的自绘调用和结果卡，统一使用 DSH 原生展示。带 `ref` 的命令输出仍可通过 `dd_read` 回看。
- 移除 `/dd` 命令、会话检查器、历史聚合、任务订阅和专用回看接口；设置页只读取当前状态。

## [0.1.0] - 2027-01-02

### Added

- 在 DSH 0.4 的现有会话中按权限接入 `dd_glob`、`dd_grep`、`dd_read` 和 `dd_bash`。普通模式直接调用，PTC 模式从 `run_code` 内调用。可分别设置工具优先级，也可按模式覆盖。替代工具不可用时保留原入口。
- `dd_glob` 可一次查找多种文件名，`dd_grep` 可查看命中行、文件列表、计数或候选定义。默认遵守项目忽略规则；提前停止或超出限制时，结果会标明未查完。
- `dd_read` 一次最多读取 16 个区间，合并同一文件的重叠范围。超长行可以按字节位置续读，文件改动后不能沿用旧版本拼接。
- `dd_bash` 支持命令和脚本文件。长任务交给 DSH 管理，输出带 `ref` 时可用 `dd_read` 回看指定行，无需重跑命令。发行包不含 Niubash，Windows 保留原生 PowerShell，Linux 和 macOS 默认使用系统 Bash。
- 在 Web 会话中输入 `/dd`，可查看概览、效率、任务和验收记录。插件可借助 DSH 原生计划服务辅助研判，也可提前整理上下文。默认跟随 DSH 的整理时间，生成摘要会调用模型。
- npm 和 GitHub Release 使用同一个 `dsh-daydream` 包。托管 CI 将 `win32-x64`、`linux-x64`、`darwin-arm64` 三个目标的 Rust 搜索引擎装入包内。加载时找不到匹配的引擎或校验失败，搜索改用宿主 ripgrep。
- 在 [Benchmark](https://github.com/Wenaixi/dsh-daydream/actions/workflows/benchmark.yml) 选择系统、任务和样本数，可下载逐次计时与汇总表。终端与搜索分开测量，详情见[测试口径](docs/benchmark.md)。

### Security

- 回看临时结果时重新核对调用归属和当前权限。额外留存只用内存，默认上限 64 MiB，最长 24 小时，可在设置中关闭。
- 命令被拒绝、取消、超时或启动状态不明时，不自动重试。

[Unreleased]: https://github.com/Wenaixi/dsh-daydream/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/Wenaixi/dsh-daydream/releases/tag/v0.1.0
