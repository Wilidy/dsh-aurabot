import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'
import { isSilence } from '../../src/chat/reply/format/sanitize.ts'
import { parseReply } from '../../src/chat/reply/format/parse.ts'
import { parse as parseSatori } from '../../src/core/message/element/parse.ts'
import { parseAffinityTags, stripAffinityTags } from '../../src/chat/reply/format/affinity-tag.ts'
import {
  DEFAULT_AFFINITY,
  applyAffinityDelta,
  affinityLabel,
  asymptoticFactor,
} from '../../packages/modules/memory/engine/affinity.ts'
import {
  renderPersonCardMarkdown,
  syncPersonCard,
  removePersonCard,
  personCardPath,
} from '../../packages/modules/memory/engine/person-cards.ts'
import { promptMessage, textElements } from '../../packages/modules/chat/format/prompt-message.ts'
import {
  WORKSPACE_TITLE,
  workspaceDirOf,
  toolWorkspaceDirOf,
} from '../../src/core/config/workspace.ts'
import { archiveMappedSessions, recordHarnessSession } from '../../packages/modules/chat/session/ownership.ts'
import { createMemoryStore } from '../helpers/memory-engine.js'
import { normalize } from '../../src/core/config/index.ts'
import { DEFAULT_GROUP_POLICY } from '../../src/chat/policy/rules/group.ts'

test('#93: 标点单字符消息不被误判为沉默，<message>？</message> 正常解析，支持 no-xxx 属性', () => {
  assert.equal(isSilence('？'), false)
  assert.equal(isSilence('?'), false)
  assert.equal(isSilence('...'), false)
  assert.equal(isSilence('！'), false)
  assert.equal(isSilence('[沉默]'), true)
  assert.equal(isSilence('   '), true)

  const cn = parseReply('<message>？</message>')
  assert.equal(cn.silent, false)
  assert.deepEqual(cn.items, [{ kind: 'text', value: '？' }])

  const en = parseReply('<message>? </message>')
  assert.equal(en.silent, false)
  assert.deepEqual(en.items, [{ kind: 'text', value: '?' }])

  const elements = parseSatori('<img src="https://example.com/a.png" no-cache muted/>')
  assert.equal(elements.length, 1)
  assert.equal(elements[0].type, 'image')
  assert.equal(elements[0].attrs.cache, false)
  assert.equal(elements[0].attrs.muted, true)
})

test('#92 & #93: <affinity> 标签提取与外发剥离（忽略代码块），好感度逼近曲线与区间标签', () => {
  assert.equal(DEFAULT_AFFINITY, 60)
  assert.equal(affinityLabel(95), '挚爱')
  assert.equal(affinityLabel(60), '友善')
  assert.equal(affinityLabel(-5), '反感')
  assert.equal(affinityLabel(-95), '极度排斥')

  assert.equal(asymptoticFactor(60), 1)
  assert.ok(asymptoticFactor(80) < 1 && asymptoticFactor(80) > 0.25)
  assert.ok(asymptoticFactor(95) < 0.1)

  const mid = applyAffinityDelta(60, 5)
  assert.equal(mid.to, 65)
  assert.equal(mid.delta, 5)

  const high = applyAffinityDelta(92, 10)
  assert.ok(high.to > 92 && high.to < 94.5, `90~100 区间应极难逼近，实际 ${high.to}`)

  const low = applyAffinityDelta(-92, -10)
  assert.ok(low.to < -92 && low.to > -94.5, `-100~-90 区间应极难逼近，实际 ${low.to}`)

  const back = applyAffinityDelta(95, -5)
  assert.equal(back.to, 90)

  const raw =
    '<message>谢谢你帮我修好了！</message>\n<affinity userId="guest-lily" delta="+4" reason="帮忙解决难题" />'
  const tags = parseAffinityTags(raw)
  assert.deepEqual(tags, [{ userId: 'guest-lily', delta: 4, reason: '帮忙解决难题' }])
  assert.doesNotMatch(stripAffinityTags(raw), /<affinity/)

  const withCode =
    '```\n<affinity userId="x" delta="+3" reason="示例" />\n```\n<message>好呀</message>'
  assert.deepEqual(parseAffinityTags(withCode), [])
  assert.match(stripAffinityTags(withCode), /<affinity/)

  const parsed = parseReply(raw)
  assert.deepEqual(parsed.items, [{ kind: 'text', value: '谢谢你帮我修好了！' }])
})

test('#92: 入站 <message> 携带用户身份、称呼、权限等级与好感度元数据', () => {
  const line = promptMessage(
    {
      mid: 'in-1',
      uid: 'guest-lily',
      nick: 'Lily',
      alias: '小莉',
      role: 'guest',
      authority: 1,
      affinity: '72(熟识)',
      time: Date.UTC(2026, 11, 8, 10, 30),
    },
    textElements('你好呀'),
  )
  assert.match(line, /id="in-1"/)
  assert.match(line, /userId="guest-lily"/)
  assert.match(line, /userName="Lily"/)
  assert.match(line, /alias="小莉"/)
  assert.match(line, /role="guest"/)
  assert.match(line, /authority="1"/)
  assert.match(line, /affinity="72\(熟识\)"/)
  assert.match(line, />你好呀<\/message>$/)
})

