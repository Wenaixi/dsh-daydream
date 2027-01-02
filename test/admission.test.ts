import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './host-fixture.ts'
import { mountTools } from '../src/admission.ts'
import { options } from '../src/options.ts'
import { readTool } from '../src/read.ts'
import * as search from '@deepseek-ai/dsh-tool-fs-search'
import { globTool, grepTool } from '../src/search.ts'
import { NativeToolRegistry } from '@deepseek-ai/dsh-tools/pipeline'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { createScope } from '@deepseek-ai/dsh-scope'

test('第 50 个 Agent 只评估自身，局部更新不吞掉同轮全局撤权',async t=>{
  const {ctx,agents,agent,parent,names}=await fixture(t)
  function add() {
    const next={session:{...agent.session,id:`agent-${agents.length}`},status:'idle'}
    next.ctx=createScope(ctx,next,{parent}).ctx
    agents.push(next)
    return next
  }
  while(agents.length<49) add()
  const seen=[]
  const binding=mountTools(ctx,a=>{seen.push(a.session.id);return options({})},{read:readTool})
  await new Promise(setImmediate)
  seen.length=0
  const next=add()
  await ctx.serial('agent/created',{agent:next,source:'new'})
  await new Promise(setImmediate)
  assert.deepEqual(seen,[next.session.id])
  assert.equal(binding.status(next).read.layer,'direct')
  seen.length=0
  ctx.emit('agent-preset/selected',next.session.id,'another')
  await new Promise(setImmediate)
  assert.deepEqual(seen,[next.session.id])
  agent.ctx.get('tools').restrict({deny:['read']})
  binding.refreshAgent(next)
  await new Promise(setImmediate)
  assert.ok(!names().includes('dd_read'))
  assert.equal(binding.status(next).read.active,true)
})

test('混合根仅能按名取到原绑定时不隐藏原工具',async t=>{
  const {ctx,agent,tools,root}=await fixture(t,'ptc')
  const inner=new NativeToolRegistry()
  agent.ctx.get('tools').setRoot({
    register:t=>inner.register(t),include:r=>inner.include(r),
    get:(name,scope)=>name==='run_code'?root.get(name):name==='dd_read'?undefined:inner.get(name,scope),
    getAll:()=>root.getAll(),
  })
  const original=tools.get('read',agent)
  assert.ok(original)
  const binding=mountTools(ctx,()=>options({}),{read:readTool})
  assert.equal(tools.get('read',agent),original)
  assert.equal(binding.status(agent).read.reason,'filtered')
  assert.equal(tools.getRegistration('dd_read',agent),undefined)
})

test('让位只看当前会话能调用的替代项，不能只看注册名',async t=>{
  const {ctx,agent,tools,names}=await fixture(t)
  const direct=new NativeToolRegistry()
  const other='ops_inspect_local_file'
  tools.register({...tools.getRegistration('read',agent),name:other,guidance:undefined})
  agent.ctx.get('tools').setRoot({register:t=>direct.register(t),include:r=>direct.include(r),
    get:(n,a)=>n===other?undefined:direct.get(n,a),getAll:a=>direct.getAll(a).filter(t=>t.name!==other)})
  assert.ok(tools.getRegistration(other,agent))
  mountTools(ctx,()=>options({defaults:{read:'yield'}}),{read:readTool})
  assert.ok(names().includes('dd_read'))
})

test('任意名原生模式只接管允许的工具，撤权和卸载恢复正确', async t => {
  const {ctx,names,agent} = await fixture(t)
  const before = names()
  const remove = agent.ctx.get('tools').restrict({deny:['read']})
  const binding = mountTools(ctx,()=>options({}),{read:readTool})
  assert.ok(!names().includes('dd_read'))
  remove()
  await new Promise(setImmediate)
  assert.ok(names().includes('dd_read'))
  assert.ok(!names().includes('read'))
  const deny = agent.ctx.get('tools').restrict({deny:['read']})
  await new Promise(setImmediate)
  assert.ok(!names().includes('dd_read'))
  deny()
  await new Promise(setImmediate)
  binding.dispose()
  assert.deepEqual(names(),before)
})

test('原模式只许可 read 时不可暗增 dd_read，也不能把原 read 遮掉', async t => {
  const {ctx,names,agent} = await fixture(t)
  agent.ctx.get('tools').restrict({allow:['read']})
  mountTools(ctx,()=>options({}),{read:readTool})
  assert.deepEqual(names(),['read'])
})

test('原生工具守卫按 read 名拒绝后，批读得不到正文', async t => {
  const {ctx,call,file,tools} = await fixture(t)
  tools.guard(e => e.name === 'read' ? 'no read here' : undefined)
  mountTools(ctx,()=>options({}),{read:readTool})
  const result = await call('dd_read',{file_path:file})
  assert.doesNotMatch(JSON.stringify(result),/第二行/)
  assert.match(JSON.stringify(result),/no read here/)
})

