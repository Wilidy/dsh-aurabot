import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { normalize } from '../../src/core/config/index.ts'
import { readClientSource } from '../helpers/client-source.js'

const client = readClientSource()
const host = readFileSync(new URL('../../packages/app/environment.ts', import.meta.url), 'utf8')
const config = ['index.ts', 'shape/defaults.ts', 'state/normalize.ts']
  .map((f) => readFileSync(new URL('../../src/core/config/' + f, import.meta.url), 'utf8'))
  .join('\n')

test('安全防护页接上了页签、组件、搜索和 SSRF 模式配置', () => {
  assert.ok(client.includes("{ id: 'security', label: '安全防护' }"), '缺安全防护页签')
  assert.ok(
    client.includes("tabs: ['connect', 'character', 'access', 'security', 'backup']"),
    '安全防护要注册在系统组',
  )
  assert.ok(client.includes('security: Security'), '组件表缺 security → Security')
  assert.match(client, /function Security\(\{ st, draft, setDraft, outboundSettings \}\)/, '缺少集成输出审查的 Security 组件')
  assert.ok(client.includes("security: '安全 防护 ssrf 内网 图片"), '搜索索引缺安全防护关键词')
  assert.ok(client.includes("security: ['security', 'update']"), '安全防护页的未保存改动没接上')

  assert.match(config, /security:\s*\{[^}]*ssrfMode:\s*'loose'/, '缺 ssrfMode 默认值')
  assert.ok(
    config.includes("c.security.ssrfMode = c.security.ssrfMode === 'loose' ? 'loose' : 'strict'"),
    '缺 ssrfMode 归一化',
  )
  assert.ok(host.includes('setSsrpMode('), 'host 没把 ssrfMode 注入 net.js')
})

test('危险命令确认放在安全防护页，不能藏在聊天页', () => {
  const group = readFileSync(
    new URL('../../packages/modules/chat/web/Panel.tsx', import.meta.url),
    'utf8',
  )
  const security = readFileSync(
    new URL('../../client/tabs/system/security/Panel.tsx', import.meta.url),
    'utf8',
  )
  assert.ok(security.includes('security.dangerConfirm'), '安全防护页缺危险命令确认')
  assert.ok(!group.includes('security.dangerConfirm'), '聊天页不该再出现危险命令确认')
})

test('危险命令确认默认开启，显式关闭仍然生效', () => {
  assert.equal(normalize({}).security.dangerConfirm, true, '新配置应该默认开启')
  assert.equal(
    normalize({ security: { dangerConfirm: false } }).security.dangerConfirm,
    false,
    '显式关掉不能被改成开',
  )
})
