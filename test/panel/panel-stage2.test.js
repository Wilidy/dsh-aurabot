import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadPanel as load, find, findAll, text } from '../helpers/panel-render.js'

import { readClientSource as CLIENT } from '../helpers/client-source.js'
const loadPanel = () =>
  load([
    'TABS',
    'TAB_MODS',
    'NAV_GROUPS',
    'NAV_ALIAS',
    'Voice',
    'VoiceTab',
    'VoiceServiceFields',
    'Asr',
    'Manage',
    'Card',
    'usePanelSubview',
  ])

test('TABS：有 manage 无独立 asr，翻唱、语音识别、订阅依次排列，移除自定义服务', () => {
  const { panelTest } = loadPanel()
  const ids = panelTest.TABS.map((t) => t.id)
  assert.ok(ids.includes('manage'), 'TABS 要有 manage（管理功能）')
  assert.ok(!ids.includes('asr'), 'TABS 不能再有独立 asr 页')
  const manage = panelTest.TABS.find((t) => t.id === 'manage')
  assert.equal(manage.label, '管理功能')
  assert.ok(!panelTest.TAB_MODS.asr, 'TAB_MODS 要删掉 asr')
  assert.ok(panelTest.TAB_MODS.voice.includes('voice'), 'voice 页还挂在 voice 模块上')

  const home = panelTest.NAV_GROUPS.find((g) => g.id === 'home')
  const services = panelTest.NAV_GROUPS.find((g) => g.id === 'services')
  assert.ok(home.tabs.includes('manage'), 'home 组要收 manage')
  assert.ok(!services.tabs.includes('asr'), 'services 组不能再有 asr')
  assert.ok(services.tabs.includes('voice'), 'services 组保留 voice')
  assert.equal(
    services.tabs.indexOf('ext:asr'),
    services.tabs.indexOf('song') + 1,
    'ext:asr 位于翻唱正下方',
  )
  const start = services.tabs.indexOf('song')
  assert.deepEqual(Array.from(services.tabs.slice(start, start + 4)), [
    'song', 'ext:asr', 'ext:subscriptions',
  ])
  const grouped = new Set(panelTest.NAV_GROUPS.flatMap((g) => g.tabs))
  assert.ok(grouped.has('manage'), 'manage 必须出现在某个分组里')

  assert.ok(!Object.hasOwn(panelTest.NAV_ALIAS, 'asr'), 'NAV_ALIAS 不能再有 asr 别名')
  assert.match(panelTest.NAV_ALIAS['ext:asr'], /语音识别/, 'ext:asr 别名包含「语音识别」')
  assert.match(
    panelTest.NAV_ALIAS['ext:asr'],
    /听语音|转文字|asr/,
    'ext:asr 别名包含听语音/asr 检索词',
  )
  assert.match(panelTest.NAV_ALIAS.manage, /管理功能/, 'manage 要有自己的别名')
})

test('语音页注册：curTab.voice 映射到 VoiceTab（不再是裸 Voice），TAB_KEYS 也没有 asr', () => {
  const src = CLIENT()
  assert.match(src, /voice:\s*VoiceTab\s*[,}]/, '页面表里 voice 要映射到 VoiceTab 子视图外壳')

  assert.match(src, /manage: Manage,/, '页面表里要注册 manage')
  assert.ok(!/\basr: Asr\b/.test(src), '页面表里不能再有 asr: Asr')
  assert.ok(!/TAB_KEYS = \{[^}]*\basr\b/.test(src), 'TAB_KEYS 里不能有 asr')
})

const voiceSt = { config: { voice: { engine: 'windows' } }, voice: { edgeInstalled: false } }
const voiceDraft = { voice: { engine: 'windows' }, song: {}, modules: {} }

test('VoiceTab：单视图下拉供应商（无四按钮标签），默认 VoxCPM 第一项，不打 ASR 请求', () => {
  const p = loadPanel()
  const { tree } = p.render('VoiceTab', {
    st: voiceSt,
    draft: { voice: { engine: 'voxcpm', voxcpm: {} }, song: {}, modules: {} },
    setDraft() {},
    toast() {},
    reload() {},
    go() {},
  })
  const t = text(tree)
  assert.match(t, /说话（文字转语音）/, '要有语音合成卡')
  assert.match(t, /选择供应商/, '第一项为选择供应商')
  assert.ok(!t.includes('听语音（语音转文字）'), '语音页不再渲染 Asr 卡')
  assert.ok(!t.includes('扩展服务'), '移除扩展服务标签')
  assert.ok(!t.includes('语音识别设置'), '移除语音识别设置按钮')
  assert.equal(
    findAll(tree, (n) => n.props && n.props.role === 'tab').length,
    0,
    '无子视图 tablist',
  )
  assert.ok(
    !p.calls.some((c) => c.url.includes('asr')),
    `语音页不发 ASR 请求：${p.calls.map((c) => c.url).join(',')}`,
  )
  assert.equal(p.intervals.filter((i) => i.ms === 5000).length, 0, '语音页不起 5 秒 ASR 轮询')
})

