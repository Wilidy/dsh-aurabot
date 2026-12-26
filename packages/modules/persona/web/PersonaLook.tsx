import { usePageEdit } from '../../../../client/core/ui/page-edits.ts'
import React, { useState, useEffect, useRef } from '../../../../client/core/ui/react.ts'
import { AreaControl, FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { API, get, post } from '../../../../client/core/api/api.ts'
import { setPath } from '../../../../client/core/ui/format.ts'
import { Btn, Row, Select } from '../../../../client/core/ui/ui.ts'

export function PersonaImageSettings({ image, disabled, onSave }) {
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

export function PersonaLook({ edit, patch, look, setLook, saved, st, draft, setDraft, toast }) {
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
