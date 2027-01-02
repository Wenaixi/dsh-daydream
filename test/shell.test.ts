import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assertSupportedJsonSchema, validateJsonSchemaValue } from '@deepseek-ai/dsh-tools'
import type { ToolDefinition, ToolRunContext } from '@deepseek-ai/dsh-tools'
import { options } from '../src/options.ts'
import type { ToolEnv } from '../src/contracts.ts'

import { shellTool } from '../src/shell.ts'
const exec = { signal: new AbortController().signal } as ToolRunContext
const args = { description: '输出测试文本', command: 'echo ok' }
const stream = (text = '') => ({ text, truncated: false })
const done = { kind: 'foreground', cwd: '.', stdout: stream('ok'), stderr: stream(), exitCode: 0, signal: null, timedOut: false, aborted: false, timeoutMs: 30 }
function fixture(value: unknown = done, name = 'bash') {
  const calls: unknown[] = [], saved: string[] = []
  const original: ToolDefinition = {
    name, description: '', parameters: { type: 'object', properties: { command: { type: 'string' }, description: { type: 'string' }, timeoutMs: { type: 'number' }, workdir: { type: 'string' } }, required: ['description', 'command'] },
    output: { schema: { type: 'object' }, render(_, raw) {
      if ((raw as { kind: string }).kind === 'promoted') {
        const v = raw as { output: string; jobId: string }
        return [{ type: 'text', text: `${v.output}\n[still running: ${v.jobId}]` }]
      }
      const v = raw as typeof done
      return [{ type: 'text', text: v.stdout.text + (v.stderr.text ? '\n[stderr]\n' + v.stderr.text : '') + (v.exitCode ? `\n[exit code: ${v.exitCode}]` : '') }]
    } }, execute: async () => assert.fail('绕过了原权限管线'),
  }
  const env: ToolEnv = {
    ctx: {} as ToolEnv['ctx'], options: options({}), original, allowed: () => true,
    async invoke(input, context) { assert.equal(context, exec); calls.push(input); if (value instanceof Error) throw value; return value },
    save(_, text) { saved.push(text); return 'dd:abc' }, load: () => saved[0],
  }
  return { env, calls, saved }
}

test('脚本调用沿用宿主终端投影，不展示解释器路径和包装命令',()=>{
  const {env}=fixture()
  const projected=[]
  env.original.presentCall=input=>{
    projected.push(input)
    return {card:'terminal',title:input.command}
  }
  const tool=shellTool(env,'/private/niu')
  const request={script_path:'a b.sh',description:'运行脚本',workdir:'repo'}
  assert.deepEqual(tool.presentCall(request),{card:'terminal',title:'a b.sh'})
  assert.deepEqual(projected,[{command:'a b.sh',description:'运行脚本',workdir:'repo'}])
  assert.equal(request.script_path,'a b.sh')
  assert.deepEqual(tool.presentCall(args),{card:'terminal',title:'echo ok'})
})

test('系统 Bash 单次调用，保留原生值并同步终态，不声明宿主没有的后台能力', async () => {
  const { env, calls } = fixture()
  const tool = shellTool(env)
  assert.equal(tool.name, 'dd_bash')
  assert.equal(Object.hasOwn(tool.parameters.properties!, 'run_in_background'), false)
  const value = await tool.execute(args, exec) as typeof done
  assert.deepEqual(calls, [args])
  assert.deepEqual(value, { ...done, started: true, status: 'completed' })
  assertSupportedJsonSchema(tool.output.schema)
  assert.deepEqual(validateJsonSchemaValue(tool.output.schema, value), [])
  assert.equal((tool.output.presentationMeta!(args, value) as Record<string, unknown>).status, 'completed')
  assert.deepEqual(tool.output.render(args, value), [{ type: 'text', text: 'ok' }])
})

test('拒批和未知异常不重放，已取消、撤权、非法参数零启动', async () => {
  const refusal = new Error('rejected')
  const { env, calls } = fixture(refusal)
  const tool = shellTool(env)
  await assert.rejects(tool.execute(args, exec), e => e === refusal)
  await assert.rejects(tool.execute(args, { ...exec, signal: AbortSignal.abort() }), { name: 'AbortError' })
  for (const bad of [{ ...args, script_path: 'x' }, { description: 'x' }, { ...args, command: ' ' }, { ...args, timeoutMs: -1 }, { ...args, run_in_background: true }, { ...args, sandbox_permissions: 'danger-full-access' }]) await assert.rejects(tool.execute(bad, exec))
  env.allowed = () => false
  await assert.rejects(tool.execute(args, exec))
  assert.equal(calls.length, 1)
})

test('脚本路径作为字面参数交给同一宿主，不提前读取；显式等待优先', async () => {
  const { env, calls } = fixture()
  env.options.waitMs = 80
  const tool = shellTool(env)
  await tool.execute({ description: 'x', script_path: "-a'b;echo BAD", workdir: 'sub' }, exec)
  await tool.execute({ ...args, timeoutMs: 31 }, exec)
  assert.deepEqual(calls, [{ description: 'x', workdir: 'sub', command: "exec bash -- '-a'\\''b;echo BAD'", timeoutMs: 80 }, { ...args, timeoutMs: 31 }])
})

test('pwsh 无已验证引擎或远端目标时拒绝执行', async () => {
  const { env, calls } = fixture(done, 'pwsh')
  await assert.rejects(async () => shellTool(env).execute(args, exec))
  await assert.rejects(async () => shellTool(env, process.execPath).execute(args, { ...exec, host: {} } as ToolRunContext))
  assert.equal(calls.length, 0)
})

