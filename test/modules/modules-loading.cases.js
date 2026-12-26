import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { dataDir as storeDir } from '../../src/core/store/index.ts'

export function registerLoadingTests({ mod, until, sleep, priv, sentTo, OWNER, writeMod, echoCode, BOT, modDir }, fixture) {
  test('自己写的模块加载了；同名的替换了内置的；关掉的内置模块没在跑', async () => {
    const echo = await mod('echo')
    assert.equal(echo.running, 'user')
    assert.deepEqual(echo.tools, ['aura-tool-echo_tool'])
    assert.deepEqual(echo.commands, ['echo'])
    const diary = await mod('video')
    assert.equal(diary.running, 'user')
    assert.equal(diary.builtin, true)
    assert.equal(diary.forkedFrom, '2.0.0', '记下了替换时内置模块的版本')
    assert.equal((await mod('asr')).running, null)
    assert.equal((await mod('memory')).running, 'builtin')

    assert.equal((await fixture.fake.call('/video/test-history')).json().mine, true)
    const off = (await fixture.fake.call('/asr/state')).json()
    assert.equal(off.ok, false)
    assert.equal(off.moduleOff, true)

    assert.equal((await fixture.fake.call('/ext/echo/hi')).json().hi, '你好')
  })

  test('清单写了 reloadOnConfig：保存设置后重载，apply 拿到新 config', async () => {
    await until(async () => (await mod('reloady'))?.running)
    const starts = globalThis.__reloadyStarts
    assert.ok(starts >= 1, '模块要先跑起来')

    const saved = await fixture.fake.call('/save', { ext: { reloady: { greet: '新招呼' } } })
    assert.equal(saved.json().ok, true)

    await until(() => globalThis.__reloadyGreet === '新招呼')
    assert.ok(globalThis.__reloadyStarts > starts, '启动次数要增加，说明重载过')
  })

  test('没写 reloadOnConfig：保存设置不重载，内存态保持', async () => {
    const before = await mod('plain')
    await fixture.fake.call('/save', { ext: { plain: { city: '杭州' } } })
    await sleep(400)
    const after = await mod('plain')
    assert.equal(after.startedAt, before.startedAt)
  })

  test('模块接管消息、改写回复、加命令；她的规则里有模块补的话，没有关掉模块的本事', async () => {
    fixture.mock.push(priv('ping'))
    await until(() => sentTo(OWNER).includes('pong'))
    const turns = fixture.fake.turns.length
    await sleep(500)
    assert.equal(fixture.fake.turns.length, turns, '被模块接管的消息不交给她')

    fixture.mock.push(priv('在吗'))
    await until(() => sentTo(OWNER).includes('在呢～'))

    fixture.mock.push(priv('/回声 你好'))
    await until(() => sentTo(OWNER).includes('echo: 你好'))
    assert.ok((await mod('echo')).commands.includes('echo'))
    fixture.mock.push(priv('/video-probe'))
    await until(() => globalThis.__wrote === 1)

    const rules = fixture.fake.variables.get('aurabot_rules_private')()
    assert.match(rules, /你会说回声/)
    assert.doesNotMatch(rules, /你会刷 B 站/, 'B 站模块关着就不说她会刷 B 站')

    const agent = [...fixture.fake.agents.values()].find((a) =>
      String(a.preset).startsWith('aurabot-private'),
    )
    assert.ok(agent.tools.has('aura-tool-echo_tool'))
    assert.ok(!agent.tools.has('aura-tool-bili_watch'))
    assert.ok(agent.tools.has('aura-tool-remember'))
    assert.ok(agent.tools.has('aura-tool-organize_memory'))
  })

  test('静态系统规则只注入一次 Markdown 正文，保留段落并支持撤销', () => {
    for (const kind of ['private', 'social', 'group_owner']) {
      const render = fixture.fake.variables.get('aurabot_rules_' + kind)
      for (let i = 0; i < 2; i++) {
        const text = render()
        assert.match(text, /\n# 测试规则\r?\n\r?\n示例正文/)
        assert.match(text, /空文件头正文\n---\n保留分隔线/)
        assert.doesNotMatch(text, /hidden-example|撤销的规则/)
        assert.equal(text.split('示例正文').length, 2)
      }
    }
  })

  test('面板可以关闭与重新启用人格和表情包，沙盒也有独立开关', async () => {
    await fixture.fake.call('/save', {
      modules: {
        song: { enabled: false },
        stickers: { enabled: false },
        persona: { enabled: false },
      },
    })
    assert.equal((await mod('song')).running, null)
    for (const id of ['stickers', 'persona']) {
      assert.equal((await mod(id)).running, null)
      assert.equal((await mod(id)).locked, false)
    }
    assert.equal((await mod('adapter-sandbox')).locked, false)
    await fixture.fake.call('/save', { modules: { stickers: { enabled: true }, persona: { enabled: true } } })
    assert.equal((await mod('persona')).running, 'builtin')
    await fixture.fake.call('/save', { modules: { song: { enabled: true } } })
    assert.equal((await mod('song')).running, 'builtin')
  })

  test('改了模块文件：几秒内自动重新加载', async () => {
    await sleep(50)
    writeMod('echo', echoCode('pong2'))
    await until(
      async () =>
        (await mod('echo')).startedAt > 0 &&
        (fixture.mock.push(priv('ping')), await sleep(600), sentTo(OWNER).includes('pong2')),
      15000,
    )
  })

  test('替换版写坏了：先用回内置的，面板看得到报错', async () => {
    writeMod('mood', 'export default { id: "mood", setup( {')
    const m = await until(async () => {
      const x = await mod('mood')
      return x.error ? x : null
    }, 15000)
    assert.equal(m.running, 'builtin')
    assert.equal(m.fallback, true)
    assert.ok(fixture.api.mood.label(), '内置的心情照常能用')
  })

  test('安全模式：自己写的一个都不加载，内置的回来', async () => {
    await fixture.fake.call('/save', { safeMode: true })
    assert.equal((await mod('echo')).running, null)
    assert.doesNotMatch(fixture.fake.variables.get('aurabot_rules_private')(), /示例正文/)
    assert.equal((await mod('video')).running, 'builtin')
    await fixture.fake.call('/save', { safeMode: false })
    assert.equal((await mod('echo')).running, 'user')
    assert.equal(fixture.fake.variables.get('aurabot_rules_private')().split('示例正文').length, 2)
    assert.equal((await mod('video')).running, 'user')
  })

  test('新建模块：从模板建，能直接跑', async () => {
    const r = (await fixture.fake.call('/modules/create', { id: 'my-ext', name: '我的扩展' })).json()
    assert.equal(r.ok, true, r.message)
    assert.match(r.prompt, /API\.md/)
    await fixture.fake.call('/save', { modules: { 'my-ext': { enabled: true } } })
    const m = await mod('my-ext')
    assert.equal(m.running, 'user', m.error)
    assert.match(r.file, /index\.ts$/)
    assert.equal(
      m.settings.some((field) => field.key === 'greeting'),
      true,
    )
    assert.equal((await fixture.fake.call('/modules/create', { id: 'Bad Id' })).json().ok, false)
  })

  test('模块设置里的密码不回传给面板', async () => {
    await fixture.fake.call('/save', { ext: { echo: { secret: 'abc123', greet: '嗨' } } })
    const cfg = (await fixture.fake.call('/state')).json().config
    assert.equal(cfg.ext.echo.secret, '')
    assert.equal(cfg.ext.echo.secretSet, true)
    assert.equal(cfg.ext.echo.greet, '嗨')
    await fixture.fake.call('/save', { ext: { echo: { secret: '', greet: '嗨' } } })
    assert.equal(fixture.api.getConfig().ext.echo.secret, 'abc123', '面板传回空串 = 不改')
  })

  test('联动：开放接口要密钥，只能发给白名单，能调模块', async () => {
    assert.equal((await fixture.fake.call('/open/info')).json().ok, false)
    await fixture.fake.call('/save', { bridge: { http: true } })
    const token = (await fixture.fake.call('/bridge/token')).json().token
    assert.match(token, /^ab_/)
    const h = { authorization: 'Bearer ' + token }
    assert.equal(
      (await fixture.fake.call('/open/info', null, { authorization: 'Bearer wrong' })).json().ok,
      false,
    )
    const info = (await fixture.fake.call('/open/info', null, h)).json()
    assert.equal(info.ok, true)
    assert.ok(info.modules.some((m) => m.id === 'echo'))
    assert.equal(
      (
        await fixture.fake.call('/open/send', { target: 'private:123#qq/adapter-onebot', text: 'x' }, h)
      ).json().ok,
      false,
    )
    const r = (await fixture.fake.call('/open/send', { text: '<message>联动发的</message>' }, h)).json()
    assert.equal(r.ok, true)
    await until(() => sentTo(OWNER).includes('联动发的'))
    assert.equal(
      (await fixture.fake.call('/open/call', { module: 'echo', method: 'shout', args: ['hi'] }, h)).json()
        .result,
      'HI',
    )
    assert.equal((await fixture.fake.call('/open/call', { module: 'nope', method: 'x' }, h)).json().ok, false)
    const ev = (await fixture.fake.call('/open/events', null, h)).json()
    assert.ok(ev.list.some((e) => e.type === 'message'))

    assert.equal((await fixture.fake.call('/state')).json().config.bridge.token, '')
    await fixture.fake.call('/save', { bridge: { token: 'hack' } })
    assert.equal(fixture.api.getConfig().bridge.token, token)
  })

  test('联动：别的 DSH 插件能 ctx.get(aurabot)；打开后 DSH 会话有全局工具，她自己的 QQ 会话屏蔽掉', async () => {
    const svc = fixture.fake.ctx.get('aurabot')
    assert.ok(svc && typeof svc.send === 'function')
    assert.equal(svc.use('echo').shout('a'), 'A')
    assert.equal(fixture.fake.ctx.globalTools.size, 0, '默认不挂全局工具')
    await fixture.fake.call('/save', { bridge: { dshTools: true } })
    assert.ok(fixture.fake.ctx.globalTools.has('aura-tool-aurabot_qq_send'))
    const r = await fixture.fake.ctx.globalTools
      .get('aura-tool-aurabot_qq_send')
      .execute({ text: '<message>从 DSH 发的</message>' })
    assert.equal(r.ok, true)
    await until(() => sentTo(OWNER).includes('从 DSH 发的'))

    fixture.mock.push(priv('在吗'))
    const agent = [...fixture.fake.agents.values()].find((a) =>
      String(a.preset).startsWith('aurabot-private'),
    )
    await until(() => agent.denied.has('aura-tool-aurabot_qq_send'))
    await fixture.fake.call('/save', { bridge: { dshTools: false } })
    assert.equal(fixture.fake.ctx.globalTools.size, 0)
  })

  test('改她怎么想、怎么说：群聊决定、提示词、拆条、最终发送、模型、人格、规则、戳一戳都能改', async () => {
    writeMod(
      'hooks-demo',
      `import { h } from 'aurabot'
  export function apply(api) {
    api.on('group/decide', (d, { msg }) => (msg.text.includes('强制回') ? { reply: true, mode: 'must', reason: '模块说要回' } : undefined))
    api.on('prompt', (content) => content.map(part => part.type === 'text' && part.text.includes('钩子测试') ? { ...part, text: part.text + ' [附加背景]' } : part))
    api.on('reply/items', (items) => (items.some((i) => i.value === '钩子收到') ? [...items, { kind: 'text', value: '尾巴' }] : undefined))
    api.on('chat/before-send', (message) => message.map((s) => (s.type === 'text' && s.attrs.content === '第二条' ? h.text('第二条!') : s)))
    api.on('model', (sel, chat) => (chat.kind === 'private' ? { provider: 'fake', model: 'hooked' } : undefined))
    api.on('persona', (t) => t + ' 【模块人格】')
    api.on('rules', (t, kind) => t + ' 【模块规则 ' + kind + '】')
    api.on('poke', async (ev) => { await api.bots.get('adapter-onebot', 'qq').sendPrivateMessage(String(ev.userId), '别戳'); return true })
  }`,
    )
    await until(async () => (await mod('hooks-demo'))?.running === 'user')
    assert.match(fixture.fake.variables.get('aurabot_persona')(), /【模块人格】/)
    assert.match(fixture.fake.variables.get('aurabot_rules_social')(), /【模块规则 social】/)

    fixture.mock.push(priv('钩子测试'))
    await until(() => sentTo(OWNER).includes('尾巴'), 22000)
    assert.ok(sentTo(OWNER).includes('第二条!'), '最终发送被改写')
    const agent = [...fixture.fake.agents.values()].find((a) =>
      String(a.preset).startsWith('aurabot-private'),
    )
    assert.ok(
      agent.events.some((e) => e.type === 'model/selection' && e.data.model === 'hooked'),
      '私聊换成了模块指定的模型',
    )

    fixture.mock.push({
      message_type: 'group',
      sub_type: 'normal',
      group_id: 777,
      user_id: 123456,
      message_id: 99,
      sender: { user_id: 123456, nickname: '群友', card: '群友', role: 'member' },
      message: [{ type: 'text', data: { text: '强制回一下' } }],
    })
    await until(
      () =>
        fixture.mock.calls.some(
          (c) =>
            c.action === 'send_group_msg' &&
            String(c.params.group_id) === '777' &&
            c.params.message.some((s) => s.data?.text === '群里收到'),
        ),
      22000,
    )

    fixture.mock.push({
      post_type: 'notice',
      notice_type: 'notify',
      sub_type: 'poke',
      target_id: Number(BOT),
      user_id: Number(OWNER),
      self_id: Number(BOT),
    })
    await until(() => sentTo(OWNER).includes('别戳'))
    rmSync(modDir('hooks-demo'), { recursive: true, force: true })
    await until(async () => !(await mod('hooks-demo')))
    assert.doesNotMatch(
      fixture.fake.variables.get('aurabot_persona')(),
      /【模块人格】/,
      '模块删掉后改写也撤掉了',
    )
  })

  test('多文件模块：改了哪个文件都重新加载；模块自己装的 npm 包找得到', async () => {
    const d = modDir('multi')
    mkdirSync(join(d, 'lib'), { recursive: true })
    mkdirSync(join(d, 'node_modules', 'fakepkg'), { recursive: true })
    writeFileSync(
      join(d, 'node_modules', 'fakepkg', 'package.json'),
      JSON.stringify({ name: 'fakepkg', type: 'module', main: 'index.js' }),
    )
    writeFileSync(join(d, 'node_modules', 'fakepkg', 'index.js'), "export const x = 'pkg'")
    writeFileSync(join(d, 'lib', 'val.mjs'), "export const v = 'v1'")
    writeMod(
      'multi',
      `import { v } from './lib/val.mjs'
import { x } from 'fakepkg'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
export function apply(api) {
  api.server.get('/val', async () => ({ ok: true, v: v + '-' + x + '-' + readFileSync(join(api.pluginDir, 'data.txt'), 'utf8') }))
}`,
    )
    writeFileSync(join(d, 'data.txt'), 'd1')
    await until(async () => (await fixture.fake.call('/ext/multi/val')).json().v === 'v1-pkg-d1', 15000)
    await sleep(1100)
    writeFileSync(join(d, 'lib', 'val.mjs'), "export const v = 'v2'")
    await until(async () => (await fixture.fake.call('/ext/multi/val')).json().v === 'v2-pkg-d1', 15000)
    assert.ok(!existsSync(join(d, '.aurabot-cache')), '热加载无需在插件目录生成副本')
  })

  test('模拟测试：消息、命令、她的回复都走一遍模块，但不真发到 QQ；工具能直接调', async () => {
    const before = fixture.mock.calls.length
    const r = (
      await fixture.fake.call('/modules/simulate', {
        as: 'owner',
        kind: 'private',
        text: 'ping',
        reply: '<message>在呢</message>',
      })
    ).json()
    assert.equal(r.ok, true)
    assert.match(r.steps.join('\n'), /接管/)
    assert.ok(r.sent.some((s) => s.text === 'pong2'))
    assert.ok(
      r.sent.some((s) => s.text === '在呢～'),
      '她的回复经过了模块改写',
    )
    const c = (
      await fixture.fake.call('/modules/simulate', { as: 'owner', kind: 'private', text: '/echo 你好' })
    ).json()
    assert.match(c.steps[0], /指令 \/echo.*不执行/)
    const priorCount = globalThis.__wrote
    assert.match(
      (await fixture.fake.call('/modules/simulate', { as: 'owner', text: '/video-probe' })).json().steps[0],
      /不执行/,
    )
    assert.equal(globalThis.__wrote, priorCount)
    const tools = (await fixture.fake.call('/modules/tools?as=owner&kind=private')).json()
    assert.equal(tools.level, 'full')
    assert.ok(tools.list.some((t) => t.name === 'aura-tool-echo_tool'))
    const t = (
      await fixture.fake.call('/modules/tool', { as: 'owner', kind: 'private', name: 'echo_tool', args: {} })
    ).json()
    assert.equal(t.result.ok, true)
    const catalog = (await fixture.fake.call('/modules/tool-catalog')).json()
    const instance = catalog.tools.find((tool) => tool.name === 'aura-tool-echo_tool').instance
    const account = catalog.accounts.find(
      (bot) => bot.platform === 'qq' && bot.botId === 'adapter-onebot',
    )
    assert.ok(account)
    const request = {
      ...account,
      instance,
      name: 'aura-tool-echo_tool',
      as: 'other',
      kind: 'group',
      groupId: '777',
      args: {},
    }
    const probe = async (payload) =>
      (await fixture.fake.call('/modules/tool', { ...request, ...payload })).json()
    assert.equal((await probe({})).result.ok, true)
    assert.equal((await probe({ instance: 'wrong-instance' })).ok, false)
    assert.equal((await probe({ selfId: 'changed' })).ok, false)
    assert.equal((await probe({ args: [] })).ok, false)
    assert.equal((await probe({ args: { invalid: 42 } })).ok, false)
    const scoped = (
      await fixture.fake.call(
        '/modules/tools?' +
          new URLSearchParams({ ...account, instance, as: 'other', kind: 'group', groupId: '777' }),
      )
    ).json()
    assert.equal(scoped.target.id, '777')
    assert.equal((await probe({ scopeKey: scoped.scopeKey })).ok, true)
    assert.equal((await probe({ scopeKey: scoped.scopeKey, groupId: '888' })).ok, false)
    assert.ok(scoped.authority <= 1)
    assert.deepEqual(
      scoped.list.map((item) => item.name),
      ['aura-tool-echo_tool'],
    )
    assert.equal(
      fixture.mock.calls.filter((x) => /^send_/.test(x.action)).length,
      fixture.mock.calls.slice(0, before).filter((x) => /^send_/.test(x.action)).length,
      '没有真的发消息',
    )
    assert.ok(existsSync(storeDir('modules', 'API.md')), '扩展接口文档可读')
  })
}
