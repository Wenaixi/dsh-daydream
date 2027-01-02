import { randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-agent-preset-registry'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { ToolExecutionPipeline } from '@deepseek-ai/dsh-tools/pipeline'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import type { Capability, Options } from './options.ts'
import type { ToolFactory } from './contracts.ts'
import { ResultStore } from './results.ts'
import { trackReads } from './repeat.ts'
import { fastShell } from './fast-shell.ts'

const capabilities = ['read','glob','grep','bash'] as const
const alternatives = {
  read: ['ops_inspect_local_file','inspect_local_file'], glob: ['ops_glob','glob_files'],
  grep: ['ops_grep','grep_files'], bash: ['ops_bash','fl_bash'],
}
type Active = { source: ToolDefinition; tool: ToolDefinition; settings: Options; factory: ToolFactory }
type View = { active:boolean; provider:string; reason:string }
type State = { tools:Map<Capability,Active>; unmask?:()=>void; view:Partial<Record<Capability,View>> }

function canonical(tool: ToolDefinition) {
  while (tool.origin && tool.origin !== tool) tool = tool.origin
  return tool
}

// 批读仍以原始工具名经过审批、守卫和执行后策略，不直接调用原工具函数。
async function invoke(ctx:Context, source:ToolDefinition, args:unknown, exec:ToolRunContext, current:()=>boolean) {
  const pipeline = new ToolExecutionPipeline(ctx, { get: name => name === source.name && current() ? source : undefined })
  const prepared = await pipeline.prepare({name:source.name,arguments:args,agent:exec.agent,signal:exec.signal,
    callId: randomUUID() as ToolRunContext['callId'], rootCallId:exec.rootCallId,
    parent:exec.parent ?? {token:exec.token,host:exec.host}, toolStep:exec.toolStep})
  const outcome = prepared.kind === 'dispatch' ? await pipeline.dispatch(prepared.exec) : prepared
  const result = await pipeline.complete(prepared.exec,outcome)
  for (const context of result.additionalContexts ?? []) exec.deferContext(context)
  if (result.isError) throw Error(result.error.message)
  if (result.concludesTurn) exec.concludeTurn()
  return result.value
}

export function mountTools(ctx:Context, resolve:(agent:Agent)=>Options, factories:Partial<Record<Capability,ToolFactory>>,
  requestShell?:()=>void) {
  const registry = ctx.tools
  const agents = ctx.agents
  const states = new Map<Agent,State>()
  const store = new ResultStore()
  const finalizeRead = trackReads(ctx)
  let busy = false, closed = false, queued = false
  const include = registry.include({
    get(name,agent) {
      if (!agent || !name.startsWith('dd_')) return
      return states.get(agent as Agent)?.tools.get(name.slice(3) as Capability)?.tool
    },
    getAll(agent) { return agent ? Array.from(states.get(agent as Agent)?.tools.values() ?? [], a=>a.tool) : [] },
  })

  function update(agent:Agent,state:State) {
    state.unmask?.()
    state.unmask = undefined
    const previous = state.tools
    state.tools = new Map()
    state.view = {}
    const settings = resolve(agent)
    const modules = ctx.get('agentPresets')?.inspectCompositions(agent.ctx)[0]?.modules.map(m=>m.moduleName) ?? []
    const roots = registry.getAll(agent).map(canonical)
    const program = roots.some(t=>t.name === 'run_code') && modules.some(name=>
      name === '@deepseek-ai/dsh-tool-registry-ptc' || name === 'dsh-flash-presets/hybrid')
    const direct = (tool:ToolDefinition) => registry.getAll(agent).some(t=>canonical(t) === tool)
    const exposed = (tool:ToolDefinition) => direct(tool) || program
    const sameLayer = (entry:Active) => roots.includes(entry.source) ? direct(entry.tool) : program && !direct(entry.tool)
    const deny:string[] = []
    for (const key of capabilities) {
      const factory = factories[key]
      const name = key === 'bash' && process.platform === 'win32' ? 'pwsh' : key
      const source = registry.getRegistration(name,agent)
      const view:View = state.view[key] = {active:false,reason:'unavailable',provider:source?.name ?? ''}
      if (settings[key] === 'off') { view.reason='off'; continue }
      if (!source || !exposed(source)) continue
      if (registry.getRegistration('dd_'+key,agent)) {view.reason='conflict';continue}
      const other = alternatives[key].filter(n=>registry.getRegistration(n,agent))
      if (other.length && settings[key] === 'yield') {view.reason='other';view.provider=other[0];continue}
      if (key === 'bash' ? !Object.hasOwn(source.parameters.properties ?? {},'workdir') || !modules.includes(`@deepseek-ai/dsh-tool-${name}`)
        : source.guidance?.order !== `TOOL_${key.toUpperCase()}`) {view.reason='custom';continue}
      if (!factory) {
        view.reason='not-ready'
        if (key === 'bash') requestShell?.()
        continue
      }
      const prior = previous.get(key)
      let active: Active
      if (prior && prior.source === source && prior.factory === factory && JSON.stringify(prior.settings) === JSON.stringify(settings)) active = prior
      else {
        const live = () => !closed && !queued && states.get(agent)?.tools.get(key) === active
        const kind = key === 'glob' || key === 'grep' ? key : 'text'
        function readAccess(exec:ToolRunContext, path:string, line:number) {
          const read = state.tools.get('read')?.source ?? registry.getRegistration('read',agent)
          if (!read || (!state.tools.has('read') && !exposed(read))) return
          const request = {...exec, name:'read', definition:read, arguments:{file_path:path,offset:line,limit:1}}
          if (!registry.checkGuards(request)) return request
        }
        const originalArgs = new WeakMap<ToolRunContext,unknown>()
        const tool = factory({ctx,original:source,options:settings,
          allowed(cap,exec) {
            if (exec.agent !== agent || !live()) return false
            return cap === 'read' ? !!readAccess(exec,'.',1) : state.tools.has(cap)
          },
          async preview(path,line,exec) {
            const request = readAccess(exec,path,line)
            if (!request || !live()) return false
            const gate = await ctx.waterfall(scopeTarget(registry,agent),'tools/pre-execute',request,async()=>({kind:'allow' as const}))
            return gate.kind === 'allow' && live()
          },
          invoke(args,exec,launch) {
            originalArgs.set(exec,args)
            return invoke(ctx,launch && key === 'bash'
              ? fastShell(ctx,source,launch.path,launch.command,live) : source,args,exec,live)
          },
          save(exec,text) {
            if (exec.host || exec.agent !== agent) return
            const args = originalArgs.get(exec) ?? exec.arguments
            const callId = exec.callId
            const authorize = async () => {
              const request = {agent, name, definition:source, arguments:args, callId, rootCallId:callId,
                token:Symbol() as ToolRunContext['token'],signal:ctx.fiber.signal}
              const gate = await ctx.waterfall(scopeTarget(registry,agent),'tools/pre-execute',request,async()=>({kind:'allow' as const}))
              return gate.kind === 'allow' && !registry.checkGuards(request)
            }
            const cursor = kind === 'text' ? undefined : (exec.arguments as {cursor?:string}).cursor
            return store.save(agent,text,settings,live,kind,{callId,authorize},cursor)
          },
          load: (exec,ref) => exec.host || exec.agent !== agent ? undefined : store.authorized(agent,ref,kind),
        })
        const run = tool.execute
        const search = kind !== 'text' ? {...tool,name} : undefined
        active = { source,settings,factory,tool:{...tool, ...(key === 'read' ? {finalizeContent:finalizeRead} : {}), async execute(args,exec) {
          if (!live() || exec.agent !== agent) throw Error('Tool no longer available in this session')
          if (exec.host && key !== 'read') throw Error('Unsupported execution host; no local fallback')
          if (search) return invoke(ctx,search,args,exec,live)
          const blocked = registry.checkGuards({...exec,name,definition:source})
          if (blocked) throw Error(blocked.reason)
          return run(args,exec)
        }}}
      }
      state.tools.set(key,active)
      if (registry.getRegistration(active.tool.name,agent) !== active.tool || !sameLayer(active)) {
        state.tools.delete(key); view.reason='filtered'; continue
      }
      deny.push(name)
      view.active = true; view.reason='ready'; view.provider=active.tool.name
    }
    if (deny.length) {
      const scoped = agent.ctx.get('tools')
      if (!scoped) throw Error('会话工具服务不可用')
      state.unmask = scoped.restrict({deny})
    }
    for (const entry of state.tools.values()) {
      if (registry.getRegistration(entry.source.name,agent) || !sameLayer(entry)) throw Error('Tool mapping changed while applying restrictions')
    }
  }

  function release(agent:Agent) {
    const state = states.get(agent)
    states.delete(agent)
    store.release(agent)
    state?.unmask?.()
  }
  function refresh() {
    if (closed || busy) return
    queued = false
    busy = true
    try {
      for (const agent of agents.list()) {
        const state = states.get(agent) ?? {tools:new Map(),view:{}}
        states.set(agent,state)
        try { update(agent,state) } catch (error) {
          release(agent)
          ctx.logger.warn('白日梦保留原工具：%s',error instanceof Error ? error.message : '无法确认工具权限')
        }
      }
    } finally { busy = false }
  }
  function schedule() {
    if (busy || queued || closed) return
    queued = true
    queueMicrotask(()=>{if (queued) refresh()})
  }
  const off = [ctx.on('tools/change',schedule),ctx.on('agent/created',()=>{refresh();return undefined}),
    ctx.on('agent/disposed',({agent})=>release(agent))]
  function dispose() {
    if (closed) return
    closed = true
    for (const stop of off) stop()
    for (const agent of states.keys()) release(agent)
    include()
  }
  ctx.effect(()=>dispose)
  refresh()
  return {dispose, refresh, status:(agent:Agent)=>states.get(agent)?.view ?? {}, recall:(agent:Agent,ref:string,callId:string)=>store.authorized(agent,ref,'text',callId)}
}
