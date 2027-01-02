import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import test from 'node:test'

test('基准不把冷启动混入热态，严格超过一成才报回退', async () => {
  const { summarize, regression } = await import('../scripts/bench-resources.mjs')
  assert.deepEqual(summarize([3, 1, 4, 2]), {median: 2.5, p95: 4})
  assert.throws(() => summarize([]))
  assert.throws(() => summarize([1, NaN]))
  assert.equal(regression(100, 110), false)
  assert.equal(regression(100, 111), true)
  assert.equal(regression(0, 0), false)
  assert.equal(regression(0, 1), true)
})

test('测量进程能捕获两次采样之间退出的 CPU 密集型子进程', () => {
  const inner = `const start = process.cpuUsage(); while (process.cpuUsage(start).user < 120000) { Math.sqrt(Math.random()) }`
  const host = `require('node:child_process').execFileSync(process.execPath, ['-e', ${JSON.stringify(inner)}])`
  const result = spawnSync(process.platform === 'win32' ? 'python' : 'python3',
    ['scripts/measure-tree.py', '-', process.execPath, '-e', host], {encoding:'utf8',timeout:30000})
  assert.equal(result.status, 0, result.stderr || result.error?.message)
  const row = JSON.parse(result.stdout)
  assert.ok(row.treeCpuUs >= 100000, result.stdout)
  assert.ok(row.coverage === 'waited' || row.coverage === 'job')
})

test('终端报告逐次区分宿主 CPU 与未单独计量的子进程', {skip: !process.env.DD_SHELL_REPORT}, () => {
  const {n,samples} = JSON.parse(readFileSync(process.env.DD_SHELL_REPORT!, 'utf8'))
  const first = samples[0]
  const group = samples.filter(row=>row.layer===first.layer && row.name===first.name && row.test===first.test)
  assert.equal(group.filter(row=>row.round>0).length, n)
  for (const row of samples) {
    assert.equal(row.childCpuUs, null, '没有按调用统计子进程，须显式标为未测')
    assert.equal(row.hostCpuUs, row.userUs + row.systemUs)
  }
})
