import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readArchive, release, unpack } from '../src/niu-runtime.ts'

const platform = process.argv[2] ?? `${process.platform}-${process.arch}`
const spec = release(platform)
const file = `${spec.name}.tar.gz`
const stage = await mkdtemp('dist/niubash/.pack-')
try {
  const bytes = await readArchive(join('dist/niubash', file), spec)
  await unpack(stage, bytes, spec)
  if (platform === 'win32-x64' && process.argv[3] !== '--local') {
    throw new Error('GPL/LGPL 对应源码未配套，仅允许 --local 本地验收')
  }
  const output = join(stage, 'runtime')
  await mkdir(output)
  await writeFile(join(output, file), bytes, { flag: 'wx' })
  await rename(output, 'runtime')
  console.log(`${platform} ${file} ${spec.digest}`)
} finally {
  await rm(stage, { recursive: true, force: true })
}
