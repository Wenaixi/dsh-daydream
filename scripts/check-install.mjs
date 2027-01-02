import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash, hash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { list } from 'tar'
import manifest from '../package.json' with {type:'json'}
import { niuVersion, release, targets } from '../src/niu-runtime.ts'
import { checkTarget } from '../src/payload.ts'
import { checkBinary } from './verify-binary.mjs'

const [target,directory]=process.argv.slice(2)
assert.equal(`${process.platform}-${process.arch}`,target)
assert.equal(new Set(targets).size,6)
assert.ok(directory && targets.includes(target),'需要受支持的目标和产物目录')
const dist=await realpath(directory)
const {name,version}=manifest
const main=`${name}-${version}.tgz`
const platform=t=>`@wenaixi/${name}-${t}`
const archive=t=>`wenaixi-${name}-${t}-${version}.tgz`
const offline=t=>`${name}-${version}-${t}.tgz`
const expected=[main,...targets.map(archive),...targets.map(offline),`niubash-${niuVersion}-win32-x64-sources.tar`].sort()
const lines=(await readFile(join(dist,'SHA256SUMS'),'utf8')).trimEnd().split(/\r?\n/)
const sums=new Map()
for(const line of lines) {
  assert.match(line,/^[a-f0-9]{64}  [\w.-]+$/,'归档清单格式错误')
  sums.set(line.slice(66),line.slice(0,64))
}
assert.equal(lines.length,sums.size,'归档清单重复')
assert.deepEqual([...sums.keys()].sort(),expected,'归档清单缺失或多余')
assert.deepEqual((await readdir(dist)).filter(f=>/\.(tgz|tar)$/.test(f)).sort(),expected,'归档清单与磁盘不符')
const packages=new Map()
for(const file of expected) {
  const bytes=await readFile(join(dist,file))
  assert.equal(hash('sha256',bytes),sums.get(file),`SHA256 不匹配：${file}`)
  if(file===main || targets.some(t=>file===archive(t))) packages.set(file,bytes)
}

// 只为已验摘要的原始字节生成元数据，不能从工作区补齐缺失的清单字段。
async function inspect(file,allowed,expectedTarget) {
  const files=new Map()
  let metadata
  await list({file:join(dist,file),strict:true,onentry(entry){
    assert.equal(entry.type,'File')
    const key=entry.path.slice('package/'.length)
    assert.ok(entry.path.startsWith('package/') && !files.has(key),entry.path)
    const digest=createHash('sha256')
    const chunks=[]
    const search=expectedTarget && (key==='payload/dd-search' || key==='payload/dd-search.exe')
    entry.on('data',chunk=>{
      digest.update(chunk)
      if(key==='package.json' || search) chunks.push(chunk)
    })
    entry.on('end',()=>{
      files.set(key,digest.digest('hex'))
      if(key==='package.json') metadata=JSON.parse(Buffer.concat(chunks))
      if(search) checkBinary(Buffer.concat(chunks),expectedTarget)
    })
  }})
  assert.deepEqual([...files.keys()].sort(),['package.json',...allowed].sort(),file===main?'主包文件不符':file)
  assert.equal(metadata.version,version)
  if(metadata.name===name) {
    for(const key of ['main','exports','peerDependencies','dsh']) {
      assert.deepEqual(metadata[key],manifest[key],`${file} 声明不符：${key}`)
    }
  }
  for(const key of ['scripts','dependencies','bundleDependencies','bundledDependencies']) assert.ok(!(key in metadata),`${file}: ${key}`)
  return {metadata,files}
}

const common=await inspect(main,manifest.files)
assert.equal(common.metadata.name,name)
assert.equal(common.metadata.os,undefined)
assert.deepEqual(common.metadata.optionalDependencies,Object.fromEntries(targets.map(t=>[platform(t),version])))
const registry=new Map([[name,main]])
const records=new Map([[main,common]])
for(const t of targets) {
  const payload=[`payload/dd-search${t.startsWith('win32-')?'.exe':''}`,`payload/${release(t).name}.tar.gz`]
  const dep=await inspect(archive(t),['LICENSE','README.md','THIRD-PARTY-NOTICES.txt',...payload],t)
  assert.equal(dep.metadata.name,platform(t))
  assert.equal(dep.metadata.optionalDependencies,undefined)
  assert.equal(dep.metadata.dsh,undefined)
  checkTarget(dep.metadata,t,version)
  assert.equal(dep.files.get(payload[1]),release(t).digest)
  registry.set(platform(t),archive(t))
  records.set(archive(t),dep)
  const local=await inspect(offline(t),[...manifest.files,...payload],t)
  checkTarget(local.metadata,t,version)
  assert.equal(local.metadata.name,name)
  assert.equal(local.metadata.optionalDependencies,undefined)
  for(const path of [...manifest.files,...payload]) assert.equal(local.files.get(path),common.files.get(path)??dep.files.get(path),`${t}: ${path}`)
}

assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
const downloads=new Set()
const server=createServer((req,res)=>{
  if(req.method!=='GET') return res.writeHead(405).end()
  let key
  try { key=decodeURIComponent(req.url.slice(1)) } catch { return res.writeHead(400).end() }
  if(packages.has(key)) {
    downloads.add(key)
    return res.writeHead(200,{'content-type':'application/octet-stream'}).end(packages.get(key))
  }
  const file=registry.get(key)
  if(!file) return res.writeHead(404).end()
  const metadata=records.get(file).metadata
  const dist={tarball:`${url}${file}`,integrity:`sha512-${hash('sha512',packages.get(file),'base64')}`}
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({
    name:key,'dist-tags':{latest:version},versions:{[version]:{...metadata,dist}},
  }))
})
const run=promisify(execFile)
async function install(manager) {
  const cwd=join(dist,`registry-${manager}`)
  await mkdir(cwd)
  const home=await mkdtemp(join(tmpdir(),'dd-install-'))
  try {
    const env={PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,ComSpec:process.env.ComSpec,PATHEXT:process.env.PATHEXT,
      HOME:home,USERPROFILE:home,APPDATA:home,LOCALAPPDATA:home,TMP:home,TEMP:home,TMPDIR:home,DSH_HOME:join(home,'dsh'),
      CI:'true',NO_PROXY:'127.0.0.1,localhost',npm_config_cache:join(home,'cache'),npm_config_userconfig:join(home,'npmrc')}
    await writeFile(join(cwd,'package.json'),JSON.stringify({private:true,dependencies:{[name]:version}}))
    await writeFile(join(cwd,'.npmrc'),`registry=${url}\nfetch-retries=0\n`)
    const args=manager==='npm'?['--legacy-peer-deps','--no-audit','--no-fund']:
      ['--config.auto-install-peers=false','--store-dir=.store','--no-frozen-lockfile']
    downloads.clear()
    // Windows 的包管理器为 .cmd；传给命令解释器的参数全部为固定值。
    const command=[manager,'install','--ignore-scripts',...args]
    if(process.platform==='win32') command.unshift('cmd.exe','/d','/c')
    const result=await run(command[0],command.slice(1),{cwd,env,timeout:120000})
    console.log(manager,result.stdout,[...downloads])
    assert.deepEqual(downloads,new Set([main,archive(target)]))
    const modules=join(cwd,'node_modules')
    const entry=await realpath(createRequire(join(cwd,'package.json')).resolve(name))
    const dep=createRequire(entry).resolve(`${platform(target)}/package.json`)
    const loaded=JSON.parse(await readFile(dep,'utf8'))
    const loadedTarget=`${loaded.os[0]}-${loaded.cpu[0]}`
    assert.equal(loadedTarget,target)
    assert.equal(loaded.name,platform(target))
    checkTarget(loaded,target,version)
    const root=dirname(dirname(entry))
    const payload=join(dirname(dep),'payload')
    for(const [dir,file] of [[root,main],[dirname(dep),archive(target)]]) {
      assert.ok(dir.startsWith(modules+sep),dir)
      for(const [path,digest] of records.get(file).files) {
        const bytes=await readFile(join(dir,path))
        const verify=()=>assert.equal(hash('sha256',bytes),digest,path)
        verify()
        if(path==='lib/index.js' || path==='lib/client.js') {
          // 只改内存副本，不能改写 pnpm 内容寻址存储中的硬链接。
          bytes[0]^=1
          assert.throws(verify,{code:'ERR_ASSERTION'})
          console.log(manager,path,'SHA256',digest,'等长替换已拒绝')
        }
      }
    }
    const payloads=new Set()
    for(const item of await readdir(modules,{recursive:true,withFileTypes:true})) {
      if(item.name==='payload') payloads.add(await realpath(join(item.parentPath,item.name)))
    }
    assert.deepEqual(payloads,new Set([await realpath(payload)]))
    const executable=join(payload,process.platform==='win32'?'dd-search.exe':'dd-search')
    const tests=await run(process.execPath,['--test','--test-reporter=tap','--test-concurrency=1',
      '--test-name-pattern=真实 RC2 默认执行|已装包搜索|已装包客户端','test/shell-host.test.ts','test/install.test.ts'],{
      env:{...env,DD_TEST_DSH_RUNTIME:resolve('.'),DD_TEST_BUNDLE:entry,DD_INSTALLED_SEARCH:executable},timeout:120000,
    })
    console.log(tests.stdout)
    assert.match(tests.stdout,/^# pass 3\s*$/m)
    const usedBackends=[]
    if(/^ok \d+ - 真实 RC2 默认执行 Niubash/m.test(tests.stdout)) usedBackends.push('niubash')
    if(/^ok \d+ - 已装包搜索只启动当前平台的 dd-search/m.test(tests.stdout)) usedBackends.push('dd-search')
    assert.deepEqual(usedBackends,['niubash','dd-search'])
    console.log({manager,version,loadedTarget,entry:relative(dist,entry),payload:relative(dist,payload),usedBackends})
  } catch(error) {
    console.error(error.stdout,error.stderr)
    throw error
  } finally { await rm(home,{recursive:true,force:true,maxRetries:3}) }
}

server.listen(0,'127.0.0.1')
await once(server,'listening')
const url=`http://127.0.0.1:${server.address().port}/`
try {
  await install('npm')
  await install('pnpm')
} finally { await server[Symbol.asyncDispose]() }