test('#94: 人物卡 Markdown 同步、好感度事件持久化、删除清理与 consolidate 预热 chatlog', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-accept-94-'))
  t.after(() => cleanupDir(dir))
  const cardsDir = join(dir, 'person-cards', 'qq__bot1')

  const cfg = normalize({ enabled: true, owners: [{ platform: 'qq', userId: '10001' }] })
  let ensured = 0
  const mem = createMemoryStore({
    directory: join(dir, 'memory'),
    cardsDir,
    getConfig: () => cfg,
    hub: {
      async ensureChatLog() {
        ensured++
      },
      chatLogDays: () => [],
      readChatLog: () => [],
      clearChatLogDay: () => {},
      runSystemTurn: async () => '',
    },
    log: { info() {}, warn() {}, error() {}, debug() {} },
  })

  assert.equal(mem.affinityOf('20002').score, 60)
  const res = mem.nudgeAffinity('20002', 5, '请喝奶茶', 'private:20002#qq/bot1')
  assert.equal(res.ok, true)
  assert.equal(res.to, 65)
  assert.equal(mem.affinityOf('20002').events.length, 1)

  const cardFile = personCardPath(cardsDir, '20002')
  assert.equal(existsSync(cardFile), true, '好感度变动后应自动写入人物卡 Markdown')
  const md = readFileSync(cardFile, 'utf8')
  assert.match(md, /affinity: 65/)
  assert.match(md, /请喝奶茶/)
  assert.match(md, /60 → 65/)

  await mem.deletePerson('20002')
  assert.equal(existsSync(cardFile), false, '删除人物后应清理对应 Markdown 人物卡')

  const cons = await mem.consolidate({ includeToday: true })
  assert.equal(ensured, 1, '手动整理记忆前应先预热 chatlog 索引')
  assert.equal(cons.ok, true)
  assert.match(cons.message || '', /没有新的未整理聊天记录/)

  const sample = renderPersonCardMarkdown({
    id: 'u1',
    name: '小明',
    affinity: -20,
    affinityEvents: [],
  })
  assert.match(sample, /affinity: -20/)
  assert.match(sample, /反感/)
  syncPersonCard(cardsDir, 'u1', { id: 'u1', name: '小明' })
  assert.equal(removePersonCard(cardsDir, 'u1'), true)
})

test('#91 & #95: 重置仅归档已登记的会话，不影响同名或同目录的其他会话', async () => {
  assert.equal(WORKSPACE_TITLE, 'aurabot')

  const cfgA = { workspaceDir: join(tmpdir(), 'ws-a') }
  const cfgB = { workspaceDir: join(tmpdir(), 'ws-b') }
  assert.notEqual(workspaceDirOf(cfgA), toolWorkspaceDirOf(cfgA))
  assert.notEqual(toolWorkspaceDirOf(cfgA), toolWorkspaceDirOf(cfgB))

  const archived = []
  const registry = {
    archivedSessionIds: ['s2'],
    list() {
      return [
        { id: 'w1', title: 'aurabot', path: workspaceDirOf(cfgA), sessionIds: ['s1', 's2', 'user-session'] },
        { id: 'w2', title: 'aurabot-tool', path: toolWorkspaceDirOf(cfgA), sessionIds: ['s3'] },
        { id: 'w3', title: 'Aurabot', path: join(tmpdir(), 'legacy'), sessionIds: ['s4'] },
        {
          id: 'w4',
          title: 'other-project',
          path: join(tmpdir(), 'other'),
          sessionIds: ['s-other'],
        },
      ]
    },
    async archiveSession(sid) {
      archived.push(sid)
      this.archivedSessionIds.push(sid)
    },
  }

  const tempRoot = mkdtempSync(join(tmpdir(), 'aurabot-accept-91-'))
  const prevDataDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = tempRoot
  try {
    for (const id of ['s1', 's2', 's3']) recordHarnessSession(id)
    await archiveMappedSessions(registry)
  } finally {
    if (prevDataDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = prevDataDir
    cleanupDir(tempRoot)
  }
  assert.deepEqual(archived.sort(), ['s1', 's3'])
})

test('#96: 群聊默认策略参数已适度调高活跃度', () => {
  assert.equal(DEFAULT_GROUP_POLICY.interjectChance, 0.22)
  assert.equal(DEFAULT_GROUP_POLICY.cooldownSec, 60)
  assert.equal(DEFAULT_GROUP_POLICY.maxPerHour, 10)
  assert.equal(DEFAULT_GROUP_POLICY.minRecentMessages, 2)
  assert.equal(DEFAULT_GROUP_POLICY.activeWindowSec, 300)
})
