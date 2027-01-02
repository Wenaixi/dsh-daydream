import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { Session, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

type Row = Record<string, unknown>
type Check = {
  index: number
  todoStatus: 'pending' | 'in_progress' | 'completed'
  status: 'passed' | 'failed' | 'unknown'
  exitCode: number | null
}
type Job = { index: number; status: 'unknown' | 'completed' | 'failed' | 'killed'; startedAt: number; finishedAt: number | null }
type Usage = Record<'input' | 'output' | 'cacheRead' | 'cacheWrite', number | null>
export type Inspection = Awaited<ReturnType<typeof inspectSession>> & { state: Row }

function row(value: unknown): Row {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
}

function argsOf(value: unknown): Row {
  if (typeof value !== 'string') return row(value)
  if (value.length > 65536) return {}
  try { return row(JSON.parse(value)) } catch { return {} }
}

const approved = 'Plan approved — plan mode exited; carry out the plan starting with your next step.'
function planCommands(plan: string) {
  const commands = new Set<string>()
  let section = false, fence = ''
  for (const line of plan.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1]
    if (marker) {
      if (!fence) fence = marker
      else if (marker.startsWith(fence)) fence = ''
      continue
    }
    if (fence) continue
    if (/^#{1,6}\s/.test(line)) section = /验收|验证|\b(?:verification|acceptance|checks)\b/i.test(line)
    if (!section) continue
    const command = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(?:(?:执行|运行|run)\s*)?`([^`]+)`[。. ]*$/i.exec(line)?.[1]
    if (command && command.length <= 4096) commands.add(command.trim())
    if (commands.size === 100) break
  }
  return [...commands]
}

function addUsage(total: Usage, usage: Row) {
  for (const key of ['input', 'output', 'cacheRead', 'cacheWrite'] as const) {
    const count = usage[key + 'Tokens']
    if (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0) total[key] = (total[key] ?? 0) + count
  }
}

export async function inspectSession(session: Session, signal?: AbortSignal) {
  signal?.throwIfAborted()
  const end = session.seq
  const start = Math.max(session.inheritedEventCount, end - 20000)
  const usage: Usage = { input: null, output: null, cacheRead: null, cacheWrite: null }
  const summaryUsage = { ...usage }
  const report = { events: end - start, truncated: start > session.inheritedEventCount, steps: 0,
    compactions: 0, prunes: 0, retries: 0, toolMs: 0, timed: 0, usage, summaryUsage,
    calls: 0, children: 0, failed: 0, repeatedReads: 0, afterCompaction: 0 }
  const jobs = new Map<string, Job>()
  const reads = new Map<string, { time: number; generation: number }>()
  type Call = { segments: string[]; started?: number; plan?: string[] }
  const pending = new Map<string, Call>()
  let generation = 0
  let checks: (Check & { content: string; latest?: Call })[] = []
  let planSize = 0

  function begin(id: string, name: unknown, args: Row, started?: number) {
    const call: Call = { segments: [], started }
    if (name === 'exit_plan_mode' && typeof args.plan === 'string' && args.plan.length <= 65536) call.plan = planCommands(args.plan)
    if (name === 'read' || name === 'dd_read') {
      for (const item of Array.isArray(args.files) ? args.files.slice(0, 16) : [args]) {
        const a = row(item)
        if (typeof a.file_path !== 'string' || a.file_path.length > 4096 || a.cursor) continue
        const range = [a.offset ?? 1, a.limit ?? null, a.byteOffset ?? 0, a.byteLimit ?? null]
        if (range.every(v => v === null || Number.isSafeInteger(v))) call.segments.push(JSON.stringify([a.file_path, ...range]))
      }
    }
    const command = (name === 'dd_bash' || name === 'bash' || name === 'pwsh') && typeof args.command === 'string' ? args.command.trim() : undefined
    if (command) for (const check of checks) {
      if (check.content === command || /^(?:(?:执行|运行|run)\s*)?`([^`]+)`[。.]?$/i.exec(check.content)?.[1] === command) {
        check.latest = call
        check.exitCode = null
        check.status = 'unknown'
      }
    }
    pending.set(id, call)
  }

  function finish(id: string, failed: boolean, meta: Row, time: number, content: unknown) {
    const call = pending.get(id)
    if (!call) return
    pending.delete(id)
    if (call.started !== undefined && Number.isFinite(time) && time >= call.started) {
      report.toolMs += time - call.started
      report.timed++
    }
    if (!failed && call.plan?.length && Array.isArray(content) && content.length === 1 &&
        content[0]?.type === 'text' && content[0].text === approved) {
      checks = call.plan.map((command,i)=>({index:i+1,content:command,todoStatus:'pending',status:'unknown',exitCode:null}))
      planSize = checks.length
    }
    if (failed || ['nonzero','denied','aborted','timedOut','runnerFailed','signaled'].includes(String(meta.status))) report.failed++
    else for (const segment of new Set(call.segments)) {
      const previous = reads.get(segment)
      if (previous && time >= previous.time && time - previous.time <= 300000) {
        report.repeatedReads++
        if (previous.generation !== generation) report.afterCompaction++
      }
      reads.set(segment, { time, generation })
    }
    if (meta.kind !== 'foreground' || meta.started !== true || meta.timedOut || meta.signal || meta.jobId) return
    const code = meta.exitCode
    if (typeof code !== 'number' || !Number.isSafeInteger(code)) return
    for (const check of checks) if (check.latest === call) {
      if (code === 0 && !failed && meta.status === 'completed') check.status = 'passed'
      else if (code !== 0 && meta.status === 'nonzero') check.status = 'failed'
      else continue
      check.exitCode = code
    }
  }

  for (let from = start; from < end; from += 512) {
    const page = await session.readEvents(from as SessionLogOffset, Math.min(end, from + 512) as SessionLogOffset)
    signal?.throwIfAborted()
    for (const event of page) {
      const type: string = event.type
      const d = row(event.data)
      if (type === 'turn/start' || (type === 'plan/mode' && d.active === true)) {
        checks = []
        planSize = 0
        pending.clear()
      }
      if (type === 'tool/result' && typeof event.surfaceOp === 'object') continue
      if (type === 'step/start') report.steps++
      if (type === 'llm/retry') report.retries++
      if (type === 'assistant/message') addUsage(usage, row(d.usage))
      if (type === 'compaction/summary') addUsage(summaryUsage, row(d.usage))
      if (type === 'compaction/end' && d.error === undefined) { report.compactions++; generation++ }
      if (type === 'compaction/prune') { generation++; report.prunes++ }
      if (type === 'tool/call' && typeof d.callId === 'string') {
        report.calls++
        begin(d.callId, d.name, argsOf(d.arguments), event.time)
      } else if (type === 'tool/result') {
        const message = row(d.message)
        if (typeof message.toolCallId === 'string') finish(message.toolCallId, !!message.isError, row(d.meta), event.time, message.content)
      } else if (type === 'tool/ptc-dispatch-start' && typeof d.subCallId === 'string' && typeof d.parentCallId === 'string' && pending.has(d.parentCallId)) {
        report.children++
        begin(d.subCallId, d.name, argsOf(d.arguments))
      } else if (type === 'tool/ptc-dispatch' && typeof d.subCallId === 'string') {
        finish(d.subCallId, !!d.isError, row(d.meta), event.time, d.content)
      } else if (type === 'todo/write' && Array.isArray(d.todos)) {
        const planned = checks.slice(0,planSize)
        const todos = d.todos.slice(0, 100).flatMap((item, i) => {
          const { content, status } = row(item)
          if (typeof content !== 'string' || content.length > 4096 || !(status === 'pending' || status === 'in_progress' || status === 'completed')) return []
          const match = planned.find(c => c.content === content || c.content === /^(?:(?:执行|运行|run)\s*)?`([^`]+)`[。.]?$/i.exec(content)?.[1])
          if (match) { match.todoStatus = status; return [] }
          const old = checks.find(c => c.content === content)
          return [{ content, status: 'unknown' as const, exitCode: null, ...old, index: planSize + i + 1, todoStatus: status as Check['todoStatus'] }]
        })
        checks = [...planned,...todos].slice(0,100)
      } else if ((type === 'job/registered' || type === 'job/settled') && d.owner === session.id && typeof d.jobId === 'string' && typeof d.startedAt === 'number') {
        const job = jobs.get(d.jobId) ?? { index: jobs.size + 1, startedAt: d.startedAt, finishedAt: null, status: 'unknown' }
        if (type === 'job/settled' && typeof d.finishedAt === 'number' && (d.status === 'completed' || d.status === 'failed' || d.status === 'killed')) {
          job.finishedAt = d.finishedAt
          job.status = d.status
        }
        jobs.set(d.jobId, job)
      }
    }
  }
  return { ...report, jobs: [...jobs.values()].slice(-100), checks: checks.map(({ content, latest, ...check }) => check) }
}

export function installReports(ctx: Context, describe: (agent: Agent) => Row, lookup: (agent: Agent, ref: string, callId:string) => Promise<string | undefined> | string | undefined): void {
  class Reports extends TypertRemoteService {
    static inject = ['agents']
    constructor(ctx: Context) { super(ctx, 'daydream') }

    private agent(sessionId: string) {
      const agent = typeof sessionId === 'string' && sessionId.length <= 256 && sessionId && this.ctx.agents.get(sessionId as SessionId)
      if (!agent || agent.session.id !== sessionId) throw new Error('会话不可用')
      return agent
    }

    async status(sessionId: string, signal?: AbortSignal): Promise<Inspection['state']> {
      signal?.throwIfAborted()
      // 网关拒绝值为 undefined 的自有字段，策略中的未设置值不发送。
      return JSON.parse(JSON.stringify(describe(this.agent(sessionId))))
    }

    async inspect(sessionId: string, signal?: AbortSignal): Promise<Inspection> {
      const agent = this.agent(sessionId)
      const report = await inspectSession(agent.session, signal)
      if (agent !== this.agent(sessionId)) throw new Error('会话已切换')
      return { ...report, state: await this.status(sessionId,signal) }
    }

    async recall(sessionId: string, ref: string, callId: string, signal?: AbortSignal) {
      signal?.throwIfAborted()
      const agent = this.agent(sessionId)
      if (typeof ref !== 'string' || !/^dd:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(ref)) return null
      if (typeof callId !== 'string' || !callId || callId.length > 512) return null
      const text = await lookup(agent, ref, callId)
      signal?.throwIfAborted()
      return agent === this.agent(sessionId) ? text ?? null : null
    }
  }
  // Node 直接运行 .ts 时不解析装饰器语法，按标准方法装饰器协议登记原型。
  function register<Args extends [string, ...unknown[]]>(name: string, method: (...args: Args) => Promise<unknown>) {
    const mark = Remote<Reports, Args, Promise<unknown>>({ resources: { session: (...args) => args[0] as SessionId } })
    mark(method, {
      name, addInitializer(init) { init.call(Object.create(Reports.prototype)) },
    } as ClassMethodDecoratorContext<Reports, typeof method>)
  }
  register('inspect', Reports.prototype.inspect)
  register('status', Reports.prototype.status)
  register('recall', Reports.prototype.recall)
  ctx.plugin(Reports)
}
