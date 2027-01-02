import assert from 'node:assert/strict'
import { mkdtempDisposableSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import test from 'node:test'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import NodePtcRuntime from '@deepseek-ai/dsh-ptc-runtime-node'
import { fixture } from './host-fixture.ts'
import * as search from '@deepseek-ai/dsh-tool-fs-search'
const {default:plugin}=await import(process.env.DD_SOURCE_CONTRACT ? '../src/index.ts' : '../lib/index.js')

const runtime = process.env.DD_TEST_DSH_RUNTIME ?? process.cwd()

for (const hybrid of [false, true]) test(`${hybrid ? '混合' : 'PTC'}通过 run_code 搜索、读取并遵守原工具权限`, async t => {
  const home = mkdtempDisposableSync(join(tmpdir(), 'dd-ptc-'))
  const previous = process.env
  process.env = { ...previous, HOME: home.path, USERPROFILE: home.path, DSH_HOME: home.path }
  t.after(() => { process.env = previous; home.remove() })
  const { ctx, agent, dir, file, call, tools, preset } = await fixture(t, 'ptc')
  const req = createRequire(join(runtime, 'package.json'))
  const mode = 'danger-full-access'
  ctx.provide('sandboxPolicy', { defaultMode: mode, resolve: () => ({ mode, root: dir }) })
  ctx.provide('sandbox', { confine() { throw Error('不应请求额外权限') } })
  const engines=[]
  class Observed extends req('@deepseek-ai/dsh-subprocess-local').default {
    spawn(spec) {
      const name=basename(spec.argv[0])
      if (/^(dd-search|rg)(\.exe)?$/.test(name)) engines.push(name)
      return super.spawn(spec)
    }
  }
  await ctx.plugin(Observed, {}).await()
  await preset.ctx.plugin(search,{sampleOverCapGlobResults:false}).await()
  await ctx.plugin(NodePtcRuntime, { disableNodeApi: true }).await()
  const ptc = new PtcToolRegistry(ctx, { name: 'run_code' })
  const scoped = agent.ctx.get('tools')
  if (hybrid) {
    // 普通注册项只进入程序，附加工具只保留在顶层。
    const top = new NativeToolRegistry()
    top.include(ptc)
    top.register(defineTool({
      name: 'extra', description: '附加入口', parameters: {},
      output: { schema: { type: 'string' }, render: (_, text) => [{ type: 'text', text }] },
      async execute() { return 'ok' },
    }))
    scoped.setRoot({ get: top.get.bind(top), getAll: top.getAll.bind(top),
      register: ptc.register.bind(ptc), include: ptc.include.bind(ptc) })
  } else scoped.setRoot(ptc)
  await ctx.plugin(plugin,{defaults:{},modes:{}}).await()
  const step = ToolStep.capture(tools, agent)
  assert.deepEqual(step.declarations.map(tool => tool.name).sort(), hybrid ? ['extra', 'run_code'] : ['run_code'])
  const bindings = ptc.bindings(agent, step).map(tool => tool.name)
  assert.ok(bindings.includes('dd_read'))
  assert.ok(bindings.includes('dd_glob') && bindings.includes('dd_grep'))
  assert.ok(!bindings.includes('glob') && !bindings.includes('grep'))
  assert.ok(!bindings.includes('read') && !bindings.includes('extra'))
  const sdk=ptc.renderSdk(step)
  assert.equal(ptc.renderSdk(step),sdk)
  const misuse=callId=>executeModelToolFixture(ctx,{agent,name:'run_code',callId,signal:new AbortController().signal,
    toolStep:step,arguments:{description:'确认旧入口提示',code:'await tools.read({file_path:"private-fixture"})'}})
  const wrong=await misuse('wrong-1')
  assert.equal(wrong.isError,true)
  assert.match(wrong.error.message,/tools\.read/)
  assert.equal(wrong.additionalContexts?.length,1,JSON.stringify(wrong.error))
  const cue=JSON.stringify(wrong.additionalContexts)
  assert.match(cue,/tools\.dd_read/)
  assert.doesNotMatch(cue,/private-fixture/)
  const repeated=await misuse('wrong-2')
  assert.equal(repeated.isError,true)
  assert.equal(repeated.additionalContexts?.length ?? 0,0)
  assert.match(sdk,/批读|[Bb]atch/)
  const args = { file_path: file, offset: 2, limit: 1 }
  const code = `inspect(JSON.stringify((await tools.dd_read(${JSON.stringify(args)})).files[0].lines))`
  const run = () => call('run_code', { code, description: '读取第二行' })
  const result = await run()
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.equal(result.additionalContexts?.length ?? 0,0)
  assert.deepEqual(JSON.parse(result.value.logs[0]), [{ number: 2, text: '第二行' }])
  const locate=()=>call('run_code',{
    description:'查找中文样本并定位匹配行',
    code:`const found = await tools.dd_glob({pattern:'*.txt'})
      const rows = await tools.dd_grep({path:found.paths[0], pattern:'第二', context:0})
      inspect(JSON.stringify(rows.matches))`,
  })
  const found=await locate()
  assert.equal(found.isError,false,JSON.stringify(found))
  assert.deepEqual(JSON.parse(found.value.logs[0]),[{path:basename(file),line:2,text:'第二行',byteOffset:0}])
  if(process.env.DD_BUILD_NATIVE==='1') assert.deepEqual(engines,[process.platform==='win32'?'dd-search.exe':'dd-search'])
  tools.guard(exec=>exec.name==='grep'?'禁止搜索':undefined)
  const blocked=await locate()
  assert.equal(blocked.isError,true,JSON.stringify(blocked))
  assert.match(blocked.error.message,/禁止搜索/)
  assert.doesNotMatch(JSON.stringify(blocked),/第二行/)
  if (hybrid) assert.equal((await call('extra', {})).value, 'ok')
  tools.guard(exec => exec.name === 'read' ? '禁止读取' : undefined)
  const denied = await run()
  assert.equal(denied.isError, true, JSON.stringify(denied))
  assert.equal(denied.additionalContexts?.length ?? 0,0)
  assert.match(denied.error.message, /禁止读取/)
  assert.doesNotMatch(JSON.stringify(denied), /第二行/)
})
