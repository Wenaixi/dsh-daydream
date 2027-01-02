import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry/remote'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { TypertClientRemote } from '@deepseek-ai/dsh-typert-protocol'
import type { AgentPresetRow } from '@deepseek-ai/dsh-agent-preset-registry/types'
import React, { useEffect, useId, useState, useSyncExternalStore } from 'react'
import { choices, modeKeys, options, ranges, type Preferences } from '../options.ts'
import { edit, rebase, safeMode, save, triggerTokens, type Field } from './settings-draft.ts'
import { openInspector, useCurrentSession, type UseSessions } from './inspector.tsx'
import { type Client, observe, readStatus, useCopy } from './inspect-data.ts'

const labels = {
  read: ['读取文件', 'Read files'], glob: ['查找文件', 'Find files'], grep: ['搜索内容', 'Search text'], bash: ['执行命令', 'Run commands'],
  prefer: ['白日梦优先', 'Prefer Daydream'], yield: ['其他插件优先', 'Prefer other plugins'], off: ['不参与', 'Leave unchanged'],
  detail: ['工具结果详略', 'Tool output'], balanced: ['均衡', 'Balanced'], brief: ['精简', 'Brief'], full: ['详细', 'Detailed'],
  scope: ['搜索范围', 'Search scope'], project: ['遵守项目忽略规则', 'Respect project ignores'], all: ['包含被忽略的文件', 'Include ignored files'],
  shell: ['命令解释器', 'Shell'], auto: ['自动选择', 'Automatic'], niubash: ['Niubash', 'Niubash'], system: ['系统 Bash', 'System Bash'],
  context: ['匹配前后各显示几行', 'Lines around each match'], globLimit: ['每页文件数', 'Files per page'], grepLimit: ['每页命中数', 'Matches per page'],
  parallel: ['同时读取文件数', 'Parallel reads'], readLimit: ['单次读取字符上限', 'Characters per read'], waitMs: ['前台等待（毫秒，0 跟随 DSH）', 'Foreground wait (ms, 0 uses DSH)'],
  cacheMiB: ['回看空间（MiB）', 'Replay memory (MiB)'], cacheHours: ['回看时长（小时）', 'Replay duration (hours)'],
  plan: ['关键任务', 'Key decisions'], assess: ['先查证，再提请评审', 'Investigate and request review'], native: ['跟随 DSH', 'Follow DSH'], light: ['仅提醒澄清', 'Clarification hint only'],
  ratio: ['整理触发比例（%）', 'Compaction threshold (%)'], retainTokens: ['保留近期原文（Token，0 跟随 DSH）', 'Keep recent text (tokens, 0 uses DSH)'],
  saved: ['已保存并核对。下一步重新判定工具偏好，权限收紧立即生效。', 'Saved and verified. Tools are reassessed next step. Tighter permissions apply immediately.'],
  conflict: ['其他地方已修改设置。草稿仍在，重新载入会放弃本次编辑。', 'Settings changed elsewhere. Your draft is intact. Reload to discard it.'],
  failed: ['保存失败，草稿仍在。请检查连接后重试。', 'Save failed. Your draft is intact. Check the connection and retry.'],
  mismatch: ['回读与草稿不一致。请重新载入核对。', 'The saved settings differ from the draft. Reload to check.'],
  invalid: ['请核对各模式的范围。原文保留量须小于实际触发量。', 'Check the ranges in each mode. Retention must be below the effective threshold.'],
  unchanged: ['没有更改。', 'No changes.'], saving: ['正在保存…', 'Saving…'], dirty: ['尚未保存', 'Unsaved changes'],
} as const

const reasons: Record<string, [string, string]> = {
  ready: ['已接管', 'Active'], unavailable: ['当前模式不可用', 'Unavailable in this mode'], off: ['已关闭', 'Off'],
  'not-ready': ['引擎未就绪', 'Engine not ready'], conflict: ['工具名冲突', 'Tool name conflict'],
  other: ['使用其他插件', 'Using another plugin'], custom: ['保留自定义工具', 'Custom tool preserved'], filtered: ['受模式限制', 'Restricted by mode'],
}

