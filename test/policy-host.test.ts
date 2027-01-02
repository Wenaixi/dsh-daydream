import assert from 'node:assert/strict'
import test from 'node:test'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, LlmAdapter, type StreamChunk } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import TokenMeter from '@deepseek-ai/dsh-token-meter'
import BasicCompactionEngine from '@deepseek-ai/dsh-compaction-basic'
import PlanModeController from '@deepseek-ai/dsh-plan-mode'
import { options } from '../src/options.ts'
import { installPolicy, policyStatus } from '../src/policy.ts'

class Offline extends LlmAdapter {
  async resolveModel(provider: string, id: string) {
    return { provider, id, name: id, context: { contextWindow: 65536 } }
  }
  async *stream(): AsyncIterable<StreamChunk> {
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text: '完成' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '完成' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

for (const mode of ['native', 'ptc'] as const) test(`${mode} 真实回合：提前整理生效，对照会话不变，计划仅待用户评审`, async t => {
  const ctx = new Context()
  t.after(() => ctx.fiber.dispose())
  // 只组装真实 PTC 工具声明，不执行模型程序。
  if (mode === 'ptc') ctx.provide('ptcRuntime', { language: 'typescript', programFormat: 'function-body' })
  await mountAgentLoopTestDependencies(ctx, { tools: { mode } })
  ctx.llm.registerAdapter(['offline'], new Offline())
  await ctx.plugin(TokenMeter)
  await ctx.plugin(BasicCompactionEngine, { headroomTokens: 8192, maxTokens: 2048, minSummaryTokens: 256, quoteTokens: 0 })
  await ctx.plugin(PlanModeController, { section: '先回答问题，等待用户批准。' })
  const loop = await mountAgentLoopTestHarness(ctx)
  const errors: unknown[] = []
  ctx.on('agent/error', ({ error }) => { errors.push(error) })
  installPolicy(ctx, agent => options({ defaults: { ratio: agent.session.id === 'native' ? 0 : 10,
    retainTokens: agent.session.id === 'retain' ? 1000 : 0 } }))
  for (const id of ['early', 'native', 'retain']) {
    const agent = await loop.create(SessionId(id), { provider: 'offline', model: 'm' })
    const send = async (text: string) => {
      agent.send(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] }), 'next-turn', true)
      await agent.whenIdle()
      assert.deepEqual(errors, [])
    }
    await send('abc '.repeat(14000))
    const pressure = ctx.tokenMeter.measure(agent.session).totalTokens
    assert.ok(pressure > 6553 && pressure < 57344, String(pressure))
    await send('评估迁移方案的可行性')
    const events = await agent.session.readEvents()
    assert.ok(events.filter(e => e.type === 'compaction/end').length <= 1)
    assert.equal(events.filter(e => e.type === 'compaction/end' && !e.data.error).length, id === 'early' ? 1 : 0,
      JSON.stringify(policyStatus(agent)))
    assert.equal(agent.session.deriveMessages().some(m => m.content.some(b => b.type === 'text' && b.text.startsWith('abc '))), id !== 'early')
    assert.equal(ctx.planMode.get(agent).pending, true)
    await send('继续讨论')
    assert.equal(ctx.planMode.get(agent).active, true)
    assert.equal((await agent.session.readEvents()).filter(e => e.type === 'user/message' && e.data.source.kind === 'daydream-policy').length, 1)
  }
})
