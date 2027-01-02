// 在托管 CI 解包本次交付物，比较同一个宿主、同一文件集、同一工具入口。
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, appendFile, rm, readFile, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { list } from 'tar'
import { LocalSubprocessRuntime } from '@deepseek-ai/dsh-subprocess-local'
import * as search from '@deepseek-ai/dsh-tool-fs-search'
import { fixture } from '../test/host-fixture.ts'
import { mountTools } from '../src/admission.ts'
import { options } from '../src/options.ts'
import { globTool, grepTool } from '../src/search.ts'
import { startSample, summarize } from './bench-resources.mjs'
import { release } from '../src/niu-runtime.ts'

assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
const home=await mkdtemp(join(await realpath(tmpdir()),'dd-ci-'))
const stage=join(process.cwd(),'dist','smoke')
const cleanup=[]
try {
  Object.assign(process.env,{HOME:home,USERPROFILE:home,DSH_HOME:home})
  const pkg=JSON.parse(await readFile('package.json','utf8'))
  const target=`${process.platform}-${process.arch}`
  const file=`dist/${pkg.name}-${pkg.version}-${target}.tgz`
  const exe=process.platform==='win32'?'dd-search.exe':'dd-search'
  const entries=[]
  await list({file,strict:true,onentry(entry){
    assert.equal(entry.type,'File')
    entries.push(entry.path)
  }})
  assert.deepEqual(entries.sort(),['package.json',...pkg.files,`payload/${exe}`,`payload/${release(target).name}.tar.gz`].map(p=>`package/${p}`).sort())
  const installed=join(stage,'node_modules',pkg.name)
  const packed=JSON.parse(await readFile(join(installed,'package.json'),'utf8'))
  assert.equal(packed.name,'dsh-daydream')
  assert.equal(packed.version,pkg.version)
  assert.equal(packed.license,'MIT')
  assert.ok(!packed.private && !pkg.files.some(p=>p.startsWith('runtime/')))
  assert.equal(packed.optionalDependencies,undefined)
  assert.deepEqual(packed.os,[process.platform])
  assert.deepEqual(packed.cpu,[process.arch])
  for(const script of ['preinstall','install','postinstall','prepare']) assert.ok(!packed.scripts?.[script])
  const dir=join(installed,'lib')
  const executable=join(installed,'payload',exe)
  const plugin=(await import(pathToFileURL(join(dir,'index.js')).href)).default
  const t={after:fn=>cleanup.push(fn)}
  const host=await fixture(t)
  const baseline=await fixture(t,'native',host.dir)
  const {ctx,call,names}=host
  const launched=[]
  class Observed extends LocalSubprocessRuntime {
    spawn(spec) {
      launched.push(spec.argv[0])
      return super.spawn(spec)
    }
  }
  for(const item of [host,baseline]) {
    await item.ctx.plugin(Observed).await()
    await item.preset.ctx.plugin(search,{sampleOverCapGlobResults:false}).await()
  }
  const rg=mountTools(baseline.ctx,()=>options({}),{glob:globTool,grep:grepTool})
  cleanup.push(()=>rg.dispose())
  const root=join(host.dir,'corpus')
  await mkdir(root)
  await mkdir(join(root,'.git'))
  await writeFile(join(root,'.gitignore'),'out/\n')
  const expected=[]
  for (let i=0;i<32;i++) {
    const folder=`mod${i}`
    await mkdir(join(root,folder))
    for (let j=0;j<32;j++) {
      const path=`${folder}/file${j}.ts`
      const hit=j===0
      await writeFile(join(root,path),'// 普通文本\n'.repeat(64)+(hit?'const needle = 42;\n':'const other = 42;\n'))
      if (hit) expected.push(`corpus/${path}`)
    }
  }
  await mkdir(join(root,'out'))
  await writeFile(join(root,'out/file0.ts'),'needle')
  expected.sort()
  const table=['|工具|后端|首查 ms|热中位 ms|热 P95 ms|命中|','|---|---|---:|---:|---:|---:|'], samples=[]
  const native=()=>ctx.plugin(plugin,{defaults:{},modes:{}}).await()
  for(const [name,args] of [['dd_glob',{pattern:'file0.ts'}],['dd_grep',{pattern:'needle',context:0}]]) {
    const binding=await native()
    const times=[[],[]],first=[]
    try {
      for(let i=0;i<=30;i++) {
        for(const side of (i%2?[0,1]:[1,0])) {
          const run=side?call:baseline.call
          const end=startSample()
          const result=await run(name,{path:'corpus',...args})
          const resources=end()
          assert.equal(result.isError,false,JSON.stringify(result.error))
          if(side) assert.deepEqual(launched.splice(0),i?[]:[executable])
          else {
            assert.equal(launched.length,1)
            assert.match(basename(launched.pop()),/^rg(\.exe)?$/)
          }
          assert.equal(result.value.complete,true)
          assert.equal(result.value.total,32)
          if(name==='dd_glob') assert.deepEqual(result.value.paths,expected)
          else assert.deepEqual(result.value.matches.map(r=>[r.path,r.line,r.text,r.byteOffset]).sort(),expected.map(p=>[p,65,'const needle = 42;',6]).sort())
          samples.push({name,backend:side?'dd-search':'rg',round:i,...resources})
          if(i) times[side].push(resources.ms)
          else first[side]=resources.ms
        }
      }
      if(name==='dd_grep') {
        await writeFile(join(host.dir,expected[0]),'已更新 needle\n')
        const changed=await call(name,{path:'corpus',...args})
        assert.equal(changed.value.matches.find(r=>r.path===expected[0]).text,'已更新 needle')
        assert.deepEqual(launched,[])
      }
    } finally {await binding.dispose()}
    for(const [side,values] of times.entries()) {
      const {median,p95}=summarize(values)
      table.push(`|${name}|${side?'Rust':'rg'}|${first[side].toFixed(2)}|${median.toFixed(2)}|${p95.toFixed(2)}|32|`)
    }
  }
  // 只改解包的测试副本；校验失败必须在启动前保留旧搜索。
  await appendFile(executable,'corrupt')
  const binding=await native()
  const fallback=await call('dd_glob',{path:'corpus',pattern:'file0.ts'})
  assert.deepEqual(fallback.value.paths,expected)
  assert.equal(launched.length,1)
  assert.match(basename(launched[0]),/^rg(\.exe)?$/)
  await binding.dispose()
  assert.ok(names().includes('glob') && !names().includes('dd_glob'))
  const summary=table.join('\n')+`\n\n${basename(file)} · SHA-256: ${hash('sha256',await readFile(file))}\n`
  console.log(summary)
  await appendFile(process.env.GITHUB_STEP_SUMMARY,summary)
  await writeFile('dist/search-benchmark.md',summary)
  await writeFile('dist/installed-samples.json',JSON.stringify(samples,null,2)+'\n')
} finally {
  for(const fn of cleanup.reverse()) await fn()
  await rm(home,{recursive:true,force:true})
}
