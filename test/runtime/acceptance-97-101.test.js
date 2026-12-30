import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildCrossSessionBackdrop,
  isHighSalienceFact,
  isSmallTalkLine,
} from '../../packages/modules/memory/engine/cross-session.ts'
import {
  DEFAULT_VOXCPM_REF_AUDIO,
  DEFAULT_VOXCPM_TRANSCRIPT,
  resolveVoxcpmReferencePath,
  voxcpmSynth,
} from '../../packages/modules/voice/tts/voxcpm.ts'
import { createImageProviders } from '../../src/core/service/image-providers.ts'
import { schemaToField } from '../../src/core/config/shape/schema.ts'
import { normalize } from '../../src/core/config/index.ts'
import { moveEntry, emptyOrder, ordered } from '../../client/core/nav-order.ts'
import { loadPanel as load, find, text } from '../helpers/panel-render.js'

test('#97 跨会话三层按需记忆：保留高显著度密码原话，压缩打招呼，跨群按关键词召回且不平铺无关群', () => {
  assert.equal(isHighSalienceFact('今日三角洲大门钥匙密码是 123456'), true)
  assert.equal(isSmallTalkLine('早安'), true)
  assert.equal(isSmallTalkLine('哈哈哈'), true)

  const now = Date.now()
  const rows = [
    { chatId: 'group:A#qq/bot1', t: now - 60_000, who: '小明', text: '早安' },
    { chatId: 'group:A#qq/bot1', t: now - 55_000, who: '阿花', text: '早安呀' },
    { chatId: 'group:A#qq/bot1', t: now - 50_000, who: '小红', text: '哈哈哈' },
    {
      chatId: 'group:A#qq/bot1',
      t: now - 40_000,
      who: '小明',
      text: '今日三角洲大门钥匙密码是 123456',
    },
    { chatId: 'group:A#qq/bot1', t: now - 30_000, who: '阿花', text: '收到' },
    { chatId: 'group:C#qq/bot1', t: now - 20_000, who: '老王', text: '今天天气不错准备去公园遛狗' },
  ]

  const onDemand = buildCrossSessionBackdrop(rows, '三角洲密码是多少？', 12)
  assert.equal(onDemand.mode, 'on-demand')
  assert.match(onDemand.text, /今日三角洲大门钥匙密码是 123456/)
  assert.match(onDemand.text, /aura-tool-search_chatlog/)
  assert.doesNotMatch(onDemand.text, /公园遛狗/)
  assert.doesNotMatch(onDemand.text, /早安/)

  const explicit = buildCrossSessionBackdrop(rows, '群里在聊什么', 12)
  assert.equal(explicit.mode, 'explicit')
  assert.match(
    explicit.text,
    /\[关键信息\] \[\d{4}-\d\d-\d\d \d\d:\d\d:\d\d [^\]]+\] 小明：今日三角洲大门钥匙密码是 123456/,
  )
  assert.match(explicit.text, /\[闲聊概览\]/)

  const unrelated = buildCrossSessionBackdrop(rows, '晚上吃红烧肉怎么样', 12)
  assert.equal(unrelated.text, '')
})

test('#98 内置 VoxCPM 零配置默认大肥鱼音色与字幕，且可走自定义 Gradio API 合成 WAV', async (t) => {
  const cfg = normalize({})
  assert.equal(cfg.voice.engine, 'voxcpm')
  assert.equal(cfg.voice.voxcpm.apiOrigin, 'https://voxcpm.modelbest.cn')
  assert.equal(cfg.voice.voxcpm.transcript, DEFAULT_VOXCPM_TRANSCRIPT)

  const refPath = resolveVoxcpmReferencePath('')
  assert.ok(refPath.replace(/\\/g, '/').endsWith(DEFAULT_VOXCPM_REF_AUDIO))
  assert.equal(existsSync(refPath), true, '内置大肥鱼参考音频必须存在')

  const fakeWav = Buffer.concat([
    Buffer.from('RIFF'),
    Buffer.alloc(4),
    Buffer.from('WAVEfmt '),
    Buffer.alloc(64),
  ])
  const outDir = mkdtempSync(join(tmpdir(), 'aurabot-voxcpm-'))
  t.after(() => rmSync(outDir, { recursive: true, force: true }))

  const calls = []
  const file = await voxcpmSynth('你好世界', {
    apiOrigin: 'https://mock.voxcpm.example',
    outDir,
    fetchFn: async (url) => {
      const u = String(url)
      calls.push(u)
      if (u.includes('/upload'))
        return new Response(JSON.stringify(['/tmp/ref.wav']), { status: 200 })
      if (u.endsWith('/call/generate'))
        return new Response(JSON.stringify({ event_id: 'evt-1' }), { status: 200 })
      if (u.includes('/call/generate/evt-1')) {
        return new Response(
          'event: complete\ndata: [{"url":"https://mock.voxcpm.example/gradio_api/file=/tmp/out.wav"}]\n\n',
          { status: 200 },
        )
      }
      if (u.includes('file=/tmp/out.wav')) return new Response(fakeWav, { status: 200 })
      return new Response('not found', { status: 404 })
    },
  })
  assert.equal(existsSync(file), true)
  assert.equal(readFileSync(file).toString('ascii', 0, 4), 'RIFF')
  assert.equal(calls.length, 4)
})

test('#99 & #100 翻唱停用不卡加载中、生图不再展示已移除的自定义服务入口', async () => {
  const p = load(['Song', 'ImageGen'])
  p.setReply({ ok: false, message: '未启动' })
  const songProps = {
    st: {
      config: { song: { maxVoiceSec: 60 }, ext: {} },
      modules: [{ id: 'song', running: false }],
    },
    draft: { song: { maxVoiceSec: 60 }, ext: {} },
    setDraft() {},
    toast() {},
    go() {},
  }
  p.render('Song', songProps)
  await new Promise((r) => setImmediate(r))
  const { tree: songTree } = p.render('Song', songProps)
  assert.ok(!text(songTree).includes('加载中…'), '翻唱停用时不得卡在加载中')
  assert.match(text(songTree), /翻唱/)
  assert.doesNotMatch(text(songTree), /自定义服务/)

  const navigated = []
  const { raw: imgRaw } = p.render('ImageGen', {
    st: { config: {} },
    draft: { imageGen: { provider: 'openai', enabled: true } },
    setDraft() {},
    toast() {},
    reload() {},
    go: (tab) => navigated.push(tab),
  })
  const seg = find(
    imgRaw,
    (n) => n.props?.field?.dynamic?.source === 'imagegen.providers',
  )
  assert.ok(seg, '生图页存在接口格式切换控件')
  const { options } = schemaToField(createImageProviders().options(), 'provider')
  assert.equal(options.some(o => o.value === 'custom'), false)
  assert.ok(options.length > 0)
  seg.props.onChange(options[0].value)
  assert.deepEqual(navigated, [])
})

test('#101 侧栏将条目拖至末尾，不影响其他分组', () => {
  const defaults = [
    'browser',
    'ext:ffmpeg',
    'voice',
    'ext:asr',
    'imagegen',
    'video',
    'song',
    'local',
  ]
  let state = emptyOrder()
  state = moveEntry(state, '服务', 'voice', '服务', 'local', defaults)
  const after = ordered(state, '服务', defaults)
  assert.equal(after[after.length - 1], 'voice', '拖动后条目应置于原分组最底部')
  assert.equal(after.length, defaults.length)
})
