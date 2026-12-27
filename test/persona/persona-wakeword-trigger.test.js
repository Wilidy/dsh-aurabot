import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'
import { clientBundleText, injectExports, PanelScript } from '../helpers/client-bundle.js'
import { normalize } from '../../src/core/config/index.ts'
import { savePersona } from '../../src/persona/personas.ts'
import { createIncomingMessages } from '../../packages/modules/chat/events/message.ts'
import { targetOfBot } from '../../src/core/bot/index.ts'

function withTempDataDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-wakeword-trigger-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  return dir
}

function renderBundleComponent(exportName, props) {
  let loader
  const instances = new Map()
  let active = null
  const React = {
    createContext: (value) => ({ value }),
    useContext: (context) => context.value,
    Component: class {},
    Fragment: 'fragment',
    createElement: (type, p, ...children) => ({ type, props: p || {}, children }),
    useState(init) {
      const inst = active
      const i = inst.cursor++
      if (!(i in inst.cells)) inst.cells[i] = typeof init === 'function' ? init() : init
      return [
        inst.cells[i],
        (v) => {
          inst.cells[i] = typeof v === 'function' ? v(inst.cells[i]) : v
        },
      ]
    },
    useRef(init) {
      const inst = active
      const i = inst.cursor++
      if (!(i in inst.cells)) inst.cells[i] = { current: init }
      return inst.cells[i]
    },
    useEffect() {},
    useLayoutEffect() {},
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    memo: (fn) => fn,
  }
  const source = injectExports(clientBundleText(), `{ ${exportName} }`)
  new PanelScript(source).runInNewContext({
    structuredClone,
    window: {
      __ModuleLoader__: {
        load: (v) => {
          loader = v
        },
      },
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    fetch: async () => ({ json: async () => ({ ok: true }) }),
    setTimeout,
    clearTimeout,
  })
  const Comp = loader.factory(() => React)[exportName]
  function expand(node, path = 'root', depth = 0) {
    if (!node || typeof node !== 'object' || depth > 24) return node
    if (Array.isArray(node))
      return node.map((item, idx) => expand(item, `${path}[${idx}]`, depth + 1))
    if (typeof node.type === 'function') {
      const key = `${path}/${node.type.name || 'fn'}#${node.props?.key ?? ''}`
      let inst = instances.get(key)
      if (!inst) {
        inst = { cells: [], cursor: 0 }
        instances.set(key, inst)
      }
      const prev = active
      active = inst
      inst.cursor = 0
      try {
        const kids = [].concat(node.children ?? []).filter((c) => c !== undefined)
        const merged = Object.assign(
          {},
          node.props,
          kids.length || !node.props.children
            ? { children: kids.length ? kids : node.props.children }
            : {},
        )
        const out = node.type(merged)
        active = prev
        return expand(out, key, depth + 1)
      } catch {
        active = prev
        return { type: node.type, props: node.props, children: [] }
      }
    }
    return {
      ...node,
      children: (node.children || []).map((c, idx) => expand(c, `${path}.${idx}`, depth + 1)),
    }
  }
  return expand({ type: Comp, props, children: [] })
}

function findAll(node, pred, out = []) {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const item of node) findAll(item, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  for (const c of node.children || []) findAll(c, pred, out)
  return out
}

function text(node) {
  if (node == null) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(text).join('')
  if (node.type === 'style') return ''
  return (node.children || []).map(text).join('')
}

test('Spec 63：配置页文案改为“群里叫人格卡唤醒词”，默认开启，全局设置已彻底移除全局唤醒词', () => {
  const cfg = normalize({})
  assert.equal(cfg.chat.triggers.name, true)
  assert.equal(cfg.chat.triggers.forwardName, true)

  const groupTree = renderBundleComponent('Group', {
    draft: cfg,
    setDraft() {},
    setSection() {},
    st: { modules: [] },
    go() {},
  })
  const groupText = text(groupTree)
  assert.match(groupText, /群里叫人格卡唤醒词/)
  assert.match(groupText, /转发记录也能按名字唤醒/)
  assert.doesNotMatch(groupText, /群里叫机器人名字/)
  assert.match(groupText, /使用当前分组命中的人格卡唤醒词/)
  const nameSwitch = findAll(groupTree, (n) => n.props?.role === 'switch' && n.props['aria-label'] === '群里叫人格卡唤醒词')[0]
  assert.ok(nameSwitch, '应存在“群里叫人格卡唤醒词”开关')
  assert.equal(nameSwitch.props['aria-checked'], true, '默认开启')

  const globalTree = renderBundleComponent('GlobalAccess', {
    draft: cfg,
    setDraft() {},
    st: { config: cfg, modules: [], providers: [], has: {} },
    toast() {},
    go() {},
    save() {},
    reloadAccounts() {},
  })
  const globalText = text(globalTree)
  assert.doesNotMatch(globalText, /全局唤醒词/)
  assert.doesNotMatch(globalText, /唤醒词/)
})

test('Spec 63：关闭 chat.triggers.name 后人格卡唤醒词不触发，@ 和引用开关不受影响', async (t) => {
  withTempDataDir(t)
  savePersona('miko', {
    name: '星野',
    wakeWords: ['星野', '小星'],
    body: '你是星野。',
  })

  const enqueued = []
  const account = { selfId: '10001' }
  const cancelled = []
  let repliedToBotFlag = false
  let cfg = normalize({
    enabled: true,
    persona: { current: 'miko' },
    wakeWords: ['全局回退词'],
    inboundAccess: { allBots: [{ platform: 'qq', botId: 'bot-a' }] },
    group: {
      proactiveEnabled: false,
      interjectChance: 0,
      engagedEnabled: false,
      quietHours: [0, 0],
    },
    chat: { triggers: { name: false, mention: true, quote: true } },
  })
  const { onMessage } = createIncomingMessages({
    getConfig: () => cfg,
    log: { info() {}, warn() {}, debug() {}, error() {} },
    isDisposed: () => false,
    store: { pnow: () => cfg.persona.current, isBeforeMemoryReset: () => false },
    activity: { selfId: '10001' },
    groups: {
      groupBuf: new Map(),
      groupSaid: new Map(),
      groupEngaged: new Map(),
      groupEngagedRun: new Map(),
      groupInterjects: new Map(),
      groupMusts: new Map(),
    },
    turnGuard: { pending: new Map(), busyTurns: new Map() },
    policy: {
      isMuted: () => false,
      dislikes: () => false,
      random: () => 0.99,
      onActivity() {},
      hooks: {},
      maybeReact: async () => {},
      mood: () => ({ chatty: 1 }),
      memoryScore: () => 0,
    },
    media: {
      faces: { nameOf: () => '' },
      stickers: { collect() {} },
      currentMedia: () => account,
      transcribe: async () => '',
      imagesOf: async () => [],
      animatedNote: () => '',
      quotes: { info: () => null, images: async () => [] },
    },
    conversation: {
      cancelTask: (_room, _user, command) => { if (command) cancelled.push(command) },
      stats: { bump() {} },
      logChat: async () => {},
      refreshFriends() {},
      repliedToBot: () => repliedToBotFlag,
      sendSegments: async () => {},
    },
    enqueue: (chat, content, userId, voice, mode) => {
      enqueued.push({ chatId: chat.chatId, content, mode, voice })
    },
  })

  const bot = { platform: 'qq', id: 'bot-a', selfId: '10001' }
  const target = targetOfBot(bot, 'group', '9001')
  const baseSession = (extra) => ({
    bot,
    target,
    type: 'group',
    channelId: '9001',
    userId: '20002',
    userName: '测试用户',
    authority: 1,
    timestamp: Date.now(),
    messageId: 'm-' + Math.random().toString(36).slice(2),
    ...extra,
  })

  await onMessage(
    baseSession({
      content: '星野你在吗',
      elements: [{ type: 'text', attrs: { content: '星野你在吗' } }],
    }),
  )
  assert.equal(enqueued.length, 0, '关闭后人格卡唤醒词不应触发回复')

  await onMessage(
    baseSession({
      content: '你好',
      elements: [
        { type: 'at', attrs: { id: '10001' } },
        { type: 'text', attrs: { content: ' 你好' } },
      ],
    }),
  )
  assert.equal(enqueued.length, 1, '@ 开关不受 name=false 影响')

  repliedToBotFlag = true
  await onMessage(
    baseSession({
      content: '接着说',
      elements: [
        { type: 'quote', attrs: { id: 'q1' } },
        { type: 'text', attrs: { content: '接着说' } },
      ],
    }),
  )
  assert.equal(enqueued.length, 2, '引用开关不受 name=false 影响')

  cfg.chat.triggers.name = true
  const forward = (...children) => ({ type: 'forward', attrs: {}, children: [{ type: 'message', children }] })
  const words = content => ({ type: 'text', attrs: { content } })
  const history = forward(words('星野，用语音回复'))
  cancelled.length = 0
  await onMessage(baseSession({ elements: [history] }))
  assert.equal(enqueued.length, 3)
  assert.equal(enqueued.at(-1).mode, 'must')
  assert.equal(enqueued.at(-1).voice, undefined)
  cfg.chat.triggers.forwardName = false
  await onMessage(baseSession({ elements: [history] }))
  await onMessage(baseSession({ elements: [forward(words('取消任务'))] }))
  await onMessage(baseSession({ elements: [forward(
    { type: 'at', attrs: { id: bot.selfId } }, { type: 'quote', attrs: { id: 'q1' } },
  )] }))
  assert.equal(enqueued.length, 3)
  assert.deepEqual(cancelled, [])
  await onMessage(baseSession({ elements: [words('星野，不要用语音'), history] }))
  assert.equal(enqueued.length, 4)
  assert.equal(enqueued.at(-1).voice, false)
  assert.deepEqual(cancelled, ['星野，不要用语音'])
})
