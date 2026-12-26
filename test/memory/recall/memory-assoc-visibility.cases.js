import { test } from 'node:test'
import assert from 'node:assert/strict'
import { normalize } from '../../../src/core/config/index.ts'
import { buildIndex, search, assocSignature } from '../../helpers/memory-engine.js'

export function registerVisibilityTests({ GUEST, STRANGER, setup, OWNER, DAY }) {
  test('联想不能绕过可见性：群友私事不会被带进别人的私聊', () => {
    const now = Date.now() - 1000
    const item = (id, text, extra = {}) => ({
      id,
      text,
      at: now,
      saidAt: now,
      importance: 0.6,
      ...extra,
    })
    const items = [
      item('seed', '现在睡不好', { chatId: `private:${GUEST}#qq/adapter-onebot`, about: GUEST }),
      item('leak', '另一个人的私事', {
        chatId: `private:${STRANGER}#qq/adapter-onebot`,
        about: STRANGER,
      }),
      item('fine', '同一段聊天里聊的', {
        chatId: `private:${GUEST}#qq/adapter-onebot`,
        about: GUEST,
      }),
    ]
    const assocMap = {
      seed: [
        ['leak', 0.9],
        ['fine', 0.9],
      ],
      leak: [['seed', 0.9]],
      fine: [['seed', 0.9]],
    }
    const idx = buildIndex(items)
    const hits = search(idx, '现在睡不好', {
      limit: 3,
      where: `private:${GUEST}#qq/adapter-onebot`,
      about: GUEST,
      onlyAbout: [GUEST],
      requireAbout: true,
      ownerScope: false,
      scopeChatId: `private:${GUEST}#qq/adapter-onebot`,
      now,
      assocMap,
    })
    const ids = hits.map((h) => h.it.id)
    assert.ok(ids.includes('fine'), '同聊天的联想可以带出来')
    assert.ok(!ids.includes('leak'), '跨聊天的联想不能带出来')
  })

  test('删除或忘掉后，联想边跟着清干净', (t) => {
    const s = setup(t)
    const now = Date.now()
    s.seed(
      [
        {
          id: 'a',
          text: '最近老是睡不好',
          about: GUEST,
          chatId: `private:${GUEST}#qq/adapter-onebot`,
          at: now,
          saidAt: now,
        },
        {
          id: 'b',
          text: '总在熬夜刷手机',
          about: GUEST,
          chatId: `private:${GUEST}#qq/adapter-onebot`,
          at: now,
          saidAt: now,
        },
      ],
      { assoc: { a: [['b', 0.8, 0]], b: [['a', 0.8, 0]] } },
    )
    const mem = s.make()
    assert.equal(mem.list('').find((m) => m.id === 'a').assocItems.length, 1)
    mem.remove('b')
    const final = s
      .make()
      .list('')
      .find((m) => m.id === 'a')
    assert.deepEqual(final.assocItems, [], '对端删掉后，这边也要清掉')
    assert.equal(s.state().assoc.b, undefined, '被删条目的边整条清掉')
  })

  test('升档参数：默认值可归一化，关掉之后 importance 不动', (t) => {
    const m = normalize({}).memory.tierGrow
    assert.equal(m.enabled, true)
    assert.equal(m.perDay, 0.02)
    assert.equal(m.minHitDays, 3)
    assert.equal(m.cap, 0.85)
    assert.deepEqual([m.tier2.hitDays, m.tier2.imp], [5, 0.6])
    assert.deepEqual([m.tier3.hitDays, m.tier3.imp], [10, 0.75])
    const bad = normalize({ memory: { tierGrow: { perDay: 99, cap: 5, minHitDays: -3 } } }).memory
      .tierGrow
    assert.equal(bad.perDay, 0.2, 'perDay 上限 0.2')
    assert.equal(bad.cap, 1)
    assert.equal(bad.minHitDays, 0)
  })

  test('被反复想起：importance 按天涨、封顶 0.85，够门槛升档；tier 0 永不升', (t) => {
    const s = setup(t)
    const mem = s.make()
    const now = Date.now()

    s.seed([
      {
        id: 'p',
        text: '主人很在意考试的事',
        about: OWNER,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        tier: 1,
        importance: 0.6,
        hitDays: 12,
        hits: 20,
        at: now - 12 * DAY,
        saidAt: now - 12 * DAY,
        tierSince: now - 12 * DAY,
      },
      {
        id: 'p0',
        text: '永久档的事实',
        about: OWNER,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        tier: 0,
        importance: 0.5,
        hitDays: 30,
        at: now - 30 * DAY,
        saidAt: now - 30 * DAY,
        tierSince: now - 30 * DAY,
      },
    ])

    assert.ok(
      mem.recall('考试', {
        where: `private:${OWNER}#qq/adapter-onebot`,
        about: OWNER,
        limit: 5,
        shown: true,
      }).length > 0,
    )
    const p = s.state().items.find((x) => x.id === 'p')
    assert.ok(p.importance > 0.6, 'importance 要涨')
    assert.ok(p.importance <= 0.85, '不能超过 cap')
    assert.ok(Math.abs(p.importance - 0.84) < 1e-6, '按 0.02/天 × 12 天涨')
    assert.ok(p.tierSince > now - 12 * DAY, 'tierSince 要往前推，不能每次重算')
    assert.equal(p.tier, 3, '12 天 >= 10 且 >= 0.75 应该升到重要档')
    const p0 = s.state().items.find((x) => x.id === 'p0')
    assert.equal(p0.tier, 0, '永久档不升')
  })

  test('没凑够想起天数时不涨 importance：偶然想起一次不该变重要', (t) => {
    const s = setup(t)
    const mem = s.make()
    const now = Date.now()
    s.seed([
      {
        id: 'q',
        text: '偶尔提过一次的琐事',
        about: OWNER,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        tier: 1,
        importance: 0.4,
        hitDays: 1,
        at: now - 30 * DAY,
        saidAt: now - 30 * DAY,
      },
    ])
    mem.recall('琐事', {
      where: `private:${OWNER}#qq/adapter-onebot`,
      about: OWNER,
      limit: 5,
      shown: true,
    })
    const q = s.state().items.find((x) => x.id === 'q')
    assert.equal(q.importance, 0.4, 'hitDays 不够，importance 不该涨')
    assert.equal(q.tier, 1, '档位也不该升')
  })

  test('老记忆第一次进入可增长状态时不能一次涨到顶（不能拿 at 当起点）', (t) => {
    const s = setup(t)
    const mem = s.make()
    const now = Date.now()

    s.seed([
      {
        id: 'ancient',
        text: '很久以前记下的琐碎事',
        about: OWNER,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        tier: 1,
        importance: 0.3,
        hitDays: 10,
        at: now - 90 * DAY,
        saidAt: now - 90 * DAY,
      },
    ])
    mem.recall('琐碎事', {
      where: `private:${OWNER}#qq/adapter-onebot`,
      about: OWNER,
      limit: 5,
      shown: true,
    })
    const m = s.state().items.find((x) => x.id === 'ancient')
    assert.equal(m.importance, 0.3, '第一次只记下起点，不能按 90 天一次涨满')
    assert.ok(m.tierSince > now - 60_000, 'tierSince 必须钉在现在，不能是 at')
  })

  test('surfaced 的联想条目只算命中、不单独升档，但边权要按次数慢慢涨', (t) => {
    const s = setup(t)
    const now = Date.now()
    s.seed(
      [
        {
          id: 'base',
          text: '最近老是睡不好',
          about: OWNER,
          chatId: `private:${OWNER}#qq/adapter-onebot`,
          tier: 1,
          importance: 0.5,
          at: now,
          saidAt: now,
        },
        {
          id: 'link',
          text: '连着熬夜好几天了',
          about: OWNER,
          chatId: `private:${OWNER}#qq/adapter-onebot`,
          tier: 1,
          importance: 0.5,
          at: now,
          saidAt: now,
        },
      ],
      { assoc: { base: [['link', 0.6, 4]], link: [['base', 0.6, 4]] } },
    )
    const mem = s.make()
    mem.recall('睡不好', {
      where: `private:${OWNER}#qq/adapter-onebot`,
      about: OWNER,
      limit: 5,
      shown: true,
    })
    const st = s.state()
    assert.equal(st.items.find((x) => x.id === 'link').tier, 1, '联想带出来的那条不升档')

    for (const side of ['base', 'link']) {
      const edge = st.assoc[side].find((e) => e[0] === (side === 'base' ? 'link' : 'base'))
      assert.equal(edge[2], 5, '走边计数 +1')
      assert.ok(Math.abs(edge[1] - 0.61) < 1e-6, '每次只涨 0.01')
    }
  })

  test('联想边不会让 importance 全体普涨（限量的意义）', (t) => {
    const s = setup(t)

    const now = Date.now()
    const items = [
      {
        id: 'seed',
        text: '最近老是睡不好',
        about: OWNER,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        tier: 1,
        importance: 0.5,
        hitDays: 10,
        at: now,
        saidAt: now,
      },
    ]
    const assoc = { seed: [] }
    for (let i = 0; i < 10; i++) {
      items.push({
        id: `m${i}`,
        text: `相似的琐事${i}`,
        about: OWNER,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        tier: 1,
        importance: 0.5,
        hitDays: 0,
        at: now,
        saidAt: now,
      })
      assoc.seed.push([`m${i}`, 0.7])
      assoc[`m${i}`] = [['seed', 0.7]]
    }
    s.seed(items, { assoc })
    const mem = s.make()
    mem.recall('睡不好', {
      where: `private:${OWNER}#qq/adapter-onebot`,
      about: OWNER,
      limit: 20,
      shown: true,
    })
    const st = s.state()
    const bumped = st.items.filter((x) => x.id !== 'seed' && x.importance !== 0.5)
    assert.equal(bumped.length, 0, '联想带出来的条目 importance 不许普涨')
  })

  test('建边签名必须带上「哪些条目已有向量」，否则分批同步时新条目永远建不了边', () => {
    const items = [
      { id: 'a', text: '甲的文本' },
      { id: 'b', text: '乙的文本' },
      { id: 'c', text: '丙的文本' },
    ]

    const partial = assocSignature(items, ['a', 'b'])
    const full = assocSignature(items, ['a', 'b', 'c'])
    assert.notEqual(partial, full, '向量覆盖度变了，签名就要变')

    assert.equal(assocSignature(items, ['b', 'a']), assocSignature(items, ['a', 'b']))

    const edited = [
      { id: 'a', text: '乙的文本' },
      { id: 'b', text: '乙的文本' },
      { id: 'c', text: '丙的文本' },
    ]
    assert.notEqual(
      assocSignature(items, ['a', 'b', 'c']),
      assocSignature(edited, ['a', 'b', 'c']),
      '改字必须重建边',
    )
  })

  test('touch 走 storage.save 也必须清理联想边（不能把指向失效记忆的脏边写回）', (t) => {
    const s = setup(t)
    const now = Date.now()
    s.seed(
      [
        {
          id: 'a',
          text: '甲的文本内容',
          about: OWNER,
          chatId: `private:${OWNER}#qq/adapter-onebot`,
          at: now,
          saidAt: now,
          importance: 0.5,
          hitDays: 4,
          tier: 1,
        },
        {
          id: 'b',
          text: '乙的文本内容',
          about: OWNER,
          chatId: `private:${OWNER}#qq/adapter-onebot`,
          at: now,
          saidAt: now,
          importance: 0.5,
          invalidAt: now,
        },
      ],
      { assoc: { a: [['b', 0.8, 3]], b: [['a', 0.8, 3]] } },
    )
    const mem = s.make()

    assert.ok(
      mem.recall('甲的文本内容', {
        where: `private:${OWNER}#qq/adapter-onebot`,
        about: OWNER,
        limit: 5,
        shown: true,
      }).length > 0,
    )
    const st = s.state()
    assert.equal(st.items.find((m) => m.id === 'a').hitDays, 5, 'touch 确实跑了')
    assert.deepEqual(st.assoc, {}, '指向失效条目的边必须被清掉')
  })

  test('无档位的普通记忆也能升档（新用户默认就是无档位，否则加深功能等于没有）', (t) => {
    const s = setup(t)
    const now = Date.now()

    s.seed([
      {
        id: 'plain',
        text: '主人最近老是睡不好',
        about: OWNER,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        at: now - 6 * DAY,
        saidAt: now - 6 * DAY,
        importance: 0.62,
        hitDays: 5,
        tierSince: now - 2 * DAY,
      },
    ])
    const mem = s.make()
    mem.recall('最近老是睡不好', {
      where: `private:${OWNER}#qq/adapter-onebot`,
      about: OWNER,
      limit: 5,
      shown: true,
    })
    const m = s.state().items[0]
    assert.equal(m.tier, 2, '无档位记忆够门槛就该升到 2（以前被 return 掉，新用户永远升不了）')
  })
}
