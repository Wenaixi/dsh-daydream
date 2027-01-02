import { hash } from 'node:crypto'
import { defineTool, ToolArgsError, type ToolRunContext } from '@deepseek-ai/dsh-tools'
import type {} from '@deepseek-ai/dsh-fs'
import type { ToolEnv } from './contracts.ts'

const file = { file_path: { type: 'string' }, offset: { type: 'integer' }, limit: { type: 'integer' } } as const
const windowArgs = { byteOffset: { type: 'integer' }, byteLimit: { type: 'integer' }, version:{type:'string',description:'Echo the version on byte continuation.'} } as const
const fields = { ...file, ...windowArgs, full: { type: 'boolean', description: 'Show unchanged text again.' }, ref: { type: 'string' }, files: {
  type: 'array', items: { type: 'object', additionalProperties: false, properties: file },
} } as const
const line = { type: 'object', additionalProperties: false, properties: {
  number: {type:'integer', required:true}, text: {type:'string', required:true},
} } as const
const schema = { type: 'object', additionalProperties: false, properties: {
  complete: {type:'boolean',required:true},
  files: {type:'array', required:true, items: {type:'object', additionalProperties:false, properties: {
    path: {type:'string',required:true}, lines: {type:'array',items:line,required:true},
    error: {type:'string'}, totalLines: {type:'integer'}, nextOffset: {type:'integer'},
    byteOffset: {type:'integer'}, nextByte: {type:'integer'}, version:{type:'string'}, clipped: {type:'boolean'},
  }}},
} } as const
type Request = { file_path?: string; offset?: number; limit?: number }
type Part = { path: string; lines: {number:number; text:string}[]; totalLines?:number; error?:string; nextOffset?:number; nextByte?:number; byteOffset?:number; version?:string; clipped?:boolean }

function invalid(message: string): never { throw new ToolArgsError([message]) }

function merge(files: Request[]) {
  if (!files.length || files.length > 16) invalid('Expected 1–16 file ranges')
  const ranges = files.map(({file_path, offset = 1, limit = 200}, order) => {
    if (!file_path?.trim() || file_path.length > 32768 || file_path.includes('\0')) invalid('Invalid file_path')
    if (offset < 1 || !Number.isSafeInteger(offset + limit) || limit < 1 || limit > 2000) invalid('Use a positive offset and 1–2000 lines')
    return { file_path, offset, limit, order }
  }).sort((a,b) => (a.file_path < b.file_path ? -1 : a.file_path > b.file_path ? 1 : a.offset - b.offset))
  const groups: typeof ranges = []
  for (const range of ranges) {
    const last = groups.at(-1)
    if (last && last.file_path === range.file_path && range.offset <= last.offset + last.limit && range.offset + range.limit - last.offset <= 2000) {
      last.limit = Math.max(last.limit, range.offset + range.limit - last.offset)
      last.order = Math.min(last.order, range.order)
    } else groups.push(range)
  }
  return groups.sort((a,b) => a.order - b.order)
}

function snapshot(text: string, path: string, offset: number, limit: number) {
  const lines = text.split(/\r?\n/)
  if (lines.at(-1) === '') lines.pop()
  return { path, totalLines: lines.length, lines: lines.slice(offset - 1, offset - 1 + limit).map((text,i) => ({ number: offset + i, text })) }
}

const marker = /\.\.\. \(line truncated to \d+ chars\)$/

function lineVersion(path:string, row:Part['lines'][number]) {
  return hash('sha256',JSON.stringify([path,row.number,row.text]))
}

// 只在原生读取已经批准、且请求的是同一真实路径时使用流。不能在截断说明上继续切片。
async function longLine(env:ToolEnv, exec:ToolRunContext, part:Part, expected?:string) {
  const fs = env.ctx.get('fs')
  if (!fs || !exec.agent || exec.host || env.ctx.get('agentPresets')?.serviceFor(exec.agent,'fs')) invalid('No equivalent file provider for this byte range')
  const {signal} = exec
  const target = await fs.resolve(part.path,{signal})
  const info = await fs.stat(target,signal)
  if (!info || info.type !== 'file' || fs.processPath(target) !== part.path) invalid('File changed; read again')
  const version = hash('sha256',JSON.stringify([target.targetKey,info.version]))
  if (expected && version !== expected) invalid('File changed; read again')
  const row = part.lines[0]
  let index = 1, text = ''
  for await (const chunk of await fs.streamText(target,signal)) {
    signal.throwIfAborted()
    let start = 0
    while (index < row.number) {
      const lf = chunk.indexOf('\n',start)
      if (lf < 0) break
      start = lf+1
      index++
    }
    if (index !== row.number) continue
    const end = chunk.indexOf('\n',start)
    text += chunk.slice(start,end < 0 ? undefined : end)
    if (text.length > 8*1024*1024) invalid('Line exceeds 8 Mi characters')
    if (end >= 0) break
  }
  if (!text.startsWith(row.text.replace(marker,'')) || (await fs.stat(target,signal))?.version !== info.version || !env.allowed('read',exec)) invalid('File changed; read again')
  row.text = text.replace(/\r$/,'')
  part.version = version
  delete part.clipped
}

