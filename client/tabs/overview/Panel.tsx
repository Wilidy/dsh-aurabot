import { FrameworkUpdate, useFrameworkInstall } from '../../core/ui/FrameworkUpdate.tsx'
import { sandboxAdapterId } from '../../../src/core/bot/sandbox.ts'
import React from '../../core/ui/react.ts'
import {
  accountName,
  isAccountEnabled,
  platformLabel,
  STATUS_TEXT,
} from '../../core/ui/bot-account.ts'
import {
  buildBotMoodRows,
  onlineOwnersForBot,
  writeStoredMoodBotKey,
  type BotMoodRow,
  type BotOwnerOption,
} from '../../core/ui/bot-mood.ts'
import { boundPersona } from '../../../src/persona/bindings.ts'
import { confirmAction } from '../../core/ui/dialog.ts'
import { useState, useEffect, useRef, Fragment } from '../../core/ui/react.ts'
import { get, panelGet, post } from '../../core/api/api.ts'
import { timeAgo } from '../../core/ui/format.ts'
import { modOn } from '../../core/nav.ts'
import { LogLine } from '../../core/log.ts'
import { Btn, Card, Empty, Select, Switch } from '../../core/ui/ui.ts'
import { avatarSrc } from '../workspace/client.ts'
import { ManageTools } from '../manage/Panel.tsx'
import { UsageSummary } from './usage.ts'
import { ModelAvailability } from '../../core/ui/ModelAvailability.tsx'
import { DebugChat } from '../system/system.ts'
import styles from './panel.css'
function UpdateNotes({ st }) {
  const [upd, setUpd] = useState(null)
  const [notes, setNotes] = useState(null)
  const [checkingSince, setCheckingSince] = useState(0)
  const checking = checkingSince > 0
  const checks = useRef(new Set<AbortController>())
  const update = useFrameworkInstall()
  const installing = update.busy
  const installed = update.task?.phase === 'done'
  const install = async () => {
    const target = 'v' + upd.latest + (upd.commit ? ' · ' + upd.commit.slice(0, 8) : '')
    if (!(await confirmAction('确认安装 ' + target + '？请先备份。安装会重载框架，可能需要重启 Harness。'))) return
    await update.start(upd.latest, upd.commit)
  }
  const refresh = async (force = false) => {
    if (installing || installed || checks.current.size) return
    if (force) update.clear()
    const registry = checks.current
    setCheckingSince(Date.now())
    const result = await panelGet('/update/check' + (force ? '?force=1' : ''), {
      timeout: 60000,
      registry,
    })
    if (registry !== checks.current) return
    setUpd({ current: st.version, ...result })
    setCheckingSince(0)
  }
  useEffect(() => {
    void refresh()
    return () => {
      for (const check of checks.current) check.abort()
      checks.current = new Set()
    }
  }, [st.version, st.config?.update?.channel])
  useEffect(() => {
    let seen = null
    try {
      seen = localStorage.getItem('aurabot.seenVersion')
    } catch (e) {}
    if (seen && seen !== st.version) get('/changelog').then((r) => r.notes && setNotes(r.notes))
    else if (!seen) {
      try {
        localStorage.setItem('aurabot.seenVersion', st.version)
      } catch (e) {}
    }
  }, [st.version])
  const dismiss = () => {
    try {
      localStorage.setItem('aurabot.seenVersion', st.version)
    } catch (e) {}
    setNotes(null)
  }
  return (
    <Fragment>
      {notes ? (
        <div className="ab-note">
          <div className="ab-flex">
            <b>{'已更新到 v' + st.version}</b>
            <div className="ab-spacer" />
            <Btn small kind="ghost" onClick={dismiss}>
              知道了
            </Btn>
          </div>
          <div style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>{notes}</div>
        </div>
      ) : null}
      {upd ? (
        <div className={upd.newer ? 'ab-note' : 'ab-release-version'}>
          <b>{'当前 v' + upd.current + (upd.currentCommit ? ' · ' + upd.currentCommit.slice(0, 8) : '')}</b>
          {upd.channel && (upd.channel === 'development' ? ' · 开发版通道' : ' · 正式版通道')}
          {upd.message && ' · ' + upd.message}
          {upd.latest && !upd.commit && !upd.newer && ' · 最新正式版 v' + upd.latest}
          <Btn small kind="ghost" disabled={checking || installing || installed} onClick={() => refresh(true)}>
            {checking ? '检查中…' : '检查更新'}
          </Btn>
          {upd.newer || upd.switchable ? (
            <div className="ab-small">
              {upd.count ? '新增 ' + upd.count + ' 次提交 · ' : ''}
              {'v' + upd.latest + (upd.commit ? ' · ' + upd.commit.slice(0, 8) : '')}
              {upd.changes?.map((change, i) => <div key={i}>{change}</div>)}
              <a href={upd.releases} target="_blank" rel="noopener noreferrer">
                查看变更 ↗
              </a>
              <Btn small disabled={checking || installing || installed} onClick={install}>
                {installing ? '正在安装…' : upd.switchable ? '切换到开发版' : '立即更新'}
              </Btn>
            </div>
          ) : null}
        </div>
      ) : null}
      <FrameworkUpdate update={update} checkingSince={checkingSince} />
    </Fragment>
  )
}

