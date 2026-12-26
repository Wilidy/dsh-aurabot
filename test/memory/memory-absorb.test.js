import { registerRetentionTests } from './memory-absorb-retention.cases.js'
import { panelElement } from '../helpers/client-bundle.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize, mergeFromPanel } from '../../src/core/config/index.ts'
import { createMemoryStore } from '../helpers/memory-engine.js'
import { FACT_TIERS, tierDays } from '../../packages/modules/memory/engine/query/rules.ts'
import { installMemory } from '../helpers/memory-plugin.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { readMemoryState, writeMemoryState } from '../helpers/memory-state.js'
import { clientBundleText, injectExports, PanelScript } from '../helpers/client-bundle.js'
import { cleanupDir } from '../helpers/cleanup.js'

const OWNER = '10000001',
  A = '30000001',
  B = '30000002',
  C = '30000003'
const DAY = 86400_000
const log = { info() {}, warn() {}, debug() {} }
const chat = (qq) => ({ kind: 'private', userId: qq, chatId: `private:${qq}#qq/adapter-onebot` })
const dayKey = (at) => {
  const d = new Date(at)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const fact = (id, text, patch = {}) => ({
  id,
  text,
  about: A,
  source: 'auto',
  chatId: chat(A).chatId,
  at: Date.now() - 1000,
  saidAt: Date.now() - 1000,
  importance: 0.8,
  ...patch,
})

function setup(t, memory = {}) {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-memory-absorb-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    ownerName: '主人',
    inboundAccess: {
      privateUsers: [A, B, C].map((id) => ({ platform: 'qq', botId: 'adapter-onebot', id })),
    },
    model: { provider: 'p', model: 'm' },
    memory: { compress: false, keepChatlogDays: -1, ...memory },
  })
  const rows = [],
    calls = []
  let answer = ({ system }) =>
    system.includes('整理长期记忆')
      ? '{"facts":[]}'
      : system.includes('压成一句')
        ? '{"text":"我和朋友聊过茶和旅行"}'
        : system.includes('人物小档案')
          ? '朋友喜欢喝茶和旅行'
          : '{"insights":[],"style":[]}'
  const dsh = {
    get: () => null,
    llm: {
      async *stream({ system, messages }) {
        const input = { system, text: messages?.[0]?.content?.[0]?.text || '' }
        calls.push(input)
        yield { type: 'text-delta', text: await answer(input) }
        yield { type: 'finish', reason: { kind: 'completed' } }
      },
    },
  }
  const hub = {
    chatLogDays: () => [...new Set(rows.map((r) => dayKey(r.t)))].sort(),
    chatLogOf: (day) => rows.filter((r) => dayKey(r.t) === day),
    deleteChatLog: (day) => {
      for (let i = rows.length - 1; i >= 0; i--) if (dayKey(rows[i].t) === day) rows.splice(i, 1)
    },
    groupNames: new Map(),
    speakersOf: () => [],
    forgetChatLog: (id) => {
      const kept = rows.filter((row) => row.uid !== id && row.chatId !== chat(id).chatId)
      const removed = rows.length - kept.length
      rows.splice(0, rows.length, ...kept)
      return removed
    },
  }
  const make = () => createMemoryStore({ getConfig: () => cfg, dsh, hub, log })
  const mem = make()
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  return {
    dir,
    cfg,
    mem,
    make,
    hub,
    dsh,
    rows,
    calls,
    answer: (fn) => {
      answer = fn
    },
    seed: (items, extra = {}) => writeMemoryState(dir, { items, ...extra }),
    state: () => readMemoryState(dir),
  }
}

async function routes(t, s) {
  const handlers = new Map()
  const memory = await installMemory(t, { ...s, log, route: (path, fn) => handlers.set(path, fn) })
  return { handlers, memory }
}

test('档位保留旧编号和自定义期限，新增 1 / 15 天，不把 0 天当永久', () => {
  const cfg = normalize({ memory: { tierDays: { 1: 12, 2: 45, 3: 120, 4: 0, 5: 22 } } })
  assert.deepEqual(cfg.memory.tierDays, { 1: 12, 2: 45, 3: 120, 4: 0, 5: 22 })
  assert.deepEqual(normalize({}).memory.tierDays, { 1: 7, 2: 30, 3: 90, 4: 1, 5: 15 })
  assert.deepEqual(
    FACT_TIERS.map((t) => t.id),
    [4, 1, 5, 2, 3, 0],
  )
  assert.equal(tierDays(4, cfg.memory.tierDays), 0)
  assert.equal(tierDays(0, cfg.memory.tierDays), null)
  assert.equal(tierDays(undefined), null)
  const saved = mergeFromPanel(cfg, {
    memory: { tierDays: { ...cfg.memory.tierDays, 5: 19 }, recallMinRelevance: 0.6 },
  })
  assert.equal(saved.memory.tierDays[1], 12)
  assert.equal(saved.memory.tierDays[5], 19)
  assert.equal(saved.memory.recallMinRelevance, 0.6)
  assert.equal(normalize({ memory: { recallMinRelevance: 2 } }).memory.recallMinRelevance, 1)
  assert.equal(normalize({ memory: { recallMinRelevance: -1 } }).memory.recallMinRelevance, 0)
  assert.equal(normalize({}).memory.recallMinRelevance, 0)
  assert.equal(normalize({ memory: { recallMinRelevance: 'bad' } }).memory.recallMinRelevance, 0)
})

