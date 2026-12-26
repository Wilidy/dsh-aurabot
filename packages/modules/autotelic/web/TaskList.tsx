import React, { useState } from '../../../../client/core/ui/react.ts'
import { get } from '../../../../client/core/api/api.ts'
import { timeAgo } from '../../../../client/core/ui/format.ts'
import { Btn, Card, Empty, Row, Select } from '../../../../client/core/ui/ui.ts'

export function useTaskList(s, toast) {
  const tasks = (s && s.tasks) || []
  const sm = (s && s.summary) || {}
  const TASK_BADGE = {
    active: '在办',
    done: '办成',
    failed: '失败',
    blocked: '卡住',
    abandoned: '放弃',
  }

  const [dayM, setDayM] = useState(null)
  const dkey = (ts) => {
    const d = new Date(ts)
    const p = (n) => String(n).padStart(2, '0')
    return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate())
  }
  const openTaskDay = (t) => {
    const date = dkey(t.updatedAt || t.createdAt)
    setDayM({ date, taskId: t.id, data: null })
    get('/autotelic/day?date=' + date + '&taskId=' + encodeURIComponent(t.id))
      .then((r) => {
        if (r.ok) setDayM({ date, taskId: t.id, data: r })
        else {
          toast(r.message || '没读到', 'err')
          setDayM(null)
        }
      })
      .catch((e) => {
        toast(e.message, 'err')
        setDayM(null)
      })
  }
  const clipText = (v, n) => {
    const t = String(v || '')
    return t.length > n ? t.slice(0, n) + '…' : t
  }

  const auditLine = (a, i) => (
    <div
      key={i}
      className="ab-small"
      style={{
        padding: '3px 0',
        borderBottom: '1px dashed var(--ab-line, #dbe5ea)',
        wordBreak: 'break-all',
      }}
    >
      {a.kind === 'tool/denied' ? (
        <span style={{ color: '#c62828' }}>
          {'⛔ ' +
            clipText(
              (a.at || '').slice(11, 19) +
                '　' +
                (a.kind || '') +
                (a.tool ? ' · ' + a.tool : '') +
                '　' +
                clipText(a.outcome || a.args || '', 160),
              220,
            )}
        </span>
      ) : (
        clipText(
          (a.at || '').slice(11, 19) +
            '　' +
            (a.kind || '') +
            (a.tool ? ' · ' + a.tool : '') +
            '　' +
            clipText(
              a.outcome || (typeof a.args === 'string' ? a.args : JSON.stringify(a.args) || ''),
              160,
            ),
          260,
        )
      )}
    </div>
  )
  const dayModal = dayM ? (
    <div className="ab-autotelic-overlay" onClick={() => setDayM(null)}>
      <div
        className="ab-card"
        style={{ maxWidth: '760px', margin: '0px auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="ab-flex" style={{ alignItems: 'center', marginBottom: '8px' }}>
          <b>这条任务的流水账</b>
          <span style={{ flex: '1 1 auto', display: 'inline-block' }} />
          <Btn small onClick={() => setDayM(null)}>
            关闭
          </Btn>
        </div>
        {!dayM.data ? (
          <Empty icon="⏳" text="读账本中…" />
        ) : (
          <TaskDayBody
            data={dayM.data}
            clipText={clipText}
            TASK_BADGE={TASK_BADGE}
            auditLine={auditLine}
          />
        )}
      </div>
    </div>
  ) : null
  const [tFilter, setTFilter] = useState('all')
  const [tPage, setTPage] = useState(0)
  const PER_PAGE = 6
  const tFiltered = tasks.filter((t) => tFilter === 'all' || t.status === tFilter)
  const tPages = Math.max(1, Math.ceil(tFiltered.length / PER_PAGE))
  const tPageSafe = Math.min(tPage, tPages - 1)
  const tShown = tFiltered.slice(tPageSafe * PER_PAGE, tPageSafe * PER_PAGE + PER_PAGE)
  const STATUS_OPTS = [
    ['all', '全部'],
    ['active', '在办'],
    ['done', '办成'],
    ['failed', '失败'],
    ['blocked', '卡住'],
    ['abandoned', '放弃'],
  ]
  const taskLine = (t) => (
    <div
      key={t.id}
      className="ab-li"
      style={{ cursor: 'pointer' }}
      title="点开看这条任务的流水账"
      onClick={() => openTaskDay(t)}
    >
      <div className="meta">
        <b>{t.title}</b> <span className="ab-badge">{TASK_BADGE[t.status] || t.status}</span>
        <div>{'好奇 ' + (t.score != null ? t.score.toFixed(2) : '?')}</div>
        <div>{timeAgo(t.updatedAt || t.createdAt)}</div>
      </div>
      <div className="body ab-small">
        <div>{t.reason}</div>
        {t.why ? <div style={{ color: '#c62828' }}>{'→ ' + t.why}</div> : null}
      </div>
    </div>
  )

  const taskList = (
    <Card
      title="她在想的事"
      desc={
        '进行中 ' +
        (sm.active || 0) +
        ' · 办成 ' +
        (sm.done || 0) +
        ' · 卡住 ' +
        (sm.blocked || 0) +
        ' · 放弃 ' +
        (sm.abandoned || 0)
      }
    >
      <Row label="筛选" hint="只看某一类任务；点行看这条的流水账">
        <Select
          value={tFilter}
          onChange={(v) => {
            setTFilter(v)
            setTPage(0)
          }}
          options={STATUS_OPTS.map(([value, label]) => ({ value, label }))}
        />
        {tPages > 1 && (
          <span className="ab-muted ab-small">
            {'共 ' + tFiltered.length + ' 条 · 第 ' + (tPageSafe + 1) + ' / ' + tPages + ' 页'}
          </span>
        )}
        {tPages > 1 && (
          <Btn small disabled={tPageSafe <= 0} onClick={() => setTPage(tPageSafe - 1)}>
            ‹ 上一页
          </Btn>
        )}
        {tPages > 1 && (
          <Btn small disabled={tPageSafe >= tPages - 1} onClick={() => setTPage(tPageSafe + 1)}>
            下一页 ›
          </Btn>
        )}
      </Row>
      {!s ? (
        <Empty icon="⏳" text="加载中…" />
      ) : tShown.length === 0 ? (
        <Empty
          icon="💭"
          text={
            tFiltered.length
              ? '这一页没有内容'
              : '账本还空着（或这个筛选下没有任务）。开着总开关等她心跳，或点上面的「现在想一轮」。'
          }
        />
      ) : (
        <div className="ab-list ab-plan-rows">{tShown.map(taskLine)}</div>
      )}
    </Card>
  )
  return { taskList, dayModal }
}

function TaskDayBody({ data, clipText, TASK_BADGE, auditLine }) {
  const t = data.task
  if (!t) return <Empty icon="🕳️" text={data.message || '账本里没有这条任务了（可能被修剪掉）'} />
  const from = t.createdAt ? new Date(t.createdAt).toLocaleString() : '?'
  const to = t.updatedAt ? new Date(t.updatedAt).toLocaleString() : '?'
  const n = (v) => (v == null ? '?' : Number(v).toFixed(2))
  const stepLine = (st2, i) => (
    <div key={i} className="ab-muted">
      {'· 步 ' +
        (i + 1) +
        ' ' +
        st2.desc +
        ' → ' +
        st2.status +
        (st2.attempts ? '（试 ' + st2.attempts + ' 次）' : '') +
        (st2.observation ? '：' + clipText(st2.observation, 80) : '') +
        (st2.why ? '：' + st2.why : '')}
    </div>
  )
  return (
    <div>
      <div className="ab-small ab-muted" style={{ marginBottom: '8px' }}>
        {'立项于 ' +
          from +
          ' · 最近活动 ' +
          to +
          ' · 流水 ' +
          (data.audit || []).length +
          ' 条 · 笔记 ' +
          (data.notes || []).length +
          ' 篇'}
      </div>
      {(data.notes || []).length ? (
        <div style={{ marginBottom: '10px' }}>
          <div className="ab-small ab-muted" style={{ marginBottom: '4px' }}>
            她写的笔记（notes/）：
          </div>
          {(data.notes || []).map((nt) => (
            <div key={nt.file} style={{ marginBottom: '8px' }}>
              <div className="ab-small ab-muted">
                {'📄 ' + nt.file + ' · ' + new Date(nt.at).toLocaleTimeString()}
              </div>
              <div
                className="ab-small"
                style={{
                  whiteSpace: 'pre-wrap',
                  background: 'var(--ab-bg, #f6fafb)',
                  padding: '10px',
                  borderRadius: '8px',
                  marginTop: '2px',
                }}
              >
                {nt.text}
              </div>
            </div>
          ))}
        </div>
      ) : null}
      <div className="ab-li">
        <div className="meta">
          <b>{t.title}</b> <span className="ab-badge">{TASK_BADGE[t.status] || t.status}</span>
          <div>{'好奇 ' + n(t.score)}</div>
        </div>
        <div className="body ab-small">
          <div>{t.reason}</div>
          {(t.steps || []).map(stepLine)}
          {t.why ? <div style={{ color: '#c62828' }}>{'→ ' + t.why}</div> : null}
        </div>
      </div>
      <div className="ab-small ab-muted" style={{ margin: '10px 0px 4px 2px' }}>
        这条任务的流水账（机械记录，从立项到最近一次活动）：
      </div>
      {(data.audit || []).length ? (
        <div>{(data.audit || []).map(auditLine)}</div>
      ) : (
        <div className="ab-small ab-muted">
          这条任务期间账本上没有工具调用（她只是想了想，或做事回合还没落账）。
        </div>
      )}
    </div>
  )
}
