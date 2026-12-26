import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildIndex, search, cleanAssocMap, ASSOC_LIMIT } from '../../helpers/memory-engine.js'

export function registerRecallTests({ setup, OWNER, countInHint, GUEST }) {
  test('直接想起和联想各自限量，最后合起来交给模型（不再是写死的 4 条）', (t) => {
    const s = setup(t, { memory: { assoc: { hops: 1, recall: 3 }, recallCount: 6, recallTotal: 0 } })
    const now = Date.now()
    const mk = (id, text, extra = {}) => ({
      id,
      text,
      about: OWNER,
      chatId: `private:${OWNER}#qq/adapter-onebot`,
      at: now,
      saidAt: now,
      importance: 0.6,
      ...extra,
    })

    s.seed(
      [
        mk('d1', '周末计划想看剧'),
        mk('d2', '周末计划想做饭'),
        mk('d3', '周末计划想睡觉'),
        mk('d4', '周末计划想去玩'),
        mk('a1', '最近追了一部剧'),
        mk('a2', '今天做了红烧肉'),
        mk('a3', '睡得特别沉'),
      ],
      {
        assoc: {
          d1: [['a1', 0.8, 0]],
          a1: [['d1', 0.8, 0]],
          d2: [['a2', 0.8, 0]],
          a2: [['d2', 0.8, 0]],
          d3: [['a3', 0.8, 0]],
          a3: [['d3', 0.8, 0]],
        },
      },
    )
    const mem = s.make()
    const chat = { kind: 'private', userId: OWNER, chatId: `private:${OWNER}#qq/adapter-onebot` }
    const hint = mem.recallHint(chat, '周末计划')
    const n = countInHint(hint)

    assert.ok(n > 4, `应该超过原来的 4 条，实际 ${n} 条`)
    assert.ok(
      hint.includes('最近追了一部剧') ||
        hint.includes('今天做了红烧肉') ||
        hint.includes('睡得特别沉'),
      '联想内容真的进去了',
    )
  })

  test('联想条数 = 0 时，交付只剩直接命中的', (t) => {
    const s = setup(t, { memory: { assoc: { hops: 1, recall: 0 }, recallCount: 6 } })
    const now = Date.now()
    const mk = (id, text, extra = {}) => ({
      id,
      text,
      about: OWNER,
      chatId: `private:${OWNER}#qq/adapter-onebot`,
      at: now,
      saidAt: now,
      importance: 0.6,
      ...extra,
    })
    s.seed([mk('d1', '周末计划想看剧'), mk('d2', '周末计划想做饭'), mk('a1', '最近追了一部剧')], {
      assoc: { d1: [['a1', 0.8, 0]], a1: [['d1', 0.8, 0]] },
    })
    const mem = s.make()
    const chat = { kind: 'private', userId: OWNER, chatId: `private:${OWNER}#qq/adapter-onebot` }
    const hint = mem.recallHint(chat, '周末计划')
    assert.ok(!hint.includes('最近追了一部剧'), 'assoc.recall=0 时联想一条都不该进来')
  })

  test('直接想起 = 0 时，联想也没有起点，交付为空', (t) => {
    const s = setup(t, { memory: { assoc: { hops: 2, recall: 4 }, recallCount: 0 } })
    const now = Date.now()
    s.seed(
      [
        {
          id: 'd1',
          text: '周末计划想看剧',
          about: OWNER,
          chatId: `private:${OWNER}#qq/adapter-onebot`,
          at: now,
          saidAt: now,
          importance: 0.6,
        },
        {
          id: 'a1',
          text: '最近追了一部剧',
          about: OWNER,
          chatId: `private:${OWNER}#qq/adapter-onebot`,
          at: now,
          saidAt: now,
          importance: 0.6,
        },
      ],
      { assoc: { d1: [['a1', 0.8, 0]], a1: [['d1', 0.8, 0]] } },
    )
    const mem = s.make()
    const chat = { kind: 'private', userId: OWNER, chatId: `private:${OWNER}#qq/adapter-onebot` }
    assert.equal(countInHint(mem.recallHint(chat, '周末计划')), 0, '没有直接命中就没有联想起点')
  })

  test('想起总数上限生效：设成 3 就只交 3 条', (t) => {
    const s = setup(t, { memory: { assoc: { hops: 1, recall: 3 }, recallCount: 6, recallTotal: 3 } })
    const now = Date.now()
    const mk = (id, text) => ({
      id,
      text,
      about: OWNER,
      chatId: `private:${OWNER}#qq/adapter-onebot`,
      at: now,
      saidAt: now,
      importance: 0.6,
    })
    s.seed(
      [
        mk('d1', '周末计划想看剧'),
        mk('d2', '周末计划想做饭'),
        mk('d3', '周末计划想睡觉'),
        mk('d4', '周末计划想去玩'),
        mk('a1', '最近追了一部剧'),
      ],
      { assoc: { d1: [['a1', 0.8, 0]], a1: [['d1', 0.8, 0]] } },
    )
    const mem = s.make()
    const chat = { kind: 'private', userId: OWNER, chatId: `private:${OWNER}#qq/adapter-onebot` }
    const n = countInHint(mem.recallHint(chat, '周末计划'))
    assert.ok(n <= 3, `总数上限 3，实际 ${n} 条`)
  })

  test('cleanAssocMap：双向不一致、失效、自环、重复的边都要清掉', () => {
    const now = Date.now()
    const item = (id, extra = {}) => ({ id, text: id, at: now, saidAt: now, ...extra })
    const items = [item('a'), item('b'), item('gone', { invalidAt: now }), item('one-way')]
    const map = {
      a: [
        ['b', 0.8],
        ['gone', 0.7],
        ['a', 0.5],
        ['b', 0.6],
      ],
      b: [['a', 0.8]],
      gone: [['a', 0.7]],
      'one-way': [['a', 0.9]],
    }
    const out = cleanAssocMap(map, items)

    assert.deepEqual(out.a, [['b', 0.8, 0]])
    assert.deepEqual(out.b, [['a', 0.8, 0]])
    assert.equal(out.gone, undefined, '失效条目整条丢掉')
    assert.equal(out['one-way'], undefined, '单向边必须丢掉')
  })

  test('cleanAssocMap：按权重排序并截到度上限', () => {
    const now = Date.now()
    const many = Array.from({ length: ASSOC_LIMIT + 3 }, (_, i) => ({
      id: `n${i}`,
      text: `n${i}`,
      at: now,
      saidAt: now,
    }))
    const map = { h: many.map((m, i) => [m.id, 0.5 + i * 0.01]) }
    for (const m of many) map[m.id] = [['h', 0.5]]
    const out = cleanAssocMap(
      map,
      [{ id: 'h', text: 'h', at: now, saidAt: now }, ...many],
      ASSOC_LIMIT,
    )
    assert.equal(out.h.length, ASSOC_LIMIT)

    const kept = out.h.map((e) => e[0]).sort()
    const expected = many
      .slice(-ASSOC_LIMIT)
      .map((m) => m.id)
      .sort()
    assert.deepEqual(kept, expected)
  })

  test('联想召回受总条数上限约束，且分数不超过起点', () => {
    const now = Date.now() - 1000
    const item = (id, text, extra = {}) => ({
      id,
      text,
      chatId: `private:${GUEST}#qq/adapter-onebot`,
      about: GUEST,
      at: now,
      saidAt: now,
      importance: 0.6,
      ...extra,
    })
    const items = [
      item('seed', '现在睡不好', { importance: 0.9 }),
      ...['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => item(id, `联想条目${i}`)),
    ]

    const assocMap = {
      seed: ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => [id, 0.8]),
      ...Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((id) => [id, [['seed', 0.8]]])),
    }
    const idx = buildIndex(items)

    const hits = search(idx, '现在睡不好', {
      limit: 3,
      ownerScope: true,
      now,
      assocMap,
      assocHops: 1,
    })
    const assoc = hits.filter((h) => h.why.some((w) => w.startsWith('（联想')))
    assert.equal(assoc.length, 3, '只配 1 跳时全部余额都给第 1 跳')
    const seedHit = hits.find((h) => h.it.id === 'seed')
    for (const h of assoc) assert.ok(h.score < seedHit.score, '联想分不能超过起点')

    const two = search(idx, '现在睡不好', {
      limit: 3,
      ownerScope: true,
      now,
      assocMap,
      assocHops: 1,
      assocLimit: 2,
    })
    assert.equal(
      two.filter((h) => h.why.some((w) => w.startsWith('（联想'))).length,
      2,
      'assocLimit 生效',
    )

    const none = search(idx, '现在睡不好', {
      limit: 3,
      ownerScope: true,
      now,
      assoc: false,
      assocMap,
    })
    assert.equal(none.filter((h) => h.why.some((w) => w.startsWith('（联想'))).length, 0)

    const zero = search(idx, '现在睡不好', {
      limit: 3,
      ownerScope: true,
      now,
      assocLimit: 0,
      assocMap,
    })
    assert.equal(zero.filter((h) => h.why.some((w) => w.startsWith('（联想'))).length, 0)
  })

  test('多跳：A→B→C 能走通，但跳数、总量、成环三重封顶', () => {
    const now = Date.now() - 1000
    const mk = (id, text) => ({
      id,
      text,
      chatId: `private:${GUEST}#qq/adapter-onebot`,
      about: GUEST,
      at: now,
      saidAt: now,
      importance: 0.6,
    })

    const items = [
      mk('A', '甲的睡不好'),
      mk('B', '乙的熬夜'),
      mk('C', '丙的考试'),
      mk('D', '丁的加班'),
      mk('E', '戊的咖啡'),
    ]
    const assocMap = {
      A: [['B', 0.9]],
      B: [
        ['A', 0.9],
        ['C', 0.9],
      ],
      C: [
        ['B', 0.9],
        ['D', 0.9],
      ],
      D: [
        ['C', 0.9],
        ['E', 0.9],
      ],
      E: [['D', 0.9]],
    }
    const idx = buildIndex(items)
    const ids = (o) =>
      search(idx, '甲的睡不好', {
        limit: 3,
        ownerScope: true,
        now,
        assocMap,
        assocLimit: 5,
        ...o,
      }).map((h) => h.it.id)

    assert.deepEqual(ids({ assocHops: 0 }), ['A'])

    assert.deepEqual(ids({ assocHops: 1 }), ['A', 'B'])

    assert.deepEqual(ids({ assocHops: 2 }), ['A', 'B', 'C'])

    const three = ids({ assocHops: 3 })
    assert.ok(three.includes('D'))
    assert.ok(!three.includes('E'), '跳数封顶后不能再往外走')

    assert.deepEqual(ids({ assocHops: 99 }), three, '跳数上限不能被配置突破')

    for (const h of [0, 1, 2, 3, 99]) {
      const got = ids({ assocHops: h })
      assert.equal(new Set(got).size, got.length, `hop=${h} 不能有重复条目`)
    }
  })

  test('多跳分数按跳数打折，越远越低', () => {
    const now = Date.now() - 1000
    const mk = (id, text) => ({
      id,
      text,
      chatId: `private:${GUEST}#qq/adapter-onebot`,
      about: GUEST,
      at: now,
      saidAt: now,
      importance: 0.6,
    })
    const items = [mk('A', '甲的睡不好'), mk('B', '乙的熬夜'), mk('C', '丙的考试')]
    const assocMap = {
      A: [['B', 0.9]],
      B: [
        ['A', 0.9],
        ['C', 0.9],
      ],
      C: [['B', 0.9]],
    }
    const idx = buildIndex(items)
    const hits = search(idx, '甲的睡不好', {
      limit: 1,
      ownerScope: true,
      now,
      assocMap,
      assocHops: 2,
      assocLimit: 5,
    })
    const scoreOf = (id) => hits.find((h) => h.it.id === id)?.score
    assert.ok(scoreOf('B') > scoreOf('C'), '第 2 跳必须比第 1 跳低')
    assert.ok(scoreOf('C') < scoreOf('A'), '联想分永远低于起点')

    assert.ok(hits.find((h) => h.it.id === 'B').why.some((w) => w.includes('联想')))
    assert.ok(hits.find((h) => h.it.id === 'C').why.some((w) => w.includes('2 跳')))
  })

  test('稠密图 + 最大跳数也不会失控（总量严格受上限约束）', () => {
    const now = Date.now() - 1000

    const items = Array.from({ length: 40 }, (_, i) => ({
      id: `d${i}`,
      text: `第 ${i} 条跟别的都像`,
      chatId: `private:${GUEST}#qq/adapter-onebot`,
      about: GUEST,
      at: now,
      saidAt: now,
      importance: 0.6,
    }))
    const assocMap = {}
    for (let i = 0; i < 40; i++) {
      assocMap[`d${i}`] = []
      for (let j = 0; j < 40; j++) if (i !== j) assocMap[`d${i}`].push([`d${j}`, 0.8, 0])
    }
    const idx = buildIndex(items)
    const hits = search(idx, '第 0 条跟别的都像', {
      limit: 3,
      ownerScope: true,
      now,
      assocMap,
      assocHops: 3,
      assocLimit: 5,
    })

    assert.ok(hits.length <= 8, `总量必须封顶，实际 ${hits.length}`)
    assert.equal(new Set(hits.map((h) => h.it.id)).size, hits.length, '不能有重复条目')
  })
}
