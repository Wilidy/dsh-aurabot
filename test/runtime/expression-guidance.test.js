import { test } from 'node:test'
import assert from 'node:assert/strict'
import { aurabotSystemPrompt, rulesText } from '../../src/persona/personas.ts'
import { normalize } from '../../src/core/config/index.ts'
import { parseReply } from '../../src/chat/reply/index.ts'

for (const kind of ['social', 'private', 'group-owner']) {
  test(`${kind}：表情语法不越过人格的场景和频率规则，也不撤销明确请求`, () => {
    const rules = rulesText(kind, normalize({ stickers: { limitTagged: true } }))
    assert.match(rules, /表情格式只说明如何发送，不代表建议使用/)
    assert.match(rules, /以当前人格的场景和频率要求为准/)
    assert.match(rules, /本轮明确索要或要求原样引用时按要求处理/)
    assert.doesNotMatch(rules, /<face\b/)
    assert.doesNotMatch(aurabotSystemPrompt() + rules, /<sticker\b|list_stickers|sticker_detail|send_sticker/)
    assert.doesNotMatch(rules, /<sticker name=/)
    assert.match(rules, /read_forward/)
    assert.doesNotMatch(rules, /<face:(斜眼笑|偷笑|吃瓜|捂脸)>|标签可以是|想发表情包，写/)
  })
}

test('关闭的表情能力仍不向模型教授发送标签', () => {
  const cfg = normalize({ stickers: { enabled: false, faces: false } })
  assert.doesNotMatch(rulesText('social', cfg), /<face\b|<sticker\b/)
  assert.doesNotMatch(
    rulesText('social', normalize({}), { off: new Set(['stickers']) }),
    /<sticker\b/,
  )
})

test('普通 emoji 和图片表情包可以发送', () => {
  assert.deepEqual(parseReply('收到🙂').items, [{ kind: 'text', value: '收到🙂' }])
  assert.ok(parseReply('<sticker:开心>').items.some((item) => item.kind === 'sticker'))
})
