import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { hash } from 'node:crypto'
import { create } from 'tar'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'

async function isolated(t: TestContext) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'daydream-niu-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return root
}

test('打包拒绝损坏的固定发行包，不能留下可用运行时', async t => {
  const root = await isolated(t)
  await mkdir(join(root, 'dist/niubash'), { recursive: true })
  await writeFile(join(root, 'dist/niubash/niubash-v1.5.10-win-x64.tar.gz'), 'broken')
  const script = join(import.meta.dirname, '../scripts/pack-runtime.mjs')
  const run = spawnSync(process.execPath, [script, 'win32-x64'], { cwd: root, encoding: 'utf8' })
  assert.equal(run.status, 1)
  assert.match(run.stderr, /SHA-256/)
  assert.ok(!existsSync(join(root, 'runtime')))
})

test('没有随包引擎时不使用工作区同名文件或环境覆盖', async t => {
  const root = await isolated(t)
  const fake = join(root, 'niu.exe')
  await writeFile(fake, 'fake')
  await mkdir(join(import.meta.dirname, '../dist/niubash'), { recursive: true })
  const pkg = await mkdtemp(join(import.meta.dirname, '../dist/niubash/test-'))
  t.after(() => rm(pkg, { recursive: true, force: true }))
  await mkdir(join(pkg, 'src'))
  for (const name of ['niubash.ts', 'niu-runtime.ts', 'payload.ts']) {
    await copyFile(new URL('../src/' + name, import.meta.url), join(pkg, 'src', name))
  }
  const entry = pathToFileURL(join(pkg, 'src/niubash.ts'))
  await mkdir(join(root, 'work'))
  const run = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import {resolveNiubash} from '${entry.href}'; console.log(await resolveNiubash())`], {
    cwd: join(root, 'work'), encoding: 'utf8', env: { ...process.env, HOME: root, USERPROFILE: root, DSH_HOME: root, NIUBASH_PATH: fake },
  })
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stdout.trim(), 'undefined')
})

async function fixture(t: TestContext) {
  const root = await isolated(t)
  const cache = join(root, 'private')
  await mkdir(join(root, 'sample'))
  await writeFile(join(root, 'sample/niu'), 'shell', { mode: 0o700 })
  await writeFile(join(root, 'sample/LICENSE'), 'MIT License')
  const archive = join(root, 'sample.tar.gz')
  await create({ cwd: root, gzip: true, file: archive }, ['sample'])
  const sha = (v: string | Buffer) => hash('sha256', v)
  const spec = { name: 'sample', bin: 'niu', digest: sha(await readFile(archive)),
    tree: sha(`LICENSE ${sha('MIT License')}\nniu ${sha('shell')}\n`) }
  const entry = new URL('../src/niu-runtime.ts', import.meta.url)
  assert.ok(existsSync(entry), '缺少离线准备实现')
  const { prepare } = await import('../src/niu-runtime.ts')
  return { cache, archive, root, spec, prepare }
}

test('并发准备只启用一份，复用后发现内容损坏就重建，坏包不能修复', async t => {
  const { cache, archive, spec, prepare } = await fixture(t)
  const paths = await Promise.all(Array.from({ length: 6 }, () => prepare(cache, archive, spec)))
  const key = `sample-${spec.digest.slice(0,12)}`
  const bin = join(cache,key,'niu')
  assert.deepEqual([...new Set(paths)], [bin])
  assert.deepEqual(await readdir(cache), [key])
  const before = await stat(bin)
  assert.equal(await prepare(cache, archive, spec), bin)
  assert.equal((await stat(bin)).ino, before.ino)
  await writeFile(bin, 'wrong')
  assert.equal(await prepare(cache, archive, spec), bin)
  assert.equal(await readFile(bin, 'utf8'), 'shell')
  await writeFile(archive, 'bad')
  await assert.rejects(prepare(cache, archive, spec), /SHA-256/)
  await writeFile(bin, 'wrong')
  await assert.rejects(prepare(cache, archive, spec), /SHA-256/)
})

test('缓存父目录为链接时不向链接目标创建目录', async t => {
  const { root, cache, archive, spec, prepare } = await fixture(t)
  await symlink(join(root, 'sample'), cache, 'junction')
  await assert.rejects(prepare(join(cache, 'runtime'), archive, spec))
  assert.ok(!existsSync(join(root, 'sample/runtime')))
})

test('拒绝将私有版本目录重定向到其他目录', async t => {
  const { root, cache, archive, spec, prepare } = await fixture(t)
  await mkdir(cache, { mode: 0o700 })
  await symlink(join(root, 'sample'), join(cache, `sample-${spec.digest.slice(0,12)}`), 'junction')
  await assert.rejects(prepare(cache, archive, spec))
  assert.equal(await readFile(join(root, 'sample/niu'), 'utf8'), 'shell')
})

test('即使归档摘要匹配也拒绝缺许可的内容', async t => {
  const { root, cache, archive, spec, prepare } = await fixture(t)
  await create({ cwd: root, gzip: true, file: archive }, ['sample/niu'])
  spec.digest = hash('sha256', await readFile(archive))
  spec.tree = hash('sha256', `niu ${hash('sha256', 'shell')}\n`)
  await assert.rejects(prepare(cache, archive, spec), /LICENSE/)
  assert.deepEqual(await readdir(cache),[])
})
