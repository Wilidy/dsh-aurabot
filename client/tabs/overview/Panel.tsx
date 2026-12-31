import { oneBotLoginHint } from '../../../packages/adapters/qq/onebot-v11/src/login-hints.ts'
import { personaBindingRoute } from '../../core/console-view.ts'
import { platformSearch } from '../../core/canvas.ts'
import { adapterLabel } from '../../core/ui/adapter-label.ts'
import React from '../../core/ui/react.ts'
import { Dialog } from '../../affectui/Dialog.tsx'
import { needsOwner, OwnerVerification } from '../bots/OwnerVerification.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import {
  buildBotMoodRows, onlineOwnersForBot, writeStoredMoodBotKey, type BotMoodRow, type BotOwnerOption,
} from '../../core/ui/bot-mood.ts'
import { resetAccount, resetAccounts, resetTargets } from '../../core/ui/reset-accounts.ts'
import { confirmAction } from '../../core/ui/dialog.ts'
import { useState, useEffect, Fragment } from '../../core/ui/react.ts'
import { bustPanelGet, get, post } from '../../core/api/api.ts'
import { timeAgo } from '../../core/ui/format.ts'
import { modOn } from '../../core/nav.ts'
import { Btn, Card, Select, ValueSwap, FlowNumber } from '../../core/ui/ui.ts'
import { UsageSummary } from './usage.ts'
import { ModelAvailability } from '../../core/ui/ModelAvailability.tsx'
import { Activity } from './Activity.tsx'
import { CompanionChat } from './CompanionChat.tsx'
import styles from './panel.css'
import { BotMoodDialog } from './BotMoodDialog.tsx'
import { AccountFace } from '../../core/ui/AccountFace.tsx'
import { conversationPatch, homeConversation } from '../../core/console-view.ts'
import { useUpdateNotes } from './UpdateNotes.tsx'

