import assert from 'node:assert/strict'
import { test } from 'node:test'
import { existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

function load(file: string) {
  const entry = new URL(`../src/client/${file}`, import.meta.url)
  assert.ok(existsSync(entry), `尚未实现 ${file}`)
  const { outputFiles } = buildSync({ entryPoints: [fileURLToPath(entry)],
    external: ['react'], bundle: true, format: 'cjs', write: false })
  const mod = { exports: {} as Record<string, Function> }
  Function('module', 'require', outputFiles[0].text)(mod, createRequire(import.meta.url))
  return mod.exports
}

test('只选择主视图会话，不把首项、最近会话或侧栏当作当前会话', () => {
  const { useCurrentSession } = load('inspector.tsx')
  const byId = { A: { retainedBy: { recentViews: 1 } }, B: { retainedBy: { mainView: 1 } } }
  assert.equal(useCurrentSession((select: Function) => select({ byId })), 'B')
  byId.B.retainedBy.mainView = 0
  assert.equal(useCurrentSession((select: Function) => select({ byId })), undefined)
})

test('关闭后中止请求，迟到的结果不能显示', async () => {
  const { observe } = load('inspect-data.ts')
  const pending = Promise.withResolvers<string>()
  const values: string[] = []
  let signal: AbortSignal | undefined
  const stop = observe(async (s: AbortSignal) => { signal = s; return pending.promise }, (value: string) => values.push(value))
  stop()
  assert.equal(signal?.aborted, true)
  pending.resolve('旧会话')
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(values, [])
})

function remoteContext(remote, effect = (fn: Function) => fn()) {
  return { effect, remote: { $mount: remote.$mount, get daydream() { throw Error('cannot get remote:daydream without inject') } },
    get: (name:string) => name === 'remote:daydream' ? remote.daydream : undefined }
}

test('按需挂载远端并传递会话与取消信号，授权失败不返回数据', async () => {
  const { readReport } = load('inspect-data.ts')
  const calls: unknown[] = []
  const ctx = remoteContext({ $mount: async ({ descriptors }: { descriptors: {method: string}[] }) => {
    calls.push(descriptors.map(d => d.method)); return async () => {}
  }, daydream: {
    inspect: async (...args: unknown[]) => { calls.push(args); return { ok: false } },
  } })
  const controller = new AbortController()
  await assert.rejects(readReport(ctx, 'B', controller.signal))
  assert.deepEqual(calls, [['inspect', 'recall'], ['B', controller.signal]])
})

test('首次挂载失败可重试，报告和回看共享贡献，卸载只释放成功挂载', async () => {
  const { readReport, recall } = load('inspect-data.ts')
  const disposers: Function[] = []
  let mounts = 0, releases = 0
  const ctx = remoteContext({
    async $mount() {
      if (++mounts === 1) throw Error('断开')
      return async () => { releases++ }
    },
    daydream: {
      inspect: async () => ({ ok: true, value: { events: 8 } }),
      recall: async () => ({ ok: true, value: '旧值' }),
    },
  }, (fn: Function) => disposers.push(fn()))
  const signal = new AbortController().signal
  await assert.rejects(readReport(ctx, 'A', signal), /断开/)
  assert.deepEqual(await Promise.all([readReport(ctx, 'A', signal), recall(ctx, 'A', 'ref', 'original', signal)]), [{ events: 8 }, '旧值'])
  assert.equal(mounts, 2)
  await Promise.all(disposers.map(fn => fn()))
  assert.equal(releases, 1)
})

for (const occupied of [false, true]) test(occupied ? '重名时仍保留插件入口与工具卡' : '/dd 仅注册客户端动作和原位卡片', () => {
  const { installInspector, openInspector } = load('inspector.tsx')
  const registered: string[] = []
  const actions: {name: string; available(session: {sessionId: string}): boolean; ui: {kind: string; run(session: {sessionId: string}): void}}[] = []
  const ctx = {
    effect: (fn: Function) => fn(), inject: (_: unknown, fn: Function) => fn(ctx),
    slots: { inject: (_: string, fn: Function) => fn(), register({ name, key }: {name: string; key?: string}) {
      registered.push(key ?? name); return () => {}
    } },
    commandUi: { directory: { resolve: (id: string, name: string) => id === 'B' && name === 'dd' ? { name } : undefined }, register(cmd: typeof actions[number]) {
      if (occupied) throw Error('ui-commands: duplicate contribution for /dd')
      actions.push(cmd)
    } },
    locale: { getSnapshot: () => ({ active: 'zh' }) },
  }
  installInspector(ctx)
  assert.deepEqual(registered.sort(), ['dd_bash', 'dd_glob', 'dd_grep', 'dd_read', 'shell.overlay'])
  assert.deepEqual(actions.map(c => [c.name, c.ui.kind]), occupied ? [] : [['dd', 'action']])
  if (!occupied) {
    assert.equal(actions[0].available({ sessionId: 'A' }), true)
    assert.equal(actions[0].available({ sessionId: 'B' }), false)
  }
  actions[0]?.ui.run({ sessionId: 'A' })
  openInspector(ctx)
})

test('仅取规范引用，元数据优先，不拿任意路径回看', () => {
  const { recallRef } = load('cards.tsx')
  const id = 'dd:24f85db4-3636-4981-8f9a-57f51eafaf16'
  assert.equal(recallRef({}, `x\nref: ${id}\r\n`), undefined)
  assert.equal(recallRef({ ref: id }, 'ref: ../../private'), id)
  assert.equal(recallRef(null, `prefix ref: ${id}`), undefined)
  assert.equal(recallRef({ ref: '../../private' }, 'ref: file'), undefined)
})

test('任务订阅只接收本会话，取消后忽略后续帧', async () => {
  const { watchJobs } = load('inspect-jobs.tsx')
  const received: unknown[] = []
  let signal: AbortSignal | undefined
  const pending = Promise.withResolvers<void>()
  const job = { async *list(_request: object, s: AbortSignal) {
    signal = s
    yield { jobs: [{ owner: 'A' }, { owner: 'B' }, {}] }
    await pending.promise
    yield { jobs: [] }
  } }
  const stop = watchJobs(job, 'B', (rows: unknown) => received.push(rows))
  await new Promise(resolve => setImmediate(resolve))
  stop()
  pending.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(received, [[{ owner: 'B' }]])
  assert.equal(signal?.aborted, true)
})

test('只在明确确认同一会话的运行中任务后请求停止', async () => {
  const { stopJob } = load('inspect-jobs.tsx')
  const calls: unknown[] = []
  const api = { kill: async (request: unknown) => { calls.push(request); return {ok:true,value:{outcome:'requested'}} } }
  const job = {id:'j',owner:'a',status:'running'}
  assert.equal(await stopJob(api,'a',job,()=>false),'cancelled')
  assert.equal(await stopJob(api,'b',job,()=>true),'unavailable')
  assert.equal(await stopJob(api,'a',{...job,status:'completed'},()=>true),'unavailable')
  assert.deepEqual(calls,[])
  assert.equal(await stopJob(api,'a',job,()=>true),'requested')
  assert.deepEqual(calls,[{sessionId:'a',jobId:'j'}])
})
