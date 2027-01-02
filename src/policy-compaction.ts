import type { Context, Events } from '@deepseek-ai/cordis'
import { toolPairingBalancedAfter, toolPairingBalancedBefore } from '@deepseek-ai/dsh-compaction'
import type { ResolvedConfig } from '@deepseek-ai/dsh-compaction-basic'
import { SessionLogOffset, type Session } from '@deepseek-ai/dsh-session'
import type { TokenMeasurement } from '@deepseek-ai/dsh-token-meter'
import type { Options } from './options.ts'

type Step = Parameters<Events['agent/pre-step']>[0]
const attempted = new WeakMap<Session, string>()
const failures = new WeakMap<Session, { generation: number; routes: Map<string, number> }>()

async function answeredRange(session: Session, measurement: TokenMeasurement, retain: number, signal: AbortSignal) {
  const { nodes } = measurement
  const surface = session.surface.nodes
  if (!nodes.length || nodes.length !== surface.length || nodes.some((node, i) => node.seq !== surface[i])) return
  const event = async (seq: number) => {
    signal.throwIfAborted()
    const [item] = await session.readEvents(SessionLogOffset(seq), SessionLogOffset(seq + 1))
    signal.throwIfAborted()
    return item
  }
  const first = (await event(nodes[0].seq))?.type === 'system/message' ? 1 : 0
  const start = nodes[first]?.seq
  if (start === undefined || !toolPairingBalancedBefore(session, start)) return
  // 结果之后必须已有有效回答，否则连同发起它的助手消息一起保留。
  let answered = false
  for (let i = nodes.length - 1; i >= first; i--) {
    const { seq, tokens } = nodes[i]
    if (!answered || retain <= 0) {
      const item = await event(seq)
      if (!item) return
      const reply = item.type === 'assistant/message' && !item.data.interrupted && session.deriveEventMessage(item) !== null
      if (retain <= 0 && (reply || (answered && item.type === 'tool/result')) && toolPairingBalancedAfter(session, seq)) {
        return { start, end: seq }
      }
      answered ||= reply
    }
    retain -= tokens
  }
}

export async function compact(ctx: Context, step: Step, options: Options, facts: Record<string, unknown>,
  engine: Context['compaction'] | undefined, revision: SessionLogOffset): Promise<string> {
  const { agent, turn, modelSelection } = step
  const { session } = agent
  const { ratio, retainTokens: requestedRetainTokens } = options
  Object.assign(facts, { ratio, requestedRetainTokens, compactionAvailable: false })
  const meter = ctx.get('tokenMeter')
  const config = (engine as { config?: ResolvedConfig } | undefined)?.config
  if (!engine || !config || !Array.isArray(config.modelPolicies) || !meter) return '宿主整理策略或计量服务不可用'
  if (!config.auto) return '宿主已关闭自动整理'
  const header = session.requestHeader()
  if (!header) return '等待首次模型请求'
  const { provider, model } = header.config
  if (provider !== modelSelection.provider || model !== modelSelection.model) return '切换模型时由宿主整理'
  const route = session.requestContext()
  if (!route?.contextWindow || route.provider !== provider || route.model !== model) return '缺少当前路由容量'
  const { contextWindow } = route
  const override = config.modelPolicies.find(item => item.provider === provider && item.model === model)
  const headroomTokens = override?.headroomTokens ?? config.headroomTokens
  const nativeThresholdTokens = Math.floor(Math.min(contextWindow - headroomTokens,
    contextWindow * (override?.thresholdRatio ?? config.thresholdRatio)))
  const thresholdTokens = ratio ? Math.min(nativeThresholdTokens, Math.floor(contextWindow * ratio / 100)) : nativeThresholdTokens
  const retention = override?.retainTokens !== undefined || override?.retainRatio !== undefined ? override : config
  const nativeRetain = (override?.retainTail ?? config.retainTail)
    ? retention.retainTokens ?? Math.floor((contextWindow - (header.config.maxTokens ?? 0)) * (retention.retainRatio ?? 0)) : 0
  const retainTokens = ratio && requestedRetainTokens ? requestedRetainTokens : nativeRetain
  Object.assign(facts, { provider, model, contextWindow, headroomTokens, nativeThresholdTokens,
    thresholdTokens: nativeThresholdTokens, retainTokens: nativeRetain })
  const room = contextWindow - nativeThresholdTokens
  // rc.2 的原生摘要预留剩余空间的四分之一，最多 32768。
  const cap = Math.min(override?.maxTokens ?? config.maxTokens, Math.floor(room - Math.min(32768, room / 4)))
  if (!(override?.summarizationProvider ?? config.summarizationProvider) && cap < (override?.minSummaryTokens ?? config.minSummaryTokens)) return '摘要预算不足'
  if (!(retainTokens >= 0 && retainTokens < thresholdTokens)) return '原文保留量须小于触发量'
  facts.compactionAvailable = true
  if (!ratio) return '跟随原生整理'
  if (thresholdTokens >= nativeThresholdTokens) return '目标不早于原生整理线，仅原生策略生效'
  Object.assign(facts, { thresholdTokens, retainTokens })
  const key = `${turn}:${step.step}`
  if (attempted.get(session) === key) return '本步已检查'
  attempted.set(session, key)
  if (session.seq !== revision) return '宿主已处理本步或历史发生变化'
  const measurement = meter.measure(session, header)
  const { totalTokens } = measurement
  facts.totalTokens = totalTokens
  if (totalTokens >= nativeThresholdTokens) return '已达原生整理线，交由宿主处理'
  if (totalTokens < thresholdTokens) return '未达提前整理线'
  // 原生整理等历史替换会改变摘要输入，普通追加不重置失败预算。
  const generation = session.surface.replaceGeneration
  const budget = failures.get(session)
  const routes = budget?.generation === generation ? budget.routes : new Map<string, number>()
  const target = JSON.stringify([provider, model])
  const count = routes.get(target) ?? 0
  if (count >= (override?.maxPressureFailures ?? config.maxPressureFailures)) return '连续失败，已暂停提前整理'
  const signal = AbortSignal.any([step.signal, ctx.fiber.signal])
  const range = await answeredRange(session, measurement, retainTokens, signal)
  if (!range || session.seq !== revision || session.seq !== measurement.logRevision) return '没有稳定且已回答的范围'
  signal.throwIfAborted()
  try {
    await engine.compactRegion(range.start, range.end, agent, signal)
    routes.delete(target)
  } catch (error) {
    if (!signal.aborted) {
      routes.set(target, count + 1)
      failures.set(session, { generation, routes })
    }
    throw error
  }
  return '已提前整理'
}