function cut(text: string, start: number, size: number) {
  const data = Buffer.from(text)
  if (start > data.length || (data[start] & 192) === 128) invalid('byteOffset must be a UTF-8 character boundary within the line')
  let end = Math.min(start + size, data.length)
  while (end > start && (data[end] & 192) === 128) --end
  if (end === start && start < data.length) invalid('Increase byteLimit to fit one character')
  return { text: data.toString('utf8', start, end), end, more: end < data.length }
}

export function readTool(env: ToolEnv) {
  return defineTool({
    name: 'dd_read', host: 'bound', parameters: fields, isConcurrencySafe: () => true,
    description: 'Read UTF-8 by file_path, batch 1–16 independent ranges in files, or replay output by ref. Lines start at 1 (default 200); byteOffset is 0-based on one line.',
    output: { schema,
      render: (_, value) => [{type:'text', text:value.files.map(f => [
        `${f.path}${f.totalLines === undefined ? '' : ` (${f.totalLines} lines)`}`,
        ...f.lines.map(l => `${l.number}|${l.text}`),
        f.error && `Error: ${f.error}`, f.clipped && 'Incomplete: source clipped by host',
        f.nextByte !== undefined && `Next byteOffset: ${f.nextByte} on line ${f.lines.at(-1)?.number}${f.version ? ` version: ${f.version}` : ''}`,
        f.nextOffset && `Next offset: ${f.nextOffset}`,
      ].filter(Boolean).join('\n')).join('\n')}],
      presentationMeta: (_, value) => ({files:value.files.map(f => ({path:f.path, line:f.lines[0]?.number ?? 1})),complete:value.complete}),
    },
    async execute(args, exec) {
      exec.signal.throwIfAborted()
      if (Object.keys(args).some(k => !Object.hasOwn(fields,k))) invalid('Unknown read field')
      if ([args.files,args.file_path,args.ref].filter(x => x !== undefined).length !== 1) invalid('Use exactly one of files, file_path, ref')
      const bytes = args.byteOffset !== undefined || args.byteLimit !== undefined
      if (args.version !== undefined && (!bytes || args.ref || !/^[a-f0-9]{64}$/.test(args.version))) invalid('Invalid byte continuation version')
      if (args.files && (args.offset !== undefined || args.limit !== undefined || bytes)) invalid('Put ranges inside files')
      const byteOffset = args.byteOffset ?? 0
      const byteLimit = args.byteLimit ?? 2048
      if (bytes && (byteOffset < 0 || !Number.isSafeInteger(byteOffset) || byteLimit < 1 || byteLimit > 65536 || (args.limit ?? 1) !== 1)) invalid('Use byte windows for one line only')
      const ranges = merge(args.files ?? [{ file_path: args.file_path ?? args.ref, offset:args.offset, limit:bytes ? 1 : args.limit }])
      const saved = args.ref === undefined ? undefined : await env.load(exec,args.ref)
      if (args.ref !== undefined && saved === undefined) invalid('Result expired or unavailable for this session')
      const files: Part[] = []
      let remaining = Math.min(env.options.budget,env.options.readLimit)
      const width = env.options.parallel
      for (let i=0; i<ranges.length; i+=width) {
        exec.signal.throwIfAborted()
        const batch = ranges.slice(i,i+width)
        const parts = await Promise.all(batch.map(async ({file_path,offset,limit}): Promise<Part> => {
          if (remaining < 32) return {path:file_path,lines:[],nextOffset:offset}
          try {
            const raw = saved !== undefined ? snapshot(saved,file_path,offset,limit) : await env.invoke({file_path,offset,limit},exec) as Part
            if (!Array.isArray(raw?.lines) || !Number.isSafeInteger(raw.totalLines)) throw Error('Unexpected read result')
            const part: Part = {path:raw.path,totalLines:raw.totalLines,lines:raw.lines.map(l => ({...l}))}
            const end = part.lines.at(-1)?.number ?? offset - 1
            if (end < raw.totalLines!) part.nextOffset = end + 1
            if (saved === undefined && part.lines.some(l => marker.test(l.text))) part.clipped = true
            if (bytes && saved === undefined && part.clipped) await longLine(env,exec,part,args.version)
            else if (args.version) {
              const row = part.lines[0]
              if (!row || lineVersion(part.path,row) !== args.version) invalid('File changed; read again')
              part.version = args.version
            }
            return part
          } catch (error) {
            return {path:file_path, lines:[], error:(error instanceof Error ? error.message : String(error)).slice(0,512)}
          }
        }))
        exec.signal.throwIfAborted()
        for (const part of parts) {
          files.push(part)
          remaining -= part.path.length + 24 + (part.error?.length ?? 0)
          for (const [index,l] of part.lines.entries()) {
            if (remaining < 16) { part.lines.length = index; part.nextOffset = l.number; break }
            if (bytes || l.text.length > remaining - 12) {
              const slice = cut(l.text,byteOffset,Math.min(bytes ? byteLimit : remaining,remaining-12))
              if (slice.more && saved === undefined && !part.version && !marker.test(l.text)) part.version = lineVersion(part.path,l)
              l.text = slice.text
              part.byteOffset = byteOffset
              if (slice.more) {
                part.nextByte = slice.end
                if (part.lines.length > index+1) part.nextOffset = l.number+1
                part.lines.length = index+1
              }
            }
            remaining -= l.text.length + 10
          }
        }
      }
      return {files,complete:files.every(f => !f.error && !f.clipped && !f.nextByte && !f.nextOffset)}
    },
  })
}
