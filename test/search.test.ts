import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { lstat, mkdir, mkdtemp, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test, { type TestContext } from 'node:test'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import type { ToolEnv } from '../src/contracts.ts'
import { options } from '../src/options.ts'
import { globTool, grepTool } from '../src/search.ts'

async function fixture(t: TestContext, files: Record<string, string>) {
  const home = await mkdtemp(join(tmpdir(), 'dd-search-'))
  t.after(() => rm(home, { recursive: true, force: true }))
  const cwd = join(home, 'repo')
  await mkdir(join(cwd, '.git'), { recursive: true })
  await writeFile(join(home, 'badconfig'), '--no-ignore\n')
  for (const [path, data] of Object.entries(files)) {
    await mkdir(dirname(join(cwd, path)), { recursive: true })
    await writeFile(join(cwd, path), data)
  }
  const native = process.env.DD_TEST_NATIVE === '1'
  const binary = join(import.meta.dirname, '../lib', process.platform === 'win32' ? 'dd-search.exe' : 'dd-search')
  const state = { starts: 0, stops: 0, read: true, search: true, native }
  const cache = new Map<string, string>()
  const ctx = {
    workingDirectory: { ensure: async () => cwd },
    fs: { async lstat(path: string) {
      const info = await lstat(path)
      return { type: info.isSymbolicLink() ? 'symlink' : info.isDirectory() ? 'directory' : 'file' }
    } },
    subprocess: { spawn(spec: SubprocessSpawnSpec) {
      state.starts++
      assert.equal(spec.cwd, cwd)
      if (native) {
        assert.deepEqual(spec.argv, [binary], '不能用 rg 回退冒充 Rust 验收')
        assert.equal(typeof spec.stdio.stdin, 'object')
      } else assert.equal(spec.argv[1], '--no-config')
      const child = spawn(spec.argv[0], spec.argv.slice(1), { cwd, signal: spec.signal, env: {
        HOME: home, USERPROFILE: home, DSH_HOME: home, RIPGREP_CONFIG_PATH: join(home, 'badconfig'), SystemRoot: process.env.SystemRoot,
      } })
      const collect = (stream: NodeJS.ReadableStream) => {
        let text = ''
        stream.setEncoding('utf8').on('data', part => { text += part })
        return { readFrom: () => ({ text, lossy: false }) }
      }
      const done = new Promise((resolve, reject) => {
        child.on('error', reject).on('close', (exitCode, signal) => resolve({ exitCode, signal }))
      })
      if (typeof spec.stdio.stdin === 'object') child.stdin.end(spec.stdio.stdin.data)
      return { done, stdout: child.stdout, waitForExit: () => done, terminate() { state.stops++; child.kill() },
        collected: { stdout: spec.stdio.stdout === 'pipe' ? undefined : collect(child.stdout), stderr: collect(child.stderr) } }
    } },
  }
  const env: ToolEnv = {
    ...(native ? {searchBinary: binary} : {}),
    ctx: ctx as unknown as ToolEnv['ctx'], original: {} as ToolEnv['original'], options: options({ defaults: { globLimit: 10, grepLimit: 10 } }),
    allowed: key => key === 'read' ? state.read : state.search,
    invoke: async () => assert.fail('不重试'),
    save(_, value) { const id = `dd:${crypto.randomUUID()}`; cache.set(id, value); return id },
    load: (_, ref) => cache.get(ref),
  }
  const exec = { agent: {}, signal: new AbortController().signal } as ToolRunContext
  const glob = globTool(env), grep = grepTool(env)
  const run = async (args: unknown, tool = glob, context = exec) => await tool.execute(args, context) as {
    paths: string[], total: number, atLeast: number, scope: string, complete: boolean, cursor: string,
    counts: { path: string, count: number }[], matches: { path: string, line: number, text: string, byteOffset: number, context?: boolean }[],
  }
  return { state, cwd, cache, run, grep, glob, exec, env }
}

test('正向多模式遵守忽略规则，保留隐藏项，显式扩围不涉及兄弟目录', async t => {
  const { run, state, grep } = await fixture(t, { '.gitignore': 'a.ts\nbuild/\nother/\n', 'a.ts': 'x', '.git/x.ts': 'x', '.hidden.ts': 'x', 'src/中 文.ts': 'x', 'build/b.ts': 'x', 'other/c.ts': 'x' })
  assert.deepEqual((await run({ pattern: ['*.ts', 'src/**'] })).paths, ['.hidden.ts', 'src/中 文.ts'])
  assert.equal(state.starts, 1)
  assert.deepEqual((await run({})).paths, ['.gitignore', '.hidden.ts'])
  assert.deepEqual((await run({ pattern: '*.ts', scope: 'all' })).paths, ['.hidden.ts', 'a.ts', 'build/b.ts', 'other/c.ts', 'src/中 文.ts'])
  assert.deepEqual((await run({ path: 'build', pattern: '*' })).paths, ['build/b.ts'])
  assert.deepEqual((await run({ pattern: 'x', include: '*.ts', view: 'files' }, grep)).paths, ['.hidden.ts', 'src/中 文.ts'])
})

test('按行计数、重叠上下文去重、候选定义及 UTF-8 长行窗口', async t => {
  const { run, grep, state } = await fixture(t, { 'a.ts': 'before\nfunction Find() {}\nmiddle\nfind find\nend\n', 'b.ts': '长'.repeat(2000) + 'x.y' })
  const args = { pattern: 'find', caseSensitive: false }
  assert.deepEqual((await run(args, grep)).matches.map(m => m.line), [1, 2, 3, 4, 5])
  assert.deepEqual((await run({ ...args, view: 'count' }, grep)).counts, [{ path: 'a.ts', count: 2 }])
  state.read = false
  assert.deepEqual((await run(args, grep)).matches.map(m => m.line), [2, 4])
  assert.deepEqual((await run({ ...args, view: 'definitions' }, grep)).matches.map(m => m.line), [2])
  const [hit] = (await run({ pattern: 'x.y', literal: true }, grep)).matches
  assert.equal(hit.byteOffset, 6000)
  assert.ok(hit.text.length < 1000 && hit.text.includes('x.y'))
})

test('快照不重扫、拒绝混合查询和失效游标，定位提前终止无精确总数', async t => {
  const { run, cwd, state, cache } = await fixture(t, Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`x${i}.js`, ''])))
  const first = await run({ pattern: '*' })
  assert.equal(first.total, 11)
  assert.equal(first.paths.length, 10)
  await writeFile(join(cwd, 'z.js'), '')
  assert.deepEqual((await run({ cursor: first.cursor })).paths, ['x9.js'])
  await assert.rejects(run({ cursor: first.cursor, pattern: '*' }))
  cache.clear()
  await assert.rejects(run({ cursor: first.cursor }))
  assert.equal(state.starts, 1)
  const early = await run({ pattern: '*', intent: 'locate' })
  assert.equal(early.complete, false)
  assert.equal(early.atLeast, 10)
  assert.equal(early.total, undefined)
  assert.equal(early.cursor, undefined)
  assert.equal(state.stops, state.native ? 0 : 1)
})

