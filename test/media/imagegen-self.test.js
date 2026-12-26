import { registerIdentityTests } from './imagegen-self-identity.cases.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../../src/core/config/index.ts'
import { apply } from '../../packages/modules/imagegen/index.ts'
import { cleanupDir } from '../helpers/cleanup.js'
import { hostCtx } from '../helpers/chat-facade.js'

const PNG = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), Buffer.alloc(64)])
const log = { info() {}, debug() {}, warn() {} }
const cfgOf = (imageGen = {}) =>
  normalize({
    imageGen: {
      enabled: true,
      baseUrl: 'https://image.example/v1',
      model: 'draw',
      seeOwn: false,
      stylePrompt: '水彩',
      ...imageGen,
    },
  })
const response = () =>
  new Response(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }))
function sandbox(t) {
  const old = process.env.AURABOT_DATA_DIR
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-self-'))
  process.env.AURABOT_DATA_DIR = dir
  t.after(() => {
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
    cleanupDir(dir)
  })
  return dir
}
function setup(
  cfg,
  {
    look = { image: PNG, appearance: '蓝色短发' },
    owner = true,
    local,
    send = true,
    external,
    userImage,
  } = {},
) {
  let build,
    reads = 0
  const sent = [],
    events = [],
    notices = [],
    lookSessions = []
  const gen = apply({
    root: { read: () => cfg, config: cfg },
    logger: log,
    harness: {},
    server: { get() {}, post() {} },
    effect() {},
    provide() {},
    prompt() {},
    tool: (fn) => {
      build = fn
    },
    lazy: (id) => (id === 'dsh-image' ? external : { addEvent: (e) => events.push(e) }),
    ...hostCtx({
      local,
      ask: async () => '',
      personas: {
        look: (sessionId) => {
          reads++
          lookSessions.push(sessionId)
          return look
        },
      },
      hub: {
        turnSendersAllOwner: () => owner,
        canSeeImages: async () => false,
        modelFor: () => null,
        lastTextOf: () => '',
        sendText: async (...args) => {
          notices.push(args)
          return send
        },
        referenceImage: () => {
          if (userImage) return userImage
          throw new Error('self 不应读取聊天图片')
        },
        sendSegments: async (...args) => {
          sent.push(args)
          return send
        },
      },
    }),
  })
  const tool = build({
    target: { platform: 'qq', botId: 'adapter-onebot', type: 'private', id: '10001' },
    chat: { kind: 'private', chatId: 'private:10001#qq/adapter-onebot', userId: '10001' },
    sessionId: 'self-test',
  })
  return { tool, gen, sent, events, notices, lookSessions, reads: () => reads }
}

registerIdentityTests({ sandbox, response, PNG, setup, cfgOf, log })
