import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

test('首次读取失败仍有设置入口，撤销注入时移除', async () => {
  const result = await build({
    entryPoints: ['src/client/settings.tsx'], bundle: true, write: false, format: 'cjs',
    external: ['@deepseek-ai/dsh-client-ui-primitives'],
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const mod = {exports:{}}
  Function('module','require',result.outputFiles[0].text)(mod,(name:string)=>{
    assert.equal(name,'@deepseek-ai/dsh-client-ui-primitives')
    return {}
  })
  const {installSettings}=mod.exports
  const registrations = new Map<string, unknown>()
  let dispose: () => void = () => {}
  const ctx = {
    inject(services: string[], activate: (scope: unknown) => void) {
      if (services.includes('configForms')) activate(ctx)
    },
    effect(start: () => () => void) { dispose = start() },
    configForms: {
      whileServed() { return () => {} },
      describe() { return { getSnapshot: () => ({ status: 'idle', error: 'offline' }) } },
      get(name: string) { assert.equal(name, 'dsh-daydream'); return {} },
    },
    slots: { register(slot: { name: string; key: string }, component: unknown) {
      const id = `${slot.name}:${slot.key}`
      registrations.set(id, component)
      return () => registrations.delete(id)
    } },
  }
  installSettings(ctx)
  assert.equal(typeof registrations.get('plugins.bundle.config:dsh-daydream'), 'function')
  dispose()
  assert.equal(registrations.size, 0)
})
