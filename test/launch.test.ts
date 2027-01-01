import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtemp,rm} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import { LocalSubprocessRuntime } from '@deepseek-ai/dsh-subprocess-local'
import { SandboxPwshExecutor } from '@deepseek-ai/dsh-pwsh-sandbox'
import { LocalJobRegistry } from '@deepseek-ai/dsh-jobs-local'
import * as pwsh from '@deepseek-ai/dsh-tool-pwsh'
import * as shellEnv from '@deepseek-ai/dsh-shell-env'
import { fixture } from './host-fixture.ts'
import { mountTools } from '../src/admission.ts'
import { resolveNiubash } from '../src/niubash.ts'
import { options } from '../src/options.ts'
import { shellTool } from '../src/shell.ts'

test('正式接管路径保留原名检查，全权限直启与原生对照各执行一次', {skip:process.platform!=='win32' || !process.env.DD_TEST_DSH_RUNTIME}, async t=>{
  const home = await mkdtemp(join(tmpdir(),'dd-launch-'))
  const before = process.env
  process.env = {...before, DSH_HOME:home,HOME:home,USERPROFILE:home}
  t.after(async()=>{process.env=before; if(home.startsWith(join(tmpdir(),'dd-launch-'))) await rm(home,{recursive:true,force:true})})
  const {ctx,call,agent,preset,dir,names}=await fixture(t)
  agent.id = agent.session.id
  const niu = await resolveNiubash()
  assert.ok(niu)
  const starts = []
  class Recorded extends LocalSubprocessRuntime {
    spawn(spec) { starts.push(spec.argv[0]); return super.spawn(spec) }
  }
  const mode = 'danger-full-access'
  ctx.provide('sandboxPolicy',{defaultMode:mode,resolve:()=>({mode,root:dir})})
  ctx.provide('sandbox',{confine(){assert.fail('Unexpected sandbox request')}})
  await ctx.plugin(Recorded).await()
  await ctx.plugin(LocalJobRegistry).await()
  await ctx.plugin(SandboxPwshExecutor,{cwd:dir}).await()
  await ctx.plugin(shellEnv).await()
  ctx.jobs.attachController('test')
  await preset.ctx.plugin(pwsh).await()
  const modules=ctx.get('agentPresets').inspectCompositions()[0].modules
  modules.push({moduleName:'@deepseek-ai/dsh-tool-pwsh'})
  const native=ctx.shell.program.executable
  let allow=true
  ctx.on('tools/pre-execute',async (e,next)=> e.name==='pwsh' && !allow ? {kind:'deny',reason:'denied by test'}:next())
  const times = [[],[]]
  const iterations = process.env.DD_BENCH_LAUNCH ? 31 : 1
  for (let i=0;i<iterations;i++) {
    for (const dd of (i%2 ? [1,0]:[0,1])) {
      if (!dd) assert.ok(names().includes('pwsh'))
      const binding = dd ? mountTools(ctx,()=>options({}),{bash:env=>shellTool(env,niu)}) : undefined
      const start = performance.now()
      const value = await call(dd?'dd_bash':'pwsh',{command: dd?'echo ready':"'ready'", description:'打印测试状态'})
      const elapsed = performance.now()-start
      assert.equal(value.isError,false,JSON.stringify(value))
      assert.equal(value.value.exitCode,0)
      assert.equal(value.value.stdout.text.trim(),'ready')
      assert.equal(starts.at(-1),dd?niu:native)
      if (i) times[dd].push(elapsed)
      if (dd && i===0) {
        allow=false
        assert.match(JSON.stringify(await call('dd_bash',{command:'echo blocked', description:'确认拦截'})),/denied by test/)
        allow=true
      }
      binding?.dispose()
    }
  }
  assert.equal(starts.length,iterations*2)
  if (iterations>1) times.forEach((tms,i)=>{
    tms.sort((a,b)=>a-b)
    t.diagnostic(`${i?'dd_bash':'pwsh'} n=${tms.length} median=${(tms[14]+tms[15])/2} p95=${tms[28]}`)
  })
})
