import { tempV2Dir } from '../helpers/v2-data.js'

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, mkdirSync, readFileSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { gunzipSync } from 'node:zlib'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { rowsOfRoot } from '../helpers/chatlog.mjs'
import { cleanupDir } from '../helpers/cleanup.js'
import { personaWakeWords } from '../../src/persona/personas.ts'
let storeDir

const OWNER = '10000001'
const BOT = '20000002'
const stickerQuery = '?platform=qq&botId=adapter-onebot&selfId=' + BOT
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function until(fn, ms = 22000) {
  const t = Date.now()
  while (Date.now() - t < ms) {
    const v = await fn()
    if (v) return v
    await sleep(50)
  }
  throw new Error(
    '等不到条件成立：' +
      fn.toString() +
      '\n' +
      JSON.stringify(
        fake?.turns
          .slice(-1)
          .map((t) => ({
            input: t.userText.slice(-540),
            reply: t.reply,
            calls: t.toolCalls.map((c) => [c.name, c.result?.message?.slice(0, 180)]),
          })),
      ),
  )
}

function wavFixture() {
  const pcm = Buffer.alloc(4800)
  const header = Buffer.from(
    '524946460000000057415645666d74201000000001000100c05d000080bb0000020010006461746100000000',
    'hex',
  )
  header.writeUInt32LE(36 + pcm.length, 4)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

function fileMessages(kind) {
  return mock
    .sent(`send_${kind}_msg`)
    .flatMap(({ params }) =>
      (params.message || [])
        .filter((segment) => segment.type === 'file')
        .map((segment) => ({ params: { ...params, ...segment.data } })),
    )
}

function fileUploadCount() {
  return ['private', 'group'].reduce(
    (count, kind) => count + fileMessages(kind).length + mock.sent(`upload_${kind}_file`).length,
    0,
  )
}

function mention(value) {
  return [{ type: 'at', data: { qq: BOT } }, ...text(value)]
}

function fakePng(w, h, salt = 0) {
  const b = Buffer.alloc(64 + salt)
  b[0] = 0x89
  b[1] = 0x50
  b[2] = 0x4e
  b[3] = 0x47
  b.writeUInt32BE(w, 16)
  b.writeUInt32BE(h, 20)
  b[40] = salt
  return b
}

let reference
async function answer({ preset, text, images, callTool, toolNames }) {
  text = text
    .split('\n')
    .filter((line) => !line.startsWith('【当前本机时间】') && !line.startsWith('（你现在'))
    .join('\n')

  if (reference && text.includes('【后台任务结束通知】')) {
    reference.reviewTools = toolNames
    await callTool('aura-tool-task', { action: 'accept', id: reference.task.id })
    return '已验收'
  }
  const approval = text.match(/^（这是一条提示信息，通知你的主人：[^]*?有个会话卡在 ([^\n]+?) 上，等他点批准/m)
  if (approval) return `老大，${approval[1]} 那个会话卡住了，等你点批准`
  if (text.includes('【平台事件】{"type":"poke"') && text.includes('[戳了戳你]'))
    return '<message>干嘛戳我<onebot:poke/></message>'
  const chatLine = text.match(/【(?:私聊|群聊)[\s\S]*$/)
  if (chatLine) text = chatLine[0]
  const freshGroup = text.match(/【群聊 [^\n]*?】刚才新说的[\s\S]*$/)
  if (freshGroup) {
    text = freshGroup[0]
  } else {
    const incoming = text
      .split('\n')
      .filter((line) => /^(?:<quote [^>]*\/>)?<message\b[^>]*\bid="/.test(line))
    if (incoming.length) text = incoming.join('\n')
  }
  if (text.includes('群内放行第二位联系人')) {
    const result = await callTool('aura-tool-chat_whitelist', {
      action: 'add',
      kind: 'private',
      id: '30000098',
    })
    return result?.ok ? '群内设置成功' : '未能放行'
  }
  if (text.includes('放行测试联系人')) {
    const result = await callTool('aura-tool-chat_whitelist', {
      action: 'add',
      kind: 'private',
      id: '30000097',
    })
    return result?.ok ? '联系人已放行' : '未能放行'
  }
  if (text.includes('at+表情测试')) return '<at id="10000001"/> 看这个<sticker name="开心"/>'
  if (text.includes('本轮静音测试')) {
    if (!toolNames.includes('aura-tool-set_chat_activity'))
      await callTool('aura-tool-load_tools', { plugins: ['owner-commands'] })
    const r = await callTool('aura-tool-set_chat_activity', { mode: 'silent' })
    return r?.message || '没有静音工具'
  }
  if (reference && text.includes('发送验收后的副本')) {
    const sent = await callTool('aura-tool-send_file', { file: reference.path, name: 'reference.png' })
    return sent?.ok ? '已发图' : '未能发图'
  }
  if (reference && text.includes('导入并发送参考图验收')) {
    reference.mainTools = toolNames
    reference.task = await callTool('aura-tool-task', { action: 'start', goal: '导入本机参考图到工作区' })
    return '已委派'
  }
  if (text.includes('热重载探针')) {
    const r = await callTool('aura-tool-probe73', {})
    return r ? '探针:' + r.message : '没有探针工具'
  }
  if (text.includes('慢工具测试')) {
    const r = await callTool('aura-tool-slow74', {})
    return r ? '慢工具好了' : '没有慢工具'
  }
  if (text.includes('排队权限测试0') || text.includes('排队权限测试2')) {
    const r = await callTool('aura-tool-permprobe90', {})
    return r ? String(r.message || '') : '没有探针'
  }
  if (text.includes('排队权限测试1')) {
    permissionTurnStarted = true
    await sleep(1200)
    return '第一轮好了'
  }
  if (text.includes('翻聊天记录')) {
    const r = await callTool('aura-tool-chat_history', { count: 5 })
    return r.message.split('\n')[0]
  }
  if (text.includes('收画作表情测试')) {
    const r = await callTool('aura-tool-collect_sticker', {
      painting: '#1',
      name: '自画像',
      tags: ['画画'],
    })
    return r ? r.message : '没这个工具'
  }
  if (text.includes('存画作表情测试')) {
    const r = await callTool('aura-tool-save_sticker', {
      painting: '#1',
      name: '自画像',
      tags: ['画画'],
    })
    return r ? r.message : '没这个工具'
  }
  if (text.includes('不存在画作表情测试')) {
    const r = await callTool('aura-tool-save_sticker', { painting: '#99', name: '不存在的画' })
    return r ? r.message : '没这个工具'
  }
  if (text.includes('慢慢想') && !text.includes('补充')) {
    groupTaskStarted = true
    await sleep(2500)
    return '想好了'
  }
  if (text.includes('引用测试') && text.includes('【群聊')) {
    const id = text.match(/<message\b[^>]*\bid="(\d+)"[^>]*>[^\n]*引用测试/)?.[1]
    return id
      ? `<message><quote id="${id}"/>收到这条啦</message><message>别的我就不挨个回了</message>`
      : '没看到消息 ID'
  }
  if (text.includes('第一句') && text.includes('第二句')) return '两句我都看到啦'
  if (text.includes('画一只')) {
    if (!toolNames.includes('aura-tool-draw_image'))
      await callTool('aura-tool-load_tools', { plugins: ['imagegen'] })
    const r = await callTool('aura-tool-draw_image', {
      prompt: '一只蓝色小鲸鱼',
      notice: '我来画一只小鲸鱼。',
    })
    return r && r.ok ? '画好啦' : '画不了'
  }
  if (text.includes('【写空间日记】'))
    return '今天主人夸我可爱，开心得尾巴甩来甩去。晚饭吃了一大碗白米饭，满足～明天也要元气满满地陪大家聊天呀'
  if (text.includes('发文件越界')) {
    const r = await callTool('aura-tool-send_file', {
      file: outsideFilePath,
      name: '外面的文件.txt',
    })
    return r && r.ok ? '居然发了' : '发文件失败：' + (r && r.message)
  }
  if (text.includes('发文件超限')) {
    const r = await callTool('aura-tool-send_file', { file: bigFilePath, name: '太大了.bin' })
    return r && r.ok ? '居然发了' : '发文件失败：' + (r && r.message)
  }
  if (text.includes('发文件发给群')) {
    const r = await callTool('aura-tool-send_file', {
      file: sendFilePath,
      name: '发个文件.txt',
      target: 'group:555',
    })
    return r && r.ok ? '发到群里啦' : '发文件失败：' + (r && r.message)
  }
  if (text.includes('发文件目标越界')) {
    const r = await callTool('aura-tool-send_file', {
      file: sendFilePath,
      name: '发个文件.txt',
      target: 'group:999',
    })
    return r && r.ok ? '居然发了' : '发文件失败：' + (r && r.message)
  }
  if (text.includes('发文件测试')) {
    const r = await callTool('aura-tool-send_file', { file: sendFilePath, name: '发个文件.txt' })
    return r && r.ok ? '文件发出去啦' : '发文件失败：' + (r ? r.message : '没有这个工具')
  }
  if (text.includes('跑个慢任务')) {
    privateTaskStarted = true
    await new Promise((r) => setTimeout(r, 1500))
    return '慢任务跑完了'
  }
  if (text.includes('改成快的')) return '好 改成快的'
  if (text.includes('语音说你好')) return '你好呀'
  if (text.includes('表情语音测试') || text.includes('表情补发失败测试'))
    return '<voice>晚安<onebot:face id="13"/>😁</voice>'
  if (text.includes('语音带引用')) return '<voice>晚安啦 做个好梦</voice>'
  if (text.includes('晚安')) return '<voice>晚安啦 做个好梦</voice>'
  if (text.includes('没人叫你')) return '[沉默]'
  if (images.length) return '这表情好可爱|||哪来的'
  if (text.includes('[语音]')) return '白米饭yyds'
  if (text.includes('私聊原文测试')) return '已收到原文'
  if (text.includes('在吗'))
    return String(preset).startsWith('aurabot-private') ? '在呢|||刚睡醒 嗯…' : '在呀'
  return '嗯'
}

let mock
let fake
let api
let dataDir
let sendFilePath
let bigFilePath
let permissionTurnStarted = false
let outsideFilePath

before(async () => {
  dataDir = tempV2Dir(join(tmpdir(), 'aurabot-e2e-'))
  process.env.AURABOT_DATA_DIR = dataDir
  process.env.AURABOT_WORKSPACE = join(dataDir, '..', 'ws')
  mkdirSync(join(dataDir, '..', 'ws'), { recursive: true })
  storeDir = (await import('../../src/core/store/index.ts')).dataDir
  sendFilePath = join(dataDir, '..', 'ws', '发个文件.txt')
  bigFilePath = join(dataDir, '..', 'ws', '太大了.bin')
  outsideFilePath = join(dataDir, '..', '外面的文件.txt')
  writeFileSync(sendFilePath, '这是一个测试文件')
  writeFileSync(bigFilePath, Buffer.alloc(2 * 1024 * 1024))
  writeFileSync(outsideFilePath, '不在工作区里的文件')
  mock = await startMockOneBot({ selfId: BOT })
  mkdirSync(dataDir, { recursive: true })
  writeFileSync(
    join(dataDir, 'config.json'),
    JSON.stringify({
      enabled: true,
      setupDone: true,
      chat: { triggers: { poke: true } },
      owners: [{ platform: 'qq', botId: 'adapter-onebot', userId: String(OWNER) }],
      inboundAccess: {
        limitGroups: true,
        limitPrivate: true,
        blockedUsers: [],
        groups: ['555', '556', '557', '558', '559'].map((id) => ({
          platform: 'qq',
          botId: 'adapter-onebot',
          id,
        })),
        privateUsers: [{ platform: 'qq', botId: 'adapter-onebot', id: OWNER }],
      },
      ext: {
        'adapter-onebot': {
          httpEnabled: true,
          selfId: BOT,
          httpUrl: mock.httpUrl,
          wsUrl: mock.wsUrl,
          httpToken: mock.token,
          wsToken: mock.token,
        },
      },
      voice: { engine: 'windows', autoChance: 0 },
      stickers: { autoChance: 0, collectMode: 'auto' },

      group: {
        interjectChance: 0,
        burstMax: 50,
        overrides: {
          557: {
            interjectChance: 1,
            minRelevance: 0,
            minRecentMessages: 0,
            cooldownSec: 0,
            quietHours: [0, 0],
          },
          559: { burstMax: 2 },
        },
      },
      files: { enabled: true, maxMB: 1, dirs: [] },
      modules: {
        ...Object.fromEntries(
          ['probe73', 'slow74', 'permprobe90'].map((id) => [id, { enabled: true }]),
        ),
        'adapter-onebot': { enabled: true, instanceBotIds: ['adapter-onebot'] },
      },
    }),
  )
  fake = createFakeDsh({
    brain: async (turn) => {
      const reply = await answer(turn)
      if (!reply || reply === '[沉默]' || reply.startsWith('<message>')) return reply
      return reply
        .split('|||')
        .map((part) => `<message>${part.trim()}</message>`)
        .join('')
    },
  })
  const host = await import('../../packages/app/index.ts')
  api = host.apply(fake.ctx)
  await api.ready
  await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })
  await until(() =>
    api.bots
      .list()
      .some((bot) => bot.platform === 'qq' && bot.selfId === BOT && bot.status === 'online'),
  )
})

after(async () => {
  try {
    await fake?.dispose()
  } finally {
    await mock?.close()
  }
})