test('语音暂停时能编辑音色，试听入口按分组提示，不会误发请求', () => {
  const panel = loadPanel()
  const { tree } = panel.render('VoiceTab', {
    st: voiceSt, draft: voiceDraft, runtimeHint: '请先启用所属分组。',
    setDraft() {}, toast() {}, reload() {}, go() {},
  })
  assert.match(text(tree), /请先启用所属分组/)
  assert.ok(find(tree, n => n.type === 'button' && text(n) === '播放试听')?.props.disabled)
  assert.ok(find(tree, n => n.props?.['aria-label'] === '选择供应商'))
  assert.equal(panel.calls.some(item => item.url.includes('/voice/test')), false)
})

test('选择 Fish 供应商可直接配置 Fish API Key 且不启动识别', () => {
  const p = loadPanel()
  const { tree } = p.render('VoiceTab', {
    st: voiceSt,
    draft: { ...voiceDraft, voice: { engine: 'fish-free' } },
    setDraft() {
      assert.fail('只看服务不该改设置')
    },
    toast() {},
    reload() {},
    go() {},
  })
  const key = find(tree, (n) => n.props['aria-label'] === 'Fish API Key')
  assert.equal(key?.props.type, 'password')
  assert.ok(text(tree).includes('音色 ID'))
  assert.ok(!p.calls.some((c) => c.url.includes('asr') || c.url.includes('/voice/test')))
  assert.equal(p.intervals.length, 0)
})

test('Breeze 服务的音色在前，签到单独展开；本地模式不出现账户选项', () => {
  for (const mode of ['cloud', 'local']) {
    const p = loadPanel()
    const draft = { ...voiceDraft, voice: { engine: 'breeze', breeze: { mode } } }
    const { raw } = p.render('VoiceServiceFields', {
      id: 'breeze',
      st: voiceSt,
      draft,
      setDraft() {},
      toast() {},
      reload() {},
    })
    const fold = (title) => find(raw, (n) => n.type === 'details' && text(n.children[0]) === title)
    assert.ok(fold('Breeze 声音微调'))
    const quota = fold('每日额度与签到')
    if (mode === 'cloud') {
      assert.ok(find(raw, (n) => n.props?.label === '音色 id'))
      assert.equal(quota?.props.open, true)
      assert.ok(find(quota, (n) => n.props?.label === '自动领每日额度'))
      assert.ok(!find(quota, (n) => n.props?.label === '音色 id'))
    } else {
      assert.equal(quota, null)
      assert.equal(
        find(raw, (n) => n.props?.label === '账号密码'),
        null,
      )
    }
  }
})

test('Asr：独立渲染于语音识别插件页，含 AsrStatus 首查与 5 秒轮询', () => {
  const p = loadPanel()
  const { tree } = p.render('Asr', { draft: voiceDraft, setDraft() {}, toast() {} })
  const t = text(tree)
  assert.match(t, /听语音（语音转文字）/, '要有 Asr 卡')
  assert.ok(!t.includes('打开语音识别插件'), '已在语音识别插件页内，不再出现冗余跳转按钮')
  assert.ok(
    p.calls.some((c) => c.url.endsWith('/voice/asr-status')),
    'AsrStatus 要发 ASR 状态查询',
  )
  assert.ok(
    p.intervals.some((i) => i.ms === 5000),
    'AsrStatus 的 5 秒轮询要在挂载时起',
  )
})

test('usePanelSubview：子视图持久化与回退行为正常', () => {
  const p = loadPanel()
  const key = 'aurabot.voice-view'
  for (const [saved, expected] of [
    ['send', 'send'],
    ['listen', 'listen'],
    ['services', 'services'],
    ['invalid', 'send'],
  ]) {
    const fresh = loadPanel()
    fresh.store.set(key, saved)
    const [selected, select] = fresh.panelTest.usePanelSubview(key, 'send', ['listen', 'services'])
    assert.equal(selected, expected)
    select('listen')
    assert.equal(fresh.store.get(key), 'listen')
  }
})

test('聊天命令列表只显示名称、描述和来源，别名留在详情页', async () => {
  const ui = load(['CommandList'])
  const props = { st: { modules: [{ id: 'owner-commands', name: '主人命令' }] }, go() {} }
  const command = { name: '将此群添加至白名单', description: '放行当前群', module: 'owner-commands',
    aliases: ['把这个群加到白名单'] }
  ui.setReply({ list: [command] })
  ui.render('CommandList', props)
  await new Promise(resolve => setImmediate(resolve))
  const { tree } = ui.render('CommandList', props)
  assert.deepEqual(findAll(tree, n => n.type === 'td').map(text), [command.name, command.description, '主人命令'])
})

