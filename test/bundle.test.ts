import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { createRequire } from 'node:module'
import { fixture } from './host-fixture.ts'
import { evaluatePluginCompatibility } from '@deepseek-ai/dsh-app-boot'

const require = createRequire(import.meta.url)
const manifest = require('../package.json')
test('宿主服务实际解析到目标 DSH 版本并共享 Cordis', () => {
  const version = process.env.DD_HOST_VERSION ?? '0.4.0-rc.2'
  for (const name of ['app-boot','agent','tools','tool-registry-ptc','compaction-basic','client-ui-settings']) {
    const file = require.resolve(`@deepseek-ai/dsh-${name}/package.json`)
    assert.equal(require(file).version, version, name)
    assert.equal(createRequire(file).resolve('@deepseek-ai/cordis'),require.resolve('@deepseek-ai/cordis'),name)
  }
})

test('客户端产物只使用声明的宿主模块，可直接激活', async () => {
  assert.ok(manifest.files.includes('lib/client.js') && manifest.files.includes('lib/index.js'))
  assert.ok(!manifest.files.includes('lib'))
  assert.equal(manifest.dsh.client?.platform,'web')
  const modules = new Set([...manifest.dsh.client.inject,...Object.keys(manifest.peerDependencies)])
  let loaded
  const window = {__ModuleLoader__:{ load(spec) { loaded = spec } }}
  runInNewContext(await readFile(new URL('../lib/client.js',import.meta.url),'utf8'),{window})
  assert.equal(loaded.id,manifest.name)
  const client = loaded.factory(name=>{
    assert.ok(modules.has(name),name)
    return require(name)
  })
  assert.equal(typeof client.apply,'function')
  assert.equal(typeof client.default.apply,'function')
})

test('实际宿主版本判断拒绝旧线、跨线，接纳 rc.1 与 rc.2', () => {
  for (const version of ['0.4.0-rc.1','0.4.0-rc.2','0.4.0','0.4.99']) assert.equal(evaluatePluginCompatibility(manifest,{},version),undefined)
  for (const version of ['0.3.99','0.4.0-alpha.3','0.5.0-alpha.1','0.5.0']) assert.ok(evaluatePluginCompatibility(manifest,{},version))
})

test('成品通过 Cordis 加载、配置热更新和无痕卸载', async t => {
  const home = await mkdtemp(join(tmpdir(),'daydream-home-'))
  const previous = process.env
  process.env = {...previous,DSH_HOME:home,USERPROFILE:home,HOME:home}
  t.after(async()=>{process.env=previous; if(home.startsWith(join(tmpdir(),'daydream-home-')))await rm(home,{recursive:true,force:true})})
  const { ctx, names, file, call } = await fixture(t)
  const before = names()
  const url = new URL('../lib/index.js',import.meta.url)
  assert.ok(existsSync(url),'宿主入口不存在')
  const {default: plugin} = await import(url.href)
  const fiber = ctx.plugin(plugin,{defaults:{},modes:{}})
  await fiber.await()
  assert.ok(names().includes('dd_read'), names().join(','))
  assert.match((await call('dd_read',{file_path:file})).content[0].text,/第二行/)
  await fiber.update({defaults:{read:'off'},modes:{}},true)
  await new Promise(setImmediate)
  assert.deepEqual(names(),before)
  await fiber.update({defaults:{},modes:{}},true)
  await new Promise(setImmediate)
  assert.ok(names().includes('dd_read'))
  await fiber.dispose()
  assert.deepEqual(names(),before)
  const reloaded = ctx.plugin(plugin,{defaults:{},modes:{}})
  await reloaded.await()
  assert.equal(names().filter(name=>name==='dd_read').length,1)
  await reloaded.dispose()
  assert.deepEqual(names(),before)
})
