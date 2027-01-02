import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { payloadRoot } from './payload.ts'
import { prepare, release } from './niu-runtime.ts'

const pending = new Map<string,Promise<string | undefined>>()

async function resolveEngine(home:string) {
  if (!isAbsolute(home)) throw Object.assign(Error('需要绝对缓存路径'),{code:'EACCES'})
  const cache = join(await realpath(home), 'dsh-daydream', 'runtime')
  const rel = relative(await realpath(process.cwd()), cache)
  if (!isAbsolute(rel) && !rel.startsWith('..' + sep)) throw Object.assign(Error('缓存不得位于工作目录内'),{code:'EACCES'})
  const spec = release(`${process.platform}-${process.arch}`)
  const archive = join(payloadRoot(), `${spec.name}.tar.gz`)
  return prepare(cache, archive, spec)
}

export function resolveNiubash(): Promise<string | undefined> {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  const active = pending.get(home)
  if (active) return active
  const task = resolveEngine(home).catch(error => {
    if (error.code !== 'ENOENT' && error.code !== 'MODULE_NOT_FOUND') throw error
    return undefined
  }).finally(() => { pending.delete(home) })
  pending.set(home,task)
  return task
}
