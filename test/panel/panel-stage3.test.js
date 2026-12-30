import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadPanel, find, findAll, text } from '../helpers/panel-render.js'

const load = () =>
  loadPanel([
    'TABS',
    'TAB_MODS',
    'NAV_GROUPS',
    'NAV_ALIAS',
    'nativePages',
    'pluginTab',
    'pagePlugin',
    'MemoryPage',
    'MemoryTuning',
    'MemoryTab',
    'ExtPage',
    'usePanelSubview',
  ])
const memoryProps = {
  st: { config: { memory: {} }, modules: [{ id: 'memory', running: 'builtin' }] },
  draft: { memory: { vector: {}, rerank: {} } },
  setDraft() {},
  setMemoryView() {},
  toast() {},
}
const platforms = ['aurabot-plugin/bilibili', 'example/douyin', 'example/heybox']
const modules = platforms.map((id) => ({
  id,
  name: id,
  running: 'user',
  description: '软件包摘要',
  usage: '配置 ' + id,
}))
const extProps = {
  embedded: true,
  st: { config: {}, modules },
  draft: {},
  toast() {},
  setDraft() {},
}

test('原生页签分别展示人格、心情和记忆，内容插件按安装包注册', () => {
  const { TABS } = load().panelTest
  const labels = Object.fromEntries(TABS.map((t) => [t.id, t.label]))
  assert.deepEqual([labels.character, labels.mood, labels.memory], ['人格管理', '心情', '记忆'])
  for (const old of ['content', 'bili', 'douyin', 'heybox']) assert.equal(labels[old], undefined)
})

test('模块映射区分人格设置与人物记忆，并能由页签找到所属插件', () => {
  const { pluginTab, pagePlugin, TAB_MODS } = load().panelTest
  assert.equal(pluginTab('persona'), 'ext:persona')
  assert.equal(pagePlugin('ext:persona'), 'persona')
  assert.equal(pagePlugin('character'), undefined)
  assert.equal(pagePlugin('memory'), 'memory')
  assert.ok(TAB_MODS.memory.includes('persona'))
  assert.equal(TAB_MODS.content, undefined)
})

test('内置分组包含心情、人格和记忆，社区内容插件不占固定位置', () => {
  const { NAV_GROUPS } = load().panelTest
  const builtin = NAV_GROUPS.find((g) => g.id === 'builtin')
  assert.ok(NAV_GROUPS.find(g => g.id === 'self').tabs.includes('character'))
  for (const id of ['ext:persona', 'mood', 'memory']) assert.ok(builtin.tabs.includes(id))
  assert.ok(NAV_GROUPS.some((g) => g.id === 'plugins'))
  assert.ok(NAV_GROUPS.every((g) => !g.tabs.includes('content')))
})

test('导航搜索分别能找到人物画像、人格设置和模块市场', () => {
  const { NAV_ALIAS } = load().panelTest
  assert.match(NAV_ALIAS.memory, /画像/)
  assert.match(NAV_ALIAS.character, /人设/)
  assert.match(NAV_ALIAS.market, /社区/)
})

test('内置记忆页绑定 MemoryTab，内容插件通过独立扩展入口进入', () => {
  const { nativePages, MemoryTab, pluginTab } = load().panelTest
  assert.equal(nativePages.memory, MemoryTab)
  for (const id of platforms) {
    assert.equal(pluginTab(id), 'ext:' + id)
    assert.equal(nativePages[id], undefined)
  }
})

test('已保存的 entries 标签指向记忆设置，只读统计且不再重复列出或添加记忆', async () => {
  const p = load()
  p.setReply({ ok: true, bots: [{ key: 'default', botId: 'a', platform: 'satori' }], styles: {}, stats: {} })
  p.render('MemoryTab', { ...memoryProps, memoryView: 'entries' })
  await new Promise(resolve => setImmediate(resolve))
  const { tree } = p.render('MemoryTab', { ...memoryProps, memoryView: 'entries' })
  const tabs = findAll(tree, (n) => n.props?.role === 'tab')
  assert.deepEqual(tabs.map(text), ['人物墙', '群印象', '长期记忆', '时间轴', '记忆设置'])
  assert.equal(tabs[4].props['aria-selected'], true)
  assert.match(text(tree), /记忆提炼模型/)
  assert.ok(p.calls.some((c) => c.url.endsWith('/models')))
  assert.ok(p.calls.some((c) => c.url.includes('/memories?statsOnly=1')))
  assert.doesNotMatch(text(tree), /翻一翻|手动加一条|记忆条目/)
  assert.ok(p.calls.every(c => !c.url.includes('/memory/long-term')))
  assert.ok(p.calls.every((c) => !c.url.includes('/persona/')))
})

test('人物墙按需加载，不再展示独立共享设置', () => {
  const people = load()
  const { tree } = people.render('MemoryTab', { ...memoryProps, memoryView: 'person' })
  assert.ok(!text(tree).includes('关系星图'))
  assert.ok(text(tree).includes('人物墙'))
  assert.ok(people.calls.some((c) => c.url.includes('/persona/overview')))
  assert.doesNotMatch(text(tree), /跨会话记忆|共享范围/)
})

