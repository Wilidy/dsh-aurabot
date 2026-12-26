import { registerRecallTests } from './memory-assoc-recall.cases.js'
import { registerVisibilityTests } from './memory-assoc-visibility.cases.js'
import { tempV2Dir } from '../../helpers/v2-data.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../../../src/core/config/index.ts'
import { createMemoryStore } from '../../helpers/memory-engine.js'
import { readMemoryState, writeMemoryState } from '../../helpers/memory-state.js'
import { cleanupDir } from '../../helpers/cleanup.js'

const OWNER = '10000001'
const GUEST = '30000001'
const STRANGER = '30000002'
const DAY = 86400_000
const log = { info() {}, warn() {}, debug() {} }

const vectorOf = (text) => {
  const t = String(text || '')
  if (/睡|熬夜|失眠|焦虑|考试|累/.test(t)) return [1, 0, 0]
  if (/吃|饭|辣|火锅|食欲/.test(t)) return [0, 1, 0]
  return [0, 0, 1]
}

function setup(t, options = {}) {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-assoc-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    ownerName: '主人',
    model: { provider: 'p', model: 'm' },
    memory: {
      dailyConsolidate: false,
      keepChatlogDays: -1,
      vector: { enabled: true, mode: 'local' },
      ...options.memory,
    },
  })
  const hub = { chatLogDays: () => [], chatLogOf: () => [], speakersOf: () => [] }

  const make = () => {
    const mem = createMemoryStore({ dsh: {}, getConfig: () => cfg, hub, log })
    return mem
  }
  const state = () => readMemoryState(dir)
  const seed = (items, extra = {}) => writeMemoryState(dir, { items, ...extra })
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  return { dir, cfg, hub, make, state, seed }
}

function countInHint(hint) {
  const i = hint.indexOf('：')
  if (i < 0) return 0
  const body = hint.slice(i + 1, hint.lastIndexOf('）'))
  return body ? body.split('；').length : 0
}

registerRecallTests({ setup, OWNER, countInHint, GUEST })

registerVisibilityTests({ GUEST, STRANGER, setup, OWNER, DAY })

test('档位只有 0~3 才参与升档：core 长期印象、无档位旧记忆都不许被凭空改档', (t) => {
  const s = setup(t)
  const now = Date.now()
  const common = {
    about: OWNER,
    chatId: `private:${OWNER}#qq/adapter-onebot`,
    at: now,
    saidAt: now,
    hitDays: 20,
  }
  s.seed([
    {
      ...common,
      id: 'core1',
      text: '长期印象：主人很顾家',
      importance: 0.85,
      tier: 'core',
      source: 'abstract',
    },
    { ...common, id: 't0', text: '永久档事实', importance: 0.9, tier: 0 },
    { ...common, id: 'none', text: '没有档位的旧记忆', importance: 0.8 },
  ])
  const mem = s.make()
  mem.recall('顾家 永久 旧记忆', {
    where: `private:${OWNER}#qq/adapter-onebot`,
    about: OWNER,
    limit: 8,
    shown: true,
  })
  const st = s.state()
  const byId = (id) => st.items.find((x) => x.id === id)

  assert.equal(byId('core1').tier, 'core', '长期印象不能被升档改掉')
  assert.equal(byId('t0').tier, 0, '永久档不升不降')

  assert.equal(byId('none').tier, 3, '无档位记忆够门槛就升到最高档，不是被乱改')
})

test('cap 配成 0 时真的不许自动涨（0 不能被 || 当成没配）', (t) => {
  const s = setup(t, { memory: { tierGrow: { cap: 0 } } })
  const now = Date.now()
  s.seed([
    {
      id: 'z',
      text: '会涨的记忆',
      about: OWNER,
      chatId: `private:${OWNER}#qq/adapter-onebot`,
      at: now,
      saidAt: now,
      importance: 0.7,
      hitDays: 10,
      tier: 1,
      tierSince: now - 20 * DAY,
    },
  ])
  const mem = s.make()
  mem.recall('记忆', {
    where: `private:${OWNER}#qq/adapter-onebot`,
    about: OWNER,
    limit: 5,
    shown: true,
  })
  assert.equal(s.state().items[0].importance, 0.7, 'cap=0 禁止增长，但不能清零已有重要度')
})

test('建边开关和阈值都能从配置读到', (t) => {
  const s = setup(t)
  const m = normalize({ memory: { assoc: { enabled: false, minSim: 0.9, limit: 2, recall: 0 } } })
    .memory.assoc
  assert.equal(m.enabled, false)
  assert.equal(m.minSim, 0.9)
  assert.equal(m.limit, 2)
  assert.equal(m.recall, 0)
  const clamp = normalize({
    memory: { assoc: { minSim: 0.1, limit: 99, recall: 9, hops: 99, hopDecay: 0 } },
  }).memory.assoc
  assert.equal(clamp.minSim, 0.3)
  assert.equal(clamp.limit, 8)
  assert.equal(clamp.recall, 5)
  assert.equal(clamp.hops, 3, '跳数封顶 3，再多就是套娃')
  assert.equal(clamp.hopDecay, 0.1)
})

