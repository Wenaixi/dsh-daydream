import test from 'node:test'
import assert from 'node:assert/strict'
import { options } from '../src/options.ts'
import { readTool } from '../src/read.ts'

function fixture() {
  const calls = []
  const tool = readTool({ options: options({}), original: {}, allowed: () => true,
    load: (_exec, ref) => ref === 'dd:ok' ? 'zero\none\ntwo' : undefined,
    save: () => undefined,
    async invoke({file_path: path, offset, limit}) {
      calls.push([path,offset,limit])
      if (path === 'missing') throw Error('not found')
      return { path, offset, totalLines: 1000, lines: Array.from({length:limit}, (_,i) => ({ number: offset+i, text:'天地abc' })) }
    } })
  return { calls, run: (args, signal = new AbortController().signal) => tool.execute(args, {signal}) }
}

test('区间重叠只读一遍，独立失败仍能保留其余文件', async () => {
  const { run, calls } = fixture()
  const result = await run({files:[{file_path:'a',offset:3,limit:4},{file_path:'missing'}, {file_path:'a',offset:1,limit:4}]})
  assert.deepEqual(calls.filter(c => c[0] === 'a'), [['a',1,6]])
  assert.equal(result.complete, false)
  assert.deepEqual(result.files[0].lines.map(l => l.number), [1,2,3,4,5,6])
  assert.match(result.files[1].error, /not found/)
})

test('字节窗不切断汉字，分页不重跑，过期不误读文件', async () => {
  const {run, calls} = fixture()
  const cut = await run({file_path:'a',offset:1,limit:1,byteOffset:0,byteLimit:5})
  assert.equal(cut.files[0].lines[0].text, '天')
  assert.equal(cut.files[0].nextByte, 3)
  assert.equal((await run({ref:'dd:ok',offset:2,limit:1})).files[0].lines[0].text,'one')
  await assert.rejects(run({ref:'dd:gone'}))
  assert.equal(calls.length,1)
})

test('普通行被总预算截断也能带版本续读，不额外调用读取', async () => {
  const {run,calls} = fixture()
  const file_path='abc.txt'
  const first = await run({file_path,limit:1000})
  const {lines,nextByte,version} = first.files[0]
  assert.ok(nextByte && version)
  const last = lines.at(-1)
  const page = await run({file_path,offset:last.number,byteOffset:nextByte,version})
  assert.equal(last.text + page.files[0].lines[0].text,'天地abc')
  assert.equal(calls.length,2)
})

test('非法范围、多个来源和已取消的请求均不触发文件读取', async () => {
  const {run,calls} = fixture()
  for (const args of [{},{file_path:'a',limit:-1},{ref:'dd:ok',file_path:'a'},{files:Array(17).fill({file_path:'a'})},{files:[]},{file_path:'a',extra:1}]) await assert.rejects(run(args))
  await assert.rejects(run({file_path:'a'}, AbortSignal.abort()))
  assert.equal(calls.length,0)
})
