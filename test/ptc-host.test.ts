import assert from 'node:assert/strict'
import { mkdtempDisposableSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import NodePtcRuntime from '@deepseek-ai/dsh-ptc-runtime-node'
import { fixture } from './host-fixture.ts'
import { mountTools } from '../src/admission.ts'
import { options } from '../src/options.ts'
import { readTool } from '../src/read.ts'

const runtime = process.env.DD_TEST_DSH_RUNTIME
const skip = !runtime && '需要 DD_TEST_DSH_RUNTIME 指向带本地子进程服务的 DSH 安装前缀'

for (const hybrid of [false, true]) test(`${hybrid ? '混合' : 'PTC'}衍生预设通过 run_code 读取结构化行并遵守原读权限`, { skip }, async t => {
  const home = mkdtempDisposableSync(join(tmpdir(), 'dd-ptc-'))
  const previous = process.env
  process.env = { ...previous, HOME: home.path, USERPROFILE: home.path, DSH_HOME: home.path }
  t.after(() => { process.env = previous; home.remove() })
  const { ctx, agent, dir, file, call, tools } = await fixture(t, 'ptc')
  const req = createRequire(join(runtime!, 'package.json'))
  const mode = 'danger-full-access'
  ctx.provide('sandboxPolicy', { defaultMode: mode, resolve: () => ({ mode, root: dir }) })
  ctx.provide('sandbox', { confine() { throw Error('不应请求额外权限') } })
  await ctx.plugin(req('@deepseek-ai/dsh-subprocess-local').default, {}).await()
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
  mountTools(ctx, () => options({}), { read: readTool })
  const step = ToolStep.capture(tools, agent)
  assert.deepEqual(step.declarations.map(tool => tool.name).sort(), hybrid ? ['extra', 'run_code'] : ['run_code'])
  const bindings = ptc.bindings(agent, step).map(tool => tool.name)
  assert.ok(bindings.includes('dd_read'))
  assert.ok(!bindings.includes('read') && !bindings.includes('extra'))
  const args = { file_path: file, offset: 2, limit: 1 }
  const code = `inspect(JSON.stringify((await tools.dd_read(${JSON.stringify(args)})).files[0].lines))`
  const run = () => call('run_code', { code, description: '读取第二行' })
  const result = await run()
  assert.equal(result.isError, false, JSON.stringify(result))
  assert.deepEqual(JSON.parse(result.value.logs[0]), [{ number: 2, text: '第二行' }])
  if (hybrid) assert.equal((await call('extra', {})).value, 'ok')
  tools.guard(exec => exec.name === 'read' ? '禁止读取' : undefined)
  const denied = await run()
  assert.equal(denied.isError, true, JSON.stringify(denied))
  assert.match(denied.error.message, /禁止读取/)
  assert.doesNotMatch(JSON.stringify(denied), /第二行/)
})
