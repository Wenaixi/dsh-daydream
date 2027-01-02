import type { Context, Volatile } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'
import { mountTools } from './admission.ts'
import { choices, modeKeys, options, ranges, type Preferences } from './options.ts'
import { readTool } from './read.ts'
import { globTool, grepTool } from './search.ts'
import { bundledSearch } from './native-search.ts'
import { SearchWorkers } from './search-worker.ts'
import { shellTool } from './shell.ts'
import { resolveNiubash } from './niubash.ts'
import { engineReason, engineSelection, type EngineStatus } from './engine.ts'
import { installPolicy, policyStatus } from './policy.ts'
import { installReports } from './report.ts'

const fields = Object.fromEntries([
  ...Object.entries(choices).map(([key, values]) => [key,z.union([...values])] as const),
  ...Object.entries(ranges).map(([key,[,min,max]]) => [key,z.natural().min(min).max(max)] as const),
])
const mode = z.object(Object.fromEntries(modeKeys.map(key => [key,fields[key]])))
export const Config = z.object({
  defaults: z.object(fields).default({}).volatile(),
  modes: z.dict(mode).default({}).volatile(),
})
type Live = { [K in keyof Required<Preferences>]: Volatile<NonNullable<Preferences[K]>> }
export const name = 'dsh-daydream'
export const inject = ['tools','agents']

export async function apply(ctx: Context, config: Live) {
  const preset = (agent:Agent) => ctx.get('agentPresets')?.composedPreset(agent.ctx) ?? agent.session.header.agentPreset
  const resolve = (agent:Agent) => options({defaults:config.defaults.get(),modes:config.modes.get()},preset(agent))
  const factories = {read: readTool} as Parameters<typeof mountTools>[2]
  let shell:EngineStatus = {state:'pending',backend:'niubash'}
  let requested = false
  let preparing:Promise<string | undefined> | undefined
  const select = engineSelection(process.platform === 'win32',()=>preparing=resolveNiubash(),(engine,status)=>{
    shell = status
    if (!engine && !factories.bash) return
    if (engine) factories.bash = env => shellTool(env,engine === 'system' ? undefined : engine)
    else delete factories.bash
    binding.refresh()
  },ctx.fiber.signal)
  function selectShell() {
    if (!ctx.fiber.signal.aborted) void select(config.defaults.get().shell ?? choices.shell[0])
  }
  const binding = mountTools(ctx,resolve,factories,()=>{
    if (requested) return
    requested = true
    // 首次接管判定尚未结束，延后发布以免递归刷新。
    queueMicrotask(selectShell)
  })
  ctx.effect(()=>async()=>{ await preparing?.catch(()=>undefined) })
  let searchReason = 'unsupported'
  const searchBinary = await bundledSearch().catch(error=>{
    searchReason = engineReason(error)
    ctx.logger.warn('白日梦使用宿主搜索：%s',searchReason)
    return undefined
  })
  if (ctx.fiber.signal.aborted) return
  ctx.inject(['fs','subprocess','workingDirectory'], scope => {
    const searchWorkers = searchBinary ? new SearchWorkers(scope.subprocess,searchBinary) : undefined
    if (searchWorkers) {
      scope.effect(()=>()=>searchWorkers.dispose())
      scope.on('agent/disposed',({agent})=>searchWorkers.release(agent))
    }
    const backend = {ctx:scope,searchBinary,searchWorkers}
    factories.glob = env => globTool({...env,...backend})
    factories.grep = env => grepTool({...env,...backend})
    binding.refresh()
    scope.effect(()=>()=>{
      delete factories.glob
      delete factories.grep
      binding.refresh()
    })
  })
  ctx.inject(['settings'], scope => {
    scope.effect(()=>scope.settings.configure({auto:false},ctx.fiber))
  })
  installPolicy(ctx,resolve)
  const search:EngineStatus = searchBinary ? {state:'ready',backend:'dd-search'} : {state:'unavailable',backend:'dd-search',reason:searchReason}
  installReports(ctx,agent=>({preset:preset(agent) ?? '', engines:{shell,search}, searchBackend:searchBinary?'dd-search':'ripgrep', tools:binding.status(agent),policy:policyStatus(agent)}),binding.recall)
  function configure() {
    if (requested) selectShell()
    binding.refresh()
  }
  ctx.on('settings/document-updated', ns=>{ if (ns === name) void configure() })
  ctx.on('agent-preset/selected',binding.refresh)
  ctx.on('internal/update',(next:Live)=>{config=next; return configure()})
}

export default { name, inject, Config, apply }
