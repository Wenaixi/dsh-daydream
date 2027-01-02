import assert from 'node:assert/strict'
import test from 'node:test'
import { observe, readStatus, useCurrentSession } from '../src/client/status.ts'

test('只选择主视图会话，不把首项或侧栏当作当前会话',()=>{
  const byId={A:{retainedBy:{recentViews:1}},B:{retainedBy:{mainView:1}}}
  const current=()=>useCurrentSession(select=>select({byId}))
  assert.equal(current(),'B')
  byId.B.retainedBy.mainView=0
  assert.equal(current(),undefined)
})

test('关闭后中止请求，迟到的结果不能显示',async()=>{
  const pending=Promise.withResolvers<string>()
  const values=[]
  let signal
  const stop=observe(async s=>{signal=s;return pending.promise},value=>values.push(value))
  stop()
  assert.equal(signal.aborted,true)
  pending.resolve('旧会话')
  await new Promise(setImmediate)
  assert.deepEqual(values,[])
})

test('只挂载 status，首次失败可重试、共用在途挂载且不回退到其他接口',async()=>{
  const disposers=[], calls=[]
  let mounts=0,releases=0
  const ctx={effect:fn=>disposers.push(fn()),remote:{async $mount({descriptors}) {
    assert.deepEqual(descriptors.map(d=>d.method),['status'])
    if(++mounts===1) throw Error('断开')
    return async()=>{releases++}
  }},get:key=>key==='remote:daydream'?{status:async(id,signal)=>{
    calls.push([id,signal])
    return id==='A'?{ok:true,value:{preset:'mode'}}:{ok:false}
  }}:undefined}
  const signal=new AbortController().signal
  await assert.rejects(readStatus(ctx,'A',signal),/断开/)
  await Promise.all([readStatus(ctx,'A',signal).then(v=>assert.equal(v.preset,'mode')),assert.rejects(readStatus(ctx,'B',signal))])
  assert.deepEqual(calls,[['A',signal],['B',signal]])
  assert.equal(mounts,2)
  await Promise.all(disposers.map(fn=>fn()))
  assert.equal(releases,1)
})
