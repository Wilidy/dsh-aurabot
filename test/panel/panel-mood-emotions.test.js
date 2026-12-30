import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clientBundleText, injectExports, PanelScript } from '../helpers/client-bundle.js'
import { readClientFile } from '../helpers/client-source.js'

const source = clientBundleText()

function makeReact() {
  let hook = 0
  const state = []
  return {
    reset() {
      hook = 0
    },
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    Fragment: 'fragment',
    createContext: (value) => ({ value }),
    useContext: (context) => context.value,
    Component: class {},
    useState(initial) {
      const i = hook++
      if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial
      return [
        state[i],
        (value) => {
          state[i] = typeof value === 'function' ? value(state[i]) : value
        },
      ]
    },
    useId: () => 'mood-id-' + hook++,
    useLayoutEffect(fn) { fn() },
    useEffect(fn) {
      try {
        fn()
      } catch (e) {}
    },
    useRef: () => ({ current: null }),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
    memo: (fn) => fn,
  }
}

function loadPanel() {
  const script = new PanelScript(
    injectExports(
      source,
      '{ panelTest: { Mood, PurposeStatus, EmotionEditor, EMOTION_DEFAULTS: DEFAULT_EMOTIONS, EMOTION_KEY_RE } }',
    ),
    { filename: 'dist/client.js' },
  )
  const calls = []
  let fetchReply = { ok: true }
  const React = makeReact()
  const env = {
    AbortController,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    fetch: async (url, opts = {}) => {
      calls.push({
        url,
        method: opts.method || 'GET',
        body: opts.body ? JSON.parse(opts.body) : null,
      })
      return { json: async () => fetchReply }
    },
    window: {
      __ModuleLoader__: {
        load(value) {
          env.loader = value
        },
      },
    },
    setInterval: () => 0,
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
  }
  script.runInNewContext(env)
  assert.ok(env.loader, 'client.js 没有走 ModuleLoader.load')
  const { panelTest } = env.loader.factory(() => React)

  const expand = (node, depth = 0) => {
    if (node == null || typeof node !== 'object' || depth > 40) return node
    if (Array.isArray(node)) return node.map((n) => expand(n, depth))
    if (typeof node.type === 'function') {
      const kids = [].concat(node.children ?? []).filter((c) => c !== undefined)
      const merged = Object.assign(
        {},
        node.props,
        kids.length || !node.props.children
          ? { children: kids.length ? kids : node.props.children }
          : {},
      )
      return expand(node.type(merged), depth + 1)
    }
    return { type: node.type, props: node.props, children: expand(node.children, depth) }
  }
  const render = (comp, props) => {
    React.reset()
    calls.length = 0
    return expand(panelTest[comp](props))
  }
  return {
    panelTest,
    render,
    calls,
    env,
    React,
    expand,
    setReply: (r) => {
      fetchReply = r
    },
  }
}

const text = (node) =>
  node == null || node === false || node === true
    ? ''
    : typeof node !== 'object'
      ? String(node)
      : Array.isArray(node)
        ? node.map(text).join('')
        : text(node.children)
const findAll = (node, pred, out = []) => {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const n of node) findAll(n, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  findAll(node.children, pred, out)
  return out
}

