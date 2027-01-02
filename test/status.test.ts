import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import { installStatus } from '../src/status.ts'

test('只注册受会话授权的 status，打开与刷新不读取历史',async t=>{
  const ctx=new Context()
  t.after(()=>ctx.fiber.dispose())
  let active=false
  const agent={session:{id:'s',seq:20000,readEvents(){assert.fail('不应扫描历史')}}}
  ctx.provide('agents',{get:id=>id==='s'?agent:undefined})
  installStatus(ctx,()=>({active,absent:undefined}))
  await new Promise(setImmediate)
  const service=ctx.get('daydream')
  const methods=remoteMethods(service)
  assert.deepEqual(methods.map(m=>m.method),['status'])
  assert.equal(methods[0].resources.session('s'),'s')
  assert.deepEqual(await service.status('s'),{active:false})
  active=true
  assert.deepEqual(await service.status('s'),{active:true})
  await assert.rejects(service.status('other'))
  await assert.rejects(service.status('s',AbortSignal.abort()),{name:'AbortError'})
})
