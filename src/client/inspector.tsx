import * as React from 'react'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-client-commands/client'
import type { Inspection } from '../report.ts'
import { type Client, observe, readReport, useCopy } from './inspect-data.ts'
import { Jobs } from './inspect-jobs.tsx'
import { installCards } from './cards.tsx'

type Sessions = { byId: Record<string, { retainedBy: { mainView?: number } }> }
export type UseSessions = (select: (state: Sessions) => string | undefined) => string | undefined
export function useCurrentSession(useSessions: UseSessions) {
  return useSessions(({ byId }) => Object.keys(byId).find(id => byId[id].retainedBy.mainView))
}

const openers = new WeakMap<Context, () => void>()
export function openInspector(ctx: Context): void { openers.get(ctx)?.() }

function Report({ client, id, page }: { client: Client; id: string; page: number }) {
  const t = useCopy(client)
  const [data, setData] = React.useState<Inspection | null>()
  React.useEffect(() => observe<Inspection>(signal => readReport(client, id, signal), setData), [client, id])
  if (!data) return <p role="status">{data === null ? t('无法读取报告，请检查会话权限或重试。', 'Report unavailable. Check session access or retry.') : t('读取中…', 'Loading…')}</p>
  const unknown = t('未知', 'Unknown')
  const usage = (u: Inspection['usage']) => <dl>
    <dt>{t('输入 Token', 'Input tokens')}</dt><dd>{u.input ?? unknown}</dd>
    <dt>{t('输出 Token', 'Output tokens')}</dt><dd>{u.output ?? unknown}</dd>
    <dt>{t('缓存读取', 'Cache read')}</dt><dd>{u.cacheRead ?? unknown}</dd>
    <dt>{t('缓存写入', 'Cache write')}</dt><dd>{u.cacheWrite ?? unknown}</dd>
  </dl>
  const status = { passed: t('通过', 'Passed'), failed: t('失败', 'Failed'), unknown,
    completed: t('已标记完成', 'Marked complete'), pending: t('待办', 'Pending'), in_progress: t('进行中', 'In progress') }
  return <>
    {data.truncated && <p>{t('仅统计最近的事件：', 'Recent events only: ')}{data.events}</p>}
    {page === 0 && <>
      <dl><dt>{t('会话模式', 'Session preset')}</dt><dd>{typeof data.state.preset === 'string' ? data.state.preset : unknown}</dd>
        <dt>{t('本机搜索引擎', 'Local search engine')}</dt><dd>{data.state.searchBackend === 'dd-search' ? 'dd-search · Rust' : data.state.searchBackend === 'ripgrep' ? 'ripgrep' : unknown}</dd>
        <dt>{t('分支事件', 'Branch events')}</dt><dd>{data.events}</dd>
        <dt>{t('步骤', 'Steps')}</dt><dd>{data.steps}</dd>
        <dt>{t('压缩次数', 'Compactions')}</dt><dd>{data.compactions}</dd></dl>
      {usage(data.usage)}<details><summary>{t('摘要用量', 'Summary usage')}</summary>{usage(data.summaryUsage)}</details>
    </>}
    {page === 1 && <><dl>
      <dt>{t('直接调用', 'Direct calls')}</dt><dd>{data.calls}</dd>
      <dt>{t('PTC 子调用', 'PTC child calls')}</dt><dd>{data.children}</dd>
      <dt>{t('失败', 'Failures')}</dt><dd>{data.failed}</dd>
      <dt>{t('外层工具累计耗时', 'Cumulative top-level time')}</dt><dd>{data.timed ? `${(data.toolMs/1000).toFixed(2)} s` : unknown}</dd>
      <dt>{t('模型请求重试', 'Model request retries')}</dt><dd>{data.retries}</dd>
      <dt>{t('历史裁剪次数', 'History prunes')}</dt><dd>{data.prunes}</dd>
      <dt>{t('五分钟内同段重读', 'Same range reread within 5 min')}</dt><dd>{data.repeatedReads}</dd>
      <dt>{t('其中压缩后重读', 'Of those, after compaction')}</dt><dd>{data.afterCompaction}</dd>
    </dl><small>{t('重读可能是为了核实修改，不能据此判断浪费。', 'Rereads may verify changes and do not prove waste.')}</small></>}
    {page === 2 && <Jobs client={client} id={id} history={data.jobs} />}
    {page === 3 && <>{data.checks.length === 0 && <p>{t('暂无待办证据', 'No checklist evidence')}</p>}
      {data.checks.map(check => <p key={check.index}>#{check.index} · {status[check.todoStatus]} · {t('命令', 'Command')}: {status[check.status]}
        {check.exitCode !== null && ` (${t('退出码', 'exit')} ${check.exitCode})`}</p>)}
      <small>{t('仅核对已记录的退出状态，不执行命令。', 'Only recorded exit evidence is checked. No commands are run.')}</small></>}
  </>
}

