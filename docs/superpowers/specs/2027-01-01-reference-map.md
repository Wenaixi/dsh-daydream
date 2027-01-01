# 白日梦参考能力对照

本表追踪进入[设计规格](2027-01-01-daydream-design.md)的取舍，不是代码复用清单或测试通过报告。编号对应规格第 8 节。路径相对各参考仓根目录；后续改版按提交定位，不依赖本机绝对路径。

| 简称 | 源码基线 |
|---|---|
| OPS | [T-Auto/dsh-ops](https://github.com/T-Auto/dsh-ops/tree/062d88d78bf93c21d9ce766da896e3f05cd0f4c1) · 0.5.13 |
| Pure | [Wenaixi/dsh-ops-pure](https://github.com/Wenaixi/dsh-ops-pure/tree/d7a6f745927e2a23368270d210bd33f79350c6d8) · 本地检出 `d7a6f745` |
| Flash | [LarryE135/dsh-flash-presets](https://github.com/LarryE135/dsh-flash-presets/tree/13e419bf62f0d5ee558f2e2c702725f8cbcbb4a6) · 0.4.6-alpha1 |
| DSH | `@deepseek-ai/dsh` 0.4.0-rc.1 安装包及其同版子包。Flash 原包要求 rc.2，不能把 rc.1 上的替身测试写成真实共存 |

## 逐项决策

| 来源与证据 | 采用、改造或舍弃 | 验收 |
|---|---|---|
| OPS `src/presets/defaults.ts:42-64`、`docs/配置参考.md:149-178` | 保留模式差异，去掉按精确 ID 手动接入的前提。未知名字也检测能力 | A01、A06 |
| Pure `src/index.ts:63-96`、`cordis.patch.yml:16-43` | 保留不加专属模式的方向，不带旧模式迁移、重复的逐模式配置和遗留模块 | A01、A06 |
| OPS `src/publication/replacements.ts:65-104`、`test/publication-fail-open.test.mjs:40-65` | 先确认可调用再隐藏，永久准备故障恢复原入口；不抢其他插件的限制 | A01、A05、A06 |
| Flash `lib/hybrid.js:196-236`、`lib/shell-preference.js:95-114` | 保留直调和程序内混合分工，不安装第二个根注册表；拒批绝不换壳 | A01、A05 |
| OPS `src/cli/niubash-payload-manifest.json:1-21`、`src/niubash/runtime.ts:106-161` | 固定官方 Niubash，校验、并发准备和目录隔离；扩展到按平台交付，首次使用离线 | A05、A11 |
| OPS `docs/使用指南.md:240-252`、`src/shells/jobs.ts:67` | 接受脚本路径、任务标签、原任务转后台，准备超时与进程已启动分开 | A05 |
| OPS `src/shells/failure.ts:19`、`src/shells/job-wait-guidance.ts:31` | 区分未知副作用，提醒先核查；只对已知无效等待提示宿主任务等待方式 | A05、A07 |
| OPS `src/shells/json-digest.ts:50-99` | 保留 stderr、原文可查和至少 20% 的摘要收益门槛；不要破坏程序值 | A04、A10 |
| OPS `native/crates/ops-files/src/file_many.rs:89-98`、`test/context-read-dedup.test.mjs:12-39` | 批读逐项返回、可续读；先鉴权再确认上下文内有相同正文，不能靠路径跳过读取 | A02、A04 |
| OPS `test/glob-browse.test.mjs:53-85`、`native/crates/ops-search/src/search.rs:536-643` | 一层浏览、多模式扫描、按需修改时间排序，不默认维护跨平台常驻索引 | A03、A10 |
| OPS `test/search-early-exit.test.mjs:13-34`、`test/grep-definitions.test.mjs:22-45` | 定位允许早停，查全不能早停；定义候选与普通匹配分开 | A03 |
| OPS `test/ptc-projection-worker.test.mjs:49-59`、`native/crates/ops-results/src/references.rs:302-355` | 复用命中位置与临时结果范围，不另造查询语言、永久结果库或加载工具 | A02、A04 |
| OPS `src/execution/worker-pool.ts:236-282`、Flash `lib/fl-bash/standby.js` | 首版不照搬跨平台 Worker 或待命池。先用实际耗时和空闲资源证明是否值得 | A05、A10 |
| Flash `cordis.patch.yml:25-69`、`cordis.patch.yml:213-232` | 吸收批量、避免无效重试和验证优先；不复制角色提示、硬轮数、专属预设或低频插件禁用名单 | A01、A07、A10 |
| Flash `lib/tool-concurrency.js:1-32`、`lib/prompt-cache.js:1-9` | 只为自有只读工具声明安全并发；稳定工具前缀，不补丁宿主提示词或定期扫描注册表 | A06、A10 |
| Flash `lib/guidance.js:185-214`、`lib/review-guard.js:468-488` | 有证据才简短纠偏，同步去重；人工等待超时不算拒绝，不自行重新送审 | A07 |
| Flash `lib/plan-bridge.js:67-90`、`lib/plan-copy.js:63-70` | 使用现有计划服务，先研判、再澄清、再确认是否整理。舍弃虚报无限预算和自动批准 | A07 |
| Flash `lib/compaction-config.js:193-253`、`lib/compaction-budget.js:32-49` | 可调比例、近期内容、配置来源和预算校验；拒绝修改共享引擎或套用固定 25%／35% | A08、A09 |
| Flash `lib/insights.js:16-40`、`lib/insights.js:150-230` | 分支内按需聚合用量、缓存、压缩、重读和子调用；不把缺失数据和启发式诊断算成精确收益 | A09、A10 |
| Flash `lib/acceptance.js:11-24`、`lib/acceptance.js:175-248`、`lib/delivery-gate.js:1-31` | 保留只读证据与重跑作废机制；不自动执行项目脚本，不将任务启动当验收通过 | A07、A09 |
| Flash `lib/fl-bash/monitor.js:4-54`、`lib/client.js:1613-1645` | 区分运行与静默时间，看日志不抢游标；不复制输入框入口及常驻刷新 | A05、A09 |
| OPS `docs/tui-panel.zh.md:25-35`、`src/ui/panel/events.ts:74-141` | 保留调用状态与业务结果之分，舍弃额外录制会话、独立本地网页服务与终端常驻侧栏 | A04、A09 |

## 宿主复核锚点

| DSH 包和入口 | 需要保持的事实 |
|---|---|
| `dsh-agent-preset-registry/README.md:56-64`、`dsh-tools/lib/index.js:571-645` | 旧会话可保留旧组合；作用域自己的注册和继承工具过滤不是同一层 |
| `dsh-tools/lib/types/step.d.ts:5-34`、`dsh-tool-registry-ptc/lib/index.js:1448-1484` | 直调声明和程序绑定按步骤固定；存在注册不等于本次可用 |
| `dsh-tool-fs/lib/index.js:367-389`、`dsh-tool-fs-search/lib/index.js:684-701` | 读取触发版本观察；原生 glob 包含隐藏和忽略项，并按修改时间排序，性能比较必须对齐范围 |
| `dsh-compaction-basic/lib/types/index.d.ts:24-109`、`dsh-compaction-basic/README.md:64-94` | 只读配置；区间整理与强制整理并非同一行为；区别最近原文和摘要摘录 |
| `dsh-client-ui-commands/README.md:32-36`、运行时插槽 `plugins.bundle.config`、`tool.call.toolview`、`shell.overlay` | 客户端动作不是新消息；界面只占自有键，报告按需打开 |

本表覆盖当前确定的产品取舍，不宣称已穷举参考项目全部代码。若对照发现额外行为，只有能对应用户场景和可失败的验证时才纳入。
