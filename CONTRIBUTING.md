# 参与白日梦开发

修正错字或补充示例可以直接提 PR。想改工具参数、默认行为或权限范围，建议先在 [Issues](https://github.com/Wenaixi/dsh-daydream/issues) 里举个例子，说明现在卡在哪一步。疑似漏洞请按[安全报告指南](SECURITY.md)私下反馈。

## 准备改动

从自己的 fork 新建分支，一个 PR 解决一个问题。修复缺陷时，补一个能在旧实现上失败的用例。用户能看到的行为变了，请同步更新[使用说明](README.md)。

涉及搜索时，先读[搜索约定](docs/search.md)。例如，改动 `dd_grep` 的分页逻辑，要检查翻页后有没有漏行或重复，结果不完整时能否看出原因。遇到拒批、撤权或执行状态不明时，不要换引擎重试。

测试只用临时目录和虚构数据。请勿提交真实会话、日志原文、凭据或编译产物。

## 查看验证结果

编译、测试、打包和性能对比只在 GitHub 托管的运行器上进行。不要在本机运行这些步骤，也不要用日常使用的 DSH 实例做验证。

提交 PR 后，查看对应提交的 [Search](https://github.com/Wenaixi/dsh-daydream/actions/workflows/search.yml) 结果。如果检查还没运行，在 PR 里注明即可。需要对比性能时，请说明要比较的场景，附上已有的 [Benchmark](https://github.com/Wenaixi/dsh-daydream/actions/workflows/benchmark.yml) 运行链接。比较耗时前，先核对两边的权限、搜索范围和结果是否一致。

普通 PR 不需要改版本号或打标签。维护者用 `v0.1.0` 这样的版本标签触发发布，发布流程将 Linux、Windows 和 macOS 的搜索引擎合并到同一个 `dsh-daydream` 包。

项目采用 MIT 许可证。请确认你有权按该许可提交改动，并遵守[行为准则](CODE_OF_CONDUCT.md)。
