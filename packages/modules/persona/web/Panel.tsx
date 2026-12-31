import { usePageEdit } from '../../../../client/core/ui/page-edits.ts'
import { AdapterBindings } from './AdapterBindings.tsx'
import { personaBindingRoute, personaMarketRoute } from '../../../../client/core/console-view.ts'
import styles from './panel.css'
import { Deck } from '../../../../client/core/ui/Deck.tsx'
import React, { useState, useEffect, useRef } from '../../../../client/core/ui/react.ts'
import { AreaControl, FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { API, panelGet, post } from '../../../../client/core/api/api.ts'
import { Btn, Card, Empty, Row, Seg, Switch } from '../../../../client/core/ui/ui.ts'
import { DEFAULT_GROUP_POLICY } from '../../../../src/chat/policy/rules/group.ts'
import { PersonaImageSettings, PersonaLook } from './PersonaLook.tsx'
import { personaDraftKey, usePersonaEditor } from './usePersonaEditor.ts'

type PersonaCover = { id: string; label: string; tags?: string[]; chars?: number }

function Persona({ st, canvas, toast, personaId, navTabs = [], personaBindings = false, go, reload, reloadAccounts: refreshConfig = reload, draft, setDraft }) {
  const {
    list, sel, current, editing, shelfError, refresh, importError, createCard, importInputRef,
    handleImportMarkdown, openCard, switching, chooseDefault, loaded, saving, showDeck, edit,
    idConflict, trimmedEditId, idInvalid, restore, restoreDraft, discardDraft, patch, look, setLook,
    body, deleteCard, resetCover, loadError, retryLoad,
  } = usePersonaEditor(st, toast, refreshConfig, personaId, go)
  const cards: PersonaCover[] = React.useMemo(() => {
    const counts = new Map()
    for (const p of list) counts.set(p.name, (counts.get(p.name) || 0) + 1)
    return list.map(p => ({
      ...p, label: counts.get(p.name) > 1 ? p.name + '（' + p.id + '）' : p.name || p.id,
    }))
  }, [list])
  const initial = cards.some(card => card.id === sel) ? sel : current
  const section = personaBindings ? personaBindingRoute : 'character'
  if (!editing) return (
    <div className="ab-persona">
      <style>{styles}</style>
      {shelfError && <div className="ab-note err" role="alert">{shelfError} <Btn small onClick={refresh}>重试</Btn></div>}
      <div className="ab-flex">
        <Seg tabs={{ label: '人格管理子视图', id: 'ab-personas', panel: 'ab-personas-view' }}
          options={[{ value: 'character', label: '人格卡' }, { value: personaBindingRoute, label: '适配器绑定' }]}
          value={section} onChange={value => go(value)} />
      </div>
      <div className="ab-persona-view" role="tabpanel" id="ab-personas-view" aria-labelledby={'ab-personas-' + section}>
        {personaBindings ? (
          <AdapterBindings st={st} canvas={canvas} navTabs={navTabs} cards={cards} draft={draft} setDraft={setDraft} />
        ) : <>
          {importError && <div className="ab-note warn ab-persona-import-msg" role="alert">{importError}</div>}
          <div className="ab-persona-actions ab-persona-files">
            <Btn kind="ghost" onClick={() => importInputRef.current?.click?.()}>
              导入人格文件
            </Btn>
            <Btn kind="ghost" onClick={() => go(personaMarketRoute)}>
              打开人格市场
            </Btn>
            <Btn
              kind="ghost"
              onClick={() => post('/personas/open').then((r) => toast(r.message, r.ok ? 'ok' : 'err'))}
            >
              打开人格文件夹
            </Btn>
            <input
              ref={importInputRef}
              type="file"
              accept=".md,.markdown,text/markdown"
              aria-label="导入人格文件"
              style={{ display: 'none' }}
              onChange={handleImportMarkdown}
            />
          </div>
          {cards.length ? (
            <Deck large loop reflection activate={openCard} items={cards} label="人格卡" initial={initial}
              renderCard={(card, near) => (
                <span className="ab-persona-cover" data-default={current === card.id || undefined}>
                  <b aria-hidden="true">人格</b>
                  {near && <img key={resetCover?.id === card.id ? resetCover.version : 0} alt="" draggable={false} loading="lazy" decoding="async"
                    src={API + '/persona/look/image?id=' + encodeURIComponent(card.id) + '&avatar=1' +
                      (resetCover?.id === card.id ? '&v=' + resetCover.version : '')}
                    onLoad={event => { event.currentTarget.dataset.ready = '' }}
                    onError={event => { event.currentTarget.hidden = true }} />}
                  {current === card.id && <span className="v2-sr">默认人格</span>}
                </span>
              )}
              renderActions={card => (
                <div className="ab-deck-actions">
                  <div className="ab-persona-actions">
                    <Btn kind="ghost" onClick={createCard}>新建人格</Btn>
                    <Btn onClick={() => openCard(card)}>编辑人格</Btn>
                    <Btn kind="danger" disabled={switching} onClick={() => deleteCard(card.id)}>删除人格</Btn>
                    <Btn kind="primary" disabled={switching || current === card.id} onClick={() => chooseDefault(card.id)}>设为默认人格</Btn>
                  </div>
                </div>
              )}
            />
          ) : <>
            {!shelfError && <p className="ab-muted" role="status">{loaded ? '还没有人格卡，可以新建或导入 Markdown。' : '正在读取人格卡…'}</p>}
            <div className="ab-persona-actions"><Btn onClick={createCard}>新建人格</Btn></div>
          </>}
        </>}
      </div>
    </div>
  )
  return (
    <div className="ab-persona">
      <style>{styles}</style>
      <div className="ab-persona-actions ab-persona-back">
        <Btn kind="primary" disabled={saving} onClick={showDeck}>
          <svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M20 12H4m7-7-7 7 7 7" /></svg>
          返回人格卡包
        </Btn>
      </div>
      {edit ? (
        <Card
          title="编辑人格"
          desc="当前日期、时间、时区和星期由每轮消息提供。正文里的时间变量只引用本轮信息，保持人格提示词稳定。编辑后请保存，离开页面会保留草稿。"
        >
          {importError ? (
            <div className="ab-note warn ab-persona-import-msg" role="alert">
              {importError}
            </div>
          ) : null}
          {edit.importedFrom ? (
            <div className="ab-note ab-persona-import-msg" role="status">
              {'已从「' + edit.importedFrom + '」导入为新人格，确认信息无误后点击「保存设置」。'}
            </div>
          ) : null}
          {idConflict ? (
            <div className="ab-note warn ab-persona-import-msg" role="alert">
              {'人格 ID「' + trimmedEditId + '」已存在，请修改人格 ID 后再保存，不会覆盖现有人格。'}
            </div>
          ) : idInvalid ? (
            <div className="ab-note warn ab-persona-import-msg" role="alert">
              人格 ID 只能使用 1~40 位英文字母、数字、- 或 _，且不能为系统保留名。
            </div>
          ) : null}
          {restore ? (
            <div
              className="ab-flex"
              style={{
                marginTop: 12,
                padding: '8px 10px',
                border: '1px solid #4a4a55',
                borderRadius: 8,
                background: 'rgba(255,255,255,.04)',
              }}
            >
              <span className="ab-small">
                {'发现上次没保存的人格改动（' +
                  String(restore.body || '').length +
                  ' 字' +
                  (restore.at ? '，' + new Date(restore.at).toLocaleString() : '') +
                  '）。要恢复吗？'}
              </span>
              <div className="ab-spacer" />
              <Btn small kind="primary" onClick={restoreDraft}>
                恢复
              </Btn>
              <Btn small kind="ghost" onClick={discardDraft}>
                丢弃
              </Btn>
            </div>
          ) : null}
          {edit.isNew ? (
            <Row label="人格 ID" hint="新建或导入的人格 ID，仅支持英文字母、数字、- 和 _">
              <FieldControl
                className="ab-input"
                aria-label="人格 ID"
                value={edit.id}
                onChange={(e) => patch({ id: e.target.value })}
              />
            </Row>
          ) : null}
          <Row label="名字">
            <FieldControl
              className="ab-input"
              value={edit.name}
              onChange={(e) => patch({ name: e.target.value })}
            />
          </Row>
          <Row label="人格简介">
            <FieldControl
              className="ab-input"
              maxLength={240}
              value={edit.description || ''}
              onChange={(e) => patch({ description: e.target.value })}
            />
          </Row>
          <Row label="标签" hint="用逗号隔开">
            <FieldControl
              className="ab-input"
              value={edit.tags}
              onChange={(e) => patch({ tags: e.target.value })}
            />
          </Row>
          <Row
            label="唤醒词"
            hint="用逗号隔开，群聊里叫到这些词会唤醒当前人格；留空则仅通过 @ 或引用唤醒"
          >
            <FieldControl
              className="ab-input"
              placeholder="例如：大肥鱼，肥鱼，鱼鱼"
              value={edit.wakeWords || ''}
              onChange={(e) => patch({ wakeWords: e.target.value })}
            />
          </Row>
          <Row
            label="ta感兴趣的话题"
            hint="每行一个。回复时会读到这些兴趣，用作人格表达的素材。"
          >
            <AreaControl
              className="ab-textarea"
              aria-label="ta感兴趣的话题"
              rows={3}
              placeholder={'白米饭\n游戏\n追剧'}
              value={edit.interests || ''}
              onChange={(e) => patch({ interests: e.target.value })}
            />
          </Row>
          <Row label="一般闲聊的查看频率" hint="最近这段时间里，群聊达到所设消息数时，可以看看是否有话可接">
            <span className="ab-quantity">
              <FieldControl
                className="ab-input sm"
                type="number"
                min={0}
                aria-label="群冷清最少消息数"
                value={edit.minRecentMessages ?? DEFAULT_GROUP_POLICY.minRecentMessages}
                onChange={(e) =>
                  patch({ minRecentMessages: Math.max(0, Math.round(Number(e.target.value) || 0)) })
                }
              />
              条
            </span>
            <span aria-hidden>/</span>
            <span className="ab-quantity">
              <FieldControl
                className="ab-input sm"
                type="number"
                min={30}
                aria-label="群活跃度统计窗口秒数"
                value={edit.activeWindowSec ?? DEFAULT_GROUP_POLICY.activeWindowSec}
                onChange={(e) =>
                  patch({ activeWindowSec: Math.max(30, Math.round(Number(e.target.value) || 30)) })
                }
              />
              秒
            </span>
          </Row>
          <PersonaLook
            key={edit.id}
            edit={edit}
            patch={patch}
            look={look}
            setLook={setLook}
            saved={!edit.isNew && list.some((p) => p.id === edit.id)}
            st={st}
            draft={draft}
            setDraft={setDraft}
            toast={toast}
          />
          <div className="ab-flex" style={{ marginTop: 14 }}>
            <strong>人格提示词</strong>
            <div className="ab-spacer" />
            <span className="ab-muted ab-small">{body.length} 字</span>
          </div>
          <AreaControl className="ab-textarea" aria-label="人格提示词" value={body}
            style={{ minHeight: 'clamp(260px, 52dvh, 640px)', marginTop: 12 }}
            onChange={e => patch({ body: e.target.value })} />
          <div
            style={{
              marginTop: 18,
              paddingTop: 14,
              borderTop: '1px solid var(--ab-border, rgba(127, 127, 127, 0.2))',
            }}
          >
            <div className="ab-flex" style={{ alignItems: 'baseline', marginBottom: 6 }}>
              <strong style={{ fontSize: 14 }}>人格补全</strong>
              <div className="ab-spacer" />
              <span className="ab-muted ab-small">
                {(edit.supplement || '').length + ' / 12000 字'}
              </span>
            </div>
            <p className="ab-muted ab-small" style={{ margin: '0 0 8px' }}>
              这里编辑整张人格卡通用的补全。主人或权限等级 ≥ 4 的发言者也能在聊天中直接教学。
              明确说「只在这个群」的约定随当前群生效。
            </p>
            <AreaControl
              className="ab-textarea"
              style={{ minHeight: 140 }}
              placeholder="例如：熟人拿我开玩笑时，我可以笑着回敬一句。"
              value={edit.supplement || ''}
              onChange={(e) => patch({ supplement: e.target.value })}
            />
          </div>
          <div className="ab-flex" style={{ marginTop: 14 }}>
            <div className="ab-spacer" />
            {!edit.isNew && (
              <Btn kind="danger" disabled={saving || switching} onClick={() => deleteCard(edit.id)}>删除人格</Btn>
            )}
          </div>
        </Card>
      ) : (
        <Card>
          {loadError ? (
            <div>
              <p className="ab-muted">{loadError}</p>
              <Btn onClick={retryLoad}>重试加载人格</Btn>
            </div>
          ) : (
            <Empty icon="⏳" text="加载中…" />
          )}
        </Card>
      )}
    </div>
  )
}

function NoticeWorkspaces({ toast, onReady = (_ready: boolean) => {} }) {
  const [info, setInfo] = useState(null)
  const request = useRef(0)
  const load = async () => {
    const n = ++request.current
    try {
      const result = await panelGet('/notice/state', { timeout: 10000 })
      if (n === request.current) setInfo(result)
    } catch (e) {
      if (n === request.current) setInfo({ ok: false, workspaces: [] })
    } finally {
      if (n === request.current) onReady(true)
    }
  }
  useEffect(() => {
    load()
    return () => { request.current++ }
  }, [])
  const [changes, setChanges] = useState({})
  const [busy, setBusy] = useState(false)
  const toggle = (kind, w, value) => setChanges(previous => {
    const next = { ...previous }
    const id = JSON.stringify([kind, w.path])
    if (value === w[kind]) delete next[id]
    else next[id] = { kind, workspace: w.path, value }
    return next
  })
  usePageEdit(Object.keys(changes).length > 0, {
    label: '工作区通知',
    discard: () => setChanges({}),
    async save() {
      setBusy(true)
      try {
        for (const [id, change] of Object.entries(changes)) {
          const result = await post('/notice/toggle', change)
          if (!result?.ok) throw Error(result?.message || '通知设置保存失败')
          const { kind, workspace, value } = change as any
          setInfo(prev => ({ ...prev, workspaces: prev.workspaces.map(w =>
            w.path === workspace ? { ...w, [kind]: value } : w) }))
          setChanges(prev => {
            const next = { ...prev }
            delete next[id]
            return next
          })
        }
        return true
      } finally { setBusy(false) }
    },
  })
  const checked = (kind, w) => changes[JSON.stringify([kind, w.path])]?.value ?? w[kind]
  const list = info?.workspaces || []
  const rows = list.map((w) => (
    <Row key={w.path} label={w.name} hint={w.path + (w.sessions ? ` · ${w.sessions} 个会话` : '')}>
      <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
        <span className="ab-small ab-muted">审批</span>
        <Switch disabled={busy} on={checked('approval', w)} onChange={(v) => toggle('approval', w, v)} />
        <span className="ab-small ab-muted">提问</span>
        <Switch disabled={busy} on={checked('question', w)} onChange={(v) => toggle('question', w, v)} />
      </div>
    </Row>
  ))
  return (
    <Card
      title="按工作区上报"
      desc="当工作区需要审批或回答问题时，私聊通知主人。修改后点击顶部「保存设置」。"
    >
      {info?.ok === false ? (
        <div role="alert" className="ab-note warn">
          {info.reason || info.message || '无法读取工作区通知。'} <Btn small onClick={load}>重试</Btn>
        </div>
      ) : list.length === 0 ? (
        <div className="ab-muted ab-small">
          {info ? '这个 DSH 里还没登记过工作区。' : '读取中…'}
        </div>
      ) : (
        rows
      )}
    </Card>
  )
}

export {
  personaDraftKey,
  PersonaImageSettings,
  PersonaLook,
  Persona,
  NoticeWorkspaces,
}
