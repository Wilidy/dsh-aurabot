import assert from 'node:assert/strict'
import { Script } from 'node:vm'
import { clientBundleText, injectExports } from './client-bundle.js'

function makeReact() {
  let effects = null
  let hook = 0
  let state = []
  let root
  return {
    beginRender() {
      effects = []
    },
    commit() {
      const pending = effects
      effects = null
      for (const fn of pending) fn()
    },
    reset(component = root) {
      // Switching root components remounts the hook list in React.
      if (root !== undefined && component !== root) state = []
      root = component
      hook = 0
    },
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    createContext: (value) => ({ value }),
    useContext: (context) => context.value,
    useLayoutEffect(fn) {
      if (effects) effects.push(fn)
      else fn()
    },
    useId: () => 'test-id-' + hook++,
    Fragment: 'fragment',
    Component: class {},
    useState(initial) {
      const i = hook++
      const slots = state
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [
        slots[i],
        (value) => {
          slots[i] = typeof value === 'function' ? value(slots[i]) : value
        },
      ]
    },
    useEffect(fn) {
      if (effects) effects.push(fn)
      else fn()
    },
    useRef: (initial) => ({ current: initial }),
    useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    useCallback: (fn) => fn,
    useMemo: (fn) => fn(),
  }
}

export function loadPanel(names) {
  const source = clientBundleText()
  const script = new Script(injectExports(source, '{ panelTest: { ' + names.join(', ') + ' } }'), {
    filename: 'dist/client.js',
  })
  const store = new Map()
  const calls = []
  let fetchReply = { ok: true }
  const intervals = []
  const React = makeReact()
  const env = {
    TextDecoder,
    TextEncoder,
    AbortController,
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    fetch: async (url, opts = {}) => {
      calls.push({
        url,
        method: opts.method || 'GET',
        body: opts.body ? JSON.parse(opts.body) : null,
      })
      return { json: async () => fetchReply }
    },
    document: { documentElement: { clientWidth: 1280, style: {} }, addEventListener() {}, removeEventListener() {} },
    ResizeObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    window: {
      innerWidth: 1280, setTimeout: () => 0, clearTimeout() {},
      __ModuleLoader__: {
        load(value) {
          env.loader = value
        },
      },
    },
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms })
      return intervals.length
    },
    clearInterval: () => {},
    setTimeout: () => 0,
    clearTimeout: () => {},
  }
  script.runInNewContext(env)
  assert.ok(env.loader, 'client.js 没有走 ModuleLoader.load')
  const { panelTest } = env.loader.factory(() => React)

  const expand = (node, depth = 0) => {
    if (node == null || typeof node !== 'object' || depth > 32) return node
    if (Array.isArray(node)) return node.map((n) => expand(n, depth))
    if (typeof node.type === 'function') {

      const kids = node.children ?? []
      const merged = { ...node.props }
      if (kids.length) merged.children = kids.length === 1 ? kids[0] : kids
      return expand(node.type(merged), depth + 1)
    }
    if (typeof node.type === 'string' && node.props?.ref && typeof node.props.ref === 'object') {
      node.props.ref.current = Object.assign(new EventTarget(), {
        style: { setProperty() {} },
        toggleAttribute() {},
        hasAttribute: name => node.props[name] != null,
        contains: () => false,
        querySelector: () => null,
        querySelectorAll: () => [],
        setAttribute() {},
        removeAttribute() {},
        focus() {},
        closest: () => null,
        showModal() {},
        hidePopover() {},
        close() {},
      })
    }
    return { type: node.type, props: node.props, children: expand(node.children, depth) }
  }

  const render = (comp, props, children) => {
    React.reset(comp)
    React.beginRender()
    calls.length = 0
    const merged = children !== undefined ? Object.assign({}, props, { children }) : props
    const raw = panelTest[comp](merged)
    const tree = expand(raw)
    React.commit()
    return { raw, tree }
  }
  return {
    panelTest,
    React,
    render,
    calls,
    store,
    intervals,
    env,
    setReply: (r) => {
      fetchReply = r
    },
  }
}

export const find = (node, pred) => {
  if (!node || typeof node !== 'object') return null
  if (Array.isArray(node)) {
    for (const n of node) {
      const hit = find(n, pred)
      if (hit) return hit
    }
    return null
  }
  if (pred(node)) return node
  return find(node.children, pred)
}
export const findAll = (node, pred, out = []) => {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const n of node) findAll(n, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  findAll(node.children, pred, out)
  return out
}
export const text = (node) =>
  node == null || node === false || node === true
    ? ''
    : typeof node !== 'object'
      ? String(node)
      : Array.isArray(node)
        ? node.map(text).join('')
        : text(node.children)
