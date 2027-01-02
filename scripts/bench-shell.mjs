import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { release, tmpdir } from 'node:os'
import { join } from 'node:path'
import { extract } from 'tar'
import { startSample, summarize } from './bench-resources.mjs'
import { resolveNiubash } from '../src/niubash.ts'
import { setTimeout as delay } from 'node:timers/promises'

const env = process.env
assert.ok(env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted' && env.GITHUB_STEP_SUMMARY,
  '仅限 GitHub 托管 CI')
assert.match(env.DD_SAMPLES ?? '30', /^(?:[5-9]|[1-9]\d|100)$/, 'DD_SAMPLES 必须是 5..100 的整数')
const n = Number(env.DD_SAMPLES ?? 30)
const windows = process.platform === 'win32'
const platform = `${process.platform}-${process.arch}`
const notes = [], samples = [], versions = {}, archives = []
const log = Array.from({ length: 600 }, (_, i) => i === 300 ? 'error: expected failure' : `step ${i} running tests`).join('\n') + '\n'
const cases = [
  { name: '短命令', bash: 'echo ready', ps: "'ready'", out: 'ready\n' },
  { name: '非零与错误流', bash: 'echo failed >&2; exit 17', ps: "[Console]::Error.WriteLine('failed'); exit 17", out: '', err: 'failed\n', code: 17 },
  { name: '长失败日志', bash: "cat 'failure log.txt'; exit 17", ps: "[Console]::Write([IO.File]::ReadAllText('failure log.txt')); exit 17", out: log, code: 17 },
]

function verify(test, result, side) {
  const tool = !!side.call
  if (tool) {
    assert.equal(result.isError, false, JSON.stringify(result.error))
    const launched=side.starts.splice(0)
    assert.equal(launched.length,1)
    const argv=launched[0]
    if(side.name==='dd_bash') {
      if(windows) assert.deepEqual(argv,[side.niu,'-c',test.bash])
      else assert.ok(argv.at(-1).includes(`exec '${side.niu}' -c`))
    } else if(windows) assert.equal(argv[0],side.ctx.shell.program.executable)
    else assert.deepEqual(argv,['bash','-c',test.bash])
    assert.equal(result.value.kind, 'foreground')
    assert.equal(result.value.timedOut, false)
    assert.equal(result.value.aborted, false)
    assert.equal(result.value.stdout.truncated, false)
    assert.equal(result.value.stderr.truncated, false)
    if (side.name === 'dd_bash') {
      assert.equal(result.value.status, test.code ? 'nonzero' : 'completed')
      if (test.out === log) {
        assert.ok(result.value.ref)
        assert.match(result.content[0].text, /error: expected failure/)
        side.ref = result.value.ref
      }
    }
  } else assert.ifError(result.error)
  const value = tool ? result.value : result
  assert.equal(value.signal, null)
  assert.equal(tool ? value.exitCode : value.status, test.code ?? 0)
  const stdout = tool ? value.stdout.text : value.stdout
  const stderr = tool ? value.stderr.text : value.stderr
  assert.equal(stdout.replaceAll('\r\n', '\n'), test.out)
  assert.equal(stderr.replaceAll('\r\n', '\n'), test.err ?? '')
  return { bytes: Buffer.byteLength(tool ? result.content[0].text : stdout + stderr),
    stdoutBytes: Buffer.byteLength(stdout), stderrBytes: Buffer.byteLength(stderr), exitCode: tool ? value.exitCode : value.status }
}

const table = ['|层级|用例|入口|首样本 ms|后续中位 ms|后续 P95 ms|首样本回传 B|', '|---|---|---|---:|---:|---:|---:|']
async function measure(layer, sides) {
  for (const [index, test] of cases.entries()) {
    const times = sides.map(() => [])
    for (let round = 0; round <= n; round++) {
      for (let order = 0; order < sides.length; order++) {
        const i = (index + round + order) % sides.length
        const side = sides[i]
        const end = startSample()
        const result = await side.run(test)
        const resources = end()
        const output = verify(test, result, side)
        times[i].push(resources.ms)
        samples.push({ layer, test: test.name, name: side.name, round, order, ...resources, ...output })
      }
    }
    for (const [i, side] of sides.entries()) {
      const [first, ...rest] = times[i]
      assert.equal(rest.length, n)
      const {median,p95} = summarize(rest)
      const bytes = samples.find(s => s.layer === layer && s.name === side.name && s.test === test.name).bytes
      table.push(`|${layer}|${test.name}|${side.name}|${first.toFixed(3)}|${median.toFixed(3)}|${p95.toFixed(3)}|${bytes}|`)
    }
  }
}

