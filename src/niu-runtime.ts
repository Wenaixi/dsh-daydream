import { hash } from 'node:crypto'
import { access, constants, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, rmdir } from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { extract } from 'tar'

// 官方 v1.5.8 归档 SHA-256 和独立核对的解包树 SHA-256。
const pins = new Map([
  ['win32-x64', ['win-x64', '256bd2f3a3f2ce9c6abfd2fa85f099ec02ac3bc17cfa4bc2ad7a0c50cedbac61', '9257e2e46f4047fb9e618bb79e8066d195215920fff0ae90858b76d61a8cf70f']],
  ['win32-arm64', ['win-arm64', 'c6cb6dc7eaffb7cfed35116b940387dd956b22f1f7e9f99206493ce5dfb07531', 'fe14881c19233ae7f645d07fec5cbc2cd7ac1e441bf5f57c59fd631623f8233f']],
  ['linux-x64', ['linux-x86_64', 'd207b7c342011929c0a58736779b851ab431e125ca91ac0736a14aaafd1d1cfd', '5741634a3e023d92d003304142e4a44f6a7e11b7f20441c64134cc4042405fb9']],
  ['linux-arm64', ['linux-aarch64', '80b1c00102c0c3b44055b9c2b496fc110f46bbc286690babd324d75af4ce3f93', '1fcf011a7d73389c8971528dd72a42b7981b22c22ef999ef858f94406c7a5660']],
  ['darwin-x64', ['macos-x86_64', '884a519680964ffe51fcfdcc99688634930a36d766686a9c4559b487c7be4b10', '4ea14fca0d002b096afa09310ba1373fba26eddb6be31d88d2b65c513dbdc41c']],
  ['darwin-arm64', ['macos-aarch64', '7477c17aa4458a998c9de7a2979894d0eca897ade94ff0c6c9b3e7266b7e0232', 'b31cd7d6caf662bf655f96b20578f50bd8693619b3b4add8f74f35e2b4779e11']],
])

type Spec = { name: string; bin: string; digest: string; tree: string }

export function release(platform: string): Spec {
  const pin = pins.get(platform)
  if (!pin) throw new Error('不支持的 Niubash 平台')
  const [suffix, digest, tree] = pin
  return { name: `niubash-v1.5.8-${suffix}`, bin: suffix.startsWith('win-') ? 'niu.exe' : 'niu', digest, tree }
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
  if (hash('sha256', rows.sort().join('')) !== spec.tree) throw new Error('Niubash 文件树 SHA-256 不符')
  await access(join(dir, 'LICENSE'))
  await access(join(dir, spec.bin), constants.X_OK)
}

export async function readArchive(archive: string, spec: Spec) {
  const info = await lstat(archive)
  if (!info.isFile() || info.size > 36_000_000 || relative(archive, await realpath(archive))) throw new Error('无效归档路径')
  const bytes = await readFile(archive)
  if (hash('sha256', bytes) !== spec.digest) throw new Error('Niubash 归档 SHA-256 不符')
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
  if (process.getuid && (info.uid !== process.getuid() || (info.mode & 0o077))) throw new Error('引擎目录不私有')
  const dir = join(cache, spec.name)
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
    try {
      await unpack(stage, bytes, spec)
      if (existing) await rename(dir, join(stage, 'old'))
      await rename(join(stage, spec.name), dir)
      return bin
    } finally { await rm(stage, { recursive: true, force: true }) }
  } finally { await rmdir(lock) }
}
