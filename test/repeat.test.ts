import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './host-fixture.ts'
import { writeFile } from 'node:fs/promises'
import { mountTools } from '../src/admission.ts'
import { options } from '../src/options.ts'
import { readTool } from '../src/read.ts'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'

test('实际发送过且仍可见的同一段只省去展示，不跳过读取、不影响程序值', async t => {
  const {ctx,file,agent} = await fixture(t)
  await writeFile(file,'中'.repeat(640))
  agent.session.surface = {contentGeneration:0}
  let history = []
  agent.session.deriveMessages = ()=>history
  const binding = mountTools(ctx,()=>options({}),{read:readTool})
  const read = (callId,extra={}) => executeModelToolFixture(ctx,{agent,callId,signal:new AbortController().signal,name:'dd_read',arguments:{file_path:file,...extra}})
  const first = await read('one')
  history = [{id:'m1',role:'tool',source:{callId:'one'},toolCallId:'one',content:first.content,isError:false}]
  const send = async (messages,reason='stop') => {
    const stream = ctx.waterfall('llm/stream',{messages,sessionId:agent.session.id},async function*(){yield {type:'finish',reason:{kind:reason}}})
    for await (const part of stream) assert.equal(part.type,'finish')
  }
  assert.deepEqual((await read('no-proof')).content,first.content)
  await send([{role:'user',content:first.content}])
  assert.deepEqual((await read('wrong-role')).content,first.content)
  await send(history,'aborted')
  assert.deepEqual((await read('interrupted')).content,first.content)
  await send(history)
  const repeated = await read('two')
  assert.deepEqual(repeated.value,first.value)
  assert.match(repeated.content[0].text,/m1/)
  assert.ok(repeated.content[0].text.length < 150)
  assert.deepEqual((await read('full',{full:true})).content,first.content)
  agent.session.surface.contentGeneration++
  assert.deepEqual((await read('pruned')).content,first.content)
  await writeFile(file,'新'.repeat(640))
  assert.match((await read('changed')).content[0].text,/新/)
  binding.dispose()
})
