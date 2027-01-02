import { basename, isAbsolute, posix, relative, resolve, sep } from 'node:path'
import type {} from '@deepseek-ai/dsh-fs'
import type {} from '@deepseek-ai/dsh-working-directory'
import { defineTool, ToolArgsError, type ToolDefinition, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import {
  GLOB_VCS_EXCLUDES, RAW_OUTPUT_MAX_BYTES, SEARCH_GRACE_MS, SEARCH_STDERR_MAX_BYTES,
  SEARCH_TIMEOUT_MS, resolveRgPath, runRipgrep, SearchError,
} from '@deepseek-ai/dsh-tool-fs-search'
import { readRipgrepLines } from '@deepseek-ai/dsh-util-ripgrep'
import type { ToolEnv } from './contracts.ts'
import { runSearch } from './native-search.ts'

const string = { type: 'string' } as const
const integer = { type: 'integer' } as const
const boolean = { type: 'boolean' } as const
const patterns = { oneOf: [string, { type: 'array', items: string }] } as const
const common = {
  path: string, scope: { type: 'string', enum: ['project', 'all'], description: 'all 包含被忽略文件。' },
  intent: { type: 'string', enum: ['all', 'locate'], description: '仅定位用 locate，可能提前停止。' },
  cursor: { type: 'string', description: '仅传 cursor 续页，不重复搜索。' },
} as const
const globParams = { ...common, pattern: patterns, sort: { type: 'string', enum: ['path', 'modified'] } } as const
const grepParams = { ...common, pattern: string, include: patterns, literal: boolean, caseSensitive: boolean,
  view: { type: 'string', enum: ['content', 'files', 'count', 'definitions'] }, context: integer } as const
const schema = {
  type: 'object', additionalProperties: false, properties: {
    scope: { ...string, required: true }, complete: { ...boolean, required: true }, view: string,
    total: integer, atLeast: integer, cursor: string, reason: string,
    paths: { type: 'array', items: string },
    counts: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
      path: { ...string, required: true }, count: { ...integer, required: true },
    } } },
    matches: { type: 'array', items: { type: 'object', additionalProperties: false, properties: {
      path: { ...string, required: true }, line: { ...integer, required: true }, text: { ...string, required: true },
      context: boolean, byteOffset: integer, windowStart: integer, truncated: boolean,
    } } },
  },
} as const

export type Match = { path: string, line: number, text: string, context?: boolean, byteOffset?: number, windowStart?: number, truncated?: boolean }
export type Result = {
  scope: string, complete: boolean, total?: number, atLeast?: number, reason?: string, cursor?: string, view?: string,
  paths?: string[], counts?: { path: string, count: number }[], matches?: Match[],
}
type Query = {
  path?: string, scope?: string, cursor?: string, intent?: string, pattern?: string | string[], sort?: string,
  include?: string | string[], view?: string, context?: number, literal?: boolean, caseSensitive?: boolean,
}

function invalid(message: string): never { throw new ToolArgsError([message]) }
function check(value: string, max: number) {
  if (!value || value.includes('\0') || !value.isWellFormed() || Buffer.byteLength(value) > max) invalid(`需要 1–${max} 字节的有效文本`)
}

function render(value: Result) {
  const lines = [`${value.scope} ${value.complete ? '完整' : '部分'} ${value.total ?? `至少 ${value.atLeast}`}${value.view === 'definitions' ? ' 候选定义' : ''}`]
  if (value.reason) lines.push(value.reason)
  if (value.cursor) lines.push(`cursor: ${value.cursor}`)
  const display = (path: string) => /[\r\n\t]/.test(path) ? JSON.stringify(path) : path
  for (const path of value.paths ?? []) lines.push(display(path))
  for (const row of value.counts ?? []) lines.push(`${display(row.path)}: ${row.count}`)
  let last = ''
  for (const row of value.matches ?? []) {
    if (last !== row.path) lines.push(display(last = row.path))
    lines.push(`${row.line}${row.truncated ? `@${row.byteOffset ?? 0}…` : ''}${row.context ? '-' : ':'}${row.text}`)
  }
  return lines.join('\n')
}

