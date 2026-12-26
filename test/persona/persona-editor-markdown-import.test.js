import { registerMarkdownTests } from './persona-editor-markdown-import-markdown.cases.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Script } from 'node:vm'
import { cleanupDir } from '../helpers/cleanup.js'
import { dialogDocument } from '../helpers/dialog-document.js'
import { clientBundleText, injectExports } from '../helpers/client-bundle.js'
import { parseImportedPersonaMarkdown, serializePersonaFrontMatter } from '../../src/persona/frontmatter.ts'
import { readPersona, savePersona, currentPersona, currentPersonaText, listPersonas } from '../../src/persona/personas.ts'

function withTempDataDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-persona-import-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  return dir
}

test('人格卡外貌描述可跨 Markdown 往返，清空后不会恢复，补全只在本地保存', (t) => {
  withTempDataDir(t)
  const appearance = '银色短发，戴着 "星星" 发夹。\n外套：蓝色。'
  const body = '这里是人格正文。'
  const card = savePersona('look-md', { appearance, body, supplement: '仅本机可见的约束' })
  assert.match(card.raw, /^appearance: /m)
  assert.doesNotMatch(card.raw, /仅本机可见|supplement:/)
  assert.equal(card.supplement, '仅本机可见的约束')
  const parsed = parseImportedPersonaMarkdown('copy.md', card.raw)
  assert.equal(parsed.appearance, appearance)
  assert.equal(parsed.body, body)
  assert.equal(savePersona('look-md', { body }).appearance, appearance)
  assert.equal(savePersona('look-md', { body, appearance: '' }).appearance, '')
  assert.equal(readPersona('look-md').supplement, '仅本机可见的约束')
})

const flush = async () => {
  for (let i = 0; i < 12; i++) await Promise.resolve()
}

function mountPersonaPanel(props, respond, confirm = () => true) {
  let loader
  const instances = new Map()
  let active = null
  let effects = []
  const storage = new Map()
  const calls = []
  const toasts = []
  const React = {
    createContext: (value) => ({ value }),
    useContext: (context) => context.value,
    Component: class {},
    Fragment: 'fragment',
    createElement: (type, props, ...children) => ({ type, props: props || {}, children }),
    useState(initial) {
      const inst = active
      const i = inst.cursor++
      if (!(i in inst.cells)) inst.cells[i] = typeof initial === 'function' ? initial() : initial
      return [
        inst.cells[i],
        (value) => {
          inst.cells[i] = typeof value === 'function' ? value(inst.cells[i]) : value
        },
      ]
    },
    useRef(initial) {
      const inst = active
      const i = inst.cursor++
      if (!(i in inst.cells)) inst.cells[i] = { current: initial }
      return inst.cells[i]
    },
    useEffect(fn, deps) {
      const inst = active
      const i = inst.cursor++
      const old = inst.cells[i]
      if (!old || !deps || deps.some((value, n) => value !== old.deps[n])) {
        effects.push(() => {
          old?.cleanup?.()
          inst.cells[i] = { deps, cleanup: fn() }
        })
      }
    },
    useLayoutEffect(fn, deps) {
      return React.useEffect(fn, deps)
    },
    useMemo: (fn) => fn(),
    useCallback: (fn) => fn,
    memo: (fn) => fn,
  }
  const source = injectExports(clientBundleText(), '{ panelTest: { Persona, PageEdits } }')
  new Script(source).runInNewContext({
    TextDecoder,
    TextEncoder,
    window: {
      __ModuleLoader__: {
        load: (value) => {
          loader = value
        },
      },
    },
    localStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    fetch: async (url, init = {}) => {
      const call = {
        path: String(url).replace('/aurabot/api', ''),
        method: (init.method || 'GET').toUpperCase(),
        body: init.body ? JSON.parse(init.body) : undefined,
      }
      calls.push(call)
      const reply = await respond(call)
      return { json: async () => reply }
    },
    document: dialogDocument(confirm),
    setTimeout,
    clearTimeout,
  })
  const { Persona, PageEdits } = loader.factory(() => React).panelTest
  const edits = new Set()
  PageEdits.value = {
    register(ref) {
      edits.add(ref)
      return () => edits.delete(ref)
    },
    confirmLeave: async () => {
      for (const ref of edits) ref.current.discard()
      return true
    },
  }
  const save = async () => {
    for (const ref of edits) if (!(await ref.current.save())) return false
    return true
  }

  function expand(node, path = 'root') {
    if (!node || typeof node !== 'object') return node
    if (Array.isArray(node)) return node.map((item, idx) => expand(item, `${path}[${idx}]`))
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
      const rendered = node.type({ ...node.props, children: node.children })
      active = prev
      return expand(rendered, key)
    }
    return {
      ...node,
      children: (node.children || []).map((child, idx) => expand(child, `${path}.${idx}`)),
    }
  }
  const fullProps = { ...props, toast: (msg, kind) => toasts.push({ msg, kind }) }
  const render = () => {
    const tree = expand({ type: Persona, props: fullProps, children: [] }, 'root')
    const jobs = effects
    effects = []
    jobs.forEach((fn) => fn())
    return tree
  }
  return { render, calls, storage, toasts, save, edits }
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

