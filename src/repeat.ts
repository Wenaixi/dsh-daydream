import { hash } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'

type Evidence = { generation: number; calls: Map<string,string>; seen: Map<string,string>; epoch: number }
const digest = (text:string) => hash('sha256',text)

// 只保留直接调用的内容指纹。程序内返回值、历史记录或模型自述都不是已送达的证明。
export function trackReads(ctx:Context) {
  let records = new WeakMap<Agent,Evidence>()
  function current(agent:Agent) {
    const generation = agent.session.surface?.contentGeneration
    if (!Number.isSafeInteger(generation)) return
    const old = records.get(agent)
    if (old?.generation === generation) return old
    const state:Evidence = {generation,calls:new Map(),seen:new Map(),epoch:0}
    records.set(agent,state)
    return state
  }
  function proof(messages:GenerateOptions['messages'],state:Evidence) {
    const seen = new Map<string,string>()
    for (const msg of messages.slice(-160)) {
      if (msg.role !== 'tool' || msg.isError || !msg.id || msg.source?.callId !== msg.toolCallId) continue
      const fingerprint = state.calls.get(msg.toolCallId)
      if (!fingerprint || msg.content.length !== 1) continue
      const block = msg.content[0]
      if (block.type === 'text' && fingerprint === digest(block.text)) seen.set(fingerprint,msg.id)
    }
    return seen
  }
  ctx.on('llm/stream', async function* (input,next) {
    if (input.purpose) {yield* next(); return}
    const owners = input.sessionId ? ctx.agents.list().filter(a=>a.session.id === input.sessionId) : []
    if (!owners.length) records = new WeakMap()
    else if (owners.length > 1) for (const agent of owners) records.delete(agent)
    const owner = owners[0]
    const state = owner && records.get(owner)
    if (!state) {yield* next();return}
    const epoch = ++state.epoch
    state.seen.clear()
    const before = proof(input.messages,state)
    let finished = false
    for await (const chunk of next()) {
      if (chunk.type === 'finish') finished = chunk.reason.kind === 'stop' || chunk.reason.kind === 'tool-calls'
      yield chunk
    }
    if (!finished || input.signal?.aborted || state.epoch !== epoch || current(owner) !== state) return
    const after = proof(input.messages,state)
    for (const [key,id] of before) if (after.get(key) === id) state.seen.set(key,id)
  },{global:true})
  const finalize: NonNullable<ToolDefinition['finalizeContent']> = (exec,result) => {
    const agent = exec.agent
    if (!agent || exec.parent || exec.host || result.isError || result.content.length !== 1) return
    const block = result.content[0]
    if (block.type !== 'text' || block.text.length < 512 || (result.meta as {complete?:boolean})?.complete !== true) return
    const state = current(agent)
    if (!state) return
    const key = digest(block.text)
    const id = state.seen.get(key)
    if (id && !(exec.arguments as {full?:boolean}).full && proof(agent.session.deriveMessages(),state).get(key) === id) {
      return [{type:'text',text:`Unchanged since ${id}. Use full:true to display again.`}]
    }
    if (state.calls.size >= 32) state.calls.delete(state.calls.keys().next().value!)
    state.calls.set(exec.callId,key)
  }
  return finalize
}
