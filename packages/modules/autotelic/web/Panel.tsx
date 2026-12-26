import styles from './panel.css'
import React, { useState, useEffect, Fragment } from '../../../../client/core/ui/react.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { get, post } from '../../../../client/core/api/api.ts'
import { getPath, setPath, timeAgo } from '../../../../client/core/ui/format.ts'
import {
  BoundField,
  Btn,
  Card,
  Empty,
  FieldSaved,
  Row,
  Select,
  cx,
  useField,
} from '../../../../client/core/ui/ui.ts'
import { useTaskList } from './TaskList.tsx'

const AUTOTELIC_DEFAULTS = {
  enabled: true,
  presetIdOverride: false,
  awakeFrom: 8,
  awakeTo: 23,
  minIntervalMinutes: 90,
  maxIntervalMinutes: 240,
  maxPerDay: 3,
  igniteCooldownMinutes: 45,
  maxSteps: 8,
  maxTasksActive: 8,
  budgetActionsPerHour: 12,
  allowUserModules: false,
  scriptTimeoutMs: 120000,
}

function Autotelic({ st, draft, setDraft, toast }) {
  const f = useField(draft, setDraft)
  const [s, setS] = useState(null)
  const [pv, setPv] = useState(null)
  const [busy, setBusy] = useState('')
  const [jr, setJr] = useState(null)
  const [openDay, setOpenDay] = useState(null)
  const load = () =>
    get('/autotelic/status')
      .then((r) => {
        if (r.ok) setS(r)
        else setS(null)
      })
      .catch(() => setS(null))
  const loadJournal = () =>
    get('/autotelic/journal')
      .then((r) => {
        if (r.ok) setJr(r)
      })
      .catch(() => {})
  useEffect(() => {
    load()
    loadJournal()
    const t = setInterval(load, 15000)
    return () => {
      clearInterval(t)
    }
  }, [(st.modules || []).some((m) => m.id === 'autotelic' && m.running)])
  const doPreview = async () => {
    setBusy('preview')
    try {
      const r = await get('/autotelic/preview')
      if (!r?.ok || !Array.isArray(r.recent)) throw Error(r?.message || '无法获取预览，请稍后重试')
      setPv(r)
    } catch (e) {
      toast(e.message, 'err')
    } finally {
      setBusy('')
    }
  }
  const act = async (key, path) => {
    setBusy(key)
    try {
      const r = await post(path, {})
      toast(r.message || '这轮结束了', r.ok === false ? 'err' : 'ok')
    } catch (e) {
      toast(e.message, 'err')
    } finally {
      setBusy('')
      load()
    }
  }

  const { taskList, dayModal } = useTaskList(s, toast)

  const chain = s && s.audit && s.audit.chain
  const lastBeat =
    s && s.heartbeats && s.heartbeats.length ? s.heartbeats[s.heartbeats.length - 1] : null

  const pill = (cls, text) => (
    <span key={text} className="ab-pill">
      <i className={cx('ab-dot', cls)} />
      {text}
    </span>
  )
  const enabled = (st.modules || []).some((m) => m.id === 'autotelic' && m.running)
  const pills = !s
    ? [pill('', enabled ? '等待读取运行状态' : '已停用')]
    : [
        pill(
          s.enabled ? (s.running ? '' : 'ok') : '',
          s.enabled ? (s.running ? '正在想' : '开着 · 待心跳') : '已关闭',
        ),
        pill(
          chain ? (chain.ok ? 'ok' : 'err') : '',
          chain
            ? chain.ok
              ? '账本完整 · 今日 ' + (s.audit.today || 0) + ' 条'
              : '⚠ 账本断了'
            : '账本…',
        ),
        pill(
          s.audit && s.audit.wired ? 'ok' : '',
          s.audit && s.audit.wired ? '审计已接线' : '审计未接线',
        ),
        s.enabled ? pill('', lastBeat ? '上次心跳 ' + timeAgo(lastBeat.at) : '还没心跳') : null,
      ].filter(Boolean)

  const jLine = (kind, d) => {
    const open = openDay === kind + d.day
    const head = (
      <div
        className="meta"
        style={{ cursor: 'pointer' }}
        onClick={() => setOpenDay(open ? null : kind + d.day)}
      >
        <b>{(kind === 'daily' ? '每日一页' : '做梦') + ' · ' + d.day}</b>{' '}
        <span className="ab-muted ab-small">{open ? '▲ 收起' : '▼ 展开'}</span>
      </div>
    )
    return (
      <div key={kind + d.day} className="ab-li">
        {head}
        {open ? (
          <div className="body ab-small" style={{ whiteSpace: 'pre-wrap' }}>
            {d.text}
          </div>
        ) : null}
      </div>
    )
  }
  const jAll = jr
    ? [
        ...(jr.daily || []).map((d) => jLine('daily', d)),
        ...(jr.dreams || []).map((d) => jLine('dream', d)),
      ]
    : null

  const A = 'ext.autotelic'

  const mergeLegacy = (v) => {
    if (!v || typeof v !== 'object' || !v[''] || typeof v[''] !== 'object') return v || {}
    const rest = { ...v }
    delete rest['']
    return { ...v[''], ...rest }
  }
  const aut = mergeLegacy(getPath(draft, A, {}))
  const savedRoot = React.useContext(FieldSaved)
  const savedAut = mergeLegacy(getPath(savedRoot, A, {}))
  const savedDv = (k) => {
    const v = savedAut[k]
    return v == null ? AUTOTELIC_DEFAULTS[k] : v
  }
  const ap = (patch) =>
    setDraft((previous) => {
      const cur = mergeLegacy(getPath(previous, A, {}))
      return setPath(previous, A, { ...cur, ...patch })
    })
  const dv = (k) => {
    const v = aut[k]
    return v == null ? AUTOTELIC_DEFAULTS[k] : v
  }

  const NumRow = ({ label, hint, k, min, max, step = 1, suffix = '' }) => (
    <Row label={label} hint={hint} dirty={Number(dv(k)) !== Number(savedDv(k))}>
      <BoundField path={A + '.' + k} draft={draft} setDraft={setDraft}>
        <div className="ab-range">
          <input
            type="range"
            min={min}
            max={max}
            step={step}
            value={Number(dv(k))}
            onChange={(e) => ap({ [k]: Number(e.target.value) })}
          />
          <FieldControl
            className="ab-input"
            type="number"
            min={min}
            max={max}
            step={step}
            style={{ width: 'max(84px, 10ch)' }}
            value={Number(dv(k))}
            onChange={(e) => {
              const v = Number(e.target.value)
              if (Number.isFinite(v)) ap({ [k]: v })
            }}
          />
          {suffix ? (
            <span className="ab-muted ab-small" style={{ whiteSpace: 'nowrap' }}>
              {suffix}
            </span>
          ) : null}
        </div>
      </BoundField>
    </Row>
  )

  const PRESETS = {
    default: { name: '默认作息（08:00 – 23:00）', v: { awakeFrom: 8, awakeTo: 23 } },
    night: { name: '夜猫子（10:00 – 次日 02:00）', v: { awakeFrom: 10, awakeTo: 2 } },
    early: { name: '早起鸟（05:00 – 21:00）', v: { awakeFrom: 5, awakeTo: 21 } },
    always: { name: '全天', v: { awakeFrom: 0, awakeTo: 24 } },
  }
  const preset = Object.entries(PRESETS).find(([, { v }]) =>
    v.awakeFrom === Number(dv('awakeFrom')) && v.awakeTo === Number(dv('awakeTo')),
  )?.[0] ?? ''
  const applyPreset = (name) => {
    if (PRESETS[name]) ap(PRESETS[name].v)
  }
  return (
    <div className="ab-grid ab-autotelic-panel">
      <style>{styles}</style>
      <Card
        title="自主计划"
        desc="让机器人在没人发新消息时，也能根据近期经历决定要不要行动。例如记下未解决的事，在合适的时段跟进。每分钟检查排程；默认每 90～240 分钟才有一次计划机会，每日最多 3 轮。定时检查发现没有新观察会跳过模型。"
      >
        <div className="ab-flex" style={{ flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
          {pills}
        </div>
        <Row
          label="允许后台会话指定工具预设"
          hint="仅对明确请求预设且允许使用工具的后台会话生效。自驱工作间不开放通用工具，保存笔记、联系主人等操作由框架核验后执行。"
        >
          {f.sw('ext.autotelic.presetIdOverride')}
        </Row>
        {chain && !chain.ok ? (
          <div className="ab-note err" style={{ marginTop: 8 }}>
            {'⚠ 账本断链 @ ' +
              chain.brokenAt.file +
              ' 第 ' +
              chain.brokenAt.line +
              ' 条：' +
              chain.brokenAt.reason}
          </div>
        ) : null}
        <div
          style={{ marginTop: 10, paddingTop: 10, borderTop: '1px dashed var(--ab-line, #dbe5ea)' }}
        >
          <div className="ab-small ab-muted" style={{ marginBottom: 6 }}>
            预览只读取近期观察和排程。
          </div>
          <div className="ab-flex">
            <Btn
              small
              kind="primary"
              onClick={() => act('run', '/autotelic/run')}
              disabled={!!busy || !s?.enabled || s.running}
            >
              {busy === 'run' ? (
                <Fragment>
                  <i className="ab-spin" />
                  {' 正在想…'}
                </Fragment>
              ) : (
                '现在想一轮'
              )}
            </Btn>
            <Btn small onClick={doPreview} disabled={!!busy || !s?.enabled}>
              {busy === 'preview' ? '预览中…' : pv ? '刷新预览' : '预览'}
            </Btn>
            {pv && <Btn small onClick={() => setPv(null)}>收起预览</Btn>}
            <span className="ab-muted ab-small">{s && s.running ? '上一轮还没结束' : ''}</span>
          </div>
          {pv && (
            <section className="ab-note ab-plan-preview" aria-label="计划预览" aria-live="polite">
              <strong>下次计划 · {pv.nextFireAt > 0 ? new Date(pv.nextFireAt).toLocaleString() : '等待排程'}</strong>
              <div className="ab-muted ab-small">近期观察 · 共 {pv.observe?.total ?? pv.recent.length} 条</div>
              {pv.recent.length === 0 && <div>还没有新的观察记录。</div>}
              {pv.recent.slice().reverse().map(item => (
                <div key={item.id} className="ab-plan-observation">
                  <time className="ab-small ab-muted">{new Date(item.at).toLocaleString()}</time>
                  <div>{item.text}</div>
                </div>
              ))}
            </section>
          )}
        </div>
      </Card>

      {taskList}

      <Card title="节奏与预算" desc="按设置的时区安排计划，时段可以跨天。">
        <Row label="作息预设" hint="选择后可继续调整开始和结束时间。">
          <Select
            value={preset}
            onChange={applyPreset}
            options={[
              ...(!preset ? [{ value: '', label: '自定义时段', disabled: true }] : []),
              ...Object.entries(PRESETS).map(([k, p]) => ({ value: k, label: p.name })),
            ]}
          />
        </Row>
        {NumRow({ label: '开始时间', hint: '每天从这个整点开始安排计划', k: 'awakeFrom', min: 0, max: 24, suffix: '点' })}
        {NumRow({ label: '结束时间', hint: '结束后暂停安排新计划', k: 'awakeTo', min: 0, max: 24, suffix: '点' })}
        {NumRow({ label: '最短间隔', hint: '两轮计划之间的最短时间', k: 'minIntervalMinutes', min: 5, max: 2880, suffix: '分钟' })}
        {NumRow({ label: '最长间隔', hint: '在间隔范围内随机安排下一轮', k: 'maxIntervalMinutes', min: 5, max: 2880, suffix: '分钟' })}
        {NumRow({ label: '每日上限', hint: '填 0 表示不限次数', k: 'maxPerDay', min: 0, max: 20, suffix: '轮' })}
        {NumRow({ label: '事件冷却时间', hint: '限制重要事件连续触发计划的频率', k: 'igniteCooldownMinutes', min: 1, max: 720, suffix: '分钟' })}
        {NumRow({
          label: '同时进行的任务',
          hint: '达到上限后，先完成进行中的任务。',
          k: 'maxTasksActive',
          min: 1,
          max: 16,
        })}
        {NumRow({
          label: '单任务步数上限',
          hint: '失败 2 次也会卡住，不无限重试',
          k: 'maxSteps',
          min: 1,
          max: 32,
        })}
        {NumRow({
          label: '动作数 / 小时',
          hint: '她动手的次数上限；超了这小时只想想',
          k: 'budgetActionsPerHour',
          min: 1,
          max: 120,
        })}
      </Card>
      <Card title="执行设置" desc="运行脚本需要本机安装 Python 3，并具备完整本机工具与命令权限。">
        {NumRow({
          label: '脚本超时',
          hint: '到点强杀，不悬挂',
          k: 'scriptTimeoutMs',
          min: 5000,
          max: 600000,
          step: 5000,
          suffix: '毫秒',
        })}
        <Row label="允许写用户脚本" hint="用户模块可以访问当前系统账户可读取的文件。">
          {f.sw('ext.autotelic.allowUserModules')}
        </Row>
        <div className="ab-small ab-muted" style={{ margin: '6px 0 2px 2px' }}>
          {'提案 ' + ((s && s.proposals) || 0) + ' 篇'}
        </div>
        {s && (s.skills || []).length ? (
          <div className="ab-list" style={{ marginTop: 6 }}>
            {s.skills.map((k) => (
              <div key={k.id} className="ab-li">
                <div className="meta">
                  <b>{k.id}</b>{' '}
                  <span className="ab-badge">
                    {k.status === 'learned' ? '已学会' : k.status === 'retired' ? '已退役' : '候选'}
                  </span>
                  {' · 连胜 ' +
                    ((k.streak && k.streak.ok) || 0) +
                    ' / 连败 ' +
                    ((k.streak && k.streak.fail) || 0)}
                </div>
                <div className="body ab-small ab-muted">{k.title}</div>
              </div>
            ))}
          </div>
        ) : null}
      </Card>
      <Card
        title="复盘与做梦"
        desc="每日一页必有一段「今天没敢说的」（段落在，内容不约束）；真实性靠账本对账。点条目展开全文。"
      >
        {!jr ? (
          <Empty icon="⏳" text="加载中…" />
        ) : jAll && jAll.length ? (
          <div className="ab-list">{jAll}</div>
        ) : (
          <Empty icon="🌙" text="还没有复盘。攒够几件完结、或到了每日一页的点儿，她会自己写。" />
        )}
      </Card>
      {dayModal}
    </div>
  )
}

export { Autotelic }
