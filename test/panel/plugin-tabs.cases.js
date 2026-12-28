import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { find, findAll, loadPanel as components } from '../helpers/panel-render.js'
import * as recovery from '../../packages/modules/image-recovery/index.ts'

async function open(loadPanel, route, { split = false, stopped = false, voice = true } = {}) {
  const p = loadPanel()
  p.env.location.search = '?aurabotTab=' + encodeURIComponent(route)
  const fetch = p.env.fetch
  p.env.fetch = async (url, opts) => {
    const result = await fetch(url, opts)
    const body = await result.json()
    const state = { ...body }
    if (url.endsWith('/save')) state.bootId = '00000000-0000-4000-8000-000000000000'
    if (body?.modules) {
      state.modules = [
        ...body.modules.map(m => !voice && m.id === 'voice' ? { ...m, baseDisabled: true } : m),
        { id: 'asr', name: '语音识别', builtin: true, enabled: false },
        { id: 'gif-to-grid', name: '图片预处理功能', builtin: true, enabled: true, running: 'builtin',
          settings: [{ key: 'splitLongImages', type: 'boolean', label: '分段阅读过长图片' }] },
        { id: 'image-recovery', name: recovery.name, usage: recovery.usage, builtin: true, locked: true,
          configured: false, enabled: true, running: stopped ? null : 'builtin' },
      ]
    }
    if (body?.config) state.config = { ...body.config, ext: { ...body.config.ext,
      voice: { instances: [{ id: 'extra', label: '副本', enabled: true, config: {} }] },
    } }
    if (body?.instances) state.instances = [
      { id: 'speech', moduleId: 'voice', instance: '', groupId: split ? 'services' : 'root', order: 1 },
      { id: 'copy', moduleId: 'voice', instance: 'extra', groupId: 'services', order: 2 },
      { id: 'listen', moduleId: 'asr', instance: '', groupId: 'root', order: 3 },
      { id: 'image', moduleId: 'gif-to-grid', instance: '', groupId: 'root', order: 4 },
    ]
    return { ...result, json: async () => state }
  }
  p.render()
  await flush()
  p.render()
  await flush()
  return p
}

const entry = (tree, id) => find(tree, n => n.props?.['data-tab'] === id)
const pageOf = tree => find(tree, n => n.props?.['data-page'])
const tabsOf = tree => findAll(pageOf(tree), n => n.props?.role === 'tab')
const action = (tree, name) => find(pageOf(tree), n => n.props?.['aria-label'] === name)

