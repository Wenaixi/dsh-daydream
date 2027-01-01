import assert from 'node:assert/strict'
import test from 'node:test'
import { engineSelection } from '../src/engine.ts'

test('非 Windows 默认不解包，按需选择；迟到结果不覆盖新选择，重复设置不重装', async () => {
  const pending = Promise.withResolvers<string>()
  let starts = 0
  const seen = []
  const select = engineSelection(false, async()=>{ starts++; return pending.promise }, v=>seen.push(v))
  await select('auto')
  assert.equal(starts,0)
  const trial = select('niubash')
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

test('Windows 缺引擎不把 PowerShell 冒充 Bash', async()=>{
  const seen = []
  const select = engineSelection(true,async()=>undefined,v=>seen.push(v))
  await select('auto')
  assert.deepEqual(seen,[undefined])
})