for (const backend of ['sqlite', 'json'])
  test(`${backend}：旧 1/2/3/0 与无档位记忆重启、整理后保留原期限和时间`, async (t) => {
    const s = setup(t)
    const items = [
      fact('old1', '朋友喜欢红茶', { tier: 1, at: Date.now() - 6 * DAY }),
      fact('old2', '朋友住在杭州', { tier: 2, at: Date.now() - 29 * DAY }),
      fact('old3', '朋友学习钢琴', { tier: 3, at: Date.now() - 89 * DAY }),
      fact('old0', '朋友珍惜约定', { tier: 0, importance: 0.1, at: Date.now() - 900 * DAY }),
      fact('no-tier', '朋友有一个蓝色杯子', { source: 'tool', at: Date.now() - 900 * DAY }),
    ]
    s.seed(items)
    if (backend === 'json') {
      writeFileSync(join(s.dir, 'memories.json'), JSON.stringify({ items }))
      writeFileSync(join(s.dir, 'memory-json-fallback.json'), '{}')
    }
    assert.equal((await s.mem.consolidate()).ok, true)
    const restart = s.make()
    assert.equal((await restart.consolidate()).ok, true)
    for (const original of items) {
      const stored = s.state().items.find((m) => m.id === original.id)
      assert.ok(stored, original.id)
      assert.equal(stored.tier, original.tier)
      assert.equal(stored.at, original.at)
      assert.equal(stored.saidAt, original.saidAt)
      assert.equal(stored.tierLabel, undefined)
      assert.equal(stored.tierDays, undefined)
    }
    assert.deepEqual(s.state().gists || [], [])
    assert.equal(restart.list('').find((m) => m.id === 'old3').tierDays, 90)
  })

registerRetentionTests({ setup, fact, DAY, A, chat, routes, B, OWNER })

function panelHarness(name, props, respond = async () => ({ ok: true })) {
  const source = clientBundleText()
  let loader
  const requests = [],
    slots = [],
    pendingEffects = []
  let hook = 0
  const React = {
    createContext: (value) => ({ value }),
    useContext: (context) => context.value,
    Component: class {},
    Fragment: 'fragment',
    createElement(type, props, ...children) {
      if (/^(MemoryRecallSettings|MemoryTuning)\d*$/.test(type?.name)) return type(props)
      return panelElement(type, props, ...children)
    },
    useState: (initial) => {
      const i = hook++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [
        slots[i],
        (v) => {
          slots[i] = typeof v === 'function' ? v(slots[i]) : v
        },
      ]
    },
    useRef: (initial) => {
      const i = hook++
      if (!(i in slots)) slots[i] = { current: initial }
      return slots[i]
    },
    useMemo: (fn) => {
      hook++
      return fn()
    },
    useCallback: (fn) => fn,
    useEffect: (effect, deps) => {
      const i = hook++,
        previous = slots[i]
      if (!previous || deps.some((v, n) => !Object.is(v, previous.deps[n]))) {
        previous?.cleanup?.()
        slots[i] = { deps }
        pendingEffects.push(() => {
          slots[i].cleanup = effect()
        })
      }
    },
  }
  new PanelScript(
    injectExports(
      source,
      '{ absorbTest: { PageEdits, PersonaDetail, RelatedMemories, PersonaFact, MemoryPlatforms, Mood, MemoryPage } }',
    ),
  ).runInNewContext({
    setTimeout,
    clearTimeout,
    window: {
      innerWidth: 360,
      __ModuleLoader__: {
        load: (value) => {
          loader = value
        },
      },
    },
    fetch: async (url, options) => {
      requests.push({ url, options })
      return { json: async () => respond(url, options) }
    },
  })
  const api = loader.factory(() => React).absorbTest
  const edits = new Set()
  api.PageEdits.value = { register(ref) { edits.add(ref); return () => edits.delete(ref) } }
  return {
    edits,
    api,
    requests,
    unmount() {
      for (const slot of slots) slot?.cleanup?.()
    },
    render: () => {
      hook = 0
      const tree = api[name](props)
      while (pendingEffects.length) pendingEffects.shift()()
      return tree
    },
    flush: async () => {
      for (let i = 0; i < 8; i++) await Promise.resolve()
    },
  }
}
const allNodes = (tree) =>
  !tree || typeof tree !== 'object'
    ? []
    : Array.isArray(tree)
      ? tree.flatMap(allNodes)
      : [tree, ...allNodes(tree.children)]

