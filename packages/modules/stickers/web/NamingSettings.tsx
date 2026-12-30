import React, { useState } from '../../../../client/core/ui/react.ts'
import { Card, Row, Select, Switch } from '../../../../client/core/ui/ui.ts'
import { setPath } from '../../../../client/core/ui/format.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { defaultStickerFormat, independentTraits, stickerTraitKeys } from '../../../../src/core/config/sticker-naming.ts'

export function NamingSettings({ st, draft, setDraft }) {
  const [selected, select] = useState('')
  const cards = st.personas || []
  const current = st.config?.persona?.current || draft.persona?.current
  const card = cards.find(c => c.id === (selected || current)) || cards[0]
  if (!card) return null
  const rules = draft.stickers?.naming || {}
  const rule = rules[card.id] || {}
  const change = patch => setDraft(setPath(draft, 'stickers.naming', {
    ...rules, [card.id]: { ...rule, ...patch },
  }))
  const field = (key, label, placeholder, limit = 200) =>
    <FieldControl className="ab-input" aria-label={label} placeholder={placeholder} maxLength={limit}
      value={rule[key] ?? ''} onChange={e => change({ [key]: e.target.value })} />
  const format = rule.format || defaultStickerFormat
  const name = rule.name?.trim() || card.name
  const sample = format.replace(/\{(角色|动作|情绪)\}/g,
    (_, key) => key === '角色' ? name : key === '动作' ? '挥手' : '开心')
  return (
    <Card title="按人格命名表情" collapsible defaultOpen={false}>
      <Row label="选择人格" hint="只编辑命名规则，不切换当前人格。">
        <Select ariaLabel="选择命名人格" value={card.id} onChange={select}
          options={cards.map(c => ({ value: c.id, label: c.name + (current === c.id ? ' · 当前' : '') }))} />
      </Row>
      <Row label="启用角色命名" hint="收录时按当前人格整理新图。已有表情可在账号表情库多选后预览。">
        <Switch checked={!!rule.enabled} onChange={enabled => change({ enabled })} />
      </Row>
      {rule.enabled && <>
        <Row label="规范名" hint="留空沿用人格名称。">
          {field('name', '规范名', card.name, 12)}
        </Row>
        <Row label="别名" hint="多个别名用顿号分隔，可用于查找表情。">
          {field('aliases', '角色别名', '例如 小蓝、蓝蓝')}
        </Row>
        <Row label="关键外观特征" hint={<>
          同一角色至少两项独立特征吻合，且识别置信度达到 90% 才会命名。
          {!independentTraits(stickerTraitKeys(rule.traits)) &&
            <span className="sticker-warning">请用顿号分隔至少两项独立特征。</span>}
        </>}>
          {field('traits', '关键外观特征', '例如 蓝发、鲸尾、星形发夹')}
        </Row>
        <Row label="命名格式" hint={<>
          {'可用 {角色}、{动作} 和 {情绪}，名称最多 12 字。'}
          {format.includes('{角色}')
            ? <>示例「{[...sample].slice(0, 12).join('')}」</>
            : <span className="sticker-warning">{'请保留 {角色}，否则保存时将恢复默认格式。'}</span>}
        </>}>
          {field('format', '命名格式', defaultStickerFormat, 48)}
        </Row>
        <Row label="同时比对人设图" hint="将人格管理中第一张已勾选的参考图一并发给视觉模型。没有参考图或无法确认一致时保留原描述。">
          <Switch checked={!!rule.reference} onChange={reference => change({ reference })} />
        </Row>
        {!draft.stickers.caption && <p className="ab-small ab-muted">开启「收录时整理画面」后，新表情才会自动命名。</p>}
      </>}
    </Card>
  )
}
