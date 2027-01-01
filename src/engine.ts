import type { Options } from './options.ts'

export function engineSelection(windows: boolean, prepare: () => Promise<string | undefined>,
  publish: (engine: string | undefined) => void) {
  let selected: boolean | undefined
  let verified: string | undefined
  let revision = 0
  return async (choice: Options['shell']) => {
    const niu = choice === 'niubash' || (choice === 'auto' && windows)
    if (selected === niu) return
    selected = niu
    const epoch = ++revision
    if (!niu) return publish(windows ? undefined : 'system')
    if (!verified) {
      publish(undefined)
      verified = await prepare()
    }
    if (epoch !== revision) return
    if (verified) publish(verified)
    else selected = undefined
  }
}
