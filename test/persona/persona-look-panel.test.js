import { registerAppearanceTests } from './persona-look-panel-appearance.cases.js'
import { panelElement } from '../helpers/client-bundle.js'
import { dialogDocument } from '../helpers/dialog-document.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { clientBundleText, injectExports, PanelScript } from '../helpers/client-bundle.js'

const source = clientBundleText()
const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}
function mount(component, props, respond) {
  let loader,
    cursor = 0,
    effects = [],
    tree
  const cells = [],
    storage = new Map(),
    calls = []
  const React = {
    createContext: (value) => ({ value }),
    useContext: (context) => context.value,
    Component: class {},
    Fragment: 'fragment',
    createElement: panelElement,
    useState(initial) {
      const i = cursor++
      if (!(i in cells)) cells[i] = typeof initial === 'function' ? initial() : initial
      return [
        cells[i],
        (value) => {
          cells[i] = typeof value === 'function' ? value(cells[i]) : value
        },
      ]
    },
    useRef(initial) {
      const i = cursor++
      if (!(i in cells)) cells[i] = { current: initial }
      return cells[i]
    },
    useEffect(fn, deps) {
      const i = cursor++,
        old = cells[i]
      if (!old || !deps || deps.some((value, n) => value !== old.deps[n]))
        effects.push(() => {
          old?.cleanup?.()
          cells[i] = { deps, cleanup: fn() }
        })
    },
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
  }
  const instrumented = injectExports(
    source,
    '{ panelTest: { PersonaLook, Persona, PersonaImageSettings, PageEdits } }',
  )
  new PanelScript(instrumented).runInNewContext({
    window: {
      __ModuleLoader__: {
        load: (value) => {
          loader = value
        },
      },
    },
    localStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: (key) => storage.delete(key),
    },
    fetch: async (url, init = {}) => {
      const call = {
        path: url.replace('/aurabot/api', ''),
        body: init.body ? JSON.parse(init.body) : undefined,
      }
      calls.push(call)
      return { json: async () => respond(call) }
    },
    FileReader: class {
      readAsDataURL(file) {
        if (file.fail) this.onerror()
        else {
          this.result = file.data
          this.onload()
        }
      }
    },
    document: dialogDocument(() => true),
    setTimeout,
    clearTimeout,
  })
  const panel = loader.factory(() => React).panelTest
  const { PageEdits } = panel
  const edits = new Set()
  PageEdits.value = {
    register(ref) {
      edits.add(ref)
      return () => edits.delete(ref)
    },
    confirmLeave: async () => !edits.size,
  }
  const save = async () => {
    for (const ref of edits) if (!(await ref.current.save())) return false
    return true
  }
  const render = () => {
    cursor = 0
    tree = panel[component](props)
    const jobs = effects
    effects = []
    jobs.forEach((fn) => fn())
    return tree
  }
  const unmount = () => {
    for (const cell of cells) cell?.cleanup?.()
  }
  return { render, unmount, props, calls, storage, edits, save }
}
function nodes(tree) {
  if (Array.isArray(tree)) return tree.flatMap(nodes)
  if (!tree || typeof tree !== 'object') return []
  return [tree, ...nodes(tree.children)]
}
const text = (node) =>
  Array.isArray(node)
    ? node.map(text).join('')
    : node && typeof node === 'object'
      ? text(node.children)
      : String(node ?? '')
const button = (tree, label) => nodes(tree).find((n) => n.type?.name === 'Btn' && text(n) === label)
function editCard(tree, id) {
  const deck = nodes(tree).find(n => n.props?.label === '人格卡').props
  const card = deck.items.find(item => item.id === id)
  button(deck.renderActions(card), '编辑人格').props.onClick()
}
function lookProps() {
  const props = {
    edit: { id: 'a', appearance: '旧外貌' },
    look: { hasImage: true, imageHash: 'one', stale: false },
    saved: true,
    st: { config: { personaLook: { visionModel: { provider: '', model: '' } } } },
    draft: { personaLook: { visionModel: { provider: '', model: '' } }, unrelated: '保留' },
    notices: [],
  }
  props.patch = (p) => {
    props.edit = { ...props.edit, ...p }
  }
  props.setLook = (v) => {
    props.look = typeof v === 'function' ? v(props.look) : v
  }
  props.setDraft = (v) => {
    props.draft = typeof v === 'function' ? v(props.draft) : v
  }
  props.toast = (message) => props.notices.push(message)
  return props
}

registerAppearanceTests({ mount, nodes, lookProps, flush, text, button, editCard })

test('Persona 外貌进入 dirty、草稿和保存请求；保存途中继续编辑仍保持 dirty', async () => {
  let completeSave
  const props = {
    st: { personas: [{ id: 'a', name: 'A', tags: [] }], config: { persona: { current: 'a' } } },
    toast() {},
    reload() {},
    draft: {},
    setDraft() {},
  }
  const ui = mount('Persona', props, ({ path }) => {
    if (path.startsWith('/persona/get'))
      return {
        ok: true,
        persona: { id: 'a', name: 'A', tags: [], body: '测试人格' },
        look: { appearance: '原外貌', imageHash: 'one', source: 'manual' },
      }
    if (path === '/persona/save')
      return new Promise((resolve) => {
        completeSave = resolve
      })
    if (path === '/personas') return { ok: true, list: props.st.personas, current: 'a' }
  })
  ui.render()
  await flush()
  editCard(ui.render(), 'a')
  ui.render()
  await flush()
  let tree = ui.render()
  let look = nodes(tree).find((n) => n.type?.name === 'PersonaLook')
  look.props.patch({ appearance: '新外貌', appearanceSource: 'manual', appearanceDirty: true })
  tree = ui.render()
  assert.equal(JSON.parse(ui.storage.get('aurabot.persona.draft.a')).appearance, '新外貌')
  const saving = ui.save()
  await flush()
  assert.equal(ui.calls.find((c) => c.path === '/persona/save').body.appearance, '新外貌')
  tree = ui.render()
  look = nodes(tree).find((n) => n.type?.name === 'PersonaLook')
  look.props.patch({ appearance: '保存期间修改', appearanceDirty: true })
  tree = ui.render()
  completeSave({ ok: true, look: { imageHash: 'one', stale: false } })
  await saving
  tree = ui.render()
  assert.equal(ui.edits.size, 1)
  assert.equal(
    nodes(tree).find((n) => n.type?.name === 'PersonaLook').props.edit.appearance,
    '保存期间修改',
  )
  assert.equal(JSON.parse(ui.storage.get('aurabot.persona.draft.a')).appearance, '保存期间修改')
  ui.unmount()
})
