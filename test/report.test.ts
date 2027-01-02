import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'

import * as api from '../src/report.ts'
function session(events: unknown[], inheritedEventCount = 0) {
  return { id: 's', inheritedEventCount, seq: events.length, async readEvents(from: number, to: number) {
    assert.ok(from >= inheritedEventCount && to - from <= 512 && to <= events.length)
    return events.slice(from, to)
  } } as unknown as Parameters<typeof api.inspectSession>[0]
}
const event = (type: string, data = {}) => ({ type, data, time: 100 })
const call = (callId: string, name = 'dd_bash', args: object = { command: 'npm test' }) =>
  event('tool/call', { callId, name, arguments: JSON.stringify(args) })
const done = (toolCallId: string, meta = {}, isError = false) =>
  event('tool/result', { message: { toolCallId, isError, content: 'secret success' }, meta })
const ok = { kind: 'foreground', started: true, status: 'completed', exitCode: 0 }
const todo = (status: string) => event('todo/write', { todos: [{ content: '运行 `npm test`', status }] })

test('只读当前分支最近两万条，区分缺失用量、真实零和摘要', async () => {
  const step = event('step/start')
  const usage = { inputTokens: 2, outputTokens: 3, cacheReadTokens: 0 }
  const events = [step, step, event('assistant/message', { usage }), event('compaction/summary', { usage })]
  const report = await api.inspectSession(session(events, 1))
  assert.equal(report.steps, 1)
  assert.equal(report.events, 3)
  assert.deepEqual(report.usage, { input: 2, output: 3, cacheRead: 0, cacheWrite: null })
  assert.deepEqual(report.summaryUsage, report.usage)
  const large = await api.inspectSession(session([step, ...Array(20000).fill(event('assistant/message'))]))
  assert.equal(large.truncated, true)
  assert.equal(large.steps, 0)
  assert.equal(large.events, 20000)
  assert.equal(large.usage.input, null)
})

test('关联 PTC 子调用，区分翻页、失败和压缩后重读，不泄露日志', async () => {
  const args = { file_path: 'secret', offset: 1, limit: 2 }
  const sub = { rootCallId: 'p', parentCallId: 'p', subCallId: 'child', name: 'dd_read', arguments: args }
  const report = await api.inspectSession(session([
    call('a', 'read', args), done('a'), call('b', 'read', { ...args, offset: 3 }), done('b'),
    event('compaction/end'), call('p', 'run_code'), event('tool/ptc-dispatch-start', sub),
    event('tool/ptc-dispatch', { ...sub, isError: false }), done('p'), call('c', 'read', args), done('c', {}, true),
    event('job/registered', { owner: 'other', jobId: 'secret' }),
    event('job/registered', { owner: 's', jobId: 'j', startedAt: 42, label: 'secret' }),
    event('job/settled', { owner: 's', jobId: 'j', startedAt: 42, finishedAt: 50, status: 'failed' }),
  ]))
  assert.deepEqual([report.calls, report.children, report.failed, report.repeatedReads, report.afterCompaction], [4, 1, 1, 1, 1])
  assert.deepEqual(report.jobs, [{ index: 1, startedAt: 42, finishedAt: 50, status: 'failed' }])
  assert.doesNotMatch(JSON.stringify(report), /secret/)
})

test('验收只认清单后精确匹配的前台终态，重跑立即作废，待办状态不是证据', async () => {
  const events = [call('old'), done('old', ok), todo('pending'), call('other', 'dd_bash', { command: 'echo npm test' }), done('other', ok)]
  const check = async () => (await api.inspectSession(session(events))).checks[0]
  assert.equal((await check()).status, 'unknown')
  events.push(call('a'), done('a', ok), todo('completed'))
  assert.deepEqual(await check(), { index: 1, status: 'passed', exitCode: 0, todoStatus: 'completed' })
  events.push(call('b'), call('c'), done('b', ok))
  assert.equal((await check()).status, 'unknown')
  events.push(done('c', { ...ok, kind: 'promoted', timedOut: true }))
  assert.equal((await check()).status, 'unknown')
  events.push(call('d'), done('d', { ...ok, status: 'nonzero', exitCode: 2 }, true))
  assert.equal((await check()).status, 'failed')
})

test('多条命令不得靠一次成功验收；同名调用不能借用旧证据', async () => {
  const multiple = event('todo/write', { todos: [{ content: '`npm test` 和 `npm run build`', status: 'completed' }] })
  const report = await api.inspectSession(session([multiple, call('x'), done('x', ok)]))
  assert.equal(report.checks[0].status, 'unknown')
  const old = await api.inspectSession(session([todo('pending'), call('x'), done('x', ok), call('x', 'dd_bash', { command: 'echo test' }), done('x', { ...ok, status: 'nonzero', exitCode: 1 })]))
  assert.equal(old.checks[0].status, 'passed')
})

