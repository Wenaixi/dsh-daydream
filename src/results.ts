import { randomUUID } from 'node:crypto'
import type { Options } from './options.ts'

type Owner = { session: object }
type Origin = { callId:string; authorize:()=>Promise<boolean> }
type Entry = { owner: Owner; session: object; text: string; bytes: number; expires: number; valid: () => boolean; kind: string; origin?:Origin }

export class ResultStore {
  private entries = new Map<string, Entry>()
  private bytes = 0
  private now: () => number
  constructor(now = Date.now) { this.now = now }

  save(owner: Owner, text: string, opts: Options, valid: () => boolean, kind = 'text', origin?:Origin, cursor?:string) {
    const limit = opts.cacheMiB * 1024 * 1024
    const bytes = Buffer.byteLength(text)
    if (!bytes || bytes > limit || !opts.cacheHours || !valid()) return
    const now = this.now()
    const previous = cursor ? this.entries.get(cursor) : undefined
    if (cursor && (!previous?.origin || previous.owner !== owner || previous.session !== owner.session ||
        previous.kind !== kind || !previous.valid() || previous.expires <= now)) return
    for (const [ref, entry] of this.entries) {
      if (entry.expires <= now || this.bytes + bytes > limit || this.entries.size >= 512) this.drop(ref, entry)
    }
    const ref = `dd:${randomUUID()}`
    this.entries.set(ref, {owner, session: owner.session, text, bytes, valid, kind,
      origin: previous?.origin ?? origin, expires: previous?.expires ?? now + opts.cacheHours * 3600000})
    this.bytes += bytes
    return ref
  }

  async authorized(owner:Owner, ref:string, kind:string, callId?:string) {
    const origin = this.entries.get(ref)?.origin
    if (!origin || (callId !== undefined && origin.callId !== callId) || this.load(owner,ref,kind) === undefined) return
    if (!await origin.authorize()) return
    return this.load(owner,ref,kind)
  }

  load(owner: Owner, ref: string, kind = 'text') {
    const entry = this.entries.get(ref)
    if (!entry || entry.kind !== kind || owner !== entry.owner || owner.session !== entry.session) return
    if (this.now() >= entry.expires || !entry.valid()) {
      this.drop(ref, entry)
      return
    }
    return entry.text
  }

  release(owner?: Owner) {
    for (const [ref, entry] of this.entries) if (!owner || entry.owner === owner) this.drop(ref, entry)
  }

  private drop(ref: string, entry: Entry) {
    this.bytes -= entry.bytes
    this.entries.delete(ref)
  }
}
