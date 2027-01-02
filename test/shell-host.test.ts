import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { assertSupportedJsonSchema, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import { resolveNiubash } from '../src/niubash.ts'
import { options } from '../src/options.ts'
import { shellTool } from '../src/shell.ts'
import { fixture } from './host-fixture.ts'
import { LocalSubprocessRuntime } from '@deepseek-ai/dsh-subprocess-local'
import { LocalJobRegistry } from '@deepseek-ai/dsh-jobs-local'
import { SandboxPwshExecutor } from '@deepseek-ai/dsh-pwsh-sandbox'
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local'
import * as shellEnv from '@deepseek-ai/dsh-shell-env'
import * as bash from '@deepseek-ai/dsh-tool-bash'
import * as pwsh from '@deepseek-ai/dsh-tool-pwsh'

const runtime = process.env.DD_TEST_DSH_RUNTIME
const skip = !runtime || process.platform !== 'win32' ? '需要 Windows 及 DD_TEST_DSH_RUNTIME 指向隔离加载的 DSH 安装前缀' : false

test('没有终端的会话不创建引擎缓存，卸载后没有迟到写入', {skip:!runtime},async t=>{
  const home=mkdtempSync(join(realpathSync(tmpdir()),'dd-no-shell-'))
  const before=process.env
  process.env={...before,HOME:home,USERPROFILE:home,DSH_HOME:home}
  t.after(()=>{process.env=before;rmSync(home,{recursive:true,force:true,maxRetries:3})})
  const {ctx,names}=await fixture(t)
  const entry=process.env.DD_TEST_BUNDLE ?? join(import.meta.dirname,'../lib/index.js')
  const plugin=(await import(pathToFileURL(entry).href)).default
  const fiber=await ctx.plugin(plugin,{defaults:{},modes:{}}).await()
  assert.ok(names().includes('dd_read') && !names().includes('dd_bash'))
  await fiber.dispose()
  // 等待同一份归档的完整读取，不能仅凭同步目录快照排除迟到的解包。
  const {readArchive,release}=await import('../src/niu-runtime.ts')
  const spec=release(`${process.platform}-${process.arch}`)
  for(let i=0;i<2;i++) await readArchive(join(import.meta.dirname,'../lib',`${spec.name}.tar.gz`),spec)
  assert.deepEqual(readdirSync(home),[])
})

test('真实 RC2 默认执行 Niubash，原入口拒批零启动，插件卸载恢复入口', {skip:!runtime},async t=>{
  const home=mkdtempSync(join(realpathSync(tmpdir()),'dd-rc2-'))
  const before=process.env
  process.env={...before,HOME:home,USERPROFILE:home,DSH_HOME:home}
  t.after(()=>{process.env=before;rmSync(home,{recursive:true,force:true,maxRetries:3})})
  const {ctx,dir,agent,preset,call,names}=await fixture(t)
  const windows=process.platform==='win32'
  const original=windows?'pwsh':'bash'
  const starts:string[][]=[]
  class Recorded extends LocalSubprocessRuntime {
    spawn(spec){starts.push([...spec.argv]);return super.spawn(spec)}
  }
  agent.id=agent.session.header.id=agent.session.id
  const mode='danger-full-access'
  ctx.provide('sandboxPolicy',{defaultMode:mode,resolve:()=>({mode,root:dir})})
  ctx.provide('sandbox',{confine(){assert.fail('意外的沙箱请求')}})
  await ctx.plugin(Recorded).await()
  await ctx.plugin(LocalJobRegistry).await()
  await ctx.plugin(windows?SandboxPwshExecutor:LocalBashExecutor,{cwd:dir}).await()
  await ctx.plugin(shellEnv).await()
  ctx.jobs.attachController('test')
  await preset.ctx.plugin(windows?pwsh:bash).await()
  ctx.get('agentPresets').inspectCompositions()[0].modules.push({moduleName:`@deepseek-ai/dsh-tool-${original}`})
  const entry=process.env.DD_TEST_BUNDLE ?? join(import.meta.dirname,'../lib/index.js')
  const plugin=(await import(pathToFileURL(entry).href)).default
  const fiber=await ctx.plugin(plugin,{defaults:{},modes:{}}).await()
  const until=Date.now()+20000
  while(!names().includes('dd_bash') && Date.now()<until) {
    assert.ok(names().includes(original))
    await delay(25)
  }
  assert.ok(names().includes('dd_bash'),names().join(','))
  assert.ok(!names().includes(original))
  const cache=join(home,'dsh-daydream','runtime')
  const dirs=readdirSync(cache).filter(name=>name.startsWith('niubash-v1.5.10-') && !name.endsWith('.lock'))
  assert.equal(dirs.length,1)
  const niu=join(cache,dirs[0],windows?'niu.exe':'niu')
  assert.match(execFileSync(niu,['--version'],{encoding:'utf8'}),/\b1\.5\.10\b/)
  const run=args=>call('dd_bash',{description:'验证解释器',...args})
  const result=await run({command:'echo ready; echo once >> count'})
  assert.equal(result.isError,false,JSON.stringify(result.error))
  assert.equal(result.value.stdout.text.trim(),'ready')
  assert.equal(starts.length,1)
  if(windows) assert.equal(realpathSync.native(starts[0][0]),realpathSync.native(niu))
  else assert.ok(starts[0].at(-1)?.includes(`exec '${niu}' -c`),JSON.stringify(starts))
  writeFileSync(join(dir,"-中文 a'b.sh"),'echo script; exit 17\n')
  const script=await run({script_path:"-中文 a'b.sh"})
  assert.equal(script.isError,false,JSON.stringify(script.error))
  assert.equal(script.value.exitCode,17)
  assert.equal(script.value.stdout.text.trim(),'script')
  ctx.on('tools/pre-execute',(e,next)=>e.name===original?{kind:'deny',reason:'原入口拒绝'}:next())
  assert.match(JSON.stringify(await run({command:'echo twice >> count'})),/原入口拒绝/)
  assert.equal(starts.length,2)
  assert.equal(readFileSync(join(dir,'count'),'utf8').trim(),'once')
  await fiber.dispose()
  assert.ok(names().includes(original) && !names().includes('dd_bash'))
})

test('真实 rc.2 pwsh、任务注册表、受管环境与离线 Niubash；审批和沙箱拒绝使用夹具', { skip }, async t => {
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