test('仅原生成功评审可建立计划验收，代码块、普通对话和新一轮不得借用结论', async () => {
  const plan = '# Release\n## 验收\n- `npm test`\n```sh\n- `npm publish`\n```\n- `npm run build`'
  const message = 'Plan approved — plan mode exited; carry out the plan starting with your next step.'
  const review = (id, text) => [call(id, 'exit_plan_mode', {plan}),event('tool/result',{message:{toolCallId:id,isError:false,content:[{type:'text',text}]}})]
  const events = [...review('a','dismissed'), event('assistant/message',{content:message})]
  assert.deepEqual((await api.inspectSession(session(events))).checks,[])
  events.push(...review('b',message),call('cmd'),done('cmd',ok))
  const report = await api.inspectSession(session(events))
  assert.deepEqual(report.checks.map(c=>c.status),['passed','unknown'])
  events.push(event('todo/write',{todos:[{content:'写说明',status:'completed'}]}))
  assert.deepEqual((await api.inspectSession(session(events))).checks.map(c=>c.status),['passed','unknown','unknown'])
  assert.doesNotMatch(JSON.stringify(report),/npm|Release/)
  events.push(event('turn/start'))
  assert.deepEqual((await api.inspectSession(session(events))).checks,[])
})

test('工具累计耗时只计外层，失败、模型重试与裁剪独立计数', async () => {
  const report = await api.inspectSession(session([
    call('cmd'),{...done('cmd',{...ok,status:'nonzero',exitCode:3}),time:320},
    call('p','run_code'),event('tool/ptc-dispatch-start',{parentCallId:'p',subCallId:'sub',name:'read'}),
    {...event('tool/ptc-dispatch',{subCallId:'sub'}),time:140},{...done('p'),time:170},
    event('llm/retry'),event('compaction/prune'),
  ]))
  assert.equal(report.toolMs,290)
  assert.equal(report.failed,1)
  assert.equal(report.retries,1)
  assert.equal(report.prunes,1)
})

test('两万事件的会话打开设置、保存后刷新都不查询历史，主动检查才读取',async t=>{
  const ctx=new Context()
  t.after(()=>ctx.fiber.dispose())
  let reads=0, active=false
  const data=session(Array(20000).fill(event('step/start')))
  const read=data.readEvents.bind(data)
  data.readEvents=async(...args)=>{reads++;return read(...args)}
  const agent={session:data}
  ctx.provide('agents',{get:id=>id==='s'?agent:undefined})
  api.installReports(ctx,()=>({active,absent:undefined}),()=>undefined)
  await new Promise(setImmediate)
  const service=ctx.get('daydream')
  const status=()=>service.status ? service.status('s') : service.inspect('s').then(r=>r.state)
  assert.deepEqual(await status(),{active:false})
  active=true
  const after=await status()
  assert.deepEqual(after,{active:true})
  assert.equal(reads,0)
  assert.deepEqual((await service.inspect('s')).state,after)
  assert.equal(reads,40)
  await assert.rejects(service.status('other'))
  await assert.rejects(service.status('s',AbortSignal.abort()),{name:'AbortError'})
})

test('真实 Typert 标记会话资源；报告不取回原文，拒绝未知会话与路径', async () => {
  const ctx = new Context()
  const agent = { session: session([]) }
  ctx.provide('agents', { get: (id: string) => id === 's' ? agent : undefined })
  let reads = 0
  api.installReports(ctx, () => ({ preset: 'p', policy: { planPending: undefined } }), () => { reads++; return 'secret' })
  await new Promise(resolve => setImmediate(resolve))
  const service = ctx.get('daydream') as any
  const markers = remoteMethods(service)
  assert.deepEqual(markers.map(m => m.method).sort(), ['inspect', 'recall', 'status'])
  for (const m of markers) assert.equal(m.resources?.session?.('s', 'no'), 's')
  assert.deepEqual((await service.inspect('s')).state, { preset: 'p', policy: {} })
  assert.equal(reads, 0)
  const ref = 'dd:12345678-1234-4abc-abcd-123456789012'
  await assert.rejects(service.recall('other', ref, 'one'))
  assert.equal(await service.recall('s', '../secret', 'one'), null)
  assert.equal(await service.recall('s', ref), null)
  assert.equal(reads, 0)
  assert.equal(await service.recall('s', ref, 'one'), 'secret')
  assert.equal(reads, 1)
  const signal = AbortSignal.abort()
  await assert.rejects(service.inspect('s', signal), { name: 'AbortError' })
  await assert.rejects(service.recall('s', ref, 'one', signal), { name: 'AbortError' })
  assert.equal(reads, 1)
})
