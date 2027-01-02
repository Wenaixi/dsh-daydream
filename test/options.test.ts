import test from 'node:test'
import assert from 'node:assert/strict'
import { options } from '../src/options.ts'

test('新安装默认 Niubash，显式系统偏好和不参与仍生效',()=>{
  assert.equal(options({}).shell,'niubash')
  const prefs=options({defaults:{shell:'system'},modes:{m:{bash:'off'}}},'m')
  assert.deepEqual([prefs.shell,prefs.bash],['system','off'])
})

test('未知预设继承默认，单项例外不污染相邻预设', () => {
  assert.equal(options({}, 'unknown').budget, 8192)
  const config = { defaults: { read: 'off', context: 7 }, modes: { custom: { read: 'prefer', detail: 'brief' } } }
  assert.equal(options(config, 'custom').budget, 4096)
  assert.equal(options(config, 'custom').context, 7)
  assert.equal(options(config, 'other').read, 'off')
  assert.equal(options(config, 'custom').read, 'prefer')
})

test('输入越界、原型属性和无效例外不会扩大范围或覆盖全局禁用', () => {
  const modes = Object.create({ ghost: { read: 'prefer' } })
  modes.bad = { read: true, ratio: 101 }
  const config = { defaults: { read: 'off', scope: 'any', parallel: 99 }, modes }
  for (const id of ['ghost', 'bad', 'constructor', '__proto__']) {
    const opts = options(config, id)
    assert.equal(opts.read, 'off')
    assert.equal(opts.parallel, 4)
    assert.equal(opts.scope, 'project')
    assert.equal(opts.ratio, 0)
  }
})

test('关闭回看与零上下文是有效偏好', () => {
  const opts = options({ defaults: { cacheMiB: 0, cacheHours: 0, context: 0 } })
  assert.deepEqual([opts.cacheMiB, opts.cacheHours, opts.context], [0, 0, 0])
})
