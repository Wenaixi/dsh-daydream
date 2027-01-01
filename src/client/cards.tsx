import * as React from 'react'
import { type Client, observe, recall, textStyle, useCopy } from './inspect-data.ts'

interface CardProps {
  callId: string
  sessionId: string
  toolName: string
  phase: 'preparing' | 'start' | 'result'
  useDisclosure(): { expanded: boolean; toggle(): void }
  openFile(path: string, options: { line: number }): void
  inspect?: () => void
  block: {
    args: { text(key: string): string | undefined; value(key: string): unknown }
    content?: { type: string; text?: string }[]
    isError?: boolean
    parentCallId?: string
    meta?: { ref?: unknown; cursor?: unknown }
  }
}

export function recallRef(meta: CardProps['block']['meta']) {
  const ref = /^dd:[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i
  return typeof meta?.ref === 'string' && ref.test(meta.ref) ? meta.ref : undefined
}

function Original({ client, id, token, callId }: { client: Client; id: string; token: string; callId: string }) {
  const t = useCopy(client)
  const [value, setValue] = React.useState<string | null>()
  React.useEffect(() => observe<string | null>(signal => recall(client, id, token, callId, signal), setValue), [client, id, token, callId])
  return <pre style={textStyle} role="status" tabIndex={0}>{value === undefined ? t('读取中…', 'Loading…') :
    value ?? t('原文已过期或不可访问。', 'The original is unavailable or expired.')}</pre>
}

export function ToolCard({ client, sessionId, callId, toolName, phase, block, useDisclosure, openFile, inspect }: CardProps & { client: Client }) {
  const t = useCopy(client)
  const { expanded, toggle } = useDisclosure()
  const [original, setOriginal] = React.useState(false)
  const args = block.args
  const path = args.text('file_path')
  const label = args.text('description') || path || args.text('pattern') || args.text('path')
  const ready = phase === 'result'
  const text = expanded && ready ? block.content?.filter(c => c.type === 'text').map(c => c.text).join('\n') ?? '' : ''
  const token = expanded && ready && callId && recallRef(block.meta)
  const files = args.value('files')
  const targets = path ? [{ file_path: path, offset: args.value('offset') }] : Array.isArray(files) ? files.slice(0, 16) : []
  return <div style={{ minWidth: 0, fontSize: 'inherit', overflowWrap: 'anywhere' }}>
    <button type="button" aria-expanded={expanded} onClick={() => { toggle(); setOriginal(false) }}
      style={{ textAlign: 'start', maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', cursor: 'pointer' }}>
      {expanded ? '▾' : '▸'} {toolName} {block.isError ? t('失败', 'Failed') : ready ? '' : t('处理中…', 'Working…')} {label}
    </button>
    {expanded && <div style={{ paddingInlineStart: 12 }}>
      {ready && targets.map((item, i) => typeof item?.file_path === 'string' && <button type="button" key={i}
        onClick={() => openFile(item.file_path, { line: Number.isSafeInteger(item.offset) && item.offset > 0 ? item.offset : 1 })}>
        {item.file_path}:{item.offset > 0 ? item.offset : 1}</button>)}
      {ready && <><div>{block.parentCallId ? t('工具返回给程序', 'Tool result for program') : t('工具返回', 'Tool result')}</div>
        <pre tabIndex={0} style={textStyle}>{text || t('无文本', 'No text')}</pre>
        <small>{block.parentCallId && t('程序最终输出：未知 · ', 'Program output: unknown · ')}{t('模型实际收到的内容：未知', 'Model input: unknown')}</small></>}
      <div>{inspect && <button type="button" onClick={inspect}>{t('查看轨迹', 'View trace')}</button>}
        {token && <button type="button" aria-expanded={original} onClick={() => setOriginal(!original)}>{original ? t('收起原文', 'Hide original') : t('回看原文', 'View original')}</button>}</div>
      {token && original && <Original key={sessionId + token} client={client} id={sessionId} token={token} callId={callId} />}
    </div>}
  </div>
}

export function installCards(client: Client) {
  const name = 'tool.call.toolview'
  return client.slots.inject(name, () => {
    const disposers = ['dd_read', 'dd_glob', 'dd_grep', 'dd_bash'].map(key =>
      client.slots.register({ name, key }, (props: CardProps) => <ToolCard {...props} client={client} />))
    return () => disposers.forEach(dispose => dispose())
  })
}
