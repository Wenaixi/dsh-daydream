type Stream = { text: string; truncated: boolean }

function compact(text: string) {
  if (/^\s*[\[{]/.test(text)) {
    try { JSON.parse(text) } catch { return }
    // 不重新序列化数值或重复键，只移除字符串外的空白。
    return text.replace(/"(?:[^"\\]|\\.)*"|\s+/g, part => part.startsWith('"') ? part : '')
  }
  if (/^# tests \d+$/m.test(text) && /^# fail \d+$/m.test(text) && /^# skipped \d+$/m.test(text))
    return '[已折叠通过项]\n' + text.replace(/^ok \d+ - (?!.*# (?:SKIP|TODO)).*\r?\n/gim, '')
  if (/^\[100%\] Built target /m.test(text))
    return '[已折叠编译进度]\n' + text.replace(/^\[ *\d+%\] Building (?:CXX|C) object [^\r\n]+\.o(?:bj)?\r?\n/gm, '')
}

function excerpt(text: string, budget: number) {
  if (text.length <= budget) return text
  const chars = Array.from(text)
  const error = text.search(/^not ok |\b(?:error|fatal|failed|panic)\b/im)
  const width = Math.max(1, Math.floor((budget - 100) / (error < 0 ? 2 : 3)))
  const start = Array.from(text.slice(0, Math.max(0, error))).length - Math.floor(width / 4)
  const gap = (a: number, b: number) => `\n[…省略字符 ${a + 1}–${b}…]\n`
  const end = chars.length - width
  const middle = start > width && start + width < end
    ? gap(width, start) + chars.slice(start, start + width).join('') + gap(start + width, end) : gap(width, end)
  return chars.slice(0, width).join('') + middle + chars.slice(end).join('')
}

export function display(text: string, result: { status?: string; ref?: string; stdout?: Stream; stderr?: Stream }, budget: number) {
  const { status, ref, stdout, stderr } = result
  const suffix = ref ? `\nref: ${ref}` : ''
  const hint = status === 'runnerFailed' ? '\n沙箱未能启动命令，请检查执行器。'
    : ['timedOut', 'stopped', 'aborted', 'signaled', 'unknown'].includes(status ?? '') ? '\n请先核查副作用，勿自动重跑。' : ''
  const limit = budget - suffix.length - hint.length
  if (text.length <= limit) return text + hint + suffix
  if (stdout && !stdout.truncated && text.startsWith(stdout.text)) {
    const tail = text.slice(stdout.text.length)
    if (ref && status === 'completed' && !stderr?.truncated) {
      const short = compact(stdout.text)
      if (short && short.length + tail.length <= limit && Buffer.byteLength(short + tail + suffix) <= Buffer.byteLength(text) * 0.8)
        return short + tail + suffix
    }
    if (tail.length < limit / 2) return excerpt(stdout.text, limit - tail.length) + tail + hint + suffix
  }
  return excerpt(text, limit) + hint + suffix
}