const priv = (user_id, message, extra = {}) => ({
  message_type: 'private',
  sub_type: 'friend',
  user_id: Number(user_id),
  message_id: Math.floor(Math.random() * 1e6),
  sender: { user_id: Number(user_id), nickname: user_id === OWNER ? 'xiaoming' : '路人' },
  message,
  ...extra,
})
const grp = (group_id, user_id, message, nick = '群友') => ({
  message_type: 'group',
  sub_type: 'normal',
  group_id: Number(group_id),
  user_id: Number(user_id),
  message_id: Math.floor(Math.random() * 1e6),
  sender: { user_id: Number(user_id), nickname: nick, card: nick, role: 'member' },
  message,
})
const text = (t) => [{ type: 'text', data: { text: t } }]
const sentTo = (kind, id) =>
  mock.calls.filter(
    (c) =>
      c.action === `send_${kind}_msg` &&
      String(c.params[kind === 'group' ? 'group_id' : 'user_id']) === String(id),
  )

let privateTaskStarted = false
let groupTaskStarted = false

test('人格与规则通过提示词变量注入', () => {
  assert.match(fake.variables.get('aurabot_persona')(), /大肥鱼/)
  assert.match(fake.variables.get('aurabot_persona')(), /鲸鱼/)
  assert.match(fake.variables.get('aurabot_rules_social')(), /不能跑命令、不能读写电脑上的文件/)
  assert.match(fake.variables.get('aurabot_rules_private')(), /主人的私聊/)
})

test('主人私聊「在吗」：建会话（完整权限 preset）、按两个 message 元素分两条发回', async () => {
  mock.push(priv(OWNER, text('在吗')))
  await until(() => sentTo('private', OWNER).length >= 2)
  const msgs = sentTo('private', OWNER).map((c) => c.params.message[0].data.text)
  assert.deepEqual(msgs.slice(0, 2), ['在呢', '刚睡醒 嗯…'])
  const turn = fake.turns.at(-1)
  assert.equal(turn.preset, 'aurabot-private-long')
  assert.ok(
    mock
      .sent('set_input_status')
      .some((c) => c.params.user_id === Number(OWNER) && c.params.event_type === 1),
    '等回复时显示正在输入',
  )
  assert.match(
    turn.userText,
    /<message\b[^>]*userId="10000001"[^>]*userName="xiaoming"[^>]*>在吗<\/message>/,
  )
  const ws = fake.workspaces[0]
  assert.ok(ws && ws.sessionIds.length === 1, '会话放进了 Aurabot 工作区')

  const agent = fake.agents.get(ws.sessionIds[0])
  assert.ok(!agent.tools.has('aura-tool-qq_send_qzone'), '空间工具只在安装社区包后可用')
  assert.ok(agent.tools.has('aura-tool-chat_whitelist'))
  const tools = [...agent.tools.values()]
  fake.emit('llm/stream', {
    sessionId: ws.sessionIds[0],
    messages: [{ role: 'user', content: '在吗' }],
    system: '模拟聊天',
    tools: [...tools, { name: 'shell', description: 'host' }],
  }, async function* () {})
  const sample = (await fake.call('/usage')).json().latestContext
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
  const start = fake.turns.length
  privateTaskStarted = false
  mock.push(priv(OWNER, text('跑个慢任务。')))
  await until(() => privateTaskStarted, 20000)
  const sid = api.hub.sessions()[`private:${OWNER}#qq/adapter-onebot`].sessionId
  const agent = fake.agents.get(sid)
  assert.ok(agent)
  const steerCount = agent.steered.length
  mock.push(priv(OWNER, text('改成快的。')))
  const replies = () =>
    sentTo('private', OWNER)
      .slice(before)
      .flatMap((c) => c.params.message.filter((s) => s.type === 'text').map((s) => s.data.text))
  await until(() => replies().includes('好 改成快的'), 20000)
  const turns = fake.turns
    .slice(start)
    .filter((t) => t.reply.includes('慢任务跑完了') || t.reply.includes('好 改成快的'))
  assert.deepEqual(
    turns.map((t) => t.sessionId),
    [sid, sid],
    '改口沿用正在处理原请求的会话',
  )
  assert.equal(fake.agents.get(sid), agent)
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
    api.hub.runSystemTurn('timeout-test', '超时测试', '慢慢想', { timeoutMs: 50 }),
    /等太久/,
  )
  assert.ok(Date.now() - start < 1500)
  await assert.rejects(
    api.hub.runSystemTurn('timeout-test', '超时测试', '下一轮', { timeoutMs: 50 }),
    /冷却中/,
  )

  const toolWs = () => fake.workspaces.find((w) => w.title === 'aurabot-tool') || fake.workspaces[0]
  const before = toolWs().sessionIds.length
  const keyed = await api.hub.runSystemTurn('timeout-test', '另一种用途', '三', {
    timeoutMs: 4000,
    key: 'behavior',
  })
  assert.equal(typeof keyed, 'string', '带 key 的后台回合要能独立跑完')
  assert.equal(toolWs().sessionIds.length, before + 1, '带 key 的后台回合应该单独开一条会话')
  await sleep(2800)

  const late = mock
    .sent('send_private_msg')
    .filter((c) => JSON.stringify(c.params || {}).includes('想好了'))
  assert.deepEqual(late, [], '超时后晚到的回复不能发到 QQ')
})

test('不在白名单的私聊：不理', async () => {
  const id = '123456'
  const key = `private:${id}#qq/adapter-onebot`
  const start = fake.turns.length
  mock.push(priv(id, text('白名单外的独立请求。')))

  await sleep(16000)
  assert.ok(!api.hub.sessions()[key])
  assert.ok(!fake.turns.slice(start).some((t) => t.userText.includes('白名单外的独立请求。')))
  assert.ok(fake.logs.some((line) => line.includes('未加入当前机器人的私聊白名单')))
  assert.ok(!fake.logs.some((line) => line.includes('白名单外的独立请求。')))
  assert.equal(sentTo('private', id).length, 0)
})

test('群聊：没叫她不回；@她必回（群聊 preset，只有主人那一轮能发文件）', async () => {
  const before = fake.turns.length
  const sent = sentTo('group', '555').length
  mock.push(grp('555', '777', text('今天天气不错。')))
  await sleep(16000)
  const sid = api.hub.sessions()['group:555#qq/adapter-onebot']?.sessionId
  assert.ok(
    !fake.turns
      .slice(before)
      .some((t) => t.sessionId === sid || t.userText.includes('今天天气不错。')),
    '普通消息经过完整合批窗口仍未触发模型',
  )
  assert.equal(sentTo('group', '555').length, sent)
  mock.push(grp('555', '777', mention('在吗')))
  await until(() => sentTo('group', '555').length > sent)
  const turn = fake.turns.at(-1)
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
  const agent = fake.agents.get(turn.sessionId)
  assert.ok(!agent.tools.has('aura-tool-qq_send_qzone'), '群聊会话没有发空间这类主人工具')
  assert.ok(!agent.tools.has('aura-tool-send_message'), '普通群友的请求不挂跨聊天发送工具')
  assert.ok(!agent.tools.has('aura-tool-send_file'), '普通群友的请求不挂发文件工具')
})

test('群聊：叫名字（唤醒词）必回', async () => {
  const n = sentTo('group', '555').length
  mock.push(grp('555', '778', text(personaWakeWords(api.getConfig())[0] + ' 在吗')))
  await until(() => sentTo('group', '555').length > n)
})

test('群聊插话：她可以选择不说话', async () => {
  const before = fake.turns.length
  mock.push(grp('557', '777', text('随便聊聊')))
  await until(() => fake.turns.length > before)
  assert.match(fake.turns.at(-1).userText, /没人叫你/)
  await sleep(300)
  assert.equal(sentTo('group', '557').length, 0, '回了 [沉默] 就不发')
})

test('平台封禁会同时拦截群消息与戳一戳，其他成员照常回复', async () => {
  const rule = { platform: 'qq', botId: '', id: '880', kind: 'user', alias: '', level: 0 }
  assert.equal(
    (
      await fake.call(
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
  const turns = fake.turns.length
  mock.push(titled('880', '你好呀'))
  mock.push({
    post_type: 'notice',
    notice_type: 'notify',
    sub_type: 'poke',
    group_id: 556,
    user_id: 880,
    target_id: Number(BOT),
    self_id: Number(BOT),
  })
  await sleep(1500)
  assert.equal(fake.turns.length, turns, '机器人的消息和戳一戳都没交给她')
  mock.push(grp('556', '881', at('在吗'), '普通群友'))
  await until(() => fake.turns.length > turns)
  assert.match(fake.turns.at(-1).userText, /在吗/)
  assert.doesNotMatch(fake.turns.at(-1).userText, /你好呀/, '被过滤的那条也没进群聊上下文')
})

test('管理员用聊天工具暂停群聊，管理员再次发言时恢复', async (t) => {
  const room = 'group:555#qq/adapter-onebot'
  const mutes = api.modules.services.get('mutes')
  t.after(() => mutes.clear(room))
  const at = (t) => [{ type: 'at', data: { qq: BOT } }, ...text(t)]
  assert.ok(
    !api.modules
      .commands()
      .some((cmd) => ['silent', 'active', 'normal', 'quiet'].includes(cmd.name)),
  )
  mock.push(grp('555', OWNER, at('本轮静音测试。'), 'xiaoming'))
  await until(() => mutes.muted(room), 20000)
  const turns = fake.turns.length
  mock.push(grp('555', '778', at('还在吗')))
  await sleep(800)
  assert.equal(fake.turns.length, turns)
  mock.push(grp('555', OWNER, at('回来啦'), 'xiaoming'))
  await until(() => !mutes.muted(room))
  await until(() => fake.turns.length > turns)
})

function groupTurnsSince(groupId, before) {
  const sid = api.hub.sessions()[`group:${groupId}#qq/adapter-onebot`]?.sessionId
  return fake.turns.slice(before).filter((turn) => turn.sessionId === sid)
}

test('群聊一段一回：好几个人连着 @ 她，她看完整段只回一次，提示词里有每个人的话', async () => {
  const before = fake.turns.length
  const at = (t) => [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: ' ' + t } },
  ]
  mock.push(grp('558', '701', at('第一个人说话'), '甲'))
  mock.push(grp('558', '702', at('第二个人说话'), '乙'))
  mock.push(grp('558', '703', text('第三个人没叫她'), '丙'))
  mock.push(grp('558', '704', at('第四个人说话'), '丁'))
  await until(() => groupTurnsSince('558', before).length > 0, 20000)
  await sleep(1500)
  const mine = groupTurnsSince('558', before)
  assert.equal(mine.length, 1, '只交给她一次')
  for (const w of ['第一个人', '第二个人', '第三个人', '第四个人'])
    assert.ok(mine[0].userText.includes(w), w)
  assert.match(mine[0].userText, /刚才新说的（4 条）.*看完这一段再回/)

  const sid = api.hub.sessions()['group:558#qq/adapter-onebot'].sessionId
  assert.doesNotMatch(api.hub.lastTextOf(sid), /挨个回|引用回复/)
  assert.match(api.hub.lastTextOf(sid), /第一个人说话/)
  assert.deepEqual(api.hub.speakersOf(sid).sort(), ['701', '702', '703', '704'])
  const reply = sentTo('group', '558').at(-1).params.message
  assert.ok(
    !reply.some((seg) => seg.type === 'reply' || seg.type === 'at'),
    '多个人同时叫她时不猜要引用或 @ 谁',
  )
})

test('群聊：她还在回上一段时新来的消息先攒着，回完再一起看（不会一条一轮）', async () => {
  const at = (t) => [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: ' ' + t } },
  ]
  const before = fake.turns.length
  groupTaskStarted = false
  mock.push(grp('558', '720', at('慢慢想一下这个问题。'), '戊'))
  await until(() => groupTaskStarted, 20000)
  mock.push(grp('558', '721', at('补充一句A'), '己'))
  mock.push(grp('558', '722', at('补充一句B'), '庚'))
  mock.push(grp('558', '723', at('补充一句C'), '辛'))
  await until(() => groupTurnsSince('558', before).length >= 2, 20000)
  await sleep(1500)
  const mine = groupTurnsSince('558', before)
  assert.equal(mine.length, 2, '第一段一轮，她想的时候来的三条合成第二轮')
  assert.ok(['补充一句A', '补充一句B', '补充一句C'].every((w) => mine[1].userText.includes(w)))
})

test('群聊被引用仍能唤醒，模型的普通回复不附加引用或 @', async () => {
  const outgoing = await api.hub.sendText('group:555#qq/adapter-onebot', '前一条测试消息')
  const sentId = String(outgoing.message_id)
  const target = grp('555', '779', [{ type: 'reply', data: { id: sentId } }, ...text('谢谢你')])
  const n = sentTo('group', '555').length
  mock.push(target)
  await until(() => sentTo('group', '555').length > n, 20000)
  const segs = sentTo('group', '555')[n].params.message
  assert.ok(segs.some((seg) => seg.type === 'text' && seg.data.text.trim()))
  assert.ok(segs.every((seg) => seg.type !== 'reply' && seg.type !== 'at'))
})

