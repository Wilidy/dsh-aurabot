import { sandboxAdapterId } from '../../../src/core/bot/sandbox.ts'
import { platformSearch } from '../../core/canvas.ts'
import styles from './panel.css'
import React from '../../core/ui/react.ts'
import { DialogSurface } from '../../openaffectui/ui/Modal.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { confirmAction } from '../../core/ui/dialog.ts'
import { useEffect, useRef, useState } from '../../core/ui/react.ts'
import { post } from '../../core/api/api.ts'
import { Btn, Card, Pending, cx } from '../../core/ui/ui.ts'
import {
  AccountIdentity, accountName, accountNumber, adapterLabel, isAccountEnabled, platformLabel, STATUS_DOT,
  STATUS_TEXT,
} from '../../core/ui/bot-account.ts'
import { useAdapters } from './use-adapters.ts'
import { docsUrl, connectionRequestId, ConnectGuide } from './ConnectGuide.tsx'
import { BindOwner } from './BotPairing.tsx'

export function AccountCards({ rows, go, right, toast, reload, onAdd }) {
  const [pending, setPending] = useState('')
  const restart = async (row) => {
    if (
      !(await confirmAction(
        '重新开始「' +
          (row.nickname || accountNumber(row) || row.id) +
          '」的所有会话？该账号的旧会话会归档。',
      ))
    )
      return
    setPending(row.platform + '/' + row.id)
    try {
      const result = await post('/sessions/reset', {
        platform: row.platform,
        botId: row.id,
        selfId: row.selfId,
      })
      toast(result.message, result.ok ? 'ok' : 'err')
      if (result.ok) await reload()
    } finally {
      setPending('')
    }
  }
  return (
    <section className="ab-accounts" aria-label="机器人账号">
      <header>
        <h2>机器人账号</h2>
        {right}
      </header>
      <div className="ab-account-grid">
        {rows.map((row) => {
          const status = row.status
          return (
            <div
              className="ab-account-card"
              key={JSON.stringify([row.instanceId, row.platform, row.id])}
            >
              <Button variant="plain"
                type="button"
                className="ab-account"
                title={'查看机器人配置'}
                onClick={() =>
                  go(
                    row.instanceId
                        ? 'ext:' + row.instanceId
                        : 'bots',
                  )
                }
              >
                <AccountIdentity row={row} rows={rows} />
                <span className="ab-account-status">
                  <i className={cx('ab-dot', STATUS_DOT[status])} />
                  {row.instanceId === sandboxAdapterId ? '沙盒' : STATUS_TEXT[status] || status}
                </span>
              </Button>
              <Btn
                small
                disabled={Boolean(pending) || !row.id || !row.platform}
                onClick={() => restart(row)}
              >
                {pending === row.platform + '/' + row.id ? '处理中…' : '重新开始会话'}
              </Btn>
            </div>
          )
        })}
        <Button variant="plain" type="button" className="ab-account-add" onClick={onAdd}>
          <span aria-hidden="true">＋</span>
          <span>
            <b>添加机器人</b>
            <small>连接平台账号，验证主人身份</small>
          </span>
        </Button>
      </div>
    </section>
  )
}