test('插件依赖缺失和已安装都能点击搜索，只有缺失时显示警告', () => {
  const ui = load(['PluginRequirements'])
  for (const missing of [true, false]) {
    const row = { label: '网上冲浪', query: 'shangxueink/bilibili-browse', missing }
    let query
    const { tree } = ui.render('PluginRequirements', { rows: [row], search: q => { query = q } })
    assert.equal(text(tree), (missing ? '未安装' : '已安装') + row.label)
    assert.equal(Boolean(find(tree, n => n.props?.['data-missing'])), missing)
    find(tree, n => n.type === 'button').props.onClick()
    assert.equal(query, row.query)
  }
})

test('Manage：展示命令、工具和 XML 渲染器，工具折叠摘要包含名称和描述', async () => {
  const p = loadPanel()
  const props = { st: { modules: [] }, go() {} }

  const { tree } = p.render('Manage', props)
  const tabs = findAll(tree, (n) => n.props?.role === 'tab')
  assert.equal(tabs[0].props['aria-selected'], true)
  assert.deepEqual(tabs.map(text), ['聊天命令', 'AI 工具', 'XML 渲染器'])
  tabs[1].props.onClick()
  p.React.reset()
  const tools = find(p.panelTest.Manage(props), n => n.type?.name === 'ManageTools')
  assert.equal(tools.props.visible, true)
  const pane = load(['ManageTools'])
  pane.setReply({
    ok: true,
    tools: [
      {
        instance: 'demo',
        name: 'lookup',
        description: '查询成员',
        plugin: '示例',
        input: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
        output: { type: 'boolean' },
      },
    ],
  })
  pane.render('ManageTools', tools.props)
  await new Promise((resolve) => setImmediate(resolve))
  const entry = find(pane.render('ManageTools', tools.props).tree, (n) => n.props?.className === 'ab-tool-entry')
  assert.ok(entry)
  assert.equal(entry.props.open, undefined)
  assert.equal(text(find(entry, (n) => n.type === 'summary')), 'lookup查询成员')
  assert.match(text(entry), /输入参数.*id.*必填.*输出参数.*boolean/s)
  const blocks = findAll(entry, (n) => n.type === 'pre')
  assert.deepEqual(blocks.map((n) => n.props['aria-label']), ['输入参数 JSON', '输出参数 JSON'])
  assert.deepEqual(blocks.map((n) => JSON.parse(text(find(n, (child) => child.type === 'code')))), [
    { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    { type: 'boolean' },
  ])
})

test('语音发送频率卡默认展开，低频参数归在同一张可折叠卡', () => {
  const p = loadPanel()
  const { raw } = p.render('Voice', { st: voiceSt, draft: voiceDraft, setDraft() {}, toast() {} })
  const card = find(raw, (n) => n.props?.title === '什么时候发语音')
  assert.equal(card.props.collapsible, true)
  assert.notEqual(card.props.defaultOpen, false)
  assert.deepEqual(
    findAll(card, (n) => n.props?.label).map((n) => n.props.label),
    ['短回复变语音的概率', '多短算短回复', '表情和语音分开发'],
  )
})

test('Card 折叠行为：defaultOpen=false 时 children 不渲染；点标题展开后出现', () => {
  const p = loadPanel()
  const props = { title: '什么时候发语音', desc: '折叠描述', collapsible: true, defaultOpen: false }
  let { tree } = p.render('Card', props, '低频参数内容')
  assert.ok(!text(tree).includes('低频参数内容'), '折叠时 children 不能进树（不渲染、不注册控件）')
  const trigger = (node) => find(node, (n) => n.type === 'button' && text(n) === props.title)
  assert.equal(trigger(tree).props['aria-expanded'], false)
  assert.ok(!text(tree).includes('折叠描述'), '折叠时连 desc 都不该渲染')

  const head = trigger(tree)
  assert.equal(typeof head.props.onClick, 'function', '可折叠卡的标题要可点')
  head.props.onClick()
  ;({ tree } = p.render('Card', props, '低频参数内容'))
  assert.ok(text(tree).includes('低频参数内容'), '展开后 children 要渲染')
  assert.equal(trigger(tree).props['aria-expanded'], true)
  assert.match(text(tree), /折叠描述/, '展开后 desc 也出现')
  ;({ tree } = p.render('Card', { title: '普通卡' }, '普通内容'))
  assert.ok(text(tree).includes('普通内容'), '普通卡不折叠')
})
