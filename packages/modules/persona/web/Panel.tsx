import { usePageEdit } from '../../../../client/core/ui/page-edits.ts'
import styles from './panel.css'
import { Deck } from '../../../../client/core/ui/Deck.tsx'
import React from '../../../../client/core/ui/react.ts'
import { AreaControl, FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { confirmAction } from '../../../../client/core/ui/dialog.ts'
import { useState, useEffect, useRef } from '../../../../client/core/ui/react.ts'
import { API, get, panelGet, post } from '../../../../client/core/api/api.ts'
import { setPath } from '../../../../client/core/ui/format.ts'
import {
  Btn,
  Card,
  Empty,
  Row,
  Select,
  Switch,
} from '../../../../client/core/ui/ui.ts'
import { DEFAULT_GROUP_POLICY } from '../../../../src/chat/policy/rules/group.ts'
import {
  isValidPersonaId,
  normalizePersonaList,
  parseImportedPersonaMarkdown,
} from '../../../../src/persona/frontmatter.ts'

const personaDraftKey = (id) => 'aurabot.persona.draft.' + id
type PersonaCover = { id: string; label: string; tags?: string[]; chars?: number }

function PersonaImageSettings({ image, disabled, onSave }) {
  const [note, setNote] = useState(image.note || '')
  const [reference, setReference] = useState(image.reference !== false)
  const reset = () => {
    setNote(image.note || '')
    setReference(image.reference !== false)
  }
  useEffect(reset, [image.id, image.note, image.reference])
  usePageEdit(note !== (image.note || '') || reference !== (image.reference !== false), {
    label: '人设图备注和参考设置',
    async save() {
      if (disabled) return false
      const updated = await onSave({ note, reference })
      const saved = updated?.images?.find(item => item.id === image.id)
      if (!saved) return false
      setNote(saved.note || '')
      setReference(saved.reference !== false)
      return true
    },
    discard: reset,
  })
  return (
    <div style={{ marginTop: 12 }}>
      <label className="ab-flex" style={{ gap: 8, marginBottom: 10 }}>
        <input
          type="checkbox"
          checked={reference}
          disabled={disabled}
          onChange={(e) => setReference(e.target.checked)}
        />
        <span>用于生图参考</span>
      </label>
      <label className="ab-muted ab-small">
        图片备注
        <FieldControl
          className="ab-input"
          style={{ width: '100%', marginTop: 6 }}
          value={note}
          maxLength={120}
          disabled={disabled}
          placeholder="如：工作服、常服、Q版形象"
          onChange={(e) => setNote(e.target.value)}
        />
      </label>
    </div>
  )
}

function PersonaLook({ edit, patch, look, setLook, saved, st, draft, setDraft, toast }) {
  const [busy, setBusy] = useState('')
  const [models, setModels] = useState(null)
  const [modelError, setModelError] = useState('')
  const modelRequest = useRef(0)
  const userRevision = useRef(0)
  const fileRef = useRef(null)
  const replaceRef = useRef(null)
  const replaceId = useRef(null)
  const request = useRef(0)
  const latest = useRef(null)
  const model = draft.personaLook?.visionModel || { provider: '', model: '' }
  const modelKey = model.provider && model.model ? model.provider + '::' + model.model : ''
  const modelDirty =
    JSON.stringify(model) !==
    JSON.stringify(st.config.personaLook?.visionModel || { provider: '', model: '' })
  latest.current = { id: edit.id, appearance: edit.appearance, modelKey, imageHash: look.imageHash }
  const loadModels = async () => {
    const token = ++modelRequest.current
    setModels(null)
    setModelError('')
    const r = await get('/models')
    if (token !== modelRequest.current) return
    setModels(r.list || [])
    if (r.ok === false) setModelError(r.message || '模型列表读取失败')
  }
  useEffect(() => {
    loadModels()
    return () => {
      modelRequest.current++
      request.current++
    }
  }, [])
  const options = [
    { value: '', label: '跟随聊天模型' },
    ...(models || []).map((m) => ({
      value: m.provider + '::' + m.model,
      label: m.name + (m.vision === true ? '（能看图）' : m.vision === false ? '（不看图）' : ''),
      group: m.provider,
    })),
  ]
  if (modelKey && !options.some((m) => m.value === modelKey))
    options.push({ value: modelKey, label: modelKey + '（当前配置）' })
  const run = async (kind, action) => {
    const token = ++request.current
    setBusy(kind)
    try {
      return await action(() => token === request.current)
    } catch (e) {
      if (token === request.current) toast(e.message || '操作失败', 'err')
    } finally {
      if (token === request.current) setBusy('')
    }
  }
  const images = look.images || (look.hasImage ? [{ id: 'legacy', hash: look.imageHash }] : [])
  const maxImages = look.maxImages || 8
  const upload = (files, imageId?) => {
    if (!files.length || busy || !saved) return
    const replacing = imageId !== undefined
    run('upload', async (valid) => {
      if (!replacing && images.length + files.length > maxImages)
        throw new Error(`每个人格最多 ${maxImages} 张人设图，请减少选择数量`)
      if (files.some((file) => file.size > 5 * 1024 * 1024)) throw new Error('每张人设图最多 5MB')
      let completed = 0
      for (const file of files) {
        try {
          const data = await new Promise((resolve, reject) => {
            const reader = new FileReader()
            reader.onload = () => resolve(reader.result)
            reader.onerror = () => reject(new Error('图片读取失败'))
            reader.onabort = () => reject(new Error('图片读取已取消'))
            reader.readAsDataURL(file)
          })
          if (!valid()) return
          const r = await post('/persona/look/upload', {
            id: edit.id,
            data,
            ...(replacing ? { imageId } : { append: true }),
          })
          if (!valid()) return
          if (!r.ok) throw new Error(r.message)
          setLook(r.look)
          completed++
        } catch (error) {
          throw new Error(`${completed ? `已保存 ${completed} 张；` : ''}${error.message}`)
        }
      }
      toast(replacing ? '这张人设图已替换' : `已新增 ${completed} 张人设图`, 'ok')
    })
  }
  const describe = () =>
    run('describe', async (valid) => {
      const snapshot = { ...latest.current }
      const rev = userRevision.current
      const r = await post('/persona/look/describe', { id: edit.id })
      if (!valid()) return
      if (!r.ok) throw new Error(r.message)
      if (
        rev !== userRevision.current ||
        JSON.stringify(snapshot) !== JSON.stringify(latest.current) ||
        r.imageHash !== snapshot.imageHash
      ) {
        toast('图片、描述或模型已变化，本次解析结果未填入，请重新解析')
        return
      }
      patch({ appearance: r.text, appearanceSource: 'vision', appearanceDirty: true })
      toast('描述已填入，确认后点击「保存设置」', 'ok')
    })
  return (
    <div className="ab-persona-look">
      <strong>人设图与外貌</strong>
      <p className="ab-muted ab-small">
        人设图只供识图与画自己时参考，不直接进入聊天上下文；与左侧「面板头像」分别保存。上传和删图立即生效，外貌文字随「保存设置」保存。
      </p>
      {!saved ? <p className="ab-muted">请先保存新人格，再上传人设图。</p> : null}
      <p className="ab-muted ab-small">{`最多 ${maxImages} 张，每张 5MB。生成外貌描述时综合全部图片；生图仅使用已开启的参考图，并按服务支持的数量传入。`}</p>
      <p className="ab-muted ab-small">
        参考开关与备注随顶部「保存设置」生效。备注随实际使用的图片加入生图提示。只支持单图时取已开启的第一张，不支持参考图时使用外貌文字，工具会说明实际使用情况。
      </p>
      <div className="ab-look-grid">
        {images.map((image, index) => (
          <div key={image.id || 'legacy'} className="ab-look-image">
            <img
              src={
                API +
                '/persona/look/image?id=' +
                encodeURIComponent(edit.id) +
                (image.id ? '&imageId=' + encodeURIComponent(image.id) : '') +
                '&v=' +
                encodeURIComponent(image.hash || '')
              }
              alt={`人设图 ${index + 1}`}
              style={{ display: 'block', width: '100%', height: 180, objectFit: 'contain' }}
            />
            <div
              className="ab-muted ab-small"
              style={{ marginTop: 10 }}
            >{`人设图 ${index + 1} · ${image.reference === false ? '未用于生图' : '已开启生图参考'}`}</div>
            <PersonaImageSettings
              key={image.id}
              image={image}
              disabled={!!busy || !saved}
              onSave={(settings) =>
                run('configure', async (valid) => {
                  const r = await post('/persona/look/configure', {
                    id: edit.id,
                    imageId: image.id,
                    ...settings,
                  })
                  if (!valid()) return
                  if (!r.ok) throw new Error(r.message)
                  setLook(r.look)
                  return r.look
                })
              }
            />
            <div
              className="ab-flex ab-look-actions"
              style={{ gap: 10, paddingTop: 12, paddingBottom: 4, flexWrap: 'wrap' }}
            >
              <Btn
                small
                disabled={!!busy || !saved}
                onClick={() => {
                  replaceId.current = image.id
                  replaceRef.current?.click()
                }}
              >
                替换这张
              </Btn>
              <Btn
                small
                kind="danger"
                disabled={!!busy || !saved}
                onClick={() =>
                  run('delete', async (valid) => {
                    const r = await post('/persona/look/delete', { id: edit.id, imageId: image.id })
                    if (!valid()) return
                    if (!r.ok) throw new Error(r.message)
                    setLook(r.look)
                    toast('已删除这张人设图，其他图片和外貌文字保留', 'ok')
                  })
                }
              >
                删除这张
              </Btn>
            </div>
          </div>
        ))}
      </div>
      <input
        ref={fileRef}
        type="file"
        multiple
        accept="image/png,image/jpeg,image/gif,image/webp"
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = Array.from(e.target.files || [])
          e.target.value = ''
          upload(files)
        }}
      />
      <input
        ref={replaceRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp"
        style={{ display: 'none' }}
        onChange={(e) => {
          const files = Array.from(e.target.files || []).slice(0, 1)
          e.target.value = ''
          upload(files, replaceId.current)
        }}
      />
      <div className="ab-flex" style={{ padding: '4px 0 18px', gap: 12, flexWrap: 'wrap' }}>
        <Btn
          small
          disabled={!saved || !!busy || images.length >= maxImages}
          onClick={() => fileRef.current?.click()}
        >
          {busy === 'upload' ? '上传中…' : '添加人设图'}
        </Btn>
        <span className="ab-muted ab-small">{`${images.length} / ${maxImages} 张 · ${images.filter((image) => image.reference !== false).length} 张已开启生图参考`}</span>
      </div>
      <Row label="外貌解析模型" hint="仅用于读取人设图，生成外貌描述。">
        <Select
          ariaLabel="外貌解析模型"
          value={modelKey}
          options={options}
          onChange={(value) => {
            userRevision.current++
            const [provider, ...rest] = String(value).split('::')
            setDraft((previous) =>
              setPath(previous, 'personaLook.visionModel', {
                provider: value ? provider : '',
                model: value ? rest.join('::') : '',
              }),
            )
          }}
        />
      </Row>
      <div className="ab-muted ab-small" style={{ margin: '0 0 14px', lineHeight: 1.7 }}>
        <div>点击「从人设图生成描述」时，才会把全部人设图发送给这个模型。需要支持看图的模型。</div>
        <div>
          这项选择只影响外貌解析，不会更换聊天模型或生图模型。所有人格共用此设置；更换后先点页面顶部「保存设置」。
        </div>
      </div>
      {models === null ? <p className="ab-muted ab-small">正在读取模型列表…</p> : null}
      {modelError ? (
        <div className="ab-flex">
          <span className="ab-muted ab-small">{modelError}</span>
          <Btn small onClick={loadModels}>
            重试模型列表
          </Btn>
        </div>
      ) : null}
      <Row
        label="外貌描述"
        hint="最多 2000 字，可直接手写或修改生成结果。点击「保存设置」后，她在聊天和画自己时会采用这段外貌设定。"
      >
        <AreaControl
          className="ab-textarea"
          value={edit.appearance || ''}
          maxLength={2000}
          onChange={(e) => {
            userRevision.current++
            patch({ appearance: e.target.value, appearanceSource: 'manual', appearanceDirty: true })
          }}
        />
      </Row>
      <div className="ab-flex" style={{ padding: '14px 0 4px', gap: 12, flexWrap: 'wrap' }}>
        <Btn small disabled={!saved || !look.hasImage || !!busy || modelDirty} onClick={describe}>
          {busy === 'describe' ? '正在生成描述…' : '从人设图生成描述'}
        </Btn>
        <span className="ab-muted ab-small">
          {modelDirty
            ? '外貌解析模型已更换，请先点页面顶部「保存设置」。'
            : look.stale
              ? '图片已更新，可重新生成描述，也可手动修改后保存人格。'
              : edit.appearanceDirty
                ? '描述尚未保存，请确认后点「保存设置」。'
                : '生成结果先填入文本框，确认后点「保存设置」才生效。'}
        </span>
      </div>
    </div>
  )
}

