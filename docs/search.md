# dd-search：本机搜索与托管验收

`dd_glob` 和 `dd_grep` 沿用同一套模型参数、原工具授权与结果格式。`/dd` 的引擎名表示本机加载选择，不代表当前会话获得了搜索权限。远程执行请求不转发到本机。

## 进程与数据

- [OPS](https://github.com/T-Auto/dsh-ops/blob/062d88d78bf93c21d9ce766da896e3f05cd0f4c1/src/execution/worker-pool.ts) 将进程工作目录和搜索目录分开，避免待命进程占用 Windows 工作区。[Flash](https://github.com/LarryE135/dsh-flash-presets/blob/13e419bf62f0d5ee558f2e2c702725f8cbcbb4a6/lib/fl-bash/standby.js) 的待命进程会在空闲后退出。这里按需启动，不预热终端，也不共享跨会话进程。
- [宿主适配](https://github.com/Wenaixi/dsh-daydream/blob/main/src/native-search.ts)只在加载时检查包内路径、平台、架构、执行权限与内嵌 SHA-256。缺失或校验失败用宿主 ripgrep。摘要能发现包内二进制错配，不能代替可信下载来源或发布签名。
- [进程管理](https://github.com/Wenaixi/dsh-daydream/blob/main/src/search-worker.ts)通过 DSH 子进程服务启动。每个插件实例最多复用 4 个进程，每个代理至多 1 个；会话对象或目录改变即换进程。忙碌或容量不足时，尚未发送的查询走独立 Rust 进程。取消、代理释放、卸载和空闲 15 秒触发回收。已经发送的查询不重发。
- [内核](https://github.com/Wenaixi/dsh-daydream/blob/main/native/src/main.rs)从宿主取得固定的工作目录。请求与响应是 UTF-8 JSON，每行一帧，版本 `v:1`；单次请求也允许 EOF 结束。查询参数不进入 shell。输入正文上限 96 KiB，响应上限 16 MiB。内容按文件分组，经宿主校验路径、行号、命中数与上下文后再分页。
- `project` 使用项目忽略规则，`all` 允许搜索忽略项；均排除版本控制目录，不主动跟随链接。按文件名或相对搜索根的路径筛选后才读正文。最多 4 个遍历线程，定位早停使用单线程。无持久索引，普通查询重新扫盘，只有显式游标才续取原来已授权的短期快照。

## 如何解读结果

`files` 按文件计，`count` 和正文按命中行计，同一行多次命中只算一次。`definitions` 是文本候选。`byteOffset` 从 0 开始，按行内 UTF-8 字节计；有 BOM 的 UTF-16 先转码。长行正文截取不超过 512 字节的窗口；不是完整文件内容。

正文搜索（包括 `view:files`）每个候选文件最多读取 16 MiB，需检查二进制和编码；`dd_glob` 不读正文。单文件最多输出 32,768 行，最多收集 100,000 个命中文件，另有总输出预算。提前停止、不可读或超限用 `complete:false` 和原因表示；有 `atLeast` 时即使游标用尽也不能当作精确总数。游标过期或保存失败应缩小范围。查询过宽导致最终编码超限时直接报错。

## 验收与性能

[Search 工作流](https://github.com/Wenaixi/dsh-daydream/actions/workflows/search.yml)在 GitHub 托管机器上构建。Linux 跑格式、Clippy 与完整 Node 测试集；Windows 和 macOS 跑搜索及宿主子集。三者都跑 Rust release 测试、双端构建、强制原生用例和[实际包对照](https://github.com/Wenaixi/dsh-daydream/blob/main/scripts/bench-search.mjs)。不使用日常用户目录、付费模型或在线会话。浏览器、旧 Windows 终端包与其他架构不在此矩阵内。

两个隔离的 Cordis 测试宿主共用同一目录，使用真实本机子进程服务和测试代理。1,024 个小文件外加 1 个被忽略的命中文件。每项先测一次新进程，再交替顺序各测 30 次；每次校验 32 条答案，正文还校验行号、文本和字节位置。计时含工具调用，不含插件安装与加载。首查只有一个样本，不等于冷磁盘统计；连续查询的差异包含进程复用收益，不代表扫描算法本身的倍率，也不能换算成 Token。

`package` 任务将三个引擎装入同一份 `.tgz`，写入每个目标的摘要，收集第三方许可。三个 `install` 任务先对照 `SHA256SUMS`，再用 npm 离线安装同一份包，从安装目录加载并确认实际启动路径。测试不执行安装脚本，宿主依赖来自锁定的测试环境。`daydream-universal` 产物保留 14 天，包含安装包和校验清单；请在所有任务通过后使用。正式版也可以从 [Releases](https://github.com/Wenaixi/dsh-daydream/releases) 下载。

### 外部对照

[按需基准](benchmark.md)分别测量大量小文件和少量长文件。两组对照独立计时，首查计入启动，后续默认各 30 次交替执行。每次比较排序后的路径和正文三元组，不评价显示顺序。下面的旧数据只代表当时的两种查询。

1. 原生进程：[OPS 0.5.14](https://github.com/T-Auto/dsh-ops/releases/tag/v0.5.14) 的 `--serve` 与 `dd-search` 都通过标准输入输出连续交换 JSON，按路径查找、完整计数、不取上下文。仅在托管机器核对官方归档摘要并解出对应平台进程，不运行安装脚本，不打入交付包。
2. 工具入口：[Flash 两个预设](https://github.com/LarryE135/dsh-flash-presets/blob/13e419bf62f0d5ee558f2e2c702725f8cbcbb4a6/cordis.patch.yml#L83-L86)均选用 `@deepseek-ai/dsh-tool-fs-search` 并关闭超限采样。这里在同版 DSH 测试环境直接调用这个配置的官方工具及 Daydream，文件查找均请求修改时间排序。未安装完整 Flash 预设，也未计入 `run_code` 或模型往返。

### 可复查的测量快照

[2123cbb 的三平台运行](https://github.com/Wenaixi/dsh-daydream/actions/runs/53180186532)，每格为 30 次连续查询中位数，单位毫秒，**基线 → Daydream**。前两列是原生进程，后两列是工具调用，不能横向相除。

| 托管平台 | OPS 对照 glob | OPS 对照 grep | Flash 配置对照 glob | Flash 配置对照 grep |
|---|---:|---:|---:|---:|
| Windows x64 | 92.97 → 6.61 | 696.86 → 27.88 | 101.18 → 7.25 | 126.32 → 29.91 |
| Linux x64 | 3.81 → 1.28 | 33.33 → 4.33 | 66.89 → 3.04 | 71.63 → 6.16 |
| macOS ARM64 | 7.62 → 5.96 | 144.80 → 17.61 | 10.11 → 7.16 | 23.57 → 18.21 |

并非所有首查都受益。同一轮的包内回退对照中，Windows 文件查找首次调用 ripgrep 为 99.26 ms，Rust 为 114.12 ms。不同引擎的路径策略、元数据收集及输出字段不同，不应把总时差全部归给匹配算法。

[相同引擎的下一轮](https://github.com/Wenaixi/dsh-daydream/actions/runs/53180795354)中，macOS 的文件查找热中位数出现反转：OPS 4.05 ms、Daydream 7.18 ms，官方工具 5.29 ms、Daydream 7.91 ms。每次变更应查看所在提交的摘要，不能拿某次领先当作所有机器上的保证。

## 可迁移的验收经验：区分进程复用与结果缓存

- 症状表现：连续查询和首次一样慢；或查询很快，但修改文件后仍显示旧行。
- 根因类别：生命周期不符。每轮重挂插件会销毁待命进程；只查相同输入又无法排除旧结果复用。
- 判定动作：在宿主启动入口计数并核对可执行文件路径；把首次调用与后续中位数、P95 分列。
- 可失败实验：保持插件加载，连续两次发送同一查询，中间覆盖一个命中文件。要求新内容出现且不再启动进程。卸载后损坏解包副本，再加载必须只启动备用程序。