test('推荐面板展开才 GET，关闭丢弃在途结果，内容只读且当文字呈现', async () => {
  let resolve
  const wait = new Promise((r) => {
    resolve = r
  })
  const ui = panelHarness(
    'RelatedMemories',
    { m: { id: 'anchor', text: '红茶' } },
    async () => wait,
  )
  let tree = ui.render()
  assert.equal(ui.requests.length, 0)
  allNodes(tree)
    .find((n) => n.type === 'button')
    .props.onClick()
  ui.render()
  await ui.flush()
  assert.equal(ui.requests.length, 1)
  assert.match(ui.requests[0].url, /\/memory\/related\?id=anchor/)
  assert.equal(ui.requests[0].options.method, undefined)
  allNodes(ui.render())
    .find((n) => n.type === 'button')
    .props.onClick()
  ui.render()
  resolve({ ok: true, list: [{ id: 'b', text: '<script>不能执行</script>', reason: '同话题' }] })
  await ui.flush()
  assert.equal(allNodes(ui.render()).filter((n) => n.type === 'article').length, 0)
  allNodes(ui.render())
    .find((n) => n.type === 'button')
    .props.onClick()
  ui.render()
  await ui.flush()
  tree = ui.render()
  assert.equal(allNodes(tree).filter((n) => n.type === 'article').length, 1)
  assert.ok(allNodes(tree).some((n) => n.children.includes('<script>不能执行</script>')))
  assert.ok(!allNodes(tree).some((n) => n.props.dangerouslySetInnerHTML || n.type === 'textarea'))
})

test('设置面板用后端档位表生成天数输入，门槛和天数写回同一配置草稿', async (t) => {
  const props = {
    st: {
      modules: [{ id: 'memory', running: true }],
      config: {
        memory: { uiCollapsed: { people: false, tiers: false, vector: false, rerank: false } },
      },
    },
    draft: normalize({}),
    setDraft: (next) => {
      props.draft = next
    },
    toast() {},
  }
  const ui = panelHarness('MemoryPage', props, async () => ({
    ok: true,
    list: [{ provider: 'example', model: 'small' }],
    items: [],
    styles: {},
    stats: { factTiers: FACT_TIERS },
  }))
  t.after(() => ui.unmount())
  ui.render()
  await ui.flush()
  let tree = ui.render()
  const selector = allNodes(tree).find((n) => n.props.ariaLabel === '记忆提炼模型')
  const original = props.draft.model
  selector.props.onChange(JSON.stringify(['example', 'small']))
  assert.equal(props.draft.memory.extractionModel.model, 'small')
  assert.deepEqual({ ...props.draft.model }, original)
  let row = allNodes(tree).find((n) => n.props.label === '召回最低相关度')
  allNodes(row)
    .find((node) => typeof node.props.onChange === 'function')
    .props.onChange(0.65)
  assert.equal(props.draft.memory.recallMinRelevance, 0.65)
  tree = ui.render()
  row = allNodes(tree).find((n) => n.props.label === '小事事实保留多少天')
  allNodes(row)
    .find((node) => typeof node.props.onChange === 'function')
    .props.onChange({ target: { value: '18' } })
  assert.equal(props.draft.memory.tierDays[5], 18)
  assert.equal(props.draft.memory.tierDays[3], 90)
  assert.equal(allNodes(tree).filter((n) => n.props.label?.endsWith('事实保留多少天')).length, 5)
})

test('人物事实改档提交选择值，平台表显示后端的三类数量', async () => {
  const m = { id: 'a', text: '朋友喜欢茶', tier: 1, tierLabel: '琐碎', tierDays: 7 }
  const ui = panelHarness('PersonaFact', {
    m,
    tiers: [
      { id: 1, label: '琐碎', days: 7 },
      { id: 5, label: '小事', days: 15 },
    ],
    toast() {},
    onChanged() {},
  })
  allNodes(ui.render())
    .find((n) => n.children.includes('改'))
    .props.onClick()
  let tree = ui.render()
  allNodes(tree)
    .find((n) => n.props?.ariaLabel === '事实档位')
    .props.onChange('5')
  tree = ui.render()
  assert.equal(ui.edits.size, 1)
  await [...ui.edits][0].current.save()
  assert.equal(JSON.parse(ui.requests[0].options.body).tier, 5)
  const stats = panelHarness('MemoryPlatforms', {}, async () => ({
    ok: true,
    list: [{ platform: 'douyin', episodes: 12, gists: 3, seen: 8 }],
  }))
  stats.render()
  await stats.flush()
  const cells = allNodes(stats.render())
    .filter((n) => n.type === 'td')
    .map((n) => n.children[0])
  assert.deepEqual(cells, ['抖音', 12, 3, 8])
})