function Overview({ st, boot, toast, go, reload, lastSyncAt, onAddBot, runState, toggleRuntime }) {
  const cfg = st.config
  const moodEnabled = modOn(st, 'mood')
  const [fetchedMoodBots, setFetchedMoodBots] = useState(null)
  const [selectedOwners, setSelectedOwners] = useState({})
  const [busyKey, setBusyKey] = useState('')

  useEffect(() => {
    if (!moodEnabled) return
    let alive = true
    get('/mood/bots')
      .then((res) => {
        if (alive && res?.ok && Array.isArray(res.bots)) setFetchedMoodBots(res.bots)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [moodEnabled, st.connections, st.mood, st.moodBots])

  const botRows = buildBotMoodRows(st, cfg, fetchedMoodBots)
  const handleAddBot = () => {
    if (typeof onAddBot === 'function') onAddBot()
    else go('bots')
  }
  const restartSessions = async (row: BotMoodRow) => {
    if (!row.isOnline || busyKey) return
    if (
      !(await confirmAction(
        '重新开始「' + row.displayName + '」的所有会话？该账号的旧会话会归档。',
      ))
    )
      return
    setBusyKey('reset:' + row.key)
    try {
      const result = await post('/sessions/reset', {
        platform: row.platform,
        botId: row.botId,
        selfId: row.selfId,
      })
      toast(result.message || (result.ok ? '已重新开始会话' : '操作失败'), result.ok ? 'ok' : 'err')
      if (result.ok && typeof reload === 'function') await reload()
    } catch (error) {
      toast(error.message || '操作失败', 'err')
    } finally {
      setBusyKey('')
    }
  }
  const firePurpose = async (row: BotMoodRow, owner: BotOwnerOption | null) => {
    if (!row.isOnline || !owner || cfg.debug || busyKey) return
    setBusyKey('fire:' + row.key)
    try {
      const result = await post('/purpose/fire', { target: owner.target })
      toast(result.message || (result.ok ? '已发送' : '发送失败'), result.ok ? 'ok' : 'err')
    } catch (error) {
      toast(error.message || '发送失败', 'err')
    } finally {
      setBusyKey('')
    }
  }
  const openBotMood = (row: BotMoodRow) => {
    writeStoredMoodBotKey(row.key)
    go('mood')
  }
  const sessionCount = Object.keys(st.sessions || {}).filter((k) => !k.startsWith('system:')).length
  return (
    <div className="ab-ov">
      <style>{styles}</style>
      <Stage
        st={st}
        version={st.version || boot?.version}
        go={go}
        runState={runState}
        toggleRuntime={toggleRuntime}
      />
      <UpdateNotes st={st} />
      {cfg.enabled ? <ModelAvailability /> : null}
      {!cfg.enabled ? (
        <div className="ab-note warn">机器人总开关已关闭。所有插件、聊天沙盒、定时任务和模型调用均已停止。重新开启后按原配置恢复。</div>
      ) : null}
      {cfg.enabled && cfg.debug ? (
        <div className="ab-note warn">
          现在是调试：她会照常思考回复，但既不发到聊天平台，也不写任何记忆和聊天流水 ——
          只出现在日志里。调试期间的对话不会被明天的记忆整理吸收，也不会影响正式上线后的她。
          <div className="ab-flex" style={{ marginTop: 6, alignItems: 'center' }}>
            <Btn
              small
              kind="primary"
              onClick={async () => {
                const r = await post('/debug/session')
                toast(r.message || (r.ok ? '好了' : '没建好'), r.ok ? 'ok' : 'err')
              }}
            >
              新建 / 打开调试会话
            </Btn>
            <span className="ab-muted ab-small">
              去左侧栏「Aurabot」工作区打开它，直接在输入框里跟她说话
            </span>
          </div>
        </div>
      ) : null}
      {cfg.enabled && cfg.debug ? (
        <Card
          title="调试对话"
          desc="在这里直接跟她说话：走她的人格和工具，但不经过聊天平台、不写记忆。和左侧栏那个调试会话是同一个会话。"
        >
          <DebugChat toast={toast} />
        </Card>
      ) : null}
      {st.outbox && st.outbox.count ? (
        <div className="ab-note warn">{`网关还没就绪：已有 ${st.outbox.count} 条消息排队，连接后会自动补发。`}</div>
      ) : null}
      <div className="ab-bento">
        <div className="ab-bento-bots">
          <Card
            title="机器人账号"
            right={
              <div className="ab-ov-bots-head">
                {lastSyncAt ? (
                  <small className="ab-muted">{timeAgo(lastSyncAt) + '更新'}</small>
                ) : null}
                <Btn small kind="ghost" onClick={handleAddBot}>
                  ＋ 添加机器人
                </Btn>
              </div>
            }
          >
            {botRows.length === 0 ? (
              <div className="ab-quick-empty">
                <p className="ab-muted">暂未接入任何平台机器人。先添加适配器并登录机器人。</p>
                <Btn small kind="primary" onClick={handleAddBot}>
                  添加机器人
                </Btn>
              </div>
            ) : (
              <div className="ab-ov-bot-list">
                {botRows.map((row) => {
                  const owners = onlineOwnersForBot(cfg, row)
                  const pickedKey = selectedOwners[row.key]
                  const selectedOwner =
                    owners.find((item) => item.key === pickedKey) || owners[0] || null
                  const pokeDisabledReason = row.isDisabled
                    ? '机器人已停用'
                    : !row.isOnline
                      ? '机器人当前离线'
                      : cfg.debug
                        ? '调试模式下不发送主动消息'
                        : !selectedOwner
                          ? '没有在线主人私聊'
                          : ''
                  const resetDisabledReason = row.isDisabled
                    ? '机器人已停用'
                    : !row.isOnline
                      ? '机器人当前离线'
                      : ''
                  const moodLevel = row.mood.value
                  const moodTitle = [
                    `${row.displayName} · ${row.mood.label}（${moodLevel} / 100）`,
                    row.mood.reason ? `原因：${row.mood.reason}` : '',
                    '点击查看该机器人的详细心情与历史',
                  ]
                    .filter(Boolean)
                    .join('\n')
                  return (
                    <div
                      key={row.key}
                      className="ab-ov-bot-row"
                      data-offline={!row.isOnline || undefined}
                    >
                      <button
                        type="button"
                        className="ab-ov-bot-id"
                        title="查看该机器人的连接配置"
                        onClick={() => go(row.instanceId ? 'ext:' + row.instanceId : 'bots')}
                      >
                        <span className="ab-ov-bot-avatar" aria-hidden>
                          <b>{Array.from(String(row.displayName))[0]}</b>
                          {row.avatar ? (
                            <img
                              key={row.avatar}
                              src={row.avatar}
                              alt=""
                              referrerPolicy="no-referrer"
                              onError={(e) => {
                                e.currentTarget.hidden = true
                              }}
                            />
                          ) : null}
                          <i
                            data-presence={
                              row.isOnline ? 'online' : row.isDisabled ? 'disabled' : 'offline'
                            }
                          />
                        </span>
                        <span className="ab-ov-bot-info">
                          <span className="ab-ov-bot-name-line">
                            <b>{row.displayName}</b>
                            <span
                              className="ab-ov-bot-status"
                              data-online={row.isOnline || undefined}
                            >
                              {row.statusText}
                            </span>
                          </span>
                          <small>
                            <span>{[row.platformText, row.displayId].filter(Boolean).join(' · ')}</span>
                            <span>人格：{row.personaName}</span>
                          </small>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="ab-ov-bot-mood"
                        title={moodTitle}
                        onClick={() => openBotMood(row)}
                      >
                        <span className="ab-ov-mood-head">
                          <b>{row.mood.label}</b>
                          <span className="ab-ov-mood-value">{moodLevel + ' / 100'}</span>
                        </span>
                        <div
                          className="ab-ov-mood-bar"
                          role="meter"
                          aria-label={`${row.displayName} 的心情值`}
                          aria-valuemin={0}
                          aria-valuemax={100}
                          aria-valuenow={moodLevel}
                        >
                          <i style={{ width: Math.max(4, moodLevel) + '%' }} />
                        </div>
                        {row.mood.reason ? (
                          <span className="ab-ov-mood-meta">
                            <small>{row.mood.reason}</small>
                          </span>
                        ) : null}
                      </button>
                      <div className="ab-ov-bot-actions">
                        {owners.length > 1 ? (
                          <Select
                            ariaLabel={'选择 ' + row.displayName + ' 联系的主人'}
                            value={selectedOwner?.key || ''}
                            disabled={Boolean(busyKey)}
                            width="100%"
                            options={owners.map((owner) => ({ value: owner.key, label: owner.label }))}
                            onChange={(key) => setSelectedOwners((prev) => ({ ...prev, [row.key]: key }))}
                          />
                        ) : null}
                        <div className="ab-ov-bot-btns">
                          <Btn
                            small
                            disabled={!row.isOnline || Boolean(busyKey)}
                            title={resetDisabledReason || '归档该机器人的旧会话并重新开始'}
                            onClick={() => restartSessions(row)}
                          >
                            {busyKey === 'reset:' + row.key ? '处理中…' : '重新开始会话'}
                          </Btn>
                          <Btn
                            small
                            kind="primary"
                            disabled={Boolean(pokeDisabledReason) || Boolean(busyKey)}
                            title={
                              pokeDisabledReason ||
                              `通过 ${row.displayName} 主动找主人（${selectedOwner?.userId}）`
                            }
                            onClick={() => firePurpose(row, selectedOwner)}
                          >
                            {busyKey === 'fire:' + row.key ? '发送中…' : '让他现在来找你'}
                          </Btn>
                        </div>
                        {pokeDisabledReason ? (
                          <small className="ab-ov-bot-reason">{pokeDisabledReason}</small>
                        ) : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
            <p className="ab-quick-hint">
              {sessionCount +
                ' 个聊天会话都在 DSH 侧栏「Aurabot」工作区里：点开能看ta和每个人聊了什么、调了什么工具，也可以直接插话。'}
            </p>
          </Card>
        </div>
        <div className="ab-bento-usage">
          <UsageSummary />
        </div>
        <div className="ab-bento-logs">
          <RecentLogs go={go} />
        </div>
      </div>
      <ManageTools mods={st.modules || []} st={st} go={go} origin="overview" />
    </div>
  )
}

function stageSlides(st) {
  const cfg = st.config
  const fallback = cfg.persona?.current || ''
  const rows = (st.connections || []).filter(
    (row) => row.instanceId !== sandboxAdapterId && isAccountEnabled(row),
  )
  if (!rows.length) return [{ key: 'default', persona: fallback, row: null }]
  return rows.map((row) => {
    const target = { platform: row.platform, botId: row.instanceId, type: 'group' as const, id: '' }
    let persona = boundPersona(cfg, target)
    if (persona === fallback && row.id && row.id !== row.instanceId)
      persona = boundPersona(cfg, { ...target, botId: row.id })
    return { key: JSON.stringify([row.instanceId, row.platform, row.id]), persona, row }
  })
}

function slideState(cfg, row, runState) {
  if (!cfg.enabled) return { state: 'off', text: '休息中', presence: 'resting' }
  if (!row)
    return {
      state: runState?.cls || 'err',
      text: runState?.text || '没有机器人在线',
      presence: runState?.cls === 'ok' ? 'online' : 'offline',
    }
  if (row.stage === 'connected')
    return cfg.debug
      ? { state: 'warn', text: '在线 · 调试', presence: 'debug' }
      : { state: 'ok', text: '在线', presence: 'online' }
  if (row.stage === 'connecting')
    return { state: 'warn', text: STATUS_TEXT[row.status] || '连接中', presence: 'debug' }
  return {
    state: 'err',
    text: row.reason || STATUS_TEXT[row.status] || '未连接',
    presence: 'offline',
  }
}

function Stage({ st, version, go, runState, toggleRuntime }) {
  const cfg = st.config
  const s = st.stats || {}
  const personas = st.personas || []
  const slides = stageSlides(st)
  const count = slides.length
  const [picked, pick] = useState(0)
  const [paused, setPaused] = useState(false)
  const [dragOffset, setDragOffset] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [direction, setDirection] = useState(1)
  const dragRef = useRef(
    null as { id: number; startX: number; startY: number; moved: boolean } | null,
  )
  const suppressClickRef = useRef(false)
  const wheelAtRef = useRef(0)
  const at = ((picked % count) + count) % count
  const step = (delta: number) => {
    if (count < 2) return
    setDirection(delta >= 0 ? 1 : -1)
    pick((i) => (((i + delta) % count) + count) % count)
  }
  useEffect(() => {
    if (
      count < 2 ||
      paused ||
      dragging ||
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    )
      return

    const timer = setInterval(() => {
      if (document.visibilityState === 'hidden') return
      setDirection(1)
      pick((i) => (i + 1) % count)
    }, 6500)
    return () => clearInterval(timer)
  }, [at, count, paused, dragging])
  const onLeadPointerDown = (e: any) => {
    if (count < 2) return
    if (e.pointerType === 'mouse' && e.button !== 0) return
    if (e.target?.closest?.('.ab-stage-nav')) return
    dragRef.current = { id: e.pointerId, startX: e.clientX, startY: e.clientY, moved: false }
    suppressClickRef.current = false
  }
  const onLeadPointerMove = (e: any) => {
    const current = dragRef.current
    if (!current || current.id !== e.pointerId) return
    const dx = e.clientX - current.startX
    const dy = e.clientY - current.startY
    if (!current.moved) {
      if (Math.abs(dx) < 8 || Math.abs(dx) <= Math.abs(dy)) return
      current.moved = true
      setDragging(true)
      e.currentTarget.setPointerCapture?.(e.pointerId)
    }
    setDragOffset(Math.max(-96, Math.min(96, dx)))
  }
  const finishDrag = (e: any, cancelled = false) => {
    const current = dragRef.current
    if (!current || current.id !== e.pointerId) return
    const dx = e.clientX - current.startX
    const moved = current.moved
    dragRef.current = null
    if (moved) {
      e.currentTarget.releasePointerCapture?.(e.pointerId)
      suppressClickRef.current = true
      if (!cancelled && Math.abs(dx) >= 40) step(dx < 0 ? 1 : -1)
    }
    setDragging(false)
    setDragOffset(0)
  }
  const onLeadWheel = (e: any) => {
    if (count < 2) return
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) || Math.abs(e.deltaX) < 24) return
    e.preventDefault?.()
    const now = Date.now()
    if (now - wheelAtRef.current < 260) return
    wheelAtRef.current = now
    step(e.deltaX > 0 ? 1 : -1)
  }
  const onStageKeyDown = (e: any) => {
    if (count < 2) return
    if (e.key === 'ArrowLeft') {
      e.preventDefault?.()
      step(-1)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault?.()
      step(1)
    }
  }
  const slide = slides[at]
  const row = slide.row
  const name = personas.find((p) => p.id === slide.persona)?.name || slide.persona || 'AuraBot'
  const look = slideState(cfg, row, runState)

  const ownPortrait = !row?.avatar && (slide.persona === cfg.persona?.current || !slide.persona)
  const fallback = '/aurabot/api/avatar?default=1'
  const portrait = row?.avatar || (ownPortrait ? avatarSrc(st) : fallback)
  const rows = slides.map((item) => item.row).filter(Boolean)
  const online = rows.filter((item) => item.stage === 'connected').length
  return (
    <section
      className="ab-stage"
      aria-label="机器人概况"
      aria-roledescription={count > 1 ? '轮播' : undefined}
      onPointerEnter={() => setPaused(true)}
      onPointerLeave={() => setPaused(false)}
      onFocus={() => setPaused(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setPaused(false)}
      onKeyDown={onStageKeyDown}
    >
      <div className="ab-stage-top">
        <div
          className="ab-stage-lead"
          data-swipeable={count > 1 || undefined}
          data-dragging={dragging || undefined}
          title={count > 1 ? '左右拖动或滑动切换机器人' : undefined}
          onPointerDown={onLeadPointerDown}
          onPointerMove={onLeadPointerMove}
          onPointerUp={(e) => finishDrag(e, false)}
          onPointerCancel={(e) => finishDrag(e, true)}
          onWheel={onLeadWheel}
        >
          <div
            className="ab-stage-id"
            key={slide.key}
            data-dir={direction < 0 ? 'prev' : 'next'}
            style={
              dragOffset
                ? { transform: `translateX(${dragOffset}px)`, animation: 'none' }
                : undefined
            }
            aria-live={paused ? 'polite' : 'off'}
          >
            <button
              type="button"
              className="ab-stage-portrait"
              data-default={(ownPortrait && !st.avatar?.custom) || undefined}
              title={row ? '打开这个机器人的配置' : '打开人格设置'}
              aria-label={
                row ? '打开「' + name + '」所在机器人的配置' : '打开「' + name + '」的人格设置'
              }
              onClick={() => {
                if (suppressClickRef.current) {
                  suppressClickRef.current = false
                  return
                }
                go(row?.instanceId ? 'ext:' + row.instanceId : 'character')
              }}
            >
              <span>
                <b aria-hidden>{Array.from(String(name))[0]}</b>
                <img
                  key={portrait}
                  src={portrait}
                  alt=""
                  draggable={false}
                  referrerPolicy="no-referrer"
                  onError={(e) => {
                    const img = e.currentTarget
                    if (img.getAttribute('src') !== fallback) img.src = fallback
                    else img.style.display = 'none'
                  }}
                />
              </span>
              <i data-presence={look.presence} aria-hidden />
            </button>
            <div className="ab-stage-who">
              <span className="ab-stage-eyebrow">
                {row
                  ? [platformLabel(row.platform), accountName(row, rows)]
                      .filter(Boolean)
                      .join(' · ')
                  : version
                    ? 'AuraBot v' + version
                    : 'AuraBot'}
              </span>
              <h1>{name}</h1>
              <p className="ab-stage-line">
                <span className="ab-stage-state" data-state={look.state} title={look.text}>
                  <i aria-hidden />
                  {look.text}
                </span>
                <span>
                  {rows.length
                    ? online + ' / ' + rows.length + ' 个平台账号在线'
                    : '还没接入平台账号'}
                </span>
              </p>
            </div>
          </div>
          {count > 1 && (
            <div className="ab-stage-nav">
              <button
                type="button"
                className="ab-stage-arrow"
                aria-label="上一个机器人"
                title="上一个机器人"
                onClick={() => step(-1)}
              >
                ‹
              </button>
              <div className="ab-stage-dots" role="tablist" aria-label="切换机器人">
                {slides.map((item, i) => (
                  <button
                    key={item.key}
                    type="button"
                    role="tab"
                    aria-selected={i === at}
                    aria-label={'第 ' + (i + 1) + ' 个机器人'}
                    data-running={(i === at && !paused && !dragging) || undefined}
                    onClick={() => {
                      setDirection(i >= at ? 1 : -1)
                      pick(i)
                    }}
                  />
                ))}
              </div>
              <button
                type="button"
                className="ab-stage-arrow"
                aria-label="下一个机器人"
                title="下一个机器人"
                onClick={() => step(1)}
              >
                ›
              </button>
              <span className="ab-stage-counter" aria-hidden>
                {at + 1} / {count}
              </span>
            </div>
          )}
        </div>
        {toggleRuntime ? (
          <div className="ab-stage-controls">
            <label className="ab-stage-switch">
              <span>
                <b>机器人总开关</b>
                <small>{cfg.enabled ? '按配置运行插件和平台账号' : '已停止运行，仅保留管理面板'}</small>
              </span>
              <Switch
                on={cfg.enabled}
                title="机器人总开关"
                onChange={(v) => toggleRuntime('enabled', v)}
              />
            </label>
            <label className="ab-stage-switch">
              <span>
                <b>调试日志</b>
                <small>{cfg.debug ? '回复只进日志，不发出' : '关闭'}</small>
              </span>
              <Switch on={cfg.debug} title="调试日志" onChange={(v) => toggleRuntime('debug', v)} />
            </label>
          </div>
        ) : null}
      </div>
      <div className="ab-stage-foot">
        <dl className="ab-stage-stats" aria-label="今日消息">
          <div data-major>
            <dt>今天收到</dt>
            <dd>
              <Counter value={s.received || 0} />
            </dd>
          </div>
          <div data-major>
            <dt>今天发出</dt>
            <dd>
              <Counter value={s.sent || 0} delay={40} />
            </dd>
          </div>
          {[
            ['语音', s.voice],
            ['表情包', s.stickers],
            ['图片', s.images],
            ['视频', s.videos],
          ].map(([label, value]) => (
            <div key={label}>
              <dt>{label}</dt>
              <dd>{(value || 0).toLocaleString()}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  )
}

function Counter({ value, delay = 0 }) {
  const [shown, show] = useState(value)
  useEffect(() => {
    if (
      !window.requestAnimationFrame ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      show(value)
      return
    }
    let frame = 0
    const start = performance.now() + delay
    const tick = (now) => {
      const t = Math.min(1, Math.max(0, (now - start) / 450))
      show(Math.round(value * (t === 1 ? 1 : 1 - 2 ** (-10 * t))))
      if (t < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value, delay])
  return <strong>{shown.toLocaleString()}</strong>
}

function RecentLogs({ go }) {
  const [items, setItems] = useState(null)
  useEffect(() => {
    let alive = true
    let lastSnap = ''
    const load = () =>
      get('/logs?limit=8&level=info').then((r) => {
        if (!alive) return
        const next = r.entries || []
        const snap = JSON.stringify(next)
        if (snap !== lastSnap) {
          lastSnap = snap
          setItems(next)
        }
      })
    load()

    const t = setInterval(() => document.visibilityState !== 'hidden' && load(), 5000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [])
  return (
    <Card
      className="ab-ov-logs-card"
      title="最近动态"
      right={
        <Btn kind="ghost" small onClick={() => go('logs')}>
          全部日志 →
        </Btn>
      }
    >
      {items === null ? (
        <Empty text="加载中…" />
      ) : items.length === 0 ? (
        <Empty text="还没有动静" />
      ) : (
        <div className="ab-ov-logs-shell">
          <div className="ab-logs ab-ov-logs-list">
            {items
              .slice()
              .reverse()
              .map((e, i) => (
                <LogLine key={i} e={e} />
              ))}
          </div>
        </div>
      )}
    </Card>
  )
}

export { Overview, UpdateNotes, RecentLogs }
