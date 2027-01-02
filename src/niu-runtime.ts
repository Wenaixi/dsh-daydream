import { hash } from 'node:crypto'
import { access, constants, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, rmdir } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { extract } from 'tar'

// 官方版本化归档 SHA-256 和独立核对的解包树 SHA-256。
export const niuVersion = '1.5.10'
const pins = new Map([
  ['win32-x64', ['win-x64','90b141b1215ba9ed831f2728dd9ceb7c72fb815c8ef932afc8e8573dc08e2c74','f18b48be3309b1ac0a66a13be3befb4b7da90b8c283edc1275f989a0f0c1384a']],
  ['win32-arm64', ['win-arm64','6e10c9f456c6dc1dd4a1edc832147262d9e3cce9858e948f5b76280beaefe766','c2dc109aa7c1d9ef278931ae2e3717c3e7708ebe37fddd7128d7c2ab35674b2a']],
  ['linux-x64', ['linux-x86_64','f69194a180f05481b415c8406f80c775e6987f0440239f4479edecff733c32e1','9644178afe05158736b84231d2eba99f749309911228a25334ce22260c07c22b']],
  ['linux-arm64', ['linux-aarch64','f16b2e43e8b8fb5b0c6574cfc7137e6f95286fd5f24ed2089362fac02c40f0bc','673c0ca533cc7d0c18c50c172bfc1c5f1527e33b4ae8734a1848e54d641953d7']],
  ['darwin-x64', ['macos-x86_64','a64dd2d3f910c9695994a6b3be8c2d74c1b4b83f79f5d67b86590af266f911a8','cca831a12a3e8ecc396b1b514eb831978f8549ca6c3fb81ab292f5a3e387fe38']],
  ['darwin-arm64', ['macos-aarch64','88544a87022ec3c34304983270d30622d98cd96e130741b8abf92283f640dad3','f24fafab082947640ea598a3591b7a980cbb507f68f12b0f0c6cb8802cc545f2']],
])
export const targets = [...pins.keys()]

type Spec = { name: string; bin: string; digest: string; tree: string }

export function release(platform: string): Spec {
  const pin = pins.get(platform)
  if (!pin) throw Object.assign(Error('不支持的 Niubash 平台'),{code:'ENOTSUP'})
  const [suffix, digest, tree] = pin
  return { name: `niubash-v${niuVersion}-${suffix}`, bin: suffix.startsWith('win-') ? 'niu.exe' : 'niu', digest, tree }
}

async function verify(dir: string, spec: Spec) {
  const rows: string[] = []
  const files = new Map<bigint, { digest: string; links: bigint }>()
  async function visit(prefix: string) {
    for (const name of await readdir(join(dir, prefix))) {
      const path = prefix + name
      const file = join(dir, path)
      const info = await lstat(file, { bigint: true })
      if (info.isDirectory()) {
        rows.push(`${path} -\n`)
        await visit(path + '/')
      } else {
        if (!info.isFile()) throw new Error('不允许特殊文件或符号链接')
        const record = files.get(info.ino) ?? { digest: hash('sha256', await readFile(file)), links: info.nlink }
        files.set(info.ino, record)
        record.links--
        rows.push(`${path} ${record.digest}\n`)
      }
    }
  }
  await visit('')
  if ([...files.values()].some(f => f.links !== 0n)) throw new Error('存在外部硬链接')
  if (hash('sha256', rows.sort().join('')) !== spec.tree) throw Object.assign(Error('Niubash 文件树 SHA-256 不符'),{code:'EINTEGRITY'})
  await access(join(dir, 'LICENSE'))
  await access(join(dir, spec.bin), constants.X_OK)
}

export async function readArchive(archive: string, spec: Spec) {
  const info = await lstat(archive)
  if (!info.isFile() || info.size > 36_000_000 || relative(archive, await realpath(archive))) throw new Error('无效归档路径')
  const bytes = await readFile(archive)
  if (hash('sha256', bytes) !== spec.digest) throw Object.assign(Error('Niubash 归档 SHA-256 不符'),{code:'EINTEGRITY'})
  return bytes
}

export async function unpack(stage: string, bytes: Buffer, spec: Spec) {
  const regular = new Set<string>()
  let unsafe = false
  await pipeline(Readable.from([bytes]), extract({ cwd: stage, strict: true, preserveOwner: false,
    filter(path, entry) {
      const parts = path.replace(/\/$/, '').split('/')
      if (!('type' in entry) || parts[0] !== spec.name || parts.some(s => !/^[\w.+-]+$/.test(s) || s.endsWith('.')) ||
          !(entry.type === 'File' || entry.type === 'Directory' || (entry.type === 'Link' && regular.has(entry.linkpath ?? '')))) {
        unsafe = true
        return false
      }
      if (entry.type === 'File') regular.add(path)
      return true
    },
  }))
  if (unsafe) throw new Error('归档路径或链接越界')
  await verify(join(stage, spec.name), spec)
}

export async function prepare(cache: string, archive: string, spec: Spec) {
  const bytes = await readArchive(archive, spec)
  for (const path of [dirname(cache), cache]) {
    await mkdir(path, { mode: 0o700 }).catch(error => {
      if (error.code !== 'EEXIST') throw error
    })
    if (!(await lstat(path)).isDirectory() || relative(path, await realpath(path))) throw new Error('无效缓存路径')
  }
  const info = await lstat(cache)
  if (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077))) throw Object.assign(Error('引擎目录不私有'),{code:'EACCES'})
  const dir = join(cache, `${spec.name}-${spec.digest.slice(0,12)}`)
  const lock = dir + '.lock'
  for (let i = 0; ; i++) {
    try { await mkdir(lock); break } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || i >= 100) throw error
      await delay(50)
    }
  }
  try {
    const existing = await lstat(dir).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (existing && !existing.isDirectory()) throw new Error('无效版本目录')
    const bin = join(dir, spec.bin)
    if (existing) {
      try { await verify(dir, spec); return bin } catch { /* 仅从固定归档重建一次 */ }
    }
    const stage = await mkdtemp(join(cache, '.stage-'))
    const old = join(stage, 'old')
    let keep = false
    try {
      await unpack(stage, bytes, spec)
      if (existing) await rename(dir, old)
      try { await rename(join(stage, spec.name), dir) } catch (error) {
        if (existing) await rename(old, dir).catch(() => { keep = true })
        throw error
      }
      return bin
    } finally { if (!keep) await rm(stage, { recursive: true, force: true }) }
  } finally { await rmdir(lock) }
}
