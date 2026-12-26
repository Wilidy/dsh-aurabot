import {
  FrameworkUpdate,
  SourceUpgrade,
  useFrameworkInstall,
} from '../../core/ui/FrameworkUpdate.tsx'
import { platformSearch } from '../../core/canvas.ts'
import React from '../../core/ui/react.ts'
import { Button } from '../../openaffectui/ui/Button.tsx'
import {
  buildBotMoodRows,
  onlineOwnersForBot,
  writeStoredMoodBotKey,
  type BotMoodRow,
  type BotOwnerOption,
} from '../../core/ui/bot-mood.ts'
import { resetAccount, resetAccounts, resetTargets } from '../../core/ui/reset-accounts.ts'
import { confirmAction } from '../../core/ui/dialog.ts'
import { useState, useEffect, useRef, Fragment } from '../../core/ui/react.ts'
import { get, panelGet, post } from '../../core/api/api.ts'
import { timeAgo } from '../../core/ui/format.ts'
import { modOn } from '../../core/nav.ts'
import { Btn, Card, Select, ValueSwap, FlowNumber, VersionText } from '../../core/ui/ui.ts'
import { UsageSummary } from './usage.ts'
import { ModelAvailability } from '../../core/ui/ModelAvailability.tsx'
import { Activity } from './Activity.tsx'
import { CompanionChat } from './CompanionChat.tsx'
import styles from './panel.css'
import { BotMoodDialog } from './BotMoodDialog.tsx'
import { AccountFace } from '../../core/ui/AccountFace.tsx'
import { conversationPatch, homeConversation } from '../../core/console-view.ts'
function UpdateNotes({ st, toast }) {
  const [hidden, setHidden] = useState('')
  const [upd, setUpd] = useState(null)
  const [notes, setNotes] = useState(null)
  const [checkingSince, setCheckingSince] = useState(0)
  const checking = checkingSince > 0
  const checks = useRef(new Set<AbortController>())
  const update = useFrameworkInstall(!st.sourceCheckout)
  const installing = update.busy
  const source = st.sourceCheckout || upd?.channel === 'source'
  const installed = update.task?.phase === 'done'
  const updateKey = JSON.stringify([upd?.channel, upd?.latest, upd?.commit])
  const showUpdate = (upd?.newer || upd?.switchable) && hidden !== updateKey
  const ignore = () => {
    setHidden(updateKey)
    try {
      localStorage.setItem('aurabot.ignoredUpdate', updateKey)
    } catch {}
  }
  const install = async () => {
    const target = 'v' + upd.latest + (upd.commit ? ' · ' + upd.commit.slice(0, 8) : '')
    if (
      !(await confirmAction(
        '确认安装 ' + target + '？请先备份。安装会重载框架，可能需要重启 Harness。',
        { title: '安装框架更新', accept: '安装更新', destructive: true },
      ))
    )
      return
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
    let ignored = ''
    if (!force) {
      try {
        ignored = localStorage.getItem('aurabot.ignoredUpdate') || ''
      } catch {}
    }
    setHidden(ignored)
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
      {!!checkingSince && !update.task && <FrameworkUpdate update={update} checkingSince={checkingSince} />}
      {!checkingSince && <div className="release-headline" role="status" data-new={showUpdate || undefined}>
        <strong>{checking || !upd ? '正在检查更新' : installed ? '安装完成' : !upd.ok ? '检查更新失败' : showUpdate ? (upd.switchable ? '可切换开发版' : '检测到新版本') : upd.newer ? '已忽略此版本' : '已是最新版本'}</strong>
        {showUpdate && upd.latest && <VersionText value={upd.latest} from={upd.current || st.version} />}
      </div>}
      {notes ? (
        <div className="ab-note">
          <div className="ab-flex">
            <b>已更新到 v<VersionText value={st.version} /></b>
            <div className="ab-spacer" />
            <Btn small kind="ghost" onClick={dismiss}>
              知道了
            </Btn>
          </div>
          <div style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>{notes}</div>
        </div>
      ) : null}
      {upd ? (
        <div className="release-info">
          {showUpdate && (upd.count || upd.changes?.length || upd.releases) ? (
            <details className="release-changes"><summary>更新内容</summary>
              {upd.commit && <code>{upd.commit.slice(0, 8)}</code>}
              {upd.count ? <strong>新增 <FlowNumber value={upd.count} /> 次提交</strong> : null}
              {upd.changes?.map((change, i) => (
                <div key={i}>{change}</div>
              ))}
              {upd.releases && (
                <a href={upd.releases} target="_blank" rel="noopener noreferrer">
                  查看变更 ↗
                </a>
              )}
            </details>
          ) : null}
          <div className="ab-flex ab-version-actions">
            {upd.message && <span style={{ visibility: checking ? 'hidden' : undefined }}>{upd.message}</span>}
            <Btn
              small
              disabled={checking || installing || installed}
              onClick={() => refresh(true)}
            >
              {checking ? '检查中…' : '检查更新'}
            </Btn>
            {showUpdate && (
              <Btn small kind="ghost" disabled={checking || installing} onClick={ignore}>
                忽略此版本
              </Btn>
            )}
            {showUpdate && !source && (
              <Btn small kind="primary" trackBusy={false} disabled={checking || installing || installed} onClick={install}>
                {installing ? '正在安装…' : upd.switchable ? '切换到开发版' : '立即更新'}
              </Btn>
            )}
          </div>
          {source && !upd.ok && upd.releases && (
            <a href={upd.releases} target="_blank" rel="noopener noreferrer">
              查看变更 ↗
            </a>
          )}
          {source && (showUpdate || !upd.ok) && <SourceUpgrade toast={toast} />}
        </div>
      ) : null}
      {update.task && <FrameworkUpdate update={update} />}
      <small className="current-release">当前版本 <VersionText value={upd?.current || st.version} />{upd?.currentCommit && ' · ' + upd.currentCommit.slice(0, 8)}</small>
    </Fragment>
  )
}