async function page(env: ToolEnv, exec: ToolRunContext, data: Result, limit: number) {
  const { paths, matches: stored, counts, ...meta } = data
  const matches = stored && !env.allowed('read', exec) ? stored.filter(row => !row.context) : stored
  const rows = paths ?? counts ?? matches ?? []
  let left = env.options.budget - 320, hits = 0, end = 0
  for (const row of rows) {
    const context = typeof row !== 'string' && 'context' in row && row.context
    const cost = typeof row === 'string' ? row.length + 1 : row.path.length + 24 + ('text' in row ? row.text.length : 0)
    if ((!context && hits >= limit) || (end > 0 && cost > left)) break
    end++
    left -= cost
    if (!context) hits++
  }
  if (end < rows.length) {
    const rest = paths ? { paths: paths.slice(end) } : counts ? { counts: counts.slice(end) } : { matches: matches!.slice(end) }
    const ref = env.save(exec, JSON.stringify({ ...meta, ...rest }))
    if (ref) meta.cursor = ref
    else meta.reason = '快照不可用，请缩小查询范围。'
    meta.complete = false
  }
  if (paths) return { ...meta, paths: paths.slice(0, end) }
  if (counts) return { ...meta, counts: counts.slice(0, end) }
  const visible = []
  for (const row of matches!.slice(0,end)) {
    exec.signal.throwIfAborted()
    if (!row.context || !env.preview || await env.preview(row.path,row.line,exec)) visible.push(row)
  }
  exec.signal.throwIfAborted()
  if (!env.allowed('grep', exec)) throw Error('搜索权限已撤销')
  return { ...meta, matches: env.allowed('read', exec) ? visible : visible.filter(row => !row.context) }
}

function windowed(path: string, line: number, text: string, offset: number | undefined): Match {
  const row = { path, line, ...(offset === undefined ? { context: true } : { byteOffset: offset }) }
  const bytes = Buffer.from(text.replace(/\r?\n$/, ''))
  if (bytes.length <= 512) return { ...row, text: bytes.toString() }
  let start = Math.max(0, (offset ?? 0) - 128), end = Math.min(bytes.length, start + 512)
  while ((bytes[start] & 192) === 128) start++
  while ((bytes[end] & 192) === 128) end--
  return { ...row, text: bytes.toString('utf8', start, end), windowStart: start, truncated: true }
}

