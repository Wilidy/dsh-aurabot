import React, { useEffect, useState } from '../../core/ui/react.ts'
import { Btn, Card } from '../../core/ui/ui.ts'
import { post } from '../../core/api/api.ts'
import type { PluginFilterConfig } from '../../../src/core/module/filter.ts'
import styles from './plugin-filter.css'

export function PluginFilterCard({
  moduleId,
  value,
  onChange,
}: {
  moduleId?: string
  value?: PluginFilterConfig
  onChange: (next: PluginFilterConfig | undefined) => void
}) {
  const [prompt, setPrompt] = useState(value?.prompt || '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    setPrompt(value?.prompt || '')
    setError('')
  }, [moduleId, value?.prompt])

  const expression = typeof value?.expression === 'string' ? value.expression.trim() : ''
  const hasRule = Boolean(expression || value?.groups?.length)

  const generate = async () => {
    const text = prompt.trim()
    if (!text) {
      setError('请先描述希望放行或拦截的条件')
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await post('/panel/plugin-filter/generate', {
        prompt: text,
        ...(moduleId ? { moduleId } : {}),
      })
      if (!res?.ok || !res.expression) {
        setError(res?.message || '生成过滤规则失败')
        return
      }
      onChange({ prompt: text, expression: String(res.expression) })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const clear = () => {
    setPrompt('')
    setError('')
    onChange(undefined)
  }

  return (
    <Card
      title="过滤器设置"
      desc="描述哪些用户、群或频道可以使用此插件。生成并保存规则后生效，清空后恢复默认。过滤器不会授予额外权限。"
      right={
        hasRule ? (
          <Btn small kind="ghost" onClick={clear} disabled={busy}>
            清空
          </Btn>
        ) : null
      }
    >
      <style>{styles}</style>
      <div className="ab-filter-bar">
        <input
          type="text"
          className="ab-input ab-filter-input"
          placeholder="例如：群 123 能触发，群 234 不能触发，群 456 里的用户 A 不能触发，其他人都可以触发"
          value={prompt}
          disabled={busy}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !busy) {
              e.preventDefault()
              void generate()
            }
          }}
        />
        <Btn small kind="primary" onClick={generate} disabled={busy || !prompt.trim()}>
          {busy ? '生成中…' : '生成'}
        </Btn>
      </div>
      {error && <div className="ab-filter-error">{error}</div>}
      {expression && (
        <pre className="ab-filter-code">
          <code>{'if (' + expression + ')'}</code>
        </pre>
      )}
    </Card>
  )
}
