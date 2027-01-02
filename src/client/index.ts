import type { Context } from '@deepseek-ai/cordis'
import { installSettings } from './settings.tsx'

export const inject = ['slots', 'locale', 'remote']
export function apply(ctx: Context) {
  installSettings(ctx)
}
export default { inject, apply }
