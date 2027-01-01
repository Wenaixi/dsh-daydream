import * as React from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type { RemoteResult, TypertRemoteContribution, TypertDisposer } from '@deepseek-ai/dsh-typert-protocol'
import type { Inspection } from '../report.ts'

export interface Job {
  id: string
  owner?: string
  label: string
  description?: string
  status: 'running' | 'stopping' | 'completed' | 'killed' | 'failed'
  startedAt: number
  finishedAt?: number
  output: { total: number; earliest: number }
}

export type Client = Context & {
  locale: { getSnapshot(): { active: string }; subscribe(fn: () => void): () => void }
  remote: {
    $mount(contribution: TypertRemoteContribution): Promise<TypertDisposer>
    daydream: {
      inspect(id: string, signal: AbortSignal): Promise<RemoteResult<Inspection>>
      recall(id: string, ref: string, callId: string, signal: AbortSignal): Promise<RemoteResult<string | null>>
    }
    job: {
      kill(request: {sessionId:string;jobId:string}): Promise<RemoteResult<{outcome:'requested'|'already-finished'}>>
      list(request: { sessionId: string }, signal: AbortSignal): AsyncIterable<{ jobs: Job[] }>
      follow(request: { sessionId: string; jobId: string; from: number }, signal: AbortSignal): AsyncIterable<
        { type: 'opened' | 'status' } | { type: 'output'; chunks: { at: number; text: string }[] }>
    }
  }
  slots: {
    inject(name: string, setup: () => () => void): () => void
    register<P>(options: { name: string; id?: string; key?: string }, component: React.ComponentType<P>): () => void
  }
}

const codec = (typeSymbol: string) => ({ mode: 'strict' as const, typeSymbol, create: () => ({ parse: (value: unknown) => value }) })
const remote: TypertRemoteContribution = {
  package: 'dsh-daydream',
  descriptors: ['inspect', 'recall'].map(method => ({
    id: `dsh-daydream#daydream/${method}`, service: 'daydream', namespace: 'daydream', method,
    invocation: { kind: 'direct' }, cancellation: { parameter: 'signal' },
    parameters: (method === 'inspect' ? ['sessionId'] : ['sessionId', 'ref', 'callId']).map(name => ({
      name, wire: name, source: 'json', codec: codec('string'),
    })),
    result: codec(`dsh-daydream/report#${method}`),
  })),
}
const mounts = new WeakMap<Context, { pending?: Promise<TypertDisposer> }>()

async function reports(ctx: Context, signal: AbortSignal) {
  signal.throwIfAborted()
  const mount = mounts.get(ctx) ?? {}
  if (!mounts.has(ctx)) {
    mounts.set(ctx, mount)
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
  const service = ctx.get('remote:daydream') as Client['remote']['daydream'] | undefined
  if (!service) throw new Error('会话报告服务未挂载')
  return service
}

export async function readReport(ctx: Context, id: string, signal: AbortSignal) {
  const result = await (await reports(ctx, signal)).inspect(id, signal)
  if (!result.ok) throw new Error('会话报告不可用')
  return result.value
}

export async function recall(ctx: Context, id: string, ref: string, callId: string, signal: AbortSignal) {
  const result = await (await reports(ctx, signal)).recall(id, ref, callId, signal)
  return result.ok ? result.value : null
}

export function useCopy({ locale }: Client) {
  const zh = React.useSyncExternalStore(fn => locale.subscribe(fn), () => locale.getSnapshot().active).startsWith('zh')
  return (cn: string, en: string) => zh ? cn : en
}

export function observe<T>(read: (signal: AbortSignal) => Promise<T>, publish: (value: T | null) => void) {
  const controller = new AbortController()
  const { signal } = controller
  void read(signal).catch(() => null).then(value => { if (!signal.aborted) publish(value) })
  return () => controller.abort()
}

export const textStyle: React.CSSProperties = {
  whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: '40vh', overflow: 'auto', margin: '6px 0',
}