test('群聊引用回复：她写 <quote id="消息ID"/>，发出去的那条带上对应消息的引用', async () => {
  const at = (t) => [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: ' ' + t } },
  ]
  const first = grp('558', '730', text('先随便说一句'), '壬')
  const target = grp('558', '731', at('引用测试 这条要被引用'), '癸')
  mock.push(first)
  mock.push(target)
  const n = sentTo('group', '558').length
  await until(() => sentTo('group', '558').length >= n + 2)
  const [quoted, plain] = sentTo('group', '558').slice(n)
  assert.deepEqual(quoted.params.message[0], {
    type: 'reply',
    data: { id: String(target.message_id) },
  })
  assert.deepEqual(quoted.params.message.map((seg) => seg.type), ['reply', 'text'])
  assert.equal(quoted.params.message.at(-1).data.text.trim(), '收到这条啦')
  assert.equal(plain.params.message[0].type, 'text', '其余的照常发，不引用')
})

test('戳一戳：主人戳她，她会回话，还会戳回去；20 秒内重复戳只算一次', async () => {
  const turns = fake.turns.length
  const poke = {
    post_type: 'notice',
    notice_type: 'notify',
    sub_type: 'poke',
    self_id: Number(BOT),
    user_id: Number(OWNER),
    sender_id: Number(OWNER),
    target_id: Number(BOT),
  }
  mock.push(poke)
  await until(() => mock.sent('send_poke').length === 1)
  assert.match(fake.turns.at(-1).userText, /戳了戳你/)
  assert.equal(mock.sent('send_poke')[0].params.user_id, Number(OWNER))
  assert.equal(sentTo('private', OWNER).at(-1).params.message[0].data.text, '干嘛戳我')
  mock.push(poke)
  await sleep(1200)
  assert.equal(fake.turns.length, turns + 1, '连着戳只算一次')

  mock.push({ ...poke, target_id: 12345 })
  await sleep(800)
  assert.equal(fake.turns.length, turns + 1)
})

test('戳一戳：缺少通用接口时使用私聊或群聊接口，业务拒绝时只发一次', async () => {
  const bot = api.bots.list().find((bot) => bot.selfId === BOT)
  try {
    mock.state.pokeError = 'unknown action send_poke'
    await bot.sendPrivateMessage(OWNER, '<poke/>')
    assert.deepEqual(mock.sent('friend_poke').at(-1).params, { user_id: Number(OWNER) })
    await bot.sendMessage('555', '<poke id="' + OWNER + '"/>')
    assert.equal(mock.sent('group_poke').at(-1).params.group_id, '555')
    assert.equal(mock.sent('group_poke').at(-1).params.user_id, Number(OWNER))
    const count = mock.calls.length
    mock.state.pokeError = 'permission denied'
    await assert.rejects(bot.sendMessage('555', '<poke id="' + OWNER + '"/>'), /permission denied/)
    assert.deepEqual(
      mock.calls.slice(count).map((c) => c.action),
      ['send_poke'],
    )
  } finally {
    delete mock.state.pokeError
  }
})

test('合并转发：她能看到转发里的聊天记录', async () => {
  mock.state.forwards = {
    fw1: [
      {
        sender: { user_id: 801, nickname: '转发甲' },
        message: [{ type: 'text', data: { text: '转发里的话甲' } }],
      },
      {
        sender: { user_id: 802, nickname: '转发乙' },
        message: [{ type: 'text', data: { text: '转发里的话乙' } }],
      },
    ],
  }
  const before = fake.turns.length
  mock.push(
    grp(
      '558',
      '805',
      [
        { type: 'at', data: { qq: BOT } },
        { type: 'text', data: { text: ' 你看看这个' } },
        { type: 'forward', data: { id: 'fw1' } },
      ],
      '寄件人',
    ),
  )
  await until(() => fake.turns.length > before)
  const t = fake.turns.at(-1).userText
  assert.match(t, /合并转发的聊天记录（2 条）/)
  assert.match(t, /转发甲：转发里的话甲/)
  assert.match(t, /转发乙：转发里的话乙/)
})

test('群聊刹车：主动接话才歇着，明确 @ 或叫名字能叫动，旁人裸追问保持旁听（#182）', async () => {
  const at = (t) => [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: ' ' + t } },
  ]
  for (let i = 0; i < 2; i++) {
    const n = sentTo('group', '559').length
    mock.push(grp('559', '710', at(['你现在方便说话吗？', '明天可以一起去吃饭吗？'][i])))
    await until(() => sentTo('group', '559').length > n)
    await sleep(600)
  }
  let turns = fake.turns.length
  mock.push(grp('559', '711', text('今天天气不错')))
  await sleep(1200)
  assert.equal(fake.turns.length, turns, '说够 2 次了，没叫她的消息先不回')
  mock.push(grp('559', '711', at('可以再回答我一次吗？')))
  await until(() => fake.turns.length > turns)

  let sends = sentTo('group', '559').length
  turns = fake.turns.length
  mock.push(
    grp('559', '712', text(personaWakeWords(api.getConfig())[0] + '，你刚才说的是什么意思？')),
  )
  await until(() => fake.turns.length > turns, 20000)
  await until(() => sentTo('group', '559').length > sends, 20000)

  let quiet = -1
  for (let i = 0; i < 20 && quiet !== mock.calls.length; i++) {
    quiet = mock.calls.length
    await sleep(200)
  }

  turns = fake.turns.length
  sends = sentTo('group', '559').length
  mock.push(grp('559', '714', text('人呢')))
  await sleep(10000)
  assert.equal(fake.turns.length, turns, '新成员的裸追问不能绕过旁听限额')
  assert.equal(sentTo('group', '559').length, sends)
  mock.push(grp('559', '714', at('人呢')))
  await until(() => sentTo('group', '559').length > sends)
  await sleep(600)
  turns = fake.turns.length
  mock.push(grp('559', '713', [{ type: 'at', data: { qq: '714' } }, ...text('你们先聊')]))
  mock.push(grp('559', '714', text('人呢')))
  await sleep(10000)
  assert.equal(fake.turns.length, turns, '群友互相追问不抢答')

  turns = fake.turns.length
  mock.push(grp('559', OWNER, at('你能告诉我现在几点了吗？'), 'xiaoming'))
  await until(() => fake.turns.length > turns)
})

test('看图：主人发来表情包，首次和重复聊天共用收藏的识别结果', async (t) => {
  const original = fake.ctx.llm.stream
  let calls = 0
  fake.ctx.llm.stream = function (options) {
    if (options.system?.includes('整理表情包')) calls++
    return original.call(this, options)
  }
  t.after(() => { fake.ctx.llm.stream = original })
  const start = fake.turns.length
  const png = fakePng(240, 240, 1)
  mock.push(
    priv(OWNER, [
      {
        type: 'mface',
        data: { emoji_id: 'x1', summary: '[开心]', file: 'base64://' + png.toString('base64') },
      },
    ]),
  )
  await until(() => fake.turns.length > start)
  assert.equal(fake.turns.at(-1).images, 0)
  assert.match(fake.turns.at(-1).userText, /已识别的表情包.*可爱的小鲸鱼/)
  await until(() => mock.sent('add_custom_face').length === 1)
  await until(() => mock.sent('modify_custom_face').length === 1)
  assert.equal(mock.sent('modify_custom_face')[0].params.desc, '可爱的小鲸鱼')
  const lib = (await fake.call('/stickers' + stickerQuery)).json()
  assert.equal(lib.items.length, 1)
  assert.deepEqual(lib.items[0].tags, ['开心', '卖萌'])
  const before = fake.turns.length
  mock.push(
    priv(OWNER, [
      {
        type: 'mface',
        data: { emoji_id: 'x2', summary: '[笑脸]', file: 'base64://' + png.toString('base64') },
      },
      ...text('这张表情又来了'),
    ]),
  )
  const repeat = await until(() =>
    fake.turns.slice(before).find((turn) => turn.userText.includes('这张表情又来了')),
  )
  assert.equal(repeat.images, 0)
  assert.match(repeat.userText, /已识别的表情包.*可爱的小鲸鱼/)
  assert.equal(calls, 1, '首次聊天、收藏重命名和重复聊天合计只识别一次')
  assert.equal(mock.sent('add_custom_face').length, 1)
})

test('普通照片不收进表情库', async () => {
  const photo = fakePng(1080, 720, 2)
  mock.push(
    priv(OWNER, [
      { type: 'image', data: { sub_type: 0, file: 'base64://' + photo.toString('base64') } },
    ]),
  )
  await until(() => fake.turns.at(-1)?.images === 1 && fake.turns.length > 0)
  await sleep(300)
  assert.equal(mock.sent('add_custom_face').length, 1, '数量没变')
})

