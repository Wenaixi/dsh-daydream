import { isAbsolute } from 'node:path'
import { assertObjectJsonSchema, ToolArgsError, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import type { JsonSchemaNode, ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { ToolEnv } from './contracts.ts'
import { display } from './shell-display.ts'

type Args = { description: string; command?: string; script_path?: string; timeoutMs?: number; run_in_background?: boolean }
type Stream = { text: string; truncated: boolean; spillPath?: string }
type Result = {
  kind: 'foreground' | 'background' | 'promoted'; cwd: string; jobId?: string
  exitCode?: number | null; signal?: string | null; timedOut?: boolean; aborted?: boolean; stopped?: string
  sandbox?: { denied: boolean; runnerFailed?: boolean }; stdout?: Stream; stderr?: Stream
  status?: string; started?: boolean | null; ref?: string
}

const bashQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
// PowerShell 还把弯引号当作引号；用字符表达式保留原字形。
function psQuote(value: string) {
  const escaped = value.replaceAll("'", "''")
  const literal = escaped.replace(/[\u2018-\u201b]/g, c => `' + [char]${c.charCodeAt(0)} + '`)
  return literal === escaped ? `'${literal}'` : `('${literal}')`
}

export function commandFor(name: string, niu: string | undefined, { command, script_path }: Args) {
  if (!niu) {
    if (name !== 'bash') throw new Error('Niubash 未就绪，请使用原生工具。')
    return command ?? `exec bash -- ${bashQuote(script_path!)}`
  }
  const path = script_path?.startsWith('-') ? `./${script_path}` : script_path
  if (name === 'pwsh') {
    const arg = command === undefined ? psQuote(path!) : `-c ${psQuote(command)}`
    return `$env:NIU_ENV=$null; $env:BASH_ENV=$null; $ErrorActionPreference='Stop'; & ${psQuote(niu)} ${arg}; exit $LASTEXITCODE`
  }
  const arg = command === undefined ? bashQuote(path!) : `-c ${bashQuote(command)}`
  return `unset NIU_ENV BASH_ENV && exec ${bashQuote(niu)} ${arg}`
}

function state(v: Result) {
  if (v.kind === 'background') return { status: v.kind, started: null }
  if (v.kind === 'promoted') return { status: v.kind, started: true, timedOut: true }
  if (v.sandbox?.runnerFailed) return { status: 'runnerFailed', started: false }
  const started = v.exitCode != null || v.signal != null ? true : null
  const status = v.sandbox?.denied ? 'denied' : v.aborted ? 'aborted' : v.stopped ? 'stopped'
    : v.timedOut ? 'timedOut' : v.signal ? 'signaled' : v.exitCode == null ? 'unknown'
    : v.exitCode === 0 ? 'completed' : 'nonzero'
  return { status, started }
}

function extended(schema: JsonSchemaNode): JsonSchemaNode {
  if (schema.oneOf) return { oneOf: schema.oneOf.map(extended) }
  return { ...schema, properties: { ...schema.properties, status: { type: 'string' }, ref: { type: 'string' },
    started: { oneOf: [{ type: 'boolean' }, { type: 'null' }] }, timedOut: { type: 'boolean' } } }
}

export function shellTool(env: ToolEnv, niuPath?: string): ToolDefinition {
  const { original, options } = env
  assertObjectJsonSchema(original.parameters)
  const parameters = { ...original.parameters, required: ['description'], additionalProperties: false,
    properties: { ...original.parameters.properties, command: { type: 'string', description: 'Bash command.' },
      script_path: { type: 'string', description: 'Script path relative to workdir or absolute.' } } } satisfies JsonSchemaNode
  const nativeText = (args: unknown, value: Parameters<typeof original.output.render>[1]) => {
    const block = original.output.render(args, value)[0]
    if (block?.type !== 'text') throw new Error('宿主未提供命令文本，请先检查执行结果，勿重跑。')
    return block.text
  }
  return {
    ...original, name: 'dd_bash', description: 'Use Bash syntax, not PowerShell. Pass command or script_path. Follow a returned jobId instead of rerunning. Never replay a denied or interrupted command.',
    parameters,
    presentCall(raw) {
      if (!raw || typeof raw !== 'object') return
      const {script_path,...args}=raw as Args
      return original.presentCall?.(typeof script_path==='string' && !args.command ? {...args,command:script_path} : raw)
    },
    async execute(raw, exec) {
      exec.signal.throwIfAborted()
      if (!env.allowed('bash', exec) || (niuPath && (exec.host || !isAbsolute(niuPath)))) throw new Error('当前主机不可用，请检查命令权限。')
      const errors = validateJsonSchemaValue(parameters, raw)
      if (errors.length) throw new ToolArgsError(errors)
      const { script_path, command, ...args } = raw as Args
      const input = command ?? script_path
      if ((command !== undefined && script_path !== undefined) || !input?.trim() || input.includes('\0') || !args.description.trim())
        throw new ToolArgsError(['请提供 description，并且仅提供一个非空 command 或 script_path。'])
      if (args.timeoutMs !== undefined && !(args.timeoutMs > 0)) throw new ToolArgsError(['timeoutMs 必须大于零。'])
      if (!args.run_in_background && args.timeoutMs === undefined && options.waitMs) args.timeoutMs = options.waitMs
      const request = { ...args, command: commandFor(original.name, niuPath, raw as Args) }
      const direct = niuPath && command && original.name === 'pwsh' ? {path:niuPath, command} : undefined
      const value = await env.invoke(request, exec, direct) as Result
      const result = { ...value, ...state(value) }
      if (result.kind !== 'background') {
        const text = nativeText(request, value)
        if (text.length > options.budget) {
          try {
            const ref = env.save(exec, text)
            if (ref) result.ref = ref
          } catch {
            // 回看失败不能把已执行的命令变成可重试的执行器错误。
            exec.signal.throwIfAborted()
          }
        }
      }
      return result
    },
    output: {
      schema: extended(original.output.schema),
      presentationMeta(_, value) {
        const { stdout, stderr, output, ...meta } = value as Result & { output?: string }
        return meta
      },
      render(args, value) {
        const result = value as Result
        if (result.kind === 'background') return original.output.render(args, value)
        const text = nativeText(args, value)
        return [{ type: 'text', text: display(text, result, options.budget) }]
      },
    },
  }
}
