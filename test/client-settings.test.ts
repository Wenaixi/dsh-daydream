import assert from 'node:assert/strict'
import test from 'node:test'
import * as settings from '../src/client/settings-draft.ts'
import { edit, rebase, save, triggerTokens, valid } from '../src/client/settings-draft.ts'
import type { Preferences } from '../src/options.ts'

const base: Preferences = { defaults: { ratio: 80 }, modes: { custom: { read: 'off', grep: 'yield' }, missing: { bash: 'off' } } }

test('保存只提交改过的字段，恢复单项保留其他模式和其他例外', async () => {
  const draft = edit(edit(base, 'custom', 'read'), '', 'ratio', 65)
  assert.deepEqual(draft.modes, { custom: { grep: 'yield' }, missing: { bash: 'off' } })
  assert.equal(base.modes?.custom.read, 'off')
  const writes: unknown[] = []
  const result = await save({
    mutate: async (...args) => { writes.push(args); return true },
    getSnapshot: () => ({ value: writes.length?draft:base, revision: writes.length?9:8, status: 'ready', writable: true, user: draft, base: {} }),
  }, base, 8, draft)
  assert.deepEqual(writes, [[[
    { op: 'set', path: ['defaults', 'ratio'], value: 65 },
    { op: 'unset', path: ['modes', 'custom', 'read'] },
  ], 8]])
  assert.equal(result, 'saved')
})

test('加载不完整、只读或版本过期时零写入，冲突重放保留隐藏模式',async()=>{
  let writes=0
  const draft=edit(base,'','shell','system')
  for(const patch of [{status:'loading'},{status:'unavailable'},{value:undefined},{writable:false},{revision:9},{value:{defaults:{ratio:80}}}]) {
    const snapshot={status:'ready',writable:true,revision:8,value:base,...patch}
    const result=await save({getSnapshot:()=>snapshot,mutate:async()=>{writes++;return true}},base,8,draft)
    assert.notEqual(result,'saved')
  }
  assert.equal(writes,0)
  const latest={...base,modes:{...base.modes,hidden:{bash:'off'}}}
  assert.deepEqual(rebase(base,draft,latest).modes.hidden,latest.modes.hidden)
})

test('最后一个例外恢复后不留空项；改为与全局相同的值也可固定例外', () => {
  const draft = edit(base, 'new.preset', 'ratio', 80)
  assert.equal(draft.modes?.['new.preset']?.ratio, 80)
  assert.deepEqual(edit(draft, 'new.preset', 'ratio'), base)
})

test('冲突、断线和回读不一致均不报告成功，不破坏原草稿', async () => {
  const draft = edit(base, 'custom', 'grep', 'off')
  for (const expected of ['conflict', 'failed', 'mismatch']) {
    let writes = 0
    const result = await save({
      async mutate() {
        writes++
        if (expected === 'failed') throw Error('offline')
        return expected === 'mismatch'
      },
      getSnapshot: () => ({ value: base, revision: writes ? 10 : 8, status: 'ready', writable: true, user: base, base: {} }),
    }, base, 8, draft)
    assert.equal(writes, 1)
    assert.equal(result, expected)
    assert.equal(draft.modes?.custom.grep, 'off')
  }
})

test('刷新失败或新版未解码时，即使表单仍为 ready 也不能写入', async () => {
  const snapshot = { value: base, revision: 8, status: 'ready', writable: true, user: base, base: {} } as const
  let writes = 0
  const form = { getSnapshot: () => snapshot, mutate: async () => { writes++; return true } }
  const row = { ns: 'dsh-daydream', revision: 8, value: base }
  const view = { namespaces: [row], writable: true, hasDocument: true }
  const mirror = { status: 'ready', error: null, view }
  for (const state of [{ ...mirror, error: 'offline' }, { ...mirror, view: { ...view, namespaces: [] } },
    { ...mirror, view: { ...view, namespaces: [{ ...row, value: { modes: null } }] } }]) {
    const result = await save(form, base, 8, edit(base, '', 'ratio', 60), {}, { getSnapshot: () => state })
    assert.equal(result, 'failed')
  }
  assert.equal(writes, 0)
  assert.equal(settings.loadState(snapshot, mirror), 'ready')
})

test('跨范围保留错误位置，继承的保留量指向全局，模式覆盖指向模式', () => {
  const draft = edit(edit(base, '', 'waitMs', 600001), 'custom', 'retainTokens', 500001)
  assert.deepEqual(settings.issue(draft), { mode: '', key: 'waitMs', reason: 'range' })
  assert.deepEqual(settings.issue(edit(draft, '', 'waitMs', 0)), { mode: 'custom', key: 'retainTokens', reason: 'range' })
  const runtime = { preset: 'custom', contextWindow: 1000 }
  assert.deepEqual(settings.issue(edit(base, '', 'retainTokens', 800), runtime), { mode: '', key: 'retainTokens', reason: 'threshold' })
  assert.deepEqual(settings.issue(edit(base, 'custom', 'retainTokens', 800), runtime), { mode: 'custom', key: 'retainTokens', reason: 'threshold' })
})

test('拒绝越界、缺失、非法模式字段与大于等于触发量的保留值', () => {
  for (const ratio of [NaN, 1, 9, 95.5, 96]) assert.equal(valid({ defaults: { ratio } }), false)
  assert.equal(valid({ modes: { abc: { parallel: 2 } } }), false)
  assert.equal(valid({ modes: { constructor: { read: 'off' } } }), false)
  assert.equal(valid({ defaults: { ratio: 70, retainTokens: 600 } }, { contextWindow: 1000, nativeThresholdTokens: 600 }), false)
  assert.equal(valid({ defaults: { ratio: 50 }, modes: { abc: { retainTokens: 500 } } }, { preset: 'abc', contextWindow: 1000 }), false)
  assert.equal(valid({ defaults: { ratio: 0, retainTokens: 800 } }, { contextWindow: 1000 }), true)
})

test('冲突后重新应用用户改动，不覆盖新增的模式字段', () => {
  const latest: Preferences = { defaults: { ratio: 60, scope: 'all' }, modes: { custom: { read: 'off', bash: 'yield' } } }
  const draft = edit(edit(edit(base, 'custom', 'read'), 'custom', 'grep'), '', 'ratio', 72)
  assert.deepEqual(rebase(base, draft, latest), { defaults: { ratio: 72, scope: 'all' }, modes: { custom: { bash: 'yield' } } })
})

test('触发量预估受宿主上限约束，未知不填零', () => {
  const live = { contextWindow: 16000, nativeThresholdTokens: 12000 }
  assert.equal(triggerTokens(0, live), 12000)
  assert.equal(triggerTokens(90, live), 12000)
  assert.equal(triggerTokens(50, live), 8000)
  assert.equal(triggerTokens(80, {}), undefined)
})
