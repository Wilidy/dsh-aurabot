import { registerMoodTests } from './per-bot-mood-overview-mood.cases.js'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cleanupDir } from '../helpers/cleanup.js'
import { clientBundleText, injectExports, PanelScript } from '../helpers/client-bundle.js'

function withTempDataDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-mood-bots-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  return dir
}

function makeMockReact() {
  let states = []
  const refs = []
  const effects = []
  const cleanups = []
  let stateIdx = 0
  let refIdx = 0
  const React = {
    Fragment: Symbol('Fragment'),
    Component: class {},
    memo: (fn) => fn,
    createElement(type, props, ...children) {
      const flat = children
        .flat(Infinity)
        .filter((c) => c !== null && c !== undefined && c !== false && c !== true)
      return { type, props: props || {}, children: flat }
    },
    useState(init) {
      const i = stateIdx++
      const mounted = states
      if (!(i in mounted)) mounted[i] = typeof init === 'function' ? init() : init
      return [
        mounted[i],
        (v) => {
          mounted[i] = typeof v === 'function' ? v(mounted[i]) : v
        },
      ]
    },
    useRef(init) {
      const i = refIdx++
      if (!(i in refs)) refs[i] = { current: init }
      return refs[i]
    },
    useId: () => 'per-bot-id-' + stateIdx++,
    useLayoutEffect() {},
    useEffect(fn, deps) {
      effects.push({ fn, deps })
    },
    useMemo(fn) {
      return fn()
    },
    useCallback(fn) {
      return fn
    },
    createContext(val) {
      return { Provider: ({ children }) => children, _v: val }
    },
    useContext(ctx) {
      return ctx._v
    },
    reset() {
      stateIdx = 0
      refIdx = 0
      effects.length = 0
    },
    clear() {
      for (const dispose of cleanups.splice(0)) dispose()
      states = []
      refs.length = 0
      effects.length = 0
      stateIdx = 0
      refIdx = 0
    },
    runEffects() {
      const pending = effects.splice(0, effects.length)
      for (const item of pending) {
        const dispose = item.fn()
        if (typeof dispose === 'function') cleanups.push(dispose)
      }
    },
  }
  return React
}

function loadPanelComponents(fetchHandler) {
  const React = makeMockReact()
  const fetchCalls = []
  const store = new Map()
  const storage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  }
  let panelTest = null
  const source = injectExports(clientBundleText(), '{ panelTest: { Overview, Mood } }')
  let loader = null
  const dialogs = []
  const makeEl = (tag) => {
    const el = {
      tag,
      className: '',
      textContent: '',
      children: [],
      attrs: {},
      setAttribute(k, v) {
        this.attrs[k] = v
      },
      append(...nodes) {
        this.children.push(...nodes)
      },
      prepend(...nodes) {
        this.children.unshift(...nodes)
      },
      remove() {},
      addEventListener() {},
      focus() {},
      showModal() {
        dialogs.push(this)
        this.returnValue = 'accept'
        this.onclose?.()
      },
      close(val) {
        this.returnValue = val
        this.onclose?.()
      },
    }
    return el
  }
  const sandbox = {
    window: {
      __ModuleLoader__: {
        load(value) {
          loader = value
        },
      },
      React,
      ReactDOM: { createRoot: () => ({ render() {} }) },
      addEventListener() {},
      removeEventListener() {},
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      confirm: () => true,
    },
    document: {
      getElementById: () => null,
      querySelector: () => ({ append() {} }),
      createElement: makeEl,
      body: { append() {} },
      visibilityState: 'visible',
      addEventListener() {},
      removeEventListener() {},
      documentElement: { setAttribute() {}, removeAttribute() {} },
    },
    localStorage: storage,
    navigator: { clipboard: { writeText: async () => {} } },
    URL,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    AbortController,
    setInterval: () => 0,
    clearInterval() {},
    console,
    fetch: async (url, init) => {
      const method = (init?.method || 'GET').toUpperCase()
      const body = init?.body ? JSON.parse(init.body) : undefined
      fetchCalls.push({ url: String(url), method, body })
      const reply = fetchHandler ? await fetchHandler(String(url), method, body) : { ok: true }
      return {
        ok: true,
        status: 200,
        json: async () => reply,
        text: async () => JSON.stringify(reply),
      }
    },
  }
  sandbox.globalThis = sandbox
  sandbox.window.localStorage = storage
  new PanelScript(source).runInNewContext(sandbox)
  assert.ok(loader, 'client.js 应通过 __ModuleLoader__.load 注册')
  panelTest = loader.factory(() => React).panelTest

  function expand(node) {
    if (!node || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map(expand)
    if (typeof node.type === 'function') {
      return expand(node.type({ ...node.props, children: node.children }))
    }
    return { ...node, children: (node.children || []).map(expand) }
  }
  function findAll(node, pred, out = []) {
    if (!node || typeof node !== 'object') return out
    if (Array.isArray(node)) {
      for (const item of node) findAll(item, pred, out)
      return out
    }
    if (pred(node)) out.push(node)
    for (const child of node.children || []) findAll(child, pred, out)
    return out
  }
  function text(node) {
    if (node == null) return ''
    if (typeof node === 'string' || typeof node === 'number') return String(node)
    if (Array.isArray(node)) return node.map(text).join('')
    if (node.type === 'style') return ''
    return (node.children || []).map(text).join('')
  }
  function render(name, props, { clear = true } = {}) {
    if (clear) React.clear()
    else React.reset()
    return expand(panelTest[name](props))
  }
  return { React, render, findAll, text, fetchCalls, dialogs }
}

registerMoodTests({ withTempDataDir, loadPanelComponents })