test('四页命中游标可原样传回，行号不重不漏且只启动一次',async t=>{
  const {run,grep,state}=await fixture(t,{'a.txt':'needle\n'.repeat(37)})
  const rows=[]
  let page=await run({pattern:'needle',context:0},grep)
  for(let i=0;i<4;i++) {
    rows.push(...page.matches.map(m=>m.line))
    assert.equal(page.complete,i===3)
    if(i<3) page=await run({cursor:page.cursor},grep)
  }
  assert.equal(page.cursor,undefined)
  assert.deepEqual(rows,Array.from({length:37},(_,i)=>i+1))
  assert.equal(state.starts,1)
})

test('长上下文按预算返回，撤权后续页不泄露周边行', async t => {
  const surround = ('a'.repeat(500) + '\n').repeat(10)
  const { run, grep, state } = await fixture(t, { 'b.ts': (surround + 'hit\n' + surround).repeat(3) })
  const first = await run({ pattern: 'hit', context: 10 }, grep)
  assert.ok(first.matches.reduce((n, row) => n + row.text.length, 0) <= 8192)
  assert.ok(first.cursor)
  state.read = false
  const second = await run({ cursor: first.cursor }, grep)
  assert.deepEqual(second.matches.map(row => row.text), ['hit', 'hit'])
  assert.equal(state.starts, 1)
})

test('超出单页预算的前文要能够续取，最后一页没有重复和遗漏', async t => {
  const {run,grep,env,state} = await fixture(t,{'a':('a'.repeat(500)+'\n').repeat(10)+'needle\n'})
  env.options.budget=4096
  const first = await run({pattern:'needle',context:10},grep)
  assert.equal(first.complete,false)
  assert.ok(first.cursor)
  const second = await run({cursor:first.cursor},grep)
  assert.deepEqual([...first.matches,...second.matches].map(x=>x.line).sort((a,b)=>a-b),Array.from({length:11},(_,i)=>i+1))
  assert.equal(state.starts,1)
})

