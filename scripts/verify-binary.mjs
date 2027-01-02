import assert from 'node:assert/strict'

export function checkBinary(bytes,target) {
  const [os,arch] = target.split('-')
  assert.ok(arch==='x64' || arch==='arm64')
  const arm = arch==='arm64'
  if(os==='win32') {
    assert.equal(bytes.readUInt16LE(0),0x5a4d)
    const offset=bytes.readUInt32LE(60)
    assert.equal(bytes.readUInt32LE(offset),0x4550)
    assert.equal(bytes.readUInt16LE(offset+4),arm?0xaa64:0x8664,target)
  } else if(os==='linux') {
    assert.equal(bytes.subarray(0,6).toString('hex'),'7f454c460201')
    assert.equal(bytes.readUInt16LE(18),arm?183:62,target)
  } else {
    assert.equal(os,'darwin')
    assert.equal(bytes.readUInt32LE(0),0xfeedfacf)
    assert.equal(bytes.readUInt32LE(4),arm?0x100000c:0x1000007,target)
  }
}
