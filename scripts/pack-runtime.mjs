import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { niuVersion, readArchive, release, unpack } from '../src/niu-runtime.ts'
import { checkBinary } from './verify-binary.mjs'

export async function download(url) {
  assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
  for(let attempt=1;;attempt++) {
    try {
      const response=await fetch(url,{signal:AbortSignal.timeout(90000)})
      if(!response.ok) {
        await response.body?.cancel()
        throw Error(`${url}: HTTP ${response.status}`)
      }
      return Buffer.from(await response.arrayBuffer())
    } catch(error) {
      if(attempt===3) throw error
    }
  }
}

export async function stageRuntime(target, output, fetchOfficial=true) {
  const spec=release(target)
  const file=`${spec.name}.tar.gz`
  const path=join('dist/niubash',file)
  await mkdir('dist/niubash',{recursive:true})
  if(fetchOfficial) {
    const base=`https://github.com/unixwin/niubash/releases/download/v${niuVersion}`
    const sums=await download(`${base}/SHA256SUMS`)
    assert.ok(sums.toString().split(/\r?\n/).includes(`${spec.digest}  ${file}`),file)
    await writeFile(path,await download(`${base}/${file}`),{flag:'wx'})
  }
  const bytes=await readArchive(path,spec)
  const stage=await mkdtemp('dist/niubash/.pack-')
  try {
    await unpack(stage,bytes,spec)
    const root=join(stage,spec.name)
    const files=await readdir(root,{recursive:true})
    for(const name of files) {
      if(name===spec.bin || /\.(exe|dll)$/i.test(name)) checkBinary(await readFile(join(root,name)),target)
    }
    if(target.startsWith('win32-')) {
      await access(join(root,'licenses/winuxcmd/LICENSE'))
      await access(join(root,'winuxcmd/usr/bin/winuxcmd.exe'))
      if(target==='win32-x64') {
        for(const component of ['niugit','gawk','fd','ripgrep','dll-closure']) {
          await access(join(root,`licenses/${component}/LICENSE`))
          await access(join(root,`licenses/${component}/PROVENANCE.md`))
        }
        for(const cmd of ['git','gawk','fd','rg']) await access(join(root,`winuxcmd/bin/${cmd}.exe`))
      }
    }
    await writeFile(join(output,file),bytes,{flag:'wx'})
    return file
  } finally { await rm(stage,{recursive:true,force:true}) }
}

if(import.meta.main) await stageRuntime(process.argv.slice(2).find(arg=>!arg.startsWith('-')) ?? `${process.platform}-${process.arch}`,'lib',process.argv.includes('--fetch'))
