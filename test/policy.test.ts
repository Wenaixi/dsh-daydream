import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context, Events } from '@deepseek-ai/cordis'
import type { Agent, PreStepDecision } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { options, type Options } from '../src/options.ts'
import * as policy from '../src/policy.ts'

function fixture(defaults: Partial<Options> = {}, session = {}, services = {}) {
  let hook: OmitThisParameter<Events['agent/pre-step']> = (_, next) => next()
  const agent = { session: { header: {}, ...session } } as unknown as Agent
  const plan: { active: boolean; pending?: boolean } = { active: false }
  const selections: boolean[] = []
  const ctx = {
    get(name: string): unknown { return Reflect.get(this, name) },
    fiber: { signal: new AbortController().signal },
    on(name: string, handler: typeof hook) { if (name === 'agent/pre-step') hook = handler },
    planMode: {
      get: () => ({ ...plan }),
      set(_: Agent, value: boolean) { selections.push(value); plan.pending = value; return 'queued' },
    },
    ...services,
  }
  policy.installPolicy(ctx as unknown as Context, () => options({ defaults }))
  const controller = new AbortController()
  const modelSelection = { provider: 'p', model: 'm' }
  const step = (text = '', step = 1, next?: () => Promise<PreStepDecision>) => {
    const messages = text ? [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })] : []
    return hook({ agent, messages, turn: 1, step, signal: controller.signal, modelSelection },
      next ?? (async () => ({ kind: 'enter', messages })))
  }
  return { step, selections, plan, agent, controller, modelSelection, ctx }
}

const design = '帮我设计一个新的支付系统，讨论架构取舍'

test('用户手动退出、子代理、原生模式和普通编辑均不启动研判', async () => {
  const manual = fixture()
  manual.plan.active = true
  manual.plan.pending = false
  await manual.step(design, 1, async () => {
    manual.plan.active = false
    delete manual.plan.pending
    return { kind: 'enter', messages: [createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: design }] })] }
  })
  assert.deepEqual(manual.selections, [])
  for (const f of [fixture({ plan: 'native' }), fixture({}, { header: { origin: 'subagent' } })]) {
    await f.step(design)
    assert.deepEqual(f.selections, [])
  }
  const edit = fixture()
  await edit.step('修复“架构取舍”里的错别字')
  assert.deepEqual(edit.selections, [])
})

test('轻量只作提示；缺服务如实显示；明确可行性讨论启动研判', async () => {
  const light = fixture({ plan: 'light' })
  const result = await light.step(design)
  assert.deepEqual(light.selections, [])
  assert.ok(result.kind === 'enter' && result.messages.length === 2)
  const missing = fixture({}, {}, { planMode: undefined })
  await missing.step(design)
  assert.match(String(policy.policyStatus(missing.agent).planReason), /不可用/)
  const assess = fixture()
  await assess.step('请评估迁移方案的可行性')
  assert.deepEqual(assess.selections, [true])
})

test('关键设计只申请进入原生计划一次，不替用户批准或重复提示', async () => {
  const f = fixture()
  const first = await f.step(design)
  assert.deepEqual(f.selections, [true])
  assert.ok(first.kind === 'enter' && first.messages.length === 2)
  assert.equal(first.messages[1].source.kind, 'daydream-policy')
  assert.equal(policy.policyStatus(f.agent).planPending, true)
  f.plan.active = true
  delete f.plan.pending
  const second = await f.step(design, 2)
  assert.ok(second.kind === 'enter' && second.messages.length === 1)
  assert.deepEqual(f.selections, [true])
})

function history(defaults: Partial<Options> = {}, summarize?: (signal: AbortSignal) => void) {
  const events = ['system/message', 'user/message', 'assistant/message', 'user/message',
    'assistant/message', 'assistant/message', 'tool/result', 'user/message'].map((type, seq) => ({
      type, seq, data: { message: { content: seq === 5 ? [{ type: 'tool-call' }] : [] } },
    }))
  const nodes = events.map(({ seq }) => ({ seq, tokens: 10000 }))
  const session = {
    seq: events.length, surface: { nodes: events.map(e => e.seq), replaceGeneration: 0 },
    requestHeader: () => ({ config: { provider: 'p', model: 'm', maxTokens: 5000 } }),
    requestContext: () => ({ provider: 'p', model: 'm', contextWindow: 100000 }),
    eventAt: (seq: number) => events[seq],
    readEvents: async (from: number, to?: number) => events.slice(from, to),
    deriveEventMessage: (event: typeof events[number]) => event.data.message,
  }
  const ranges: number[][] = []
  const config = Object.freeze({ auto: true, thresholdRatio: 0.9, headroomTokens: 5000, retainTail: false,
    minSummaryTokens: 1024, maxTokens: 4096, summarizationProvider: '', maxPressureFailures: 3,
    modelPolicies: [{ provider: 'p', model: 'm', headroomTokens: 15000 }] })
  const f = fixture({ ratio: 60, ...defaults }, session, {
    tokenMeter: { measure: () => ({ nodes, logRevision: events.length, totalTokens: 80000 }) },
    llm: { resolveModelInfo: async () => ({ context: { contextWindow: 100000 } }) },
    compaction: { config, async compactRegion(start: number, end: number, agent: Agent, signal: AbortSignal) {
      ranges.push([start, end])
      summarize?.(signal)
    } },
  })
  return { ...f, ranges, nodes, events, session: f.agent.session, config }
}

