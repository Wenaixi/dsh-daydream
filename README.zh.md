# 白日梦 · dsh-daydream

[English](./README.md) | [简体中文](./README.zh.md)

[![npm](https://img.shields.io/npm/v/dsh-daydream?label=npm&color=CB3837)](https://www.npmjs.com/package/dsh-daydream)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.4.x-7c3aed)](https://github.com/deepseek-ai/deepseek-harness)
[![Node](https://img.shields.io/badge/node-%5E24.22.3%20%7C%7C%20%3E%3D26.13.1-5FA04E)](https://nodejs.org)
[![Search](https://github.com/Wenaixi/dsh-daydream/actions/workflows/search.yml/badge.svg)](https://github.com/Wenaixi/dsh-daydream/actions/workflows/search.yml)
[![Benchmark](https://github.com/Wenaixi/dsh-daydream/actions/workflows/benchmark.yml/badge.svg)](https://github.com/Wenaixi/dsh-daydream/actions/workflows/benchmark.yml)

白日梦（Daydream）是 DeepSeek Harness 的工作区搜索和批量读取插件。模型可以一次读取多个文件的指定行段。你可以在 Web 输入框里输入 `/dd`，查看当前会话、后台任务和验收命令的退出状态。

## 安装

需要 DSH `>=0.4.0-rc.2 <=0.4.99` 和 Node.js `^24.22.3 || >=26.13.1`。下文以 `web` 为例，使用其他 profile 时请换成对应名称。

测试分支采用[六平台分包](docs/niubash.md)，请勿把已发布的 0.1.0 通用包当作新版离线包。

从 npm 安装：

```sh
dsh plugin --profile web add dsh-daydream@0.1.0
```

也可以从 [GitHub Releases](https://github.com/Wenaixi/dsh-daydream/releases/tag/v0.1.0) 下载 `dsh-daydream-0.1.0.tgz` 和 `SHA256SUMS`。在 PowerShell 里用 `Get-FileHash .\dsh-daydream-0.1.0.tgz` 对照清单，macOS 或 Linux 可用 `shasum -a 256 -c SHA256SUMS`。摘要一致后，在下载目录执行：

```sh
dsh plugin --profile web add ./dsh-daydream-0.1.0.tgz
```

两个渠道用的是同一份安装包，内含 Windows x64、Linux x64（glibc）和 macOS arm64 的 Rust 搜索引擎。没有匹配系统、架构的引擎或加载时校验不通过，会使用 DSH 提供的 ripgrep，无需在本机编译。依赖许可原文见包内的 `THIRD-PARTY-NOTICES.txt`。

执行 `dsh web` 启动 Web。若已在运行，重启对应实例后刷新页面。打开一个会话，试着这样提问：

> 在 `src` 下找出提到 `createSession` 的文件。给我看它的定义和一处调用，带上行号，不改文件。

在插件管理器打开白日梦，展开“当前会话”，可以看到各项工具是否已接管。`/dd` 的“概览”显示本机选用的搜索引擎，即使当前模式没有搜索权限，这里也会显示引擎名。

## 工具与权限

白日梦沿用当前模式的权限。原本能直接调用的工具仍可直接调用，PTC 模式下的工具仍从 `run_code` 内调用。如果替代工具在原来的位置不可用，DSH 会保留原工具。编辑、打补丁和写入仍交给 DSH。

| 工具 | 用法 |
| --- | --- |
| `dd_glob` | 用一个或多个模式找文件。省略模式时只列当前层的文件。 |
| `dd_grep` | 按正则或原文查找，返回匹配行、路径、命中行数或可能的声明。 |
| `dd_read` | 一次读最多 16 个行段，按字节续读长行，或通过 `ref` 回看命令输出。 |
| `dd_bash` | 执行 Bash 命令或脚本。若返回任务 ID，先查任务状态，避免重复执行。 |

搜索默认遵守项目忽略规则。需要查依赖等被忽略的文件时，再明确要求包含它们。看到 `complete: false` 时，先看原因和翻页游标。新查询会重新扫描工作区，翻页则读取上一次查询的快照。

平台分包在 Windows、Linux（glibc）和 macOS 上默认使用内置 Niubash，保留用户明确选择的系统解释器。缺包或校验失败时保留 DSH 原入口，不影响搜索。遇到拒批、超时或中断，白日梦不会换引擎重跑命令。

## 设置与会话检查器

工具优先级可以全局设置，也可以按模式单独调整。如果另一款插件也接管了同一工具，可选“其他插件优先”。要让白日梦完全退出这一项，请选“不参与”。

遇到方案选型等问题，白日梦可以借助 DSH 原生计划提请评审。“自动提前整理对话”默认关闭。开启后可能提前调用摘要模型，但不会推迟 DSH 原有的整理时间。

检查器最多统计当前分支最近 20,000 条事件。“验收”对照待办和已记录的命令结果，不执行测试。“任务”可以查看日志尾部，也可以在确认后请求停止任务，这可能一并停止子进程。

搜索游标和命令长输出共用内存，默认上限 64 MiB，最多保留 24 小时。回看空间或时长设为 0 即可关闭。DSH 自身的日志和溢出文件另行管理。

## 更新或卸载

更新至最新版：

```sh
dsh plugin --profile web add dsh-daydream@latest
```

如需卸载：

```sh
dsh plugin --profile web remove dsh-daydream
```

卸载不会撤销已执行的命令，也无法恢复 DSH 已经整理成摘要的原文。

## 文档

- [工具参数、设置和故障排查](./docs/usage.md)
- [搜索行为与限制](./docs/search.md)和[基准测试](./docs/benchmark.md)
- [旧版验证记录](./docs/verification.md)，仅适用于当时的构建

[参与贡献](./CONTRIBUTING.md) · [安全问题](./SECURITY.md) · [更新日志](./CHANGELOG.md) · [MIT 许可](./LICENSE)
