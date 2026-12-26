import React from '../../../../client/core/ui/react.ts'
import { AreaControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { useState, useEffect } from '../../../../client/core/ui/react.ts'
import { usePersonApi } from './person-api.ts'
import { usePageEdit } from '../../../../client/core/ui/page-edits.ts'

function useMemoryText(label, route, key, saved, text, setText, post, onSaved) {
  usePageEdit(text !== saved, {
    label,
    discard: () => setText(saved),
    async save() {
      const result = await post(route, { key, list: text.split('\n') })
      if (!result.ok) throw Error(result.message || '记忆保存失败')
      await onSaved()
      return true
    },
  })
}

function StyleEditor({ k, label, list, toast, onSaved }) {
  const { post } = usePersonApi()
  const [text, setText] = useState(list.join('\n'))
  useEffect(() => setText(list.join('\n')), [list.join('\n')])
  useMemoryText(label, '/style/save', k, list.join('\n'), text, setText, post, onSaved)
  return (
    <div style={{ marginTop: 8 }}>
      <div className="ab-flex" style={{ marginBottom: 4 }}>
        <span className="ab-small" style={{ color: 'var(--ab-sub)' }}>
          {label}
        </span>
      </div>
      <AreaControl
        className="ab-textarea"
        style={{ minHeight: 50, fontFamily: 'inherit' }}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="一行一条，例如：消息很短，常一句话分几条发"
      />
    </div>
  )
}

function InsightCard({ p, toast, onSaved, style }) {
  const { post } = usePersonApi()
  const saved = p.list.map((x) => x.text).join('\n')
  const [text, setText] = useState(saved)
  useEffect(() => setText(saved), [saved])
  useMemoryText('相处经验', '/insights/save', p.key, saved, text, setText, post, onSaved)
  return (
    <div>
      <div className="ab-flex" style={{ marginBottom: 6 }}>
        <span className="ab-small" style={{ color: 'var(--ab-sub)' }}>
          {'相处经验 ' + p.list.length + ' 条'}
        </span>
      </div>
      <AreaControl
        className="ab-textarea"
        style={{ minHeight: 70, fontFamily: 'inherit' }}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder="一行一条经验"
      />
      <StyleEditor
        k={p.key}
        label="学到的说话习惯"
        list={style || []}
        toast={toast}
        onSaved={onSaved}
      />
    </div>
  )
}

export { StyleEditor, InsightCard }