test(
  '语音：回复里的 <voice> 变成 QQ 语音条',
  { skip: process.platform !== 'win32' && '依赖 Windows TTS 引擎' },
  async () => {
    mock.push(priv(OWNER, text('晚安')))
    await until(
      () => sentTo('private', OWNER).some((c) => c.params.message[0].type === 'record'),
      20000,
    )
    const rec = sentTo('private', OWNER).find((c) => c.params.message[0].type === 'record')
    assert.match(rec.params.message[0].data.file, /^base64:\/\//)
  },
)

test('引用 + 语音：语音条单独一条发，不和引用/@ 拼在同一条（issue #103）', async () => {
  const http = await import('node:http')

  const srv = http.createServer((req, res) => {
    res.setHeader('content-type', 'audio/wav')
    res.end(wavFixture())
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  await fake.call('/save', {
    voice: {
      engine: 'http',
      http: { urlTemplate: `http://127.0.0.1:${srv.address().port}/tts?text={text}` },
    },
  })
  try {
    const at = (t) => [
      { type: 'at', data: { qq: BOT } },
      { type: 'text', data: { text: ' ' + t } },
    ]
    const before = mock.calls.length
    mock.push(grp('557', '999', at('语音带引用'), 'xiaoming'))
    await until(
      () =>
        mock.calls
          .slice(before)
          .some(
            (c) =>
              c.action === 'send_group_msg' &&
              (c.params.message || []).some((s) => s.type === 'record'),
          ),
      20000,
    )
    const recs = mock.calls
      .slice(before)
      .filter(
        (c) =>
          c.action === 'send_group_msg' &&
          (c.params.message || []).some((s) => s.type === 'record'),
      )
    assert.equal(recs.length, 1, '语音条应该只发一条')
    assert.deepEqual(
      recs[0].params.message.map((s) => s.type),
      ['record'],
      '语音条必须单独一条，不能带引用/@：' +
        JSON.stringify(recs[0].params.message.map((s) => s.type)),
    )
  } finally {
    srv.close()
    await fake.call('/save', { voice: { engine: 'windows' } })
  }
})

test('试听用当前页面草稿：换地址/模型后不用先保存也会变', async () => {
  const http = await import('node:http')
  const wavA = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(1000, 1)])
  const wavB = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(1000, 2)])
  const srv = http.createServer((req, res) => {
    res.setHeader('content-type', 'audio/wav')
    res.end(req.url.includes('/b') ? wavB : wavA)
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  try {
    const post = async (voice) => (await fake.call('/voice/test', { text: '试听', voice })).json()
    const a = await post({
      engine: 'http',
      http: { urlTemplate: `http://127.0.0.1:${srv.address().port}/a?text={text}` },
    })
    const b = await post({
      engine: 'http',
      http: { urlTemplate: `http://127.0.0.1:${srv.address().port}/b?text={text}` },
    })
    assert.equal(a.ok, true)
    assert.equal(b.ok, true)
    assert.equal(a.engine, 'http')
    assert.equal(b.engine, 'http')
    assert.notEqual(a.data, b.data, '草稿换了服务地址，音频必须跟着换')
  } finally {
    srv.close()
  }
})

test('语音条不把 QQ 表情/emoji 念出来（face 标签和 emoji 在 TTS 前去掉）', async () => {
  const http = await import('node:http')
  let spoken = ''
  const srv = http.createServer((req, res) => {
    spoken = new URL(req.url, 'http://x').searchParams.get('text') || ''
    res.end(wavFixture())
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  await fake.call('/save', {
    voice: {
      engine: 'http',
      http: { urlTemplate: `http://127.0.0.1:${srv.address().port}/tts?text={text}` },
    },
  })
  try {
    const n = sentTo('private', OWNER).length
    mock.push(priv(OWNER, text('表情语音测试')))
    await until(
      () =>
        sentTo('private', OWNER)
          .slice(n)
          .some((c) => (c.params.message || []).some((s) => s.type === 'record')),
      20000,
    )
    assert.match(spoken, /晚安/, '能念的字要保留：' + spoken)
    assert.doesNotMatch(spoken, /呲牙|face:|😁|在读/, '表情标签和 emoji 不能念出来：' + spoken)
  } finally {
    srv.close()
    await fake.call('/save', { voice: { engine: 'windows' } })
  }
})

test('听语音：收到语音先转文字再交给她', async () => {
  mock.push(priv(OWNER, [{ type: 'record', data: { file: 'abc.amr' } }]))
  await until(() => fake.turns.at(-1)?.userText.includes('[语音] 今天想吃白米饭'))
})

test('群语音：没 @ 也先转写，后面 @ 时上下文能看到（#197）', async () => {
  const at = (t) => [
    { type: 'at', data: { qq: BOT } },
    { type: 'text', data: { text: ' ' + t } },
  ]
  const before = fake.turns.length
  mock.push(grp('555', '999', [{ type: 'record', data: { file: 'group.amr' } }], '小明'))
  mock.push(grp('555', '999', at('刚才那条语音说了什么'), '小明'))
  const turn = await until(() =>
    fake.turns.slice(before).find((t) => t.userText.includes('刚才那条语音说了什么')),
  )
  assert.match(
    String(turn.userText),
    /\[语音\] 今天想吃白米饭/,
    '没 @ 的群语音也要出现在后面的群聊上下文里',
  )
})

test('引用消息：私聊能看到被引用的内容；引用她自己时标「你」', async () => {
  mock.state.messages = {
    7001: {
      message_id: 7001,
      sender: { user_id: OWNER, nickname: '主人' },
      message: [{ type: 'text', data: { text: '上周说的那件事' } }],
    },
    7002: {
      message_id: 7002,
      target_id: OWNER,
      sender: { user_id: BOT, nickname: '大肥鱼' },
      message: [{ type: 'text', data: { text: '我说过的晚安' } }],
    },
  }
  try {
    let before = fake.turns.length
    mock.push(priv(OWNER, [{ type: 'reply', data: { id: '7001' } }, ...text('这个你看到了吗')]))
    await until(
      () => fake.turns.slice(before).some((t) => /上周说的那件事/.test(String(t.userText))),
      15000,
    )
    const t1 = fake.turns.slice(before).find((t) => /上周说的那件事/.test(String(t.userText)))
    assert.match(
      String(t1.userText),
      /<quote id="7001" userId="10000001" userName="主人"[^>]*content="上周说的那件事"\/>/,
    )

    before = fake.turns.length
    mock.push(priv(OWNER, [{ type: 'reply', data: { id: '7002' } }, ...text('你还记得吗')]))
    await until(
      () => fake.turns.slice(before).some((t) => /我说过的晚安/.test(String(t.userText))),
      15000,
    )
    const t2 = fake.turns.slice(before).find((t) => /我说过的晚安/.test(String(t.userText)))
    assert.match(
      String(t2.userText),
      /<quote id="7002"[^>]*role="bot"/,
      '引用的是她自己，要标成 role="bot"',
    )
  } finally {
    delete mock.state.messages
  }
})

test('引用消息：群聊里也能看到被引用的内容', async () => {
  mock.state.messages = {
    7101: {
      message_id: 7101,
      group_id: 557,
      sender: { user_id: '999', nickname: '小明' },
      message: [{ type: 'text', data: { text: '昨晚那把打得好' } }],
    },
  }
  try {
    const before = fake.turns.length
    mock.push(
      grp('557', OWNER, [
        { type: 'reply', data: { id: '7101' } },
        { type: 'at', data: { qq: BOT } },
        ...text('你看这个'),
      ], '主人'),
    )
    await until(
      () => fake.turns.slice(before).some((t) => /昨晚那把打得好/.test(String(t.userText))),
      20000,
    )
    const t = fake.turns.slice(before).find((t) => /昨晚那把打得好/.test(String(t.userText)))
    assert.match(
      String(t.userText),
      /<quote id="7101" userId="999" userName="小明"[^>]*content="昨晚那把打得好"\/>/,
      '群提示词里要带 Satori 引用块',
    )
  } finally {
    delete mock.state.messages
  }
})

test('引用消息：引用里的图片也作为附件给她看', async () => {
  const png = fakePng(240, 240, 7)
  mock.state.messages = {
    7201: {
      message_id: 7201,
      sender: { user_id: OWNER, nickname: '主人' },
      message: [
        { type: 'image', data: { sub_type: 0, file: 'base64://' + png.toString('base64') } },
      ],
    },
  }
  try {
    const before = fake.turns.length
    mock.push(priv(OWNER, [{ type: 'reply', data: { id: '7201' } }, ...text('这张图呢')]))
    await until(() => fake.turns.slice(before).some((t) => t.images >= 1), 20000)
    const t = fake.turns.slice(before).find((x) => x.images >= 1)
    assert.ok(t.images >= 1, '引用里的图片要作为附件交给她')
  } finally {
    delete mock.state.messages
  }
})

test('引用消息：引用里的表情包按描述和原图模式同时提交', async () => {
  const settings = api.getConfig().stickers
  await fake.call('/save', { stickers: { ...settings, collect: false, receiveMode: 'both' } })
  const png = fakePng(120, 120, 8)
  mock.state.messages = {
    7401: {
      message_id: 7401,
      sender: { user_id: OWNER, nickname: '主人' },
      message: [
        {
          type: 'image',
          data: { sub_type: 1, summary: '[表情包]', file: 'base64://' + png.toString('base64') },
        },
      ],
    },
  }
  try {
    const before = fake.turns.length
    mock.push(priv(OWNER, [{ type: 'reply', data: { id: '7401' } }, ...text('这个表情呢')]))
    await until(() => fake.turns.slice(before).some((t) => t.images >= 1), 20000)
    const t = fake.turns.slice(before).find((x) => x.images >= 1)
    assert.ok(t.images >= 1, '引用里的表情包要作为附件交给她')
    assert.match(t.userText, /已识别的表情包.*可爱的小鲸鱼/)
    assert.match(String(t.userText), /表情包/, '文字里也要注明引用的是表情包')
  } finally {
    delete mock.state.messages
    await fake.call('/save', { stickers: settings })
  }
})

test('引用消息：get_msg 只回空 url + 裸文件名时，从消息历史补图片地址', async () => {
  const settings = api.getConfig().stickers
  await fake.call('/save', { stickers: { ...settings, receiveMode: 'original' } })
  const png = fakePng(120, 120, 9)
  mock.state.messages = {
    7501: {
      message_id: 7501,
      target_id: OWNER,
      sender: { user_id: BOT, nickname: '大肥鱼' },
      message: [
        { type: 'image', data: { url: '', file: 'abc.png', sub_type: 1, summary: '[确认眼神]' } },
      ],
    },
  }
  mock.state.history = [
    {
      message_id: 7501,
      real_id: 7501,
      target_id: OWNER,
      sender: { user_id: BOT },
      message: [
        {
          type: 'image',
          data: {
            url: 'base64://' + png.toString('base64'),
            file: 'abc.gif',
            sub_type: 1,
            summary: '[确认眼神]',
          },
        },
      ],
    },
  ]
  try {
    const before = fake.turns.length
    mock.push(priv(OWNER, [{ type: 'reply', data: { id: '7501' } }, ...text('这个表情呢')]))
    await until(() => fake.turns.slice(before).some((t) => t.images >= 1), 20000)
    const t = fake.turns.slice(before).find((x) => x.images >= 1)
    assert.ok(t.images >= 1, '历史里的图片地址要补上，表情包才算真的看到')
    assert.doesNotMatch(t.userText, /已识别的表情包/)
    assert.match(
      String(t.userText),
      /<quote id="7501"[^>]*role="bot"/,
      '她自己的表情包标成 role="bot"',
    )
  } finally {
    delete mock.state.messages
    delete mock.state.history
    await fake.call('/save', { stickers: settings })
  }
})

test('引用消息：拉不到内容时明确告诉她没读到（不装看见）', async () => {
  mock.state.failGetMsg = true
  try {
    const before = fake.turns.length
    mock.push(priv(OWNER, [{ type: 'reply', data: { id: '7301' } }, ...text('这个呢')]))
    await until(
      () => fake.turns.slice(before).some((t) => /<quote id="7301"\/>/.test(String(t.userText))),
      15000,
    )
    const t = fake.turns.slice(before).find((t) => /<quote id="7301"\/>/.test(String(t.userText)))
    assert.match(String(t.userText), /<quote id="7301"\/>/, '只有引用 ID，不编造原文')
  } finally {
    mock.state.failGetMsg = false
  }
})

test('面板接口：概览、人格切换', async () => {
  const s = (await fake.call('/state')).json()
  assert.equal(s.ok, true)
  assert.ok(s.connections.some((row) => row.platform === 'qq' && row.stage === 'connected'))
  const p = (await fake.call('/personas')).json()
  assert.ok(p.list.some((x) => x.id === 'dafeiyu'))
  const saved = (
    await fake.call('/persona/save', { id: 'test2', name: '测试', body: '你是测试人格小蓝。' })
  ).json()
  assert.equal(saved.ok, true)
  await until(() => !api.hub.busy())
  const used = (await fake.call('/persona/use', { id: 'test2' })).json()
  assert.equal(used.ok, true, used.message)
  assert.match(fake.variables.get('aurabot_persona')(), /小蓝/)
  await fake.call('/persona/use', { id: 'dafeiyu' })
})

test('面板接口：token 用量（今日 / 昨日 / 近 7 天 / 近 30 天 + 模块 / 聊天 / 模型明细）', async () => {
  const u = (await fake.call('/usage')).json()
  assert.equal(u.ok, true)
  assert.equal(u.days, 90, '按最近 90 天的 token 记录汇总')
  for (const key of ['today', 'yesterday', 'last7', 'last30']) {
    const r = u.ranges[key]
    assert.equal(typeof r.runs, 'number', key + ' 要有调用次数')
    assert.equal(typeof r.totalTokens, 'number', key + ' 要有合计 token')
    assert.equal(typeof r.promptTokens, 'number', key + ' 要有输入 token')
    assert.equal(typeof r.cachedTokens, 'number', key + ' 要有缓存命中 token')
    assert.equal(typeof r.completionTokens, 'number', key + ' 要有输出 token')
  }
  assert.equal(u.ranges.last30.runs >= u.ranges.last7.runs, true, '近 30 天不会比近 7 天少')
  assert.ok(u.current, '要带所选区间的明细')
  for (const dim of ['byModule', 'byChat', 'byModel'])
    assert.ok(Array.isArray(u.current[dim]), dim + ' 要是个列表')
  assert.ok(u.current.cacheHitRate === null || typeof u.current.cacheHitRate === 'number')

  const today = (await fake.call('/usage?range=today')).json()
  assert.equal(today.range, 'today')
  assert.equal(today.current.runs, today.ranges.today.runs, 'range=today 时 current 就是今日')
  const d30 = (await fake.call('/usage?range=30')).json()
  assert.equal(d30.range, '30')
  assert.equal(d30.current.runs, d30.ranges.last30.runs, 'range=30 时 current 就是近 30 天')
})

test('用量归属：聊天里让她刷 B 站，处理工具结果那次调用算「刷 B 站」而不是「聊天」', async () => {
  let sid = api.hub.sessions()['private:10000001#qq/adapter-onebot']?.sessionId
  if (!sid) {
    const n = fake.turns.length
    mock.push(priv(OWNER, text('建个会话测用量归属')))
    await until(() => fake.turns.length > n)
    sid = api.hub.sessions()['private:10000001#qq/adapter-onebot']?.sessionId
  }
  assert.ok(sid, '主人私聊会话已建好')
  const sess = { id: sid, title: '测试会话' }
  const read = async () => (await fake.call('/usage?range=today')).json()
  const runsOf = (u, key) => (u.current.byModule.find((m) => m.key === key) || { runs: 0 }).runs

  const before = await read()
  const chatBefore = runsOf(before, '聊天')
  const biliBefore = runsOf(before, '刷 B 站')

  fake.emit('session/event', sess, {
    seq: 90010,
    time: Date.now(),
    type: 'tool/call',
    data: { turn: 9001, step: 1, callId: 'c1', name: 'bili_watch', arguments: '{"link":"BV1xx"}' },
  })
  fake.emit('session/event', sess, {
    seq: 90011,
    type: 'assistant/message',
    time: Date.now(),
    data: {
      turn: 9001,
      step: 2,
      usage: { inputTokens: 3000, outputTokens: 20, cacheReadTokens: 0 },
      message: { role: 'assistant', content: [{ type: 'text', text: '这视频挺好笑' }] },
    },
  })
  await sleep(200)

  const after = await read()
  assert.equal(runsOf(after, '刷 B 站') - biliBefore, 1, '刷 B 站那次调用要算到「刷 B 站」名下')
  assert.equal(runsOf(after, '聊天') - chatBefore, 0, '这一步不该再算一笔「聊天」')

  const mid = await read()
  const chat2 = runsOf(mid, '聊天')
  const bili2 = runsOf(mid, '刷 B 站')
  fake.emit('session/event', sess, {
    seq: 90020,
    time: Date.now(),
    type: 'tool/call',
    data: { turn: 9002, step: 1, callId: 'c2', name: 'send_message', arguments: '{}' },
  })
  fake.emit('session/event', sess, {
    seq: 90021,
    type: 'assistant/message',
    time: Date.now(),
    data: {
      turn: 9002,
      step: 2,
      usage: { inputTokens: 500, outputTokens: 10, cacheReadTokens: 0 },
      message: { role: 'assistant', content: [{ type: 'text', text: '嗯' }] },
    },
  })
  await sleep(200)
  const after2 = await read()
  assert.equal(runsOf(after2, '聊天') - chat2, 1, '聊天自己的工具仍算「聊天」')
  assert.equal(runsOf(after2, '刷 B 站') - bili2, 0)
})

test('人格外貌：管理接口、视觉解析、切换注入及方法和访问门禁', async () => {
  const id = 'look-e2e'
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
    'base64',
  )
  const data = 'data:image/png;base64,' + png.toString('base64')
  const original = (await fake.call('/state')).json().config.persona
  try {
    assert.equal((await fake.call('/persona/look/upload', { id, data })).json().ok, false)
    assert.equal(
      (
        await fake.call('/persona/save', {
          id,
          body: '你是图像测试人格。',
          appearance: '蓝色短发',
          appearanceSource: 'manual',
        })
      ).json().ok,
      true,
    )
    const up = (await fake.call('/persona/look/upload', { id, data })).json()
    assert.equal(up.ok, true)
    assert.equal(up.look.stale, true)
    assert.deepEqual((await fake.call(`/persona/look/image?id=${id}`)).raw(), png)
    assert.equal((await fake.call(`/persona/get?id=${id}`)).json().look.appearance, '蓝色短发')
    const added = (await fake.call('/persona/look/upload', { id, data, append: true })).json()
    assert.equal(added.look.images.length, 2)
    const secondId = added.look.images[1].id
    const settings = (
      await fake.call('/persona/look/configure', {
        id,
        imageId: secondId,
        reference: false,
        note: '工作服',
      })
    ).json()
    assert.equal(settings.ok, true)
    assert.equal(settings.look.images[0].reference, true)
    assert.equal(settings.look.images[1].reference, false)
    assert.equal(settings.look.images[1].note, '工作服')
    assert.equal(
      (
        await fake.call('/persona/look/configure', { id, imageId: secondId, reference: 'yes' })
      ).json().ok,
      false,
    )
    assert.equal(
      (await fake.call('/persona/look/configure', { id, imageId: '../bad', note: 'x' })).json().ok,
      false,
    )
    const changed = Buffer.concat([png, Buffer.from([1])])
    const replaced = (
      await fake.call('/persona/look/upload', {
        id,
        imageId: secondId,
        data: 'data:image/png;base64,' + changed.toString('base64'),
      })
    ).json()
    assert.equal(replaced.look.images.length, 2)
    assert.deepEqual(
      (await fake.call(`/persona/look/image?id=${id}&imageId=${secondId}`)).raw(),
      changed,
    )
    assert.deepEqual(
      (await fake.call(`/persona/look/image?id=${id}&imageId=${up.look.images[0].id}`)).raw(),
      png,
    )
    assert.equal(
      (await fake.call('/persona/look/delete', { id })).json().ok,
      false,
      '多图删除须明确选择',
    )
    assert.equal(
      (await fake.call('/persona/look/upload', { id, data, imageId: '../bad' })).json().ok,
      false,
    )
    assert.equal(
      (await fake.call('/persona/look/delete', { id, imageId: '0'.repeat(32) })).json().ok,
      false,
    )
    const described = (await fake.call('/persona/look/describe', { id })).json()
    const removed = (await fake.call('/persona/look/delete', { id, imageId: secondId })).json()
    assert.equal(removed.look.images.length, 1)
    assert.equal(removed.look.images[0].id, up.look.images[0].id)
    const originalStream = fake.ctx.llm.stream
    let finishVision, startedVision
    const visionStarted = new Promise((resolve) => {
      startedVision = resolve
    })
    const visionGate = new Promise((resolve) => {
      finishVision = resolve
    })
    try {
      fake.ctx.llm.stream = async function* () {
        startedVision()
        await visionGate
        yield { type: 'text-delta', text: '过期的外貌' }
      }
      const pendingDescription = fake.call('/persona/look/describe', { id })
      await visionStarted
      await fake.call('/persona/look/upload', { id, append: true, data })
      finishVision()
      const staleResult = (await pendingDescription).json()
      assert.equal(staleResult.ok, false)
      assert.match(staleResult.message, /已变化/)
      const currentImages = (await fake.call(`/persona/look?id=${id}`)).json().look.images
      await fake.call('/persona/look/delete', { id, imageId: currentImages[1].id })
    } finally {
      finishVision?.()
      fake.ctx.llm.stream = originalStream
    }
    assert.equal(described.ok, true)
    assert.ok(described.text)
    assert.equal(
      (await fake.call(`/persona/look?id=${id}`)).json().look.appearance,
      '蓝色短发',
      '解析不直接保存',
    )
    await fake.call('/save', { persona: { ...original, lookTestKey: 'preserved' } })
    await fake.call('/persona/use', { id })
    assert.match(fake.variables.get('aurabot_persona')(), /蓝色短发/)
    assert.equal((await fake.call('/state')).json().config.persona.lookTestKey, 'preserved')
    await fake.call('/persona/use', { id: 'dafeiyu' })
    assert.doesNotMatch(fake.variables.get('aurabot_persona')(), /蓝色短发/)
    assert.equal(
      (await fake.call('/persona/look/delete', { id })).json().look.appearance,
      '蓝色短发',
    )
    assert.equal((await fake.call(`/persona/look/image?id=${id}`)).status, 404)
    assert.equal((await fake.call('/persona/look/describe', { id })).json().ok, false)
    for (const path of [
      '/persona/look/upload',
      '/persona/look/delete',
      '/persona/look/configure',
      '/persona/look/describe',
      '/persona/save',
    ]) {
      assert.equal(
        (await fake.call(path, { id, data, body: 'x' }, {}, undefined, 'GET')).status,
        405,
      )
      assert.equal(
        (await fake.call(path, { id, data }, { origin: 'https://evil.example' })).status,
        403,
      )
      assert.equal((await fake.call(path, { id, data }, {}, '203.0.113.7')).status, 403)
      assert.equal((await fake.call(path, { id, data }, { host: 'evil.example' })).status, 403)
    }
    assert.equal(
      (
        await fake.call('/persona/look/upload', { id, data: 'data:image/png;base64,bm90LWltYWdl' })
      ).json().ok,
      false,
    )
    assert.equal(
      (await fake.call('/persona/look/upload', { id: '../look-e2e', data })).json().ok,
      false,
    )
    assert.equal(
      (
        await fake.call('/persona/look/upload', {
          id,
          data: 'data:image/png;base64,' + Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64'),
        })
      ).json().ok,
      false,
    )
    assert.equal(
      (await fake.call('/persona/look/upload', { id, data: 'x'.repeat(8 * 1024 * 1024) })).json()
        .ok,
      false,
    )
    await fake.call('/persona/look/upload', { id, data })
    await fake.call('/persona/delete', { id })
    assert.equal(
      readdirSync(storeDir('personas')).some((name) => name.startsWith(id + '.')),
      false,
    )
  } finally {
    await fake.call('/persona/use', { id: original.current })
    await fake.call('/persona/delete', { id })
  }
})

test('头像：上传自定义头像、同步成 QQ 头像、恢复默认', async () => {
  const before = (await fake.call('/avatar')).raw()
  assert.ok(before.length > 1000, '默认头像是插件自带的那张')
  const png = fakePng(200, 200, 7)
  const up = (
    await fake.call('/avatar/upload', { data: 'data:image/png;base64,' + png.toString('base64') })
  ).json()
  assert.equal(up.ok, true)
  assert.equal((await fake.call('/state')).json().avatar.custom, true)
  assert.deepEqual(Buffer.from((await fake.call('/avatar')).raw()), png)
  assert.equal(
    (
      await fake.call('/avatar/upload', {
        data: Buffer.from('not an image at all').toString('base64'),
      })
    ).json().ok,
    false,
  )
  const data = Buffer.from((await fake.call('/avatar')).raw()).toString('base64')
  assert.equal((await fake.call('/ext/adapter-onebot/avatar', { data })).json().ok, true)
  assert.ok(mock.sent('set_qq_avatar')[0].params.file.startsWith('base64://'))
  await fake.call('/avatar/reset')
  assert.equal((await fake.call('/state')).json().avatar.custom, false)
  assert.equal((await fake.call('/avatar')).raw().length, before.length)
})

test('日志里没有令牌原文', async () => {
  const files = readdirSync(join(dataDir, 'logs'))
  const all = files.map((f) => readFileSync(join(dataDir, 'logs', f), 'utf8')).join('\n')
  assert.ok(all.length > 0)
  assert.ok(!all.includes(mock.token), '日志里出现了 token')
})

test('重新开始：归档会话，下一条消息开新会话', async () => {
  const before = Object.keys((await fake.call('/state')).json().sessions).length
  assert.ok(before > 0)
  const { recordUsage } = await import('../../src/core/llm/usage/usage.ts')
  await recordUsage({ module: 'memory', usage: { inputTokens: 95 } })
  await recordUsage({ module: 'chat', chat: 'private:1#qq/adapter-onebot', usage: { outputTokens: 31 } })
  const read = async () => (await fake.call('/usage?range=all')).json()
  assert.ok((await read()).current.totalTokens >= 126)
  const r = (await fake.call('/sessions/reset', {
    platform: 'qq', botId: 'adapter-onebot', selfId: BOT, resetUsage: true,
  })).json()
  assert.equal(r.ok, true, r.message)
  assert.equal(Object.keys((await fake.call('/state')).json().sessions).length, 0)
  const after = await read()
  assert.equal(after.current.totalTokens, 0)
  assert.equal(after.latestContext, undefined)
  assert.deepEqual(after.current.byModule, [])
  assert.equal(after.current.runs, 0)
  await recordUsage({ module: 'memory', usage: { inputTokens: 12 } })
  assert.equal((await read()).current.totalTokens, 12)
})

test('语音发不出去时退回成发文字', async () => {
  mock.state.failRecord = true
  const n = sentTo('private', OWNER).length
  mock.push(priv(OWNER, text('晚安')))
  await until(
    () =>
      sentTo('private', OWNER)
        .slice(n)
        .some(
          (c) =>
            c.params.message[0].type === 'text' && c.params.message[0].data.text.includes('晚安'),
        ),
    20000,
  )
  mock.state.failRecord = false
})

test(
  '明确要语音但她只打了字：插件强制转成语音',
  { skip: process.platform !== 'win32' && '依赖 Windows TTS 引擎' },
  async () => {
    const n = sentTo('private', OWNER).length
    mock.push(priv(OWNER, text('用语音说你好')))
    await until(
      () =>
        sentTo('private', OWNER)
          .slice(n)
          .some((c) => c.params.message[0].type === 'record'),
      20000,
    )
    assert.ok(
      !sentTo('private', OWNER)
        .slice(n)
        .some(
          (c) => c.params.message[0].type === 'text' && c.params.message[0].data.text === '你好呀',
        ),
    )
  },
)

test('连发合并：一口气发两句，她只回一次', async () => {
  const before = fake.turns.length
  mock.push(priv(OWNER, text('第一句')))
  await sleep(150)
  mock.push(priv(OWNER, text('第二句')))
  await until(() => fake.turns.length > before)
  await sleep(800)
  assert.equal(fake.turns.length, before + 1, '两句合成了一轮')
  assert.match(fake.turns.at(-1).userText, /第一句[\s\S]*第二句/)
})

test('本地 CosyVoice：裸 PCM 包成 WAV 发出语音', async () => {
  const http = await import('node:http')
  let got = null
  const srv = http.createServer(async (req, res) => {
    let b = ''
    for await (const c of req) b += c
    got = { url: req.url, body: new URLSearchParams(b) }
    res.end(Buffer.alloc(22050 * 2 * 0.5))
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  await fake.call('/save', {
    voice: {
      engine: 'cosyvoice',
      cosyvoice: { url: `http://127.0.0.1:${srv.address().port}`, spkId: '中文女' },
    },
  })
  const r = (await fake.call('/voice/test', { text: '你好呀' })).json()
  srv.close()
  await fake.call('/save', { voice: { engine: 'windows' } })
  assert.equal(r.ok, true, r.message)
  assert.equal(r.engine, 'cosyvoice')
  assert.equal(got.url, '/inference_sft')
  assert.equal(got.body.get('tts_text'), '你好呀')
  assert.equal(Buffer.from(r.data, 'base64').toString('ascii', 0, 4), 'RIFF')
})

test('生图：主人让她画图，调生图服务并把图发出去', async (t) => {
  const http = await import('node:http')
  let body = null
  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')
  const srv = http.createServer(async (req, res) => {
    let b = ''
    for await (const c of req) b += c
    body = JSON.parse(b)
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }))
  })
  t.after(() => srv.close())
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  await fake.call('/save', {
    modules: { imagegen: { enabled: true } },
    imageGen: {
      enabled: true,
      baseUrl: `http://127.0.0.1:${srv.address().port}/v1`,
      model: 'test-model',
      apiKey: 'img-key-123456',
      stylePrompt: '可爱风',
    },
  })
  const n = sentTo('private', OWNER).length
  mock.push(priv(OWNER, text('画一只鲸鱼，测试网关发图。')))
  await until(
    () =>
      sentTo('private', OWNER)
        .slice(n)
        .some((c) => c.params.message[0].type === 'image'),
    28000,
  )
  assert.equal(body.model, 'test-model')
  assert.match(body.prompt, /可爱风.*一只蓝色小鲸鱼/)
  const st = (await fake.call('/state')).json()
  assert.equal(st.config.imageGen.apiKey, '', '生图密钥不回传')
  assert.equal(st.config.imageGen.apiKeySet, true)
})

test('生图工具结果：宿主登记的预览可交给模型，关闭预览或登记失败时只给文字（#37）', async (t) => {
  const http = await import('node:http')

  const png = fakePng(240, 240, 7)
  const srv = http.createServer(async (req, res) => {
    for await (const _ of req) {
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }))
  })
  t.after(() => srv.close())
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const baseUrl = `http://127.0.0.1:${srv.address().port}/v1`

  const draw = async (seeOwn = true) => {
    const request = '画一只鲸鱼，预览用例 ' + fake.turns.length + '。'
    const drawTurn = () =>
      fake.turns.find((turn) =>
        turn.userText.includes(request) &&
        turn.toolCalls?.some((call) => call.name === 'aura-tool-draw_image')
      )
    await fake.call('/save', {
      modules: { imagegen: { enabled: true } },
      imageGen: { enabled: true, baseUrl, model: 'test-model', apiKey: 'img-key-123456', seeOwn },
    })
    mock.push(priv(OWNER, text(request)))
    await until(drawTurn, 28000)
    return drawTurn().toolCalls.find((c) => c.name === 'aura-tool-draw_image').result
  }

  const withImg = await draw()
  assert.equal(withImg.ok, true, withImg.message)
  assert.ok(withImg.image, '能看图的模型应拿到 image')
  assert.equal(withImg.image.type, 'image')
  assert.ok(withImg.image.attachment?.attachmentId, '要登记成附件块')
  assert.equal(withImg.image.data, undefined, '不要裸 base64')
  const blocks = (await import('../../packages/modules/imagegen/engine.ts')).drawResultBlocks(
    {},
    withImg,
  )
  assert.equal(blocks.length, 2)
  assert.equal(blocks[1].type, 'image')
  assert.doesNotMatch(withImg.message, /你自己看到的画面/, '不再额外调模型写描述')
  assert.match(withImg.message || '', /画作编号 #1/, '画完给一个画作编号，换头像／收表情时用')

  assert.ok(
    withImg.path && /\.png$/.test(withImg.path),
    '能看图时要返回本地路径：' + JSON.stringify(withImg.path),
  )
  assert.match(withImg.message || '', /已保存到本机：/, '路径写进工具结果文字里')
  const { existsSync } = await import('node:fs')
  assert.equal(existsSync(withImg.path), true, '路径对应的文件真的存在')
  assert.equal(withImg.prompt, '一只蓝色小鲸鱼', '带上原始提示词')
  assert.ok(Number(withImg.bytes) > 0 && Number(withImg.elapsedMs) >= 0, '带字节数和耗时')

  const noLook = await draw(false)
  assert.equal(noLook.image, undefined, '关掉看一眼就不该塞图')
  assert.match(noLook.message || '', /没把图给你看/)
  assert.match(noLook.message || '', /画作编号 #1/)
  assert.doesNotMatch(noLook.message || '', /已保存到本机/, '开关关着时也不给路径')

  const admit = fake.ctx.attachments.admitPromptContent
  try {
    fake.ctx.attachments.admitPromptContent = async () => []
    const noPreview = await draw()
    assert.equal(noPreview.image, undefined)
    assert.match(noPreview.message, /没能把图片交给你看/)
    assert.doesNotMatch(noPreview.message, /已保存到本机/)
  } finally {
    fake.ctx.attachments.admitPromptContent = admit
    await fake.call('/save', { imageGen: { seeOwn: true } })
  }
})

test('画作编号：收表情能用，而且不靠文件路径', async () => {
  const before = (await fake.call('/stickers' + stickerQuery)).json().items.length
  mock.push(priv(OWNER, text('收画作表情测试')))
  const b = await lastCall('收画作表情测试')
  assert.equal(b.result.ok, true, JSON.stringify(b.result))
  const items = (await fake.call('/stickers' + stickerQuery)).json().items
  assert.equal(items.length, before + 1, '自己画的图能收进表情库')
  assert.ok(
    items.some((i) => i.name === '自画像'),
    '名字用她给的那个',
  )
  mock.push(priv(OWNER, text('存画作表情测试')))
  const saved = await lastCall('存画作表情测试')
  assert.equal(saved.result.ok, true, JSON.stringify(saved.result))
  assert.ok(saved.args.painting, '上游 save 工具也支持显式画作参数')
  mock.push(priv(OWNER, text('不存在画作表情测试')))
  const missing = await lastCall('不存在画作表情测试')
  assert.equal(missing.result.ok, false, '编号不存在时不能退回最近收到的图片')
  assert.match(missing.result.message, /找不到画作/)
})

test('面板试运行生图可保存并登记画作，只截获图片、不实际发送到 QQ', async () => {
  const http = await import('node:http')
  const { existsSync } = await import('node:fs')
  const png = fakePng(240, 240, 9)
  const srv = http.createServer(async (req, res) => {
    for await (const _ of req) {
    }
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }))
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  const baseUrl = `http://127.0.0.1:${srv.address().port}/v1`
  try {
    await fake.call('/save', {
      modules: { imagegen: { enabled: true } },
      imageGen: { enabled: true, baseUrl, model: 'test-model', apiKey: 'img-key-123456' },
    })
    const before = sentTo('private', OWNER).length
    const run = (
      await fake.call('/modules/tool', { name: 'draw_image', args: { prompt: '一只蓝色小鲸鱼' } })
    ).json()
    assert.equal(run.ok, true, run.message)
    assert.equal(run.result.ok, true, run.result.message)
    assert.match(run.result.message, /模拟发送，图片未实际发送/)
    assert.doesNotMatch(run.result.message, /画好发出去了/)
    assert.ok(existsSync(run.result.path), '画作仍要存盘')
    assert.match(run.result.message, /画作编号 #1/)
    assert.match(JSON.stringify(run.sent), /\[生图\]/)
    const deliveries = sentTo('private', OWNER)
      .slice(before)
      .flatMap((call) => call.params.message)
    assert.ok(
      !deliveries.some(
        (segment) => segment.type === 'image' || segment.data.text === '好，我来画。',
      ),
      '试运行的图片和提示只出现在面板回执里',
    )
  } finally {
    await fake.call('/save', {})
    srv.close()
  }
})

test('生图工具按需加载：旧订阅接口停用后提示选择支持的接口', async () => {
  const turn = [...fake.turns]
    .reverse()
    .find((t) => (t.toolCalls || []).some((c) => c.name === 'aura-tool-draw_image'))
  const agent = turn && fake.agents.get(turn.sessionId)
  assert.ok(agent, '应该有已挂载的会话')
  const prevProvider = (await fake.call('/state')).json().config.imageGen.provider || 'openai'
  try {
    await fake.call('/save', { imageGen: { enabled: true, provider: 'codex' } })
    assert.equal(api.hub.turnSendersAllOwner(turn.sessionId), false, '空闲时没有主人权限')
    const before = fake.turns.length
    mock.push(priv(OWNER, text('画一只鲸鱼，测试保存表情。')))
    await until(
      () =>
        fake.turns
          .slice(before)
          .some((t) => (t.toolCalls || []).some((c) => c.name === 'aura-tool-draw_image')),
      15000,
    )
    const t = fake.turns
      .slice(before)
      .find((x) => (x.toolCalls || []).some((c) => c.name === 'aura-tool-draw_image'))
    const call = t.toolCalls.find((c) => c.name === 'aura-tool-draw_image')
    assert.equal(call.result.ok, false, '旧接口应停止生成')
    assert.equal(call.result.message, '请在生图设置中选择可用的生图服务', '应引导选择受支持的接口')
  } finally {
    await fake.call('/save', { imageGen: { provider: prevProvider, enabled: true } })
  }
})

test('面板保存设置后，已挂载会话的工具清单立即刷新（不用等新消息）', async () => {
  const turn = [...fake.turns]
    .reverse()
    .find((t) => (t.toolCalls || []).some((c) => c.name === 'aura-tool-draw_image'))
  const agent = fake.agents.get(turn.sessionId)
  fake.emit('session/event', agent.session, {
    type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: '测试工具刷新' }] },
  })
  try {
    assert.ok(agent.tools.has('aura-tool-draw_image'))
    await fake.call('/save', { imageGen: { enabled: false } })
    assert.ok(!agent.tools.has('aura-tool-draw_image'), '关掉生图后，已挂会话里的工具应该立刻消失')
    assert.ok(!agent.tools.get('aura-tool-load_tools')?.description.includes('imagegen：'))
    await fake.call('/save', { imageGen: { enabled: true } })
    assert.ok(agent.tools.has('aura-tool-draw_image'))
    assert.match(agent.tools.get('aura-tool-load_tools').description, /imagegen：/)
  } finally {
    fake.emit('session/event', agent.session, {
      type: 'turn/end', data: { turn: 999990, reason: { kind: 'completed' } },
    })
    await fake.call('/save', { imageGen: { enabled: true } })
  }
})

