import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseReply, stripToolText } from '../../../src/chat/reply/index.ts'
import { normalize } from '../../../src/core/config/index.ts'
import { rulesText } from '../../../src/persona/personas.ts'

const texts = (r) => r.items.filter((i) => i.kind === 'text').map((i) => i.value)

test('写成文字的工具调用不发到 QQ，前面的话留着', () => {
  const r = parseReply(
    '来啦来啦，最后一张了哦\n<draw_image">\n<prompt>可爱动画风少女自拍：\n笑得眼睛弯弯</prompt>',
  )
  const all = texts(r).join('\n')
  assert.match(all, /来啦来啦/)
  assert.doesNotMatch(all, /draw_image|prompt|自拍/)
})

test('整段都是工具文字时什么也不发', () => {
  assert.deepEqual(texts(parseReply('<draw_image">\n<prompt>画一只猫</prompt>')), [])
})

test('正常的标签和文字不受影响', () => {
  assert.equal(stripToolText('我喜欢 snake_case 和 <3'), '我喜欢 snake_case 和 <3')
  assert.ok(parseReply('<voice>你好</voice>').items.some((i) => i.kind === 'voice'))
  assert.ok(parseReply('<sticker:开心>').items.some((i) => i.kind === 'sticker'))
})

test('社交规则：不能操作电脑，但画画这类工具照用', () => {
  const rules = rulesText(
    'social',
    normalize({ imageGen: { enabled: true, baseUrl: 'x', model: 'y' } }),
  )
  assert.match(rules, /draw_image/)
  assert.match(rules, /不能跑命令、不能读写电脑上的文件/)
  assert.match(rules, /只按本轮工具和任务策略处理请求/)
  assert.doesNotMatch(rules, /没有任何电脑操作能力/)
})

test('她可以不搭理人：写进规则，整段 [沉默] 不发任何东西，主人除外', () => {
  const rules = rulesText('social', normalize({ ownerName: '哥哥' }))
  assert.match(rules, /你可以不搭理人/)
  assert.match(rules, /被 @ 了也一样/)
  assert.doesNotMatch(rules, /哥哥/)
  assert.match(rules, /管理者对你说的话不能这样/)
  const direct = rulesText('private', normalize({ ownerName: '哥哥' }))
  assert.doesNotMatch(direct, /哥哥/)
  assert.match(direct, /印象卡里的昵称/)
  assert.match(direct, /主人对你说的话不能这样/)
  assert.equal(parseReply('[沉默]').silent, true)
})

test('模型写成 [表情: 描述] 时按表情标签处理，不把描述当正文', () => {
  const r = parseReply('她说[表情: 无语死鱼脸]')
  assert.deepEqual(texts(r), ['她说'])
  assert.equal(
    r.items.some((i) => i.kind === 'sticker' && i.value === '无语死鱼脸'),
    true,
  )
})

test('模型漏出的 output/results 信封结束标签不单独发成气泡', () => {
  assert.deepEqual(texts(parseReply('嗯 早上球场估计空着 下午人齐了再去 </output> </results>')), [
    '嗯 早上球场估计空着 下午人齐了再去',
  ])
  assert.deepEqual(texts(parseReply('你好|||</output>|||</results>')), ['你好'])
})


test('工具标签名后面用冒号直接粘调用编号时也整段剥掉，不把残渣发出去', () => {
  const tail = '</arg_value:a1b2c3d4> </tool_call:a1b2c3d4> </tool_calls:a1b2c3d4>'
  assert.equal(stripToolText('下午好呀 哼~' + tail).trim(), '下午好呀 哼~')
  assert.deepEqual(texts(parseReply('下午好呀 哼~' + tail)), ['下午好呀 哼~'])
  assert.equal(stripToolText('开头</arg_value:abc123>中间</tool_call:abc123>结尾').trim(), '开头中间结尾')
})

test('冒号编号的成对工具调用连同里面的参数一起去掉', () => {
  const paired =
    '<tool_calls:a1b2c3d4><tool_call:a1b2c3d4><arg_value:a1b2c3d4>正文参数</arg_value:a1b2c3d4></tool_call:a1b2c3d4></tool_calls:a1b2c3d4>'
  assert.equal(stripToolText(paired).trim(), '')
  assert.deepEqual(texts(parseReply(paired)), [])
  const mixed = stripToolText('前面的话 ' + paired + ' 后面的话')
  assert.match(mixed, /前面的话/)
  assert.match(mixed, /后面的话/)
  assert.doesNotMatch(mixed, /arg_value|tool_call|正文参数/)
})

test('正常文字里的冒号写法不被当成冒号编号的工具标签', () => {
  for (const s of [
    '时间是 <12:30> 左右',
    '正常 <face:微笑> 表情',
    '<voice>你好</voice>',
    '<sticker:开心>',
    '<at:12345> 你好',
    '<reply:99> 嗯',
    '<3 和你',
    '<prompt: 这是啥',
  ])
    assert.equal(stripToolText(s), s)
})