const home = await mkdtemp(join(await realpath(tmpdir()), 'dd-shell-'))
const cwd = join(home, 'workspace')
const cleanup = []
async function tools(niu) {
  const { fixture } = await import('../test/host-fixture.ts')
  const { LocalSubprocessRuntime } = await import('@deepseek-ai/dsh-subprocess-local')
  const { LocalBashExecutor } = await import('@deepseek-ai/dsh-bash-local')
  const shellEnv = await import('@deepseek-ai/dsh-shell-env')
  const { SandboxPwshExecutor } = await import('@deepseek-ai/dsh-pwsh-sandbox')
  const { LocalJobRegistry } = await import('@deepseek-ai/dsh-jobs-local')
  const original=windows?'pwsh':'bash'
  const shellTool = await import(`@deepseek-ai/dsh-tool-${original}`)
  const { default: plugin } = await import('../lib/index.js')
  const sides = []
  for (const name of [original, 'dd_bash']) {
    const { ctx, agent, preset, call, names } = await fixture({ after: fn => cleanup.push(fn) }, 'native', cwd)
    agent.id = agent.session.header.id = agent.session.id
    const starts = []
    class Recorded extends LocalSubprocessRuntime {
      spawn(spec) { starts.push([...spec.argv]); return super.spawn(spec) }
    }
    const mode='danger-full-access'
    ctx.provide('sandboxPolicy',{defaultMode:mode,resolve:()=>({mode,root:cwd})})
    ctx.provide('sandbox',{confine(){assert.fail('意外的沙箱请求')}})
    await ctx.plugin(Recorded).await()
    await ctx.plugin(LocalJobRegistry).await()
    ctx.jobs.attachController('bench')
    await ctx.plugin(windows?SandboxPwshExecutor:LocalBashExecutor, { cwd }).await()
    await ctx.plugin(shellEnv).await()
    await preset.ctx.plugin(shellTool).await()
    ctx.get('agentPresets').inspectCompositions()[0].modules.push({ moduleName: `@deepseek-ai/dsh-tool-${original}` })
    if (name === 'dd_bash') {
      const end=startSample()
      await ctx.plugin(plugin, { defaults: {}, modes: {} }).await()
      const until=Date.now()+30000
      while(!names().includes(name) && Date.now()<until) await delay(10)
      notes.push(`已缓存引擎至接管就绪（含校验）：${end().ms.toFixed(2)} ms`)
    }
    assert.ok(names().includes(name))
    sides.push({ name, starts, ctx, call, niu, run: test => call(name, { command: name==='pwsh'?test.ps:test.bash, description: '终端对照', timeoutMs: 30000 }) })
  }
  await measure('工具', sides)
  const dd = sides[1]
  const recalled = await dd.call('dd_read', { ref: dd.ref, offset: 301, limit: 1 })
  assert.equal(recalled.isError, false)
  assert.deepEqual(recalled.value.files[0].lines, [{ number: 301, text: 'error: expected failure' }])
  for (const side of sides) {
    side.ctx.on('tools/pre-execute', (e, next) => e.name === original ? { kind: 'deny', reason: 'bench-denied' } : next())
    const denied = await side.run(cases[0])
    assert.equal(denied.isError, true)
    assert.match(JSON.stringify(denied), /bench-denied/)
    assert.deepEqual(side.starts, [])
  }
  notes.push('工具边界通过：每次启动一次，回读第 301 行与原名拒绝均零启动。')
}

// 第三方进程只继承运行所需的路径，不传 Actions 令牌、环境文件和宿主配置。
function run(bin, args) {
  return spawnSync(bin, args, { cwd, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', windowsHide: true,
    env: { PATH: env.PATH, SystemRoot: env.SystemRoot, ComSpec: env.ComSpec, PATHEXT: env.PATHEXT,
      HOME: home, USERPROFILE: home, DSH_HOME: home, TEMP: home, TMP: home, TMPDIR: home, APPDATA: home, LOCALAPPDATA: home,
      POWERSHELL_TELEMETRY_OPTOUT: '1', POWERSHELL_UPDATECHECK: 'Off' } })
}

const processes = []
function register(name, bin, pattern, args = ['-c']) {
  const probe = run(bin, ['--version'])
  if (probe.error?.code === 'ENOENT' && name === 'pwsh' && !windows) return notes.push(`${name}：N/A，未找到程序。`)
  assert.ifError(probe.error)
  assert.equal(probe.status, 0)
  const version = (probe.stdout + probe.stderr).match(pattern)?.[0]
  assert.ok(version, `${name} 版本不符`)
  versions[name] = version
  processes.push({ name, run: test => run(bin, [...args, name === 'pwsh' ? test.ps : test.bash]) })
}

