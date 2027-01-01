import { hash } from 'node:crypto'
import { access, constants, lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { GLOB_VCS_EXCLUDES, SEARCH_GRACE_MS } from '@deepseek-ai/dsh-tool-fs-search'
import type { ToolRunContext } from '@deepseek-ai/dsh-tools'
import type { ToolEnv } from './contracts.ts'
import type { Match, Result } from './search.ts'

declare const __DD_SEARCH__: null | { name:string; platform:string; arch:string; sha256:string }

// 只解析当前安装包中的构建产物，不接受来自工作区、模型或 PATH 的引擎路径。
export async function bundledSearch() {
  const pin = typeof __DD_SEARCH__ === 'undefined' ? null : __DD_SEARCH__
  if (!pin || pin.platform !== process.platform || pin.arch !== process.arch) return
  const file = fileURLToPath(new URL(`./${pin.name}`, import.meta.url))
  const info = await lstat(file)
  if (!info.isFile() || info.size > 32 * 1024 * 1024 || relative(file,await realpath(file))) throw Error('搜索引擎路径异常')
  await access(file, constants.X_OK)
  if (hash('sha256',await readFile(file)) !== pin.sha256) throw Error('搜索引擎校验失败')
  return file
}

export type SearchRequest = {
  tool: 'glob' | 'grep'; root:string; filters:string[]; scope:string; view:string; sort?:string
  pattern?:string; literal?:boolean; caseSensitive?:boolean; context:number; stopAfter:number
}

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('搜索引擎返回了无效数据')
}
function count(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) >= 0
}
function pathOf(path:unknown, root:string) {
  check(typeof path === 'string' && !!path && !path.includes('\0') && !isAbsolute(path))
  if (process.platform === 'win32') check(!/[\\:]/.test(path))
  check(root === '.' || path === root || path.startsWith(root+'/'))
  check(!path.split('/').some(p=> !p || p === '.' || p === '..' || GLOB_VCS_EXCLUDES.includes(p.toLowerCase())))
  return path
}

// 紧凑协议只在进程边界使用。返回给模型、PTC 和历史分页的仍是同一份结构。
export function decodeSearch(text:string, {root,scope,view,context}: SearchRequest): Result {
  const data = JSON.parse(text)
  check(data?.v === 1)
  if (typeof data.error === 'string') throw Error(`dd-search: ${data.error.slice(0,256)}`)
  check(typeof data.complete === 'boolean')
  const total = data.complete ? data.total : data.atLeast
  check(count(total) && (data.complete || typeof data.reason === 'string'))
  const result: Result = {scope,view,complete:data.complete,...(data.complete ? {total} : {atLeast:total,reason:data.reason.slice(0,512)})}
  if (view === 'files') {
    check(Array.isArray(data.paths) && data.paths.length === total)
    result.paths = data.paths.map((p:unknown)=>pathOf(p,root))
  } else if (view === 'count') {
    check(Array.isArray(data.counts))
    result.counts = []
    let sum=0
    for (const row of data.counts) {
      check(count(row?.count) && row.count > 0)
      result.counts.push({path:pathOf(row.path,root),count:row.count})
      sum+=row.count
    }
    check(total===sum)
  } else {
    check(Array.isArray(data.groups))
    const matches:Match[]=[]
    let hits=0
    for (const group of data.groups) {
      const path = pathOf(group?.path,root)
      check(Array.isArray(group.rows))
      let previous=0
      for (const row of group.rows) {
        check(count(row?.line) && row.line>previous && typeof row.text === 'string' && row.text.length<=512)
        const match:Match = {path,line:row.line,text:row.text}
        previous=row.line
        if (row.byteOffset === undefined) {
          check(view === 'content' && context>0)
          match.context=true
        } else {
          check(count(row.byteOffset))
          match.byteOffset=row.byteOffset
          hits++
        }
        if (row.windowStart !== undefined) {
          check(count(row.windowStart))
          match.truncated=true
          match.windowStart=row.windowStart
        }
        matches.push(match)
      }
    }
    check(total===hits)
    result.matches=matches
  }
  return result
}

export async function runSearch(env:ToolEnv, exec:ToolRunContext, binary:string, cwd:string, query:SearchRequest) {
  const data = JSON.stringify({v:1,...query})
  if (Buffer.byteLength(data)>96*1024) throw Error('请缩小查询参数')
  exec.signal.throwIfAborted()
  const pending = env.searchWorkers?.query(exec,cwd,data)
  if (pending) {
    const text = await pending
    exec.signal.throwIfAborted()
    if (!env.allowed(query.tool,exec)) throw Error('搜索权限已撤销')
    return decodeSearch(text,query)
  }
  const child = env.ctx.subprocess.spawn({cwd,argv:[binary],signal:exec.signal,graceMs:SEARCH_GRACE_MS,
    stdio:{stdin:{data},stdout:{maxBytes:16*1024*1024},stderr:{maxBytes:4096}}})
  const status = await child.done
  exec.signal.throwIfAborted()
  if (!env.allowed(query.tool,exec)) throw Error('搜索权限已撤销')
  if (status.signal || status.exitCode !== 0) throw Error(`dd-search 中止：${status.signal ?? status.exitCode}`)
  const output = child.collected.stdout?.readFrom(0)
  if (!output || output.lossy) throw Error('搜索引擎响应缺失或被截断，请缩小范围')
  return decodeSearch(output.text,query)
}
