import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir, release } from 'node:os'
import { join } from 'node:path'

const runtime = process.env.DD_TEST_DSH_RUNTIME
assert.ok(runtime && process.platform === 'win32', '需要 Windows 和 DD_TEST_DSH_RUNTIME')
const check = process.argv[2] === '--check'
if (!check) execFileSync(process.execPath, [import.meta.filename, '--check'], { stdio: 'inherit' })
const base = realpathSync(tmpdir())
const home = mkdtempSync(join(base, 'dd-bench-'))
const cwd = process.cwd()
const cleanup = []
try {
  for (const key of ['DSH_HOME', 'HOME', 'USERPROFILE', 'TEMP', 'TMP', 'LOCALAPPDATA', 'APPDATA']) process.env[key] = home
  Object.assign(process.env, { POWERSHELL_TELEMETRY_OPTOUT: '1', POWERSHELL_UPDATECHECK: 'Off' })
  process.chdir(home)
  const { fixture } = await import('../test/host-fixture.ts')
  const { mountTools } = await import('../src/admission.ts')
  const { options } = await import('../src/options.ts')
  const { readTool } = await import('../src/read.ts')
  const { globTool, grepTool } = await import('../src/search.ts')
  const { shellTool } = await import('../src/shell.ts')
  const { ResultStore } = await import('../src/results.ts')
  const { resolveNiubash } = await import('../src/niubash.ts')
  const search = await import('@deepseek-ai/dsh-tool-fs-search')
  const req = createRequire(join(runtime, 'package.json'))
  const settings = options({})
  const { ctx, dir, preset, call, agent } = await fixture({ after: fn => cleanup.push(fn) })
  process.chdir(dir)
  execFileSync('git', ['init', '--quiet', '--template='], { cwd: dir })
  await ctx.plugin(req('@deepseek-ai/dsh-subprocess-local').default, {}).await()
  await preset.ctx.plugin(search, { sampleOverCapGlobResults: false }).await()
  const files = Array.from({ length: 8 }, (_, i) => ({ file_path: `src/模块${i}.ts` }))
  const paths = files.map(f => f.file_path)
  const lines = paths.map((_, i) => [`// 文件 ${i}`, `export const target = ${i}`, `export const copy = target + ${i}`])
  mkdirSync('src')
  paths.forEach((path, i) => writeFileSync(path, lines[i].join('\r\n') + '\r\n'))
  const expected = paths.flatMap((p, i) => lines[i].slice(1).map((s, j) => [p, j + 2, s]))
  const table = []
  async function pair(name, run, verify, setup = () => {}, sides = [0, 1]) {
    const samples = new Map(sides.map(side => [side, []]))
    for (let i = 0; i < (check ? 1 : 31); i++) {
      for (const side of i % 2 ? sides.toReversed() : sides) {
        const dispose = setup(side)
        const cpu = process.cpuUsage()
        const start = performance.now()
        const results = await run(side)
        const ms = performance.now() - start
        const { user, system } = process.cpuUsage(cpu)
        const rss = process.memoryUsage.rss()
        dispose?.()
        for (const r of results) assert.ok(!r.isError, r.content[0].text)
        verify(results.map(r => r.value), side, results[0].content[0].text)
        const bytes = results.reduce((n, r) => n + Buffer.byteLength(r.content[0].text), 0)
        samples.get(side).push({ ms, bytes, calls: results.length, cpu: (user + system) / 1000, rss })
      }
    }
    if (check) return
    samples.forEach(([cold, ...hot], side) => {
      const times = hot.map(s => s.ms).sort((a,b) => a-b)
      const avg = key => hot.reduce((sum,s) => sum + s[key], 0) / hot.length
      table.push({ name, side, calls: cold.calls, bytes: avg('bytes'), cold: cold.ms, median: (times[14]+times[15])/2,
        p95: times[28], cpu: avg('cpu'), rss: Math.max(...hot.map(s => s.rss)) / 1048576 })
    })
  }
  const mount = side => side ? mountTools(ctx, () => settings, { read: readTool, glob: globTool, grep: grepTool }).dispose : undefined
  const slash = p => p.replaceAll('\\', '/')
  for (const size of ['small', 'deps']) {
    if (size === 'deps') {
      for (let i = 0; i < 128; i++) {
        const pkg = `node_modules/pkg${i}`
        mkdirSync(pkg, { recursive: true })
        for (let j = 0; j < 32; j++) writeFileSync(`${pkg}/${j}.js`, 'export const value = 1\n')
      }
      paths.push('node_modules/pkg0/types.ts')
      writeFileSync(paths.at(-1), 'export type Item = string\n')
      writeFileSync('node_modules/pkg0/0.js', 'const target = 42\n')
      expected.push(['node_modules/pkg0/0.js', 1, 'const target = 42'])
    }
    await pair(size + ':read', async dd => {
      if (dd) return [await call('dd_read', { files })]
      const results = []
      for (const file of files) results.push(await call('read', file))
      return results
    }, (values, dd) => {
      const parts = dd ? values[0].files : values
      assert.deepEqual(parts.map(p => p.lines.map(l => [l.number, l.text])), lines.map(rows => rows.map((text,i) => [i+1,text])))
    }, mount)
    await pair(size + ':glob', async dd => [await call(dd ? 'dd_glob' : 'glob', { pattern: '*.ts', ...(dd && { scope: 'all', sort: 'modified' }) })], ([v], dd) => {
      assert.ok(dd ? v.complete : v.incomplete === undefined)
      assert.deepEqual(v.paths.map(slash).sort(), paths.toSorted())
    }, mount)
    await pair(size + ':grep', async dd => [await call(dd ? 'dd_grep' : 'grep', { pattern: 'target', ...(dd && { scope: 'all', context: 0 }) })], ([v], dd) => {
      assert.ok(dd ? v.complete : v.incomplete === undefined)
      assert.deepEqual(v.matches.map(m => [slash(m.path), m.lineNumber ?? m.line, m.text ?? m.line]).sort(), expected.toSorted())
    }, mount)
  }

  const shell = new (req('@deepseek-ai/cordis').Context)()
  cleanup.push(() => shell.fiber.dispose())
  const mode = 'danger-full-access'
  shell.provide('sandboxPolicy', { defaultMode: mode, resolve: () => ({ mode, root: dir }) })
  shell.provide('sandbox', { confine: () => assert.fail('意外沙箱调用') })
  for (const name of ['jobs-local', 'subprocess-local', 'pwsh-sandbox']) {
    await shell.plugin(req('@deepseek-ai/dsh-' + name).default, name === 'pwsh-sandbox' ? { cwd: dir } : {}).await()
  }
  await shell.plugin(req('@deepseek-ai/dsh-shell-env')).await()
  shell.jobs.attachController('test')
  let original
  req('@deepseek-ai/dsh-tool-pwsh').apply({
    shell: shell.shell, shellEnv: shell.shellEnv, logger: shell.logger, get: name => shell.get(name),
    systemPrompt: { section() {}, getSectionOrder() {} }, tools: { register(tool) { original = tool; return () => {} } },
    inject: (_, setup) => setup(shell),
  })
  const start = performance.now()
  const niu = await resolveNiubash()
  assert.ok(niu, '离线引擎不可用')
  const prepared = performance.now()
  assert.equal(await resolveNiubash(), niu)
  if (!check) console.log(process.version, release(), 'prepare/reuse ms', prepared-start, performance.now()-prepared)
  const store = new ResultStore()
  const env = { ctx: shell, original, options: settings, allowed: () => true, invoke: (args, exec) => original.execute(args, exec),
    save: (_, text) => store.save(agent, text, settings, () => true), load: (_, ref) => store.load(agent, ref) }
  const bash = shellTool(env, niu)
  const read = readTool(env)
  async function execute(tool, args) {
    const callId = crypto.randomUUID()
    const value = await tool.execute(args, { signal: new AbortController().signal, callId, rootCallId: callId })
    return { value, content: tool.output.render(args, value) }
  }
  const command = (dd, command) => execute(dd ? bash : original, { command, description: '离线基准' })
  await pair('short', async dd => [await command(dd, dd ? 'echo ready' : "'ready'")], ([v]) => {
    assert.equal(v.exitCode, 0); assert.equal(v.stdout.text.trim(), 'ready')
  })
  const log = Array.from({ length: 600 }, (_, i) => i === 300 ? 'error: expected failure' : `step ${i} running tests`).join('\n')
  writeFileSync('failure.txt', log)
  let ref
  await pair('failure', async dd => [await command(dd, dd ? 'echo once >> count; cat failure.txt; exit 17' : "'once' >> native-count; Get-Content -Raw failure.txt; exit 17")], ([v], dd, text) => {
    assert.equal(v.exitCode, 17); assert.equal(v.stdout.text.replaceAll('\r\n','\n').trim(), log)
    assert.match(text, /error: expected failure/)
    if (dd) { assert.ok(v.ref); ref = v.ref }
  })
  const count = () => readFileSync('count', 'utf8').trim().split(/\r?\n/).length
  const before = count()
  assert.equal(before, check ? 1 : 31)
  await pair('recall', async () => [await execute(read, { ref, offset: 301, limit: 1 })], ([v]) => {
    assert.deepEqual(v.files[0].lines, [{ number: 301, text: 'error: expected failure' }])
  }, undefined, [1])
  assert.equal(count(), before)
  if (check) console.log('正确性预检通过')
  else console.table(table.map(row => Object.fromEntries(Object.entries(row).map(([k,v]) => [k, typeof v === 'number' ? +v.toFixed(3) : v]))))
} finally {
  process.chdir(cwd)
  for (const fn of cleanup.reverse()) await fn()
  assert.ok(home.startsWith(join(base, 'dd-bench-')) && realpathSync(home) === home)
  rmSync(home, { recursive: true, force: true })
}
