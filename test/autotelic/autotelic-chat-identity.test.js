import { observationWindows, ticketEvidence } from '../../packages/modules/autotelic/impl/observe/evidence.ts'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, appendFileSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createObserve,
  createChatCollector,
} from '../../packages/modules/autotelic/impl/observe/index.ts'
import { cleanupDir } from '../helpers/cleanup.js'

const read = (p) => readFileSync(new URL(p, import.meta.url), 'utf8')

test('core 暴露 identity.owner()，否则采集器会静默零采集', () => {
  const host = read('../../packages/app/app-plugins.ts')
  const a = host.indexOf('const core = {')
  const b = host.indexOf('mods = createModules', a)
  assert.ok(a > 0 && b > a, '应能定位 core 定义')
  assert.match(
    host.slice(a, b),
    /identity\s*:\s*\{[^}]*owner\s*:/,
    'core 必须暴露 identity.owner()',
  )
  assert.match(
    read('../../packages/modules/autotelic/index.ts'),
    /owner:\s*\(\)\s*=>\s*ctx\.chat\.owner\(\)/,
  )
})

test('identity 有效时，主人私聊流水进观察层', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'autotelic-identity-'))
  t.after(() => cleanupDir(dir))
  const now = Date.now()
  const ownerQQ = '1240819805'
  const rows = [
    {
      t: now - 6000,
      chatId: 'group:100#sandbox/one',
      who: '测试',
      uid: '10001',
      text: '给我记住这次沙盒测试，观察层不该记录它',
    },
    {
      t: now - 5500,
      chatId: 'private:' + ownerQQ + '#sandbox/one',
      who: '主人',
      uid: ownerQQ,
      text: '沙盒里和主人的对话也不能被观察',
    },
    {
      t: now - 5000,
      chatId: 'private:999999#qq/adapter-onebot',
      who: '陌生人',
      uid: '999999',
      text: '别人的私聊不该进观察',
    },
    {
      t: now - 4000,
      chatId: `private:${ownerQQ}#qq/adapter-onebot`,
      who: 'bot',
      text: '这是我自己的回复，不该进观察',
    },
    {
      t: now - 3000,
      chatId: `private:${ownerQQ}#qq/adapter-onebot`,
      who: '主人',
      uid: ownerQQ,
      text: '今天去吃了火锅，很好吃，下次带你去',
    },
    {
      t: now - 2000,
      chatId: `private:${ownerQQ}#qq/adapter-onebot`,
      who: '主人',
      uid: ownerQQ,
      text: '帮我查一下明天的天气，为什么下雨',
    },
  ]
  const hub = { chatLogDays: () => ['2026-11-23'], chatLogOf: () => rows }
  const observe = createObserve({
    file: join(dir, 'observations.jsonl'),
    hooks: { write: (f, s) => appendFileSync(f, s, 'utf8'), schedule: () => () => {} },
  })
  const r = createChatCollector({
    hub,
    identity: { owner: () => ownerQQ },
    observe,
    now: () => now,
  }).collect()
  assert.equal(r.written, 2)
  const chat = observe.list({ source: 'chat' })
  assert.equal(chat.length, 2)
  assert.ok(chat.every((x) => x.source === 'chat'))
  assert.ok(chat.some((x) => x.text.includes('火锅')))
})

test('观察窗按来源分配额，情绪打点挤不掉聊天', () => {
  const mod = read('../../packages/modules/autotelic/index.ts')
  assert.doesNotMatch(mod, /observe\.list\(\{\s*since,\s*limit:\s*120\s*\}\)/)
  assert.match(mod, /limit:\s*100000/)
  const chat = (id, room) => ({ id, source: 'chat', chatId: room, scopeId: room, text: id, ts: Number(id) })
  const a = 'group:1#qq/a', b = 'group:2#qq/a'
  const rows = [
    chat('1', a), chat('2', b), chat('3', a), chat('4', b), chat('5', ''),
    { ...chat('6', a), scopeId: '旧方案' },
    ...Array.from({ length: 100 }, (_, i) => ({ id: 'm' + i, source: 'emotion', ts: i, text: '心情' })),
  ]
  const windows = observationWindows(rows, room => room)
  assert.equal(windows.length, 3)
  const selected = windows.find(w => w.room === a)
  assert.deepEqual(selected.rows.map(r => r.id), ['1', '3'])
  assert.equal(ticketEvidence(selected, ['1', '2']), undefined, '不可跨群拼接观察')
  assert.deepEqual(ticketEvidence(selected, ['1', '3']).rows.map(r => r.text), ['1', '3'])
  assert.equal(windows.find(w => !w.room).rows.length, 40)
  assert.match(mod, /lastEmoKey/, '情绪桥只在 top 变化时打点')
})

test('schedule 透出真实 outcome，status 返回 running', () => {
  assert.match(read('../../packages/modules/autotelic/impl/plan/schedule.ts'), /result\.outcome/)
  assert.match(
    read('../../packages/modules/autotelic/routes.ts'),
    /running:\s*!!schedule\.view\(\)\.inFlight/,
  )
})

test('窗口条目超过旧去重上限时，第二轮不重复写', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'autotelic-dedup-'))
  t.after(() => cleanupDir(dir))
  const now = Date.now()
  const ownerQQ = '1240819805'

  const rows = Array.from({ length: 3000 }, (_, i) => ({
    t: now - 3000 + i,
    chatId: `group:${7000 + (i % 5)}#qq/adapter-onebot`,
    who: `u${i % 50}`,
    uid: String(i % 50),
    text: `第 ${i} 条群聊内容`,
  }))
  const hub = { chatLogDays: () => ['2026-11-23'], chatLogOf: () => rows }
  const observe = createObserve({
    file: join(dir, 'observations.jsonl'),
    hooks: { write: (f, s) => appendFileSync(f, s, 'utf8'), schedule: () => () => {} },
  })
  const collector = createChatCollector({
    hub,
    identity: { owner: () => ownerQQ },
    observe,
    now: () => now,
  })
  assert.equal(collector.collect().written, 3000)
  assert.equal(collector.collect().written, 0, '第二轮不该重复写')
  assert.equal(collector.collect().written, 0, '第三轮也不该')
})
