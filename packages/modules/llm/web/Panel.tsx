import { sandboxAdapterId } from '../../../../src/core/bot/sandbox.ts'
import * as React from 'react'
import styles from './panel.css'
import { botAccountKey } from '../../../../src/core/bot/account-key.ts'
import { accountName, isAccountEnabled } from '../../../../client/core/ui/bot-account.ts'
import { useState } from '../../../../client/core/ui/react.ts'
import { post } from '../../../../client/core/api/api.ts'
import { useModels } from '../../../../client/core/ui/ModelAvailability.tsx'
import { setPath } from '../../../../client/core/ui/format.ts'
import { BoundField, Btn, Card, FieldSaved, Row, Select } from '../../../../client/core/ui/ui.ts'

function ChatModels({ draft, setDraft, list, connections = [] }) {
  const cm = draft.chatModels || {
    privateDefault: {},
    groupDefault: {},
    privates: {},
    groups: {},
  }
  const savedRoot = React.useContext(FieldSaved) as Record<string, any>
  const savedCm = savedRoot?.chatModels || {}
  const savedEfforts = savedRoot?.chatEfforts || {}
  const [open, setOpen] = useState(false)
  const [add, setAdd] = useState({ kind: 'private', id: '', sel: '' })
  const key = (m) => m.provider + '::' + m.model
  const val = (s) => (s && s.provider && s.model ? s.provider + '::' + s.model : '')
  const toSel = (v) => {
    const [p, ...m] = v.split('::')
    return v
      ? { provider: p, model: m.join('::'), reasoningEffort: '' }
      : { provider: '', model: '', reasoningEffort: '' }
  }
  const base = [{ value: '', label: '跟随全局模型', desc: '使用全局设置中的模型' }].concat(
    (list || []).map((m) => ({
      value: key(m),
      label: m.name,
      desc: m.provider,
      group: m.provider,
    })),
  )
  const optsFor = (v) =>
    v && !base.some((o) => o.value === v)
      ? base.concat([
          {
            value: v,
            label: v.split('::').slice(1).join('::'),
            desc: '（DSH 里没找到）',
          },
        ])
      : base
  const setCm = (patch) => setDraft(setPath(draft, 'chatModels', { ...cm, ...patch }))
  const rows = [
    ['private', cm.privates || {}],
    ['group', cm.groups || {}],
  ].flatMap(([kind, m]) => Object.entries(m).map(([id, sel]) => ({ kind, id, sel })))
  const label = (sel) => {
    const v = val(sel)
    const hit = (list || []).find((m) => key(m) === v)
    return hit ? hit.name : sel.model
  }
  const addRow = () => {
    if (!add.id || !add.sel) return
    const field = add.kind === 'private' ? 'privates' : 'groups'
    setCm({ [field]: { ...(cm[field] || {}), [add.id]: toSel(add.sel) } })
    setAdd({ ...add, id: '' })
  }
  const remove = (kind, id) => {
    const field = kind === 'private' ? 'privates' : 'groups'
    const n = { ...(cm[field] || {}) }
    delete n[id]
    setCm({ [field]: n })
  }

  const globalModel = draft.model || {}
  const EFFORTS = [
    { value: '', label: '跟随默认' },
    { value: 'low', label: '低（快）' },
    { value: 'high', label: '高' },
    { value: 'max', label: '最高' },
  ]
  const modelOf = (sel) => ({
    provider: (sel && sel.provider) || globalModel.provider || '',
    model: (sel && sel.model) || globalModel.model || '',
  })
  const effortOf = (kind, id, sel) => {
    const m = modelOf(sel)
    if (!m.provider || !m.model) return ''
    return (
      ((draft.chatEfforts || {})[`${kind}:${id}`] || {})[JSON.stringify([m.provider, m.model])] ||
      ''
    )
  }
  const setEffort = (kind, id, sel, eff) => {
    const m = modelOf(sel)
    if (!m.provider || !m.model) return
    const cid = `${kind}:${id}`
    const key = JSON.stringify([m.provider, m.model])
    const cur = { ...(draft.chatEfforts || {}) }
    const row = { ...(cur[cid] || {}) }
    if (eff) row[key] = eff
    else delete row[key]
    if (Object.keys(row).length) cur[cid] = row
    else delete cur[cid]
    setDraft(setPath(draft, 'chatEfforts', cur))
  }
  return (
    <Card
      className="ab-model-panel"
      title="按聊天选模型 / 思考强度"
      desc="模型依次取自单个会话、私聊或群聊默认值、机器人账号、全局设置。思考强度按会话和模型保存，与 /effort 共用配置。只有控制台管理员能修改这些覆盖设置，从下一条消息生效。"
    >
      <style>{styles}</style>
      {connections
        .filter((bot) => isAccountEnabled(bot) && botAccountKey(bot))
        .map((bot) => {
          const id = botAccountKey(bot)
          return (
            <Row
              key={id}
              label={accountName(bot, connections)}
              hint={bot.platform + ' · ' + bot.selfId}
              dirty={val(cm.bots?.[id]) !== val(savedCm.bots?.[id])}
            >
              <Select
                value={val(cm.bots?.[id])}
                options={optsFor(val(cm.bots?.[id]))}
                onChange={(v) => {
                  const bots = { ...cm.bots }
                  if (v) bots[id] = toSel(v)
                  else delete bots[id]
                  setCm({ bots })
                }}
              />
            </Row>
          )
        })}
      <Row label="私聊默认模型" dirty={val(cm.privateDefault) !== val(savedCm.privateDefault)}>
        <Select
          ariaLabel="私聊默认模型"
          value={val(cm.privateDefault)}
          options={optsFor(val(cm.privateDefault))}
          onChange={(v) => setCm({ privateDefault: toSel(v) })}
        />
      </Row>
      <Row label="群聊默认模型" dirty={val(cm.groupDefault) !== val(savedCm.groupDefault)}>
        <Select
          ariaLabel="群聊默认模型"
          value={val(cm.groupDefault)}
          options={optsFor(val(cm.groupDefault))}
          onChange={(v) => setCm({ groupDefault: toSel(v) })}
        />
      </Row>
      <div className="model-exceptions">
        <button
          type="button"
          className="ab-btn"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          {(open ? '收起' : '展开') + '单个用户 / 群的例外（' + rows.length + '）'}
        </button>
      </div>
      {open ? (
        <div className="model-exceptions">
          {rows.length === 0 ? (
            <div className="ab-muted model-empty">还没有单独设置的用户或群。</div>
          ) : (
            rows.map((r) => (
              <Row
                key={r.kind + r.id}
                label={(r.kind === 'private' ? '私聊 ' : '群 ') + r.id}
                dirty={
                  effortOf(r.kind, r.id, r.sel) !==
                  (((savedEfforts || {})[`${r.kind}:${r.id}`] || {})[
                    JSON.stringify([modelOf(r.sel).provider, modelOf(r.sel).model])
                  ] || '')
                }
              >
                <span className="ab-muted">{label(r.sel)}</span>
                <Select
                  value={effortOf(r.kind, r.id, r.sel)}
                  width={140}
                  options={EFFORTS}
                  onChange={(v) => setEffort(r.kind, r.id, r.sel, v)}
                />
                <Btn small kind="ghost" onClick={() => remove(r.kind, r.id)}>
                  移除
                </Btn>
              </Row>
            ))
          )}
          <div className="ab-flex">
            <Select
              value={add.kind}
              onChange={(v) => setAdd({ ...add, kind: v })}
              options={[
                { value: 'private', label: '私聊' },
                { value: 'group', label: '群' },
              ]}
            />
            <input
              className="ab-input"
              placeholder={add.kind === 'private' ? '用户 ID' : '群 ID'}
              value={add.id}
              data-empty={!add.id || undefined}
              onChange={(e) => setAdd({ ...add, id: e.target.value.trim() })}
            />
            <Select
              value={add.sel}
              width={220}
              options={base.filter((o) => o.value)}
              placeholder="选模型"
              onChange={(v) => setAdd({ ...add, sel: v })}
            />
            <Btn small disabled={!add.id || !add.sel} onClick={addRow}>
              添加
            </Btn>
          </div>
        </div>
      ) : null}
    </Card>
  )
}

