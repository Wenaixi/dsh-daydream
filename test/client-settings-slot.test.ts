import assert from 'node:assert/strict'
import test from 'node:test'
import { build } from 'esbuild'

test('宿主提供配置时按包名注册，撤销注入时移除设置入口', async () => {
  const result = await build({
    entryPoints: ['src/client/settings.tsx'], bundle: true, write: false, format: 'esm',
    define: { 'process.env.NODE_ENV': '"production"' },
  })
  const { installSettings } = await import('data:text/javascript;base64,' + Buffer.from(result.outputFiles[0].contents).toString('base64'))
  const registrations = new Map<string, unknown>()
  let dispose: () => void = () => {}
  const ctx = {
    inject(services: string[], activate: (scope: unknown) => void) {
      if (services.includes('configForms')) activate(ctx)
    },
    effect(start: () => () => void) { dispose = start() },
    configForms: {
      whileServed(names: string[], register: () => () => void) { if (names.includes('dsh-daydream')) return register() },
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
