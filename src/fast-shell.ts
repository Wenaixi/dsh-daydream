import { AsyncLocalStorage } from 'node:async_hooks'
import { isAbsolute } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type {} from '@deepseek-ai/dsh-jobs'
import { SandboxPwshExecutor } from '@deepseek-ai/dsh-pwsh-sandbox'
import type {} from '@deepseek-ai/dsh-sandbox-policy'
import type { ShellExecSpec } from '@deepseek-ai/dsh-shell'
import type {} from '@deepseek-ai/dsh-shell-env'
import type { SubprocessSpawnSpec } from '@deepseek-ai/dsh-subprocess'
import * as pwsh from '@deepseek-ai/dsh-tool-pwsh'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-working-directory'
import { commandFor } from './shell.ts'

type Call = { niu: string; command: string; check(): void }
const call = new AsyncLocalStorage<Call>()
const mounts = new WeakMap<Context, Promise<() => ToolDefinition | undefined>>()
const services = ['shell', 'sandboxPolicy', 'sandbox', 'subprocess', 'shellEnv', 'workingDirectory', 'jobs'] as const

class Direct extends SandboxPwshExecutor {
  protected override argv(spec: ShellExecSpec) {
    const run = call.getStore()
    if (!run || spec.sandboxPolicy?.mode !== 'danger-full-access') throw new Error('命令权限已改变。')
    return [run.niu, '-c', run.command]
  }
}

async function mount(ctx: Context, shell: SandboxPwshExecutor) {
  const scope = ctx.isolate('shell').isolate('tools').isolate('systemPrompt').isolate('subprocess')
  let candidate: ToolDefinition | undefined
  scope.provide('tools', { register(tool: ToolDefinition) {
    candidate = tool
    return () => { if (candidate === tool) candidate = undefined }
  } })
  scope.provide('systemPrompt', { section() {}, getSectionOrder() {} })
  scope.provide('subprocess', { spawn(spec: SubprocessSpawnSpec) {
    const run = call.getStore()
    if (!run) throw new Error('命令上下文已失效。')
    run.check()
    // 由宿主子进程服务按 Windows 不区分大小写的语义删除继承变量。
    return ctx.get('subprocess')!.spawn({ ...spec, env: { ...spec.env, NIU_ENV: undefined, BASH_ENV: undefined } })
  } })
  await scope.plugin({ inject: Direct.inject, apply(c: Context) { new Direct(c, shell.config) } }).await()
  await scope.plugin(pwsh).await()
  return () => {
    const active = ctx.get('shell')
    if (active instanceof SandboxPwshExecutor && active.config === shell.config && scope.get('shell') instanceof Direct) return candidate
  }
}

function full(ctx: Context, exec: ToolRunContext) {
  return ctx.get('sandboxPolicy')?.resolve({ session: exec.agent?.session, parent: exec.parent?.token }).mode === 'danger-full-access'
}

function eligible(ctx: Context, exec: ToolRunContext) {
  const { agent } = exec
  const registry = ctx.get('agentPresets')
  if (agent && registry && services.some(key => registry.serviceFor(agent, key) !== undefined)) return
  const shell = ctx.get('shell')
  if (shell instanceof SandboxPwshExecutor && Object.getPrototypeOf(shell) === SandboxPwshExecutor.prototype && full(ctx, exec)) return shell
}

// 只改变已通过原名管线的命令启动参数。进入执行后，不捕获故障换引擎。
export function fastShell(ctx: Context, source: ToolDefinition, niu: string, command: string, current: () => boolean): ToolDefinition {
  if (process.platform !== 'win32' || source.name !== 'pwsh' || !isAbsolute(niu)) return source
  return { ...source, async execute(args, exec) {
    exec.signal.throwIfAborted()
    if (!current() || exec.host) throw new Error('命令不可用或目标主机已改变。')
    const input = args as { command: string; description: string; sandbox_permissions?: string; justification?: string }
    if (input.sandbox_permissions !== undefined || input.justification !== undefined) return source.execute(args, exec)
    const shell = eligible(ctx, exec)
    if (!shell) return source.execute(args, exec)
    if (input.command !== commandFor('pwsh', niu, { command, description: input.description })) throw new Error('命令与已检查的执行参数不一致。')
    let pending = mounts.get(ctx)
    if (!pending) {
      pending = mount(ctx, shell).catch(() => () => undefined)
      mounts.set(ctx, pending)
      ctx.effect(() => () => { mounts.delete(ctx) })
    }
    const get = await pending
    const tool = get()
    const check = () => {
      exec.signal.throwIfAborted()
      if (!current() || get() !== tool || eligible(ctx, exec)?.config !== shell.config) throw new Error('命令权限或执行器已改变。')
    }
    check()
    // 官方配置会改变超时交接和后台能力；无法证明一致就保留原实现。
    if (!tool || !isDeepStrictEqual(tool.parameters, source.parameters)) return source.execute(args, exec)
    return call.run({ niu, command, check }, () => tool.execute(args, exec))
  } }
}
