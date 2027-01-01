import assert from 'node:assert/strict'
import test from 'node:test'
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
    getSnapshot: () => ({ value: draft, revision: 9, status: 'ready', writable: true, user: draft, base: {} }),
  }, base, 8, draft)
  assert.deepEqual(writes, [[[
    { op: 'set', path: ['defaults', 'ratio'], value: 65 },
    { op: 'unset', path: ['modes', 'custom', 'read'] },
  ], 8]])
  assert.equal(result, 'saved')
})

test('最后一个例外恢复后不留空项；改为与全局相同的值也可固定例外', () => {
  const draft = edit(base, 'new.preset', 'ratio', 80)
  assert.equal(draft.modes?.['new.preset']?.ratio, 80)
  assert.deepEqual(edit(draft, 'new.preset', 'ratio'), base)
})

test('冲突、断线和回读不一致均不报告成功，不破坏原草稿', async () => {
  const draft = edit(base, 'custom', 'grep', 'off')
  for (const mutate of [async () => false, async () => true, async () => { throw Error('offline') }]) {
    const result = await save({ mutate, getSnapshot: () => ({ value: base, revision: 10, status: 'ready', writable: true, user: base, base: {} }) }, base, 8, draft)
    assert.notEqual(result, 'saved')
    assert.equal(draft.modes?.custom.grep, 'off')
  }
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
