import type { Context, Volatile } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-settings'
import z from '@deepseek-ai/schemastery'
import { mountTools } from './admission.ts'
import { choices, modeKeys, options, ranges, type Preferences } from './options.ts'
import { readTool } from './read.ts'
import { globTool, grepTool } from './search.ts'
import { shellTool } from './shell.ts'
import { resolveNiubash } from './niubash.ts'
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
  const binding = mountTools(ctx,resolve,factories)
  ctx.inject(['fs','subprocess','workingDirectory'], scope => {
    factories.glob = env => globTool({...env,ctx:scope})
    factories.grep = env => grepTool({...env,ctx:scope})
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
  installReports(ctx,agent=>({preset:preset(agent) ?? '', tools:binding.status(agent),policy:policyStatus(agent)}),binding.recall)
  const windows = process.platform === 'win32'
  let niu:string | undefined
  function configureShell() {
    const choice = config.defaults.get().shell ?? 'auto'
    const wantsNiu = choice === 'niubash' || (choice === 'auto' && windows)
    if (wantsNiu && niu) factories.bash = env => shellTool(env,niu)
    else if (!windows && !wantsNiu) factories.bash = env => shellTool(env)
    else delete factories.bash
    binding.refresh()
  }
  ctx.on('settings/document-updated', ns=>{ if (ns === name) configureShell() })
  ctx.on('agent-preset/selected',binding.refresh)
  ctx.on('internal/update',(next:Live)=>{config=next; configureShell()})
  if (windows || config.defaults.get().shell === 'niubash') niu = await resolveNiubash()
  if (!ctx.fiber.signal.aborted) configureShell()
}

export default { name, inject, Config, apply }