test('每日整理：往日的临时流水整理后清空，今天的保留', async () => {
  const { messageLogOf } = await import('../../src/core/store/messages.ts')
  const store = await messageLogOf(
    api.modules.services.get('database'),
    '',
    join(dataDir, 'chatlog'),
  )
  for (const [i, text] of ['你好', '我喜欢吃辣', '周末一起打游戏吧', '好呀'].entries()) {
    await store.append('2026-01-01', {
      t: i,
      chatId: `private:${OWNER}#qq/adapter-onebot`,
      who: i % 2 ? 'bot' : 'xiaoming',
      text,
    })
  }
  const r = (await fake.call('/memory/extract', {})).json()
  assert.equal(r.ok, true, r.message)
  assert.equal((await store.days()).includes('2026-01-01'), false, '往日的流水被清空')
  const today = new Date()
  const key = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
  assert.equal((await store.days()).includes(key), true, '今天的流水保留')
})

test('表情包只在控制台修改名称、标签和删除', async () => {
  const query = '?platform=qq&botId=adapter-onebot&selfId=' + BOT
  const up = (
    await fake.call('/sticker/upload' + query, {
      data: fakePng(200, 200, 9).toString('base64'),
      name: '测试猫猫',
    })
  ).json()
  assert.equal(up.ok, true, up.message)
  const items = async () => (await fake.call('/stickers' + query)).json().items
  const target = (await items()).find((item) => item.name === '测试猫猫')
  assert.ok(target)
  assert.equal(
    (
      await fake.call('/sticker/rename' + query, {
        md5: target.md5,
        name: '改过的名字',
        tags: ['开心'],
      })
    ).json().ok,
    true,
  )
  const renamed = (await items()).find((item) => item.md5 === target.md5)
  assert.equal(renamed.name, '改过的名字')
  assert.deepEqual(renamed.tags, ['开心'])
  assert.equal(
    (await fake.call('/sticker/delete' + query, { md5: target.md5, remote: false })).json().ok,
    true,
  )
  assert.ok(!(await items()).some((item) => item.md5 === target.md5))
})