test('联想也算加深：被联想带出的记忆会涨 hitDays，但一天最多折算一天', (t) => {
  const s = setup(t, { memory: { assoc: { hops: 1, recall: 3 } } })
  const now = Date.now()
  s.seed(
    [
      {
        id: 'base',
        text: '最近老是睡不好',
        about: OWNER,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        at: now,
        saidAt: now,
        tier: 1,
        importance: 0.55,
        hitDays: 6,
      },
      {
        id: 'link',
        text: '连着熬夜好几天',
        about: OWNER,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        at: now,
        saidAt: now,
        tier: 1,
        importance: 0.55,
        hitDays: 4,
      },
    ],
    { assoc: { base: [['link', 0.8, 0]], link: [['base', 0.8, 0]] } },
  )
  const mem = s.make()

  mem.recall('最近老是睡不好', {
    where: `private:${OWNER}#qq/adapter-onebot`,
    about: OWNER,
    limit: 3,
    shown: true,
  })
  assert.equal(s.state().items.find((m) => m.id === 'link').hitDays, 4, '联想 1 次还不够折算一天')
  mem.recall('最近老是睡不好', {
    where: `private:${OWNER}#qq/adapter-onebot`,
    about: OWNER,
    limit: 3,
    shown: true,
  })
  assert.equal(s.state().items.find((m) => m.id === 'link').hitDays, 5, '联想 2 次折算 1 天')

  for (let i = 0; i < 100; i++)
    mem.recall('最近老是睡不好', {
      where: `private:${OWNER}#qq/adapter-onebot`,
      about: OWNER,
      limit: 3,
      shown: true,
    })
  const st = s.state()
  const link = st.items.find((m) => m.id === 'link')
  assert.equal(link.hitDays, 5, '同一天最多折算一天，不能暴涨')
  assert.ok(link.assocSeen <= 2, 'assocSeen 必须封顶，不能无限累积')
})

test('旧模块残留的 assocHits 不能被当成「已攒次数」，否则白捡一天', (t) => {
  const s = setup(t, { memory: { assoc: { hops: 1, recall: 3 } } })
  const now = Date.now()

  s.seed(
    [
      {
        id: 'base',
        text: '最近老是睡不好',
        about: OWNER,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        at: now,
        saidAt: now,
        tier: 1,
        importance: 0.6,
        hitDays: 6,
      },
      {
        id: 'link',
        text: '连着熬夜好几天',
        about: OWNER,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        at: now,
        saidAt: now,
        tier: 1,
        importance: 0.6,
        hitDays: 4,
        assocHits: 1,
        assocDay: new Date(now - 3 * DAY).toDateString(),
        assocLast: now - 3 * DAY,
      },
    ],
    { assoc: { base: [['link', 0.8, 0]], link: [['base', 0.8, 0]] } },
  )
  const mem = s.make()

  mem.recall('最近老是睡不好', {
    where: `private:${OWNER}#qq/adapter-onebot`,
    about: OWNER,
    limit: 3,
    shown: true,
  })
  const link = s.state().items.find((m) => m.id === 'link')
  assert.equal(link.hitDays, 4, '联想 1 次不该直接折算一天（旧 assocHits 必须忽略）')
  assert.equal(link.assocSeen, 1, '用新字段从 1 开始累计')
  assert.equal(link.assocHits, 1, '旧字段原样保留，不覆盖不参与计算')
})

test('联想加深能真的升档：被联想够多够久，档位会往上走', (t) => {
  const s = setup(t, { memory: { assoc: { hops: 1, recall: 3 }, tierGrow: { assocPerHitDay: 1 } } })
  const now = Date.now()
  s.seed(
    [
      {
        id: 'base',
        text: '最近老是睡不好',
        about: OWNER,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        at: now,
        saidAt: now,
        tier: 1,
        importance: 0.6,
        hitDays: 12,
      },

      {
        id: 'link',
        text: '连着熬夜好几天',
        about: OWNER,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        at: now,
        saidAt: now,
        tier: 1,
        importance: 0.62,
        hitDays: 4,
        tierSince: now - 30 * DAY,
      },
    ],
    { assoc: { base: [['link', 0.8, 0]], link: [['base', 0.8, 0]] } },
  )
  const mem = s.make()
  mem.recall('最近老是睡不好', {
    where: `private:${OWNER}#qq/adapter-onebot`,
    about: OWNER,
    limit: 3,
    shown: true,
  })
  const link = s.state().items.find((m) => m.id === 'link')
  assert.equal(link.hitDays, 5, '联想折算了一天')
  assert.equal(link.tier, 2, '联想带出来的记忆也能升档')
})
