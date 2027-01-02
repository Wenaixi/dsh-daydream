import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

test('首次读取失败仍有设置入口，撤销注入时移除', async () => {
  const result = await build({
    entryPoints: ['src/client/index.ts'], bundle: true, write: false, format: 'cjs',
    external: ['@deepseek-ai/dsh-client-ui-primitives'],
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const mod = {exports:{}}
  Function('module','require',result.outputFiles[0].text)(mod,(name:string)=>{
    assert.equal(name,'@deepseek-ai/dsh-client-ui-primitives')
    return {}
  })
  const {apply}=mod.exports
  const registrations = new Map<string, unknown>()
  let dispose: () => void = () => {}
  const ctx = {
    inject(services: string[], activate: (scope: unknown) => void) {
      assert.deepEqual(services,['configForms'])
      if (services.includes('configForms')) activate(ctx)
    },
    effect(start: () => () => void) { dispose = start() },
    configForms: {
      whileServed() { return () => {} },
      describe() { return { getSnapshot: () => ({ status: 'idle', error: 'offline' }) } },
      get(name: string) { assert.equal(name, 'dsh-daydream'); return {} },
    },
    slots: { inject(name:string) {assert.fail(`不应注册额外界面：${name}`)}, register(slot: { name: string; key: string }, component: unknown) {
      const id = `${slot.name}:${slot.key}`
      registrations.set(id, component)
      return () => registrations.delete(id)
    } },
  }
  apply(ctx)
  assert.equal(registrations.size,1)
  assert.equal(typeof registrations.get('plugins.bundle.config:dsh-daydream'), 'function')
  dispose()
  assert.equal(registrations.size, 0)
})
