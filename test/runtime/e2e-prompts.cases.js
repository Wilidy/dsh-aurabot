import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { personaWakeWords } from '../../src/persona/personas.ts'

export function registerPromptsTests({ priv, OWNER, text, until, sentTo, sleep, grp, mention, BOT }, fixture) {
  test('人格与规则通过提示词变量注入', () => {
    assert.match(fixture.fake.variables.get('aurabot_persona')(), /大肥鱼/)
    assert.match(fixture.fake.variables.get('aurabot_persona')(), /鲸鱼/)
    assert.match(fixture.fake.variables.get('aurabot_rules_social')(), /不能跑命令、不能读写电脑上的文件/)
    assert.match(fixture.fake.variables.get('aurabot_rules_private')(), /主人的私聊/)
  })

  test('主人私聊「在吗」：建会话（完整权限 preset）、按两个 message 元素分两条发回', async () => {
    fixture.mock.push(priv(OWNER, text('在吗')))
    await until(() => sentTo('private', OWNER).length >= 2)
    const msgs = sentTo('private', OWNER).map((c) => c.params.message[0].data.text)
    assert.deepEqual(msgs.slice(0, 2), ['在呢', '刚睡醒 嗯…'])
    const turn = fixture.fake.turns.at(-1)
    assert.equal(turn.preset, 'aurabot-private-long')
    assert.ok(
      fixture.mock
        .sent('set_input_status')
        .some((c) => c.params.user_id === Number(OWNER) && c.params.event_type === 1),
      '等回复时显示正在输入',
    )
    assert.match(
      turn.userText,
      /<message\b[^>]*userId="10000001"[^>]*userName="xiaoming"[^>]*>在吗<\/message>/,
    )
    const ws = fixture.fake.workspaces[0]
    assert.ok(ws && ws.sessionIds.length === 1, '会话放进了 Aurabot 工作区')

    const agent = fixture.fake.agents.get(ws.sessionIds[0])
    assert.ok(!agent.tools.has('aura-tool-qq_send_qzone'), '空间工具只在安装社区包后可用')
    assert.ok(agent.tools.has('aura-tool-chat_whitelist'))
    const tools = [...agent.tools.values()]
    fixture.fake.emit('llm/stream', {
      sessionId: ws.sessionIds[0],
      messages: [{ role: 'user', content: '在吗' }],
      system: '模拟聊天',
      tools: [...tools, { name: 'shell', description: 'host' }],
    }, async function* () {})
    const sample = (await fixture.fake.call('/usage')).json().latestContext
    const visible = tools.filter((t) => t.name.startsWith('aura-tool-') && t.deferLoading !== true)
    assert.equal(sample.available, visible.length)
    assert.equal(sample.parts.speakers, 1)
    assert.equal(sample.parts.system, 2)
    assert.ok(sample.registered >= sample.available && sample.available > 0)
    assert.ok(sample.toolTokens > 0 && sample.toolShare > 0 && sample.toolShare < 1)
    assert.doesNotMatch(JSON.stringify(sample), /在吗|模拟聊天|shell/)
  })

  test('主人私聊处理中改口：新请求得到回复，已过时的结果不再投递', async () => {
    const before = sentTo('private', OWNER).length
    const start = fixture.fake.turns.length
    fixture.privateTaskStarted = false
    fixture.mock.push(priv(OWNER, text('跑个慢任务。')))
    await until(() => fixture.privateTaskStarted, 20000)
    const sid = fixture.api.hub.sessions()[`private:${OWNER}#qq/adapter-onebot`].sessionId
    const agent = fixture.fake.agents.get(sid)
    assert.ok(agent)
    const steerCount = agent.steered.length
    fixture.mock.push(priv(OWNER, text('改成快的。')))
    const replies = () =>
      sentTo('private', OWNER)
        .slice(before)
        .flatMap((c) => c.params.message.filter((s) => s.type === 'text').map((s) => s.data.text))
    await until(() => replies().includes('好 改成快的'), 20000)
    const turns = fixture.fake.turns
      .slice(start)
      .filter((t) => t.reply.includes('慢任务跑完了') || t.reply.includes('好 改成快的'))
    assert.deepEqual(
      turns.map((t) => t.sessionId),
      [sid, sid],
      '改口沿用正在处理原请求的会话',
    )
    assert.equal(fixture.fake.agents.get(sid), agent)
    assert.equal(
      agent.steered.length,
      steerCount,
      '同一发言人改口后，旧回复失效，新请求由同一 agent 的后续轮次处理',
    )
    assert.ok(!replies().includes('慢任务跑完了'))
  })

  test('系统会话超时会及时返回，晚到的回复不会发到 QQ', async () => {
    const start = Date.now()
    await assert.rejects(
      fixture.api.hub.runSystemTurn('timeout-test', '超时测试', '慢慢想', { timeoutMs: 50 }),
      /等太久/,
    )
    assert.ok(Date.now() - start < 1500)
    await assert.rejects(
      fixture.api.hub.runSystemTurn('timeout-test', '超时测试', '下一轮', { timeoutMs: 50 }),
      /冷却中/,
    )

    assert.deepEqual(fixture.fake.workspaces.map(w => w.title), ['aurabot'])
    const toolWs = () => fixture.fake.workspaces[0]
    const before = toolWs().sessionIds.length
    const keyed = await fixture.api.hub.runSystemTurn('timeout-test', '另一种用途', '三', {
      timeoutMs: 4000,
      key: 'behavior',
    })
    assert.equal(typeof keyed, 'string', '带 key 的后台回合要能独立跑完')
    assert.equal(toolWs().sessionIds.length, before + 1, '带 key 的后台回合应该单独开一条会话')
    await sleep(2800)

    const late = fixture.mock
      .sent('send_private_msg')
      .filter((c) => JSON.stringify(c.params || {}).includes('想好了'))
    assert.deepEqual(late, [], '超时后晚到的回复不能发到 QQ')
  })

  test('不在白名单的私聊：不理', async () => {
    const id = '123456'
    const key = `private:${id}#qq/adapter-onebot`
    const start = fixture.fake.turns.length
    fixture.mock.push(priv(id, text('白名单外的独立请求。')))

    await sleep(16000)
    assert.ok(!fixture.api.hub.sessions()[key])
    assert.ok(!fixture.fake.turns.slice(start).some((t) => t.userText.includes('白名单外的独立请求。')))
    assert.ok(fixture.fake.logs.some((line) => line.includes('未加入当前机器人的私聊白名单')))
    assert.ok(!fixture.fake.logs.some((line) => line.includes('白名单外的独立请求。')))
    assert.equal(sentTo('private', id).length, 0)
  })

  test('群聊：没叫她不回；@她必回（群聊 preset，只有主人那一轮能发文件）', async () => {
    const before = fixture.fake.turns.length
    const sent = sentTo('group', '555').length
    fixture.mock.push(grp('555', '777', text('今天天气不错。')))
    await sleep(16000)
    const sid = fixture.api.hub.sessions()['group:555#qq/adapter-onebot']?.sessionId
    assert.ok(
      !fixture.fake.turns
        .slice(before)
        .some((t) => t.sessionId === sid || t.userText.includes('今天天气不错。')),
      '普通消息经过完整合批窗口仍未触发模型',
    )
    assert.equal(sentTo('group', '555').length, sent)
    fixture.mock.push(grp('555', '777', mention('在吗')))
    await until(() => sentTo('group', '555').length > sent)
    const turn = fixture.fake.turns.at(-1)
    assert.equal(turn.preset, 'aurabot-group-owner')
    assert.ok(
      turn.userText.includes(`<at id="${BOT}"`) ||
        turn.userText.includes('@' + BOT) ||
        turn.userText.includes('@了你'),
      turn.userText,
    )
    assert.match(turn.userText, /今天天气不错/, '带上了群里刚才的聊天')
    const reply = sentTo('group', '555').at(-1).params.message
    assert.deepEqual(reply, text('在呀'), '被 @ 只触发回复，不自动引用或提及发言者')
    const agent = fixture.fake.agents.get(turn.sessionId)
    assert.ok(!agent.tools.has('aura-tool-qq_send_qzone'), '群聊会话没有发空间这类主人工具')
    assert.ok(!agent.tools.has('aura-tool-send_message'), '普通群友的请求不挂跨聊天发送工具')
    assert.ok(!agent.tools.has('aura-tool-send_file'), '普通群友的请求不挂发文件工具')
  })

  test('群聊：叫名字（唤醒词）必回', async () => {
    const n = sentTo('group', '555').length
    fixture.mock.push(grp('555', '778', text(personaWakeWords(fixture.api.getConfig())[0] + ' 在吗')))
    await until(() => sentTo('group', '555').length > n)
  })

  test('群聊插话：她可以选择不说话', async () => {
    const before = fixture.fake.turns.length
    fixture.mock.push(grp('557', '777', text('随便聊聊')))
    await until(() => fixture.fake.turns.length > before)
    assert.match(fixture.fake.turns.at(-1).userText, /没人叫你/)
    await sleep(300)
    assert.equal(sentTo('group', '557').length, 0, '回了 [沉默] 就不发')
  })

  test('平台封禁会同时拦截群消息与戳一戳，其他成员照常回复', async () => {
    const rule = { platform: 'qq', botId: '', id: '880', kind: 'user', alias: '', level: 0 }
    assert.equal(
      (
        await fixture.fake.call(
          '/panel/identities/edit',
          { action: 'save', ...rule },
          { 'content-type': 'application/json' },
        )
      ).json().ok,
      true,
    )
    const at = (t) => [
      { type: 'at', data: { qq: BOT } },
      { type: 'text', data: { text: ' ' + t } },
    ]
    const titled = (uid, t) => ({
      ...grp('556', uid, at(t), '另一只鱼'),
      sender: {
        user_id: Number(uid),
        nickname: '另一只鱼',
        card: '',
        role: 'member',
        title: '大肥鱼',
      },
    })
    const turns = fixture.fake.turns.length
    fixture.mock.push(titled('880', '你好呀'))
    fixture.mock.push({
      post_type: 'notice',
      notice_type: 'notify',
      sub_type: 'poke',
      group_id: 556,
      user_id: 880,
      target_id: Number(BOT),
      self_id: Number(BOT),
    })
    await sleep(1500)
    assert.equal(fixture.fake.turns.length, turns, '机器人的消息和戳一戳都没交给她')
    fixture.mock.push(grp('556', '881', at('在吗'), '普通群友'))
    await until(() => fixture.fake.turns.length > turns)
    assert.match(fixture.fake.turns.at(-1).userText, /在吗/)
    assert.doesNotMatch(fixture.fake.turns.at(-1).userText, /你好呀/, '被过滤的那条也没进群聊上下文')
  })

  test('管理员用聊天工具暂停群聊，管理员再次发言时恢复', async (t) => {
    const room = 'group:555#qq/adapter-onebot'
    const mutes = fixture.api.modules.services.get('mutes')
    t.after(() => mutes.clear(room))
    const at = (t) => [{ type: 'at', data: { qq: BOT } }, ...text(t)]
    assert.ok(
      !fixture.api.modules
        .commands()
        .some((cmd) => ['silent', 'active', 'normal', 'quiet'].includes(cmd.name)),
    )
    fixture.mock.push(grp('555', OWNER, at('本轮静音测试。'), 'xiaoming'))
    await until(() => mutes.muted(room), 20000)
    const turns = fixture.fake.turns.length
    fixture.mock.push(grp('555', '778', at('还在吗')))
    await sleep(800)
    assert.equal(fixture.fake.turns.length, turns)
    fixture.mock.push(grp('555', OWNER, at('回来啦'), 'xiaoming'))
    await until(() => !mutes.muted(room))
    await until(() => fixture.fake.turns.length > turns)
  })
}