test('翻聊天记录：读当前聊天更早的消息', async () => {
  mock.state.history = [
    {
      time: Math.ceil(Date.now() / 1000),
      message_id: 89001,
      user_id: Number(OWNER),
      sender: { user_id: Number(OWNER), nickname: '老张' },
      message: [{ type: 'text', data: { text: '上周说好去吃火锅' } }],
    },
  ]
  mock.push(priv(OWNER, text('翻聊天记录看看')))
  await until(
    () => fake.turns.at(-1)?.userText.includes('翻聊天记录') && fake.turns.at(-1).toolCalls.length,
  )
  assert.match(fake.turns.at(-1).toolCalls[0].result.message, /老张：上周说好去吃火锅/)
})

const lastCall = (word) =>
  until(() => {
    const t = fake.turns.at(-1)
    return t && String(t.userText || t.inputText || '').includes(word) && t.toolCalls.length
      ? t.toolCalls[0]
      : null
  })

test('#52 发文件：主人私聊让她发本机文件，使用 OneBot 私聊文件段', async () => {
  const before = fileMessages('private').length
  mock.push(priv(OWNER, text('发文件测试一')))
  await until(() => fileMessages('private').length > before)
  const call = fileMessages('private').at(-1)
  assert.equal(String(call.params.user_id), OWNER)
  assert.equal(call.params.file, pathToFileURL(sendFilePath).href)
  assert.equal(call.params.name, '发个文件.txt')
  await until(() =>
    sentTo('private', OWNER).some((c) =>
      c.params.message.some((s) => s.type === 'text' && s.data.text === '文件发出去啦'),
    ),
  )
  assert.equal(fake.turns.at(-1).toolCalls.at(-1).result.ok, true)
})

