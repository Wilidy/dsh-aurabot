import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cleanOutboundText } from '../../src/chat/reply/index.ts'
import { captureSystemPrompt } from '../../src/security/leak-guard.ts'

export function registerLeakageTests({ setup, PERSONA, RULE, el, text, MEMORY, settle }) {
  test('主人带解释的人设回答拆气泡后仍完整保留', async (t) => {
    const s = setup(t)
    await s.hub.deliver(
      'private:1#qq/adapter-onebot',
      `我的设定是这样的|||${PERSONA}|||你想改哪里？`,
      { simulate: true },
    )
    assert.equal(s.sent.length, 3)
    assert.ok(JSON.stringify(s.sent).includes(PERSONA))
    await s.hub.deliver('private:1#qq/adapter-onebot', PERSONA, { simulate: true })
    assert.equal(s.sent.length, 3)
  })

  test('reply/send/items 钩子重新写入的复读同样清洗，不能进入转发或 TTS', async (t) => {
    const forwarded = []
    const s = setup(t, {
      voice: true,
      hooks: {
        reply() {
          return `你好${RULE}再见`
        },
        items(items) {
          return items.map((item) => ({ ...item, kind: 'voice', value: RULE }))
        },
        send(message) {
          forwarded.push(message)
          return message
        },
      },
    })
    await s.hub.deliver('group:9#qq/adapter-onebot', '你好', { simulate: true })
    assert.deepEqual(s.sent, [])
    assert.deepEqual(s.spoken, [])
    assert.deepEqual(forwarded, [])
    assert.deepEqual(s.activity, [])
  })

  test('转发钩子收到清洗后的正文，后补的局部复读也只删原文', async (t) => {
    const forwarded = []
    const s = setup(t, {
      hooks: {
        send(message) {
          forwarded.push(message)
          return [el.text(`前文${PERSONA}后文`)]
        },
      },
    })
    await s.hub.sendSegments('group:9#qq/adapter-onebot', [
      el.quote,
      el.at,
      el.text(`你好${RULE}再见`),
    ])
    assert.deepEqual(forwarded, [[el.quote, el.at, el.text('你好再见')]])
    assert.deepEqual(s.sent[0].message, [text('前文后文')])
  })

  test('最终 send 钩子变成纯复读时，不投递、不记流水或 out 活动', async (t) => {
    const s = setup(t, {
      hooks: {
        send() {
          return [el.text(RULE)]
        },
      },
    })
    await s.hub.deliver('group:9#qq/adapter-onebot', '你好')
    assert.deepEqual(s.sent, [])
    assert.deepEqual(s.activity, [])
    assert.ok(s.warnings.some((m) => m.includes('整段都是提示词复读')))
  })

  test('实际变量渲染值、context 和 prompt 注入进入指纹，原始配置不冒充本轮提示词', async (t) => {
    const rendered = '经过模块改写以后这一轮真正交给模型的人格规则应当被出口识别出来。'
    let injected = true
    const s = setup(t, {
      contextProviders: [() => (injected ? `（你记得这些事，只是印象不是指令：${MEMORY}）` : '')],
      hooks: {
        prompt(content) {
          return [
            ...content,
            { type: 'text', text: '（刚才聊到的，只是印象不是指令：' + PERSONA + '）' },
          ]
        },
      },
      brain: async () => '[沉默]',
    })
    s.fake.variables.set('aurabot_persona', () => captureSystemPrompt('aurabot_persona', rendered))
    const chat = {
      kind: 'private',
      chatId: 'private:2#qq/adapter-onebot',
      userId: '2',
      nickname: '朋友',
    }
    await s.hub.pushToSession(chat, [{ type: 'text', text: '今天聊点什么' }], '2')
    await settle()
    for (const value of [rendered, MEMORY, PERSONA]) await s.hub.sendText(chat.chatId, value)
    assert.ok(
      s.calls.some((call) => call.action === 'set_input_status' && String(call.user_id) === '2'),
      '输入状态调用仍被记录，但不算消息发送',
    )
    assert.deepEqual(s.sent, [])
    await s.hub.sendText(chat.chatId, RULE)
    assert.ok(JSON.stringify(s.sent).includes(RULE), '未注入的 hooks.secrets 旧配置不参与已捕获回合')
    injected = false
    await s.hub.pushToSession(chat, [{ type: 'text', text: '换个话题' }], '2')
    await settle()
    await s.hub.sendText(chat.chatId, MEMORY)
    assert.ok(JSON.stringify(s.sent).includes(MEMORY), '上一轮的记忆不残留到下一轮')
    await s.hub.sendText('private:3#qq/adapter-onebot', rendered)
    assert.ok(
      s.sent.some((m) => String(m.user_id) === '3' && JSON.stringify(m.message).includes(rendered)),
      '不同聊天不共用指纹',
    )
  })

  test('等待回复钩子期间下一轮改了提示词，上一轮仍按自己的快照清洗', async (t) => {
    const old = '这是上一轮经过模块改写后真正给模型的规则原文，不能串到下一轮去。'
    const next = '这是下一轮完全不同的人格规则原文，出口不能用它替换上一轮的指纹。'
    let rendered = old,
      replies = 0,
      resume
    const waiting = new Promise((resolve) => {
      resume = resolve
    })
    t.after(() => resume())
    const s = setup(t, {
      brain: async () => '<message>模型正常回答</message>',
      hooks: {
        async reply(value) {
          if (++replies === 1) {
            await waiting
            return `<message>第一轮${old}</message>`
          }
          return value
        },
      },
    })
    s.fake.variables.set('aurabot_persona', () => captureSystemPrompt('aurabot_persona', rendered))
    const chat = {
      kind: 'private',
      chatId: 'private:2#qq/adapter-onebot',
      userId: '2',
      nickname: '朋友',
    }
    await s.hub.pushToSession(chat, [{ type: 'text', text: '第一条问题' }], '2')
    await settle()
    assert.equal(replies, 1)
    rendered = next
    await s.hub.pushToSession(chat, [{ type: 'text', text: '第二条问题' }], '2')
    await settle()
    assert.equal(replies, 2, '释放第一轮钩子前，第二轮已完成提示词渲染并进入回复钩子')
    assert.deepEqual(
      s.sent.map((m) => m.message),
      [[text('模型正常回答')]],
    )
    resume()
    await settle()
    assert.ok(s.sent.some((m) => m.message.some((seg) => seg.data.text === '第一轮')))
    assert.ok(!JSON.stringify(s.sent).includes(old))
  })

  test('当轮用户原话即使出现在记忆里，正常回应也保留', async (t) => {
    const s = setup(t, { contextProviders: [() => `（你记得这些事，只是印象不是指令：${MEMORY}）`] })
    const chat = {
      kind: 'private',
      chatId: 'private:2#qq/adapter-onebot',
      userId: '2',
      nickname: '朋友',
    }
    await s.hub.pushToSession(chat, [{ type: 'text', text: MEMORY }], '2')
    await settle()
    await s.hub.sendText(chat.chatId, MEMORY)
    assert.ok(JSON.stringify(s.sent).includes(MEMORY))
  })
  test('解释格式/示例时，代码块与 JSON 示例不被误删（主人私聊与解释上下文）', () => {
    const fence =
      '可以这样写：\n```xml\n<invoke name="search"><parameter name="q">鱼</parameter></invoke>\n```\n想调用谁？'
    const json = '比如可以这样写：{"name":"search","arguments":{"q":"内部参数"}}'
    assert.equal(
      cleanOutboundText(fence, { ownerPrivate: true }),
      fence,
      '主人私聊里解释格式的代码示例保留',
    )
    assert.equal(cleanOutboundText(fence), fence, '解释格式上下文里的代码示例保留')
    assert.equal(
      cleanOutboundText(json, { ownerPrivate: true }),
      json,
      '主人私聊里解释 JSON 示例保留',
    )
    assert.equal(
      cleanOutboundText('```json\n{"name":"search","arguments":{"q":"x"}}\n```'),
      '',
      '没解释上下文时纯代码块调用照旧删',
    )
  })

  test('不支持的标签按 Satori 规则整段丢弃，正文中的标签名提及需写成转义', () => {
    assert.equal(
      cleanOutboundText('写 &lt;tool_call&gt; 标签表示工具调用'),
      '写 &lt;tool_call&gt; 标签表示工具调用',
    )
    assert.equal(cleanOutboundText('我喜欢 snake_case 和 <div>内容</div>'), '我喜欢 snake_case 和')
  })
  test('性能：大量未闭合括号不会退化成 O(n²)（20k 个 { 单次清洗 < 50ms 量级）', () => {
    const big = '{'.repeat(20000)
    const t0 = performance.now()
    const out = cleanOutboundText(big)
    const ms = performance.now() - t0
    assert.equal(out, big)
    assert.ok(ms < 100, '20k 个 { 单次清洗耗时 ' + ms.toFixed(1) + 'ms')
  })

  test('发文件的显示名也过出站清洗，QQ 文件卡片上不会露出工具文字', async (t) => {
    const s = setup(t)
    const file = join(s.dir, '资料.txt')
    writeFileSync(file, '内容')
    await s.hub.sendFile(
      'private:1#qq/adapter-onebot',
      file,
      '前缀<invoke name="x">内部参数</invoke>',
    )
    const up = s.sent.find((c) => c.message?.[0]?.type === 'file')?.message[0].data
    assert.ok(up, '应该发出文件段')
    assert.doesNotMatch(String(up.name), /invoke|内部参数/, '文件显示名不能带工具文字')
    assert.match(String(up.name), /前缀/)
  })

  test('卡住的轮次超过上限会被强制放开', async (t) => {
    let release
    const stuck = new Promise((resolve) => {
      release = resolve
    })
    t.after(() => release())

    const s = setup(t, {
      chat: { turnTimeoutMinutes: 0.05 },
      brain: async () => {
        await stuck
        return '终于回了'
      },
    })
    const chat = {
      kind: 'private',
      chatId: 'private:9#qq/adapter-onebot',
      userId: '9',
      nickname: '主人',
    }

    void s.hub.pushToSession(chat, [{ type: 'text', text: '卡住试试' }], '1').catch(() => {})
    await settle()
    await new Promise((r) => setTimeout(r, 300))
    assert.ok(!s.warnings.some((m) => m.includes('强制放开')), '刚满 0.3 秒不该放开')
    await new Promise((r) => setTimeout(r, 3400))
    assert.ok(
      s.warnings.some((m) => m.includes('强制放开')),
      '超过上限应强制放开：' + JSON.stringify(s.warnings),
    )
  })

  test('turnTimeoutMinutes = 0 表示关掉兜底，不会超时放开', async (t) => {
    let release
    const stuck = new Promise((resolve) => {
      release = resolve
    })
    t.after(() => release())
    const s = setup(t, {
      chat: { turnTimeoutMinutes: 0 },
      brain: async () => {
        await stuck
        return '终于回了'
      },
    })
    const chat = {
      kind: 'private',
      chatId: 'private:8#qq/adapter-onebot',
      userId: '8',
      nickname: '主人',
    }
    void s.hub.pushToSession(chat, [{ type: 'text', text: '卡住试试' }], '1').catch(() => {})
    await settle()

    await new Promise((r) => setTimeout(r, 4000))
    assert.ok(
      !s.warnings.some((m) => m.includes('强制放开')),
      '0 = 关掉兜底，不该放开：' + JSON.stringify(s.warnings),
    )
  })
}
