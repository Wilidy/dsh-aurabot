import React from './react.ts'
import { Row, Select } from './ui.ts'

export function PersonaChoice({ cards, value, onChange, inherit = '跟随上级或全局默认人格',
  label = '使用人格', hint = '', ariaLabel = '使用人格' }) {
  const options = (cards || []).map(card => ({ value: card.id, label: card.label || card.name || card.id }))
  if (value && !options.some(option => option.value === value))
    options.push({ value, label: '已失效 · ' + value })
  return <Row label={label} hint={hint}>
    <Select ariaLabel={ariaLabel} value={value || ''}
      options={[{ value: '', label: inherit }, ...options]}
      onChange={onChange} />
  </Row>
}
