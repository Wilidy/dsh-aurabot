import { personaEditorRoute } from '../../../../client/core/console-view.ts'
import { usePageEdit } from '../../../../client/core/ui/page-edits.ts'
import { confirmAction } from '../../../../client/core/ui/dialog.ts'
import { useState, useEffect, useRef } from '../../../../client/core/ui/react.ts'
import { get, post } from '../../../../client/core/api/api.ts'
import { DEFAULT_GROUP_POLICY } from '../../../../src/chat/policy/rules/group.ts'
import { isValidPersonaId, normalizePersonaList } from '../../../../src/persona/frontmatter.ts'
import { importPersona, newPersona } from './drafts.ts'

export const personaDraftKey = (id) => 'aurabot.persona.draft.' + id

export function usePersonaEditor(st, toast, refreshConfig, personaId = '', go?) {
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
    if (personaId) return personaId
    try {
      return localStorage.getItem('aurabot.persona.sel') || st.config.persona.current
    } catch (e) {
      return st.config.persona.current
    }
  })
  const [editing, setEditing] = useState(!!personaId)
  const [edit, setEdit] = useState(null)
  const [dirty, setDirty] = useState(false)
  const [restore, setRestore] = useState(null)
  const [resetCover, setResetCover] = useState(null)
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
        if (!personaId && !latest.list.some((p) => p.id === targetId)) {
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
      if (!personaId && nextList.length && !String(sel || '').startsWith('__draft__:')) {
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
    if (personaId) return load(personaId)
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

  const handleImportMarkdown = async (event) => {
    const draft = await importPersona(event, setImportError, toast)
    if (!draft) return
    setImportError('')
    loadSeq.current++
    revision.current++
    skipLoadRef.current = true
    setEditing(true)
    setEdit(draft)
    setLook({})
    setRestore(null)
    setSel('__draft__:' + Date.now())
    setDirty(true)
    if (list.some((p) => p.id === draft.id)) {
      toast('已导入内容，但人格 ID「' + draft.id + '」已存在，请修改人格 ID 后再保存', 'err')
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
    if (go && isValidPersonaId(card.id)) return go(personaEditorRoute(card.id))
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
    if (personaId && go) return go('character')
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

  const createCard = () => {
    setEditing(true)
    setImportError('')
    const id = 'persona-' + Date.now().toString(36)
    loadSeq.current++
    revision.current++
    skipLoadRef.current = true
    setEdit(newPersona(id))
    setLook({})
    setRestore(null)
    setSel('__draft__:' + Date.now())
    setDirty(true)
  }

  const deleteCard = async (id: string) => {
    if (!id || saving || switching) return
    const card = list.find(item => item.id === id)
    const label = card?.name && card.name !== id ? card.name + '（' + id + '）' : id
    if (!(await confirmAction('确认删除人格「' + label + '」？' +
      (dirty ? '未保存的编辑也会丢失。' : '') + '记忆和会话记录都会保留。', {
      title: '删除人格', accept: id === current ? '继续' : '删除人格', destructive: true,
    }))) return
    setSwitching(true)
    try {
      let r = await post('/persona/delete', { id, ...(id === current && { expectDefault: true }) })
      if (r.code === 'CONFIRM_DEFAULT_DELETE') {
        if (!await confirmAction(r.message, { title: '确认删除默认人格',
          accept: r.reset ? '删除并恢复原版' : '删除并切换', destructive: true })) return
        r = await post('/persona/delete', { id, confirmDefault: r.digest })
      }
      if (!r.ok) return toast(r.message, 'err')
      loadSeq.current++
      revision.current++
      try { localStorage.removeItem(personaDraftKey(id)) } catch {}
      if (r.reset) setResetCover({ id, version: Date.now() })
      setList(r.list)
      setCurrent(r.current)
      setSel(r.current)
      setEditing(false)
      setEdit(null)
      setRestore(null)
      setDirty(false)
      await refreshConfig?.()
      if (personaId && go) await go('character')
      toast(r.reset ? '已恢复框架默认人格' : id === current ? '已删除并切回框架默认人格' : '已删除人格', 'ok')
    } catch (error) {
      toast(error.message || '删除失败，请刷新后重试', 'err')
    } finally {
      setSwitching(false)
    }
  }

  return {
    list, sel, current, editing, shelfError, refresh, importError, createCard, importInputRef,
    handleImportMarkdown, openCard, switching, chooseDefault, loaded, saving, showDeck, edit,
    idConflict, trimmedEditId, idInvalid, restore, restoreDraft, discardDraft, patch, look, setLook,
    body, deleteCard, resetCover, loadError, retryLoad,
  }
}