async function download(repo, version, asset, sha256) {
  const url = `https://github.com/${repo}/releases/download/v${version}/${asset}`
  const response = await fetch(url, { signal: AbortSignal.timeout(60000) })
  assert.ok(response.ok,`${repo}: HTTP ${response.status}`)
  const data = Buffer.from(await response.arrayBuffer())
  assert.equal(hash('sha256', data), sha256, `${repo} 归档摘要不符`)
  archives.push({ url, sha256 })
  const file = join(home, asset)
  await writeFile(file, data)
  return file
}

async function windowsPeers() {
  const ops = await download('T-Auto/dsh-ops', '0.5.14', 'dsh-ops-0.5.14.tgz',
    'd55a6e3c0438f6bcbfa67107681ee7e8c883dcd765a2fe962428ebd5bd0ab8bf')
  const { prepare } = await import('../src/niu-runtime.ts')
  // 对照组只核验 OPS 原有引擎，不能借用 Daydream 的新版本。
  const spec = {name:'niubash-v1.5.8-win-x64',bin:'niu.exe',
    digest:'256bd2f3a3f2ce9c6abfd2fa85f099ec02ac3bc17cfa4bc2ad7a0c50cedbac61',
    tree:'9257e2e46f4047fb9e618bb79e8066d195215920fff0ae90858b76d61a8cf70f'}
  const stage = join(home, 'ops')
  const archive = `package/runtime/win32-x64/niubash/${spec.name}.tar.gz`
  await mkdir(stage)
  await extract({ file: ops, cwd: stage, strict: true, preserveOwner: false,
    filter: (_, entry) => entry.type === 'File' }, ['package/package.json', archive])
  const manifest = JSON.parse(await readFile(join(stage, 'package/package.json'), 'utf8'))
  assert.equal(manifest.name, 'dsh-ops')
  assert.equal(manifest.version, '0.5.14')
  const bin = await prepare(join(home, 'ops', 'runtime'), join(stage, archive), spec)
  register('OPS 0.5.14 / Niubash', bin, /\b1\.5\.8\b/)
  const flash = await download('LarryE135/fl-bash', '1.2.9', 'flash-sh.exe',
    'caea9e9248fad499dcbba90d884fb0288324a12b4d48dcb231ec5bd81a12ad82')
  register('Flash / flash-sh.exe', flash, /flash-sh\s+1\.2\.9\b/, ['--timeout', '30', '-c'])
}

try {
  await mkdir(cwd)
  await writeFile(join(cwd, 'failure log.txt'), log)
  Object.assign(env, { HOME: home, USERPROFILE: home, DSH_HOME: home, TEMP: home, TMP: home, TMPDIR: home, APPDATA: home, LOCALAPPDATA: home })
  delete env.BASH_ENV
  delete env.NIU_ENV
  register(windows ? 'Git Bash' : 'Bash', windows ? join(env.ProgramFiles, 'Git/bin/bash.exe') : 'bash', /version \d+\.\d+(?:\.\d+)?/)
  register('pwsh', 'pwsh', /PowerShell \d+\.\d+\.\d+/, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command'])
  if (platform === 'win32-x64') await windowsPeers()
  else notes.push('OPS / Flash 内置 Windows x64 终端：N/A，平台不匹配。')
  const end=startSample()
  const niu=await resolveNiubash()
  const preparation=end()
  assert.ok(niu,'当前平台 Niubash 未就绪')
  notes.push(`首次校验与解包：${preparation.ms.toFixed(2)} ms`)
  register('Daydream / Niubash',niu,/\b1\.5\.10\b/)
  await tools(niu)
  assert.ok(processes.length > 0)
  await measure('进程', processes)
  const meta = { platform, os: release(), node: process.version, commit: env.GITHUB_SHA, n, versions, archives, notes, preparation }
  const report = [`## 终端对照 · ${platform}`, '', `Node ${meta.node}，每项首样本另列，后续 ${n} 次轮换。只比较同层同用例；进程每次新建。`, '',
    ...table, '', ...Object.entries(versions).map(([name, version]) => `- ${name}：${version}`), ...notes.map(note => `- ${note}`), ''].join('\n')
  await writeFile('dist/shell-samples.json', JSON.stringify({ ...meta, samples }, null, 2) + '\n')
  await writeFile('dist/shell-benchmark.md', report)
  await appendFile(env.GITHUB_STEP_SUMMARY, report)
  console.log(report)
} finally {
  try { for (const close of cleanup.reverse()) await close() }
  finally { await rm(home, { recursive: true, force: true, maxRetries: 3 }) }
}
