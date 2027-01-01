# dsh-daydream · 白日梦

DSH 0.4 的开发工具增强插件，当前为本地验证版 `0.1.0-alpha.1`。沿用原会话模式，不创建预设或常驻按钮。插件页设置工具优先级与模式例外；在 Web 输入 `/dd` 打开当前会话的概览、效率、任务和验收页。

## 本地试用

只在独立测试 profile 中加载与操作系统和处理器匹配的本地包。当前 Windows x64 归档包含 Niubash 1.5.8，**只供本机验证，不得上传、发布或再分发**。未完成第三方组件配套源码的发布核对。宿主提供 DSH/React 运行依赖；离线指引擎已随包准备，并非脱离 DSH 独立运行。

在已备好官方 Web profile 的临时 `DSH_HOME` 下，使用 DSH 的本地包安装入口选取构建的 `.tgz`。本仓的自动化验证在临时目录直接解包，挂载官方运行时依赖，不使用现有用户配置。没有预装测试环境时，优先按下面的开发验证步骤测试。禁用或移除插件即可撤销接管；已执行命令、宿主记录和已生成的对话摘要不会被撤销。

## 使用

正常用自然语言描述任务即可。模型看到的入口取决于原模式：普通模式直接调用，PTC 从 `run_code` 内调用。未提供相应能力的模式不新增权限，保留连续终端、原生写入、补丁和编辑。不要让另一款替代插件同时强制隐藏相同的原工具。

| 工具 | 示例参数 | 说明 |
|---|---|---|
| `dd_glob` | `{"path":"src","pattern":["*.ts","*.tsx"]}` | 多条件查找；不给 pattern 时浏览当前层文件 |
| `dd_grep` | `{"pattern":"createSession","literal":true,"view":"files"}` | 文件、匹配行、计数或候选声明；定义候选不是语言服务器解析 |
| `dd_read` | `{"files":[{"file_path":"src/index.ts","offset":1,"limit":30},{"file_path":"README.md"}]}` | 最多 16 个区间；重叠范围合并。`full:true` 可重新展示已发送过的相同结果 |
| `dd_bash` | `{"description":"检查当前版本","command":"git --version"}` | 命令与 `script_path` 二选一；长任务使用 DSH 的 `job_output`、`job_kill` 等原生工具 |

- 默认 `scope: project` 遵守项目忽略规则；明确需要查依赖时改用 `scope: all`。`intent: locate` 可提前返回，不报告精确总数；完整核查用默认的 `intent: all`。`complete:false` 时检查 `reason`、`cursor` 和续读位置，不能当作全部结果。翻页只传 `cursor`。
- 读取按行从 1 开始。单行窗口使用从 0 开始的 `byteOffset` 与 `byteLimit`；有 `version` 的续读应原样回传版本。超长行的额外取段限可确认的本地提供者，单行上限 8 Mi 字符。
- 命令长输出有 `ref` 时，可以用 `dd_read` 的 `ref` 和行号只读原记录。临时快照仅存在于内存，默认 64 MiB、最长 24 小时，权限、配置、会话或进程改变后可能提前失效；空间或时长设为 0 可关闭。宿主自身的日志与溢出文件仍遵守其策略。
- Windows 默认 Niubash。符合条件的本地完全访问调用可直接启动；其他兼容路径由官方执行器发起。引擎不可用保留原终端，不能把 PowerShell 语法直接当 Bash。Linux/macOS 默认系统 Bash。拒批、超时或结果不明不自动重跑。
- 配置默认跟随 DSH 对话整理线。可选择提前整理、设置触发比例和保留量；不能推迟宿主原生阈值，历史工具裁剪和摘要摘录仍由宿主管理。整理会调用宿主摘要模型。研判是对原生计划的辅助，不是权限沙箱；不自动批准或执行验收脚本。
- 检查器根据当前分支最近最多 20,000 条事件统计。缺少数据时显示未知，模型标记完成不是执行成功。原文查看不重跑工具，任务日志不推进模型读取位置。手动停止任务必须确认；可能连同子进程一起停止。

## 开发验证

在 Node 26.14 和 npm 11 下验证。只在新建的临时环境运行宿主，禁止使用真实凭据。开发命令在仓库根执行：

```powershell
npm ci --ignore-scripts
npm run build
# 在 DSH 进程提供的安装目录布局下，指向含 node_modules 的安装前缀
$env:DD_TEST_DSH_RUNTIME = (Resolve-Path "$env:DSH_INSTALL_DIR/../../..").Path
npm run verify
python -B scripts/verify-web.py
```

源码不包含二进制；需要真机验证时先按[离线引擎说明](docs/niubash.md)准备本机平台的官方归档。未设置运行时前缀时，部分集成测试会跳过。网页脚本需要 Windows、Python Playwright、Chrome、官方 DSH 安装目录及可用的本地子进程组件。`npm run build` 负责类型检查和双端打包；`npm test` 使用最近的构建产物，修改后应运行 `npm run verify`。

更多：[验收记录与限制](docs/verification.md) · [同范围基准](docs/benchmark.md) · [设计规格](docs/superpowers/specs/2027-01-01-daydream-design.md)。