const policyEnglish: Record<string, string> = {
  '沿用原生计划': 'Using DSH planning', '原生计划服务不可用': 'DSH planning unavailable', '仅提示澄清关键选择': 'Clarification hint only',
  '研判已排队，等待原生计划生效': 'Waiting for DSH planning', '原生计划研判': 'Assessment in DSH planning',
  '宿主整理策略或计量服务不可用': 'Compaction or token counting unavailable', '宿主已关闭自动整理': 'DSH auto-compaction is off',
  '等待首次模型请求': 'Waiting for the first model request', '切换模型时由宿主整理': 'DSH handles model changes',
  '缺少当前路由容量': 'Unknown context window', '摘要预算不足': 'Not enough room for a summary',
  '原文保留量须小于触发量': 'Retention must be below the threshold', '跟随原生整理': 'Using DSH compaction',
  '目标不早于原生整理线，仅原生策略生效': 'DSH already compacts at or before this threshold', '本步已检查': 'Already checked this step',
  '宿主已处理本步或历史发生变化': 'DSH handled this step or history changed', '已达原生整理线，交由宿主处理': 'DSH threshold reached',
  '未达提前整理线': 'Below the early threshold', '没有稳定且已回答的范围': 'No stable answered range',
  '已提前整理': 'Compacted early', '提前整理失败，未重试': 'Early compaction failed; no retry',
}

const style = `
.dd-settings{color:var(--dsw-alias-label-primary);line-height:1.55;overflow-wrap:anywhere;min-width:0}
.dd-settings fieldset{margin:0;border:0;padding:0;min-inline-size:0}
.dd-settings :is(summary,legend){font-weight:600;padding:12px 0 4px}
.dd-settings :is(summary,button,select){cursor:pointer}
.dd-settings :is(input:not([type=range],[type=checkbox]),button,select){background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);padding:6px 10px;color:inherit;font:inherit;max-width:100%;box-sizing:border-box}
.dd-settings :is(input,select,button,summary):focus-visible{outline:2px solid var(--dsw-alias-state-business-primary);outline-offset:2px}
.dd-settings button[type=submit]:enabled{color:var(--dsw-alias-state-business-primary);border-color:currentColor;font-weight:600}
.dd-settings :disabled:not(fieldset){opacity:.6;cursor:default}
.dd-settings :is(p,small){color:var(--dsw-alias-label-secondary);margin:5px 0}
.dd-settings .dd-row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:9px 0;border-bottom:1px solid var(--dsw-alias-border-l2)}
.dd-settings .dd-row>label:first-child{flex:1 1 12rem}
.dd-settings input[type=number]{width:7rem}
.dd-settings input[type=range]{min-width:0;max-width:100%;flex:1 1 9rem}
.dd-settings code{white-space:pre-wrap}
@media(pointer:coarse){.dd-settings :is(button,summary,input:not([type=checkbox]),select){min-height:48px;font-size:max(1rem,1em)}}`

type State = { preset?: string; tools?: Record<string, { provider: string; reason: string }>; policy?: Record<string, unknown> }

