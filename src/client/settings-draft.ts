import type { ConfigForm, ConfigFormSnapshot, SettingsDescribeFace, SettingsMirrorSnapshot } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { SettingsPathOpView } from '@deepseek-ai/dsh-settings/types'
import { choices, modeKeys, options, ranges, type Preferences } from '../options.ts'

export type Field = keyof typeof ranges | keyof typeof choices
type Layer = NonNullable<Preferences['defaults']>
type Runtime = { preset?: string; contextWindow?: number; nativeThresholdTokens?: number }
export function triggerTokens(ratio: number, { contextWindow, nativeThresholdTokens }: Runtime) {
  if (!ratio) return nativeThresholdTokens
  if (!contextWindow) return
  return Math.min(Math.floor(contextWindow * ratio / 100), nativeThresholdTokens ?? Infinity)
}

export function edit(base: Preferences, mode: string, key: Field, value?: number | string): Preferences {
  const layer = { ...(mode ? base.modes?.[mode] : base.defaults), [key]: value }
  if (value === undefined) delete layer[key]
  if (!mode) return { ...base, defaults: layer }
  const modes = { ...base.modes, [mode]: layer }
  if (!Object.keys(layer).length) delete modes[mode]
  return { ...base, modes }
}

export function safeMode(id: string) {
  return !!id && !['__proto__', 'prototype', 'constructor'].includes(id)
}

type Issue = { mode: string; key: Field; reason: 'range' | 'threshold' }

export function issue(draft: Preferences, runtime: Runtime = {}): Issue | undefined {
  const defaults = options(draft)
  for (const [key, value] of Object.entries(draft.defaults ?? {})) {
    if (!(Object.hasOwn(choices, key) || Object.hasOwn(ranges, key)) || defaults[key as Field] !== value)
      return { mode: '', key: key as Field, reason: 'range' }
  }
  for (const [id, layer] of Object.entries(draft.modes ?? {})) {
    if (!safeMode(id)) return { mode: id, key: 'read', reason: 'range' }
    const resolved = options(draft, id)
    for (const [key, value] of Object.entries(layer)) {
      if (!modeKeys.includes(key as Field) || resolved[key as Field] !== value)
        return { mode: id, key: key as Field, reason: 'range' }
    }
  }
  const { ratio, retainTokens } = options(draft, runtime.preset)
  if (ratio && retainTokens && retainTokens >= (triggerTokens(ratio, runtime) ?? Infinity)) {
    const mode = runtime.preset && draft.modes?.[runtime.preset]?.retainTokens !== undefined ? runtime.preset : ''
    return { mode, key: 'retainTokens', reason: 'threshold' }
  }
}

export function valid(draft: Preferences, runtime?: Runtime) {
  return !issue(draft, runtime)
}

export function loadState(snapshot: ConfigFormSnapshot<Preferences>, mirror: SettingsMirrorSnapshot) {
  if (mirror.error !== null) return 'offline'
  if (!mirror.view) return 'loading'
  const row = mirror.view.namespaces.find(entry => entry.ns === 'dsh-daydream')
  if (!row) return 'unavailable'
  // RC2 解码失败也会推进版本，但表单仍保留上一次成功的值。
  const value = row.value as Preferences | undefined
  const record = (item: unknown) => !!item && typeof item === 'object' && !Array.isArray(item)
  if (snapshot.status !== 'ready' || snapshot.revision === undefined || snapshot.revision !== row.revision || !snapshot.value ||
    !value || !record(value.defaults) || !record(value.modes) || !Object.values(value.modes ?? {}).every(record) ||
    !valid(value) || changes(snapshot.value, value).length) return 'incomplete'
  return snapshot.writable && mirror.view.writable ? 'ready' : 'readonly'
}

function changedKeys(before: Layer = {}, after: Layer = {}) {
  return (Object.keys({ ...before, ...after }) as Field[]).filter(key => !Object.is(before[key], after[key]))
}

export function rebase(base: Preferences, draft: Preferences, latest: Preferences) {
  let result = latest
  for (const key of changedKeys(base.defaults, draft.defaults)) result = edit(result, '', key, draft.defaults?.[key])
  for (const id of Object.keys({ ...base.modes, ...draft.modes })) {
    for (const key of changedKeys(base.modes?.[id], draft.modes?.[id])) result = edit(result, id, key, draft.modes?.[id]?.[key])
  }
  return result
}

export function changes(base: Preferences, draft: Preferences) {
  const ops: SettingsPathOpView[] = []
  function compare(path: string[], before: Layer = {}, after: Layer = {}) {
    for (const key of changedKeys(before, after)) {
      const value = after[key]
      ops.push(value === undefined
        ? { op: 'unset', path: [...path, key] } : { op: 'set', path: [...path, key], value })
    }
  }
  compare(['defaults'], base.defaults, draft.defaults)
  for (const id of Object.keys({ ...base.modes, ...draft.modes })) {
    if (!Object.hasOwn(draft.modes ?? {}, id)) ops.push({ op: 'unset', path: ['modes', id] })
    else compare(['modes', id], base.modes?.[id], draft.modes?.[id])
  }
  return ops
}

export async function save(form: Pick<ConfigForm<Preferences>, 'mutate' | 'getSnapshot'>,
  base: Preferences, revision: number, draft: Preferences, runtime?: Runtime, mirror?: Pick<SettingsDescribeFace, 'getSnapshot'>) {
  if (!valid(draft, runtime)) return 'invalid'
  const ops = changes(base, draft)
  if (!ops.length) return 'unchanged'
  try {
    const current = form.getSnapshot()
    if (mirror && loadState(current, mirror.getSnapshot()) !== 'ready') return 'failed'
    if (current.status !== 'ready' || !current.writable || !current.value) return 'failed'
    if (current.revision !== revision || changes(base,current.value).length) return 'conflict'
    const accepted = await form.mutate(ops, revision)
    const latest = form.getSnapshot()
    if (!accepted) return latest.revision !== revision ? 'conflict' : 'failed'
    if (mirror && loadState(latest, mirror.getSnapshot()) !== 'ready') return 'mismatch'
    if (latest.status !== 'ready' || !latest.value || changes(latest.value, draft).length) return 'mismatch'
    return 'saved'
  } catch {
    return 'failed'
  }
}
