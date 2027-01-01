import assert from 'node:assert/strict'
import test from 'node:test'
import { decodeSearch, runSearch, type SearchRequest } from '../src/native-search.ts'

const query:SearchRequest = {tool:'grep',root:'src',filters:[],scope:'project',pattern:'x',view:'content',context:0,stopAfter:0}
const frame = {v:1,complete:true,total:1,groups:[{path:'src/a',rows:[{line:1,text:'x',byteOffset:0}]}]}

test('版本、完整性、路径和相邻行权限均在响应端复核',()=>{
  assert.deepEqual(decodeSearch(JSON.stringify(frame),query).matches,[{path:'src/a',line:1,text:'x',byteOffset:0}])
  for (const patch of [
    {v:2},{total:0},{complete:false},{groups:[{path:'src/../a',rows:frame.groups[0].rows}]},
    {groups:[{path:'another/a',rows:frame.groups[0].rows}]},
    {groups:[{path:'src/.Git/config',rows:frame.groups[0].rows}]},
    {groups:[{path:'src/a',rows:[{line:1,text:'adjacent'}]}],total:0},
  ]) assert.throws(()=>decodeSearch(JSON.stringify({...frame,...patch}),query))
})

test('损坏响应、进程退出、取消和中途撤权均只启动一次',async()=>{
  for (const failure of ['truncated','syntax','exit','abort','revoked']) {
    const controller = new AbortController()
    let starts=0
    const env = {allowed:()=>failure!=='revoked',ctx:{subprocess:{spawn(spec){
      starts++
      assert.equal(spec.signal,controller.signal)
      assert.deepEqual(spec.argv,['engine'])
      assert.equal(JSON.parse(spec.stdio.stdin.data).pattern,'x')
      if (failure==='abort') controller.abort()
      return {done:Promise.resolve({exitCode:failure==='exit'?1:0}),collected:{stdout:{readFrom:()=>({
        text:failure==='syntax'?'not JSON':JSON.stringify(frame),lossy:failure==='truncated',
      })}}}
    }}}}
    await assert.rejects(runSearch(env,{signal:controller.signal},'engine',process.cwd(),query))
    assert.equal(starts,1)
  }
})
