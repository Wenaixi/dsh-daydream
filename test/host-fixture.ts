import { Context } from '@deepseek-ai/cordis'
import Tools from '@deepseek-ai/dsh-tools'
import { NativeToolRegistry, ToolStep } from '@deepseek-ai/dsh-tools/pipeline'
import { PtcToolRegistry } from '@deepseek-ai/dsh-tool-registry-ptc'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { createScope } from '@deepseek-ai/dsh-scope'
import Prompt from '@deepseek-ai/dsh-system-prompt'
import { LocalFileSystem } from '@deepseek-ai/dsh-fs-local'
import * as observation from '@deepseek-ai/dsh-fs-observation-policy'
import * as fsTools from '@deepseek-ai/dsh-tool-fs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'

export async function fixture(t, mode = 'native', sharedDir?: string) {
  const ctx = new Context()
  ctx.logger.level = 0
  const dir = sharedDir ?? await mkdtemp(join(tmpdir(), 'dd-test-'))
  const file = join(dir,'中文 sample.txt')
  t.after(async () => {
    try { await ctx.fiber.dispose() } finally {
      if (!sharedDir && dir.startsWith(join(tmpdir(),'dd-test-'))) await rm(dir,{recursive:true,force:true})
    }
  })
  if (!sharedDir) await writeFile(file,'first\r\n第二行\n')
  ctx.provide('sessionProjections', {async register() {return {stateOf:()=>({sections:[],complete:false,needsRebuild:false}),dispose(){}}}})
  ctx.provide('workingDirectory',{get:()=>dir, ensure:async()=>dir})
  await ctx.plugin(Prompt,{})
  await ctx.plugin(Tools,{})
  await ctx.plugin(LocalFileSystem,{cwd:dir})
  await ctx.plugin(observation,{})
  const parent = {}
  const preset = createScope(ctx,parent)
  const agent = {session:{id:randomUUID(),header:{cwd:dir},append(){},firstLiveSeq:0},status:'idle'}
  agent.ctx = createScope(ctx,agent,{parent}).ctx
  const id = 'custom-' + randomUUID()
  const agents = [agent]
  ctx.provide('agents',{list:()=>agents,get:id=>agents.find(a=>a.session.id===id)})
  const modules = [fsTools.name, mode === 'native' ? 'tool-registry-native':'tool-registry-ptc'].map(x=>({moduleName:`@deepseek-ai/dsh-${x}`}))
  ctx.provide('agentPresets',{composedPreset:()=>id,inspectCompositions:()=>[{id,modules}],serviceFor:()=>undefined})
  await preset.ctx.plugin(fsTools,{readImage:false})
  const tools = ctx.get('tools')
  const root = mode === 'native' ? new NativeToolRegistry() : new PtcToolRegistry(ctx,{name:'run_code',runtime:{language:'typescript',programFormat:'function-body'}})
  preset.ctx.get('tools').setRoot(root)
  const names = () => tools.getAll(agent).map(t=>t.name)
  const call = (name,args) => executeModelToolFixture(ctx,{agent,name,arguments:args,callId:randomUUID(),signal:new AbortController().signal,toolStep:ToolStep.capture(tools,agent)})
  return {ctx,dir,file,agent,agents,parent,root,names,call,tools,id,preset}
}
