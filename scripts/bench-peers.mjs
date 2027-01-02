// 工具对工具、进程对进程。第三方程序只在托管 CI 的临时目录运行。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { hash } from 'node:crypto'
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { cpus, release, tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { extract } from 'tar'
import * as search from '@deepseek-ai/dsh-tool-fs-search'
import { LocalSubprocessRuntime } from '@deepseek-ai/dsh-subprocess-local'
import { fixture } from '../test/host-fixture.ts'
import plugin from '../lib/index.js'
import { startSample, summarize } from './bench-resources.mjs'

assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
const home=await mkdtemp(join(await realpath(tmpdir()),'dd-peers-'))
const cleanup=[]
const suffix=process.platform==='win32'?'.exe':''
const n=Number(process.env.DD_SAMPLES??30)
assert.ok(Number.isInteger(n) && n>=5 && n<=100)
const rawSamples=[]
const table=['|数据集|边界|任务|实现|首查 ms|热中位 ms|热 P95 ms|','|---|---|---|---|---:|---:|---:|']

async function fetchOps() {
  const response=await fetch('https://github.com/T-Auto/dsh-ops/releases/download/v0.5.14/dsh-ops-0.5.14.tgz',{signal:AbortSignal.timeout(60000)})
  assert.ok(response.ok,`OPS: HTTP ${response.status}`)
  const data=Buffer.from(await response.arrayBuffer())
  assert.equal(hash('sha256',data),'d55a6e3c0438f6bcbfa67107681ee7e8c883dcd765a2fe962428ebd5bd0ab8bf')
  const file=join(home,'ops.tgz')
  await writeFile(file,data)
  const entry=`package/runtime/${process.platform}-${process.arch}/dsh-ops-worker${suffix}`
  await extract({file,cwd:home,strict:true},[entry])
  return join(home,entry)
}

function worker(binary,args) {
  const child=spawn(binary,args,{cwd:home,stdio:['pipe','pipe','inherit'],timeout:120000,
    env:{HOME:home,USERPROFILE:home,DSH_HOME:home,SystemRoot:process.env.SystemRoot,TEMP:home,TMP:home}})
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]()
  const closed=new Promise((resolve,reject)=>child.once('error',reject).once('close',resolve))
  cleanup.push(async()=>{child.stdin.end();assert.equal(await closed,0)})
  return async request=>{
    child.stdin.write(JSON.stringify(request)+'\n')
    const line=await lines.next()
    assert.ok(!line.done,'进程提前退出')
    return JSON.parse(line.value)
  }
}

async function pair(dataset,boundary,tool,sides,expected) {
  const samples=[[],[]]
  const reverse=Number(['grep','miss'].includes(tool))
  for(let i=0;i<=n;i++) {
    for(const [order,side] of ((i+reverse)%2?[1,0]:[0,1]).entries()) {
      const [name,run,normalize]=sides[side]
      const end=startSample()
      const result=await run()
      const resources=end()
      assert.deepEqual(normalize(result).sort(),expected)
      samples[side].push(resources.ms)
      rawSamples.push({dataset,boundary,tool,name,round:i,order,...resources,hits:expected.length,
        bytes:Buffer.byteLength(JSON.stringify(result)),answerHash:hash('sha256',JSON.stringify(expected))})
    }
  }
  for(const [i,[name]] of sides.entries()) {
    const [first,...hot]=samples[i]
    const {median,p95}=summarize(hot)
    table.push(`|${dataset}|${boundary}|${tool}|${name}|${first.toFixed(2)}|${median.toFixed(2)}|${p95.toFixed(2)}|`)
  }
}

