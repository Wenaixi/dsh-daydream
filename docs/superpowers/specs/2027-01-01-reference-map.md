# 白日梦初版的参考项目与取舍（2027-01-01）

这份历史记录说明[初版设计](2027-01-01-daydream-design.md)为什么选用或放弃某种做法。表内编号对应设计第 8 节的验收目标，实际测试范围见[旧版验证记录](../../verification.md)。源码路径相对于表中各项目的根目录，行号仅适用于列出的版本。

初版曾考虑按平台分发 Niubash，也暂缓了常驻进程方案。后来的发行包[不含 Niubash](../../niubash.md)，[Rust 搜索](../../search.md)则按需复用短期进程。

## 参考版本

| 简称 | 当时查阅的版本 |
|---|---|
| OPS | [T-Auto/dsh-ops 0.5.13](https://github.com/T-Auto/dsh-ops/tree/062d88d78bf93c21d9ce766da896e3f05cd0f4c1) |
| Pure | Wenaixi/dsh-ops-pure，提交 `d7a6f745927e2a23368270d210bd33f79350c6d8` |
| Flash | [LarryE135/dsh-flash-presets 0.4.6-alpha1](https://github.com/LarryE135/dsh-flash-presets/tree/13e419bf62f0d5ee558f2e2c702725f8cbcbb4a6) |
| DSH | `@deepseek-ai/dsh` 0.4.0-rc.1 及其同版子包。Flash 原包要求 rc.2，rc.1 上的模拟测试无法证明两款插件可以共存。 |

## 模式与工具接入

| 参考位置 | 初版决定 | 验收 |
|---|---|---|
| OPS `src/presets/defaults.ts:42-64`、`docs/配置参考.md:149-178` | 按实际能力区分模式。即使不认识预设名，也能检查可用工具，无需用户先填 ID。 | A01、A06 |
| Pure `src/index.ts:63-96`、`cordis.patch.yml:16-43` | 沿用现有模式，省去专属预设、旧模式迁移、重复配置和遗留模块。 | A01、A06 |
| OPS `src/publication/replacements.ts:65-104`、`test/publication-fail-open.test.mjs:40-65` | 替代工具能调用后才隐藏原入口。引擎持续无法就绪时恢复原入口，仍遵守其他插件的限制。 | A01、A05、A06 |
| Flash `lib/hybrid.js:196-236`、`lib/shell-preference.js:95-114` | 保留直调和程序内调用的分工，不再安装一个根注册表。用户拒批后不能换终端重试。 | A01、A05 |
| Flash `cordis.patch.yml:25-69`、`cordis.patch.yml:213-232` | 鼓励批量处理、先核实结果并避免无效重试。未采用角色提示、硬性轮数、专属预设或低频插件禁用名单。 | A01、A07、A10 |
| Flash `lib/tool-concurrency.js:1-32`、`lib/prompt-cache.js:1-9` | 只为自己的只读工具声明安全并发，保持工具前缀稳定。不改宿主提示词，也不定期扫描注册表。 | A06、A10 |

## 文件、命令和结果

| 参考位置 | 初版决定 | 验收 |
|---|---|---|
| OPS `native/crates/ops-files/src/file_many.rs:89-98`、`test/context-read-dedup.test.mjs:12-39` | 批读逐项返回并支持续读。每次先鉴权并读取，再判断上下文里是否已有相同正文；仅凭路径不能跳过读取。 | A02、A04 |
| OPS `test/glob-browse.test.mjs:53-85`、`native/crates/ops-search/src/search.rs:536-643` | 支持浏览一层目录、一次扫描多种模式、按需依修改时间排序。默认不维护跨平台常驻索引。 | A03、A10 |
| OPS `test/search-early-exit.test.mjs:13-34`、`test/grep-definitions.test.mjs:22-45` | 定位可以早停，查全要扫完。定义候选和普通匹配分开展示。 | A03 |
| OPS `test/ptc-projection-worker.test.mjs:49-59`、`native/crates/ops-results/src/references.rs:302-355` | 复用命中位置与临时结果范围，不另设查询语言、永久结果库或加载工具。 | A02、A04 |
| OPS `src/cli/niubash-payload-manifest.json:1-21`、`src/niubash/runtime.ts:106-161` | 初版拟按平台提供固定版本的官方 Niubash，首次使用可离线准备。校验归档，隔离目录，并发请求共用一次准备。 | A05、A11 |
| OPS `docs/使用指南.md:240-252`、`src/shells/jobs.ts:67` | 支持脚本路径、任务标签和原任务转后台。准备阶段超时要与进程启动后的超时分开报告。 | A05 |
| OPS `src/shells/failure.ts:19`、`src/shells/job-wait-guidance.ts:31` | 命令副作用不明时先核查。只有确认等待方式无效时，才提示使用宿主任务等待接口。 | A05、A07 |
| OPS `src/shells/json-digest.ts:50-99` | 摘要须保留 stderr，原文能回看，展示字节至少减少 20%。程序拿到的结构化值不随摘要改变。 | A04、A10 |
| OPS `src/execution/worker-pool.ts:236-282`、Flash `lib/fl-bash/standby.js` | 暂缓引入跨平台工作进程或待命池，先衡量启动耗时与空闲资源占用。 | A05、A10 |

## 计划、对话整理和会话检查器

| 参考位置 | 初版决定 | 验收 |
|---|---|---|
| Flash `lib/guidance.js:185-214`、`lib/review-guard.js:468-488` | 确认出现错误才给简短提示，同一步不重复。等待人工答复超时不算拒绝，也不自动重新送审。 | A07 |
| Flash `lib/plan-bridge.js:67-90`、`lib/plan-copy.js:63-70` | 使用现有计划服务，先判断是否需要澄清，再问用户要不要整理计划。按实际预算处理，不能自动批准。 | A07 |
| Flash `lib/compaction-config.js:193-253`、`lib/compaction-budget.js:32-49` | 支持调整比例和近期保留量，展示配置来源并检查预算。不改共享引擎，不固定套用 25% 或 35%。 | A08、A09 |
| Flash `lib/insights.js:16-40`、`lib/insights.js:150-230` | 按需汇总当前分支的用量、缓存、整理、重读和子调用。缺失数据保留为未知，疑似重读不计作精确浪费。 | A09、A10 |
| Flash `lib/acceptance.js:11-24`、`lib/acceptance.js:175-248`、`lib/delivery-gate.js:1-31` | 只读已有证据。重跑使旧结论失效，任务启动不能算验收通过，检查器也不自动执行项目脚本。 | A07、A09 |
| Flash `lib/fl-bash/monitor.js:4-54`、`lib/client.js:1613-1645` | 分开显示运行和静默时长，查看日志不推进读取游标。不增加输入框入口或常驻刷新。 | A05、A09 |
| OPS `docs/tui-panel.zh.md:25-35`、`src/ui/panel/events.ts:74-141` | 分开显示工具调用状态和业务结果。无需额外录制会话、开设本地网页服务或常驻终端侧栏。 | A04、A09 |

## DSH 0.4.0-rc.1 的约束

| 宿主包内位置 | 对设计的影响 |
|---|---|
| `dsh-agent-preset-registry/README.md:56-64`、`dsh-tools/lib/index.js:571-645` | 旧会话可能保留旧组合。作用域自己注册的工具和继承的工具受不同层级的过滤规则约束。 |
| `dsh-tools/lib/types/step.d.ts:5-34`、`dsh-tool-registry-ptc/lib/index.js:1448-1484` | 每一步分别固定直调声明和程序绑定。注册表中有条目，还要核对这一步能否调用。 |
| `dsh-tool-fs/lib/index.js:367-389`、`dsh-tool-fs-search/lib/index.js:684-701` | 读取会触发版本观察。原生 glob 包含隐藏项和忽略项，并按修改时间排序，性能对照要使用相同范围和排序。 |
| `dsh-compaction-basic/lib/types/index.d.ts:24-109`、`dsh-compaction-basic/README.md:64-94` | 配置只读。区间整理与强制整理行为不同，近期原文保留量也要和摘要摘录分开。 |
| `dsh-client-ui-commands/README.md:32-36`、插槽 `plugins.bundle.config`、`tool.call.toolview`、`shell.overlay` | 客户端动作无需发送新消息。界面只注册自己的键，报告由用户按需打开。 |
