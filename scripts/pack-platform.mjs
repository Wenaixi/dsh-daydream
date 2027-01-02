import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { create, list } from 'tar'
import manifest from '../package.json' with {type:'json'}
import { niuVersion, release, targets } from '../src/niu-runtime.ts'
import { stageRuntime } from './pack-runtime.mjs'
import { checkBinary } from './verify-binary.mjs'
import { collectSources } from './windows-sources.mjs'

assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
const {scripts,devDependencies,...base}=manifest
const {name,version,repository}=base
const output='dist/release'
await mkdir(output)
const stage=await mkdtemp('dist/.stage-')
const dependency=target=>`@wenaixi/${name}-${target}`
const sha=bytes=>hash('sha256',bytes)

async function pack(file,metadata,files) {
  const cwd=await mkdtemp(join(stage,'package-'))
  const expected=new Map()
  const meta=Buffer.from(JSON.stringify({...metadata,files:Object.keys(files)},null,2)+'\n')
  await writeFile(join(cwd,'package.json'),meta)
  expected.set('package/package.json',sha(meta))
  for(const [key,source] of Object.entries(files)) {
    const path=join(cwd,key)
    await mkdir(dirname(path),{recursive:true})
    await copyFile(source,path)
    if(key.startsWith('payload/dd-search')) await chmod(path,0o755)
    expected.set(`package/${key}`,sha(await readFile(source)))
  }
  const archive=join(output,file)
  await create({cwd,file:archive,prefix:'package',gzip:true,noMtime:true,portable:true},['package.json',...Object.keys(files)])
  await list({file:archive,strict:true,onentry(entry){
    assert.equal(entry.type,'File')
    assert.ok(expected.has(entry.path),entry.path)
    if(entry.path.startsWith('package/payload/dd-search')) assert.ok(entry.mode & 0o111)
    const chunks=[]
    entry.on('data',chunk=>chunks.push(chunk))
    entry.on('end',()=>{
      assert.equal(sha(Buffer.concat(chunks)),expected.get(entry.path),entry.path)
      expected.delete(entry.path)
    })
  }})
  assert.equal(expected.size,0,file)
  console.log(file,sha(await readFile(archive)))
}

try {
  const common=Object.fromEntries(base.files.map(path=>[path,path]))
  const optionalDependencies=Object.fromEntries(targets.map(target=>[dependency(target),version]))
  await pack(`${name}-${version}.tgz`,{...base,optionalDependencies},common)
  await collectSources(`${output}/niubash-${niuVersion}-win32-x64-sources.tar`)
  for (const target of targets) {
    const [os,cpu]=target.split('-')
    const platform={os:[os],cpu:[cpu],...(os==='linux'?{libc:['glibc']}:{})}
    const exe=os==='win32'?'dd-search.exe':'dd-search'
    const binary=`dist/raw/${target}/${exe}`
    checkBinary(await readFile(binary),target)
    const niu=await stageRuntime(target,stage)
    assert.equal(sha(await readFile(join(stage,niu))),release(target).digest)
    const payload={ [`payload/${exe}`]:binary,[`payload/${niu}`]:join(stage,niu) }
    const notices={'LICENSE':'LICENSE','THIRD-PARTY-NOTICES.txt':'THIRD-PARTY-NOTICES.txt','README.md':'docs/niubash.md'}
    await pack(`wenaixi-${name}-${target}-${version}.tgz`,{name:dependency(target),version,repository,
      license:'SEE LICENSE IN THIRD-PARTY-NOTICES.txt',...platform},{...notices,...payload})
    await pack(`${name}-${version}-${target}.tgz`,{...base,...platform},{...common,...payload})
  }
} finally { await rm(stage,{recursive:true,force:true}) }
