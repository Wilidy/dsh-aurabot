import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readClientFile, readClientSource } from '../helpers/client-source.js'

const access = readClientFile('tabs/access/Panel.tsx')

test('权限管理集中展示准入、等级、分级矩阵和授权诊断', () => {
  assert.match(access, /白名单/)
  assert.match(access, /拦截名单/)
  assert.match(access, /用户等级/)
  assert.match(access, /分级矩阵/)
  assert.match(access, /授权与诊断/)
  assert.doesNotMatch(access, /value: 'groups'/)
})

test('按群响应模式旧面板不再重复出现在会话限制中', () => {
  assert.doesNotMatch(access, /群消息设置/)
  assert.doesNotMatch(access, /旧版群聊设置/)
  assert.match(readClientSource(), /群聊通用设置/)
})
