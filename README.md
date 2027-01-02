# dsh-daydream

[English](./README.md) | [简体中文](./README.zh.md)

[![npm](https://img.shields.io/npm/v/dsh-daydream?label=npm&color=CB3837)](https://www.npmjs.com/package/dsh-daydream)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![DSH](https://img.shields.io/badge/DSH-0.4.x-7c3aed)](https://github.com/deepseek-ai/deepseek-harness)
[![Node](https://img.shields.io/badge/node-%5E24.22.3%20%7C%7C%20%3E%3D26.13.1-5FA04E)](https://nodejs.org)
[![Search](https://github.com/Wenaixi/dsh-daydream/actions/workflows/search.yml/badge.svg)](https://github.com/Wenaixi/dsh-daydream/actions/workflows/search.yml)
[![Benchmark](https://github.com/Wenaixi/dsh-daydream/actions/workflows/benchmark.yml/badge.svg)](https://github.com/Wenaixi/dsh-daydream/actions/workflows/benchmark.yml)

Daydream (白日梦) adds workspace search and batch reads to DeepSeek Harness. The agent can read up to 16 file ranges in one call. In the Web UI, type `/dd` to inspect the current session, follow a running job or check a command's exit status.

## Installation

Requires DSH `>=0.4.0-rc.2 <=0.4.99` and Node.js `^24.22.3 || >=26.13.1`. The examples use the `web` profile. Substitute the profile you use with DSH.

This branch builds [six platform-specific archives](docs/niubash.md). The published 0.1.0 universal archive is not one of them.

Install from npm:

```sh
dsh plugin --profile web add dsh-daydream@0.1.0
```

Alternatively, download `dsh-daydream-0.1.0.tgz` and `SHA256SUMS` from [GitHub Releases](https://github.com/Wenaixi/dsh-daydream/releases/tag/v0.1.0). Check the archive against `SHA256SUMS` with `Get-FileHash .\dsh-daydream-0.1.0.tgz` in PowerShell or `shasum -a 256 -c SHA256SUMS` on macOS or Linux. If the digest matches, run:

```sh
dsh plugin --profile web add ./dsh-daydream-0.1.0.tgz
```

Both channels use the same archive. It includes the Rust search engine for Windows x64, Linux x64 (glibc) and macOS arm64. If no binary matches the platform and architecture or the file fails validation at load time, Daydream uses DSH's ripgrep. There is no need to build Rust locally. The archive includes dependency licenses in `THIRD-PARTY-NOTICES.txt`.

Start the profile with `dsh web`, or restart it if it's already running, then refresh the browser. Open a session and try asking:

> Find the files under `src` that mention `createSession`. Show me the definition and one caller, with line numbers. Don't edit anything.

In the plugin manager, open Daydream and expand **Current session** to see which tools are active. **Overview** in `/dd` shows the local search engine, even if the current mode doesn't allow search.

## Tools and permissions

Daydream uses the current mode's tool access. Direct calls stay direct, and PTC tools remain inside `run_code`. If a replacement isn't available in the same context, DSH keeps the original tool. Editing, patching and writing still use DSH tools.

| Tool | What it does |
| --- | --- |
| `dd_glob` | Find files with one or more patterns. Omit the pattern to list files one level deep. |
| `dd_grep` | Search by regex or literal text. Return matching lines, paths, line counts or likely declarations. |
| `dd_read` | Read up to 16 ranges, continue a long line by byte offset or open a saved command result by `ref`. |
| `dd_bash` | Run a Bash command or script. If DSH returns a job ID, check the job before starting another run. |

Search respects project ignores by default. Ask to include ignored files only when needed. If a result says `complete: false`, check the reason and any continuation cursor before drawing conclusions. A fresh search scans the workspace again. Paging through a cursor reads the original snapshot.

The platform builds default to bundled Niubash on Windows, Linux (glibc) and macOS. An explicit system preference is preserved. DSH keeps its original tool if the engine is missing or fails verification. Search is independent. Daydream never switches engines to replay a denied, interrupted or timed-out command.

## Settings and session inspector

Set tool preferences globally or override them for a mode. If another plugin handles a tool, choose **Prefer other plugins** or **Leave unchanged** for that tool. The latter turns off Daydream's replacement entirely.

Daydream can ask for review through DSH planning when a request involves a design decision. Early conversation compaction is off by default. Enabling it can trigger a summary model call sooner, but cannot delay DSH's own threshold.

The inspector counts up to 20,000 recent events on the current branch. **Checks** compares recorded command results with checklist items. It does not run tests. **Jobs** lets you read the log tail and request a stop after confirmation, which may also stop child processes.

Search cursors and long command results share an in-memory store (64 MiB, up to 24 hours by default). Set either replay limit to zero to disable it. DSH manages its own logs and overflow files separately.

## Update or remove

```sh
dsh plugin --profile web add dsh-daydream@latest
```

To remove the plugin instead:

```sh
dsh plugin --profile web remove dsh-daydream
```

Removing Daydream does not reverse commands or restore text already summarized by DSH.

## Documentation

The detailed guides are in Chinese:

- [Tool arguments, settings and troubleshooting](./docs/usage.md)
- [Search behavior and limits](./docs/search.md) and [benchmarks](./docs/benchmark.md)
- [Earlier verification records](./docs/verification.md), which cover a previous build

[Contributing](./CONTRIBUTING.md) · [Security](./SECURITY.md) · [Changelog](./CHANGELOG.md) · [MIT license](./LICENSE)
