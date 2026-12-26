import { WelcomeMigration } from '../../shell/WelcomeMigration.tsx'
import { SourceUpgrade } from '../../core/ui/FrameworkUpdate.tsx'
import { VersionDialog } from '../../core/ui/VersionDialog.tsx'
import {
  features, normalizePermissions, rankNames,
} from '../../../src/core/config/permissions.ts'
import React from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { Schema, schemaToField } from '../../../src/core/config/shape/schema.ts'
import { SchemaField } from '../system/schema-field.ts'
import { GlobalModel } from '../../../packages/modules/llm/web/client.ts'
import { useState, useEffect } from '../../core/ui/react.ts'
import { get } from '../../core/api/api.ts'
import { getPath, setPath } from '../../core/ui/format.ts'
import { confirmAction } from '../../core/ui/dialog.ts'
import { accountName, platformLabel } from '../../core/ui/account-identity.ts'
import { Btn, Card, Row, cx, useField } from '../../core/ui/ui.ts'
import styles from './panel.css'
import { PocketLanPin } from './PocketLanPin.tsx'
import { HistoryRollback, ResetData, MaintenanceActions } from './Maintenance.tsx'
import { BetaResidue } from './BetaResidue.tsx'

const prefixField = schemaToField(
  Schema.array(Schema.object({ prefix: Schema.string().title('指令前缀（空白为无前缀）') }))
    .default([{ prefix: '' }, { prefix: '/' }])
    .role('table'),
  'commandPrefixes',
)

function OwnersField({ draft, setDraft, go, accounts }) {
  const rows = draft.owners || []
  const ownerLabel = (row) => {
    const bot = accounts.find(item => item.platform === row.platform && item.id === row.botId)
    return [platformLabel(row.platform), bot ? accountName(bot, accounts, draft) : row.botId, row.userId,
      row.role === 4 ? '管理员' : '主人'].filter(Boolean).join(' · ')
  }
  return (
    <div className="ab-grid">
      {rows.map((row, i) => (
        <div key={i} className="ab-flex">
          <span>{ownerLabel(row)}</span>
          <Btn
            small
            onClick={() =>
              setDraft(
                setPath(
                  draft,
                  'owners',
                  rows.filter((_, j) => j !== i),
                ),
              )
            }
          >
            移除
          </Btn>
        </div>
      ))}
      <Btn small onClick={() => go('bots')}>
        通过机器人私聊验证绑定
      </Btn>
    </div>
  )
}

function TimeZoneSettings({ draft, setDraft, serverZone = '', serverOffset = 0 }) {
  const browserZone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const effective = draft.timeZone || serverZone
  const [now, tick] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  const format = (zone: string, time: number) => zone
    ? new Date(time).toLocaleString('zh-CN', { timeZone: zone, hour12: false }) + ' · ' + zone
    : '未知'
  const same = Boolean(browserZone && effective === browserZone)
  const canSync = browserZone && serverZone && !same
  async function changeTimeZone(zone: string) {
    const confirmed = await confirmAction(
      `确定将时区切换为「${zone || '跟随服务器'}」吗？\n\n保存后会影响同一个 DSH 进程内的其他插件，不会修改操作系统时钟。已预约的时间点不变，尚未到期的 cron 任务按新时区执行。`,
    )
    if (confirmed) setDraft((current) => setPath(current, 'timeZone', zone))
  }
  return (
    <Card title="时区" desc="保存后影响整个 DSH 进程的本地时间、主动私聊和插件。不会修改系统时钟或已预约的时间点。">
      <Row label="浏览器时间" hint={format(browserZone, now)}>
        <Btn kind={canSync ? 'primary' : 'ghost'} disabled={!canSync}
          onClick={() => changeTimeZone(browserZone)}>{same ? '时区已同步' : '同步浏览器时区'}</Btn>
      </Row>
      <Row label="服务器时间" hint={format(serverZone, now + serverOffset)}>
        {draft.timeZone && <Btn kind="ghost"
          onClick={() => changeTimeZone('')}>跟随服务器</Btn>}
      </Row>
      <small className="ab-muted">框架时区 · {draft.timeZone || '跟随服务器'}</small>
    </Card>
  )
}

