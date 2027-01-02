import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { hash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import { create, extract } from 'tar'
import manifest from '../package.json' with {type:'json'}

const targets=['win32-x64','win32-arm64','linux-x64','linux-arm64','darwin-x64','darwin-arm64']
const main=`dsh-daydream-${manifest.version}`
const files=[`${main}.tgz`,...targets.flatMap(target=>[
  `wenaixi-dsh-daydream-${target}-${manifest.version}.tgz`,`${main}-${target}.tgz`,
]),'niubash-1.5.10-win32-x64-sources.tar']

for(const [label,archives,reason] of [
  ['缺少一个平台包',files.filter(file=>!file.startsWith('wenaixi-dsh-daydream-darwin-arm64-')),/归档清单/],
  ['夹带旧合包',[...files,'dsh-daydream-universal.tgz'],/归档清单/],
  ['归档字节被替换',files,/SHA256 不匹配/],
  ['改名但仍含三平台程序的主包',files,/主包文件/],
] as const) test(`冷装前拒绝${label}`,async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dd-sums-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for(const file of archives) writeFileSync(join(dir,file),file)
  if(label==='改名但仍含三平台程序的主包') {
    mkdirSync(join(dir,'lib'))
    const binaries=['lib/linux-x64','lib/win32-x64','lib/darwin-arm64']
    for(const path of binaries) writeFileSync(join(dir,path),'old')
    writeFileSync(join(dir,'package.json'),JSON.stringify({name:manifest.name,version:manifest.version}))
    await create({cwd:dir,file:join(dir,files[0]),prefix:'package',gzip:true},['package.json',...binaries])
  }
  writeFileSync(join(dir,'SHA256SUMS'),archives.map(file=>`${hash('sha256',readFileSync(join(dir,file)))}  ${file}\n`).join(''))
  if(label==='归档字节被替换') writeFileSync(join(dir,files[0]),'x'+files[0].slice(1))
  const result=spawnSync(process.execPath,['scripts/check-install.mjs',`${process.platform}-${process.arch}`,dir],{encoding:'utf8'})
  assert.equal(result.status,1,result.stderr)
  assert.match(result.stderr,reason)
})

const releaseDir=process.env.DD_RELEASE_DIR
if(releaseDir) test('重算摘要也拒绝 Windows ARM64 声明漂移及同名 x64 搜索程序',async t=>{
  const dir=mkdtempSync(join(tmpdir(),'dd-arch-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  for(const file of files) copyFileSync(join(releaseDir,file),join(dir,file))
  const binary='package/payload/dd-search.exe'
  await extract({cwd:dir,file:join(dir,`${main}-win32-x64.tgz`),strict:true},[binary])
  const x64=readFileSync(join(dir,binary))
  assert.equal(x64.readUInt16LE(x64.readUInt32LE(60)+4),0x8664)
  const offline=`${main}-win32-arm64.tgz`
  const platform=`wenaixi-dsh-daydream-win32-arm64-${manifest.version}.tgz`
  async function replace(file:string,key?:string) {
    const cwd=mkdtempSync(join(dir,'arm-'))
    await extract({cwd,file:join(releaseDir!,file),strict:true})
    const pkg=JSON.parse(readFileSync(join(cwd,'package/package.json'),'utf8'))
    assert.deepEqual(pkg.cpu,['arm64'])
    if(key) {
      delete pkg[key]
      writeFileSync(join(cwd,'package/package.json'),JSON.stringify(pkg))
    } else writeFileSync(join(cwd,binary),x64)
    await create({cwd,file:join(dir,file),gzip:true},['package/package.json',...pkg.files.map(path=>`package/${path}`)])
  }
  function reject(reason:RegExp) {
    writeFileSync(join(dir,'SHA256SUMS'),files.map(f=>`${hash('sha256',readFileSync(join(dir,f)))}  ${f}\n`).join(''))
    const result=spawnSync(process.execPath,['scripts/check-install.mjs',`${process.platform}-${process.arch}`,dir],{
      encoding:'utf8',env:{...process.env,RUNNER_ENVIRONMENT:'archive-only'},
    })
    assert.equal(result.status,1,result.stderr)
    assert.match(result.stderr,reason)
  }
  for(const key of ['main','exports','peerDependencies','dsh']) await t.test(`离线包缺少 ${key}`,async()=>{
    await replace(offline,key)
    reject(new RegExp(`声明不符：${key}`))
  })
  await replace(offline)
  const wrongArch=/AssertionError \[ERR_ASSERTION\]: win32-arm64[\s\S]*at checkBinary\b/
  await t.test('离线包错架构',()=>reject(wrongArch))
  await replace(platform)
  await t.test('双渠道同时错架构',()=>reject(wrongArch))
})

if(process.env.DD_INSTALLED_SEARCH) test('已装包客户端从实装路径加载工厂',()=>{
  const entry=pathToFileURL(process.env.DD_TEST_BUNDLE!)
  let loaded
  const window={__ModuleLoader__:{load(spec){loaded=spec}}}
  runInNewContext(readFileSync(new URL('./client.js',entry),'utf8'),{window})
  assert.equal(loaded.id,manifest.name)
  const client=loaded.factory(createRequire(entry))
  assert.equal(typeof client.default.apply,'function')
})

if(process.env.DD_INSTALLED_SEARCH) test('已装包搜索只启动当前平台的 dd-search',async t=>{
  const {fixture}=await import('./host-fixture.ts')
  const {LocalSubprocessRuntime}=await import('@deepseek-ai/dsh-subprocess-local')
  const search=await import('@deepseek-ai/dsh-tool-fs-search')
  const plugin=(await import(pathToFileURL(process.env.DD_TEST_BUNDLE!).href)).default
  const {ctx,preset,call}=await fixture(t)
  const starts:string[]=[]
  class Observed extends LocalSubprocessRuntime {
    spawn(spec){starts.push(realpathSync(spec.argv[0]));return super.spawn(spec)}
  }
  await ctx.plugin(Observed).await()
  await preset.ctx.plugin(search,{sampleOverCapGlobResults:false}).await()
  await ctx.plugin(plugin,{defaults:{},modes:{}}).await()
  const grep=await call('dd_grep',{pattern:'第二行',context:0})
  assert.equal(grep.isError,false,JSON.stringify(grep.error))
  assert.equal(grep.value.complete,true)
  assert.deepEqual(grep.value.matches.map(m=>[m.path,m.line,m.text]),[['中文 sample.txt',2,'第二行']])
  const glob=await call('dd_glob',{pattern:'*.txt'})
  assert.equal(glob.isError,false,JSON.stringify(glob.error))
  assert.equal(glob.value.complete,true)
  assert.deepEqual(glob.value.paths,['中文 sample.txt'])
  assert.deepEqual(starts,[realpathSync(process.env.DD_INSTALLED_SEARCH!)])
})
