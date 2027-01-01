import type { Context } from '@deepseek-ai/cordis'
import { installInspector } from './inspector.tsx'
import { installSettings } from './settings.tsx'

export const inject = ['slots', 'locale', 'remote']
export function apply(ctx: Context) {
  installInspector(ctx)
  installSettings(ctx)
}
export default { inject, apply }