function usePermissionGesture(editable: boolean) {
  const press = React.useRef(null as null | { x: number; y: number; timer: number })
  const held = React.useRef(0)
  function cancel() {
    if (press.current) window.clearTimeout(press.current.timer)
    press.current = null
  }
  useEffect(() => {
    if (!editable) return
    window.addEventListener('scroll', cancel, true)
    window.addEventListener('blur', cancel)
    return () => {
      cancel()
      window.removeEventListener('scroll', cancel, true)
      window.removeEventListener('blur', cancel)
    }
  }, [editable])
  return (toggle: () => void) => !editable ? {} : {
    onPointerDown(event: React.PointerEvent) {
      cancel()
      if (!event.isPrimary || event.button !== 0) return
      const timer = window.setTimeout(() => {
        press.current = null
        held.current = Date.now()
        toggle()
      }, 550)
      press.current = { x: event.clientX, y: event.clientY, timer }
    },
    onPointerMove(event: React.PointerEvent) {
      const start = press.current
      if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) cancel()
    },
    onPointerUp: cancel, onPointerLeave: cancel, onPointerCancel: cancel, onBlur: cancel,
    onContextMenu: (event: React.MouseEvent) => event.preventDefault(),
    onDoubleClick() { if (Date.now() - held.current > 500) toggle() },
    onClick(event: React.MouseEvent) { if (event.detail === 0) toggle() },
  }
}

function PermissionMatrix({ value, editable, onChange }) {
  const gesture = usePermissionGesture(editable)
  const permissions = normalizePermissions(value)
  const ranks = rankNames.map((name, rank) => ({
    rank, name, key: 'level' + rank,
  }))
  return <div className="ab-permission-matrix">
    <table aria-label="分级权限">
      <colgroup><col className="feature-name" /><col span={ranks.length} /></colgroup>
      <thead><tr><th scope="col">功能</th>{ranks.map(({ rank, name }) =>
        <th key={rank} scope="col" title={name}>{rank} 级<small>{name}</small></th>)}</tr></thead>
      <tbody>{Object.entries(features).map(([feature, label]) => <tr key={feature}>
        <th scope="row">{label}</th>
        {ranks.map(({ rank, key }) => {
          const list = permissions[key]
          const checked = list.some(id => id === feature)
          return <td key={rank}>
            <Button variant="plain" type="button" disabled={!editable} aria-pressed={checked}
              aria-label={rank + ' 级 · ' + label} title={label}
              {...gesture(() => onChange(normalizePermissions({ ...permissions,
                [key]: checked ? list.filter(id => id !== feature) : [...list, feature],
              })))}>
              <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d={checked ? 'M3 10l5 5L17 5' : 'M5 5l10 10M15 5L5 15'} />
              </svg>
            </Button>
          </td>
        })}
      </tr>)}</tbody>
    </table>
  </div>
}