test('#52 发文件：网关看不到本机路径时，小文件自动改走 base64', async () => {
  mock.state.failUploadPath = true
  try {
    const before = fileMessages('private').length
    mock.push(priv(OWNER, text('发文件测试二')))
    await until(() => fileMessages('private').length >= before + 2)
    const tried = fileMessages('private').slice(before)
    assert.equal(tried[0].params.file, pathToFileURL(sendFilePath).href, '先按本机路径发')
    assert.match(String(tried[1].params.file), /^base64:\/\//)
    assert.equal(
      Buffer.from(String(tried[1].params.file).slice('base64://'.length), 'base64').toString(
        'utf8',
      ),
      '这是一个测试文件',
    )
    await until(() =>
      sentTo('private', OWNER).some((c) =>
        c.params.message.some((s) => s.type === 'text' && s.data.text === '文件发出去啦'),
      ),
    )
  } finally {
    mock.state.failUploadPath = false
  }
})

test('#52 发文件：模拟测试里只截获，不真的上传', async () => {
  const before = fileUploadCount()
  const r = (
    await fake.call('/modules/tool', {
      name: 'send_file',
      args: { file: sendFilePath, name: '发个文件.txt' },
    })
  ).json()
  assert.equal(r.ok, true)
  assert.equal(r.result.ok, true, r.result.message)
  assert.match(JSON.stringify(r.sent), /\[文件\]/)
  assert.equal(fileUploadCount(), before, '模拟里不能真上传')
})

test('#52 发文件：只允许发 QQ 工作区 / 面板加过的目录里的文件', async () => {
  const before = fileUploadCount()
  mock.push(priv(OWNER, text('发文件越界一')))
  const { result } = await lastCall('发文件越界一')
  assert.equal(result.ok, false)
  assert.match(result.message, /目录|工作区/)
  assert.equal(fileUploadCount(), before, '越界的文件没有上传')
})

test('#52 发文件：超过大小上限不发，并说明上限', async () => {
  const before = fileUploadCount()
  mock.push(priv(OWNER, text('发文件超限一')))
  await until(() =>
    sentTo('private', OWNER).some((c) =>
      c.params.message.some((s) => s.type === 'text' && String(s.data.text).includes('文件太大')),
    ),
  )
  assert.equal(fileUploadCount(), before, '超限的文件没有上传')
})

test('#52 发文件：主人让她发给白名单里的群（使用群文件段）', async () => {
  const before = fileMessages('group').length
  mock.push(priv(OWNER, text('发文件发给群一')))
  await until(() => fileMessages('group').length > before)
  const call = fileMessages('group').at(-1)
  assert.equal(String(call.params.group_id), '555')
  assert.equal(call.params.file, pathToFileURL(sendFilePath).href)
  assert.equal(call.params.name, '发个文件.txt')
})

test('#52 发文件：target 不在白名单里就拒绝', async () => {
  const before = fileUploadCount()
  mock.push(priv(OWNER, text('发文件目标越界一')))
  await until(() =>
    sentTo('private', OWNER).some((c) =>
      c.params.message.some(
        (s) => s.type === 'text' && String(s.data.text).includes('不在白名单里'),
      ),
    ),
  )
  assert.equal(fileUploadCount(), before)
})

test('#52 发文件：旧档案显式禁用本机文件发送后不提供工具', async () => {
  await fake.call('/save', { files: { enabled: false } })
  try {
    const before = fileUploadCount()
    mock.push(priv(OWNER, text('发文件测试三')))
    await until(() =>
      sentTo('private', OWNER).some((c) =>
        c.params.message.some(
          (s) => s.type === 'text' && String(s.data.text).includes('没有这个工具'),
        ),
      ),
    )
    assert.equal(fileUploadCount(), before, '关掉后不会上传')
  } finally {
    await fake.call('/save', { files: { enabled: true } })
  }
})

test('#58 在 DSH 会话窗口里直接打字：这一轮按主人说的算（重开会话后也一样）', async () => {
  await fake.call('/sessions/reset', { platform: 'qq', botId: 'adapter-onebot' })

  const n = fake.turns.length
  mock.push(priv(OWNER, text('在吗')))
  await until(() => {
    const id = api.hub.sessions()[`private:${OWNER}#qq/adapter-onebot`]?.sessionId
    return id && fake.turns.slice(n).some((turn) => turn.sessionId === id)
  })

  const sid = api.hub.sessions()[`private:${OWNER}#qq/adapter-onebot`]?.sessionId
  assert.ok(sid, '新会话建出来了')

  api.hub.onSessionEvent(
    { id: sid },
    {
      type: 'user/message',
      data: {
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: '帮我把 B 站头像改一下' }],
      },
    },
  )
  assert.equal(api.hub.turnSendersAllOwner(sid), true, '面板里直接打字也算主人')
  assert.equal(api.hub.turnHasOwner(sid), true)

  const tool = fake.agents.get(sid)?.tools.get('aura-tool-chat_whitelist')
  if (tool) {
    const r = await tool.execute(
      { action: 'add', kind: 'private', id: '30000003' },
      { agent: fake.agents.get(sid) },
    )
    assert.equal(r.ok, false)
  }

  api.hub.onSessionEvent(
    { id: sid },
    { type: 'turn/end', data: { turn: 999999, reason: { kind: 'completed' } } },
  )
  api.hub.onSessionEvent(
    { id: sid },
    {
      type: 'user/message',
      data: { role: 'user', source: { kind: 'aurabot' }, content: [{ type: 'text', text: 'x' }] },
    },
  )
  assert.equal(
    api.hub.turnSendersAllOwner(sid),
    false,
    '没有接纳平台请求的回合不能沿用私聊主人身份',
  )
})

test('模块热重载后：已有会话下一轮会重挂新实例的工具（issue #73）', async (t) => {
  const modsDir = storeDir('modules', 'probe73')
  t.after(() => cleanupDir(modsDir))
  mkdirSync(modsDir, { recursive: true })
  writeFileSync(
    join(modsDir, 'package.json'),
    JSON.stringify({ name: 'probe73', version: '1.0.0', main: 'index.mjs', aurabot: { api: 3 } }),
  )
  const writeProbe = (v) =>
    writeFileSync(
      join(modsDir, 'index.mjs'),
      `export function apply(api) {
    api.tool(({ chat, level }) => level === 'chat' ? [] : [api.defineTool({
      name: 'probe73', description: '探针', properties: {},
      execute: async () => ({ ok: true, message: ${JSON.stringify(v)} }),
    })])
}`,
    )
  const ask = async () => {
    const n = fake.turns.length
    mock.push(priv(OWNER, text('热重载探针。')))
    const turn = await until(() =>
      fake.turns.slice(n).find((t) => t.userText.includes('热重载探针。')),
    )
    return turn
  }
  writeProbe('v1')
  await api.modules.sync()
  const original = await ask()
  assert.match(original.reply, /探针:v1/)
  writeProbe('v2')
  await api.modules.sync()
  const reloaded = await ask()
  assert.equal(reloaded.sessionId, original.sessionId, '重载必须保留原有会话')
  assert.match(reloaded.reply, /探针:v2/, '同一会话应调用重载后的工具实现')
})

test('#77 群里 at 标签和表情包同时出现：at 是真 @，表情包单独一条', async () => {
  const up = (
    await fake.call('/sticker/upload' + stickerQuery, {
      data: fakePng(200, 200, 7).toString('base64'),
      name: '开心',
    })
  ).json()
  assert.equal(up.ok, true)
  const before = sentTo('group', '557').length
  mock.push(grp('557', '999', mention('at+表情测试。'), 'xiaoming'))
  await until(() =>
    sentTo('group', '557')
      .slice(before)
      .some((c) => c.params.message.some((s) => s.type === 'image')),
  )
  const sent = sentTo('group', '557')
    .slice(before)
    .map((c) => c.params.message)
  const atMsg = sent.find((m) => m.some((s) => s.type === 'at'))
  assert.ok(atMsg, '要有真 @ 消息：' + JSON.stringify(sent))
  assert.deepEqual(
    sent.flat().filter((seg) => seg.type === 'at' || seg.type === 'reply'),
    [{ type: 'at', data: { qq: OWNER } }],
    '只提醒模型指定的人，不额外提醒或引用触发消息的群友',
  )
  assert.ok(
    sent.some((m) => m !== atMsg && m.some((s) => s.type === 'image')),
    '表情包要单独一条：' + JSON.stringify(sent),
  )
  assert.ok(
    !sent.some((m) => m.some((s) => s.type === 'text' && /@10000001/.test(s.data.text))),
    '不能把 at 降级成文字：' + JSON.stringify(sent),
  )
})

test('慢工具卡住超过 1.5 秒先发一条「正在做」提示，不让主人干等整轮（issue #74）', async (t) => {
  const modsDir = storeDir('modules', 'slow74')
  t.after(() => cleanupDir(modsDir))
  mkdirSync(modsDir, { recursive: true })
  writeFileSync(
    join(modsDir, 'package.json'),
    JSON.stringify({ name: 'slow74', version: '1.0.0', main: 'index.mjs', aurabot: { api: 3 } }),
  )
  writeFileSync(
    join(modsDir, 'index.mjs'),
    `export function apply(api) {
    api.tool(({ chat, level }) => level === 'chat' ? [] : [api.defineTool({
      name: 'slow74', description: '慢工具探针',
      slow: '还在忙，稍等一会儿～',
      properties: {},
      execute: async () => { await new Promise((r) => setTimeout(r, 1800)); return { ok: true, message: '慢的好了' } },
    })])
}`,
  )
  await api.modules.sync()
  const before = mock.calls.length
  const start = fake.turns.length
  mock.push(priv(OWNER, text('慢工具测试。')))
  const completed = await until(() =>
    fake.turns.slice(start).find((turn) => turn.userText.includes('慢工具测试。')),
  )
  assert.ok(completed.toolCalls.some((c) => c.name === 'aura-tool-slow74' && c.result?.ok))
  assert.match(completed.reply, /慢工具好了/)

  await until(
    () =>
      mock.calls
        .slice(before)
        .some(
          (c) =>
            c.action === 'send_private_msg' &&
            JSON.stringify(c.params.message).includes('慢工具好了'),
        ),
    8000,
  )
  const sent = mock.calls
    .slice(before)
    .filter((c) => c.action === 'send_private_msg')
    .map((c) => c.params.message)
  const texts = sent.map((m) =>
    (m || [])
      .filter((s) => s.type === 'text')
      .map((s) => s.data.text)
      .join(''),
  )
  const noticeAt = texts.findIndex((x) => /还在忙/.test(x))
  const doneAt = texts.findIndex((x) => /慢工具好了/.test(x))
  assert.ok(noticeAt >= 0, '慢工具卡住时要先发提示：' + JSON.stringify(texts))
  assert.ok(doneAt > noticeAt, '提示要比最终回复先到：' + JSON.stringify(texts))
})

test('来源章标明说话人：主人 owner，别人 guest，后台任务 none（#145）', async () => {
  const speaker = async (event, marker) => {
    const start = fake.turns.length
    mock.push(event)
    const turn = await until(() => fake.turns.slice(start).find((t) => t.userText.includes(marker)))
    return turn.source.speaker
  }
  assert.deepEqual(await speaker(priv(OWNER, text('私聊来源章。')), '私聊来源章。'), {
    role: 'owner',
    chat: 'private',
  })
  assert.deepEqual(
    await speaker(grp('557', OWNER, mention('管理者来源章。'), '主人'), '管理者来源章。'),
    { role: 'owner', chat: 'group' },
  )
  assert.deepEqual(
    await speaker(grp('557', '999', mention('群友来源章。'), '群友'), '群友来源章。'),
    { role: 'guest', chat: 'group' },
  )
  const start = fake.turns.length
  await api.hub.runSystemTurn('source-test', '来源章', '后台来源章。', { timeoutMs: 5000 })
  const background = fake.turns.slice(start).find((t) => t.userText.includes('后台来源章。'))
  assert.deepEqual(background?.source.speaker, { role: 'none' })
})

test('DSH 要授权时合并成一条通知到主人 QQ（整个 DSH，不只 Aurabot 工作区）（#136）', async () => {
  let sid = api.hub.sessions()['private:10000001#qq/adapter-onebot']?.sessionId
  if (!sid) {
    const n = fake.turns.length
    mock.push(priv(OWNER, text('建审批测试会话')))
    await until(() => fake.turns.length > n)
    sid = api.hub.sessions()['private:10000001#qq/adapter-onebot']?.sessionId
  }
  assert.ok(sid, '主人私聊会话已建好')
  await sleep(300)
  await until(() => !api.hub.busy())
  const before = mock.calls.length
  const ask = {
    type: 'approval/asked',
    data: { id: 'approval-1', toolName: 'pwsh', reason: '要跑命令' },
  }
  fake.emit('session/event', { id: sid, title: '测试会话' }, ask)
  fake.emit('session/event', { id: sid, title: '测试会话' }, ask)
  fake.emit(
    'session/event',
    { id: 'external-workspace-session', title: '另一个项目' },
    {
      type: 'approval/asked',
      data: { id: 'approval-external', toolName: 'pwsh', reason: '别的项目' },
    },
  )

  await until(
    () =>
      mock.calls
        .slice(before)
        .some(
          (c) =>
            c.action === 'send_private_msg' && JSON.stringify(c.params.message).includes('pwsh'),
        ),
    20000,
  )
  await sleep(200)
  const sent = mock.calls
    .slice(before)
    .filter(
      (c) =>
        c.action === 'send_private_msg' &&
        String(c.params.user_id) === OWNER &&
        JSON.stringify(c.params.message).includes('pwsh'),
    )
  assert.equal(sent.length, 1, '窗口内的几条合并成一条，重复的按 id 去重')
  assert.match(JSON.stringify(sent[0].params.message), /pwsh/, '消息里要能看到是哪个工具')
})

test('主人私聊和群聊没有本轮请求者时均不继承权限', async () => {
  const n = fake.turns.length
  mock.push(priv(OWNER, text('私聊兜底测试。')))
  const turn = await until(() =>
    fake.turns.slice(n).find((t) => t.userText.includes('私聊兜底测试。')),
  )
  const sid = turn.sessionId
  assert.ok(sid, '主人私聊会话应该已经建过')
  api.hub.simulateTurn(sid, [])
  api.hub.onSessionEvent(
    { id: sid },
    { type: 'turn/end', data: { turn: 999, reason: { kind: 'completed' } } },
  )
  assert.equal(api.hub.turnSendersAllOwner(sid), false)
  assert.equal(api.hub.turnHasOwner(sid), false)
  const start = fake.turns.length
  mock.push(grp('557', '999', mention('群聊兜底测试。')))
  const group = await until(() =>
    fake.turns.slice(start).find((t) => t.userText.includes('群聊兜底测试。')),
  )
  api.hub.simulateTurn(group.sessionId, [])
  api.hub.onSessionEvent(
    { id: group.sessionId },
    { type: 'turn/end', data: { turn: 998, reason: { kind: 'completed' } } },
  )
  assert.equal(api.hub.turnSendersAllOwner(group.sessionId), false, '群聊不能兜底成主人')
})

