import React from '../../core/ui/react.ts'
import { isChannelId } from '../../../src/core/bot/id.ts'
import { useState, useRef } from '../../core/ui/react.ts'
import { clone, post } from '../../core/api/api.ts'
import { pct, setPath } from '../../core/ui/format.ts'
import { Btn, Card, Row, Seg, Select, Switch, cx } from '../../core/ui/ui.ts'
import { InboundAccessPage } from './InboundAccess.tsx'
import { IdentityDirectoryPage } from './IdentityDirectory.tsx'
import styles from './panel.css'
function Access(props) {
  const [tab, setTab] = useState(() => {
    const value = window.location && new URL(window.location.href).searchParams.get('aurabotAccess')
    return ['blacklist', 'directory', 'groups'].includes(value) ? value : 'whitelist'
  })
  const selectTab = (next) => {
    const url = new URL(location.href)
    url.searchParams.set('aurabotAccess', next)
    history.replaceState(history.state, '', url)
    setTab(next)
  }
  return (
    <div className="ab-grid">
      <style>{styles}</style>
      <div className="ab-restrictions-nav">
        <Seg
          value={tab}
          onChange={selectTab}
          options={[
            { value: 'whitelist', label: '平台白名单' },
            { value: 'blacklist', label: '平台黑名单' },
            { value: 'directory', label: '平台权限' },
            { value: 'groups', label: '群聊' },
          ]}
        />
      </div>
      {tab === 'directory' ? (
        <IdentityDirectoryPage />
      ) : tab === 'whitelist' || tab === 'blacklist' ? (
        <InboundAccessPage {...props} key={tab} blacklist={tab === 'blacklist'} />
      ) : (
        <GroupPermissions {...props} />
      )}
    </div>
  )
}