function Persona({ st, toast, reload, reloadAccounts: refreshConfig = reload, draft, setDraft }) {
  const [list, setList] = useState(() => (Array.isArray(st.personas) ? st.personas : []))
  const [current, setCurrent] = useState(st.config.persona.current)
  const [switching, setSwitching] = useState(false)
  useEffect(() => {
    if (Array.isArray(st.personas) && st.personas.length) {
      setList(st.personas)
    }
  }, [st.personas])
  useEffect(() => {
    if (st.config?.persona?.current) setCurrent(st.config.persona.current)
  }, [st.config?.persona?.current])
  const chooseDefault = async (id) => {
    if (switching || id === current) return
    setSwitching(true)
    try {
      const result = await post('/persona/use', { id })
      if (!result.ok) return toast(result.message || '默认人格切换失败', 'err')
      setCurrent(result.current)
      await refreshConfig()
      toast('已切换默认人格', 'ok')
    } catch (error) {
      toast(error.message, 'err')
    } finally {
      setSwitching(false)
    }
  }

  const [sel, setSel] = useState(() => {
    try {
      return localStorage.getItem('aurabot.persona.sel') || st.config.persona.current
    } catch (e) {
      return st.config.persona.current
    }
  })
  const [editing, setEditing] = useState(false)
  const [edit, setEdit] = useState(null)
  const [dirty, setDirty] = useState(false)
  const [restore, setRestore] = useState(null)
  const [look, setLook] = useState({})
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [shelfError, setShelfError] = useState('')
  const [loaded, setLoaded] = useState(!!list.length)
  const [importError, setImportError] = useState('')
  const loadSeq = useRef(0)
  const savedCard = useRef(null)
  const revision = useRef(0)
  const skipLoadRef = useRef(false)
  const importInputRef = useRef(null)
  const editRef = useRef(edit)
  editRef.current = edit
  useEffect(
    () => () => {
      loadSeq.current++
      revision.current++
    },
    [],
  )
  useEffect(() => {
    if (String(sel || '').startsWith('__draft__:')) return
    try {
      localStorage.setItem('aurabot.persona.sel', sel)
    } catch (e) {}
  }, [sel])
  const load = async (id) => {
    const targetId = String(id || '').trim()
    if (!targetId) return
    const token = ++loadSeq.current
    setLoadError('')
    setImportError('')
    const r = await get('/persona/get?id=' + encodeURIComponent(targetId))
    if (token !== loadSeq.current) return
    if (!r.ok) {
      const latest = await get('/personas').catch(() => null)
      if (token !== loadSeq.current) return
      if (latest?.ok && Array.isArray(latest.list) && latest.list.length) {
        setList(latest.list)
        if (latest.current) setCurrent(latest.current)
        if (!latest.list.some((p) => p.id === targetId)) {
          const fallbackId = latest.list.some((p) => p.id === latest.current)
            ? latest.current
            : latest.list[0].id
          if (fallbackId && fallbackId !== targetId) {
            setSel(fallbackId)
            return
          }
        }
      }
      setLoadError(r.message || '人格读取失败')
      return
    }
    const server = {
      id: r.persona.id,
      name: r.persona.name,
      description: r.persona.description || '',
      tags: (r.persona.tags || []).join('，'),
      wakeWords: (r.persona.wakeWords || []).join('，'),
      interests: (r.persona.interests || []).join('\n'),
      referenceImages: Array.isArray(r.persona.referenceImages) ? r.persona.referenceImages : [],
      minRecentMessages: r.persona.minRecentMessages ?? DEFAULT_GROUP_POLICY.minRecentMessages,
      activeWindowSec: r.persona.activeWindowSec ?? DEFAULT_GROUP_POLICY.activeWindowSec,
      body: r.persona.body || '',
      supplement: r.persona.supplement || '',
      appearance: r.persona.appearance ?? r.look?.appearance ?? '',
      appearanceSource: r.look?.source || 'manual',
      appearanceDirty: false,
      isNew: false,
    }
    let localDraft = null
    try {
      const raw = localStorage.getItem(personaDraftKey(id))
      if (raw) {
        const d = JSON.parse(raw)
        if (
          d &&
          d.id === id &&
          typeof d.body === 'string' &&
          (d.body !== r.persona.body ||
            d.name !== server.name ||
            (d.description !== undefined && d.description !== server.description) ||
            d.tags !== server.tags ||
            (d.wakeWords !== undefined && d.wakeWords !== server.wakeWords) ||
            (d.interests !== undefined && d.interests !== server.interests) ||
            (d.minRecentMessages !== undefined &&
              d.minRecentMessages !== server.minRecentMessages) ||
            (d.activeWindowSec !== undefined && d.activeWindowSec !== server.activeWindowSec) ||
            (typeof d.supplement === 'string' && d.supplement !== server.supplement) ||
            (typeof d.appearance === 'string' && d.appearance !== server.appearance))
        )
          localDraft = d
      }
    } catch (e) {}
    revision.current++
    savedCard.current = server
    setEdit(server)
    setLook(r.look || {})
    setDirty(false)
    setRestore(localDraft)
  }
  useEffect(() => {
    if (!editing) return
    if (skipLoadRef.current || String(sel || '').startsWith('__draft__:')) {
      skipLoadRef.current = false
      return
    }
    load(sel).catch(error => setLoadError(error.message || '人格读取失败'))
    return () => {
      loadSeq.current++
    }
  }, [sel, editing])

  useEffect(() => {
    if (!edit || !dirty || edit.isNew) return
    try {
      localStorage.setItem(
        personaDraftKey(edit.id),
        JSON.stringify({
          id: edit.id,
          name: edit.name,
          tags: edit.tags,
          wakeWords: edit.wakeWords,
          interests: edit.interests,
          minRecentMessages: edit.minRecentMessages,
          activeWindowSec: edit.activeWindowSec,
          description: edit.description,
          body: edit.body,
          supplement: edit.supplement || '',
          appearance: edit.appearance,
          appearanceSource: edit.appearanceSource,
          at: Date.now(),
        }),
      )
    } catch {}
  }, [edit, dirty])
  const restoreDraft = () => {
    if (!restore) return
    revision.current++
    setEdit({
      ...edit,
      name: restore.name ?? edit.name,
      description: restore.description ?? edit.description,
      tags: restore.tags ?? edit.tags,
      wakeWords: restore.wakeWords ?? edit.wakeWords,
      interests: restore.interests ?? edit.interests,
      minRecentMessages: restore.minRecentMessages ?? edit.minRecentMessages,
      activeWindowSec: restore.activeWindowSec ?? edit.activeWindowSec,
      body: restore.body || '',
      supplement: restore.supplement ?? edit.supplement ?? '',
      appearance: restore.appearance ?? edit.appearance,
      appearanceSource: restore.appearanceSource || 'manual',
      appearanceDirty: typeof restore.appearance === 'string',
    })
    setDirty(true)
    setRestore(null)
    toast('已恢复上次的改动（还没保存，确认后点「保存设置」）', 'ok')
  }
  const discardDraft = () => {
    try {
      localStorage.removeItem(personaDraftKey(edit.id))
    } catch (e) {}
    setRestore(null)
    toast('已丢弃上次没保存的改动')
  }
  const refresh = async () => {
    const r = await get('/personas').catch(error => ({ ok: false, message: error.message }))
    setLoaded(true)
    setShelfError(!r.ok ? r.message || '人格列表读取失败' : '')
    if (r.ok && Array.isArray(r.list)) {
      const nextList = r.list
      setList(nextList)
      if (r.current) setCurrent(r.current)
      if (nextList.length && !String(sel || '').startsWith('__draft__:')) {
        const exists = nextList.some((p) => p.id === sel)
        if (!exists) {
          const fallbackId = nextList.some((p) => p.id === r.current) ? r.current : nextList[0].id
          if (fallbackId) setSel(fallbackId)
        }
      }
      return r
    }
    return r
  }
  useEffect(() => {
    refresh().catch(() => {})
  }, [])
  const retryLoad = async () => {
    const r = await refresh().catch(() => null)
    const nextList = Array.isArray(r?.list) ? r.list : list
    const fallbackId = nextList.some((p) => p.id === sel)
      ? sel
      : nextList.some((p) => p.id === (r?.current || current))
        ? r?.current || current
        : nextList[0]?.id || sel
    if (fallbackId && fallbackId !== sel) {
      setSel(fallbackId)
    } else if (fallbackId) {
      await load(fallbackId)
    }
  }
  const body = edit?.body || ''
  const trimmedEditId = String(edit?.id || '').trim()
  const idInvalid = Boolean(edit?.isNew && !isValidPersonaId(trimmedEditId))
  const idConflict = Boolean(
    edit?.isNew && trimmedEditId && list.some((p) => p.id === trimmedEditId),
  )
  const save = async () => {
    if (saving) return
    if (edit.isNew) {
      if (!isValidPersonaId(trimmedEditId)) {
        toast('人格 ID 只能使用 1~40 位英文字母、数字、- 或 _', 'err')
        return
      }
      if (list.some((p) => p.id === trimmedEditId)) {
        toast('人格 ID「' + trimmedEditId + '」已存在，请修改后再保存', 'err')
        return
      }
    }
    const rev = revision.current
    const id = edit.isNew ? trimmedEditId : edit.id
    setSaving(true)
    const r = await post('/persona/save', {
      id,
      ...(edit.isNew ? { createOnly: true, sourceHeader: edit.sourceHeader } : {}),
      name: edit.name,
      description: edit.description,
      tags: edit.tags.split(/[,，\s]+/).filter(Boolean),
      wakeWords: normalizePersonaList(edit.wakeWords),
      interests: normalizePersonaList(edit.interests),
      ...(Array.isArray(edit.referenceImages) ? { referenceImages: edit.referenceImages } : {}),
      ...(edit.importedFrom && edit.referenceImages?.length ? { importReferenceImages: true } : {}),
      minRecentMessages: edit.minRecentMessages,
      activeWindowSec: edit.activeWindowSec,
      body,
      supplement: edit.supplement || '',
      ...(edit.appearanceDirty
        ? { appearance: edit.appearance || '', appearanceSource: edit.appearanceSource }
        : {}),
    }).catch(error => ({ ok: false, message: error.message }))
    setSaving(false)
    if (!r.ok) toast(r.message || '保存失败，请重试', 'err')
    if (r.ok) {
      const savedId = r.persona?.id || id
      if (revision.current === rev) {
        setDirty(false)
        setRestore(null)
        savedCard.current = {
          ...edit,
          id: savedId,
          isNew: false,
          importedFrom: undefined,
          sourceHeader: undefined,
          wakeWords: (r.persona?.wakeWords || []).join('，'),
          interests: (r.persona?.interests || []).join('\n'),
          referenceImages: Array.isArray(r.persona?.referenceImages)
            ? r.persona.referenceImages
            : edit.referenceImages || [],
          minRecentMessages: r.persona?.minRecentMessages ?? edit.minRecentMessages,
          activeWindowSec: r.persona?.activeWindowSec ?? edit.activeWindowSec,
          supplement: r.persona?.supplement ?? edit.supplement ?? '',
          appearanceDirty: false,
        }
        setEdit(savedCard.current)
        if (String(sel) !== savedId) {
          skipLoadRef.current = true
          setSel(savedId)
        }
        setLook((previous) => {
          if (!r.look) return previous
          if (r.lookImport?.imported || !previous?.hasImage) return r.look
          return previous.imageHash === r.look.imageHash
            ? { ...previous, stale: r.look.stale }
            : previous
        })
        try {
          localStorage.removeItem(personaDraftKey(savedId))
        } catch (e) {}
      }
      refresh()
      return revision.current === rev
    }
    return false
  }
  const pageEdits = usePageEdit(!!(editing && edit && dirty), {
    label: '人格卡 · ' + (edit?.name || '新人格'),
    save,
    discard() {
      revision.current++
      setDirty(false)
      setRestore(null)
      if (edit.isNew) {
        setEditing(false)
        setEdit(null)
        setSel(current)
      } else {
        try { localStorage.removeItem(personaDraftKey(edit.id)) } catch {}
        setEdit(savedCard.current)
      }
    },
  })
  const readFileAsText = (file) => {
    if (typeof file?.text === 'function') return file.text()
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result || ''))
      reader.onerror = () => reject(new Error('文件读取失败'))
      reader.readAsText(file)
    })
  }
  const handleImportMarkdown = async (event) => {
    const file = event?.target?.files?.[0]
    if (event?.target) event.target.value = ''
    if (!file) return
    let rawText = ''
    try {
      rawText = await readFileAsText(file)
    } catch (error) {
      const msg = '导入失败：' + (error?.message || '无法读取文件')
      setImportError(msg)
      toast(msg, 'err')
      return
    }
    const parsed = parseImportedPersonaMarkdown(file.name || '', rawText)
    if (!parsed.ok || 'error' in parsed) {
      const errMsg = 'error' in parsed ? parsed.error : '导入失败'
      setImportError(errMsg)
      toast(errMsg, 'err')
      return
    }
    setImportError('')
    loadSeq.current++
    revision.current++
    skipLoadRef.current = true
    setEditing(true)
    setEdit({
      id: parsed.id,
      name: parsed.name,
      description: parsed.description,
      tags: parsed.tags.join('，'),
      wakeWords: parsed.wakeWords.join('，'),
      interests: (parsed.interests || []).join('\n'),
      referenceImages: parsed.referenceImages || [],
      minRecentMessages: parsed.minRecentMessages ?? DEFAULT_GROUP_POLICY.minRecentMessages,
      activeWindowSec: parsed.activeWindowSec ?? DEFAULT_GROUP_POLICY.activeWindowSec,
      appearance: parsed.appearance ?? '',
      appearanceSource: 'manual',
      appearanceDirty: parsed.appearance !== undefined,
      body: parsed.body || '',
      supplement: '',
      isNew: true,
      importedFrom: file.name || 'Markdown',
      sourceHeader: parsed.sourceHeader,
    })
    setLook({})
    setRestore(null)
    setSel('__draft__:' + Date.now())
    setDirty(true)
    if (list.some((p) => p.id === parsed.id)) {
      toast('已导入内容，但人格 ID「' + parsed.id + '」已存在，请修改人格 ID 后再保存', 'err')
    } else {
      toast('已导入 Markdown 到编辑器，确认后点「保存设置」', 'ok')
    }
  }
  const patch = (p) => {
    revision.current++
    const next = { ...editRef.current, ...p }
    const baseline = savedCard.current
    if (baseline && !next.isNew && next.appearance === baseline.appearance) {
      next.appearanceDirty = false
      next.appearanceSource = baseline.appearanceSource
    }
    const changed = next.isNew || !baseline || Object.keys(baseline).some(k => next[k] !== baseline[k])
    if (!changed) {
      try { localStorage.removeItem(personaDraftKey(next.id)) } catch {}
    }
    editRef.current = next
    setEdit(next)
    setDirty(changed)
  }
  const openCard = (card) => {
    loadSeq.current++
    revision.current++
    skipLoadRef.current = false
    setImportError('')
    setLoadError('')
    setEdit(null)
    setSel(card.id)
    setEditing(true)
  }
  const showDeck = async () => {
    if (saving) return
    if (pageEdits && !(await pageEdits.confirmLeave())) return
    loadSeq.current++
    revision.current++
    setEditing(false)
    setDirty(false)
    setEdit(null)
    setRestore(null)
    setLook({})
    setImportError('')
    if (edit?.isNew) setSel(current)
  }
  const cards: PersonaCover[] = React.useMemo(() => {
    const counts = new Map()
    for (const p of list) counts.set(p.name, (counts.get(p.name) || 0) + 1)
    return list.map(p => ({
      ...p, label: counts.get(p.name) > 1 ? p.name + '（' + p.id + '）' : p.name || p.id,
    }))
  }, [list])
  const initial = cards.some(card => card.id === sel) ? sel : current
  if (!editing) return (
    <div className="ab-persona">
      <style>{styles}</style>
      {shelfError && <div className="ab-note err" role="alert">{shelfError} <Btn small onClick={refresh}>重试</Btn></div>}
      {importError && <div className="ab-note warn ab-persona-import-msg" role="alert">{importError}</div>}
      <div className="ab-persona-actions">
        <Btn
          kind="ghost"
          onClick={() => {
            setEditing(true)
            setImportError('')
            const id = 'persona-' + Date.now().toString(36)
            loadSeq.current++
            revision.current++
            skipLoadRef.current = true
            setEdit({
              id,
              name: '新人格',
              description: '',
              tags: '',
              wakeWords: '',
              interests: '',
              minRecentMessages: DEFAULT_GROUP_POLICY.minRecentMessages,
              activeWindowSec: DEFAULT_GROUP_POLICY.activeWindowSec,
              appearance: '',
              appearanceSource: 'manual',
              appearanceDirty: false,
              body: '你是……\n\n【打字习惯】\n- 短句、口语，一次只说一两句。',
              supplement: '',
              isNew: true,
            })
            setLook({})
            setRestore(null)
            setSel('__draft__:' + Date.now())
            setDirty(true)
          }}
        >
          新建人格
        </Btn>
        <Btn kind="ghost" onClick={() => importInputRef.current?.click?.()}>
          导入人格文件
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
        <Deck controlsFirst reflection items={cards} label="人格卡" initial={initial} activate={openCard}
          renderCard={(card, near) => (
            <span className="ab-persona-cover" data-default={current === card.id || undefined}>
              <b aria-hidden="true">人格</b>
              {near && <img alt="" draggable={false} loading="lazy" decoding="async"
                src={API + '/persona/look/image?id=' + encodeURIComponent(card.id) + '&avatar=1'}
                onLoad={event => { event.currentTarget.dataset.ready = '' }}
                onError={event => { event.currentTarget.hidden = true }} />}
              {current === card.id && <span className="v2-sr">默认人格</span>}
            </span>
          )}
          renderActions={card => (
            <div className="ab-deck-actions">
              <div className="ab-persona-actions">
                <Btn onClick={() => openCard(card)}>编辑人格</Btn>
                {card.id !== current && (
                  <Btn kind="primary" disabled={switching} onClick={() => chooseDefault(card.id)}>设为默认人格</Btn>
                )}
              </div>
            </div>
          )}
        />
      ) : !shelfError && <p className="ab-muted" role="status">{loaded ? '还没有人格卡，可以新建或导入 Markdown。' : '正在读取人格卡…'}</p>}
    </div>
  )
  return (
    <div className="ab-persona">
      <style>{styles}</style>
      <div className="ab-persona-actions ab-persona-back">
        <Btn small disabled={saving} onClick={showDeck}>返回人格卡包</Btn>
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
            {!edit.isNew && edit.id === current && <span className="ab-muted ab-small">当前默认人格，切换后可删除</span>}
            {!edit.isNew && edit.id !== current && <Btn kind="danger" disabled={saving || switching} onClick={async () => {
              if (!(await confirmAction('确认删除这个人格？记忆和会话记录都会保留。'))) return
              const r = await post('/persona/delete', { id: edit.id })
              if (!r.ok) return toast(r.message, 'err')
              try { localStorage.removeItem(personaDraftKey(edit.id)) } catch {}
              setList(r.list)
              setCurrent(r.current)
              setSel(r.current)
              setEditing(false)
              setEdit(null)
              setDirty(false)
              await refreshConfig?.()
            }}>删除人格</Btn>}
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