function GlobalAccess({ st, draft, setDraft, toast, go, reloadAccounts, dirty = false }) {
  const [importing, setImporting] = useState(false)
  const [versions, setVersions] = useState(false)
  const [network, setNetwork] = useState(null)
  const [lan, setLan] = useState(null)
  const [check, setCheck] = useState(0)
  const [pocketCheck, setPocketCheck] = useState(0)
  function recheck() {
    setCheck((n) => n + 1)
    setPocketCheck((n) => n + 1)
  }
  useEffect(() => {
    get('/panel/console-addresses').then(setNetwork)
  }, [])
  useEffect(() => {
    let current = true
    setLan(null)
    get('/panel/lan-console').then((result) => {
      if (current) setLan(result)
    })
    return () => {
      current = false
    }
  }, [check])
  const f = useField(draft, setDraft)
  const lanUrls: string[] = lan?.entry?.urls ?? []
  const currentLanUrl = lanUrls.find((url) => new URL(url).origin === location.origin)
  return (
    <div className="ab-grid">
      <style>{styles}</style>
      <GlobalModel draft={draft} setDraft={setDraft} toast={toast} />
      <TimeZoneSettings draft={draft} setDraft={setDraft} serverZone={st.serverTimeZone} serverOffset={st.serverOffset} />
      <Card
        title="局域网访问"
        desc="面板沿用 DSH 的访问地址和登录状态。要从同一局域网打开控制台，也可以在这里安装并启用 DSH Pocket。"
      >
        <Row label="DSH 监听地址">
          {network?.host ? network.host + ':' + network.port : '尚未读取到监听地址'}
        </Row>
        <Row label="局域网控制台">
          <div className="ab-flex">
            {lan?.entry ? (
              <>
                <span>
                  局域网入口已连通（{lan.entry.provider}）
                  {
                    {
                      'pocket-pin': '，首次访问需要 Pocket 局域网密码',
                      'pocket-no-pin': '，Pocket 未启用局域网密码',
                    }[lan.entry.access]
                  }
                </span>
                {(currentLanUrl ? [currentLanUrl] : lanUrls).map((url) => (
                  <a key={url} href={url} target="_blank" rel="noreferrer">
                    {new URL(url).host}
                  </a>
                ))}
              </>
            ) : (
              <span>{!lan ? '正在检测局域网入口…' : '尚未验证到可用的局域网入口'}</span>
            )}
            <Btn small kind="ghost" disabled={!lan} onClick={recheck}>
              重新检测
            </Btn>
          </div>
        </Row>
        <PocketLanPin
          key={pocketCheck}
          onUpdated={recheck}
          onClosed={() => setCheck((n) => n + 1)}
        />
      </Card>
      <Card title="主人" desc="绑定平台机器人与主人账号。">
        <Row label="主人">
          <OwnersField draft={draft} setDraft={setDraft} go={go} accounts={st.connections || []} />
        </Row>
      </Card>
      <Card title="模型错误通知" desc="绑定主人后，群聊模型请求失败会私聊通知该机器人的主人。同一群的同类错误合并通知。">
        <Row label="私聊通知主人">{f.sw('modelAlerts.enabled')}</Row>
        {draft.modelAlerts?.enabled && <Row label="同类错误通知间隔（分钟）">
          {f.num('modelAlerts.minutes', { min: 1, max: 1440 })}
        </Row>}
      </Card>
      <Card title="指令">
        <Row label="指令前缀">
          <SchemaField
            field={prefixField}
            value={draft.commandPrefixes.map((prefix) => ({ prefix: prefix ?? '' }))}
            onChange={(rows) =>
              setDraft(
                setPath(
                  draft,
                  'commandPrefixes',
                  Array.isArray(rows)
                    ? rows.map((row) => row.prefix || null)
                    : draft.commandPrefixes,
                ),
              )
            }
          />
        </Row>
        <Row
          label="指令处理后继续执行中间件"
          hint="默认在指令回复后结束。开启后，后续中间件和模型仍可处理同一条消息。"
        >
          {f.sw('middlewareAfterCommand')}
        </Row>
      </Card>
      <Card
        title="分级权限"
        desc="双击或长按改变权限。仅主人控制台可编辑。各级独立保存，仍受插件开关、指令权限和会话范围限制。"
      >
        <PermissionMatrix value={draft.permissions} editable={network?.canEditPermissions}
          onChange={value => setDraft(setPath(draft, 'permissions', value))} />
        {network && !network.canEditPermissions && (
          <div className="ab-muted">当前控制台身份只可查看权限。</div>
        )}
        {network?.canEditPermissions && (
          <Row
            label="4 级受托目录"
            hint="主人可在聊天中指定用户并授予 4 级。目录需要单独授权，允许指定管理员免审批导入目录内的文件副本。修改原件仍需审批。"
          >
            <div className="ab-grid" style={{ minWidth: 0, overflowWrap: 'anywhere' }}>
              {!draft.delegatedFiles?.length && <span className="ab-muted">暂无受托目录</span>}
              {(draft.delegatedFiles || []).map((entry, index) => (
                <div className="ab-flex" key={JSON.stringify(entry)}>
                  <div style={{ flex: '1 1 200px', minWidth: 0 }}>
                    <b>{entry.directory}</b>
                    <div className="ab-muted">
                      {[
                        entry.platform,
                        entry.botId,
                        entry.userId,
                        entry.send ? '可私发本人' : '仅导入',
                      ].join(' · ')}
                    </div>
                  </div>
                  <Btn
                    small
                    onClick={() =>
                      setDraft(
                        setPath(
                          draft,
                          'delegatedFiles',
                          draft.delegatedFiles.filter((_, i) => i !== index),
                        ),
                      )
                    }
                  >
                    移除
                  </Btn>
                </div>
              ))}
            </div>
          </Row>
        )}
      </Card>
      <Card title="待办通知">
        <Row label="上报给主人" hint="会话等待授权或选择时，私聊提醒主人。">
          {f.sw('notice.enabled')}
        </Row>
        <Row label="要授权时提醒" hint="工具卡住、等你点批准的时候。">
          {f.sw('notice.approval')}
        </Row>
        <Row label="要选选项时提醒" hint="需要你选东西的时候。">
          {f.sw('notice.question')}
        </Row>
        <Row label="合并等待（秒）" hint="连着来几件事时先攒一会儿再提醒，免得刷屏。默认 8。">
          <FieldControl
            className={cx('ab-input', 'sm')}
            defaultValue={getPath(draft, 'notice.windowSec') ?? ''}
            placeholder="8"
            inputMode="numeric"
            onChange={(e) => setDraft(setPath(draft, 'notice.windowSec', e.target.value))}
          />
        </Row>
        <Row
          label="在聊天里批准"
          hint="Harness 请求可回复「确认」或「取消」。4 级文件申请仅接受主人私聊，批准时按提示填写操作码和完整路径。超时拒绝。"
        >
          {f.sw('approvalViaChat')}
        </Row>
        <Row label="等多久算超时（秒）" hint="在聊天里等你回复的时长，默认 300（5 分钟）。">
          {f.num('approvalTimeoutSec', { min: 30, max: 1800 })}
        </Row>
      </Card>
      <Card
        title="任务执行"
        desc="在分级权限中分别管理子智能体委派和本机工具。任务完成后会回到原会话，发起人可以继续追问。"
      >
        <Row label="聊天与执行分离" hint="开启后，平台聊天中的命令、文件操作和浏览器任务交给独立子会话。缺少委派权限时无法执行。关闭时由主模型决定是否委派。">
          {f.sw('separateTasks')}
        </Row>
        <Row label="单次执行上限（分钟）" hint="默认 180 分钟，超时会中止任务并通知原会话。">
          {f.num('delegatedTaskMinutes', { min: 1, max: 1440 })}
        </Row>
      </Card>
      <HistoryRollback toast={toast} />
      <BetaResidue dirty={dirty} toast={toast} />
      {st.sourceCheckout ? (
        <>
          <ResetData toast={toast} disabled={false} />
          <Card
            title="V2 框架版本"
            desc="本地源码跟随 GitHub v2 分支。更新会安装锁定的依赖并重新构建。完成后运行 pnpm dev 启动。"
          >
            <SourceUpgrade toast={toast} />
          </Card>
        </>
      ) : (
        <>
          <MaintenanceActions toast={toast} />
          <Card
            title="V2 框架版本"
            desc="这里只能回滚框架的版本号，如果你想回滚以前的数据，请在备份插件这里进行回滚。可从 GitHub Releases 选择可用版本。V2 正式版和 Candy 均保留，Beta 只保留最新版。重装不包含发版后的提交。要获取最新改动，请在「概览」检查开发版更新。请先备份。"
          >
            <Btn onClick={() => setVersions(true)}>选择版本</Btn>
          </Card>
        </>
      )}
      <Card title="导入 V1 数据" desc="可多次从原数据目录补导人格、聊天记录、记忆和其他支持的数据。每次可选择一份记忆库及目标机器人，已存在的数据按迁移规则去重。">
        <Btn onClick={() => dirty ? toast('请先保存或撤销当前更改', 'err') : setImporting(true)}>导入 V1 数据</Btn>
        {importing && <WelcomeMigration manual visible next={() => setImporting(false)} refresh={reloadAccounts} />}
      </Card>
      {!st.sourceCheckout && versions && (
        <VersionDialog
          name="AuraBot"
          current={st.version}
          onClose={() => setVersions(false)}
          onInstalled={toast}
        />
      )}
    </div>
  )
}

export { GlobalAccess }
