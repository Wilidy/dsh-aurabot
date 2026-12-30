import React from '../../../../client/core/ui/react.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { useState, useEffect, useRef } from '../../../../client/core/ui/react.ts'
import { panelGet } from '../../../../client/core/api/api.ts'
import { fmtBytes } from '../../../../client/core/ui/format.ts'
import { LogLine } from '../../../../client/core/log.ts'
import { Btn, Empty, Seg, Select, Switch } from '../../../../client/core/ui/ui.ts'
import { LoadSkeleton } from '../../../../client/core/ui/Pending.tsx'
import styles from './panel.css'

const taskHeadings = ['插件实例', '任务', '调度', '下次执行', '状态', '上次结果', '执行/失败']

function useLogRows(path: string, field: string, poll = false) {
  const [state, setState] = useState(null)
  const [revision, setRevision] = useState(0)
  useEffect(() => {
    if (!path) return
    let active = true
    let timer
    const requests = new Set<AbortController>()
    async function load() {
      const response = await panelGet(path, { registry: requests })
      if (!active) return
      if (response?.ok === false || !Array.isArray(response?.[field])) {
        setState((previous) => ({
          path,
          rows: previous?.path === path ? previous.rows : null,
          at: previous?.path === path ? previous.at : null,
          error: response?.message || '响应中缺少日志数据',
        }))
      } else {
        setState({ path, rows: response[field], at: new Date().toLocaleTimeString(), error: '' })
      }
      if (poll) timer = setTimeout(load, 3000)
    }
    void load()
    return () => {
      active = false
      clearTimeout(timer)
      for (const request of requests) request.abort()
    }
  }, [path, field, poll, revision])
  return { ...(state?.path === path ? state : {}), retry: () => setRevision((n) => n + 1) }
}

function Logs() {
  const listRef = useRef(null)
  const [level, setLevel] = useState('all')
  const [needle, setNeedle] = useState('')
  const [area, setArea] = useState('')
  const [auto, setAuto] = useState(true)
  const [view, setView] = useState('live')
  const [selection, setSelection] = useState('')
  const live = useLogRows(
    view === 'live' ? '/logs?limit=400&level=debug&area=' + encodeURIComponent(area) : '',
    'entries',
    auto,
  )
  const directory = useLogRows(view === 'files' ? '/logs/files' : '', 'files')
  const files = directory.rows || []
  const file = files.some((f) => f.name === selection) ? selection : files[0]?.name || ''
  const tail = useLogRows(
    view === 'files' && file ? '/logs/tail?name=' + encodeURIComponent(file) : '',
    'lines',
  )
  const tasks = useLogRows(view === 'tasks' ? '/logs/tasks' : '', 'tasks', true)
  const items = live.rows
  const lines = tail.rows
  const failure = view === 'live' ? live : view === 'tasks' ? tasks : directory.error ? directory : tail
  const latest = items?.[items.length - 1]
  useEffect(() => {
    if (auto && listRef.current) listRef.current.scrollTop = 0
  }, [auto, latest?.time, latest?.text, view])
  const visible = items?.filter(
    (e) =>
      (level === 'all' || e.level === level) &&
      [e.text, e.area, e.time].join(' ').toLowerCase().includes(needle.trim().toLowerCase()),
  )
  return (
    <section className="ab-card v2-log-page">
      <style>{styles}</style>
      <div className="ab-log-toolbar">
        <Seg
          tabs={{ label: '日志', id: 'ab-logger' }}
          value={view}
          onChange={setView}
          options={[
            { value: 'live', label: '实时日志' },
            { value: 'files', label: '日志文件' },
            { value: 'tasks', label: '后台任务' },
          ]}
        />
      </div>
      <div role="tabpanel" id={'ab-logger-panel-' + view} aria-labelledby={'ab-logger-tab-' + view}>
        {view === 'live' && (
          <div className="ab-log-toolbar ab-log-filters">
            <Seg
              value={level}
              onChange={setLevel}
              options={['all', 'debug', 'info', 'warn', 'error'].map((value) => ({
                value,
                label: value === 'all' ? '全部' : value.toUpperCase(),
              }))}
            />
            <Select
              value={area}
              onChange={setArea}
              ariaLabel="筛选日志模块" width={166}
              options={[
                ['', '所有模块'],
                ['core', '核心'],
                ['modules', '插件管理'],
                ['chat', '聊天'],
                ['adapter', '平台适配器'],
                ['sticker', '表情'],
                ['voice', '语音'],
                ['imagegen', '生图'],
                ['speakup', '搭话'],
              ].map(([value, label]) => ({ value, label }))}
            />
            <FieldControl
              type="search"
              className="ab-input"
              placeholder="过滤关键字"
              aria-label="过滤关键字"
              value={needle}
              onChange={(e) => setNeedle(e.target.value)}
              data-empty={(needle ?? '') === '' || undefined}
            />
            <span className="ab-switch-row">
              <Switch label="是否实时更新" on={auto} onChange={setAuto} />
              <span className="ab-muted ab-small">实时更新</span>
            </span>
          </div>
        )}
        {failure.error && (
          <p role="alert">
            {'日志读取失败：' + failure.error}
            {failure.at && `（上次成功读取 ${failure.at}）`}
            <Btn onClick={failure.retry}>重试</Btn>
          </p>
        )}
        {view === 'tasks' ? (
          <div style={{ overflowX: 'auto' }}>
            {tasks.error && !tasks.rows ? null :
              (!tasks.rows ? (
                <LoadSkeleton label="正在读取后台任务" />
              ) : !tasks.rows.length ? (
                '当前没有后台任务'
              ) : (
                <table className="ab-background-tasks ab-load-result">
                  <thead>
                    <tr>
                      {taskHeadings.map((x) => (
                        <th scope="col" key={x}>{x}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {tasks.rows.map((t) => (
                      <tr key={t.id}>
                        {[
                          t.owner, t.name, t.schedule,
                          t.state === '等待' ? new Date(t.next).toLocaleString() : '—',
                          t.state, t.result || '—', t.runs + ' / ' + t.failures,
                        ].map((value, i) => (
                          <td key={taskHeadings[i]} data-label={taskHeadings[i]}>{value}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ))}
          </div>
        ) : view === 'files' ? (
          <div>
            <div className="ab-flex" style={{ marginBottom: 8 }}>
              <Select
                value={file}
                onChange={setSelection}
                width={260}
                options={files.map((f) => ({
                  value: f.name,
                  label: f.name + ' · ' + fmtBytes(f.size),
                }))}
              />
              <Btn
                small
                kind="ghost"
                onClick={() => {
                  directory.retry()
                  if (file) tail.retry()
                }}
              >
                刷新
              </Btn>
            </div>
            {lines == null && failure.error ? null : !directory.rows || (file && !lines) ? (
              <LoadSkeleton label="正在读取日志文件" />
            ) : !file || !lines?.length ? (
              <Empty text={file ? '日志文件为空' : '没有日志文件'} />
            ) : (
              <div className="ab-logs ab-log-file-lines ab-load-result">
                {lines.map((line, i) => (
                  <div key={i} className="ab-log-raw">
                    {line}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : failure.error && !visible?.length ? null : items == null ? (
          <LoadSkeleton label="正在读取实时日志" />
        ) : !visible.length ? (
          <Empty text="没有符合条件的日志" />
        ) : (
          <div className="ab-logs ab-load-result" ref={listRef}>
            {visible
              .slice()
              .reverse()
              .map((e, i) => (
                <LogLine key={i} e={e} />
              ))}
          </div>
        )}
      </div>
    </section>
  )
}

export { Logs }
