import { registerPromptsTests } from './e2e-prompts.cases.js'
import { registerGroupsTests } from './e2e-groups.cases.js'
import { registerVoiceTests } from './e2e-voice.cases.js'
import { registerPersonasTests } from './e2e-personas.cases.js'
import { registerImagesTests } from './e2e-images.cases.js'
import { registerFilesTests } from './e2e-files.cases.js'
import { registerPermissionsTests } from './e2e-permissions.cases.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { before, after } from 'node:test'
import { writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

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

const fixture = {
  get fake() { return fake },
  get mock() { return mock },
  get privateTaskStarted() { return privateTaskStarted },
  set privateTaskStarted(value) { privateTaskStarted = value },
  get api() { return api },
  get groupTaskStarted() { return groupTaskStarted },
  set groupTaskStarted(value) { groupTaskStarted = value },
  get storeDir() { return storeDir },
  get dataDir() { return dataDir },
  get lastCall() { return lastCall },
  get sendFilePath() { return sendFilePath },
  get permissionTurnStarted() { return permissionTurnStarted },
  set permissionTurnStarted(value) { permissionTurnStarted = value },
  get reference() { return reference },
  set reference(value) { reference = value },
}

registerPromptsTests({ priv, OWNER, text, until, sentTo, sleep, grp, mention, BOT }, fixture)

function groupTurnsSince(groupId, before) {
  const sid = api.hub.sessions()[`group:${groupId}#qq/adapter-onebot`]?.sessionId
  return fake.turns.slice(before).filter((turn) => turn.sessionId === sid)
}

registerGroupsTests({ BOT, grp, text, until, groupTurnsSince, sleep, sentTo, OWNER, fakePng, priv, stickerQuery, wavFixture }, fixture)

registerVoiceTests({ BOT, grp, until, OWNER, priv, text, fakePng, sleep }, fixture)

registerPersonasTests({ fakePng, BOT, sentTo, OWNER, priv, text, until, sleep }, fixture)

registerImagesTests({ fakePng, priv, OWNER, text, until, stickerQuery, sentTo, BOT }, fixture)

const lastCall = (word) =>
  until(() => {
    const t = fake.turns.at(-1)
    return t && String(t.userText || t.inputText || '').includes(word) && t.toolCalls.length
      ? t.toolCalls[0]
      : null
  })

registerFilesTests({ fileMessages, priv, OWNER, text, until, sentTo, fileUploadCount, lastCall, stickerQuery, fakePng, grp, mention, sleep }, fixture)

registerPermissionsTests({ grp, OWNER, mention, until, wavFixture, sentTo, priv, text, sleep, fakePng, BOT }, fixture)
