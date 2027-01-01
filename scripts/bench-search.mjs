// 在托管 CI 解包本次交付物，比较同一个宿主、同一文件集、同一工具入口。
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, appendFile, rm, readFile, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { extract } from 'tar'
import { LocalSubprocessRuntime } from '@deepseek-ai/dsh-subprocess-local'
import * as search from '@deepseek-ai/dsh-tool-fs-search'
import { fixture } from '../test/host-fixture.ts'
import { mountTools } from '../src/admission.ts'
import { options } from '../src/options.ts'
import { globTool, grepTool } from '../src/search.ts'

assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
const home=await mkdtemp(join(await realpath(tmpdir()),'dd-ci-'))
const stage=await mkdtemp(join(process.cwd(),'dist','smoke-'))
const cleanup=[]
try {
  Object.assign(process.env,{HOME:home,USERPROFILE:home,DSH_HOME:home})
  const pkg=JSON.parse(await readFile('package.json','utf8'))
  const file=`dist/${pkg.name}-${pkg.version}.tgz`
  await extract({cwd:stage,file,strict:true})
  const dir=join(stage,'package','lib')
  const exe=process.platform==='win32'?'dd-search.exe':'dd-search'
  const executable=join(dir,exe)
  const plugin=(await import(pathToFileURL(join(dir,'index.js')).href)).default
  const host=await fixture({after:fn=>cleanup.push(fn)})
  const {ctx,preset,call,names}=host
  const launched=[]
  class Observed extends LocalSubprocessRuntime {
    spawn(spec) {
      launched.push(spec.argv[0])
      return super.spawn(spec)
    }
  }
  await ctx.plugin(Observed).await()
  await preset.ctx.plugin(search,{sampleOverCapGlobResults:false}).await()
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
  const table=['|工具|后端|热中位 ms|P95 ms|命中|','|---|---|---:|---:|---:|']
  const native=()=>ctx.plugin(plugin,{defaults:{},modes:{}}).await()
  for(const [name,args] of [['dd_glob',{pattern:'file0.ts'}],['dd_grep',{pattern:'needle',context:0}]]) {
    const times=[[],[]]
    for(let i=0;i<=30;i++) {
      for(const side of (i%2?[0,1]:[1,0])) {
        const binding=side ? await native() : mountTools(ctx,()=>options({}),{glob:globTool,grep:grepTool})
        try {
          const begin=performance.now()
          const result=await call(name,{path:'corpus',...args})
          const elapsed=performance.now()-begin
          assert.equal(result.isError,false,JSON.stringify(result.error))
          assert.equal(launched.length,1)
          const actual=launched.pop()
          if(side) assert.equal(actual,executable)
          else assert.match(basename(actual),/^rg(\.exe)?$/)
          assert.equal(result.value.complete,true)
          assert.equal(result.value.total,32)
          if(name==='dd_glob') assert.deepEqual(result.value.paths,expected)
          else assert.deepEqual(result.value.matches.map(r=>[r.path,r.line,r.text,r.byteOffset]).sort(),expected.map(p=>[p,65,'const needle = 42;',6]).sort())
          if(i) times[side].push(elapsed)
        } finally {await binding.dispose()}
      }
    }
    for(const [side,values] of times.entries()) {
      values.sort((a,b)=>a-b)
      table.push(`|${name}|${side?'Rust':'rg'}|${((values[14]+values[15])/2).toFixed(2)}|${values[28].toFixed(2)}|32|`)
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
  const summary=table.join('\n')+'\n'
  console.log(summary)
  await appendFile(process.env.GITHUB_STEP_SUMMARY,summary)
  await writeFile('dist/search-benchmark.md',summary)
} finally {
  for(const fn of cleanup.reverse()) await fn()
  await rm(stage,{recursive:true,force:true})
  await rm(home,{recursive:true,force:true})
}