const css = `
.dd-inspector{pointer-events:auto;color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);width:min(32rem,92vw);max-height:85dvh;overflow:auto;overflow-wrap:anywhere;padding:16px;box-sizing:border-box;margin:auto;line-height:1.55}
.dd-inspector header,.dd-inspector nav{display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:10px}
.dd-inspector strong{flex:1}
.dd-inspector button,.dd-inspector summary{cursor:pointer;color:inherit;font:inherit;padding:5px 8px;text-align:start}
.dd-inspector [aria-pressed=true]{color:var(--dsw-alias-state-business-primary);box-shadow:inset 0 -2px currentColor}
.dd-inspector :focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:1px}
.dd-inspector dl{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px;margin:12px 0;font-variant-numeric:tabular-nums}
.dd-inspector dd{margin:0;text-align:end}
.dd-inspector small,.dd-inspector dt{color:var(--dsw-alias-label-secondary)}
@media(pointer:coarse){.dd-inspector button,.dd-inspector summary{min-height:44px}}`

function Panel({ client, useSessions, close }: { client: Client; useSessions: UseSessions; close: () => void }) {
  const dialog = React.useRef<HTMLDialogElement>(null)
  const session = useCurrentSession(useSessions)
  const [page, select] = React.useState(0)
  const [revision, refresh] = React.useState(0)
  const t = useCopy(client)
  React.useLayoutEffect(() => {
    const node = dialog.current!
    node.showModal()
    return () => node.close()
  }, [])
  const title = t('会话检查器', 'Session inspector')
  return <dialog ref={dialog} className="dd-inspector" aria-label={title} onCancel={close}>
    <style>{css}</style>
    <header><strong>{title}</strong><button type="button" onClick={() => refresh(n => n + 1)}>{t('刷新', 'Refresh')}</button>
      <button type="button" onClick={close}>{t('关闭', 'Close')}</button></header>
    <nav aria-label={title}>{[t('概览', 'Overview'), t('效率', 'Efficiency'), t('任务', 'Jobs'), t('验收', 'Checks')].map((name, i) =>
      <button type="button" key={i} aria-pressed={page === i} onClick={() => select(i)}>{name}</button>)}</nav>
    {session ? <Report key={`${session}:${revision}`} client={client} id={session} page={page} /> :
      <p role="status">{t('请先选择会话。', 'Select a session first.')}</p>}
  </dialog>
}

export function installInspector(ctx: Context): void {
  const client = ctx as Client
  ctx.effect(() => installCards(client))
  ctx.effect(() => client.slots.inject('shell.overlay', () => client.slots.register(
    { name: 'shell.overlay', id: 'dsh-daydream' }, function Overlay({ useSessions }: { useSessions: UseSessions }) {
      const [open, setOpen] = React.useState(false)
      React.useLayoutEffect(() => {
        openers.set(ctx, () => setOpen(true))
        return () => { openers.delete(ctx) }
      }, [])
      return open ? <Panel client={client} useSessions={useSessions} close={() => setOpen(false)} /> : null
    },
  )))
  ctx.inject(['commandUi'], scope => {
    const commands = scope.commandUi
    // shortcut: rc.1 仅在内部目录提供同步冲突查询，宿主公开查询接口后替换。
    const { directory } = commands as typeof commands & { directory?: { resolve(id: string, name: string): unknown } }
    try {
      commands.register({ name: 'dd', description: () => client.locale.getSnapshot().active.startsWith('zh') ? '打开会话检查器' : 'Open session inspector',
        available: ({ sessionId }) => !!sessionId && !directory?.resolve(sessionId, 'dd'),
        ui: { kind: 'action', run: () => openInspector(ctx) } })
    } catch (error) {
      if (!(error instanceof Error && error.message.includes('duplicate contribution for /dd'))) throw error
    }
  })
}