export function registerPluginTabTests({ loadPanel, text }) {
  test('侧栏搜索未添加的记忆或图库时可直接进入添加流程，已有配置不重复展示', () => {
    const page = components(['NavPalette'])
    const mods = [{ id: 'stickers', name: '表情包', configured: false },
      { id: 'memory', name: '记忆', configured: false }]
    const search = (query, instances = []) => page.render('NavPalette', {
      tabs: [], query, mods, tree: { rootId: 'root', groups: [], instances },
      palette: { current: null }, search: { current: null }, paletteIndex: 0,
    }).tree
    assert.match(text(search('表情包')), /添加配置 · 图库插件/)
    assert.match(text(search('群印象')), /添加配置 · 记忆/)
    assert.doesNotMatch(text(search('记忆', [{ moduleId: 'memory' }])), /添加配置/)
    assert.doesNotMatch(text(search('')), /添加配置/)
  })

  test('合并入口搜索可按标签或原插件名直达设置，空查询不列重复入口', async () => {
    const p = await open(loadPanel, 'voice')
    const tabs = find(p.render().raw, n => n.props?.navigation).props.navigation.props.tabs
    const palette = components(['NavPalette'])
    const visited = []
    const search = query => palette.render('NavPalette', {
      tabs, query, plugin: () => null, select: tab => visited.push(tab.id),
      palette: { current: null }, search: { current: null }, paletteIndex: 0,
    }).tree
    const empty = text(search(''))
    assert.match(empty, /语音与识别/)
    assert.match(empty, /图片与视频处理/)
    assert.doesNotMatch(empty, /语音识别|图片上下文恢复/)
    for (const [query, expected] of [['语音合成', 'voice'], ['asr', 'ext:asr'],
      ['图片预处理功能', 'ext:gif-to-grid'], ['图片上下文恢复', 'ext:image-recovery']]) {
      const first = find(search(query), n => n.props?.['data-active'])
      first.props.onClick()
      assert.equal(visited.at(-1), expected)
    }
  })

  test('合并入口的开关和配置保存只改原插件', async () => {
    const voice = await open(loadPanel, 'ext:asr')
    await action(voice.render().tree, '启用插件').props.onClick()
    assert.deepEqual(voice.calls.find(row => row.url.endsWith('/save')).body.modules, { asr: { enabled: true } })
    const images = await open(loadPanel, 'ext:gif-to-grid')
    action(images.render().tree, '分段阅读过长图片').props.onClick()
    const edited = images.render().tree
    const save = find(edited, n => n.type === 'button' && text(n) === '保存设置')
    await save.props.onClick()
    const { body } = images.calls.find(row => row.url.endsWith('/save'))
    assert.equal(body.ext['gif-to-grid'].splitLongImages, true)
    assert.equal(body.ext['image-recovery'], undefined)
  })

  test('合并入口保留语音识别深链、独立开关和额外语音实例，切换走原生路由', async () => {
    const p = await open(loadPanel, 'ext:asr')
    const { tree } = p.render()
    assert.equal(entry(tree, 'voice').props['aria-label'], '语音与识别')
    assert.equal(entry(tree, 'voice').props['aria-current'], 'page')
    assert.equal(entry(tree, 'ext:asr'), null)
    assert.ok(find(tree, n => n.props?.['data-canvas-id'] === 'speech'))
    assert.equal(find(tree, n => n.props?.['data-canvas-id'] === 'listen'), null)
    assert.match(text(entry(tree, 'ext:voice@extra')), /副本/)
    const tabs = tabsOf(tree)
    assert.deepEqual(tabs.map(text), ['语音合成', '语音识别'])
    assert.equal(tabs[1].props['aria-selected'], true)
    assert.match(text(pageOf(tree)), /听语音（语音转文字）/)
    assert.ok(action(tree, '启用插件'))
    tabs[0].props.onClick()
    await flush()
    const next = p.render().tree
    assert.equal(pageOf(next).props['data-page'], 'voice')
    assert.ok(find(next, n => n.props?.['data-canvas-id'] === 'speech'))
    assert.ok(action(next, '停用插件'))
    assert.match(text(pageOf(next)), /说话（文字转语音）/)
    assert.equal(p.calls.some(row => row.url.endsWith('/save')), false)
  })

  test('合并入口不跨分组，不吸收副本，缺失基础语音时保留独立识别入口', async () => {
    for (const options of [{ split: true }, { voice: false }]) {
      const p = await open(loadPanel, 'ext:asr', options)
      const { tree } = p.render()
      assert.equal(entry(tree, 'ext:asr').props['aria-current'], 'page')
      assert.ok(entry(tree, 'ext:voice@extra'))
      assert.equal(tabsOf(tree).length, 0)
    }
  })

  test('合并入口呈现隐藏的图片恢复模块及真实状态，不暴露开关，切回图片预处理可编辑', async () => {
    for (const stopped of [false, true]) {
      const p = await open(loadPanel, 'ext:image-recovery', { stopped })
      const { tree } = p.render()
      assert.equal(entry(tree, 'ext:gif-to-grid').props['aria-label'], '图片与视频处理')
      assert.equal(entry(tree, 'ext:gif-to-grid').props['aria-current'], 'page')
      assert.equal(entry(tree, 'ext:image-recovery'), null)
      assert.ok(find(tree, n => n.props?.['data-canvas-id'] === 'image'))
      const tabs = tabsOf(tree)
      assert.deepEqual(tabs.map(text), ['图片预处理', '图片上下文恢复'])
      const body = find(tree, n => n.props?.role === 'tabpanel')
      assert.equal(body.props['aria-labelledby'], tabs[1].props.id)
      assert.match(text(body), stopped ? /未运行/ : /正在运行/)
      assert.ok(find(body, n => n.props.dangerouslySetInnerHTML?.__html?.includes('保留文字历史')))
      assert.equal(action(tree, '停用插件'), null)
      assert.equal(action(tree, '启用插件'), null)
      tabs[0].props.onClick()
      await flush()
      const next = p.render().tree
      assert.equal(pageOf(next).props['data-page'], 'ext:gif-to-grid')
      assert.match(text(pageOf(next)), /分段阅读过长图片/)
      assert.ok(action(next, '停用插件'))
    }
  })
}
