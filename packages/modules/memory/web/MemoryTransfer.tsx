import React from '../../../../client/core/ui/react.ts'
import { AreaControl, FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { confirmAction } from '../../../../client/core/ui/dialog.ts'
import { useState, Fragment } from '../../../../client/core/ui/react.ts'
import { usePersonApi } from './person-api.ts'
import { Btn, Card, Select } from '../../../../client/core/ui/ui.ts'

export function MemoryImport({ toast, onDone }) {
  const { post } = usePersonApi()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [cands, setCands] = useState(null)
  const [pick, setPick] = useState({})
  const readFile = () => {
    const inp = document.createElement('input')
    inp.type = 'file'
    inp.accept = '.txt,.md,.markdown,.json'
    inp.onchange = () => {
      const f = inp.files && inp.files[0]
      if (!f) return
      const fr = new FileReader()
      fr.onload = () => setText(String(fr.result || '').slice(0, 30000))
      fr.readAsText(f)
    }
    inp.click()
  }
  const scan = async () => {
    setBusy(true)
    setCands(null)
    const r = await post('/memory/import', { text })
    setBusy(false)
    if (!r.ok) return toast(r.message, 'err')
    setCands(r.list)
    setPick(Object.fromEntries(r.list.map((_, i) => [i, true])))
  }
  const commit = async () => {
    const items = cands.filter((_, i) => pick[i])
    const r = await post('/memory/import/commit', { items })
    toast(r.message, 'ok')
    setCands(null)
    setText('')
    onDone()
  }
  return (
    <Card
      title="导入旧档案"
      desc="以前写过的设定、聊天笔记、别的机器人的记忆文件（txt / md），贴进来或者上传。ta会挑出值得记的，你勾选以后再存进记忆库；和已有记忆重复的会自动去掉。"
    >
      <AreaControl
        className="ab-textarea"
        style={{ minHeight: 110 }}
        placeholder="把旧档案的文字粘贴到这里（最多 3 万字）"
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      <div className="ab-flex" style={{ marginTop: 8 }}>
        <Btn small onClick={readFile}>
          选择文件
        </Btn>
        <Btn small kind="primary" disabled={busy || !text.trim()} onClick={scan}>
          {busy ? (
            <Fragment>
              <i className="ab-spin" />
              {' 正在挑…'}
            </Fragment>
          ) : (
            '挑出值得记的'
          )}
        </Btn>
        <span className="ab-muted ab-small">{text ? text.length + ' 字' : ''}</span>
      </div>
      {cands ? (
        cands.length === 0 ? (
          <div className="ab-muted" style={{ marginTop: 10 }}>
            没挑出新的可记的东西（或者都已经记过了）。
          </div>
        ) : (
          <div style={{ marginTop: 10 }}>
            <div className="ab-list">
              {cands.map((c, i) => (
                <label key={i} className="ab-li" style={{ cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={!!pick[i]}
                    onChange={(e) => setPick({ ...pick, [i]: e.target.checked })}
                    style={{ accentColor: 'var(--ab-sea)', marginTop: 3 }}
                  />
                  <div className="body">
                    {c.aboutName ? <b>{'[' + c.aboutName + '] '}</b> : null}
                    {c.text}
                    {c.importance >= 0.8 ? ' ★' : ''}
                  </div>
                </label>
              ))}
            </div>
            <div className="ab-flex" style={{ marginTop: 8 }}>
              <Btn
                small
                kind="primary"
                onClick={commit}
                disabled={!Object.values(pick).some(Boolean)}
              >
                {'存进记忆库（' + Object.values(pick).filter(Boolean).length + ' 条）'}
              </Btn>
              <Btn small kind="ghost" onClick={() => setCands(null)}>
                取消
              </Btn>
            </div>
          </div>
        )
      ) : null}
    </Card>
  )
}

export const INHERIT_OPS = { keep: '原样', rewrite: '改写', drop: '丢掉', missing: '模型没处理' }

export function MemoryInherit({ toast, onDone, accounts }) {
  const { post } = usePersonApi()
  const { bots, current } = accounts
  const others = bots.filter((b) => b.key !== current)
  const [from, setFrom] = useState(others[0]?.key || '')
  const [busy, setBusy] = useState(false)
  const [job, setJob] = useState(null)
  const [preview, setPreview] = useState(null)
  if (!others.length || !current) return null
  const run = async (plan, start, acc, token) => {
    for (let i = start; i < plan.batches.length; i++) {
      const b = plan.batches[i]
      const label = b.label + (b.parts > 1 ? ' ' + b.part + '/' + b.parts : '')
      setJob({ plan, index: i, acc, token, label })
      const r = await post('/memory/inherit/batch', { from: plan.from, to: plan.to, index: i })
      if (token.stop) return
      if (!r.ok) return setJob({ plan, index: i, acc, token, label, error: r.message })
      acc = [
        ...acc,
        ...r.results.map((x) => ({
          ...x,
          label: b.label,
          pick: x.op === 'keep' || x.op === 'rewrite',
        })),
      ]
    }
    setJob(null)
    setPreview({ plan, list: acc })
  }
  const start = async () => {
    setBusy(true)
    const plan = await post('/memory/inherit/plan', { from, to: current })
    setBusy(false)
    if (!plan.ok) return toast(plan.message, 'err')
    const cost = plan.calls
      ? '要调用模型 ' +
        plan.calls +
        ' 次，粗估约 ' +
        Math.max(1, Math.round(plan.tokens / 1000)) +
        'k tokens。'
      : '这次不用调用模型。'
    if (
      !(await confirmAction(
        '把「' +
          plan.fromName +
          '」的 ' +
          plan.records +
          ' 条记忆导入给「' +
          plan.toName +
          '」？\n人称要改成「' +
          plan.toName +
          '」自己，会调用模型逐条整理，会消耗 token：' +
          cost +
          '\n「' +
          plan.fromName +
          '」最近一次整理之后的聊天还没变成记忆，不会被继承。',
      ))
    )
      return
    setPreview(null)
    return run(plan, 0, [], { stop: false })
  }
  const set = (i, patch) =>
    setPreview({ ...preview, list: preview.list.map((x, j) => (j === i ? { ...x, ...patch } : x)) })
  const picked = preview
    ? preview.list.filter((x) => x.pick && String(x.next || '').trim()).length
    : 0
  const commit = async () => {
    const items = preview.list
      .filter((x) => x.pick && String(x.next || '').trim())
      .map((x) => ({ id: x.id, text: x.next }))
    const r = await post('/memory/inherit/commit', {
      from: preview.plan.from,
      to: preview.plan.to,
      items,
    })
    toast(r.message, r.ok ? 'ok' : 'err')
    if (r.ok) {
      setPreview(null)
      onDone()
    }
  }
  return (
    <Card
      title="从其他机器人导入"
      desc="将另一个机器人账号的记忆导入当前账号。预览后再勾选保存，来源账号的记忆保持不变。"
    >
      <div className="ab-flex">
        <Select
          ariaLabel="从哪个机器人导入"
          value={from}
          disabled={!!job}
          options={others.map((b) => ({ value: b.key, label: b.platform + ' · ' + b.botId }))}
          onChange={setFrom}
        />
        <Btn small kind="primary" disabled={busy || !!job || !from} onClick={start}>
          {busy ? (
            <Fragment>
              <i className="ab-spin" />
              {' 正在计算…'}
            </Fragment>
          ) : (
            '从这个机器人导入'
          )}
        </Btn>
      </div>
      {job ? (
        <div style={{ marginTop: 10 }}>
          <div className="ab-small">
            {job.error
              ? job.label + '：' + job.error
              : '整理中 ' +
                job.label +
                '（' +
                (job.index + 1) +
                ' / ' +
                job.plan.batches.length +
                '）'}
          </div>
          {job.error ? null : (
            <div className="ab-progress">
              <i style={{ width: Math.round((job.index / job.plan.batches.length) * 100) + '%' }} />
            </div>
          )}
          <div className="ab-flex" style={{ marginTop: 8 }}>
            {job.error ? (
              <Btn
                small
                kind="primary"
                onClick={() => run(job.plan, job.index, job.acc, job.token)}
              >
                重试这一批
              </Btn>
            ) : null}
            <Btn
              small
              kind="ghost"
              onClick={() => {
                job.token.stop = true
                setJob(null)
              }}
            >
              取消
            </Btn>
          </div>
        </div>
      ) : null}
      {preview ? (
        <div style={{ marginTop: 10 }}>
          {[...new Set<string>(preview.list.map((x) => x.label))].map((label) => (
            <div key={label} style={{ marginTop: 8 }}>
              <div className="ab-small" style={{ color: 'var(--ab-sub)', marginBottom: 4 }}>
                {label}
              </div>
              <div className="ab-list">
                {preview.list.map((x, i) =>
                  x.label !== label ? null : (
                    <div key={x.id} className="ab-li">
                      <input
                        type="checkbox"
                        checked={!!x.pick}
                        aria-label="存这一条"
                        onChange={(e) => set(i, { pick: e.target.checked })}
                        style={{ accentColor: 'var(--ab-sea)', marginTop: 3 }}
                      />
                      <div className="body">
                        <FieldControl
                          className="ab-input"
                          value={x.next}
                          aria-label="存进去的文字"
                          onChange={(e) => set(i, { next: e.target.value })}
                        />
                        <div className="ab-muted ab-small" style={{ marginTop: 2 }}>
                          {(x.note ? x.note + '｜' : '') +
                            INHERIT_OPS[x.op] +
                            (x.next !== x.text ? '｜原文：' + x.text : '') +
                            (x.reason ? '｜' + x.reason : '')}
                        </div>
                      </div>
                    </div>
                  ),
                )}
              </div>
            </div>
          ))}
          <div className="ab-flex" style={{ marginTop: 8 }}>
            <Btn small kind="primary" onClick={commit} disabled={!picked}>
              {'存进记忆库（' + picked + ' 条）'}
            </Btn>
            <Btn small kind="ghost" onClick={() => setPreview(null)}>
              取消
            </Btn>
          </div>
        </div>
      ) : null}
    </Card>
  )
}
