import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './host-fixture.ts'
import { mountTools } from '../src/admission.ts'
import { options } from '../src/options.ts'
import { readTool } from '../src/read.ts'

test('任意名原生模式只接管允许的工具，撤权和卸载恢复正确', async t => {
  const {ctx,names,agent} = await fixture(t)
  const before = names()
  const remove = agent.ctx.get('tools').restrict({deny:['read']})
  const binding = mountTools(ctx,()=>options({}),{read:readTool})
  assert.ok(!names().includes('dd_read'))
  remove()
  await new Promise(setImmediate)
  assert.ok(names().includes('dd_read'))
  assert.ok(!names().includes('read'))
  const deny = agent.ctx.get('tools').restrict({deny:['read']})
  await new Promise(setImmediate)
  assert.ok(!names().includes('dd_read'))
  deny()
  await new Promise(setImmediate)
  binding.dispose()
  assert.deepEqual(names(),before)
})

test('原模式只许可 read 时不可暗增 dd_read，也不能把原 read 遮掉', async t => {
  const {ctx,names,agent} = await fixture(t)
  agent.ctx.get('tools').restrict({allow:['read']})
  mountTools(ctx,()=>options({}),{read:readTool})
  assert.deepEqual(names(),['read'])
})

test('原生工具守卫按 read 名拒绝后，批读得不到正文', async t => {
  const {ctx,call,file,tools} = await fixture(t)
  tools.guard(e => e.name === 'read' ? 'no read here' : undefined)
  mountTools(ctx,()=>options({}),{read:readTool})
  const result = await call('dd_read',{file_path:file})
  assert.doesNotMatch(JSON.stringify(result),/第二行/)
  assert.match(JSON.stringify(result),/no read here/)
})

test('任意名 PTC 模式仅程序内绑定 dd_read，卸载恢复原绑定', async t => {
  const {ctx,agent,names,root} = await fixture(t,'ptc')
  const before = root.bindings(agent).map(x=>x.name)
  assert.ok(before.includes('read'))
  const binding = mountTools(ctx,()=>options({}),{read:readTool})
  assert.deepEqual(names(),['run_code'])
  assert.ok(root.bindings(agent).some(x=>x.name === 'dd_read'))
  assert.ok(!root.bindings(agent).some(x=>x.name === 'read'))
  binding.dispose()
  assert.deepEqual(root.bindings(agent).map(x=>x.name),before)
})

test('切换偏好只影响后续声明，不替换无关工具', async t => {
  const {ctx,agent,names,tools} = await fixture(t)
  const edit = tools.get('edit',agent)
  let prefs = options({})
  const binding = mountTools(ctx,()=>prefs,{read:readTool})
  assert.ok(names().includes('dd_read'))
  prefs = options({defaults:{read:'off'}})
  binding.refresh()
  assert.ok(names().includes('read'))
  assert.ok(!names().includes('dd_read'))
  assert.equal(tools.get('edit',agent),edit)
})
