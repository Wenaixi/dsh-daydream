import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent-preset-registry/remote'
import type { ConfigForm } from '@deepseek-ai/dsh-client-ui-settings/client'
import type { TypertClientRemote } from '@deepseek-ai/dsh-typert-protocol'
import type { AgentPresetRow } from '@deepseek-ai/dsh-agent-preset-registry/types'
import React, { useEffect, useId, useState, useSyncExternalStore } from 'react'
import { Button, Switch } from '@deepseek-ai/dsh-client-ui-primitives'
import type { EngineStatus } from '../engine.ts'
import { choices, modeKeys, options, ranges, type Preferences } from '../options.ts'
import { changes, edit, issue, loadState, rebase, safeMode, save, triggerTokens, type Field } from './settings-draft.ts'
import { openInspector, useCurrentSession, type UseSessions } from './inspector.tsx'
import { type Client, observe, readStatus, useCopy } from './inspect-data.ts'

const labels = {
  read: ['读取文件', 'Read files'], glob: ['查找文件', 'Find files'], grep: ['搜索内容', 'Search text'], bash: ['执行命令', 'Run commands'],
  prefer: ['白日梦优先', 'Prefer Daydream'], yield: ['其他插件优先', 'Prefer other plugins'], off: ['不参与', 'Leave unchanged'],
  detail: ['工具结果详略', 'Tool output'], balanced: ['均衡', 'Balanced'], brief: ['精简', 'Brief'], full: ['详细', 'Detailed'],
  scope: ['搜索范围', 'Search scope'], project: ['遵守项目忽略规则', 'Respect project ignores'], all: ['包含被忽略的文件', 'Include ignored files'],
  shell: ['命令解释器', 'Shell'], auto: ['自动（优先 Niubash）', 'Auto (Niubash first)'], niubash: ['Niubash', 'Niubash'], system: ['系统终端', 'System shell'],
  context: ['匹配前后各显示几行', 'Lines around each match'], globLimit: ['每页文件数', 'Files per page'], grepLimit: ['每页命中数', 'Matches per page'],
  parallel: ['同时读取文件数', 'Parallel reads'], readLimit: ['单次读取字符上限', 'Characters per read'], waitMs: ['前台等待（毫秒，0 跟随 DSH）', 'Foreground wait (ms, 0 uses DSH)'],
  cacheMiB: ['回看空间（MiB）', 'Replay memory (MiB)'], cacheHours: ['回看时长（小时）', 'Replay duration (hours)'],
  plan: ['关键任务', 'Key decisions'], assess: ['先查证，再提请评审', 'Investigate and request review'], native: ['跟随 DSH', 'Follow DSH'], light: ['仅提醒澄清', 'Clarification hint only'],
  ratio: ['整理触发比例（%）', 'Compaction threshold (%)'], retainTokens: ['保留近期原文（Token，0 跟随 DSH）', 'Keep recent text (tokens, 0 uses DSH)'],
  saved: ['已保存并核对。', 'Saved and verified.'],
  conflict: ['其他地方已修改设置。草稿仍在，重新载入会放弃本次编辑。', 'Settings changed elsewhere. Your draft is intact. Reload to discard it.'],
  failed: ['保存失败，草稿仍在。请检查连接后重试。', 'Save failed. Your draft is intact. Check the connection and retry.'],
  mismatch: ['回读与草稿不一致。请重新载入核对。', 'The saved settings differ from the draft. Reload to check.'],
  invalid: ['请修正标出的字段。', 'Correct the highlighted field.'],
  offline: ['配置读取失败，显示的值可能已过期。', 'Could not read settings. Displayed values may be stale.'],
  incomplete: ['配置数据不完整，暂时无法保存。', 'Settings are incomplete. Saving is disabled.'],
  unavailable: ['宿主未提供此配置。', 'These settings are unavailable.'],
  loading: ['正在读取配置…', 'Loading settings…'], readonly: ['此配置只读。', 'Settings are read-only.'],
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
.dd-settings{container:daydream / inline-size;color:var(--dsw-alias-label-primary);line-height:1.5;overflow-wrap:anywhere;min-width:0;font-variant-numeric:tabular-nums;--line:var(--dsw-alias-border-l2);--muted:var(--dsw-alias-label-secondary);--accent:var(--dsw-alias-state-business-primary)}
.dd-settings fieldset{margin:0;border:0;padding:0;min-inline-size:0}
.dd-settings legend{font-weight:600;font-size:1.06em;padding:0}
.dd-settings :is(summary,select){cursor:pointer}
.dd-settings :is(input[type=number],select){background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l3);border-radius:var(--dsw-radius-md);padding:7px 10px;color:inherit;font:inherit;min-width:0;max-width:100%;box-sizing:border-box;text-overflow:ellipsis}
.dd-settings :is(input,select,button,summary):focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.dd-settings :is(input,select):disabled{opacity:.65;cursor:default}
.dd-settings :is(p,small,dt){color:var(--muted);font-size:.92em;margin:0;line-height:1.5}
.dd-settings small{display:block;margin-block-start:2px}
.dd-settings .dd-head,.dd-settings .dd-actions,.dd-settings .dd-control{display:flex;flex-wrap:wrap;align-items:center;gap:6px;min-width:0}
.dd-settings .dd-head{justify-content:space-between;gap:10px}
.dd-settings .dd-head>strong{flex:1;min-width:8rem}
.dd-settings .dd-runtime{display:grid;grid-template-columns:1fr 1fr;gap:14px;margin:10px 0 20px;background:var(--dsw-alias-bg-layer-2);padding:14px 16px;border-radius:var(--dsw-radius-md)}
.dd-settings .dd-runtime>div{min-width:0}
.dd-settings .dd-runtime>div+div{border-inline-start:1px solid var(--dsw-alias-border-l3);padding-inline-start:16px}
.dd-settings dd{margin:3px 0 0;font-weight:600}
.dd-settings dd::before{content:'';display:inline-block;width:7px;height:7px;border-radius:50%;margin-inline-end:8px;background:var(--dsw-alias-label-tertiary);vertical-align:.12em}
.dd-settings dd[data-active=true]::before{background:var(--dsw-alias-state-success-primary)}
.dd-settings .dd-row{display:grid;grid-template-columns:minmax(8rem,1fr) minmax(0,auto);gap:6px 14px;align-items:center;padding-block:11px;border-bottom:1px solid var(--line)}
.dd-settings .dd-row:last-child{border:0}
.dd-settings .dd-row>div:first-child>label{font-weight:500}
.dd-settings .dd-control{justify-content:flex-end}
.dd-settings .dd-control select{width:13rem}
.dd-settings .dd-control select[name=mode]{width:19rem}
.dd-settings input[type=number]{width:7rem}
.dd-settings input[type=range]{min-width:0;max-width:10rem;flex:1 1 7rem;accent-color:var(--accent)}
.dd-settings details{border-top:1px solid var(--line);padding-block:2px}
.dd-settings summary{padding:13px 2px;font-weight:600}
.dd-settings summary::marker{color:var(--muted)}
.dd-settings summary:hover{color:var(--accent)}
.dd-settings details>p{margin-block:4px 12px}
.dd-settings code{white-space:pre-wrap;display:block;padding:10px;background:var(--dsw-alias-bg-layer-2);border-radius:var(--dsw-radius-sm);margin-bottom:14px}
.dd-settings .dd-change{color:var(--accent)}
.dd-settings .dd-error{color:var(--dsw-alias-label-error);grid-column:1/-1}
.dd-settings input:is(:user-invalid,[aria-invalid=true]){border-color:var(--dsw-alias-state-error-primary)}
.dd-settings .dd-save{padding-block:12px;background:var(--dsw-alias-bg-layer-1);border-top:1px solid var(--line)}
.dd-settings .dd-save .dd-actions{margin-top:8px;justify-content:flex-end}
.dd-settings :is(input,select,summary,button){scroll-margin-block:12px}
.dd-settings [role=status]:not(:empty){margin-block:8px}
@container daydream (max-width:31rem){.dd-settings .dd-row{grid-template-columns:minmax(0,1fr)}.dd-settings .dd-control{justify-content:flex-start}.dd-settings .dd-control select{width:100%}}
@container daydream (max-width:21rem){.dd-settings .dd-runtime{grid-template-columns:1fr}.dd-settings .dd-runtime>div+div{border:0;padding:0}}
@media(pointer:coarse){.dd-settings :is(button:not([role=switch]),summary,input,select){min-height:48px;font-size:max(1rem,1em)}}`

type State = { preset?: string; tools?: Record<string, { provider: string; reason: string; active:boolean; layer?:string }>; policy?: Record<string, unknown>;
  engines?: {shell:EngineStatus;search:EngineStatus}; searchBackend?:string }

const failures:Record<string,[string,string]> = {
  missing:['缺少平台包，请安装本机离线包。','Missing platform package. Install the matching archive.'],
  unsupported:['系统或架构不匹配，请核对安装包。','Check the OS and architecture of the package.'],
  integrity:['校验失败，请重新安装已验证的包。','Verification failed. Reinstall a verified package.'],
  permission:['请检查缓存目录的写入权限。','Check cache directory permissions.'],
  locked:['引擎正在被占用，请稍后重试。','Engine busy. Try again later.'],
  failed:['准备失败，请检查安装和缓存目录。','Check the installation and cache directory.'],
}

function Settings({ ctx, form, useSessions }: { ctx: Context; form: ConfigForm<Preferences>; useSessions: UseSessions }) {
  const id = useId()
  const snapshot = useSyncExternalStore(fn => form.subscribe(fn), () => form.getSnapshot())
  const mirror = ctx.configForms.describe()
  const described = useSyncExternalStore(fn => mirror.subscribe(fn), () => mirror.getSnapshot())
  const loading = loadState(snapshot, described)
  const t = useCopy(ctx as Client)
  const zh = t('zh', 'en') === 'zh'
  const label = (key: keyof typeof labels) => labels[key][zh ? 0 : 1]
  const [mode, setMode] = useState('')
  const [presets, setPresets] = useState<readonly AgentPresetRow[]>([])
  const [pending, setPending] = useState<{ base: Preferences; revision: number; draft: Preferences }>()
  const [status, setStatus] = useState<Awaited<ReturnType<typeof save>> | 'saving' | 'dirty'>()
  const [report, setReport] = useState<{ session: string; state: State | null }>()
  const [refresh, setRefresh] = useState(0)
  const [focus, setFocus] = useState<ReturnType<typeof issue>>()
  useEffect(() => {
    if (!focus) return
    const input = document.getElementById(`${id}-${focus.key}`)
    const group = input?.closest('details')
    if (group) group.open = true
    input?.focus()
    setFocus(undefined)
  }, [focus, id])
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
        return () => { release(); setPresets([]) }
      })
    })
    return () => { void watcher.dispose() }
  }, [ctx,refresh])
  useEffect(() => {
    setReport(undefined)
    if (session) return observe(signal => readStatus(ctx, session, signal), state => {
      setReport({session,state})
    })
  }, [ctx, session, snapshot.revision, refresh])

  const draft = pending?.draft ?? snapshot.value ?? {}
  const layer = mode ? draft.modes?.[mode] : draft.defaults
  const current = options(draft, mode)
  const blocked = loading !== 'ready'
  const invalid = pending && issue(draft, runtime)
  const conflict = !!pending && (pending.revision !== snapshot.revision || status==='conflict' || status==='mismatch' ||
    snapshot.value && changes(pending.base, snapshot.value).length > 0) && status !== 'saving'
  const edits = pending ? changes(pending.base,pending.draft) : []
  function update(next: Preferences) {
    if (blocked || !snapshot.value || snapshot.revision === undefined) return
    const base=pending?.base ?? snapshot.value
    const dirty=changes(base,next).length>0
    setPending(dirty ? {base,revision:pending?.revision ?? snapshot.revision,draft:next} : undefined)
    setStatus(dirty ? status === 'mismatch' ? status : 'dirty' : undefined)
  }
  function change(key: Field, value?: number | string) { update(edit(draft, mode, key, value)) }
  async function submit() {
    if (!pending || blocked || conflict || status === 'saving') return
    if (invalid) {
      setMode(invalid.mode)
      setFocus(invalid)
      setStatus('invalid')
      return
    }
    setStatus('saving')
    const result = await save(form, pending.base, pending.revision, draft, runtime, mirror)
    if (result === 'saved' || result === 'unchanged') setPending(undefined)
    setStatus(result)
  }
  function reasonFor(key: string, tool: NonNullable<State['tools']>[string]) {
    const shell = state?.engines?.shell
    if (key === 'bash' && !tool.active && tool.reason === 'not-ready' && tool.provider === 'pwsh' &&
      shell?.state === 'ready' && shell.backend === 'pwsh') return t('保留系统入口', 'System shell preserved')
    return reasons[tool.reason]?.[zh ? 0 : 1] ?? tool.reason
  }
  function row(key: Field) {
    const value = layer?.[key] ?? current[key]
    const name = `${id}-${key}`
    const list = choices[key as keyof typeof choices]
    const [, lower, max] = ranges[key as keyof typeof ranges] ?? []
    const min = key === 'ratio' ? 10 : lower
    const overridden = Object.hasOwn(layer ?? {}, key)
    const changed=edits.some(op=>op.path.at(-1)===key && (mode?op.path[0]==='modes' && op.path[1]===mode:op.path[0]==='defaults'))
    const tool=state?.tools?.[key]
    const reason = tool && reasonFor(key, tool)
    const error = invalid?.mode === mode && invalid.key === key
    return <div className="dd-row" key={key}>
      <div><label htmlFor={name}>{label(key)}</label>
        <small id={`${name}-hint`}>{[
          mode && (overridden?t('本模式覆盖','Overridden'):t('继承全局','Inherited')),
          !list && `${min}–${max}`,
          tool && (!mode || sameMode) && [tool.provider,reason,tool.layer==='program' && 'PTC'].filter(Boolean).join(' · '),
        ].filter(Boolean).join(' · ')}{changed && <span className="dd-change"> {t('已修改','Edited')}</span>}</small>
      </div>
      <div className="dd-control">
      {list ? <select id={name} name={key} value={value} aria-describedby={`${name}-hint`} disabled={key === 'plan' && sameMode && policy?.planAvailable === false} onChange={e => change(key, e.currentTarget.value)}>
        {list.map(item => <option key={item} value={item}>{label(item)}</option>)}
      </select> : <>
        {key === 'ratio' && <input type="range" name="threshold" aria-label={label(key)} min={10} max={95} step={1}
          disabled={value === 0 || noCompaction} value={Number(value) || 10} aria-valuetext={Number(value) ? `${value}%` : label('native')} onChange={e => change(key, e.currentTarget.valueAsNumber)}/>}
        <input id={name} type="number" inputMode="numeric" required name={key} min={min} max={max} step={1}
          aria-invalid={error} aria-describedby={`${name}-hint${error?` ${name}-error`:''}`}
          disabled={!error && (key === 'ratio' && (value === 0 || noCompaction) || key === 'retainTokens' && noCompaction)} value={Number.isNaN(value) || key === 'ratio' && value === 0 ? '' : value}
          onChange={e => change(key, e.currentTarget.valueAsNumber)}/>
      </>}
      {mode && <Button size="sm" aria-label={`${overridden ? t('恢复继承', 'Inherit') : t('固定当前值', 'Pin value')} · ${label(key)}`}
        onClick={() => change(key, overridden ? undefined : value)}>{overridden ? t('恢复继承', 'Inherit') : t('固定当前值', 'Pin value')}</Button>}
      </div>
      {error && <small className="dd-error" id={`${name}-error`}>{invalid.reason === 'threshold'
        ? t('原文保留量须小于实际触发量。','Retention must be below the effective threshold.')
        : t(`请输入 ${min} 至 ${max} 的整数。`,`Enter a whole number from ${min} to ${max}.`)}</small>}
    </div>
  }
  const ratio = layer?.ratio ?? current.ratio
  const common = ['read', 'glob', 'grep', 'bash'] as const
  const presetName=(key:string)=>presets.find(p=>p.id===key)?.name || key
  const unknownModes=Object.keys(draft.modes ?? {}).filter(key=>safeMode(key) && !presets.some(p=>p.id===key))
  if(mode && !presets.some(p=>p.id===mode) && !unknownModes.includes(mode)) unknownModes.push(mode)
  function engine(key:'shell'|'search') {
    const info=state?.engines?.[key]
    const tool=key==='shell'?state?.tools?.bash:state?.tools?.grep?.active?state.tools.grep:state?.tools?.glob
    const active=!!tool?.active
    const fallback=key==='search' && active && state?.searchBackend==='ripgrep'
    const title=key==='shell'?t('当前终端','Current shell'):t('当前搜索','Current search')
    const backend=info?.backend==='niubash'?`Niubash ${info.version ?? ''}`:info?.backend==='bash'?'Bash':info?.backend
    const value=!state?t('待检测','Not checked'):fallback?'ripgrep':active?backend:tool?.provider || t('不可用','Unavailable')
    const detail=info?.state==='unavailable' && (fallback || tool?.reason==='not-ready')
      ? (failures[info.reason ?? 'failed'] ?? failures.failed)[zh?0:1]
      : tool?.reason==='not-ready' && info?.state==='pending'?t('引擎准备中，可稍后刷新。','Preparing. Refresh shortly.')
      : !active && tool ? reasonFor(key === 'shell' ? 'bash' : 'search', tool) : undefined
    return <div><dt>{title}</dt><dd data-active={active}>{value || t('待检测','Not checked')}</dd>{detail && <small>{detail}</small>}</div>
  }
  const summary = new Map<string, string[]>()
  for (const { path } of edits) {
    const key=path.at(-1) as Field
    const scope = path[0] === 'modes' ? String(path[1]) : ''
    if (!summary.has(scope)) summary.set(scope, [])
    summary.get(scope)!.push(path.length === 2 && scope ? t('全部继承','Reset overrides') : label(key))
  }
  const autoTitle=t('自动提前整理对话','Compact conversations early')
  return <form noValidate className="dd-settings" aria-label={t('白日梦设置', 'Daydream settings')} onSubmit={e => { e.preventDefault(); void submit() }}>
    <style>{style}</style>
    <div className="dd-head"><strong>{t('当前会话','Current session')}{state?.preset && ` · ${presetName(state.preset)}`}</strong>
      <div className="dd-actions"><Button size="sm" onClick={()=>setRefresh(value=>value+1)}>{t('刷新状态','Refresh status')}</Button>
        <Button size="sm" variant="outline" onClick={() => openInspector(ctx)}>{t('打开会话检查器','Open session inspector')}</Button></div>
    </div>
    {!session?<p>{t('打开会话后可查看实际引擎。','Open a session to see active engines.')}</p>:
      state===null?<p className="dd-error">{t('无法读取会话状态，请刷新重试。','Session unavailable. Refresh to retry.')}</p>:null}
    <dl className="dd-runtime">{engine('shell')}{engine('search')}</dl>
    {blocked && <div role="status"><p>{label(loading)}</p>
      {(loading === 'offline' || loading === 'incomplete') && <Button size="sm" onClick={() => void mirror.ensure({refresh:true})}>{t('重新读取配置','Retry loading settings')}</Button>}
    </div>}
    <fieldset disabled={blocked || status === 'saving'}><legend>{t('工具偏好','Tool preferences')}</legend>
      <div className="dd-row"><div><label htmlFor={`${id}-scope`}>{t('设置范围','Apply to')}</label>
        {mode && <small>{presetName(mode)}</small>}
        <small>{mode ? sameMode?t('正在编辑当前模式','Editing the active mode'):t('不影响当前模式','Does not affect the active mode'):t('模式例外优先于全局','Mode overrides take priority')}</small></div>
        <div className="dd-control">
        <select id={`${id}-scope`} name="mode" value={mode} onChange={e => setMode(e.currentTarget.value)}>
          <option value="">{t('全局默认', 'Global defaults')}</option>
          {presets.map(p => <option key={p.id} value={p.id}>{p.name || p.id}</option>)}
          {unknownModes.map(key=><option key={key} value={key}>{key} · {t('未列出','Unlisted')}</option>)}
        </select>
        {mode && <Button size="sm" disabled={!layer} onClick={() => update(modeKeys.reduce((v, k) => edit(v, mode, k), draft))}>{t('本模式全部继承', 'Reset this mode')}</Button>}
        </div>
      </div>
      {!presets.length && <small>{t('未取得模式列表，已有例外将保留。','Modes unavailable. Saved overrides are preserved.')}</small>}
      {common.map(row)}
      {mode?<p>{t('解释器、等待时间和搜索上限由全局设置控制。','Shell, timeout and search limits are global.')}</p>:row('shell')}
      <p>{t('其他插件优先：找不到可用替代时仍用白日梦。不参与：保留原工具。','Prefer others falls back to Daydream. Leave unchanged keeps the original tool.')}</p>
      {!mode && <details><summary>{t('终端与回看','Terminal and replay')}</summary>
        {row('waitMs')}{row('cacheMiB')}{row('cacheHours')}
        <p>{t('空间或时长设为 0 会关闭回看与搜索快照。','Zero capacity or duration disables replay and search snapshots.')}</p>
      </details>}
      <details><summary>{t('搜索与读取','Search and reading')}</summary>
        {!mode && (['scope','context','globLimit','grepLimit','parallel','readLimit'] as const).map(row)}
        {row('detail')}
        <p>{t('结果预览','Output preview')} · {current.budget.toLocaleString()} {t('字符','characters')}</p>
        <code>{current.detail === 'brief' ? 'src/app.ts:8' : current.detail === 'balanced' ? 'src/app.ts:8  start()' : 'src/app.ts\n7  init()\n8  start()\n9  ready()'}</code>
      </details>
      <details><summary>{t('计划与上下文', 'Planning and context')}</summary>
      {row('plan')}
      {policy?.planReason!==undefined && <p>{explain(policy.planReason)}</p>}
      <div className="dd-row"><div>{autoTitle}<small id={`${id}-auto`}>{t('可能消耗 Token，已提交的摘要无法撤销。关闭后仍遵循 DSH 的整理策略。','Summaries can cost tokens and cannot be undone. DSH policy still applies when off.')}</small></div>
        <Switch label={autoTitle} disabled={noCompaction || blocked || status==='saving'} describedBy={`${id}-auto`} checked={ratio!==0} onChange={checked=>change('ratio',checked?75:0)}/></div>
      {row('ratio')}{row('retainTokens')}
      <p>{t('按当前会话和草稿预估触发量', 'Estimated trigger for this session with draft settings')}: {triggerTokens(options(draft, state?.preset).ratio, runtime)?.toLocaleString() ?? '—'} Token</p>
      {policy && <p>{t('上一步触发线','Last threshold')}: {typeof policy.thresholdTokens==='number'?policy.thresholdTokens.toLocaleString():'—'} Token · {explain(policy.compactionReason)}</p>}
      </details>
    </fieldset>
    <div className={pending?'dd-save':undefined}>
      <p role="status" className={conflict || status==='failed' || status==='invalid'?'dd-error':undefined}>{!blocked && (status === 'mismatch' ? label('mismatch') : conflict ? label('conflict') : status && status!=='dirty' && label(status))}</p>
      {pending && <><small>{t(`待保存 ${edits.length} 项`,`${edits.length} pending`)}</small>
      {Array.from(summary, ([scope, fields]) => <small key={scope}>{scope ? presetName(scope) : t('全局','Global')}{t('：',': ')}{fields.join(t('、',', '))}</small>)}
      <div className="dd-actions">
      <Button size="sm" disabled={status === 'saving'} onClick={() => { setPending(undefined); setStatus(undefined) }}>{t('放弃草稿', 'Discard draft')}</Button>
      {conflict ? <Button size="sm" variant="outline" disabled={blocked} onClick={() => {
        const { value, revision } = snapshot
        if (value && revision !== undefined) {
          const next = rebase(pending.base, draft, value)
          const dirty = changes(value, next).length > 0
          setPending(dirty ? { base: value, revision, draft: next } : undefined)
          setStatus(dirty ? 'dirty' : 'unchanged')
        }
      }}>{t('在最新设置上重放改动', 'Reapply edits to latest settings')}</Button>:
        <Button type="submit" size="sm" variant="primary" disabled={blocked || status==='saving'}>{t('保存更改','Save changes')}</Button>}
      </div></>}
    </div>
  </form>
}

export function installSettings(ctx: Context): void {
  ctx.inject(['configForms'], scope => {
    scope.effect(() => {
      const form = scope.configForms.get<Preferences>('dsh-daydream')
      const { slots } = ctx as Client
      return slots.register({ name: 'plugins.bundle.config', key: 'dsh-daydream' },
        ({ useSessions }: { useSessions: UseSessions }) => <Settings ctx={scope} form={form} useSessions={useSessions}/>)
    })
  })
}
