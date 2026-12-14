import { PasswordInput } from '../../../../client/core/ui/PasswordInput.tsx'
import styles from './panel.css'
import React, { useState, useEffect, useRef, Fragment } from '../../../../client/core/ui/react.ts'
import { post } from '../../../../client/core/api/api.ts'
import { setPath } from '../../../../client/core/ui/format.ts'
import { Btn, Card, Row, Select, useField } from '../../../../client/core/ui/ui.ts'
import {
  imageGenSavedFlags,
  imageGenStartupFields,
} from '../../../../src/core/config/shape/imagegen.ts'
import { modelSettings } from '../shape.ts'
import { SchemaRows } from '../../../../client/tabs/system/SchemaRows.tsx'
import { PaintGallery } from './Gallery.tsx'
import {
  SchemaField,
  findMissingRequiredFields,
} from '../../../../client/tabs/system/schema-field.ts'

const SPONSOR_BASE = 'https://ntmd.cn/v1'

const SPONSOR_SITE = 'https://ntmd.cn'

function ImageGen({ st, draft, setDraft, toast, reload, go, triggerFieldSpotlight }) {
  const f = useField(draft, setDraft)
  const c = draft.imageGen
  const savedFlags = imageGenSavedFlags(c, st.config?.imageGen)
  const keyRow = (
    <SchemaRows
      fields={imageGenStartupFields}
      values={c}
      savedFlags={savedFlags}
      requiredLabel="启动时必填"
      render={(field) => (
        <SchemaField
          field={{
            ...field,
            key: 'imageGen.' + field.key,
            placeholder: '请输入生图服务的 API Key',
          }}
          value={c[field.key]}
          saved={savedFlags.apiKeySet}
          savedValue={st.config?.imageGen?.[field.key]}
          onChange={(value) =>
            setDraft((current) => setPath(current, 'imageGen.' + field.key, value))
          }
        />
      )}
    />
  )
  const [testing, setTesting] = useState('')
  const [results, setResults] = useState({})
  const snapshot = JSON.stringify(c)
  const current = useRef(snapshot)
  current.current = snapshot
  useEffect(() => {
    setResults({})
  }, [snapshot])
  const test = async (id) => {
    const key = id || 'primary'
    const version = snapshot
    setTesting(key)
    setResults((old) => ({
      ...old,
      [key]: { pending: true, message: '正在测试，生图可能需要几分钟…' },
    }))
    try {
      const r = await post('/image/test', { id, imageGen: c })
      const result =
        current.current !== version
          ? { ok: false, message: '测试期间配置已更改，请重新测试。' }
          : { ok: r.ok === true, message: r.message || (r.ok ? '生图成功' : '测试失败') }
      setResults((old) => ({ ...old, [key]: result }))
      toast(result.message, result.ok ? 'ok' : 'err')
    } finally {
      setTesting('')
    }
  }
  const testButton = (id) => {
    const key = id || 'primary'
    const r = results[key]
    return (
      <div className="ab-flex" style={{ gap: 8, marginTop: 6, flexWrap: 'wrap' }}>
        <Btn small disabled={Boolean(testing)} onClick={() => test(id)}>
          {testing === key ? '测试中…' : '测试生图'}
        </Btn>
        {r ? (
          <span
            className="ab-small"
            role="status"
            style={{
              color: r.pending ? 'var(--ab-warn)' : r.ok ? 'var(--ab-ok)' : 'var(--ab-err)',
              fontWeight: 600,
            }}
          >
            {r.pending ? r.message : (r.ok ? '✓ 测试成功：' : '✗ ') + r.message}
          </span>
        ) : null}
      </div>
    )
  }
  const fallbacks = Array.isArray(c.fallbacks) ? c.fallbacks : []
  const setFallbacks = (next) => setDraft(setPath(draft, 'imageGen.fallbacks', next))
  const setFallback = (i, k, value) =>
    setFallbacks(fallbacks.map((e, j) => (j === i ? { ...e, [k]: value } : e)))
  const moveFallback = (i, step) => {
    const next = fallbacks.slice()
    const j = i + step
    if (j < 0 || j >= next.length) return
    ;[next[i], next[j]] = [next[j], next[i]]
    setFallbacks(next)
  }
  const tab = c.provider
  const isCustom = tab === 'custom'
  const supported = tab === 'openai'
  return (
    <div className="ab-grid ab-imagegen-panel">
      <style>{styles}</style>
      <Card
        title="让ta画图"
        right={f.sw('imageGen.enabled', {
          onChange: (enabled) => {
            if (enabled) {
              const [missing] = findMissingRequiredFields(imageGenStartupFields, c, savedFlags)
              if (missing) {
                toast('请先填写生图服务的 API Key。', 'err')
                triggerFieldSpotlight?.(missing.key)
                return
              }
            }
            setDraft(setPath(draft, 'imageGen.enabled', enabled))
          },
        })}
        desc="填写 API Key 并启用生图插件后，选择模型即可测试生成效果。"
      >
        <Row label="接口格式">
          <Select
            value={tab}
            onChange={(provider) => {
              if (provider === 'custom') {
                go?.('local')
                return
              }
              setDraft(setPath(draft, 'imageGen.provider', provider))
            }}
            options={[
              { value: 'openai', label: 'OpenAI 格式' },
              { value: 'custom', label: '自定义接口' },
            ]}
          />
        </Row>
        {!supported && keyRow}
        {isCustom ? (
          <div className="ab-note ab-flex" style={{ gap: 10, flexWrap: 'wrap', marginBottom: 10 }}>
            <span>自定义生图接口统一通过「自定义服务」接入，无需在这里手工填写请求参数。</span>
            <Btn small kind="primary" onClick={() => go?.('local')}>
              前往自定义服务 →
            </Btn>
          </div>
        ) : !supported ? (
          <p className="ab-note">
            当前保存的服务类型已停止提供配置，请选择接口格式并核对地址与密钥。
          </p>
        ) : (
          <div>
            <Row label="服务地址" hint="一般以 /v1 结尾">
              <SchemaField
                field={{
                  key: 'baseUrl',
                  label: '服务地址',
                  type: 'string',
                  role: 'link',
                  default: SPONSOR_BASE,
                }}
                value={c.baseUrl}
                onChange={(value) => setDraft(setPath(draft, 'imageGen.baseUrl', value))}
              />
            </Row>
            {keyRow}
            <SchemaRows
              fields={modelSettings}
              render={(field) => (
                <SchemaField
                  field={field}
                  siblings={c}
                  value={c[field.key]}
                  onChange={(value) =>
                    setDraft((current) => setPath(current, 'imageGen.' + field.key, value))
                  }
                />
              )}
            />
          </div>
        )}
        <div className="ab-muted ab-small">
          测试会实际生成图片，可能消耗额度；使用当前页面配置，不自动切换或发送到聊天。
        </div>
        {supported && testButton('')}
        <Row
          label="生图失败自动切换"
          hint="接口出错时依次尝试备用服务，并发送提示词和参考图。下载图片失败时停止。"
        >
          {f.sw('imageGen.fallbackEnabled')}
        </Row>
        <div className="ab-parameter-heading">
          <b>备用接口与模型（从上到下为优先级）</b>
        </div>
        {fallbacks.map((e, i) => (
          <div key={e.id} className="ab-note" style={{ marginBottom: 8 }}>
            <div className="ab-parameter-pair">
              <b>{'备用 ' + (i + 1)}</b>
              <Btn small disabled={i === 0} onClick={() => moveFallback(i, -1)}>
                上移
              </Btn>
              <Btn small disabled={i === fallbacks.length - 1} onClick={() => moveFallback(i, 1)}>
                下移
              </Btn>
              <Btn small onClick={() => setFallbacks(fallbacks.filter((_, j) => j !== i))}>
                删除
              </Btn>
            </div>
            {e.provider !== 'openai' ? (
              <p className="ab-note">旧备用接口已停用，可删除并添加新的服务地址。</p>
            ) : (
              <Fragment>
                <Row label="服务地址">
                  <input
                    className="ab-input"
                    value={e.baseUrl || ''}
                    placeholder="https://example.com/v1"
                    onChange={(event) => setFallback(i, 'baseUrl', event.target.value)}
                  />
                </Row>
                <Row label="API Key">
                  <PasswordInput
                    className="ab-input"
                    aria-label="备用接口 API Key"
                    source={{ kind: 'image', row: e.id }}
                    saved={e.apiKeySet}
                    value={e.apiKey}
                    placeholder="API Key"
                    onValue={(v) => setFallback(i, 'apiKey', v)}
                  />
                </Row>
              </Fragment>
            )}
            <Row label="模型">
              <input
                className="ab-input"
                value={e.model || ''}
                placeholder="模型名称"
                onChange={(event) => setFallback(i, 'model', event.target.value)}
              />
            </Row>
            {testButton(e.id)}
          </div>
        ))}
        <Btn
          small
          onClick={() =>
            setFallbacks([
              ...fallbacks,
              { id: crypto.randomUUID(), provider: 'openai', baseUrl: '', apiKey: '', model: '' },
            ])
          }
        >
          ＋ 添加备用接口 / 模型
        </Btn>
        <Row
          label="默认构图"
          hint="聊天时可另选构图。请选择服务支持的尺寸，自定义接口需填写尺寸占位符。"
        >
          {f.select('imageGen.shape', [
            { value: 'her', label: '让ta选择', desc: '未指定时沿用图片尺寸' },
            { value: 'square', label: '方图 1:1（1024 × 1024）' },
            { value: 'portrait', label: '竖图 2:3（1024 × 1536）' },
            { value: 'landscape', label: '横图 3:2（1536 × 1024）' },
            { value: 'wide', label: '宽幅 16:9（1536 × 864）' },
          ])}
        </Row>
        {!c.shape || c.shape === 'her' ? (
          <Row
            label="图片尺寸"
            hint={
              isCustom
                ? '接口地址 / 参数里可以用 {size} 或 {width}/{height}'
                : '未指定构图时沿用这个尺寸'
            }
          >
            {f.select('imageGen.size', [
              { value: '1024x1024', label: '1024 × 1024', desc: '方图' },
              { value: '768x1024', label: '768 × 1024', desc: '竖图' },
              { value: '1024x768', label: '1024 × 768', desc: '横图' },
              { value: '512x512', label: '512 × 512', desc: '小图，更快' },
              { value: '2048x2048', label: '2K · 2048 × 2048', desc: '2K 方图' },
              { value: '4096x4096', label: '4K · 4096 × 4096', desc: '4K 方图' },
            ])}
          </Row>
        ) : null}
        <Row label="固定风格" hint="每次画都会加在描述前面">
          {f.text('imageGen.stylePrompt', { size: 'wide', placeholder: '例如：柔光、蓝白配色' })}
        </Row>
        <Row
          label="限制生图权限"
          hint="需要先在全局分级权限中勾选绘图。开启此限制后，还须是主人或在「会话限制」获授权的私聊对象。"
        >
          {f.sw('imageGen.ownerOnly')}
        </Row>
        <Row label="允许参考图改画" hint="默认开启，只接受当前聊天收到的图、引用图或图库文件名">
          {f.sw('imageGen.img2img')}
        </Row>
        {!isCustom ? (
          <Row
            label="允许按需生成 GIF"
            hint="接口需支持 GIF。明确说“动图”或“动起来”时才用，普通画图保持静态；默认生成约 1.6 秒短循环，可能更慢、更费额度。"
          >
            {f.sw('imageGen.allowGif', { title: '允许按需生成 GIF' })}
          </Row>
        ) : null}
        <Row
          label="让ta画完自己看一眼"
          hint="开着才把画好的图传给ta看（模型不支持看图时自动不传）；关掉就只回一句「画好了」，不传图"
        >
          {f.sw('imageGen.seeOwn')}
        </Row>
        {!c.enabled ? (
          <div className="ab-note" style={{ marginTop: 10 }}>
            填好接口信息后，启用生图插件，打开「让ta画图」并保存，即可在聊天中使用。
          </div>
        ) : null}
      </Card>
      <PaintGallery draft={draft} setDraft={setDraft} toast={toast} />
    </div>
  )
}

export { SPONSOR_BASE, SPONSOR_SITE, ImageGen }