try {
  Object.assign(process.env,{HOME:home,USERPROFILE:home,DSH_HOME:home})
  const ops=await fetchOps()
  const t={after:fn=>cleanup.push(fn)}
  // macOS 的系统临时目录可能经过 /var 链接；双方使用同一条物理路径。
  const workspace=join(home,'workspace')
  await mkdir(workspace)
  const dd=await fixture(t,'native',workspace)
  const official=await fixture(t,'native',dd.dir)
  for(const {ctx,preset} of [dd,official]) {
    await ctx.plugin(LocalSubprocessRuntime).await()
    await preset.ctx.plugin(search,{sampleOverCapGlobResults:false}).await()
  }
  const slash=p=>p.replaceAll('\\','/')
  for(const [dataset,folders,files,lines] of [['small',32,32,64],['large',8,1,32768]]) {
    const root=join(dd.dir,dataset)
    const paths=[]
    for(let i=0;i<folders;i++) {
      await mkdir(join(root,`mod${i}`),{recursive:true})
      for(let j=0;j<files;j++) {
        const path=`mod${i}/file${j}.ts`
        await writeFile(join(root,path),'// 普通文本\n'.repeat(lines)+(j?'const other = 42;\n':'const needle = 42;\n'))
        if(!j) paths.push(path)
      }
    }
    for(const [task,pattern] of [['glob','file0.ts'],['grep','needle'],['regex','^const needle = [0-9]+;'],['miss','absent_word']]) {
    const tool=task==='glob'?'glob':'grep'
    const glob=tool==='glob'
    const expected=task==='miss'?[]:paths.map(p=>glob?p:[p,lines+1,'const needle = 42;']).sort()
    const start=cleanup.length
    let native,peer
    const args=glob?{pattern:['**/file0.ts'],sort:'path'}:{pattern,exactTotal:true}
    const raw=glob?{filters:['**/file0.ts']}:{pattern,context:0}
    await pair(dataset,'进程',task,[
      ['OPS 0.5.14',()=>{
        peer??=worker(ops,['--serve'])
        return peer({tool,root,scope:'bench',read_only:true,args:{path:root,includeHidden:true,...args}})
      },v=>{
        assert.equal(v.complete,true,JSON.stringify(v.error??v.skipReasons))
        const local=p=>slash(relative(root,p))
        return v.items.map(r=>glob?local(r):[local(r.path),r.line,r.text])
      }],
      ['Daydream',()=>{
        native??=worker(resolve('lib',`dd-search${suffix}`),[root])
        return native({v:1,tool,...raw})
      },v=>{
        assert.equal(v.complete,true,v.error)
        return glob?v.paths:v.groups.flatMap(g=>g.rows.map(r=>[g.path,r.line,r.text]))
      }],
    ],expected)
    for(const close of cleanup.splice(start)) await close()

    const binding=await dd.ctx.plugin(plugin,{defaults:{},modes:{}}).await()
    const input={path:dataset,pattern}
    const normalize=({isError,value:v,content})=>{
      assert.equal(isError,false,content[0].text)
      assert.equal(v.incomplete,undefined)
      assert.notEqual(v.complete,false)
      const local=p=>slash(relative(root,resolve(dd.dir,p)))
      return glob?v.paths.map(local):v.matches.map(r=>[local(r.path),r.lineNumber??r.line,r.text??r.line])
    }
    await pair(dataset,'工具',task,[
      ['DSH（Flash 配置）',()=>official.call(tool,input),normalize],
      ['Daydream',()=>dd.call(`dd_${tool}`,{...input,...(glob?{scope:'all',sort:'modified'}:{context:0})}),normalize],
    ],expected)
    await binding.dispose()
    }
  }
  const meta={sha:process.env.GITHUB_SHA,runner:process.env.ImageVersion,os:process.platform,arch:process.arch,release:release(),cpu:cpus()[0]?.model,node:process.version,n}
  await writeFile('dist/search-samples.json',JSON.stringify({meta,samples:rawSamples},null,2))
  const summary=table.join('\n')+'\n'
  await writeFile('dist/search-benchmark.md',summary)
  console.log(summary)
  await appendFile(process.env.GITHUB_STEP_SUMMARY,summary)
} finally {
  for(const close of cleanup.reverse()) await close()
  await rm(home,{recursive:true,force:true})
}
