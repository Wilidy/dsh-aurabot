import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { clientBundleText } from '../helpers/client-bundle.js'
import { readClientFile, readClientSource } from '../helpers/client-source.js'

const bundle = clientBundleText()
const source = readClientSource()
const chat = source.match(/function RoomReplySettings\([\s\S]*?\n\}/)?.[0] || ''

test('权限管理集中展示准入、等级、分级矩阵和授权诊断', () => {
  const access = readClientFile('tabs/access/Panel.tsx')
  assert.match(access, /白名单/)
  assert.match(access, /拦截名单/)
  assert.match(access, /用户等级/)
  assert.match(access, /分级矩阵/)
  assert.match(access, /授权与诊断/)
  assert.doesNotMatch(access, /value: 'groups'/)
})

test('单会话行为收进适配器，独立会话从会话目录选择', () => {
  assert.doesNotMatch(source, /群聊通用设置|查看聊天配置/)
  assert.match(source, /单个会话/)
  assert.match(chat, /useConversations\(platform, botId\)/)
  assert.match(chat, /删除独立配置/)
  assert.match(chat, /选择群聊、频道或私聊/)
})

test('运行时客户端不包含已移除的旧群聊设置面板', () => {
  assert.equal(bundle.includes('直接编辑群白名单'), false)
  assert.equal(bundle.includes('旧版群聊设置'), false)
  assert.doesNotMatch(source, /function Group\(/)
  assert.match(source, /function RoomReplySettings\(/)
})

test('完整备份操作文案说明快照及 ZIP 导出的执行顺序', () => {
  const backupPanel = readClientFile('tabs/system/backup/Panel.tsx')
  const backupRoutes = readFileSync(
    new URL('../../packages/app/panel/system/backups.ts', import.meta.url),
    'utf8',
  )
  assert.match(backupPanel, /立即完成备份/)
  assert.match(backupPanel, /打开备份文件夹/)
  assert.match(backupPanel, /先创建目录快照，再自动打包迁移 ZIP/)
  assert.doesNotMatch(backupPanel + '\n' + readClientFile('tabs/system/backup/RemoteBackup.tsx'), /立即完整备份/)
  const snapshotRoute = backupRoutes.indexOf("'/backup/create'")
  const zipStart = backupRoutes.indexOf('startZip()', snapshotRoute)
  assert.ok(snapshotRoute >= 0)
  assert.ok(backupRoutes.indexOf('createFullSnapshot', snapshotRoute) > snapshotRoute)
  assert.ok(zipStart > snapshotRoute)
})
