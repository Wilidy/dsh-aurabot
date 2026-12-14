import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expandMentions, hasMention } from '../../packages/modules/chat/format/mentions.ts'

const members = [
  { user: { id: '10001', name: 'zyb' }, nick: '张小明（摸鱼仔）' },
  { user: { id: '10002', name: '小饭团' }, nick: '' },
  { user: { id: '10003', name: 'a' }, nick: '小王' },
  { user: { id: '10004', name: 'b' }, nick: '小王' },
]
const text = (t) => [{ type: 'text', attrs: { content: t } }]

test('显式提及保留平台用户 ID 自带的 @ 和域名', () => {
  const id = '@alice:engineering.example.org'
  assert.deepEqual(expandMentions(text('<at:' + id + '>'), [{ user: { id } }]), [
    { type: 'at', attrs: { id } },
  ])
})

test('纯文本提及、全角符号、数字和邮箱都不查成员、不触发提醒', () => {
  const missed = []
  for (const value of ['@张小明 刚爬完楼', '嘿@小饭团别跑', '＠小饭团', '@10001', 'a@zyb.com']) {
    assert.equal(hasMention(value), false)
    assert.deepEqual(expandMentions(text(value), members, missed), text(value))
  }
  assert.deepEqual(missed, [])
})

test('<at:QQ号> 和 <at:名字> 都行；数字号直接信任，重名/不认识的名字原样留成文字', () => {
  assert.deepEqual(expandMentions(text('<at:10002> 在吗'), members)[0], {
    type: 'at',
    attrs: { id: '10002' },
  })
  assert.deepEqual(expandMentions(text('<at:小饭团>'), members), [
    { type: 'at', attrs: { id: '10002' } },
  ])
  assert.deepEqual(
    expandMentions(text('<at:99999> 在吗'), members),
    [
      { type: 'at', attrs: { id: '99999' } },
      { type: 'text', attrs: { content: ' 在吗' } },
    ],
    '数字 QQ 直接信任：群成员列表拉不到/不全时也不能降级成文字（#77）',
  )
  assert.deepEqual(
    expandMentions(text('<at:小王> 在吗'), members),
    text('@小王 在吗'),
    '两个小王，不猜',
  )
  assert.deepEqual(expandMentions(text('<at:路人甲> 在吗'), members), text('@路人甲 在吗'))
})

test('别的段（表情、引用）原样保留；没有 @ 就不用拉群成员', () => {
  const segs = [
    { type: 'quote', attrs: { id: '1' } },
    ...text('<at:小饭团> '),
    { type: 'face', attrs: { id: '178' } },
  ]
  assert.deepEqual(expandMentions(segs, members), [
    { type: 'quote', attrs: { id: '1' } },
    { type: 'at', attrs: { id: '10002' } },
    { type: 'text', attrs: { content: ' ' } },
    { type: 'face', attrs: { id: '178' } },
  ])
  assert.equal(hasMention('普通的话'), false)
  assert.equal(hasMention('<at:1>'), true)
})

test('没对上的 @ 记下来（让发消息的工具如实告诉她）', () => {
  const missed = []
  expandMentions(text('<at:张小明> 别闷着 <at:99999> @小饭团'), members.slice(1), missed)
  assert.deepEqual(missed, ['张小明'], '数字 QQ 直接信任，不再记进没对上的列表（#77）')
})

test('显式提及和纯文本昵称混排时只解析标签，不改动相邻文字', () => {
  assert.deepEqual(expandMentions(text('@张小明 <at:张小明>，<at:小饭团>在吗'), members), [
    ...text('@张小明 '),
    { type: 'at', attrs: { id: '10001' } },
    ...text('，'),
    { type: 'at', attrs: { id: '10002' } },
    ...text('在吗'),
  ])
})
