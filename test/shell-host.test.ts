import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { assertSupportedJsonSchema, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { resolveNiubash } from '../src/niubash.ts'
import { options } from '../src/options.ts'
import { shellTool } from '../src/shell.ts'

const runtime = process.env.DD_TEST_DSH_RUNTIME
const skip = !runtime || process.platform !== 'win32' ? '需要 Windows 及 DD_TEST_DSH_RUNTIME 指向隔离加载的 DSH 安装前缀' : false

test('真实 rc.1 pwsh、任务注册表、受管环境与离线 Niubash；审批和沙箱拒绝使用夹具', { skip }, async t => {
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'dd-host-'))
  const previous = process.env
  process.env = { ...previous, HOME: dir, USERPROFILE: dir, DSH_HOME: dir, NIU_ENV: 'bad', BASH_ENV: 'bad' }
  t.after(() => { process.env = previous; rmSync(dir, { recursive: true, force: true }) })
  const req = createRequire(join(runtime!, 'package.json'))
  const { Context } = req('@deepseek-ai/cordis')
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  let mode = 'read-only', asks = 0, confined = 0
  ctx.provide('sandboxPolicy', { defaultMode: mode, resolve: () => ({ mode, root: dir }) })
  ctx.provide('sandbox', { confine() { confined++; throw new Error('fixture denied') } })
  for (const name of ['jobs-local', 'subprocess-local', 'pwsh-sandbox']) {
    const plugin = req('@deepseek-ai/dsh-' + name).default
    await ctx.plugin(plugin, name === 'pwsh-sandbox' ? { cwd: dir } : {}).await()
  }
  await ctx.plugin(req('@deepseek-ai/dsh-shell-env')).await()
  ctx.jobs.attachController('test')
  let original!: ToolDefinition
  req('@deepseek-ai/dsh-tool-pwsh').apply({
    shell: ctx.shell, shellEnv: ctx.shellEnv, logger: ctx.logger,
    get: (name: string) => name === 'approval' ? { request: () => { asks++; return 'rejected' } } : ctx.get(name),
    systemPrompt: { section() {}, getSectionOrder() {} },
    tools: { register(tool: ToolDefinition) { original = tool; return () => {} } },
    inject: (_: unknown, setup: (ctx: unknown) => void) => setup(ctx),
  })
  const niu = await resolveNiubash()
  assert.ok(niu)
  const tool = shellTool({ ctx, original, options: options({}), allowed: () => true, invoke: (args, exec) => original.execute(args, exec), save: () => undefined, load: () => undefined }, niu)
  assertSupportedJsonSchema(tool.output.schema)
  const exec = { signal: new AbortController().signal, callId: 'call', rootCallId: 'call' } as ToolRunContext
  const args = { description: '记录启动次数', command: 'echo once >> count' }
  await assert.rejects(tool.execute({ ...args, sandbox_permissions: 'workspace-write', justification: 'test' }, { ...exec, agent: { session: {} } } as ToolRunContext), { code: 'SANDBOX_ESCALATION_REJECTED' })
  assert.equal(asks, 1); assert.equal(confined, 0)
  await assert.rejects(tool.execute(args, exec), /fixture denied/)
  assert.equal(confined, 1); assert.equal(existsSync(join(dir, 'count')), false)
  mode = 'danger-full-access'
  writeFileSync(join(dir, "a'b.sh"), 'echo "$DSH_SHELL:$NIU_ENV:$BASH_ENV"; exit 17\n')
  const result = await tool.execute({ description: '检查受管变量', script_path: "a'b.sh" }, exec) as { stdout: { text: string }; exitCode: number }
  assert.deepEqual(validateJsonSchemaValue(tool.output.schema, result), [])
  assert.equal(result.stdout.text.trim(), '1::'); assert.equal(result.exitCode, 17)
  const promoted = await tool.execute({ ...args, command: args.command + '; sleep 1', timeoutMs: 100 }, exec) as { jobId: string; kind: string }
  assert.equal(promoted.kind, 'promoted')
  assert.deepEqual(validateJsonSchemaValue(tool.output.schema, promoted), [])
  assert.equal((await ctx.jobs.wait(promoted.jobId, 30000)).status, 'completed')
  assert.equal(readFileSync(join(dir, 'count'), 'utf8').trim(), 'once')
  const background = await tool.execute({ ...args, command: 'sleep 30', run_in_background: true }, exec) as { jobId: string; kind: string }
  assert.equal(background.kind, 'background')
  ctx.jobs.kill(background.jobId, undefined, 'test')
  assert.equal((await ctx.jobs.wait(background.jobId, 30000)).status, 'killed')
  const controller = new AbortController()
  const pending = tool.execute({ ...args, command: 'sleep 30' }, { ...exec, signal: controller.signal })
  setImmediate(() => controller.abort())
  await assert.rejects(pending, { name: 'AbortError' })
  assert.ok(ctx.jobs.list().every((job: { status: string }) => !['running', 'stopping'].includes(job.status)))
})
