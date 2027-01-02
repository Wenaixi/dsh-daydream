import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import { LocalJobRegistry } from '@deepseek-ai/dsh-jobs-local'
import { SandboxPwshExecutor } from '@deepseek-ai/dsh-pwsh-sandbox'
import * as shellEnv from '@deepseek-ai/dsh-shell-env'
import { LocalSubprocessRuntime } from '@deepseek-ai/dsh-subprocess-local'
import * as pwsh from '@deepseek-ai/dsh-tool-pwsh'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { resolveNiubash } from '../src/niubash.ts'
import { options } from '../src/options.ts'
import { shellTool } from '../src/shell.ts'
import { fastShell } from '../src/fast-shell.ts'

test('仅在本地明确全权限下直启，复用原生任务和预算，不改变全局执行器', { skip: process.platform !== 'win32' }, async t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'dd-fast-'))
  const previous = process.env
  process.env = { ...previous, HOME: dir, USERPROFILE: dir, DSH_HOME: dir, NIU_ENV: 'bad', BASH_ENV: 'bad' }
  const ctx = new Context()
  t.after(async () => {
    await ctx.fiber.dispose()
    process.env = previous
    rmSync(dir, { recursive: true, force: true })
  })
  const niu = await resolveNiubash()
  assert.ok(niu)
  let mode = 'danger-full-access', live = true, asks = 0, confined = 0, tighten = false
  const spawns: string[][] = []
  class Recorded extends LocalSubprocessRuntime {
    override spawn(spec: Parameters<LocalSubprocessRuntime['spawn']>[0]) {
      spawns.push([...spec.argv])
      return super.spawn(spec)
    }
  }
  ctx.provide('sandboxPolicy', { defaultMode: mode, resolve: () => ({ mode, root: dir }) })
  ctx.provide('sandbox', { confine() { confined++; throw new Error('fixture denied') } })
  ctx.provide('approval', { request() { asks++; return 'rejected' } })
  ctx.provide('workingDirectory', { ensure() { if (tighten) mode = 'read-only'; return dir } })
  ctx.provide('systemPrompt', { section() {}, getSectionOrder() {} })
  let original!: ToolDefinition
  ctx.provide('tools', { register(tool: ToolDefinition) { original = tool; return () => {} } })
  await ctx.plugin(Recorded).await()
  await ctx.plugin(LocalJobRegistry).await()
  const native = await ctx.plugin(SandboxPwshExecutor, { cwd: dir, maxTimeoutMs: 30000 }).await()
  await ctx.plugin(shellEnv).await()
  const provider = await ctx.plugin(pwsh).await()
  let pluginCtx!: Context
  const plugin = await ctx.plugin({ inject: ['tools'], apply(c: Context) { pluginCtx = c } }).await()
  ctx.jobs.attachController('test')
  const before = ctx.shell.program
  const exec = { signal: new AbortController().signal, callId: 'call', rootCallId: 'call' } as ToolRunContext
  const run = async (command: string, fast = true, fields = {}, context = exec) => {
    const source = fast ? fastShell(pluginCtx, original, niu, command, () => live) : original
    const tool = shellTool({ ctx, original, options: options({}), allowed: () => true,
      invoke: (args, inner) => source.execute(args, inner), save: () => undefined, load: () => undefined }, niu)
    return await tool.execute({ command, description: '检查启动参数', ...fields }, context) as { stdout: { text: string }; exitCode: number; kind: string; jobId: JobId; timeoutMs: number }
  }
  const cmd = `echo "$DSH_SHELL:$NIU_ENV:$BASH_ENV"; echo once >> count; exit 17`
  const first = await run(cmd, true, { timeoutMs: 90000 })
  assert.deepEqual(spawns, [[niu, '-c', cmd]])
  assert.equal(first.exitCode, 17); assert.equal(first.timeoutMs, 30000)
  assert.equal(first.stdout.text.trim(), '1::')
  assert.equal(readFileSync(join(dir, 'count'), 'utf8').trim(), 'once')
  assert.deepEqual(ctx.shell.program, before)
  const parallel = await Promise.all(['echo first', 'echo second'].map(command => run(command)))
  assert.deepEqual(parallel.map(value => value.stdout.text.trim()), ['first', 'second'])
  assert.equal((await run('echo ok', false)).stdout.text.trim(), 'ok')
  assert.equal(spawns.at(-1)?.[0], before?.executable)
  const detached = await run('sleep 3 >/dev/null 2>&1 & echo DONE',true,{timeoutMs:2000})
  assert.equal(detached.kind,'foreground','主命令已退出，不应等待输出已重定向的子进程')
  assert.equal(detached.stdout.text.trim(),'DONE')
  const promoted = await run('echo once >> count; sleep 1', true, { timeoutMs: 100 })
  assert.equal(promoted.kind, 'promoted')
  assert.equal((await ctx.jobs.wait(promoted.jobId, 30000)).status, 'completed')
  assert.equal(readFileSync(join(dir, 'count'), 'utf8').trim().split(/\r?\n/).length, 2)
  const background = await run('sleep 20', true, { run_in_background: true })
  ctx.jobs.kill(background.jobId, undefined, 'test')
  assert.equal((await ctx.jobs.wait(background.jobId, 30000)).status, 'killed')
  const abort = new AbortController()
  const pending = run('sleep 20', true, {}, { ...exec, signal: abort.signal })
  setImmediate(() => abort.abort())
  await assert.rejects(pending, { name: 'AbortError' })
  const count = spawns.length
  await assert.rejects(run(cmd, true, { command: 'echo other' }), /不一致/)
  tighten = true
  await assert.rejects(run(cmd, true, {}, { ...exec, agent: { session: { header: {} } } } as ToolRunContext), /权限/)
  tighten = false
  assert.equal(mode, 'read-only')
  await assert.rejects(run(cmd), /fixture denied/)
  assert.equal(confined, 1)
  await assert.rejects(run(cmd, true, { sandbox_permissions: 'workspace-write', justification: 'test' }, { ...exec, agent: { session: {} } } as ToolRunContext), { code: 'SANDBOX_ESCALATION_REJECTED' })
  assert.equal(asks, 1)
  mode = 'danger-full-access'
  live = false
  await assert.rejects(run(cmd))
  assert.equal(spawns.length, count)
  live = true
  if (process.env.DD_BENCH_SHELL) {
    t.diagnostic(`宿主原生执行器：${basename(before!.executable)}`)
    for (const fast of [false, true]) {
      const times = []
      for (let i = 0; i < 5; i++) {
        const start = performance.now()
        assert.equal((await run('echo ok', fast)).stdout.text.trim(), 'ok')
        times.push(Math.round(performance.now() - start))
      }
      t.diagnostic(`${fast ? 'Niubash' : 'pwsh + Niubash'} ms: ${times.join(', ')}; median ${times.sort((a,b) => a-b)[2]}`)
    }
  }
  await native.dispose()
  await ctx.plugin(SandboxPwshExecutor, { cwd: dir, maxTimeoutMs: 15000 }).await()
  await provider.await()
  const changed = await run('echo changed', true, { timeoutMs: 90000 })
  assert.equal(changed.timeoutMs, 15000)
  await plugin.dispose()
  assert.deepEqual(ctx.shell.program, before)
  assert.equal((await run('echo ok', false)).stdout.text.trim(), 'ok')
})
