import assert from 'node:assert/strict'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { SearchWorkers } from '../src/search-worker.ts'

function host() {
  const jobs=[]
  const workers=new SearchWorkers({spawn(spec){
    const stdin=new PassThrough(),stdout=new PassThrough()
    const closed=Promise.withResolvers()
    const job={stdin,stdout,done:closed.promise,stopped:false,terminate(){
      job.stopped=true
      closed.resolve({exitCode:0,signal:null})
    }}
    stdin.on('data',data=>{
      if(data.toString()==='pending\n') return
      stdout.write(data.subarray(0,1))
      stdout.write(data.subarray(1))
    })
    jobs.push(job)
    return job
  }},'/app/dd-search')
  const a={session:{}},b={session:{}}
  const run=(agent=a,cwd='/a',data='查找',signal=new AbortController().signal)=>workers.query({agent,signal},cwd,data)
  return {jobs,workers,run,a,b}
}

test('按实际会话和目录复用，退出后无活动进程', async()=>{
  const {jobs,workers,run,a,b}=host()
  assert.equal(await run(),'查找')
  assert.equal(await run(a,'/a','next'),'next')
  assert.equal(jobs.length,1)
  await run(b)
  assert.equal(jobs.length,2)
  await run(a,'/new')
  assert.equal(jobs[0].stopped,true)
  a.session={}
  await run(a,'/new')
  assert.equal(jobs[2].stopped,true)
  workers.release(b)
  assert.ok(jobs[1].stopped)
  await workers.dispose()
  assert.ok(jobs.every(j=>j.stopped))
})

test('收到终止请求但尚未退出的进程仍由卸载等待',async()=>{
  const {jobs,workers,run,a}=host()
  await run()
  const terminate=jobs[0].terminate
  let requested=false,finished=false
  jobs[0].terminate=()=>{requested=true}
  workers.release(a)
  const draining=workers.dispose().then(()=>{finished=true})
  await new Promise(setImmediate)
  assert.equal(requested,true)
  assert.equal(finished,false)
  terminate()
  await draining
  assert.equal(finished,true)
})

test('响应帧 16 MiB 临界按字节计，超一字节只关本次进程',async()=>{
  const {jobs,workers,run,a}=host()
  for(const delta of [-1,0,1]) {
    const pending=run(a,'/a','pending')
    const bytes=16*1024*1024+delta
    jobs[0].stdout.write(Buffer.alloc(bytes,97))
    jobs[0].stdout.write('\n')
    if(delta<=0) assert.equal((await pending).length,bytes)
    else await assert.rejects(pending,/提前退出/)
  }
  assert.equal(jobs.length,1)
  assert.equal(jobs[0].stopped,true)
  await workers.dispose()
})

test('忙碌时让出并发，取消不复用或重发已交给进程的请求',async()=>{
  const {jobs,workers,run,a}=host()
  const ctrl=new AbortController()
  const active=run(a,'/a','pending',ctrl.signal)
  assert.equal(run(),undefined)
  ctrl.abort()
  await assert.rejects(active,{name:'AbortError'})
  assert.equal(jobs.length,1)
  assert.ok(jobs[0].stopped)
  assert.equal(await run(),'查找')
  assert.equal(jobs.length,2)
  await workers.dispose()
})

test('管道异常时只销毁出错的进程，忙碌及满池不排队',async()=>{
  const {jobs,workers,run,a}=host()
  const active=run(a,'/a','pending')
  for(let i=0;i<3;i++) await run({session:{}})
  assert.equal(run({session:{}}),undefined)
  jobs[0].stdout.write('one\ntwo\n')
  await assert.rejects(active,/提前退出/)
  assert.deepEqual(jobs.map(j=>j.stopped),[true,false,false,false])
  assert.equal(await run(),'查找')
  await workers.dispose()
})

test('空闲期限从最后一次响应起算，到期后按需重建',async t=>{
  t.mock.timers.enable({apis:['setTimeout']})
  const {jobs,workers,run}=host()
  await run()
  t.mock.timers.tick(14_999)
  await run()
  t.mock.timers.tick(14_999)
  assert.equal(jobs.length,1)
  assert.equal(jobs[0].stopped,false)
  t.mock.timers.tick(1)
  assert.equal(jobs[0].stopped,true)
  await run()
  assert.equal(jobs.length,2)
  await workers.dispose()
})
