import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { monitorEventLoopDelay, performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'

export function summarize(samples) {
  assert.ok(samples.length && samples.every(value => Number.isFinite(value) && value >= 0))
  const sorted = samples.toSorted((a,b) => a-b)
  const n = sorted.length
  return {median:(sorted[Math.floor((n-1)/2)] + sorted[Math.floor(n/2)])/2, p95:sorted[Math.ceil(n*.95)-1]}
}

export function regression(base, next) { return next * 100 > base * 110 }

export function startSample() {
  const cpu = process.cpuUsage()
  const loop = performance.eventLoopUtilization()
  const start = performance.now()
  return () => {
    const ms = performance.now() - start
    const {user, system} = process.cpuUsage(cpu)
    const {rss, heapUsed} = process.memoryUsage()
    return {ms,userUs:user,systemUs:system,hostCpuUs:user+system,childCpuUs:null,rssBytes:rss,
      heapBytes:heapUsed,elu:performance.eventLoopUtilization(loop).utilization}
  }
}

if (import.meta.main) {
  assert.equal(process.env.RUNNER_ENVIRONMENT,'github-hosted')
  const {fixture} = await import('../test/host-fixture.ts')
  const {createScope} = await import('@deepseek-ai/dsh-scope')
  const n = Number(process.env.DD_SAMPLES ?? 30)
  assert.ok(Number.isInteger(n) && n >= 5 && n <= 100)
  const cleanup = [], samples = [], idle = [], batches = []
  const histogram = monitorEventLoopDelay({resolution:20})
  histogram.enable()
  try {
    const {ctx,agent,parent,agents,names,dir} = await fixture({after:fn=>cleanup.push(fn)})
    Object.assign(process.env,{HOME:dir,USERPROFILE:dir,DSH_HOME:dir})
    const sides = []
    for (const [name,root] of [['baseline','../dist/baseline/src'],['candidate','../src']]) {
      const {mountTools} = await import(`${root}/admission.ts`)
      const {options} = await import(`${root}/options.ts`)
      const {readTool} = await import(`${root}/read.ts`)
      const {inspectSession} = await import(`${root}/report.ts`)
      sides.push({name, mount:()=>mountTools(ctx,()=>options({}),{read:readTool}), inspectSession})
    }
    const events = Array(20000).fill({type:'step/start',data:{}})
    const session = {seq:events.length,inheritedEventCount:0,readEvents:async (from,to)=>events.slice(from,to)}
    // Windows 的进程 CPU 时钟可能整次都不跳，累计独立批次再除以实际次数。
    async function batch(name,test,run) {
      const end = startSample()
      let calls = 0
      const start = performance.now()
      do {
        await run()
        calls++
      } while (calls<n || performance.now()-start<1000)
      const sample = end()
      batches.push({name,test,count:agents.length,calls,...sample,
        cpuUsPerCall:sample.hostCpuUs ? sample.hostCpuUs/calls : null})
    }
    for (const count of [1,10,50]) {
      while (agents.length<count) {
        const item = {session:{...agent.session,id:`agent-${agents.length}`},status:'idle'}
        item.ctx = createScope(ctx,item,{parent}).ctx
        agents.push(item)
      }
      for (let round=0;round<=n;round++) {
        for (const side of round%2 ? sides.toReversed() : sides) {
          const mounted = side.mount()
          try {
            assert.ok(names().includes('dd_read'))
            const end = startSample()
            await ctx.serial('agent/created',{agent:agents.at(-1),source:'new'})
            samples.push({name:side.name,test:'agent/created',count,round,...end()})
            assert.equal(mounted.status(agents.at(-1)).read.active,true)
          } finally { mounted.dispose() }
          assert.ok(!names().includes('dd_read'))
          if(count===1) {
            const end = startSample()
            const report = await side.inspectSession(session)
            samples.push({name:side.name,test:'inspect-20000',count,round,...end()})
            assert.equal(report.steps,20000)
          }
          await delay(0)
        }
      }
      histogram.disable()
      for (const side of sides) {
        const mounted = side.mount()
        try {
          await batch(side.name,'agent/created',()=>ctx.serial('agent/created',{agent:agents.at(-1),source:'new'}))
          assert.equal(mounted.status(agents.at(-1)).read.active,true)
          if(count===1) await batch(side.name,'inspect-20000',()=>side.inspectSession(session))
        } finally { mounted.dispose() }
      }
      if(count!==50) histogram.enable()
    }
    for (const side of [{name:'native'},...sides]) {
      const mounted = side.mount?.()
      try {
        await delay(17000)
        const resources = process.getActiveResourcesInfo().sort()
        const end = startSample()
        await delay(60000)
        const sample = end()
        const after = process.getActiveResourcesInfo().sort()
        assert.deepEqual(after,resources)
        idle.push({name:side.name,resources,...sample,oneCorePercent:sample.hostCpuUs/(10*sample.ms)})
      } finally { mounted?.dispose() }
    }
    const groups = []
    for (const {name,test,count} of samples.filter(s=>!s.round)) {
      const rows = samples.filter(s=>s.name===name && s.test===test && s.count===count && s.round)
      assert.equal(rows.length,n)
      groups.push({name,test,count,ms:summarize(rows.map(r=>r.ms)),cpuUs:summarize(rows.map(r=>r.hostCpuUs))})
    }
    const report = {commit:process.env.GITHUB_SHA,baseline:'966ebec',groups,idle,samples,batches,
      loopP95Ms:histogram.percentile(95)/1e6,loopMaxMs:histogram.max/1e6}
    await writeFile('dist/resources-samples.json',JSON.stringify(report,null,2)+'\n')
    console.table(groups.map(({name,test,count,ms,cpuUs})=>({name,test,count,...ms,cpuUs:cpuUs.median})))
    console.table(batches.map(({name,test,count,calls,cpuUsPerCall})=>({name,test,count,calls,cpuUsPerCall})))
    console.table(idle.map(({name,oneCorePercent})=>({name,oneCorePercent})))
  } finally {
    histogram.disable()
    for(const close of cleanup.reverse()) await close()
  }
}
