import { dirname } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SubprocessRuntime } from '@deepseek-ai/dsh-subprocess'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'

const MAX_FRAME = 16 * 1024 * 1024

// 每条管道至多一个未完成请求。仅在尚未发送时允许调用者改走单次进程。
function connect(runtime: SubprocessRuntime, binary: string, cwd: string, agent: Agent, remove: () => void) {
  const child = runtime.spawn({
    cwd: dirname(binary), argv: [binary, cwd], graceMs: 1000,
    stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 4096 } },
  })
  const { stdin, stdout } = child
  const done = child.done.then(() => close(false), () => close(false))
  let idle: NodeJS.Timeout | undefined
  let pending: ReturnType<typeof Promise.withResolvers<string>> | undefined
  let closed = false
  let size = 0
  let parts: Buffer[] = []

  function close(kill = true) {
    if (closed) return
    closed = true
    clearTimeout(idle)
    remove()
    pending?.reject(Error('搜索进程提前退出'))
    if (kill) child.terminate()
  }
  if (!stdin || !stdout) {
    close()
    throw Error('宿主未提供搜索进程管道')
  }
  stdin.on('error', () => close())
  stdout.on('error', () => close())
  stdout.on('end', () => close())
  stdout.on('data', (chunk: Buffer) => {
    size += chunk.length
    const end = chunk.indexOf(10)
    if (!pending || size > MAX_FRAME + 1 || (end >= 0 && end !== chunk.length - 1)) return close()
    parts.push(chunk)
    if (end < 0) return
    pending.resolve(Buffer.concat(parts, size).toString('utf8', 0, size - 1))
    parts = []
    size = 0
  })
  return {
    cwd, session: agent.session, done, close,
    get busy() { return !!pending },
    async send(data: string, signal: AbortSignal) {
      signal.throwIfAborted()
      clearTimeout(idle)
      const abort = () => close()
      signal.addEventListener('abort', abort, { once: true })
      pending = Promise.withResolvers<string>()
      try {
        stdin.write(data + '\n')
        return await pending.promise
      } catch (error) {
        pending = undefined
        close()
        await done
        signal.throwIfAborted()
        throw error
      } finally {
        pending = undefined
        signal.removeEventListener('abort', abort)
        if (!closed) idle = setTimeout(close, 15_000).unref()
      }
    },
  }
}

export class SearchWorkers {
  private readonly entries = new Map<Agent, ReturnType<typeof connect>>()
  private readonly running = new Set<Promise<void>>()
  private readonly runtime: SubprocessRuntime
  private readonly binary: string
  private closed = false

  constructor(runtime: SubprocessRuntime, binary: string) {
    this.runtime = runtime
    this.binary = binary
  }

  query({ agent, signal }: ToolRunContext, cwd: string, data: string) {
    signal.throwIfAborted()
    if (this.closed || !agent) throw Error('搜索会话不可用')
    let worker = this.entries.get(agent)
    if (worker?.busy) return
    if (worker && (worker.session !== agent.session || worker.cwd !== cwd)) {
      worker.close()
      worker = undefined
    }
    if (!worker) {
      if (this.entries.size >= 4) return
      worker = connect(this.runtime, this.binary, cwd, agent, () => this.entries.delete(agent))
      this.entries.set(agent, worker)
      // 停止复用早于进程退出，卸载仍要等已移出缓存的进程。
      const {done} = worker
      this.running.add(done)
      void done.then(()=>this.running.delete(done))
    }
    return worker.send(data, signal)
  }

  release(agent: Agent) { this.entries.get(agent)?.close() }

  async dispose() {
    this.closed = true
    for (const worker of this.entries.values()) worker.close()
    await Promise.all(this.running)
  }
}
