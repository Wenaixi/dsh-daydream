import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { appendFileSync, mkdirSync, mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { type TestContext } from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { LocalSubprocessRuntime } from '@deepseek-ai/dsh-subprocess-local'
import { runSearch } from '../src/native-search.ts'
import { options } from '../src/options.ts'
import { globTool, grepTool } from '../src/search.ts'
import { SearchWorkers } from '../src/search-worker.ts'

const binary = join(import.meta.dirname, '../lib', process.platform === 'win32' ? 'dd-search.exe' : 'dd-search')
const native = { skip: process.env.DD_BUILD_NATIVE !== '1' }

function workspace(t: TestContext) {
  const home = mkdtempDisposableSync(join(tmpdir(), 'dd-boundary-'))
  const previous = process.env
  process.env = { ...previous, DSH_HOME: home.path, HOME: home.path, USERPROFILE: home.path }
  t.after(() => { process.env = previous; home.remove() })
  return home.path
}

async function engine(t: TestContext) {
  const cwd = workspace(t)
  const ctx = new Context()
  const starts: string[][] = []
  class Recorded extends LocalSubprocessRuntime {
    spawn(spec) {
      assert.equal(spec.argv[0], binary)
      starts.push([...spec.argv])
      return super.spawn(spec)
    }
  }
  await ctx.plugin(Recorded).await()
  const subprocess = ctx.get('subprocess')
  const workers = new SearchWorkers(subprocess, binary)
  t.after(async () => { await workers.dispose(); await ctx.fiber.dispose() })
  const env = {
    ctx: { subprocess, workingDirectory: { ensure: async () => cwd } }, original: {}, options: options({}),
    searchWorkers: workers, searchBinary: binary, allowed: () => true,
  }
  const exec = { agent: { session: {} }, signal: new AbortController().signal }
  const grep = (pattern: string, fields = {}, context = exec, dir = cwd) => runSearch(env, context, binary, dir, {
    tool: 'grep', root: '.', filters: [], scope: 'all', view: 'content', context: 0, stopAfter: 0, pattern, ...fields,
  })
  return { cwd, starts, env, exec, grep }
}

test('请求正文恰好 96 KiB 可用，多一字节拒绝，EOF 和换行一致', native, t => {
  const cwd = workspace(t)
  writeFileSync(join(cwd, '中文.txt'), '')
  const query = JSON.stringify({ v: 1, tool: 'glob', filters: ['中文.txt'] })
  const frame = query + ' '.repeat(96 * 1024 - Buffer.byteLength(query))
  const send = (input: string) => spawnSync(binary, [], { cwd, input, encoding: 'utf8' })
  for (const end of ['', '\n']) {
    const ok = send(frame + end)
    assert.equal(ok.status, 0, ok.error?.message ?? ok.stderr)
    assert.deepEqual(JSON.parse(ok.stdout).paths, ['中文.txt'])
    const over = send(frame + ' ' + end)
    assert.equal(over.status, 1)
    assert.match(over.stderr, /request too large/)
    assert.equal(over.stdout, '')
  }
})

test('文件名视图读到 16 MiB 最后一字节，超限只影响入选文件', native, async t => {
  const { cwd, grep } = await engine(t)
  const file = join(cwd, 'large.txt')
  writeFileSync(file, 'a'.repeat(16 * 1024 * 1024 - 1) + 'Z')
  const files = { view: 'files' }
  assert.deepEqual((await grep('Z', files)).paths, ['large.txt'])
  appendFileSync(file, '!')
  writeFileSync(join(cwd, 'ok.txt'), 'Z')
  const partial = await grep('Z', files)
  assert.deepEqual(partial.paths, ['ok.txt'])
  assert.deepEqual([partial.complete, partial.atLeast, partial.total], [false, 1, undefined])
  assert.match(partial.reason, /16 MiB/)
  const filtered = await grep('Z', { ...files, filters: ['ok.txt'] })
  assert.deepEqual([filtered.complete, filtered.total, filtered.paths], [true, 1, ['ok.txt']])
})

test('特殊文件名原样返回，UTF-16 转码后按 UTF-8 字节截窗，坏文件不吞掉有效行', native, async t => {
  const { cwd, grep } = await engine(t)
  const path = process.platform === 'win32' ? '-中 [1].txt' : '-中 [1]\\a\nb.txt'
  const line = '字'.repeat(170) + 'XY'
  writeFileSync(join(cwd, path), `\ufeff${line}\r\n${line}!`, 'utf16le')
  writeFileSync(join(cwd, 'bad'), Buffer.from([0xfe, 0xff, 0xd8, 0]))
  const result = await grep('XY')
  assert.deepEqual([result.complete, result.atLeast, result.total], [false, 2, undefined])
  assert.match(result.reason, /UTF-16/)
  assert.deepEqual(result.matches, [
    { path, line: 1, text: line, byteOffset: 510 },
    { path, line: 2, text: '字'.repeat(42) + 'XY!', byteOffset: 510, windowStart: 384, truncated: true },
  ])
})

test('取消已发送的查询不重试，不中断同代理的独立查询或另一会话的进程', native, async t => {
  const { cwd, exec, grep, starts } = await engine(t)
  const other = join(cwd, '另一 目录')
  mkdirSync(other)
  writeFileSync(join(cwd, 'a'), 'first\nsecond')
  writeFileSync(join(other, 'a'), 'second elsewhere')
  const ctrl = new AbortController()
  const peer = { ...exec, agent: { session: {} } }
  const active = grep('first', {}, { ...exec, signal: ctrl.signal })
  const same = grep('second', { root: 'a' })
  const separate = grep('second', {}, peer, other)
  ctrl.abort()
  const [, a, b] = await Promise.all([assert.rejects(active, { name: 'AbortError' }), same, separate])
  assert.deepEqual(a.matches, [{ path: 'a', line: 2, text: 'second', byteOffset: 0 }])
  assert.deepEqual(b.matches, [{ path: 'a', line: 1, text: 'second elsewhere', byteOffset: 0 }])
  assert.equal((await grep('first', {}, peer, other)).total, 0)
  assert.equal((await grep('first')).total, 1)
  assert.deepEqual(starts, [[binary, cwd], [binary], [binary, other], [binary, cwd]])
})

test('最后一行预览等待期间取消或撤权，不返回过期的命中或上下文', native, async t => {
  const { cwd, env, exec, starts } = await engine(t)
  writeFileSync(join(cwd, 'a'), 'before\nhit\nafter')
  for (const action of ['allow', 'read', 'grep', 'abort']) {
    const ctrl = new AbortController()
    let revoked = ''
    const tool = grepTool({ ...env, allowed: key => key !== revoked, async preview(_, line) {
      if (line === 3) {
        if (action === 'abort') ctrl.abort()
        else revoked = action
      }
      return true
    } })
    const pending = tool.execute({ pattern: 'hit', context: 1 }, { ...exec, signal: ctrl.signal })
    if (action === 'abort') await assert.rejects(pending, { name: 'AbortError' })
    else if (action === 'grep') await assert.rejects(pending, /权限/)
    else assert.deepEqual((await pending).matches.map(row => row.text), action === 'read' ? ['hit'] : ['before', 'hit', 'after'])
  }
  assert.equal(starts.length, 1)
})

test('游标读取期间取消或撤权，不交付路径也不启动新查询', native, async t => {
  const { cwd, env, exec, starts } = await engine(t)
  env.options.globLimit = 10
  for (const name of 'abcdefghijk') writeFileSync(join(cwd, name), '')
  let snapshot, allowed = true
  const ctrl = new AbortController()
  const tool = globTool({ ...env, allowed: () => allowed,
    save(_, text) { snapshot = text; return 'dd:page' },
    async load(context) {
      if (context.signal === ctrl.signal) ctrl.abort()
      else allowed = false
      return snapshot
    },
  })
  const { cursor } = await tool.execute({ pattern: '*' }, exec)
  assert.ok(cursor)
  await assert.rejects(tool.execute({ cursor }, { ...exec, signal: ctrl.signal }), { name: 'AbortError' })
  await assert.rejects(tool.execute({ cursor }, exec), /权限/)
  assert.equal(starts.length, 1)
})
