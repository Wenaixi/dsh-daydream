import assert from 'node:assert/strict'
import test from 'node:test'
import { engineSelection } from '../src/engine.ts'

test('非 Windows 自动准备 Niubash；迟到结果不覆盖新选择，重复设置不重装', async () => {
  const pending = Promise.withResolvers<string>()
  let starts = 0
  const seen = []
  const select = engineSelection(false, async()=>{ starts++; return pending.promise }, v=>seen.push(v))
  const trial = select('auto')
  assert.equal(starts,1)
  await select('system')
  pending.resolve('/verified/niu')
  await trial
  assert.equal(seen.at(-1),'system')
  assert.equal(starts,1)
  await select('niubash')
  assert.equal(seen.at(-1),'/verified/niu')
  const count = seen.length
  await select('niubash')
  assert.equal(seen.length,count)
  assert.equal(starts,1)
})

for (const windows of [false,true]) test(`缺包保留宿主，重试就绪后才接管 windows=${windows}`,async()=>{
  const seen = []
  let ready = false
  const select = engineSelection(windows,async()=>ready ? '/verified/niu' : undefined,(value,status)=>seen.push({value,...status}))
  await select('auto')
  assert.equal(seen.at(-1).value,undefined)
  assert.equal(seen.at(-1).reason,'missing')
  ready = true
  await select('niubash')
  assert.equal(seen.at(-1).value,'/verified/niu')
  assert.equal(seen.at(-1).state,'ready')
})

test('卸载后迟到的准备不会发布，故障详情不暴露路径',async()=>{
  const controller = new AbortController()
  const seen = []
  const pending = Promise.withResolvers<string>()
  const select = engineSelection(false,()=>pending.promise,(_,status)=>seen.push(status),controller.signal)
  const trial = select('niubash')
  controller.abort()
  const before = seen.length
  pending.resolve('/private/niu')
  await trial
  assert.equal(seen.length,before)
  const failed = engineSelection(false,async()=>{throw Object.assign(Error('/private/niu'),{code:'EACCES'})},(_,status)=>seen.push(status))
  await failed('auto')
  assert.equal(seen.at(-1).reason,'permission')
  assert.doesNotMatch(JSON.stringify(seen),/private/)
})