const st = (over = {}) => ({
  ok: true,
  modules: [
    { id: 'mood', running: 'builtin' },
    { id: 'purpose', running: 'builtin' },
    { id: 'memory', running: 'builtin' },
  ],
  mood: {
    value: 72,
    label: '心情不错',
    reason: '主人夸她可爱',
    emotions: { curious: 0.4, amused: 0.7 },
    emotionsAt: Date.now(),
    emotionsItems: [
      { key: 'curious', label: '好奇', icon: '🤔', valence: 0.3, arousal: 0.6, value: 0.4 },
      { key: 'amused', label: '好笑', icon: '😄', valence: 0.6, arousal: 0.7, value: 0.7 },
      { key: 'lonely', label: '寂寞', icon: '😔', valence: -0.6, arousal: 0.3, value: 0 },
    ],
    emotionTop: { key: 'amused', label: '好笑', icon: '😄', value: 0.7 },
  },
  speakUp: { count: 1, reminders: [] },
  purpose: {
    available: true,
    enabled: true,
    carrier: 'chat',
    petFallbackToChat: true,
    pacing: 'default',
    dailyMax: 20,
    quietStart: '23:00',
    quietEnd: '08:00',
    awakeFrom: 8,
    awakeTo: 23,
    status: {
      drives: { connect: 0.4, share: 0.3 },
      motives: [{ id: 'e1', text: '想知道考试结果', phase: 'ready', reason: '昨晚提到考试', strength: 63 }],

      moods: { lonely: 0.9 },
      lastEmotion: 'lonely',
      lastEmotionLabel: '寂寞',
      lastEmotionText: '想你了',
      goals: [],
      materialCount: 1,
      observationCount: 0,
      goalCount: 0,
      candidateCount: 1,
      countToday: 1,
      dailyMax: 20,
      lastOutcome: 'sent',
      nextFireText: '10 分钟后',
    },
  },
  ...over,
})

const draft = (over = {}) => ({
  mood: { enabled: true, halfLifeHours: 3, base: 60, judge: false, emotions: [] },
  memory: { adaptStyle: true },
  ext: { purpose: { enabled: true } },
  speakUp: {},
  ...over,
})

test('心情页区分状态指标和当前情绪，不展示没有强度的预设项', () => {
  const { render } = loadPanel()
  const tree = render('Mood', { st: st(), draft: draft(), setDraft: () => {}, toast: () => {} })
  const all = text(tree)
  assert.match(all, /此刻的情绪/, '要有情绪卡')
  assert.match(all, /好笑/, '情绪项名字要出现')
  assert.match(all, /好奇/)
  assert.doesNotMatch(all, /寂寞/)
  assert.match(all, /心情状态/)
  assert.match(all, /现在最明显/, '最强项要单独点出来')
  assert.match(all, /70%/, '情绪强度按百分比展示')
  const bars = findAll(tree, (n) => n.props && n.props.className?.split(' ').includes('ab-mood'))
  assert.equal(bars.length, 3, '一个总体心情值和两个活跃情绪')
})

test('心情页的自定义情绪编辑器默认收起', () => {
  const { render } = loadPanel()
  const tree = render('Mood', { st: st(), draft: draft(), setDraft: () => {}, toast: () => {} })
  const all = text(tree)
  assert.match(all, /自定义情绪/)
  const trigger = findAll(tree, (n) => n.type === 'button' && text(n) === '自定义情绪')[0]
  assert.equal(trigger.props['aria-expanded'], false, '编辑器默认折叠')
})

test('心情项编辑器：能改名/调正负强弱/增删/恢复出厂（默认五项主情绪）', () => {
  const { panelTest, render } = loadPanel()
  let next = null
  const tree = render('EmotionEditor', {
    value: [
      { key: 'curious', label: '好奇', icon: '🤔', valence: 0.3, arousal: 0.6 },
      { key: 'lonely', label: '寂寞', icon: '😔', valence: -0.6, arousal: 0.3 },
    ],
    onChange: (list) => {
      next = list
    },
    disabled: false,
  })
  const all = text(tree)
  for (const label of ['添加一项', '恢复默认情绪', '上移', '下移', '删除', '正负', '强弱']) {
    assert.match(all, new RegExp(label), `编辑器缺少「${label}」`)
  }

  const ranges = findAll(tree, (n) => n.type === 'input' && n.props && n.props.type === 'range')
  assert.equal(ranges.length, 4, '两项 × 正负/强弱 = 4 条滑块')

  const inputs = findAll(
    tree,
    (n) => n.type === 'input' && n.props && typeof n.props.onChange === 'function',
  )
  const nameInput = inputs.find((n) => n.props.value === '好奇')
  assert.ok(nameInput, '找不到名字输入框')
  nameInput.props.onChange({ target: { value: '雀跃' } })
  assert.equal(next[0].label, '雀跃', '改名写回')
  assert.equal(next[1].label, '寂寞', '别的项不动')

  assert.equal(panelTest.EMOTION_DEFAULTS.length, 5)
  assert.ok(panelTest.EMOTION_KEY_RE.test('happy'), '键名规则可用')
})