test('任意名 PTC 模式仅程序内绑定 dd_read，卸载恢复原绑定', async t => {
  const {ctx,agent,names,root} = await fixture(t,'ptc')
  const before = root.bindings(agent).map(x=>x.name)
  assert.ok(before.includes('read'))
  const binding = mountTools(ctx,()=>options({}),{read:readTool})
  assert.deepEqual(names(),['run_code'])
  assert.ok(root.bindings(agent).some(x=>x.name === 'dd_read'))
  assert.ok(!root.bindings(agent).some(x=>x.name === 'read'))
  binding.dispose()
  assert.deepEqual(root.bindings(agent).map(x=>x.name),before)
})

test('切换偏好只影响后续声明，不替换无关工具', async t => {
  const {ctx,agent,names,tools} = await fixture(t)
  const edit = tools.get('edit',agent)
  let prefs = options({})
  const binding = mountTools(ctx,()=>prefs,{read:readTool})
  assert.ok(names().includes('dd_read'))
  prefs = options({defaults:{read:'off'}})
  binding.refresh()
  assert.ok(names().includes('read'))
  assert.ok(!names().includes('dd_read'))
  assert.equal(tools.get('edit',agent),edit)
})

test('原搜索策略拒绝时不启动 ripgrep，原读取守卫拒绝时不附加相邻行', async t => {
  const {ctx,call,tools,preset,names} = await fixture(t)
  const seen = []
  ctx.provide('subprocess',{spawn(spec) { seen.push(spec.argv); throw Error('spawned') }})
  await preset.ctx.plugin(search,{sampleOverCapGlobResults:false}).await()
  const off = ctx.on('tools/pre-execute', async (exec,next) => exec.name === 'glob' ? {kind:'deny',reason:'no glob'} : next())
  tools.guard(exec=>exec.name === 'read' ? 'no read' : undefined)
  mountTools(ctx,()=>options({}),{glob:globTool,grep:grepTool,read:readTool})
  assert.ok(names().includes('dd_glob'))
  assert.match(JSON.stringify(await call('dd_glob',{pattern:'*.txt'})),/no glob/)
  assert.equal(seen.length,0)
  off()
  await call('dd_grep',{pattern:'first'})
  assert.equal(seen.length,1)
  assert.ok(!seen[0].some(s=>s.startsWith('--context=')))
})

test('更换搜索服务后不可继续持有旧工具实现', async t=>{
  const {ctx,call,file} = await fixture(t)
  let uses = 0
  const factories = {read:readTool}
  const binding = mountTools(ctx,()=>options({}),factories)
  factories.read = env=>{ uses++; return readTool(env) }
  binding.refresh()
  const result = await call('dd_read',{file_path:file})
  assert.equal(result.isError,false)
  assert.equal(uses,1)
})

test('混合预设只在直调层开放 read 而过滤 dd_read 时不得遮掉原入口',async t=>{
  const {ctx,agent,names,root}=await fixture(t,'ptc')
  const direct = new NativeToolRegistry()
  agent.ctx.get('tools').setRoot({
    register: tool=>direct.register(tool),include:r=>direct.include(r),
    get:(n,a)=>n==='read'?direct.get(n,a):root.get(n,a),
    getAll:a=>[...root.getAll(a),...direct.getAll(a).filter(x=>x.name==='read')],
  })
  assert.ok(names().includes('read'))
  mountTools(ctx,()=>options({}),{read:readTool})
  assert.ok(names().includes('read'))
})

test('引用续读仍需原始参数重新通过当前策略', async t=>{
  const {ctx,tools,agent,call}=await fixture(t)
  let ref
  mountTools(ctx,()=>options({}),{read:env=>{
    const tool=readTool(env)
    return {...tool,execute:async (args,exec)=>{if(!args.ref) ref=env.save(exec,'retained');return tool.execute(args,exec)}}
  }})
  await executeModelToolFixture(ctx,{name:'dd_read',agent,signal:new AbortController().signal,callId:'one',arguments:{file_path:'中文 sample.txt'}})
  assert.ok(ref)
  assert.match((await call('dd_read',{ref})).content[0].text,/retained/)
  tools.guard(e=> e.name==='read' && e.arguments.file_path==='中文 sample.txt' ? 'revoked' : undefined)
  const denied=await call('dd_read',{ref})
  assert.equal(denied.isError,true)
  assert.doesNotMatch(JSON.stringify(denied),/retained/)
})

test('第二次续页后仍按第一次搜索的目录复核权限',async t=>{
  const {ctx,call,tools,preset} = await fixture(t)
  ctx.provide('subprocess',{spawn(){throw Error('不应重新搜索')}})
  await preset.ctx.plugin(search,{sampleOverCapGlobResults:false}).await()
  mountTools(ctx,()=>options({}),{glob:env=>{
    const tool=globTool(env)
    return {...tool,execute:async (args,exec)=>{
      const text = args.cursor ? await env.load(exec,args.cursor) : 'saved path'
      if (!text) throw Error('expired')
      return {paths:[text],cursor:env.save(exec,text),complete:false,scope:'project'}
    }}
  }})
  const first=await call('dd_glob',{path:'original'})
  const second=await call('dd_glob',{cursor:first.value.cursor})
  assert.equal(second.isError,false)
  tools.guard(e=>e.name==='glob' && e.arguments.path==='original' ? 'revoked':undefined)
  const third=await call('dd_glob',{cursor:second.value.cursor})
  assert.equal(third.isError,true)
  assert.doesNotMatch(JSON.stringify(third),/saved path/)
})
