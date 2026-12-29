import React from '../../core/ui/react.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { Schema, schemaToField } from '../../../src/core/config/shape/schema.ts'
import { SchemaField } from '../system/schema-field.ts'
import { GlobalModel } from '../../../packages/modules/llm/web/client.ts'
import { useState, useEffect } from '../../core/ui/react.ts'
import { getPath, setPath } from '../../core/ui/format.ts'
import { confirmAction } from '../../core/ui/dialog.ts'
import { accountName, platformLabel } from '../../core/ui/account-identity.ts'
import { Btn, Card, Row, cx, useField } from '../../core/ui/ui.ts'
import styles from './panel.css'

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

function GlobalAccess({ st, draft, setDraft, toast, go }) {
  const f = useField(draft, setDraft)
  return (
    <div className="ab-grid">
      <style>{styles}</style>
      <GlobalModel draft={draft} setDraft={setDraft} toast={toast} />
      <TimeZoneSettings draft={draft} setDraft={setDraft} serverZone={st.serverTimeZone} serverOffset={st.serverOffset} />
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
          hint="已核实的管理员和主人请求无需逐次审批。其他需要审批的请求可回复「确认」或「取消」。"
        >
          {f.sw('approvalViaChat')}
        </Row>
        <Row label="等多久算超时（秒）" hint="在聊天里等你回复的时长，默认 300（5 分钟）。">
          {f.num('approvalTimeoutSec', { min: 30, max: 1800 })}
        </Row>
      </Card>
      <Card
        title="任务执行"
        desc="在权限管理的分级矩阵中分别管理子智能体委派和本机工具。任务完成后会回到原会话，发起人可以继续追问。"
      >
        <Row label="聊天与执行分离" hint="开启后，平台聊天中的命令、文件操作和浏览器任务交给独立子会话。缺少委派权限时无法执行。关闭时由主模型决定是否委派。">
          {f.sw('separateTasks')}
        </Row>
        <Row label="单次执行上限（分钟）" hint="默认 180 分钟，超时会中止任务并通知原会话。">
          {f.num('delegatedTaskMinutes', { min: 1, max: 1440 })}
        </Row>
      </Card>
    </div>
  )
}

export { GlobalAccess }
