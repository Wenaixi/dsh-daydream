import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { fixture } from './host-fixture.ts'
import { mountTools } from '../src/admission.ts'
import { options } from '../src/options.ts'
import { readTool } from '../src/read.ts'

test('宿主截断标记不能当作长行原文，续读不可拼接新旧版本', async t=>{
  const {ctx,file,call}=await fixture(t)
  await writeFile(file,'a'.repeat(2500)+'target'+'z'.repeat(2000))
  mountTools(ctx,()=>options({}),{read:readTool})
  const args={file_path:file,offset:1,byteOffset:2500,byteLimit:6}
  const read = await call('dd_read',args)
  assert.equal(read.value?.files[0].lines[0].text,'target',JSON.stringify(read.error))
  const {version,nextByte}=read.value.files[0]
  assert.ok(version && nextByte===2506)
  await writeFile(file,'q'.repeat(4000))
  const changed=await call('dd_read',{...args,version,byteOffset:nextByte})
  assert.doesNotMatch(JSON.stringify(changed),/qqqq/)
  assert.match(JSON.stringify(changed),/changed|变化/)
})

for (const name of ['read','dd_read']) test(`${name} → 原生编辑，外部修改后拒绝过期写入`, async t => {
  const {ctx,names,call,file} = await fixture(t)
  if (name === 'dd_read') mountTools(ctx,()=>options({}),{read:readTool})
  assert.ok(names().includes(name),names().join(','))
  const read = await call(name,{file_path:file})
  assert.equal(read.isError,false,JSON.stringify(read))
  assert.match(read.content[0].text,/第二行/)
  const edit = (old_string,new_string) => call('edit',{file_path:file,old_string,new_string})
  const written = await edit('first','new')
  assert.equal(written.isError,false,JSON.stringify(written))
  assert.match(await readFile(file,'utf8'),/^new/)
  await writeFile(file,'changed by someone else\n')
  const stale = await edit('changed','lost')
  assert.equal(stale.isError,true)
  assert.equal(await readFile(file,'utf8'),'changed by someone else\n')
})