registerMarkdownTests({ withTempDataDir, mountPersonaPanel, flush, findAll, text })

test('人格署名和上游信息仅保留在文件，导入和反复编辑不覆盖保留字段，也不进入提示词', (t) => {
  withTempDataDir(t)
  const credit = [
    '# 原始来源',
    'authority: "creator-hidden"',
    'source-url: https://example.com/#/square/test',
    '任意字段: [A, B]',
    'upstream:',
    '  name: 不能改名',
    '  license: "保留  空格"',
    '  referenceImages: ["https://example.com/ignored.jpg"]',
    'extraNotes: |',
    '  第一行',
    '  第二行',
    'custom.tags:',
    '  - 一',
    '  - 二',
    'minRelevance: 0.75',
  ].join('\r\n')
  const raw =
    '\uFEFF--- \r\nname: 小鱼\r\ntags:\r\n  - 可爱\r\n' +
    credit +
    '\r\nwakeWords: [小鱼]\r\n--- \r\n正文'
  const imported = parseImportedPersonaMarkdown('credits.md', raw)
  assert.equal(imported.ok, true)
  assert.equal(imported.body, '正文')
  assert.deepEqual(imported.tags, ['可爱'])
  assert.deepEqual(imported.referenceImages, [])
  assert.equal(imported.authority, undefined)
  savePersona(imported.id, imported)
  for (const name of ['新名字', '再次编辑']) {
    savePersona(imported.id, {
      name,
      body: '新正文',
      tags: ['新标签'],
      sourceHeader: '---\nother: 覆盖\n---',
    })
    const file = readPersona(imported.id)
    assert.ok(file.raw.includes(credit))
    assert.equal(file.raw.split('authority:').length, 2)
    assert.doesNotMatch(file.raw, /可爱|覆盖/)
    assert.equal(file.name, name)
    assert.deepEqual(file.tags, ['新标签'])
    assert.deepEqual(file.wakeWords, ['小鱼'])
    assert.equal(currentPersonaText(imported.id), '新正文')
    assert.doesNotMatch(
      JSON.stringify([currentPersona(imported.id), listPersonas()]),
      /creator-hidden|example.com|不能改名/,
    )
  }
})
test('保留的文件头不能覆盖已编辑的字段或向正文追加内容', () => {
  const text = serializePersonaFrontMatter({
    name: '原名',
    body: '原文',
    sourceHeader: '---\nname: 替换\nwakeWords:\n  - 隐藏\ncustom: 保留\n---\n额外正文',
  })
  assert.match(text, /custom: 保留/)
  assert.doesNotMatch(text, /替换|隐藏|额外正文/)
})
