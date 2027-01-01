const priority = ['prefer', 'yield', 'off'] as const
export const choices = {
  read: priority, glob: priority, grep: priority, bash: priority,
  detail: ['balanced', 'brief', 'full'], scope: ['project', 'all'],
  shell: ['auto', 'niubash', 'system'], plan: ['assess', 'native', 'light'],
} as const

// 顺序为默认、最小、最大。比例和前台等待的 0 表示沿用宿主。
export const ranges = {
  context: [2, 0, 10], globLimit: [50, 10, 200], grepLimit: [40, 10, 200],
  parallel: [4, 1, 8], readLimit: [65536, 1024, 65536], waitMs: [0, 0, 600000],
  cacheMiB: [64, 0, 256], cacheHours: [24, 0, 24], ratio: [0, 0, 95],
  retainTokens: [0, 0, 500000],
} as const

export type Capability = 'read' | 'glob' | 'grep' | 'bash'
type Values = { [K in keyof typeof choices]: typeof choices[K][number] }
  & Record<keyof typeof ranges, number>
export type Options = Values & { budget: number }
export type Preferences = { defaults?: Partial<Values>; modes?: Record<string, Partial<Values>> }
export const modeKeys: readonly (keyof Values)[] = [
  'read', 'glob', 'grep', 'bash', 'detail', 'plan', 'ratio', 'retainTokens',
]

function own(raw: unknown, key: string): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Object.hasOwn(raw, key)) return
  return (raw as Record<string, unknown>)[key]
}

export function options(raw: unknown, preset?: string): Options {
  const defaults = own(raw, 'defaults')
  const override = preset && !['__proto__', 'constructor', 'prototype'].includes(preset)
    ? own(own(raw, 'modes'), preset) : undefined
  const values: Record<string, string | number> = {}
  for (const [key, list] of Object.entries(choices)) values[key] = list[0]
  for (const [key, [value]] of Object.entries(ranges)) values[key] = value
  for (const layer of [defaults, override]) {
    if (!layer) continue
    for (const key of Object.keys(values) as (keyof Values)[]) {
      if (layer === override && !modeKeys.includes(key)) continue
      const value = own(layer, key)
      if (Object.hasOwn(choices, key)) {
        const list: readonly string[] = choices[key as keyof typeof choices]
        if (typeof value === 'string' && list.includes(value)) values[key] = value
      } else {
        const [, min, max] = ranges[key as keyof typeof ranges]
        if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) continue
        if (key === 'ratio' && value !== 0 && value < 10) continue
        values[key] = value
      }
    }
  }
  values.budget = values.detail === 'brief' ? 4096 : values.detail === 'full' ? 16384 : 8192
  return values as Options
}