function BotList({ rows, owners, toast, reload, go, config }) {
  const reconnect = async (instance?: string) => {
    const r = await post('/bots/reconnect', instance ? { instance } : {})
    toast(r.message, r.ok ? 'ok' : 'err')
    reload()
  }
  if (!rows.length) return <div className="ab-muted ab-small">还没有机器人。</div>
  return (
    <div className="ab-list ab-bot-list">
      {rows.map((row) => {
        const displayName = accountName(row, rows, config)
        const presence =
          row.status === 'online'
            ? 'online'
            : row.status === 'connecting' || row.status === 'waiting'
              ? 'connecting'
              : 'offline'
        return (
          <div key={row.instance + ':' + row.platform + ':' + row.id} className="ab-list-row">
            <span className="ab-account-avatar ab-bot-list-avatar" aria-hidden>
              <b>{Array.from(String(displayName))[0]}</b>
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
              <i className={cx('ab-dot', STATUS_DOT[row.status])} data-presence={presence} />
            </span>
            <div className="ab-list-main">
              <b className="ab-full-name" title={displayName}>{displayName}</b>
              <span className="ab-muted ab-small">
                {[platformLabel(row.platform), accountNumber(row) || '未登录']
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              {row.reason ? (
                <span className="ab-small" style={{ color: 'var(--ab-err)' }}>
                  {row.reason}
                </span>
              ) : null}
            </div>
            <span className="ab-small">{STATUS_TEXT[row.status] || row.status}</span>
            {row.status === 'online' && row.instance !== sandboxAdapterId ? (
              <BindOwner key={row.selfId} row={row} owners={owners} toast={toast} reload={reload} inline />
            ) : null}
            <Btn
              small
              kind="danger"
              trackBusy={false}
              onClick={async () => {
                if (!(await confirmAction('断开「' + displayName + '」并移除此账号的配置？',
                  { title: '删除机器人', accept: '删除并断开', destructive: true }))) return
                const result = await post('/panel/connect/remove', {
                  instance: row.instance,
                })
                toast(result.ok ? '机器人已移除' : result.message, result.ok ? 'ok' : 'err')
                if (result.ok) {
                  await reload()
                  await go('modules')
                }
              }}
            >
              删除机器人
            </Btn>
            {row.status !== 'online' && row.instance && (
              <Btn small onClick={() => go('ext:' + row.instance)}>
                编辑连接参数
              </Btn>
            )}
            {row.status !== 'online' && row.instance ? (
              <Btn small kind="ghost" onClick={() => reconnect(row.instance)}>
                重连
              </Btn>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

export function AdapterGuide({ reserved, st, toast, reloadAccounts, close, createSlot = undefined }) {
  const slot = useRef(reserved.draft ? null : reserved)
  const prepareSlot = async () => {
    if (!slot.current) slot.current = await createSlot()
    return slot.current
  }
  const { data, error, load } = useAdapters(false)
  const dialog = useRef(null)
  const closing = useRef(false)
  const [requestId] = useState(connectionRequestId)
  const [cancelError, setCancelError] = useState('')
  const [paired, setPaired] = useState(false)
  const target = data?.adapters.find(row => row.id === reserved.moduleId)
  const [busy, setBusy] = useState(false)
  const [finishing, setFinishing] = useState(false)
  useEffect(() => {
    const box = dialog.current
    box.showModal()
    return () => box.close()
  }, [])
  const finish = async (completed: boolean, configure = false) => {
    if (busy || closing.current) return
    closing.current = true
    setFinishing(true)
    setCancelError('')
    if (completed && !slot.current && !await prepareSlot()) {
      closing.current = false
      setFinishing(false)
      return
    }
    if (!completed && slot.current) {
      try {
        const reserved = slot.current
        const instance = reserved.instance ? reserved.moduleId + '@' + reserved.instance : reserved.moduleId
        const result = await post('/panel/connect/remove', {
          instance, requestId, reserved: { id: reserved.id, groupId: reserved.groupId },
        })
        if (!result?.ok) throw Error(result?.message || '未能撤销这次添加，请重试。')
        if (result.bound) {
          completed = true
          toast('机器人已经绑定主人，已保留配置。', 'ok')
        }
      } catch (error) {
        setCancelError(error.message || '未能撤销添加，请重试。')
        closing.current = false
        setFinishing(false)
        return
      }
    }
    try {
      await reloadAccounts()
    } catch {
      toast('配置已更新，暂时无法刷新账号，请稍后刷新。', 'err')
    }
    if (reserved.draft && completed) close(completed, configure, slot.current)
    else close(completed, configure)
  }
  return (
    <DialogSurface
      className="ab-add-bot"
      elementRef={dialog}
      aria-labelledby="ab-add-bot-title"
      onCancel={event => { event.preventDefault(); void finish(paired) }}
      onClick={event => {
        if (event.target !== dialog.current) return
        const rect = dialog.current.getBoundingClientRect()
        if (event.clientX < rect.left || event.clientX > rect.right ||
            event.clientY < rect.top || event.clientY > rect.bottom) void finish(paired)
      }}
    >
      <style>{styles}</style>
      <header>
        <h2 id="ab-add-bot-title">{target ? '接入 ' + adapterLabel(target) : '接入适配器'}</h2>
        <Btn small kind="ghost" disabled={busy || finishing} onClick={() => finish(paired)}>
          {paired ? '关闭' : cancelError ? '重试撤销' : '取消'}
        </Btn>
      </header>
      {finishing ? <Pending label="正在更新配置" /> : cancelError ? (
        <div role="alert" className="ab-note err">
          {cancelError} <Btn small onClick={() => finish(true)}>保留配置并退出</Btn>
        </div>
      ) : !data && !error ? (
        <Pending label="正在读取适配器配置" />
      ) : !target?.platforms?.length ? (
        <div role="alert" className="ab-note warn">
          {error || '未找到适配器的平台信息。可以重试，或保留配置后手动填写。'}
          <Btn small onClick={load}>重试</Btn>
          <Btn small onClick={() => finish(true)}>手动配置</Btn>
        </div>
      ) : (
        <ConnectGuide
          reserved={reserved}
          guideRequest={requestId}
          prepareSlot={prepareSlot}
          cancelGuide={() => finish(false)}
          initialId={target.id}
          initialPlatform={target.platforms.length === 1 ? target.platforms[0] : ''}
          adapters={[target]}
          st={st}
          toast={toast}
          onBusy={setBusy}
          onPaired={setPaired}
          onDone={(_instance, configure = false) => finish(true, configure)}
        />
      )}
    </DialogSurface>
  )
}

export function Bots({ st, toast, go, reloadAccounts, onAddBot }) {
  const { data, error, load } = useAdapters()
  return (
    <div className="ab-grid">
      <style>{styles}</style>
      <Card
        title="机器人账号"
        desc={
          <span>
            {'在目标分组添加适配器，再按提示接入机器人。 '}
            <a href={docsUrl} target="_blank" rel="noreferrer">
              查看接入文档 ↗
            </a>
          </span>
        }
        right={
          <Btn kind="primary" disabled={!data} onClick={() => onAddBot(platformSearch)}>
            添加机器人
          </Btn>
        }
      >
        {error ? (
          <div className="ab-note err">{error}</div>
        ) : !data ? (
          <i className="ab-spin" />
        ) : (
          <BotList
            go={go}
            config={st?.config}
            rows={data.connections.filter(
              (row) => isAccountEnabled(row) && row.instance !== sandboxAdapterId,
            )}
            owners={data.owners}
            toast={toast}
            reload={async () => {
              await load()
              await reloadAccounts()
            }}
          />
        )}
      </Card>
    </div>
  )
}

export { ConnectGuide } from './ConnectGuide.tsx'