export function Overview({
  st,
  toast,
  go,
  reload,
  lastSyncAt,
  onAddBot,
  reloadAccounts,
  dirty = false,
  overviewMode = 'ambient',
  overviewVisit = 0,
}) {
  const [draft, setDraft] = useState('')
  const [compose, setCompose] = useState(false)
  const [moodKey, setMoodKey] = useState('')
  const [binding, setBinding] = useState(null as BotMoodRow | null)
  const ambient = overviewMode === 'ambient'
  const updateNotes = useUpdateNotes({ st, toast }, !ambient)
  useEffect(() => {
    if (compose) void reload?.()
    setCompose(false)
    setMoodKey('')
    setBinding(null)
  }, [overviewVisit, ambient])
  const cfg = st.config
  const moodEnabled = modOn(st, 'mood')
  const purposeEnabled = modOn(st, 'purpose')
  const [fetchedMoodBots, setFetchedMoodBots] = useState(null)
  const [selectedOwners, setSelectedOwners] = useState({})
  const [busyKey, setBusyKey] = useState('')
  const [usageRevision, resetUsageView] = useState(0)

  useEffect(() => {
    if (!moodEnabled) {
      setMoodKey('')
      setFetchedMoodBots(null)
      return
    }
    if (ambient) return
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

  const botRows = moodEnabled
    ? buildBotMoodRows(st, cfg, fetchedMoodBots)
    : buildBotMoodRows({ ...st, moodBots: [] }, cfg)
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
  const reconnect = async (row: BotMoodRow) => {
    const result = await post('/bots/reconnect', { instance: row.instanceId })
    const message = result?.ok ? '已重新连接' : result?.message || '重新连接失败'
    toast(`${row.displayName}：${message}`, result?.ok ? 'ok' : 'err')
    bustPanelGet('/panel/state')
    await reload()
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
        <Companion st={st} addBot={() => addPlugin(platformSearch)} refresh={reloadAccounts || reload} toast={toast}
          compose={{ draft, setDraft, setCompose, open: compose, refresh: reload }}
        />
      ) : <Fragment>
      {selectedMood && moodEnabled && <BotMoodDialog row={selectedMood} close={() => setMoodKey('')} />}
      {binding && (
        <Dialog open data-oa-dialog="" width={520} title="绑定主人" closeLabel="关闭"
          onOpenChange={open => { if (!open) setBinding(null) }}>
          {dirty ? <p role="status">请先保存或放弃当前修改，避免覆盖新绑定的主人名单。</p> : (
            <OwnerVerification account={binding.connection} toast={toast} inline={false}
              reloadAccounts={async () => {
                await reloadAccounts()
                setBinding(current => current === binding ? null : current)
              }} />
          )}
        </Dialog>
      )}
      <div className="canvas-dashboard">
        <section className="window-card version-summary">
          <h3>版本更新</h3>
          {updateNotes}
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
                    const canBind = row.isOnline && row.connection && needsOwner(row.connection, cfg)
                    const loginHint = !row.isOnline && row.instanceId?.split('@')[0] === 'adapter-onebot'
                      ? oneBotLoginHint(row.connection?.reason) : undefined
                    const canReconnect = !row.isDisabled && cfg.enabled !== false && row.instanceId &&
                      row.connection && row.connection.configured !== false &&
                      (row.status === 'offline' || row.status === 'error' || !!loginHint)
                    const showPurpose = purposeEnabled && row.platform !== 'sandbox' && (selectedOwner || !canBind)
                    const resetDisabledReason = row.isDisabled
                      ? '机器人已停用'
                      : !row.isOnline
                        ? loginHint || '机器人当前离线'
                        : ''
                    const pokeDisabledReason = resetDisabledReason || (!selectedOwner ? '正在核对机器人账号' : '')
                    const moodLevel = row.mood.value
                    const moodTitle = [
                      `${row.displayName} · ${row.mood.label}（${moodLevel} / 100）`,
                      row.mood.reason ? `原因：${row.mood.reason}` : '',
                      '查看心情详情与历史',
                    ].filter(Boolean).join('\n')
                    return (
                      <div
                        key={row.key}
                        className="ab-ov-bot-row"
                        data-offline={!row.isOnline || undefined}
                      >
                        <div className="ab-ov-bot-id">
                          <button type="button" className="ab-ov-account-link" data-hint="查看连接配置"
                            aria-label={[row.displayName, row.platformText, row.statusText, '查看配置'].join(' · ')}
                            onClick={() => go(row.instanceId ? 'ext:' + row.instanceId : 'global')} />
                          <AccountFace row={row} />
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
                              <span>
                                {[adapterLabel({ id: row.instanceId, name: row.platformText }),
                                  row.platform !== 'sandbox' && row.displayId].filter(Boolean).join(' · ')}
                              </span>
                              {row.platform === 'sandbox' || !row.instanceId ? <span>人格：{row.personaName}</span> :
                                <button type="button" className="ab-ov-persona-link" data-hint="切换绑定人格"
                                  aria-label={row.displayName + ' · 切换绑定人格 · ' + row.personaName}
                                  onClick={() => go(personaBindingRoute)}>
                                  人格：{row.personaName}
                                </button>}
                            </small>
                          </span>
                        </div>
                        {moodEnabled && <Button variant="plain"
                          type="button"
                          aria-haspopup="dialog"
                          className="ab-ov-bot-mood"
                          data-hint={moodTitle}
                          aria-description="查看心情详情与历史"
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
                          {purposeEnabled && owners.length > 1 ? (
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
                            {canBind && <Btn
                              small
                              kind="primary"
                              disabled={Boolean(busyKey)}
                              title={'为 ' + row.displayName + ' 绑定主人'}
                              onClick={() => setBinding(row)}
                            >待绑定主人</Btn>}
                            {showPurpose && <Btn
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
                          {canReconnect ? (
                            <div className="ab-ov-bot-reconnect">
                              <small className="ab-ov-bot-reason">{resetDisabledReason}</small>
                              <Btn small kind="primary" disabled={Boolean(busyKey)}
                                title={'重新连接 ' + row.displayName} onClick={() => reconnect(row)}>
                                重新连接
                              </Btn>
                            </div>
                          ) : showPurpose && pokeDisabledReason ? (
                            <small className="ab-ov-bot-reason">{pokeDisabledReason}</small>
                          ) : null}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
              {sessionCount > 0 && <p className="ab-quick-hint">
                <FlowNumber value={sessionCount} /> 个会话，可在 DSH 侧栏的「aurabot」工作区查看记录和工具调用。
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

function Companion({ st, addBot, compose, refresh, toast }) {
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
          <Activity stats={stats} addBot={addBot} />
        </div>
      </CompanionChat>
      <footer aria-hidden={compose.open || undefined} inert={compose.open ? true : undefined}>
        <MediaCounts stats={stats} />
      </footer>
    </section>
  )
}

export { UpdateNotes } from './UpdateNotes.tsx'