test('真实 pwsh 启动器逐字传入脚本路径，清理启动环境并原样退出', { skip: process.platform !== 'win32' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dd-shell-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { env, calls } = fixture(done, 'pwsh')
  const tool = shellTool(env, process.execPath)
  const payload = `x'\"; $(exit 8) ’ ‘ $env:HOME \` \n二`
  await tool.execute({ description: 'x', script_path: payload }, exec)
  const command = (calls[0] as { command: string }).command
  const probe = command.replace(`& '${process.execPath}'`, `& '${process.execPath}' -e 'console.log(JSON.stringify([process.argv[1],process.env.NIU_ENV,process.env.BASH_ENV]));process.exit(17)' --`)
  const child = spawnSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', probe], { cwd: dir, encoding: 'utf8', env: { ...process.env, DSH_HOME: dir, HOME: dir, USERPROFILE: dir, NIU_ENV: 'bad', BASH_ENV: 'bad' } })
  assert.equal(child.status, 17, child.stderr)
  assert.deepEqual(JSON.parse(child.stdout), [payload, null, null])
})

test('超时原任务交接、后台受理、准备超时与命令失败不混淆', async () => {
  for (const [value, status, started] of [
    [{ kind: 'promoted', jobId: 'j1', output: 'partial', timeoutMs: 10, cwd: '.' }, 'promoted', true],
    [{ kind: 'background', jobId: 'j2', cwd: '.' }, 'background', null],
    [{ ...done, timedOut: true, exitCode: null }, 'timedOut', null],
    [{ ...done, exitCode: 17 }, 'nonzero', true],
    [{ ...done, exitCode: null, signal: 'SIGTERM' }, 'signaled', true],
    [{ ...done, sandbox: { runnerFailed: true } }, 'runnerFailed', false],
  ] as const) {
    const { env, calls } = fixture(value)
    const tool = shellTool(env)
    const result = await tool.execute(args, exec) as Record<string, string>
    const meta = tool.output.presentationMeta!(args, result) as Record<string, unknown>
    assert.equal(meta.status, status); assert.equal(meta.started, started)
    if ('jobId' in value) assert.equal(meta.jobId, value.jobId)
    if (status === 'promoted') { assert.equal(result.output, 'partial'); assert.equal(meta.timedOut, true) }
    assert.equal(calls.length, 1)
  }
})

test('只有成功且可回看的长 JSON 才精简，保留 stderr 和程序原值', async () => {
  const json = JSON.stringify({ rows: Array(200).fill('a') }, null, 16)
  for (const [exitCode, cache] of [[0, true], [0, false], [1, true]] as const) {
    const { env, saved } = fixture({ ...done, stdout: stream(json), stderr: stream('warning'), exitCode })
    env.options.budget = 1800
    if (!cache) env.save = () => undefined
    const tool = shellTool(env)
    const value = await tool.execute(args, exec) as typeof done
    const text = (tool.output.render(args, value)[0] as { text: string }).text
    assert.equal(value.stdout.text, json); assert.match(text, /warning/)
    if (!exitCode && cache) {
      assert.match(text, /ref: dd:abc$/); assert.ok(saved[0].includes(json)); assert.ok(text.includes(JSON.stringify(JSON.parse(json))))
    } else assert.ok(!text.includes(JSON.stringify(JSON.parse(json))))
    if (exitCode) assert.match(text, /exit code: 1/)
  }
})

test('长行首尾与中间错误都保留，Unicode 字符不拆断；存储错误不导致命令重放', async () => {
  const text = '开头' + '𠮷'.repeat(900) + ' error: first ' + '𠮷'.repeat(900) + '结尾'
  const { env, calls } = fixture({ ...done, stdout: stream(text), exitCode: 2 })
  env.options.budget = 500
  env.save = () => { throw new Error('cache unavailable') }
  const tool = shellTool(env)
  const result = await tool.execute(args, exec) as typeof done
  const output = (tool.output.render(args, result)[0] as { text: string }).text
  assert.match(output, /^开头.*省略.*error: first.*省略.*结尾.*exit code: 2/s)
  assert.ok(output.isWellFormed()); assert.ok(Array.from(output).length <= 500)
  assert.equal(calls.length, 1)
})

test('成功构建只折叠已识别的进度，保留警告和跳过计数', async () => {
  const text = 'warning: preserve\n' + '[ 25%] Building CXX object dir/file.o\n'.repeat(200) + 'tests: 3 failed, 4 skipped\n[100%] Built target app\n'
  const { env } = fixture({ ...done, stdout: stream(text) })
  env.options.budget = 500
  const tool = shellTool(env)
  const result = await tool.execute(args, exec) as typeof done
  const output = (tool.output.render(args, result)[0] as { text: string }).text
  assert.match(output, /warning: preserve.*3 failed, 4 skipped.*Built target app.*ref: dd:abc/s)
  assert.doesNotMatch(output, /Building CXX/)
})

test('交接时长日志可回看，不截掉任务 ID，不替程序消费游标', async () => {
  const value = { kind: 'promoted', output: 'start\n' + 'a'.repeat(8000), jobId: 'j-123', cwd: '.', timeoutMs: 20 }
  const { env, saved } = fixture(value)
  env.options.budget = 500
  const tool = shellTool(env)
  const result = await tool.execute(args, exec) as typeof value
  assert.equal(result.output, value.output)
  assert.equal(saved[0]?.startsWith(value.output), true)
  const output = (tool.output.render(args, result)[0] as { text: string }).text
  assert.match(output, /^start.*省略.*still running: j-123.*ref: dd:abc$/s)
  assert.ok(output.length <= 500)
})
