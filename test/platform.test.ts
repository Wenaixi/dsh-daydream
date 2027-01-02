import assert from 'node:assert/strict'
import test from 'node:test'
import { release } from '../src/niu-runtime.ts'
import manifest from '../package.json' with {type:'json'}

const targets = ['win32-x64','win32-arm64','linux-x64','linux-arm64','darwin-x64','darwin-arm64']

test('把异平台或截断程序改名也不能通过校验',async()=>{
  const {checkBinary}=await import('../scripts/verify-binary.mjs')
  const elf=Buffer.alloc(64)
  elf.write('7f454c460201','hex')
  elf.writeUInt16LE(62,18)
  checkBinary(elf,'linux-x64')
  for(const target of targets.slice(0,2).concat(targets.slice(3))) assert.throws(()=>checkBinary(elf,target))
  assert.throws(()=>checkBinary(elf.subarray(0,8),'linux-x64'))
})

test('统一入口不夹带任何平台的本地文件',()=>{
  assert.deepEqual(manifest.files.filter(path=>path.startsWith('lib/')),['lib/index.js','lib/client.js'])
  assert.ok(!manifest.files.some(path=>/^(?:runtime|payload)(?:\/|$)/.test(path)))
})

test('六个目标各自锁定 1.5.10 归档与解包树，不加载近似架构',()=>{
  const pins = targets.map(release)
  assert.equal(new Set(pins.map(s=>s.digest)).size,6)
  assert.equal(new Set(pins.map(s=>s.tree)).size,6)
  for (const pin of pins) assert.match(pin.name,/^niubash-v1\.5\.10-/)
  assert.throws(()=>release('linux-arm'))
  assert.throws(()=>release('linux-x64-musl'))
})

test('离线和平台依赖使用相同目标，禁止多目标、跨架构或版本漂移',async()=>{
  const { checkTarget } = await import('../src/payload.ts')
  for(const target of targets) {
    const [os,cpu] = target.split('-')
    const pkg = {version:'1.2.3',os:[os],cpu:[cpu],...(os==='linux'?{libc:['glibc']}:{})}
    checkTarget(pkg,target,'1.2.3')
    assert.throws(()=>checkTarget(pkg,target,'1.2.4'))
    assert.throws(()=>checkTarget({...pkg,cpu:['x64','arm64']},target,'1.2.3'))
    assert.throws(()=>checkTarget({...pkg,cpu:[cpu==='x64'?'arm64':'x64']},target,'1.2.3'))
    if(os==='linux') assert.throws(()=>checkTarget({...pkg,libc:['musl']},target,'1.2.3'))
  }
})
