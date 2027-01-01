import * as React from 'react'
import { type Client, type Job, textStyle, useCopy } from './inspect-data.ts'
import type { Inspection } from '../report.ts'

export async function stopJob(api: Pick<Client['remote']['job'],'kill'>, sessionId:string, job:Job, confirm:()=>boolean) {
  if (job.owner !== sessionId || job.status !== 'running') return 'unavailable'
  if (!confirm()) return 'cancelled'
  try {
    const result = await api.kill({sessionId,jobId:job.id})
    return result.ok ? result.value.outcome : 'unavailable'
  } catch { return 'unavailable' }
}

export function watchJobs(api: Client['remote']['job'], sessionId: string, publish: (rows: Job[] | null) => void) {
  const controller = new AbortController()
  const { signal } = controller
  async function read() {
    for await (const { jobs } of api.list({ sessionId }, signal)) {
      if (signal.aborted) return
      publish(jobs.filter(job => job.owner === sessionId))
    }
  }
  void read().catch(() => { if (!signal.aborted) publish(null) })
  return () => controller.abort()
}

function Tail({ client, job, api }: { client: Client; job: Job; api: Client['remote']['job'] }) {
  const t = useCopy(client)
  const [tail, setTail] = React.useState<string | null>('')
  const [last, setLast] = React.useState<number>()
  const [now, setNow] = React.useState(Date.now)
  const [stop, setStop] = React.useState<'pending' | Awaited<ReturnType<typeof stopJob>>>()
  React.useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const from = Math.max(job.output.earliest, job.output.total - 4096)
    async function follow() {
      for await (const frame of api.follow({ sessionId: job.owner!, jobId: job.id, from }, signal)) {
        if (signal.aborted) return
        if (frame.type !== 'output') continue
        if (frame.chunks.some(chunk => chunk.at >= job.output.total)) setLast(Date.now())
        setTail(old => ((old ?? '') + frame.chunks.map(chunk => chunk.text).join('')).slice(-4096))
      }
    }
    void follow().catch(() => { if (!signal.aborted) setTail(null) })
    return () => controller.abort()
  }, [api, job.id, job.owner])
  React.useEffect(() => {
    if (job.finishedAt !== undefined) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [job.finishedAt])
  const seconds = (start: number) => Math.max(0, Math.floor(((job.finishedAt ?? now) - start) / 1000))
  return <><small>{t('时长', 'Duration')} {seconds(job.startedAt)} s
    {!job.finishedAt && last && ` · ${t('距上次观察到输出', 'Since last observed output')} ${seconds(last)} s`}</small>
    <pre style={textStyle} tabIndex={0}>{tail === null ? t('无法查看日志', 'Log unavailable') : tail || t('尚无输出', 'No output yet')}</pre>
    {job.status === 'running' && job.owner && <button type="button" disabled={stop==='pending' || stop==='requested'} onClick={async()=>{
      setStop('pending')
      setStop(await stopJob(api,job.owner!,job,()=>window.confirm(`${t('停止任务及其子进程？','Stop this job and its children?')}\n${job.description || job.label}`)))
    }}>{stop==='requested' ? t('已请求停止','Stop requested') : t('停止任务','Stop task')}</button>}
    {stop === 'unavailable' && <span role="status">{t('无权限或任务不可用','Not authorized or unavailable')}</span>}
  </>
}

export function Jobs({ client, id, history }: { client: Client; id: string; history: Inspection['jobs'] }) {
  const t = useCopy(client)
  const [rows, setRows] = React.useState<Job[] | null>()
  const [expanded, setExpanded] = React.useState<string>()
  const api = React.useMemo(()=>client.get('remote:job') as Client['remote']['job'] | undefined,[client,id])
  React.useEffect(() => {
    if (api) return watchJobs(api, id, setRows)
    setRows(null)
  }, [api, id])
  const status = { running: t('运行中', 'Running'), stopping: t('停止中', 'Stopping'), killed: t('已停止', 'Stopped'),
    failed: t('失败', 'Failed'), completed: t('已结束', 'Completed'), unknown: t('未知', 'Unknown') }
  return <>{!rows?.length && <p role="status">{rows === null ? t('无法查看当前任务', 'Jobs unavailable') :
    rows ? t('当前会话没有任务', 'No jobs in this session') : t('读取中…', 'Loading…')}</p>}
    {rows?.map(job => <div key={job.id}>
      <button type="button" aria-expanded={expanded === job.id} onClick={() => setExpanded(expanded === job.id ? undefined : job.id)}>
        {job.description || job.label} · {status[job.status]} · {t('日志尾部', 'Log tail')}</button>
      {api && expanded === job.id && <Tail client={client} job={job} api={api} />}
    </div>)}
    {history.length > 0 && <details><summary>{t('分支记录', 'Branch history')} ({history.length})</summary>
      {history.map(job => <div key={job.index}>#{job.index} · {status[job.status]}
        {job.finishedAt !== null && ` · ${Math.round((job.finishedAt - job.startedAt) / 1000)} s`}</div>)}</details>}
  </>
}