test('心情项编辑器：添加一项会生成唯一键，删除至少留一项', () => {
  const { render } = loadPanel()
  let next = null
  const value = [{ key: 'curious', label: '好奇' }]
  const tree = render('EmotionEditor', {
    value,
    onChange: (l) => {
      next = l
    },
    disabled: false,
  })
  const buttons = findAll(tree, (n) => n.type === 'button')
  const add = buttons.find((n) => text(n.children).includes('添加一项'))
  assert.ok(add, '找不到「添加一项」按钮')
  add.props.onClick()
  assert.equal(next.length, 2)
  assert.equal(new Set(next.map((e) => e.key)).size, 2, '新键不重复')
  assert.ok(next[1].key !== 'curious')

  const del = buttons.find((n) => text(n.children).includes('删除'))
  assert.equal(del.props.disabled, true, '只剩一项时删除要禁用')
})

test('心情页：情绪数据读 st.mood.emotionsItems，不再读目的引擎的 status.moods', () => {
  const { render } = loadPanel()

  const tree = render('Mood', {
    st: st({
      purpose: { ...st().purpose, enabled: false, status: { ...st().purpose.status, moods: {} } },
    }),
    draft: draft(),
    setDraft: () => {},
    toast: () => {},
  })
  const all = text(tree)
  assert.match(all, /此刻的情绪/)
  assert.match(all, /好笑/)
})

test('心情页：历史从 /mood/history 拉（/state 已剥掉 history，过去这段渲染不出来）', () => {
  const moodSrc = readClientFile('../packages/modules/mood/web/Panel.tsx')
  assert.match(moodSrc, /<MoodHistory bot=\{selectedBot\}/)
  assert.match(readClientFile('core/ui/MoodHistory.tsx'), /\/mood\/history/, '心情页要主动拉 /mood/history')
  assert.doesNotMatch(moodSrc, /st\.mood\.history/, '不能再指望 /state 带 history')
})

test('目的引擎页：不再画心情进度条，只留「上一轮的情绪」', async () => {
  const { render, setReply, React, expand, panelTest } = loadPanel()

  setReply({ ok: true, purpose: st().purpose })
  render('PurposeStatus', { toast: () => {}, part: 'view' })
  await new Promise((resolve) => setImmediate(resolve))
  React.reset()
  const props = { toast: () => {}, part: 'view', showMood: true }
  const card = expand(panelTest.PurposeStatus(props))
  const toggle = findAll(card, (n) => n.type === 'button' && 'aria-expanded' in n.props)[0]
  assert.equal(toggle.props['aria-expanded'], true, '主动私聊中的目的引擎默认展开')
  const all = text(card)
  assert.doesNotMatch(all, /各种心情现在的强弱/, '旧的心情进度条说明要消失')
  assert.match(all, /寂寞/, '上一轮的瞬时情绪照常显示（提示词/桌宠辉光用）')

  assert.match(all, /今日尝试.*1.*20/)
  assert.match(all, /上轮已发送/)
  assert.match(all, /最近惦记的事.*想知道考试结果/)
  assert.doesNotMatch(all, /驱力|目标假设|置信/)
  React.reset()
  const off = text(expand(panelTest.PurposeStatus({ ...props, showMood: false })))
  assert.match(off, /想知道考试结果/)
  assert.doesNotMatch(off, /上一轮的情绪|寂寞|心情/)
})
