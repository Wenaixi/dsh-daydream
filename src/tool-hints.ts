import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { Capability } from './options.ts'

// 只响应 RC2 报告的缺失函数，不从命令输出或堆栈猜测工具名。
const missing = /^code run failed \(exception\): TypeError: tools\.(read|glob|grep|bash|pwsh) is not a function(?:\r?\n|$)/

export function installToolHints(ctx:Context, replacement:(agent:Agent,key:Capability)=>string|undefined) {
  const sent = new WeakMap<object,Set<string>>()
  return ctx.on('tools/post-execute',async (exec,result,next)=>{
    const decision=await next()
    const {agent,toolStep:step}=exec
    if (!agent || !step || exec.name!=='run_code' || exec.parent || !result.isError || exec.signal.aborted ||
        decision.kind!=='accept' || 'content' in decision || 'value' in decision) return decision
    const original=missing.exec(result.error.message)?.[1]
    if (!original || sent.get(step)?.has(original)) return decision
    const key=original==='pwsh'?'bash':original as Capability
    if (key==='bash' && original!==(process.platform==='win32'?'pwsh':'bash')) return decision
    const name=replacement(agent,key)
    if (!name || !step.declarations.some(t=>t.name==='run_code') || step.declarations.some(t=>t.name===name)) return decision
    const seen=sent.get(step) ?? new Set<string>()
    seen.add(original)
    sent.set(step,seen)
    const message=createUserMessage({source:{kind:'daydream-policy',form:'notice',summary:'白日梦工具入口'},
      content:[{type:'text',text:`本会话在 run_code 中使用 tools.${name}${key==='bash'?'（Bash 语法）':''}。先核实已完成的操作，不要重跑整个程序。`}]})
    return {...decision,additionalContexts:[...decision.additionalContexts ?? [],message]}
  })
}