export function GlobalModel({ st, draft, setDraft, toast, save, go }) {
  const savedRoot = React.useContext(FieldSaved) as Record<string, any>
  const savedModel = savedRoot?.model || {}
  const savedCur =
    savedModel.provider && savedModel.model ? savedModel.provider + '::' + savedModel.model : ''
  const { list, notice } = useModels()
  const [ping, setPing] = useState({})
  const key = (m) => m.provider + '::' + m.model
  const cur =
    draft.model.provider && draft.model.model ? draft.model.provider + '::' + draft.model.model : ''
  const curModel = cur && list ? list.find((m) => key(m) === cur) : null

  const noReasoning = Boolean(curModel && curModel.reasoning === null)
  const test = async (m) => {
    setPing({ ...ping, [key(m)]: '测速中…' })
    const r = await post('/model/ping', {
      provider: m.provider,
      model: m.model,
    })
    setPing((p) => ({
      ...p,
      [key(m)]: r.ok ? (r.ms / 1000).toFixed(1) + ' 秒' : '失败：' + (r.message || ''),
    }))
  }
  return (
    <div className="ab-grid">
      <Card
        title="聊天用的模型"
        desc="新建的聊天会话按这里的设置来；已有会话也可以在 DSH 里点开单独切换。"
      >
        {notice}
        <Row
          label="思考强度"
          hint={noReasoning ? '这个模型不支持思考强度，会自动忽略' : '聊天建议「低」，回得快'}
        >
          <BoundField path="model.reasoningEffort" draft={draft} setDraft={setDraft}>
            <Select
              value={draft.model.reasoningEffort || 'low'}
              disabled={noReasoning || !list?.length}
              onChange={(v) => setDraft(setPath(draft, 'model.reasoningEffort', v))}
              options={[
                { value: 'low', label: '低' },
                { value: 'high', label: '高' },
                { value: 'max', label: '最高' },
              ]}
            />
          </BoundField>
        </Row>
        <Row label="模型" dirty={cur !== savedCur}>
          <Select
            value={cur}
            disabled={!list?.length}
            options={[
              {
                value: '',
                label: '跟随 DSH 默认',
                desc: '和你在 DSH 里平时用的一样',
              },
            ].concat(
              (list || []).map((m) => ({
                value: key(m),
                label: m.name,
                desc: m.provider,
                group: m.provider,
              })),
            )}
            onChange={(v) => {
              const [p, ...m] = v.split('::')
              setDraft(
                setPath(
                  setPath(draft, 'model.provider', v ? p : ''),
                  'model.model',
                  v ? m.join('::') : '',
                ),
              )
            }}
          />
          {curModel ? (
            <Btn
              small
              onClick={() =>
                test({
                  provider: draft.model.provider,
                  model: draft.model.model,
                })
              }
            >
              测速
            </Btn>
          ) : null}
          {cur && ping[cur] ? <span className="ab-muted ab-small">{ping[cur]}</span> : null}
        </Row>
      </Card>
      {!st?.config?.modelConfirmed &&
      !(st?.connections || []).some(
        (row) => row.instanceId !== sandboxAdapterId && row.stage === 'connected',
      ) ? (
        <div className="ab-flex">
          <Btn
            kind="primary"
            onClick={async () => {
              if (await save({ ...draft, modelConfirmed: true })) go('bots')
            }}
          >
            保存模型并接入机器人
          </Btn>
        </div>
      ) : null}
    </div>
  )
}

function Model({ draft, setDraft, st }) {
  const { list, notice } = useModels()
  return (
    <div className="ab-grid">
      {notice}
      <ChatModels draft={draft} setDraft={setDraft} list={list || []} connections={st?.connections || []} />
    </div>
  )
}

export { ChatModels, Model }
