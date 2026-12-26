import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createImageGen } from '../../packages/modules/imagegen/engine.ts'
import { normalize } from '../../src/core/config/index.ts'

export function registerSelectionTests({ sandbox, config, drawTool, privateChat, b64, OTHER, OWNER, log, PNG, groupChat }) {
  test('draw_image 的 image 可选；quote 来源传递；沿用发送、存盘、经历和 seeOwn', async (t) => {
    const dir = sandbox(t),
      cfg = config({ seeOwn: false })
    const s = drawTool(cfg)
    assert.ok(!s.tool.parameters.required.includes('image'))
    const out = await s.tool.execute({ prompt: '换个颜色', image: 'quote' })
    assert.equal(out.ok, true, out.message)
    assert.deepEqual(s.references, [{ chat: privateChat, source: 'quote' }])
    assert.equal(s.generated[0].args.image, b64)
    assert.equal(s.sent.length, 1)
    assert.equal(s.sent[0][0], privateChat.chatId)
    assert.equal(s.sent[0][1][0].attrs.url, 'base64://' + OTHER.toString('base64'))
    assert.deepEqual(readFileSync(out.path), OTHER)
    assert.equal(readdirSync(join(dir, 'imagegen')).length, 1)
    assert.match(s.events[0].text, /^参考了一张图画了/)
    assert.equal(s.events[0].about, OWNER)
    assert.deepEqual(s.events[0].tags, ['画画'])
    assert.equal(out.image, undefined)
    assert.doesNotMatch(out.message, /已保存到本机/)
    const plain = await s.tool.execute({ prompt: '新画' })
    assert.equal(plain.ok, true)
    assert.match(s.events[1].text, /^按提示词画了一张图/)
    assert.equal(s.generated[1].args.image, undefined)
  })

  test('ownerOnly 和 img2img 在读图前检查；拒绝时不生成、不发送、不记经历', async (t) => {
    sandbox(t)
    for (const [cfg, stillOwner, message] of [
      [config(), false, /只给主人/],
      [config({ img2img: false }), true, /参考图功能已关闭/],
    ]) {
      let owner = true
      const s = drawTool(cfg, { turnSendersAllOwner: () => owner })
      owner = stillOwner
      const out = await s.tool.execute({ prompt: '猫', image: 'last' })
      assert.equal(out.ok, false)
      assert.match(out.message, message)
      if (!owner) {
        assert.match(out.message, /本轮未获绘图授权/)
        assert.match(out.message, /群聊也能画/)
        assert.match(out.message, /转私聊不会自动放行/)
      }
      assert.equal(s.references.length + s.generated.length + s.sent.length + s.events.length, 0)
    }
    let calls = 0
    const gen = createImageGen({
      getConfig: () => config({ img2img: false }),
      log,
      local: {
        active: () => true,
        call: async () => {
          calls++
          return PNG
        },
      },
    })
    await assert.rejects(gen.generate('猫', { image: PNG }), /参考图功能已关闭/)
    assert.equal(calls, 0)
    assert.equal(normalize({}).imageGen.img2img, true)
  })

  test('工具拒绝任意路径，不调用生成服务，也不发送或记成功经历', async (t) => {
    sandbox(t)
    const s = drawTool(config())
    const out = await s.tool.execute({ prompt: '猫', image: 'C:\\private\\secret.png' })
    assert.equal(out.ok, false)
    assert.match(out.message, /不接受路径或网址/)
    assert.equal(s.references.length + s.generated.length + s.sent.length + s.events.length, 0)
  })

  test('发送失败沿用原流程：不保存画作、不记成功经历', async (t) => {
    const dir = sandbox(t),
      s = drawTool(config(), { sendSegments: async () => false })
    const out = await s.tool.execute({ prompt: '猫', image: 'last' })
    assert.equal(out.ok, false)
    assert.match(out.message, /没有发出去/)
    assert.equal(s.events.length, 0)
    assert.ok(!readdirSync(dir).includes('imagegen'))
  })

  test('绘图说明区分本轮权限与参考图来源，未授权请求隐藏整个工具', (t) => {
    sandbox(t)
    const owner = drawTool(config()).tool
    const guest = drawTool(config(), { turnSendersAllOwner: () => false }).tool
    assert.deepEqual(guest, [])
    assert.match(owner.description, /群聊和私聊都支持绘图/)
    assert.match(owner.description, /不要沿用旧轮次的拒绝结论/)
    assert.match(owner.parameters.properties.image.description, /引用机器人的文字回复不等于引用原图/)
    assert.match(
      owner.parameters.properties.image.description,
      /只有确定最近一张就是目标图时才用 last/,
    )
  })

  test('引用文字缺图时不静默改用 last 或无参考生成；新请求可使用明确底图', async (t) => {
    sandbox(t)
    const sources = []
    const s = drawTool(config(), {
      referenceImage: async (_chat, source) => {
        sources.push(source)
        if (source === 'quote') throw new Error('当前聊天没有可用的引用图片，请引用带图的消息再试')
        return PNG
      },
    })
    const missing = await s.tool.execute({ prompt: '修改这张图', image: 'quote' })
    assert.equal(missing.ok, false)
    assert.match(missing.message, /没有可用的引用图片/)
    assert.deepEqual(sources, ['quote'])
    assert.equal(s.generated.length + s.sent.length + s.events.length, 0)
    const retry = await s.tool.execute({ prompt: '修改刚刚单独发送的目标图', image: 'last' })
    assert.equal(retry.ok, true, retry.message)
    assert.deepEqual(sources, ['quote', 'last'])
    assert.equal(s.generated.length, 1)
    assert.equal(s.generated[0].args.image, b64)
  })

  test('参考图提示追加在本条消息后，不改原消息、不改历史或工具前缀', (t) => {
    sandbox(t)
    const cfg = config()
    const owner = drawTool(cfg),
      guest = drawTool(cfg, { turnSendersAllOwner: () => false })
    const original = [
      { type: 'text', text: '请改这张图' },
      { type: 'image', attachment: 'test-image' },
    ]
    const out = owner.prompt(original, groupChat),
      text = out.at(-1).text
    assert.match(text, /新画以请求者指定的人物或作品为准.*优先用目标图旁的 msg 编号/)
    assert.match(text, /不能省略参考图生成一张新图来代替/)
    assert.deepEqual(out.slice(0, -1), original)
    assert.equal(original.length, 2)
    assert.equal(text, guest.prompt(original, groupChat).at(-1).text)
    assert.equal(text, owner.prompt(original, privateChat).at(-1).text)
    assert.doesNotMatch(text, new RegExp(OWNER))
    assert.deepEqual(owner.prompt(original, { kind: 'system' }), original)
  })
}
