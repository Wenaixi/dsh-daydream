import type { Options } from './options.ts'
import { niuVersion } from './niu-runtime.ts'

export type EngineStatus = { state:'pending'|'ready'|'unavailable'; backend:string; version?:string; reason?:string }

export function engineReason(error: unknown) {
  switch ((error as NodeJS.ErrnoException | null)?.code) {
    case 'ENOENT': case 'MODULE_NOT_FOUND': return 'missing'
    case 'EPERM': case 'EACCES': case 'EROFS': return 'permission'
    case 'EEXIST': case 'EBUSY': return 'locked'
    case 'ENOTSUP': return 'unsupported'
    case 'EINTEGRITY': return 'integrity'
    default: return 'failed'
  }
}

export function engineSelection(windows: boolean, prepare: () => Promise<string | undefined>,
  publish: (engine: string | undefined, status: EngineStatus) => void, signal?:AbortSignal) {
  let selected: boolean | undefined
  let verified: string | undefined
  let revision = 0
  return async (choice: Options['shell']) => {
    const niu = choice !== 'system'
    if (selected === niu || signal?.aborted) return
    selected = niu
    const epoch = ++revision
    if (!niu) return publish(windows ? undefined : 'system', {state:'ready',backend:windows?'pwsh':'bash'})
    let reason = 'missing'
    if (!verified) {
      publish(undefined,{state:'pending',backend:'niubash'})
      try { verified = await prepare() } catch (error) { reason = engineReason(error) }
    }
    if (epoch !== revision || signal?.aborted) return
    if (verified) publish(verified,{state:'ready',backend:'niubash',version:niuVersion})
    else {
      selected = undefined
      publish(undefined,{state:'unavailable',backend:'niubash',reason})
    }
  }
}