test('按路由提前整理一次，保留未读工具对和用户输入，同模式会话各自保留原文', async () => {
  const a = history()
  const b = history({ retainTokens: 35000 })
  await Promise.all([a.step(), a.step(), b.step()])
  assert.deepEqual(a.ranges, [[1, 4]])
  assert.deepEqual(b.ranges, [[1, 2]])
  const facts = policy.policyStatus(b.agent)
  assert.equal(facts.nativeThresholdTokens, 85000)
  assert.equal(facts.thresholdTokens, 60000)
  assert.equal(facts.retainTokens, 35000)
})

test('有预设只用当前隔离的服务，缺失时不能串用全局计划或压缩', async () => {
  const f = history()
  const local = fixture()
  Object.assign(f.ctx, { agentPresets: {
    composedPreset: () => 'isolated',
    serviceFor: (_: Agent, name: string) => name === 'planMode' ? local.ctx.planMode : undefined,
  } })
  await f.step(design)
  assert.deepEqual(local.selections, [true])
  assert.deepEqual(f.selections, [])
  assert.deepEqual(f.ranges, [])
})

test('原生已整理、切换模型、预算冲突、表面变动和关闭开关均不追加摘要', async () => {
  const host = history()
  await host.step('', 1, async () => {
    host.events.push({ ...host.events[0], seq: 8, type: 'compaction/end' })
    Object.assign(host.session, { seq: 9 })
    return { kind: 'enter', messages: [] }
  })
  assert.deepEqual(host.ranges, [])
  const switched = history()
  switched.modelSelection.model = 'other'
  const changed = history()
  changed.nodes[4].seq = 99
  const noRoom = history()
  Object.assign(noRoom.config.modelPolicies[0], { minSummaryTokens: 16000, maxTokens: 18000 })
  for (const f of [switched, changed, noRoom, history({ ratio: 0 }), history({ ratio: 95 }), history({ retainTokens: 60000 })]) {
    await f.step()
    assert.deepEqual(f.ranges, [])
  }
})

test('倒扫时取消步骤或卸载插件，当前读取结束后不再读取历史', async () => {
  for (const unload of [false, true]) {
    const f = history()
    const fiber = new AbortController()
    Object.assign(f.ctx, { fiber })
    const reads: number[] = []
    Object.assign(f.session, { async readEvents(from: number, to: number) {
      reads.push(from)
      if (reads.length === 2) (unload ? fiber : f.controller).abort(new Error('停止倒扫'))
      return f.events.slice(from, to)
    } })
    if (unload) await f.step(design)
    else await assert.rejects(f.step(design), /停止倒扫/)
    assert.deepEqual(reads, [0, 7])
    assert.deepEqual(f.ranges, [])
    assert.deepEqual(f.selections, [])
  }
})

test('提前整理按会话和路由分别暂停，原生整理后恢复', async () => {
  const fail = () => { throw new Error('摘要失败') }
  const f = history({}, fail)
  Object.assign(f.config.modelPolicies[0], { maxPressureFailures: 2 })
  Object.assign(f.session, {
    requestHeader: () => ({ config: f.modelSelection }),
    requestContext: () => ({ ...f.modelSelection, contextWindow: 100000 }),
  })
  for (let i = 1; i <= 3; i++) await f.step('', i)
  assert.equal(f.ranges.length, 2)
  f.modelSelection.model = 'other'
  for (let i = 4; i <= 7; i++) await f.step('', i)
  assert.equal(f.ranges.length, 5)
  f.modelSelection.model = 'm'
  await f.step('', 8)
  assert.equal(f.ranges.length, 5)
  const other = history({}, fail)
  await other.step()
  assert.equal(other.ranges.length, 1)
  Object.assign(f.session.surface, { replaceGeneration: 1 })
  await f.step('', 9)
  assert.equal(f.ranges.length, 6)
})

test('提前整理成功清除之前的连续失败', async () => {
  let attempts = 0
  const f = history({}, () => {
    if (++attempts !== 2) throw new Error('摘要失败')
  })
  for (let i = 1; i <= 6; i++) await f.step('', i)
  assert.equal(attempts, 5)
})

test('摘要返回前取消仍向上传递，不启动计划或再试', async () => {
  const f = history({}, signal => {
    f.controller.abort(new Error('停止'))
    assert.ok(signal.aborted)
  })
  await assert.rejects(f.step(design), /停止/)
  assert.deepEqual(f.selections, [])
  assert.equal(f.ranges.length, 1)
})

test('连续工具步骤只整理已由后续助手读取的完整工具对', async () => {
  const f = history()
  f.events[3].type = 'assistant/message'
  f.events[3].data.message.content = [{ type: 'tool-call' }]
  f.events[4].type = 'tool/result'
  await f.step()
  assert.deepEqual(f.ranges, [[1, 4]])
})

test('轻量模式保留已附的指导，不重复提示', async () => {
  const f = fixture({ plan: 'light' })
  const first = await f.step(design)
  const again = await f.step(design, 1, async () => first)
  assert.deepEqual(again, first)
})
