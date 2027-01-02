import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'

export function installStatus(ctx: Context, describe: (agent: Agent) => Record<string,unknown>) {
  class Status extends TypertRemoteService {
    static inject = ['agents']
    constructor(ctx: Context) { super(ctx, 'daydream') }

    async status(sessionId: string, signal?: AbortSignal): Promise<Record<string,unknown>> {
      signal?.throwIfAborted()
      const agent = typeof sessionId === 'string' && sessionId.length <= 256 && sessionId && this.ctx.agents.get(sessionId as SessionId)
      if (!agent || agent.session.id !== sessionId) throw new Error('会话不可用')
      // 网关拒绝值为 undefined 的自有字段。
      return JSON.parse(JSON.stringify(describe(agent)))
    }
  }
  // Node 直接运行 TypeScript 时不能解析装饰器语法。
  type Method = Status['status']
  const mark = Remote<Status,Parameters<Method>,ReturnType<Method>>({resources:{session:id=>id as SessionId}})
  mark(Status.prototype.status, {
    name:'status', addInitializer(init) { init.call(Object.create(Status.prototype)) },
  } as ClassMethodDecoratorContext<Status,Method>)
  ctx.plugin(Status)
}
