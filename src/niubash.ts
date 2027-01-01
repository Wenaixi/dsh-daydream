import { realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { prepare, release } from './niu-runtime.ts'

let pending: Promise<string | undefined> | undefined

async function resolveEngine() {
  const home = process.env.DSH_HOME ?? join(homedir(), '.dsh')
  if (!isAbsolute(home)) return
  const cache = join(await realpath(home), 'dsh-daydream', 'runtime')
  const rel = relative(await realpath(process.cwd()), cache)
  if (!isAbsolute(rel) && !rel.startsWith('..' + sep)) return
  const spec = release(`${process.platform}-${process.arch}`)
  const archive = fileURLToPath(new URL(`../runtime/${spec.name}.tar.gz`, import.meta.url))
  return prepare(cache, archive, spec)
}

export function resolveNiubash(): Promise<string | undefined> {
  return pending ??= resolveEngine().catch(() => undefined).finally(() => { pending = undefined })
}