async function search(env: ToolEnv, exec: ToolRunContext, tool: 'glob' | 'grep', q: Query) {
  const { ctx, options } = env
  const glob = tool === 'glob', limit = glob ? options.globLimit : options.grepLimit
  exec.signal.throwIfAborted()
  if (!exec.agent || exec.host !== undefined || !env.allowed(tool, exec)) throw new Error('无法确认本机搜索权限，请使用原工具。')
  if (Object.keys(q).some(key => !Object.hasOwn(glob ? globParams : grepParams, key))) invalid('存在未知搜索参数')
  if (q.cursor !== undefined) {
    if (Object.keys(q).length !== 1) invalid('cursor 必须单独传入')
    check(q.cursor, 128)
    const text = await env.load(exec, q.cursor)
    exec.signal.throwIfAborted()
    if (!env.allowed(tool, exec)) throw Error('搜索权限已撤销')
    if (!text) invalid('快照已失效，请重新查询')
    return page(env, exec, JSON.parse(text), limit)
  }
  const scope = q.scope ?? options.scope, view = glob ? 'files' : q.view ?? 'content'
  const requested = q.context ?? options.context
  if (requested < 0 || requested > 10) invalid('context 应为 0–10')
  const context = view === 'content' && env.allowed('read',exec) ? requested : 0
  const raw = glob ? q.pattern : q.include
  const filters = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw]
  if (raw !== undefined && (!filters.length || filters.length > 16)) invalid('请提供 1–16 个文件模式')
  for (const filter of filters) {
    check(filter, 512)
    if (/\{[^}]*\{|\.\.[^}]*\}|\}\S*\{|[!?*+@]\(/.test(filter)) invalid('请拆开复杂的文件模式')
  }
  if (!glob) {
    if (typeof q.pattern !== 'string') invalid('请提供 pattern')
    check(q.pattern, 4096)
  }
  const cwd = await ctx.workingDirectory.ensure(exec.agent, exec.signal)
  if (!isAbsolute(cwd)) throw new Error('无法确认工作目录')
  check(q.path ?? '.', 4096)
  const root = resolve(cwd, q.path ?? '.')
  const target = relative(cwd,root).split(sep).join('/') || '.'
  if (isAbsolute(target) || target.split('/').includes('..')) invalid('搜索目录须在当前工作区内')
  const parts = root.split(sep)
  if (parts.some(part => GLOB_VCS_EXCLUDES.includes(part.toLowerCase()))) invalid('不搜索版本控制元数据')
  for (let path = root; path !== cwd && path !== resolve(path, '..'); path = resolve(path, '..')) {
    const info = await ctx.fs.lstat(path, { cwd }, exec.signal)
    if (!info || info.type === 'symlink' || info.type === 'other') invalid('请选择普通文件或非链接目录')
  }
  const locate = q.intent === 'locate' && !q.sort && view !== 'count'
  if (!env.allowed(tool,exec)) throw Error('搜索权限已撤销')
  if (env.searchBinary) {
    const result = await runSearch(env,exec,env.searchBinary,cwd,{
      tool,root:target,filters,scope,view,sort:q.sort,context,stopAfter:locate?limit:0,
      pattern: typeof q.pattern === 'string' && !glob ? q.pattern : undefined,
      literal:q.literal,caseSensitive:q.caseSensitive,
    })
    if (view === 'content' && (result.total ?? 0) > limit && q.context === undefined) result.matches = result.matches?.filter(r=>!r.context)
    return page(env,exec,result,limit)
  }
  const argv = ['--hidden', '--no-require-git', '--no-ignore-global', '--no-follow',
    ...GLOB_VCS_EXCLUDES.flatMap(name => [`--iglob=!**/${name}`, `--iglob=!**/${name}/**`])]
  if (scope === 'all') argv.push('--no-ignore')
  if (glob) {
    argv.push('--files', '--null')
    if (!filters.length) argv.push('--max-depth=1')
    if (q.sort === 'modified') argv.push('--sortr=modified')
  } else {
    argv.push('--json', '--line-number', q.caseSensitive === false ? '-i' : '-s')
    if (q.literal) argv.push('-F')
    if (context) argv.push(`--context=${context}`)
    argv.push('-e', q.pattern as string)
  }
  // 正向 --glob 会覆盖忽略规则；文件名交给类型过滤，含路径的模式在输出端筛选。
  const namesOnly = filters.every(f => !/[\\/]/.test(f))
  if (namesOnly && filters.length) argv.push(...filters.map(f => `--type-add=ddsearch:${f}`), '--type=ddsearch')
  argv.push('--', root)
  const counts = new Map<string, number>(), matches: Match[] = []
  let problem = '', total = 0
  const record = (line: string, after?: Match) => {
    if (!line) return
    const event = glob ? undefined : JSON.parse(line)
    if (!glob && event.type !== 'match' && event.type !== 'context') return
    const data = event?.data, file = glob ? line : data.path.text
    if (!file || file.includes('\ufffd')) { problem = '跳过无法解码的路径'; return }
    const path = relative(cwd, file).split(sep).join('/')
    if (!namesOnly || (filters.length && file === root)) {
      const local = relative(root, file).split(sep).join('/') || basename(file)
      // matchesGlob 默认忽略点文件，将点映射到文件名中不可能存在的字符。
      if (!filters.some(f => posix.matchesGlob((f.includes('/') ? local : basename(local)).replaceAll('.', '\0'), f.replaceAll('.', '\0')))) return
    }
    const adjacent = event?.type === 'context'
    if (after && (!adjacent || path !== after.path || data.line_number !== after.line + 1)) return
    if (view === 'definitions' && !/^\s*(?:(?:export|public|private|static|async|default|pub)\s+)*(?:function|class|interface|type|enum|const|let|var|def|fn|struct|func|trait|impl|module)\s+/.test(data.lines.text)) return
    if (!adjacent) {
      total++
      counts.set(path, (counts.get(path) ?? 0) + 1)
    }
    if (view === 'content' || view === 'definitions') matches.push(windowed(path, data.line_number, data.lines.text ?? '（非 UTF-8 行）', adjacent ? undefined : data.submatches[0].start))
  }
  let stopped = false
  const separator = glob ? '\0' : '\n'
  exec.signal.throwIfAborted()
  if (!env.allowed(tool, exec)) throw new Error('搜索权限已撤销')
  if (locate) {
    const handle = ctx.subprocess.spawn({ cwd, argv: [await resolveRgPath(), '--no-config', ...argv], signal: exec.signal,
      graceMs: SEARCH_GRACE_MS, stdio: { stdin: 'ignore', stdout: 'pipe', stderr: { maxBytes: SEARCH_STDERR_MAX_BYTES } } })
    let bytes = 0, trailing = 0
    const result = await readRipgrepLines(handle, separator, line => {
      bytes += Buffer.byteLength(line) + 1
      if (bytes > RAW_OUTPUT_MAX_BYTES) { problem = '原始输出超限，请缩小范围'; return false }
      if (trailing) {
        const before = matches.length
        record(line, matches[before - 1])
        trailing--
        return matches.length > before && trailing > 0
      }
      record(line)
      if ((view === 'files' ? counts.size : total) < limit) return true
      trailing = context
      return trailing > 0
    })
    exec.signal.throwIfAborted()
    stopped = result.stopped
    if (!stopped && (result.outcome.signal || ![0, 1].includes(result.outcome.exitCode ?? -1))) problem = handle.collected.stderr?.readFrom(0).text || '搜索进程异常'
  } else {
    try {
      const run = await runRipgrep(ctx, exec, tool, argv, RAW_OUTPUT_MAX_BYTES, SEARCH_GRACE_MS, SEARCH_STDERR_MAX_BYTES)
      for (const line of run.stdout.split(separator)) record(line)
      if (run.exitCode !== 0 && run.exitCode !== 1) problem = run.stderr || '部分路径无法搜索'
    } catch (error) {
      if (!(error instanceof SearchError) || error.code !== 'SEARCH_RAW_OUTPUT_OVERFLOW') throw error
      return { scope, complete: false, atLeast: 0, reason: '原始输出超限，请缩小范围。' }
    }
  }
  if (!env.allowed(tool, exec)) throw new Error('搜索权限已撤销')
  if (problem && !total && !stopped) throw new Error(problem.slice(0, 512))
  const paths = [...counts.keys()]
  if (q.sort !== 'modified') paths.sort()
  if (view === 'files') total = paths.length
  if (stopped && !problem) problem = '定位已提前停止'
  const compact = view === 'content' && total > limit && q.context === undefined
  return page(env, exec, {
    scope, view, complete: !problem, ...(problem ? { atLeast: total, reason: problem.slice(0, 512) } : { total }),
    ...(view === 'files' ? { paths } : view === 'count' ? { counts: paths.map(path => ({ path, count: counts.get(path)! })) } : { matches: compact ? matches.filter(row => !row.context) : matches }),
  }, limit)
}

function definition(env: ToolEnv) {
  return {
    timeoutMs: env.original.timeoutMs ?? SEARCH_TIMEOUT_MS,
    isConcurrencySafe: () => true,
    output: { schema, render: (_: unknown, value: Result) => [{ type: 'text' as const, text: render(value) }] },
  }
}

export function globTool(env: ToolEnv): ToolDefinition {
  return defineTool({ ...definition(env), name: 'dd_glob', description: '按 glob 找文件，多个模式合并为数组；省略模式仅列一层。',
    parameters: globParams,
    execute: (args, exec) => search(env, exec, 'glob', args) })
}

export function grepTool(env: ToolEnv): ToolDefinition {
  return defineTool({ ...definition(env), name: 'dd_grep', description: '正则搜正文。先用 view:files 或 count 缩小范围；完整查找不要用 locate。',
    parameters: grepParams,
    execute: (args, exec) => search(env, exec, 'grep', args) })
}
