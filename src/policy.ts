import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-plan-mode'
import type { Options } from './options.ts'
import { compact } from './policy-compaction.ts'

declare module '@deepseek-ai/dsh-llm/types' {
  interface MessageSourceMap {
    'daydream-policy': { kind: 'daydream-policy'; form: 'notice'; summary: string }
  }
}

const status = new WeakMap<Agent, Record<string, unknown>>()

export function policyStatus(agent: Agent): Record<string, unknown> {
  return { ...status.get(agent) }
}

const assessment = '先只读查证，说明可行性和代价，一次只问一个关键方向。汇总后询问继续讨论还是整理计划；仅选择整理后才用 exit_plan_mode 送审，不重复送审。普通答复、关闭、超时和拒绝均非批准，只有原生评审正式批准后才执行。'
const keyDecision = /(?:讨论|评估|分析|研究|比较|权衡).{0,30}(?:可行性|取舍|利弊|选型)|(?:设计|规划|搭建).{0,12}(?:新|一个|一套).{0,15}(?:系统|平台|架构)|(?:方案|架构|技术栈).{0,15}(?:怎么选|如何选择)|\b(?:design (?:a |an )?(?:new )?\w+ (?:system|platform)|(?:assess|discuss|evaluate) (?:the )?(?:feasibility|trade-?offs))\b/i

export function installPolicy(ctx: Context, resolve: (agent: Agent) => Options): void {
  ctx.on('agent/pre-step', async (step, next) => {
    const { agent, signal } = step
    const presets = ctx.get('agentPresets')
    const isolated = presets?.composedPreset(agent.ctx) ?? agent.session.header.agentPreset
    const planMode = isolated ? presets?.serviceFor(agent, 'planMode') : ctx.get('planMode')
    const before = planMode?.get(agent)
    const revision = agent.session.seq
    const decision = await next()
    if (decision.kind === 'reject' || signal.aborted || ctx.fiber.signal.aborted) return decision
    const options = resolve(agent)
    const { plan } = options
    const facts: Record<string, unknown> = { plan, planAvailable: !!planMode,
      planReason: planMode ? '沿用原生计划' : '原生计划服务不可用' }
    status.set(agent, facts)
    try {
      const engine = isolated ? presets?.serviceFor(agent, 'compaction') : ctx.get('compaction')
      facts.compactionReason = await compact(ctx, step, options, facts, engine, revision)
    } catch {
      signal.throwIfAborted()
      facts.compactionReason = '提前整理失败，未重试'
    }
    signal.throwIfAborted()
    if (ctx.fiber.signal.aborted || !planMode) return decision
    const state = planMode.get(agent)
    Object.assign(facts, { planActive: state.active, planPending: state.pending })
    const user = decision.messages.findLast(message => message.source.kind === 'user')
    if (plan === 'native' || agent.session.header.origin === 'subagent' || before?.active ||
      before?.pending !== undefined || state.active || state.pending !== undefined ||
      decision.messages.some(message => message.source.kind === 'daydream-policy') ||
      !user?.content.some(block => block.type === 'text' && keyDecision.test(block.text))) return decision
    facts.planReason = '仅提示澄清关键选择'
    if (plan === 'assess') {
      // 本步工具已捕获，原生退出工具最早在下一步可见。
      planMode.set(agent, true)
      const current = planMode.get(agent)
      facts.planPending = current.pending
      facts.planActive = current.active
      facts.planReason = current.pending ? '研判已排队，等待原生计划生效' : '原生计划研判'
    }
    const guidance = createUserMessage({
      source: { kind: 'daydream-policy', form: 'notice', summary: '白日梦研判' },
      content: [{ type: 'text', text: plan === 'assess' ? assessment : '先说明关键取舍和可行性，有疑问时一次只问一个方向。' }],
    })
    return { ...decision, messages: [...decision.messages, guidance] }
  }, { prepend: true })
}
