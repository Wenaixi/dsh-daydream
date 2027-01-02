import test from 'node:test'
import assert from 'node:assert/strict'
import { ResultStore } from '../src/results.ts'
import { options } from '../src/options.ts'

test('512 条满额时先释放过期项，不挤掉仍有效的早期结果',()=>{
  let now=0
  const store=new ResultStore(()=>now)
  const owner={session:{}}
  const put=(text,hours=24)=>store.save(owner,text,options({defaults:{cacheHours:hours}}),()=>true)
  const first=put('still here')
  for(let i=1;i<511;i++) put(String(i))
  assert.equal(store.load(owner,first),'still here')
  const short=put('expires first',1)
  assert.equal(store.load(owner,first),'still here')
  now=3600000
  put('replace expired')
  assert.equal(store.load(owner,short),undefined)
  assert.equal(store.load(owner,first),'still here')
  put('evict oldest')
  assert.equal(store.load(owner,first),undefined)
})

test('只允许同一会话、分支和授权状态下的原持有者回看', () => {
  const store = new ResultStore()
  const owner = { session: {} }
  let permitted = true
  const ref = store.save(owner, 'content', options({}), () => permitted)
  assert.match(ref, /^dd:/)
  assert.equal(store.load(owner, ref), 'content')
  assert.equal(store.load({ ...owner }, ref), undefined)
  const session = owner.session
  owner.session = {}
  assert.equal(store.load(owner, ref), undefined)
  owner.session = session
  permitted = false
  assert.equal(store.load(owner, ref), undefined)
  store.release(owner)
  permitted = true
  assert.equal(store.load(owner, ref), undefined)
})

test('关闭留存、过期与字节上限按最早项淘汰', () => {
  let now = 1
  const store = new ResultStore(() => now)
  const owner = { session: {} }
  const put = (s, limit = 1) => store.save(owner, s, options({ defaults: { cacheHours: 1, cacheMiB: limit } }), () => true)
  assert.equal(put('none', 0), undefined)
  const first = put('旧'.repeat(300000))
  const next = put('新'.repeat(100000))
  assert.ok(first && next)
  assert.equal(store.load(owner, first), undefined)
  assert.ok(store.load(owner, next))
  now += 3600000
  assert.equal(store.load(owner, next), undefined)
})