test('定位保留末次命中的后文，窗口内的下一命中只在查全续页出现', async t => {
  for (const tail of [['甲', '乙'], ['甲']]) {
    const { run, grep, state } = await fixture(t, { a: 'hit\n'.repeat(10) + tail.join('\n') + '\nhit\nend\n' })
    const args = { pattern: 'hit', context: 2 }
    const full = await run({ ...args, intent: 'all' }, grep)
    assert.equal(full.total, 11)
    assert.deepEqual(full.matches.slice(10).map(row => row.text), tail)
    assert.ok(full.cursor)
    const last = await run({ cursor: full.cursor }, grep)
    assert.deepEqual(last.matches.map(row => row.text), ['hit', 'end'])
    assert.equal(last.complete, true)

    const located = await run({ ...args, intent: 'locate' }, grep)
    assert.deepEqual(located.matches, full.matches)
    assert.equal(located.atLeast, 10)
    assert.equal(located.complete, false)
    assert.equal(located.total, undefined)
    assert.equal(located.cursor, undefined)
    assert.equal(state.starts, 2)
  }
})

test('定位结果跨页只续取已有命中，末页仍不报告完整总数',async t=>{
  const {run,grep,env,state}=await fixture(t,{a:('needle'+'a'.repeat(480)+'\n').repeat(15)})
  env.options.budget=4096
  const first=await run({pattern:'needle',intent:'locate',context:0},grep)
  assert.ok(first.cursor)
  const last=await run({cursor:first.cursor},grep)
  assert.equal(last.complete,false)
  assert.equal(last.total,undefined)
  assert.equal(last.atLeast,10)
  assert.equal(last.cursor,undefined)
  assert.equal(first.matches.length+last.matches.length,10)
  assert.equal(state.starts,1)
})

test('递归搜索不进入指向工作区外的目录链接',async t=>{
  const {run,cwd,grep}=await fixture(t,{})
  const outside=join(cwd,'..','outside')
  await mkdir(outside)
  await writeFile(join(outside,'other.ts'),'elsewhere')
  await symlink(outside,join(cwd,'alias'),'junction')
  assert.deepEqual((await run({pattern:'*.ts',scope:'all'})).paths,[])
  assert.equal((await run({pattern:'elsewhere',scope:'all'},grep)).total,0)
})

test('空目录和无匹配不冒充错误；拒绝无授权、远端、链接、元数据和异常参数', async t => {
  const { run, cwd, state, grep, glob, exec } = await fixture(t, {})
  await mkdir(join(cwd, 'empty'))
  await symlink(join(cwd, 'empty'), join(cwd, 'alias'), 'junction')
  await assert.rejects(run({path:'../nonexistent'}),/当前工作区/)
  for (const args of [{ pattern: [] }, { path: 'alias' }, { path: '.git' }, { path: 'x\0' }]) await assert.rejects(run(args))
  await assert.rejects(run({ pattern: 'x', context: 11 }, grep))
  await assert.rejects(run({}, glob, { ...exec, host: { id: 'remote' } } as ToolRunContext))
  await assert.rejects(run({}, glob, { ...exec, agent: undefined }))
  state.search = false
  await assert.rejects(run({}))
  assert.equal(state.starts, 0)
  state.search = true
  assert.equal((await run({ path: 'empty' })).total, 0)
  assert.equal((await run({ pattern: 'x' }, grep)).scope, 'project')
  await assert.rejects(run({ pattern: '[' }, grep))
})

test('文件过滤不因显式文件而失效，最新排序不提前停', async t => {
  const { run, grep, cwd } = await fixture(t, { 'a.ts': 'hit', 'b.ts': 'hit' })
  await utimes(join(cwd, 'a.ts'), 1000, 1000)
  assert.deepEqual((await run({ pattern: '*.ts', sort: 'modified', intent: 'locate' })).paths, ['b.ts', 'a.ts'])
  assert.equal((await run({ pattern: 'hit', include: '*.js', path: 'a.ts' }, grep)).total, 0)
})

test('不显示二进制内容；不可解码的命中保留位置并标明异常', async t => {
  const { run, grep, cwd } = await fixture(t, { 'binary': 'hello\0hit\n' })
  await writeFile(join(cwd, 'invalid'), Buffer.from([104, 105, 116, 255]))
  const result = await run({ pattern: 'hit' }, grep)
  assert.deepEqual(result.matches.map(row => [row.path, row.line]), [['invalid', 1]])
  assert.match(result.matches[0].text, /UTF-8/)
})

test('未知参数和取消请求在启动前拒绝', async t => {
  const { run, glob, exec, state } = await fixture(t, {})
  await assert.rejects(run({ view: 'content' }))
  await assert.rejects(run({}, glob, { ...exec, signal: AbortSignal.abort() }))
  assert.equal(state.starts, 0)
})