function usePermissionSave(toast, reload) {
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const save = async (path, payload) => {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    try {
      const result = await post(path, payload)
      if (!result.ok) {
        toast(result.message || '保存权限失败', 'err')
        return false
      }
      if (path === '/permissions/subject' || result.changed) await reload()
      toast(result.message || '权限已保存', 'ok')
      return true
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const apply = (id, kind, changes) => save('/permissions/subject', { id, kind, changes })
  return { busy, apply }
}

function GroupPermissions({ st, draft, setDraft, toast, reload, go }) {
  const [input, setInput] = useState('')
  const { busy, apply } = usePermissionSave(toast, reload)
  const id = input.trim()
  const groups = st.config.allow.groups
  return (
    <div className="ab-grid">
      <Card
        title="群消息设置"
        right={
          <Btn small onClick={() => go('group')}>
            打开群聊设置
          </Btn>
        }
        desc="选一个群，设置是否聊天、仅用模块，以及旁听。启用平台白名单时，还需将群加入对应机器人的白名单。"
      >
        <details className="ab-group-permission-block" open>
          <summary>群响应模式与旁听</summary>
          <GroupOverrides draft={draft} setDraft={setDraft} />
        </details>
        <details className="ab-group-permission-block" open>
          <summary style={{ cursor: 'pointer' }}>直接编辑群白名单</summary>
          <p className="ab-muted ab-small">
            这里仅改名单，操作立即生效。新群默认允许 AI 聊天；已有的「仅模块」限制保留。
          </p>
          <div className="ab-flex" style={{ flexWrap: 'wrap' }}>
            <input
              className="ab-input"
              aria-label="群 ID"
              placeholder="输入群 ID"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              data-empty={(input ?? '') === '' || undefined}
            />
            <Btn
              disabled={busy || !isChannelId(id) || groups.includes(id)}
              onClick={async () => {
                if (await apply(id, 'group', { chat: true })) setInput('')
              }}
            >
              添加群聊
            </Btn>
          </div>
          {groups.map((qq) => (
            <Row
              key={qq}
              label={qq}
              hint={
                (st.config.group.moduleOnlyGroups || []).includes(qq) ? '仅模块' : '允许 AI 聊天'
              }
            >
              <Btn small disabled={busy} onClick={() => apply(qq, 'group', { chat: false })}>
                移除
              </Btn>
            </Row>
          ))}
        </details>
      </Card>
    </div>
  )
}

function GroupOverrides({ draft, setDraft }) {
  const overrides = draft.group.overrides || {}
  const groupIds = [
    ...new Set([
      ...draft.allow.groups,
      ...(draft.group.disabledGroups || []),
      ...(draft.group.moduleOnlyGroups || []),
      ...Object.keys(overrides),
      ...(draft.memory.passiveGroups || []),
    ]),
  ]
  const [newGid, setNewGid] = useState('')
  const [selected, setSelected] = useState('')
  const selectedId = groupIds.includes(selected) ? selected : groupIds[0]
  const groupId = newGid.trim()
  const validGroupId = isChannelId(groupId)
  const modeLabel = (id) =>
    draft.group.disabledGroups?.includes(id)
      ? '不响应'
      : (draft.group.moduleOnlyGroups || []).includes(id)
        ? '仅模块'
        : 'AI 聊天'
  return (
    <div className="ab-grid">
      <Card title="选择群" desc="选一个群，设置它能做什么；改好后点「保存设置」。">
        <div className="ab-flex" style={{ marginBottom: 12 }}>
          <input
            className="ab-input"
            aria-label="查找或添加群 ID"
            placeholder="查找或添加群 ID"
            value={newGid}
            onChange={(e) => setNewGid(e.target.value)}
            data-empty={(newGid ?? '') === '' || undefined}
          />
          <Btn
            small
            disabled={!validGroupId}
            onClick={() => {
              if (!groupIds.includes(groupId))
                setDraft(setPath(draft, 'group.overrides', { ...overrides, [groupId]: {} }))
              setSelected(groupId)
              setNewGid('')
            }}
          >
            {groupIds.includes(groupId) ? '查看此群' : '添加群'}
          </Btn>
        </div>
        <div
          className="ab-flex"
          style={{ flexWrap: 'wrap', marginBottom: 12, maxHeight: 160, overflowY: 'auto' }}
        >
          {groupIds
            .filter((id) => id.includes(groupId))
            .map((id) => (
              <button
                key={id}
                type="button"
                className={cx('ab-chip', selectedId === id && 'on')}
                aria-pressed={selectedId === id}
                onClick={() => {
                  setSelected(id)
                  setNewGid('')
                }}
              >
                {id}
                <span className="n">{modeLabel(id)}</span>
              </button>
            ))}
        </div>
        {groupId && !groupIds.some((id) => id.includes(groupId)) ? (
          <p className="ab-muted ab-small">
            {validGroupId
              ? '尚未设置这个群；添加后不会自动开放聊天。'
              : '没有匹配的群；添加时需填完整的群 ID。'}
          </p>
        ) : null}
        {groupIds.length === 0 ? (
          <div className="ab-muted" style={{ marginBottom: 10 }}>
            输入群号后选择模式；添加一行不会自动开放聊天。
          </div>
        ) : (
          [selectedId].map((gid) => {
            const raw = overrides[gid]
            const mode = draft.group.disabledGroups?.includes(gid)
              ? 'off'
              : (draft.group.moduleOnlyGroups || []).includes(gid)
                ? 'modules'
                : 'chat'
            const changeMode = (value) => {
              setSelected(gid)
              const n = clone(draft)
              n.allow.groups =
                value === 'off'
                  ? n.allow.groups.filter((x) => x !== gid)
                  : [...new Set([...n.allow.groups, gid])]
              const disabled = n.group.disabledGroups || []
              n.group.disabledGroups =
                value === 'off'
                  ? [...new Set([...disabled, gid])]
                  : disabled.filter((x) => x !== gid)
              const restricted = n.group.moduleOnlyGroups || []
              n.group.moduleOnlyGroups =
                value === 'chat'
                  ? restricted.filter((x) => x !== gid)
                  : value === 'modules'
                    ? [...new Set([...restricted, gid])]
                    : restricted
              n.group.overrides[gid] = { ...o }
              setDraft(n)
            }
            const o = raw && typeof raw === 'object' ? raw : {}
            const chance = o.interjectChance ?? draft.group.interjectChance
            const proactive =
              (o.proactiveEnabled ?? draft.group.proactiveEnabled) !== false && chance > 0
            const engagedFlag = o.engagedEnabled ?? draft.group.engagedEnabled
            const engaged = typeof engagedFlag === 'boolean' ? engagedFlag : chance > 0
            const change = (key, value) => {
              const next = { ...o }
              if (value === '') delete next[key]
              else next[key] = value === 'on'
              setDraft(setPath(draft, 'group.overrides', { ...overrides, [gid]: next }))
            }
            return (
              <div
                key={gid}
                style={{ borderTop: '1px solid var(--ab-line)', paddingTop: 10, marginTop: 10 }}
              >
                <h3>{'群 ' + gid}</h3>
                <Row label="群响应模式">
                  <Select
                    ariaLabel={'群 ' + gid + ' 响应模式'}
                    value={mode}
                    options={[
                      { value: 'off', label: '不响应群消息' },
                      { value: 'modules', label: '仅模块' },
                      { value: 'chat', label: '允许 AI 聊天' },
                    ]}
                    onChange={changeMode}
                  />
                  {mode === 'off' ? (
                    <label className="ab-flex">
                      不响应时仍旁听
                      <Switch
                        title={'群 ' + gid + ' 不响应时仍旁听'}
                        on={(draft.memory.passiveGroups || []).includes(gid)}
                        onChange={(on) => {
                          const ids = draft.memory.passiveGroups || []
                          setDraft(
                            setPath(
                              draft,
                              'memory.passiveGroups',
                              on ? [...new Set([...ids, gid])] : ids.filter((x) => x !== gid),
                            ),
                          )
                        }}
                      />
                    </label>
                  ) : null}
                </Row>
                {mode !== 'chat' ? (
                  <div className="ab-note">
                    {mode === 'modules'
                      ? '群消息只交给模块；是否回应仍看各模块的开关、权限和时段。AI 聊天设置暂不生效。'
                      : '群消息不触发模块或 AI。' +
                        (!draft.enabled
                          ? '总开关已关闭，旁听暂不记录。'
                          : draft.debug
                            ? '调试模式不记录记忆。'
                            : !draft.memory.enabled
                              ? '记忆已关闭，旁听暂不记录。'
                              : '开启旁听只记新文字，不回复；记忆整理可能产生费用。')}
                  </div>
                ) : (
                  <p className="ab-muted ab-small">
                    被 @、引用或叫名字时按规则回复，仍受总开关、暂停和次数限制。
                  </p>
                )}
                <details key={gid + ':' + mode} open>
                  <summary style={{ cursor: 'pointer', margin: '12px 0' }}>
                    {mode === 'chat' ? 'AI 聊天设置' : 'AI 聊天设置（开启 AI 聊天后生效）'}
                  </summary>
                  {[
                    ['proactiveEnabled', '没人叫时主动插话'],
                    ['engagedEnabled', '聊起来后继续回应'],
                  ].map(([key, label]) => (
                    <Row
                      key={key}
                      label={label}
                      hint={
                        key === 'proactiveEnabled'
                          ? '没人叫它时，是否偶尔加入话题。'
                          : '最近 3 分钟聊过，可以继续接话，不必每次 @。'
                      }
                    >
                      <Select
                        ariaLabel={'群 ' + gid + ' ' + label}
                        value={typeof o[key] === 'boolean' ? (o[key] ? 'on' : 'off') : ''}
                        options={[
                          { value: '', label: '使用群聊通用设置' },
                          { value: 'on', label: '开' },
                          { value: 'off', label: '关' },
                        ]}
                        onChange={(v) => change(key, v)}
                      />
                    </Row>
                  ))}
                  <div className="ab-muted ab-small">{`接话规则：主动插话${proactive ? '开' : '关'}（基础 ${pct(chance)}%），继续回应${engaged ? '开' : '关'}。`}</div>
                  {chance === 0 ? (
                    <div className="ab-note warn">
                      概率为 0，不会主动插话；想继续接话，可以单独打开「聊起来后继续回应」。
                    </div>
                  ) : null}
                  <details open>
                    <summary style={{ cursor: 'pointer', margin: '12px 0' }}>
                      插话频率与次数
                    </summary>
                    <Row label="主动插话概率" hint="留空使用通用概率；0 表示不主动插话。">
                      <input
                        className="ab-input sm"
                        aria-label={'群 ' + gid + ' 插话概率'}
                        type="number"
                        min={0}
                        max={100}
                        placeholder={String(pct(draft.group.interjectChance))}
                        value={o.interjectChance == null ? '' : pct(o.interjectChance)}
                        onChange={(e) => {
                          const next = { ...o }
                          if (e.target.value === '') delete next.interjectChance
                          else
                            next.interjectChance =
                              Math.max(0, Math.min(100, Number(e.target.value))) / 100
                          setDraft(setPath(draft, 'group.overrides', { ...overrides, [gid]: next }))
                        }}
                        data-empty={
                          (o.interjectChance == null ? '' : (pct(o.interjectChance) ?? '')) ===
                            '' || undefined
                        }
                      />
                      <span className="ab-muted">%</span>
                    </Row>
                    <p className="ab-muted ab-small">
                      继续回应不使用主动插话概率，也不受主动插话间隔和每小时上限影响。
                    </p>
                    <p className="ab-muted ab-small">
                      {(() => {
                        const q = o.quietHours || draft.group.quietHours
                        return `不主动说话：${q[0] === q[1] ? '未设置' : q.map((v) => String(v).padStart(2, '0') + ':00').join('–')}；主动插话每小时最多 ${o.maxPerHour ?? draft.group.maxPerHour} 次；最多连续接话 ${o.engagedMax ?? draft.group.engagedMax} 次。`
                      })()}
                    </p>
                    <Btn
                      small
                      kind="ghost"
                      title="清除本群单独设置的接话规则；不改响应模式和旁听。"
                      disabled={!Object.keys(o).length}
                      onClick={() => {
                        const n = { ...overrides }
                        delete n[gid]
                        setDraft(setPath(draft, 'group.overrides', n))
                      }}
                    >
                      本群接话改用通用设置
                    </Btn>
                  </details>
                </details>
              </div>
            )
          })
        )}
      </Card>
    </div>
  )
}

export { Access, GroupPermissions, usePermissionSave, GroupOverrides }
