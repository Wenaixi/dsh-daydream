import { useSyncExternalStore } from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult, TypertRemoteContribution, TypertDisposer } from '@deepseek-ai/dsh-typert-protocol'

type Sessions = { byId: Record<string, { retainedBy: { mainView?: number } }> }
export type UseSessions = (select: (state: Sessions) => string | undefined) => string | undefined
export function useCurrentSession(useSessions: UseSessions) {
  return useSessions(({ byId }) => Object.keys(byId).find(id => byId[id].retainedBy.mainView))
}

export type Client = Context & {
  locale: { getSnapshot(): { active: string }; subscribe(fn: () => void): () => void }
  remote: { $mount(contribution: TypertRemoteContribution): Promise<TypertDisposer> }
  slots: { register<P>(options: { name: string; key: string }, component: React.ComponentType<P>): () => void }
}
type Status = { status(id:string,signal:AbortSignal): Promise<RemoteResult<Record<string,unknown>>> }
const codec = (typeSymbol: string) => ({ mode: 'strict' as const, typeSymbol, create: () => ({ parse: (value: unknown) => value }) })
const remote: TypertRemoteContribution = {
  package: 'dsh-daydream',
  descriptors: [{
    id: 'dsh-daydream#daydream/status', service: 'daydream', namespace: 'daydream', method:'status',
    invocation: { kind: 'direct' }, cancellation: { parameter: 'signal' },
    parameters: [{name:'sessionId', wire:'sessionId', source:'json', codec:codec('string')}],
    result: codec('dsh-daydream/status#status'),
  }],
}
const mounts = new WeakMap<Context, { pending?: Promise<TypertDisposer> }>()

export async function readStatus(ctx: Context, id: string, signal: AbortSignal) {
  signal.throwIfAborted()
  const mount = mounts.get(ctx) ?? {}
  if (!mounts.has(ctx)) {
    mounts.set(ctx,mount)
    ctx.effect(() => async () => {
      mounts.delete(ctx)
      await mount.pending?.then(dispose => dispose(), () => {})
    })
  }
  mount.pending ??= (ctx as Client).remote.$mount(remote).catch(error => {
    mount.pending = undefined
    throw error
  })
  await mount.pending
  signal.throwIfAborted()
  const service = ctx.get('remote:daydream') as Status | undefined
  if (!service) throw new Error('会话状态服务未挂载')
  const result = await service.status(id,signal)
  if (!result.ok) throw new Error('会话状态不可用')
  return result.value
}

export function useCopy({ locale }: Client) {
  const zh = useSyncExternalStore(fn => locale.subscribe(fn), () => locale.getSnapshot().active).startsWith('zh')
  return (cn: string, en: string) => zh ? cn : en
}

export function observe<T>(read: (signal: AbortSignal) => Promise<T>, publish: (value: T | null) => void) {
  const controller = new AbortController()
  const { signal } = controller
  void read(signal).catch(() => null).then(value => { if (!signal.aborted) publish(value) })
  return () => controller.abort()
}