function Overview({
  st,
  toast,
  go,
  reload,
  lastSyncAt,
  onAddBot,
  reloadAccounts,
  overviewMode = 'ambient',
  overviewVisit = 0,
}) {
  const [draft, setDraft] = useState('')
  const [compose, setCompose] = useState(false)
  const [moodKey, setMoodKey] = useState('')
  const ambient = overviewMode === 'ambient'
  useEffect(() => {
    if (compose) void reload?.()
    setCompose(false)
    setMoodKey('')
  }, [overviewVisit, ambient])
  const cfg = st.config
  const moodEnabled = modOn(st, 'mood')
  const [fetchedMoodBots, setFetchedMoodBots] = useState(null)
  const [selectedOwners, setSelectedOwners] = useState({})
  const [busyKey, setBusyKey] = useState('')
  const [usageRevision, resetUsageView] = useState(0)

  useEffect(() => {
    if (ambient || !moodEnabled) return
    let alive = true
    get('/mood/bots')
      .then((res) => {
        if (alive && res?.ok && Array.isArray(res.bots)) setFetchedMoodBots(res.bots)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [ambient, moodEnabled, st.connections, st.mood, st.moodBots])

  const botRows = buildBotMoodRows(st, cfg, fetchedMoodBots)
  const targets = resetTargets(st.connections || [])
  const [resetReport, setResetReport] = useState([] as string[])
  const restartAll = async () => {
    if (busyKey || !targets.length) return
    if (
      !(await confirmAction(
        `重新开始全部 ${targets.length} 个机器人账号的会话（含离线账号）？旧会话将归档，记忆保留。` +
          '成功重开的账号将清零本地 Token 用量、费用和插件占比。忙碌账号将跳过。模型服务商已产生的账单不变。',
        { title: '重新开始所有会话', accept: '归档并重开', destructive: true },
      ))
    )
      return
    setBusyKey('reset-all')
    setResetReport([])
    try {
      const { done, failed } = await resetAccounts(targets, post)
      setResetReport(failed)
      toast(`已处理 ${done} 个账号，${failed.length} 个未完成`, failed.length ? 'err' : 'ok')
      if (done) {
        resetUsageView((value) => value + 1)
        await reload?.()
      }
    } finally {
      setBusyKey('')
    }
  }
  const addPlugin = (search = '') => {
    if (typeof onAddBot === 'function') onAddBot(search)
    else go('global')
  }
  const restartSessions = async (row: BotMoodRow) => {
    if (!row.isOnline || busyKey) return
    if (
      !(await confirmAction(
        '重新开始「' +
          row.displayName +
          '」的所有会话？旧会话将归档，' +
          (botRows.length === 1
            ? '全部本地 Token 用量和插件占比将归零。'
            : '该机器人的本地 Token 用量和插件占比将归零，其他机器人不受影响。') +
          '模型服务商已产生的账单不变。',
        { title: '重新开始会话', accept: '归档并重开', destructive: true },
      ))
    )
      return
    setBusyKey('reset:' + row.key)
    try {
      const result = await resetAccount(
        { platform: row.platform, id: row.botId, selfId: row.selfId },
        post,
      )
      toast(result.message || (result.ok ? '已重新开始会话' : '操作失败'), result.ok ? 'ok' : 'err')
      if (result.ok) {
        resetUsageView((value) => value + 1)
        if (typeof reload === 'function') await reload()
      }
    } catch (error) {
      toast(error.message || '操作失败', 'err')
    } finally {
      setBusyKey('')
    }
  }
  const firePurpose = async (row: BotMoodRow, owner: BotOwnerOption | null) => {
    if (!row.isOnline || !owner || busyKey) return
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
    setMoodKey(row.key)
  }
  const selectedMood = moodKey && botRows.find(row => row.key === moodKey)
  const sessionCount = Object.keys(st.sessions || {}).filter((k) => !k.startsWith('system:')).length
  const stats = st.stats || {}
  return (
    <div className="ab-ov" data-mode={overviewMode}>
      <style>{styles}</style>
      {ambient ? (
        <Companion st={st} go={go} refresh={reloadAccounts || reload} toast={toast}
          compose={{ draft, setDraft, setCompose, open: compose, refresh: reload }}
        />
      ) : <Fragment>
      {selectedMood && moodEnabled && <BotMoodDialog row={selectedMood} close={() => setMoodKey('')} />}
      <div className="canvas-dashboard">
        <section className="window-card version-summary">
          <h3>版本更新</h3>
          <UpdateNotes st={st} toast={toast} />
        </section>
          <div className="ab-bento-bots">
            <Card
              title={moodEnabled ? '机器人账号与心情' : '机器人账号'}
              right={
                <div className="ab-ov-bots-head">
                  {lastSyncAt ? (
                    <small className="ab-muted">{timeAgo(lastSyncAt) + '更新'}</small>
                  ) : null}
                  <Btn small onClick={() => addPlugin(platformSearch)}>添加机器人</Btn>
                  {targets.length > 1 && (
                    <Btn small trackBusy={false} disabled={!!busyKey} onClick={restartAll}>
                      {busyKey === 'reset-all' ? '归档中…' : '重新开始所有会话'}
                    </Btn>
                  )}
                </div>
              }
            >
              {resetReport.length > 0 && (
                <div className="ab-note warn" role="status">
                  {resetReport.map((message, i) => (
                    <div key={i}>{message}</div>
                  ))}
                </div>
              )}
              {botRows.length === 0 ? (
                <div className="ab-quick-empty">
                  <p className="ab-muted">暂无机器人账号。选择「添加机器人」并配置适配器即可接入。</p>
                </div>
              ) : (
                <div className="ab-ov-bot-list" data-mood={moodEnabled || undefined}>
                  {botRows.map((row) => {
                    const owners = onlineOwnersForBot(cfg, row)
                    const pickedKey = selectedOwners[row.key]
                    const selectedOwner =
                      owners.find((item) => item.key === pickedKey) || owners[0] || null
                    const pokeDisabledReason = row.isDisabled
                      ? '机器人已停用'
                      : !row.isOnline
                        ? '机器人当前离线'
                        : !selectedOwner
                          ? '绑定主人后可主动私聊'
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
                        <Button variant="plain"
                          type="button"
                          className="ab-ov-bot-id"
                          title={row.displayName + ' · 查看连接配置'}
                          aria-label={[row.displayName, row.platformText, row.statusText, '查看配置'].join(' · ')}
                          onClick={() => go(row.instanceId ? 'ext:' + row.instanceId : 'global')}
                        >
                          <AccountFace row={row} />
                          <span className="ab-ov-bot-info">
                            <span className="ab-ov-bot-name-line">
                              <b title={row.displayName}>{row.displayName}</b>
                              <span
                                className="ab-ov-bot-status"
                                data-online={row.isOnline || undefined}
                              >
                                {row.statusText}
                              </span>
                            </span>
                            <small>
                              <span>
                                {[row.instanceId?.startsWith('adapter-onebot') ? 'OneBot v11' : row.platformText,
                                  row.platform !== 'sandbox' && row.displayId].filter(Boolean).join(' · ')}
                              </span>
                              <span>人格：{row.personaName}</span>
                            </small>
                          </span>
                        </Button>
                        {moodEnabled && <Button variant="plain"
                          type="button"
                          aria-haspopup="dialog"
                          className="ab-ov-bot-mood"
                          title={moodTitle}
                          onClick={() => openBotMood(row)}
                        >
                          <span className="ab-ov-mood-head">
                            <b>{row.mood.label}</b>
                            <span className="ab-ov-mood-value"><FlowNumber value={moodLevel} /> / 100</span>
                          </span>
                          <div
                            className="ab-ov-mood-bar"
                            role="meter"
                            aria-label={`${row.displayName} 的心情值`}
                            aria-valuemin={0}
                            aria-valuemax={100}
                            aria-valuenow={moodLevel}
                          >
                            <i style={{ width: moodLevel + '%' }} />
                          </div>
                          {row.mood.reason ? (
                            <span className="ab-ov-mood-meta">
                              <small>{row.mood.reason}</small>
                            </span>
                          ) : null}
                        </Button>}
                        <div className="ab-ov-bot-actions">
                          {owners.length > 1 ? (
                            <Select
                              ariaLabel={'选择 ' + row.displayName + ' 联系的主人'}
                              value={selectedOwner?.key || ''}
                              disabled={Boolean(busyKey)}
                              width="100%"
                              options={owners.map((owner) => ({
                                value: owner.key,
                                label: owner.label,
                              }))}
                              onChange={(key) =>
                                setSelectedOwners((prev) => ({ ...prev, [row.key]: key }))
                              }
                            />
                          ) : null}
                          <div className="ab-ov-bot-btns">
                            <Btn
                              small
                              trackBusy={false}
                              disabled={!row.isOnline || Boolean(busyKey)}
                              title={
                                resetDisabledReason || '归档该机器人的旧会话并重置本地 Token 统计'
                              }
                              onClick={() => restartSessions(row)}
                            >
                              {busyKey === 'reset:' + row.key ? '处理中…' : '重新开始会话'}
                            </Btn>
                            {row.platform !== 'sandbox' && <Btn
                              small
                              kind="primary"
                              disabled={Boolean(pokeDisabledReason) || Boolean(busyKey)}
                              title={
                                pokeDisabledReason ||
                                `通过 ${row.displayName} 主动找主人（${selectedOwner?.userId}）`
                              }
                              onClick={() => firePurpose(row, selectedOwner)}
                            >
                              {busyKey === 'fire:' + row.key ? '发送中…' : '主动私聊'}
                            </Btn>}
                          </div>
                          {row.platform !== 'sandbox' && pokeDisabledReason ? (
                            <small className="ab-ov-bot-reason">{pokeDisabledReason}</small>
                          ) : null}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
              {sessionCount > 0 && <p className="ab-quick-hint">
                <FlowNumber value={sessionCount} /> 个会话，可在 DSH 侧栏的「Aurabot」工作区查看记录和工具调用。
              </p>}
            </Card>
          </div>
        {[(stats.totalReceived ?? stats.received), (stats.totalSent ?? stats.sent)].some(count => count > 0) && (
          <section className="window-card message-total">
            <h3>累计消息</h3>
            <div>
              <span>
                收到
                <ValueSwap value={stats.totalReceived ?? stats.received ?? 0} />
              </span>
              <span>
                发出
                <ValueSwap value={stats.totalSent ?? stats.sent ?? 0} />
              </span>
            </div>
            <MediaCounts stats={stats} />
          </section>
        )}
        <UsageSummary key={usageRevision} st={st} go={go} />
      </div>
      <div className="dashboard-details">
        {cfg.enabled ? <ModelAvailability /> : null}
        {!cfg.enabled ? (
          <div className="ab-note warn">
            机器人总开关已关闭。所有插件、首页对话、定时任务和模型调用均已停止。重新开启后按原配置恢复。
          </div>
        ) : null}
        {st.outbox && st.outbox.count ? (
          <div className="ab-note warn">网关还没就绪：已有 <FlowNumber value={st.outbox.count} /> 条消息排队，连接后会自动补发。</div>
        ) : null}
      </div>
      </Fragment>}
    </div>
  )
}

function MediaCounts({ stats }) {
  const counts = [stats.voice, stats.stickers, stats.images, stats.videos]
  if (!counts.some((count) => count > 0)) return null
  return (
    <div className="media-counts">
      <span>今日发出</span>
      {[
        ['语音', stats.voice],
        ['表情包', stats.stickers],
        ['图片', stats.images],
        ['视频', stats.videos],
      ].map(([label, amount]) => (
        <span key={label}>
          {label} <FlowNumber value={amount || 0} />
        </span>
      ))}
    </div>
  )
}

function Companion({ st, go, compose, refresh, toast }) {
  const persona = st.config.persona?.current
  const name = st.personas?.find(row => row.id === persona)?.name || 'AuraBot'
  const stats = st.stats || {}
  const chat = st.homeChat ?? homeConversation(st)
  async function resumeChat() {
    try {
      const result = await post('/save', conversationPatch())
      if (!result?.ok) throw Error(result?.message || '启用首页对话失败，请稍后重试。')
      await refresh?.()
    } catch (error) {
      toast(error.message, 'err')
    }
  }
  return (
    <section className="companion">
      <CompanionChat compose={compose} name={name} enabled={st.config.enabled}
        chat={chat} resumeChat={resumeChat}>
        <div className="ab-stage-lead">
          {stats.activity ? <Activity stats={stats} /> : (
            <div className="companion-line">
              <blockquote>
                <span>共收到 <b><FlowNumber value={stats.totalReceived ?? stats.received ?? 0} /></b> 条消息，</span>{' '}
                <span>发出 <b><FlowNumber value={stats.totalSent ?? stats.sent ?? 0} /></b> 条。</span>
              </blockquote>
            </div>
          )}
        </div>
      </CompanionChat>
      <footer aria-hidden={compose.open || undefined} inert={compose.open ? true : undefined}>
        <MediaCounts stats={stats} />
      </footer>
    </section>
  )
}

export { Overview, UpdateNotes }