function Settings({ ctx, form, useSessions }: { ctx: Context; form: ConfigForm<Preferences>; useSessions: UseSessions }) {
  const id = useId()
  const snapshot = useSyncExternalStore(fn => form.subscribe(fn), () => form.getSnapshot())
  const t = useCopy(ctx as Client)
  const zh = t('zh', 'en') === 'zh'
  const label = (key: keyof typeof labels) => labels[key][zh ? 0 : 1]
  const [mode, setMode] = useState('')
  const [presets, setPresets] = useState<readonly AgentPresetRow[]>([])
  const [pending, setPending] = useState<{ base: Preferences; revision: number; draft: Preferences }>()
  const [status, setStatus] = useState<Awaited<ReturnType<typeof save>> | 'saving' | 'dirty'>()
  const [report, setReport] = useState<{ session: string; state: State }>()
  const [refresh, setRefresh] = useState(0)
  const session = useCurrentSession(useSessions)
  const state = report?.session === session ? report?.state : undefined
  const policy = state?.policy
  const explain = (text: unknown) => typeof text === 'string' ? zh ? text : policyEnglish[text] ?? text : '—'
  const sameMode = mode !== '' && mode === state?.preset
  const noCompaction = sameMode && policy?.compactionAvailable === false && policy.compactionReason !== '原文保留量须小于触发量'
  const runtime = { preset: state?.preset,
    contextWindow: typeof policy?.contextWindow === 'number' ? policy.contextWindow : undefined,
    nativeThresholdTokens: typeof policy?.nativeThresholdTokens === 'number' ? policy.nativeThresholdTokens : undefined }
  useEffect(() => {
    const watcher = ctx.inject(['remote:agentPresets'], scope => {
      scope.effect(() => {
        const release = observe(async () => {
          const { remote } = scope as Context & { remote: TypertClientRemote }
          const result = await remote.agentPresets.list()
          return result.ok ? result.value.presets.filter(row => safeMode(row.id)) : []
        }, rows => setPresets(rows ?? []))
        return () => { release(); setPresets([]); setMode('') }
      })
    })
    return () => { void watcher.dispose() }
  }, [ctx])
  useEffect(() => {
    setReport(undefined)
    if (session) return observe(signal => readStatus(ctx, session, signal), state => {
      if (state) setReport({ session, state })
    })
  }, [ctx, session, snapshot.revision, refresh])

  const draft = pending?.draft ?? snapshot.value ?? {}
  const layer = mode ? draft.modes?.[mode] : draft.defaults
  const current = options(draft, mode)
  const saved = options(snapshot.value, mode)
  const blocked = snapshot.status !== 'ready' || !snapshot.writable || snapshot.revision === undefined || !snapshot.value
  const conflict = pending && pending.revision !== snapshot.revision && status !== 'saving'
  function update(next: Preferences) {
    if (blocked || !snapshot.value || snapshot.revision === undefined) return
    setPending({ base: pending?.base ?? snapshot.value, revision: pending?.revision ?? snapshot.revision, draft: next })
    setStatus('dirty')
  }
  function change(key: Field, value?: number | string) { update(edit(draft, mode, key, value)) }
  async function submit() {
    if (!pending || blocked || conflict || status === 'saving') return
    setStatus('saving')
    const result = await save(form, pending.base, pending.revision, draft, runtime)
    if (result === 'saved' || result === 'unchanged') setPending(undefined)
    setStatus(result)
  }
  function row(key: Field) {
    const value = layer?.[key] ?? current[key]
    const name = `${id}-${key}`
    const list = choices[key as keyof typeof choices]
    const [, lower, max] = ranges[key as keyof typeof ranges] ?? []
    const min = key === 'ratio' ? 10 : lower
    const overridden = Object.hasOwn(layer ?? {}, key)
    return <div className="dd-row" key={key}>
      <label htmlFor={name}>{label(key)}<br/><small>{mode && !overridden ? t('继承全局 · ', 'Global · ') : ''}
        {list ? '' : `${min}–${max} · `}{t('已保存', 'Saved')}: {typeof saved[key] === 'string' ? label(saved[key] as keyof typeof labels) : saved[key]}</small></label>
      {list ? <select id={name} name={key} value={value} disabled={key === 'plan' && sameMode && policy?.planAvailable === false} onChange={e => change(key, e.currentTarget.value)}>
        {list.map(item => <option key={item} value={item}>{label(item)}</option>)}
      </select> : <>
        {key === 'ratio' && <input type="range" name="threshold" aria-label={label(key)} min={10} max={95} step={1}
          disabled={value === 0 || noCompaction} value={Number(value) || 10} aria-valuetext={Number(value) ? `${value}%` : label('native')} onChange={e => change(key, e.currentTarget.valueAsNumber)}/>}
        <input id={name} type="number" inputMode="numeric" required name={key} min={min} max={max} step={1}
          disabled={key === 'ratio' && (value === 0 || noCompaction) || key === 'retainTokens' && noCompaction} value={Number.isNaN(value) || key === 'ratio' && value === 0 ? '' : value}
          onChange={e => change(key, e.currentTarget.valueAsNumber)}/>
      </>}
      {mode && <button type="button" aria-label={`${overridden ? t('恢复继承', 'Inherit') : t('固定当前值', 'Pin value')} · ${label(key)}`}
        onClick={() => change(key, overridden ? undefined : value)}>{overridden ? t('恢复继承', 'Inherit') : t('固定当前值', 'Pin value')}</button>}
    </div>
  }
  const ratio = layer?.ratio ?? current.ratio
  const common = ['read', 'glob', 'grep', 'bash'] as const
  const number = (key: string) => typeof policy?.[key] === 'number' ? policy[key].toLocaleString() : '—'
  return <form className="dd-settings" aria-label={t('白日梦设置', 'Daydream settings')} onSubmit={e => { e.preventDefault(); void submit() }}>
    <style>{style}</style>
    <button type="button" onClick={() => openInspector(ctx)}>{t('打开会话检查器', 'Open session inspector')}</button>
    {session && <button type="button" onClick={()=>setRefresh(value=>value+1)}>{t('刷新状态','Refresh status')}</button>}
    {state ? <details><summary>{t('当前会话', 'Current session')} · {state.preset}</summary>
      {common.map(key => {
        const tool = state.tools?.[key]
        return <p key={key}>{label(key)} · {tool?.provider || '—'} · {tool ? reasons[tool.reason]?.[zh ? 0 : 1] ?? tool.reason : '—'}</p>
      })}
      <p>{t('模型容量 / 预留 / 上一步实际触发线 / 保留原文', 'Window / reserve / last step threshold / retained')} (Token): {['contextWindow', 'headroomTokens', 'thresholdTokens', 'retainTokens'].map(number).join(' / ')}</p>
      <p>{explain(policy?.planReason)} · {explain(policy?.compactionReason)}</p>
    </details> : <p>{t('当前会话待检测。下方是偏好，不代表已接管。', 'Session status pending. Preferences do not guarantee takeover.')}</p>}
    <fieldset disabled={blocked || status === 'saving'}><legend>{t('设置范围', 'Apply to')}</legend>
      <div className="dd-row"><label htmlFor={`${id}-scope`}>{t('全局或模式例外', 'Global or mode overrides')}</label>
        <select id={`${id}-scope`} name="mode" value={mode} onChange={e => setMode(e.currentTarget.value)}>
          <option value="">{t('全局默认', 'Global defaults')}</option>
          {presets.map(p => <option key={p.id} value={p.id}>{p.name ? `${p.name} · ${p.id}` : p.id}</option>)}
        </select>
        {!presets.length && <small>{t('未取得模式列表，已有例外将保留。', 'Modes unavailable. Saved overrides are preserved.')}</small>}
        {mode && <button type="button" disabled={!layer} onClick={() => update(modeKeys.reduce((v, k) => edit(v, mode, k), draft))}>{t('本模式全部继承', 'Reset this mode')}</button>}
      </div>
      <h3>{t('常用', 'Essentials')}</h3>
      <p>{t('其他插件优先：没有可用替代时仍可使用白日梦。不参与只关闭白日梦，不改变权限。', 'Other plugins take priority when available. Leaving a tool unchanged never alters permissions.')}</p>
      {common.map(row)}{row('detail')}
      <p>{t('本地示例', 'Local preview')} · {current.budget.toLocaleString()} {t('字符', 'characters')}<br/>
        <code>{current.detail === 'brief' ? 'src/app.ts:8' : current.detail === 'balanced' ? 'src/app.ts:8  start()' : 'src/app.ts\n7  init()\n8  start()\n9  ready()'}</code></p>
      {!mode && <details><summary>{t('高级 · 搜索、读取与终端', 'Advanced · search, reading and shell')}</summary>
        {(['scope', 'context', 'globLimit', 'grepLimit', 'parallel', 'readLimit', 'shell', 'waitMs', 'cacheMiB', 'cacheHours'] as const).map(row)}
        <p>{t('回看空间或时长设为 0，关闭额外留存。', 'Set either replay limit to 0 to disable extra retention.')}</p>
      </details>}
      <h3>{t('计划与上下文', 'Planning and context')}</h3>
      {row('plan')}
      {sameMode && policy?.planAvailable === false && <p>{explain(policy.planReason)}</p>}
      <p>{t('历史工具裁剪由 DSH 管理。提前整理可能消耗 Token；已提交的摘要无法通过卸载还原。关闭后仍遵循 DSH 的整理策略。', 'DSH controls pruning of past tool output. Early summaries can cost tokens and cannot be undone by uninstalling. Turning this off keeps DSH compaction.')}</p>
      {noCompaction && <p>{explain(policy?.compactionReason)}</p>}
      <label htmlFor={`${id}-auto`}><input type="checkbox" disabled={noCompaction} id={`${id}-auto`} name="auto" checked={ratio !== 0} onChange={e => change('ratio', e.currentTarget.checked ? 75 : 0)}/> {t('自动提前整理对话', 'Compact conversations early')}</label>
      {row('ratio')}{row('retainTokens')}
      <p>{t('按当前会话和草稿预估触发量', 'Estimated trigger for this session with draft settings')}: {triggerTokens(options(draft, state?.preset).ratio, runtime)?.toLocaleString() ?? '—'} Token</p>
      <p>{t('实际触发时间不会晚于 DSH。保留量指近期原文，不是摘要长度。', 'DSH may compact earlier. Retention is original text, not summary length.')}</p>
    </fieldset>
    <div className="dd-row">
      <button type="submit" disabled={blocked || !pending || conflict || status === 'saving'}>{t('保存更改', 'Save changes')}</button>
      {conflict && <button type="button" disabled={blocked} onClick={() => {
        const { value, revision } = snapshot
        if (value && revision !== undefined) {
          setPending({ base: value, revision, draft: rebase(pending.base, draft, value) })
          setStatus('dirty')
        }
      }}>{t('在最新设置上重放改动', 'Reapply edits to latest settings')}</button>}
      <button type="button" disabled={!pending || status === 'saving'} onClick={() => { setPending(undefined); setStatus(undefined) }}>{t('放弃草稿并重新载入', 'Discard draft and reload')}</button>
      <span role="status">{blocked ? t('配置加载中或只读。', 'Loading or read-only.') : conflict ? label('conflict') : status && label(status)}</span>
    </div>
  </form>
}

export function installSettings(ctx: Context): void {
  ctx.inject(['configForms'], scope => {
    scope.effect(() => scope.configForms.whileServed(['dsh-daydream'], () => {
      const form = scope.configForms.get<Preferences>('dsh-daydream')
      const { slots } = ctx as Client
      return slots.register({ name: 'plugins.bundle.config', key: 'dsh-daydream' },
        ({ useSessions }: { useSessions: UseSessions }) => <Settings ctx={ctx} form={form} useSessions={useSessions}/>)
    }))
  })
}