test('记忆标签支持点击并记住选择，旧星图值回到人物页', () => {
  const seen = []
  const p = load()
  const { tree } = p.render('MemoryTab', { ...memoryProps, setMemoryView: (v) => seen.push(v) })
  const tabs = findAll(tree, (n) => n.props?.role === 'tab')
  assert.equal(tabs[0].props['aria-selected'], true)
  for (const tab of tabs) tab.props.onClick()
  assert.deepEqual(seen, ['chats', 'longTerm', 'timeline', 'entries'], '点击当前页签不重复切换')
  for (const [old, expected] of [
    ['starmap', 'person'],
    ['sharing', 'person'],
    ['entries', 'entries'],
    ['longTerm', 'longTerm'],
  ]) {
    const fresh = load()
    fresh.store.set('aurabot.memory-view', old)
    const [value, select] = fresh.panelTest.usePanelSubview('aurabot.memory-view', 'person', [
      'chats',
      'longTerm',
      'timeline',
      'entries',
    ])
    assert.equal(value, expected)
    select('entries')
    assert.equal(fresh.store.get('aurabot.memory-view'), 'entries')
  }
})

test('社区平台页只展示选中的模块，不发其他模块的请求', () => {
  const p = load()
  const { raw } = p.render('ExtPage', { ...extProps, mod: platforms[0] })
  const cards = findAll(raw, (node) => typeof node.props?.usage === 'string')
  assert.deepEqual(
    cards.map((card) => card.props.usage),
    [modules[0].usage],
  )
  assert.equal(p.calls.length, 0)
})

test('已停用的内容插件仍能打开自己的配置，已移除插件给出空状态', () => {
  const mod = { ...modules[0], running: null }
  const p = load()
  const props = { ...extProps, st: { config: {}, modules: [mod] } }
  assert.equal(
    find(p.render('ExtPage', { ...props, mod: mod.id }).raw, (node) => node.props?.usage)?.props
      .usage,
    mod.usage,
  )
  assert.match(text(p.render('ExtPage', { ...props, mod: platforms[1] }).tree), /这个模块没在跑了/)
})

test('平台插件的独立页签可往返解析，并按插件隔离保存草稿', () => {
  const p = load()
  const { pluginTab, pagePlugin, ExtPage } = p.panelTest
  for (const id of platforms) assert.equal(pagePlugin(pluginTab(id)), id)
  const draft = { ext: { [platforms[1]]: { limit: 9 } } }
  const mod = { ...modules[0], defaults: { limit: 1 }, panel: true }
  let updated
  const raw = ExtPage({
    ...extProps,
    draft,
    mod: mod.id,
    st: { modules: [mod], config: {} },
    setDraft: (fn) => {
      updated = fn(draft)
    },
  })
  const custom = find(raw, (n) => typeof n.props?.setSettings === 'function')
  assert.equal(custom.props.draftSettings.limit, 1)
  custom.props.setSettings({ limit: 3 })
  assert.equal(updated.ext[mod.id].limit, 3)
  assert.equal(updated.ext[platforms[1]].limit, 9)
})

test('平台的应用入口只打开本插件注册的页面，停用后不再展示', () => {
  const p = load()
  const go = []
  const props = {
    ...extProps,
    mod: platforms[0],
    go: (tab) => go.push(tab),
    boot: {
      pages: platforms.map((moduleId, i) => ({ moduleId, name: '应用' + i, path: '/app' + i })),
    },
  }
  const { tree } = p.render('ExtPage', props)
  const buttons = findAll(tree, (n) => n.type === 'button' && text(n).startsWith('打开 应用'))
  assert.equal(buttons.length, 1)
  buttons[0].props.onClick()
  assert.deepEqual(go, ['page:/app0'])
  const off = p.render('ExtPage', {
    ...props,
    st: { config: {}, modules: [{ ...modules[0], running: null }] },
  })
  assert.ok(!text(off.tree).includes('打开 应用'))
})

test('记忆高级调优保留向量错误详情、重排和遗忘参数，条目保留期可编辑', async () => {
  const p = load()
  const failedAt = 1700000000000
  p.setReply({
    ok: true,
    stats: { vectorLastError: '测试向量服务离线', vectorLastErrorAt: failedAt },
  })
  p.render('MemoryPage', memoryProps)
  await new Promise((resolve) => setImmediate(resolve))
  const { raw, tree } = p.render('MemoryPage', memoryProps)
  assert.match(text(tree), /聊天流水留多久/)
  assert.ok(text(tree).includes('测试向量服务离线'))
  assert.ok(text(tree).includes(new Date(failedAt).toLocaleString()))
  const tuning = find(raw, (n) => n.type === p.panelTest.MemoryTuning)
  assert.ok(tuning)
  const card = tuning.type(tuning.props)
  assert.ok(card)
  assert.match(card.props.title, /^高级调优/)
  assert.equal(card.props.collapsible, true)
  assert.notEqual(card.props.defaultOpen, false)
  const labels = findAll(card, (n) => n.props?.title)
    .map((n) => n.props.title)
    .join(' ')
  assert.match(labels, /向量/)
  assert.match(labels, /重排/)
  assert.match(labels, /遗忘/)
})