test('上一轮还在跑时排队的新消息，不会让下一轮的「仅主人」判断失效（#90）', async (t) => {
  const modsDir = storeDir('modules', 'permprobe90')
  t.after(() => cleanupDir(modsDir))
  mkdirSync(modsDir, { recursive: true })
  writeFileSync(
    join(modsDir, 'package.json'),
    JSON.stringify({
      name: 'permprobe90',
      version: '1.0.0',
      main: 'index.mjs',
      aurabot: { api: 3 },
    }),
  )
  writeFileSync(
    join(modsDir, 'index.mjs'),
    `export function apply(api) {
    api.tool(({ level, sessionId }) => level === 'chat' ? [] : [api.defineTool({
      name: 'permprobe90', description: '权限探针',
      properties: {},
      execute: async () => ({ ok: true, message: 'allOwner=' + api.turnFromOwner(sessionId) }),
    })])
}`,
  )
  await api.modules.sync()
  const start = fake.turns.length
  mock.push(grp('557', OWNER, mention('排队权限测试0。请检查现在发言的人是不是主人？'), '主人'))
  const ready = await until(() =>
    fake.turns
      .slice(start)
      .find((t) => t.toolCalls.some((call) => call.name === 'aura-tool-permprobe90')),
  )
  assert.match(ready.reply, /allOwner=true/)
  permissionTurnStarted = false
  const before = fake.turns.length
  mock.push(grp('557', OWNER, mention('排队权限测试1。请帮我查询天气，好吗？'), '主人'))
  await until(() => permissionTurnStarted)
  mock.push(grp('557', OWNER, mention('排队权限测试2。我能用这个工具了吗？'), '主人'))
  const second = await until(
    () => fake.turns.slice(before).find((t) => /allOwner=/.test(String(t.reply))),
    20000,
  )
  assert.match(String(second.reply), /allOwner=true/, '排队轮次也要认出主人：' + second.reply)
})

test('语音里的表情和语音分开发：表情单独补一条文字气泡（开关关掉就不补）', async () => {
  const http = await import('node:http')
  const srv = http.createServer((req, res) => {
    res.setHeader('content-type', 'audio/wav')
    res.end(wavFixture())
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  await fake.call('/save', {
    voice: {
      engine: 'http',
      emojiSeparate: true,
      http: { urlTemplate: `http://127.0.0.1:${srv.address().port}/tts?text={text}` },
    },
  })
  try {
    const n = sentTo('private', OWNER).length
    mock.push(priv(OWNER, text('表情语音测试')))
    await until(
      () =>
        sentTo('private', OWNER)
          .slice(n)
          .some((c) =>
            (c.params.message || []).some((s) => s.type === 'text' && s.data.text === '😁'),
          ),
      20000,
    )
    const after = sentTo('private', OWNER).slice(n)
    assert.equal(
      after.filter((c) => (c.params.message || []).some((s) => s.type === 'record')).length,
      1,
      '语音条还是单独的 1 条',
    )
    const emojiMsg = after.find((c) =>
      (c.params.message || []).some((s) => s.type === 'text' && s.data.text === '😁'),
    )
    assert.deepEqual(emojiMsg.params.message, [{ type: 'text', data: { text: '😁' } }])
    assert.ok(after.every((c) => !(c.params.message || []).some((s) => s.type === 'face')))

    await fake.call('/save', { voice: { emojiSeparate: false } })
    const m2 = sentTo('private', OWNER).length
    mock.push(priv(OWNER, text('表情语音测试')))
    await until(
      () =>
        sentTo('private', OWNER)
          .slice(m2)
          .some((c) => (c.params.message || []).some((s) => s.type === 'record')),
      20000,
    )
    await sleep(800)
    assert.equal(
      sentTo('private', OWNER)
        .slice(m2)
        .filter((c) =>
          (c.params.message || []).some((s) => s.type === 'text' && s.data.text === '😁'),
        ).length,
      0,
      '关掉补发后不该多出表情消息',
    )

    let last = -1
    for (let i = 0; i < 24 && last !== mock.calls.length; i++) {
      last = mock.calls.length
      await sleep(250)
    }
  } finally {
    srv.close()
    await fake.call('/save', { voice: { engine: 'windows', emojiSeparate: true } })
  }
})

test('语音发出去、补发表情失败：这一轮不算没发出去（补发和 failStore 隔开）', async () => {
  const http = await import('node:http')
  const srv = http.createServer((req, res) => {
    res.setHeader('content-type', 'audio/wav')
    res.end(wavFixture())
  })
  await new Promise((r) => srv.listen(0, '127.0.0.1', r))
  await fake.call('/save', {
    voice: {
      engine: 'http',
      emojiSeparate: true,
      http: { urlTemplate: 'http://127.0.0.1:' + srv.address().port + '/tts?text={text}' },
    },
  })
  const d = new Date()
  const day =
    d.getFullYear() +
    '-' +
    String(d.getMonth() + 1).padStart(2, '0') +
    '-' +
    String(d.getDate()).padStart(2, '0')
  const bots = () => {
    try {
      return rowsOfRoot(dataDir)
        .filter((row) => new Date(row.t).toLocaleDateString('sv-SE') === day)
        .filter((x) => x.who === 'bot')
    } catch {
      return []
    }
  }
  try {
    const before = bots().length
    const n = sentTo('private', OWNER).length
    mock.state.failEmojiText = true
    mock.push(priv(OWNER, text('表情补发失败测试')))
    await until(
      () =>
        sentTo('private', OWNER)
          .slice(n)
          .some((c) => (c.params.message || []).some((s) => s.type === 'record')),
      20000,
    )
    await until(() => bots().length > before, 8000)
    assert.ok(
      bots()
        .slice(before)
        .some((x) => /晚安/.test(x.text)),
      '语音发出去了就该记成说过：' + JSON.stringify(bots().slice(before)),
    )
    const tried = mock.calls.filter((c) =>
      [].concat(c.params?.message || []).some((s) => s?.type === 'text' && s.data.text === '😁'),
    )
    assert.ok(tried.length >= 1, '补发那一步确实试过（这次注定失败）')
  } finally {
    mock.state.failEmojiText = false
    srv.close()
    await fake.call('/save', { voice: { engine: 'windows', emojiSeparate: true } })
  }
})

test('群聊：同一段里群友发的图也能看到（限 5 分钟、最多 2 张）；旧视觉配置下仍传图（#181）', async () => {
  const img = (salt) => [
    {
      type: 'image',
      data: { sub_type: 0, file: 'base64://' + fakePng(200, 200, salt).toString('base64') },
    },
  ]

  for (let i = 0; i < 3; i++) mock.push(grp('555', String(810 + i), img(21 + i), '发图' + i))
  await sleep(800)
  let turns = fake.turns.length
  mock.push(grp('555', '820', mention('看看刚才的图。')))
  await until(() => fake.turns.length > turns)
  const t = fake.turns.at(-1)
  assert.equal(t.images, 2, '同一段里的群图最多带 2 张：' + t.userText)
  assert.match(t.userText, /\[图片\]/, '文字里的图片占位还在，但图这次真给她了')

  await fake.call('/save', { model: { vision: 'off' } })
  try {
    mock.push(grp('555', '821', img(31), '发图4'))
    await sleep(800)
    turns = fake.turns.length
    mock.push(grp('555', '822', mention('这张是啥。')))
    await until(() => fake.turns.length > turns)
    const t2 = fake.turns.at(-1)
    assert.ok(t2.images > 0 && t2.images <= 2, '旧视觉设置也应把群友的图片交给当前聊天模型')
    assert.match(t2.userText, /这张是啥/)
  } finally {
    await fake.call('/save', { model: { vision: 'auto' } })
  }
})

test('大 JSON 接口按 Accept-Encoding 压缩', async () => {
  const r = await fake.call('/state', null, { 'accept-encoding': 'gzip' })
  assert.equal(r.status, 200)
  const j = JSON.parse(gunzipSync(r.raw()).toString('utf8'))
  assert.equal(j.ok, true)
  assert.ok(j.config, '解压后还是完整的 state')
  assert.equal('history' in j.mood, false, '心情历史已移出 /state')
})

test('主人委派子会话导入外部参考图，独立验收后将工作区副本发到私聊', async (t) => {
  const downloads = join(dataDir, 'downloads')
  mkdirSync(downloads, { recursive: true })
  const source = join(downloads, 'reference.png')
  const bytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/6isAAAAASUVORK5CYII=',
    'base64',
  )
  writeFileSync(source, bytes)
  const previous = api.getConfig()
  const { importWorkspaceFile } = await import('../../packages/modules/chat-tools/import-file.ts')
  const { childGuard } = await import('../../packages/modules/chat/subagent/policy.ts')
  reference = {}
  const host = fake.ctx.services.subagents
  fake.ctx.services.subagents = {
    getProvider: () => ({ continuable: true }),
    async startActivation({ childId }) {
      const guard = childGuard(childId)
      if (!guard?.allow('read', { file_path: source }) || !guard.allow('write'))
        throw Error('子任务没有读写权限')
      reference.path = await importWorkspaceFile(api.getConfig(), source)
      return { childId, result: Promise.resolve({
        stopReason: 'completed', output: [{ type: 'text', text: '已导入参考图' }],
      }), dispose() {} }
    },
  }
  t.after(async () => {
    reference = undefined
    fake.ctx.services.subagents = host
    await fake.call('/save', { files: previous.files, ownerLevel: previous.ownerLevel })
  })
  await fake.call('/save', { ownerLevel: 'full', files: { ...previous.files, dirs: [downloads] } })
  const before = sentTo('private', OWNER).length
  const first = fake.turns.length
  mock.push(priv(OWNER, text('导入并发送参考图验收。')))
  await until(() => reference.task)
  assert.ok(reference.task.ok, reference.task.message)
  assert.ok(reference.mainTools.includes('aura-tool-import_workspace_file'), '自主选择允许主人直接导入，也可委派')
  const accepted = await until(() => fake.turns.slice(first).flatMap(t => t.toolCalls)
    .find(c => c.name === 'aura-tool-task' && c.args.action === 'accept'))
  assert.ok(accepted.result.ok, accepted.result.message)
  assert.deepEqual(reference.reviewTools, ['aura-tool-task'])
  assert.ok(reference.path.startsWith(process.env.AURABOT_WORKSPACE + sep))
  assert.deepEqual(readFileSync(source), readFileSync(reference.path))
  mock.push(priv(OWNER, text('发送验收后的副本')))
  const turn = await until(() => fake.turns.slice(first)
    .find(t => t.toolCalls.some(c => c.name === 'aura-tool-send_file')))
  assert.equal(turn.toolCalls.find((c) => c.name === 'aura-tool-send_file')?.result.ok, true)
  assert.ok(
    sentTo('private', OWNER)
      .slice(before)
      .some((c) => c.params.message.some((s) => s.type === 'image')),
  )
})

test('OneBot 主人私聊用名单工具放行后，目标可立即开启私聊', async () => {
  mock.push(priv(OWNER, text('放行测试联系人')))
  await until(() =>
    sentTo('private', OWNER).some((call) =>
      call.params.message.some((segment) => segment.data.text === '联系人已放行'),
    ),
  )
  mock.push(priv('30000097', text('在吗')))
  await until(() => sentTo('private', '30000097').length > 0)
})

test('OneBot 主人在获准群中可放行私聊联系人', async () => {
  mock.push(grp('555', OWNER, [{ type: 'at', data: { qq: BOT } }, ...text('群内放行第二位联系人')]))
  await until(
    () =>
      sentTo('group', '555').some((call) =>
        call.params.message.some((segment) => segment.data.text?.trim() === '群内设置成功'),
      ),
    35000,
  )
  mock.push(priv('30000098', text('在吗')))
  await until(() => sentTo('private', '30000098').length > 0)
})

test('独立识图模型保存后只给聊天传描述，清空后恢复原图', async (t) => {
  const original = fake.ctx.llm.stream
  const empty = { provider: '', model: '' }
  t.after(async () => {
    fake.ctx.llm.stream = original
    await fake.call('/save', { chatModels: { vision: empty } })
  })
  const requests = []
  fake.ctx.llm.stream = function (options) {
    if (options.model === 'm-pdef') requests.push(options)
    return original.call(this, options)
  }
  const vision = { provider: 'fake', model: 'm-pdef' }
  const image = { type: 'image', data: { sub_type: 0, file: 'base64://' + fakePng(640, 480, 19).toString('base64') } }
  for (const selected of [vision, empty]) {
    const saved = (await fake.call('/save', { chatModels: { vision: selected } })).json()
    assert.ok(saved.ok, saved.message)
    const n = fake.turns.length
    const label = selected.model ? '独立识图演示' : '恢复聊天看图'
    mock.push(priv(OWNER, [image, ...text(label)]))
    const turn = await until(() => fake.turns.slice(n).find((row) => row.userText.includes(label)))
    assert.equal(turn.images, selected.model ? 0 : 1)
    if (selected.model) assert.match(turn.userText, /图片描述.*小鲸鱼/)
    assert.equal(requests.length, 1)
    assert.equal(requests[0].model, vision.model)
    assert.ok(requests[0].messages.at(-1).content.some((p) => p.type === 'image'))
  }
})

test('非调试模式下网关只有 raw_message 时仍能处理主人私聊', async () => {
  const before = sentTo('private', OWNER).length
  const n = fake.turns.length
  assert.ok(!api.getConfig().debug)
  mock.push(priv(OWNER, undefined, { raw_message: '私聊原文测试' }))
  await until(() => sentTo('private', OWNER).slice(before).some(c => c.params.message[0].data.text === '已收到原文'))
  assert.equal(fake.turns.slice(n).filter(t => t.userText.includes('私聊原文测试')).length, 1)
})
