import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createImageGen, customRequest, isUnsupportedReference } from '../../packages/modules/imagegen/engine.ts'
import { createLocal } from '../../src/local/index.ts'

export function registerIdentityTests({ sandbox, response, PNG, setup, cfgOf, log }) {
  test('self 多图按顺序传入并附对应备注，单图服务仅用第一张，全部关闭不读旧 image', async (t) => {
    sandbox(t)
    const seen = []
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      seen.push({ url, init })
      return response()
    })
    const refs = [
      { image: PNG, note: '工作服' },
      { image: Buffer.concat([PNG, Buffer.from([1])]), note: 'Q版形象' },
    ]
    const multi = setup(cfgOf(), { look: { references: refs, appearance: '蓝色短发' } })
    const out = await multi.tool.execute({ prompt: '上班', image: 'self' })
    assert.equal(out.ok, true, out.message)
    assert.equal(out.referenceCount, 2)
    const files = seen[0].init.body.getAll('image[]')
    assert.equal(files.length, 2)
    assert.deepEqual(Buffer.from(await files[1].arrayBuffer()), refs[1].image)
    assert.match(seen[0].init.body.get('prompt'), /参考图 1 备注："工作服"/)
    assert.match(seen[0].init.body.get('prompt'), /参考图 2 备注："Q版形象"/)
    const single = setup(cfgOf({ model: 'dall-e-2' }), { look: { references: refs } })
    const one = await single.tool.execute({ prompt: '上班', image: 'self' })
    assert.equal(one.referenceCount, 1)
    assert.match(one.message, /最多支持 1 张/)
    assert.doesNotMatch(seen[1].init.body.get('prompt'), /Q版/)
    const off = setup(cfgOf(), { look: { image: PNG, references: [], appearance: '蓝色短发' } })
    assert.equal((await off.tool.execute({ prompt: '散步', image: 'self' })).referenceCount, 0)
    assert.match(seen[2].url, /generations$/)
  })

  test('合照同时传递当前人格图和请求者照片，单图接口给出提示', async (t) => {
    sandbox(t)
    const requests = []
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      requests.push(init.body)
      return response()
    })
    const userImage = Buffer.concat([PNG, Buffer.from([9])])
    const options = { look: { references: [{ image: PNG, note: '角色' }] }, userImage }
    const input = { prompt: '一起合照', image: 'self', images: ['msg:123:1'] }
    const result = await setup(cfgOf(), options).tool.execute(input)
    assert.equal(result.ok, true, result.message)
    const files = requests[0].getAll('image[]')
    assert.deepEqual(
      await Promise.all(files.map(async (file) => Buffer.from(await file.arrayBuffer()))),
      [PNG, userImage],
    )
    const single = await setup(cfgOf({ model: 'dall-e-2' }), options).tool.execute(input)
    assert.equal(single.ok, false)
    assert.equal(requests.length, 1)
  })

  test('self 明确单图错误只重试第一张，移除未使用备注；普通错误不重复生成', async (t) => {
    sandbox(t)
    const seen = []
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      seen.push({ url, init })
      return seen.length === 1
        ? new Response(JSON.stringify({ error: { message: 'Only one image is supported' } }), {
            status: 400,
          })
        : response()
    })
    const s = setup(cfgOf(), {
      look: {
        references: [
          { image: PNG, note: '常服' },
          { image: PNG, note: '工作服' },
        ],
      },
    })
    const out = await s.tool.execute({ prompt: '散步', image: 'self' })
    assert.equal(out.ok, true, out.message)
    assert.equal(seen.length, 2)
    assert.equal(out.referenceCount, 1)
    assert.match(out.message, /仅支持单张/)
    assert.doesNotMatch(seen[1].init.body.get('prompt'), /工作服/)
  })

  test('服务明确多图不支持或上限2张时按数量降级；未使用图片不读取', async (t) => {
    sandbox(t)
    for (const [message, count] of [
      ['This endpoint does not support multiple images', 1],
      ['This endpoint supports at most 2 images', 2],
    ]) {
      const seen = []
      const mock = t.mock.method(globalThis, 'fetch', async (_url, init) => {
        seen.push(init)
        return seen.length === 1
          ? new Response(JSON.stringify({ message }), { status: 400 })
          : response()
      })
      const s = setup(cfgOf(), {
        look: { references: [{ image: PNG }, { image: PNG }, { image: PNG }] },
      })
      const out = await s.tool.execute({ image: 'self', prompt: '散步' })
      assert.equal(out.ok, true, out.message)
      assert.equal(out.referenceCount, count)
      assert.equal(seen.length, 2)
      mock.mock.restore()
    }
    t.mock.method(globalThis, 'fetch', async () => response())
    const bad = {
      get image() {
        throw new Error('不应读取未使用图片')
      },
    }
    for (const cfg of [cfgOf({ img2img: false }), cfgOf({ model: 'dall-e-2' })]) {
      const refs = cfg.imageGen.img2img ? [{ image: PNG }, bad] : [bad]
      const s = setup(cfg, { look: { references: refs, appearance: '蓝发' } })
      const out = await s.tool.execute({ image: 'self', prompt: '散步' })
      assert.equal(out.ok, cfg.imageGen.img2img)
      if (!out.ok) assert.match(out.message, /无法使用人设参考图/)
    }
  })

  test('custom images 为 JSON 数组，单图旧参数保持兼容；本地声明数量限制', async () => {
    const cfg = cfgOf({
      provider: 'custom',
      custom: {
        method: 'POST',
        url: 'https://image.example/edit',
        params: [{ key: 'refs', value: '{images}' }],
      },
    })
    const req = customRequest(cfg.imageGen, '散步', PNG, [PNG, PNG])
    assert.deepEqual(JSON.parse(req.body).refs, [PNG.toString('base64'), PNG.toString('base64')])
    assert.equal(await createImageGen({ getConfig: () => cfg, log }).referenceLimit(), 8)
    const local = {
      active: () => true,
      referenceLimit: async () => 3,
      call: async (_slot, args) => {
        assert.equal(args.images.length, 2)
        assert.equal(args.image, undefined)
        return PNG
      },
    }
    const gen = createImageGen({ getConfig: () => cfgOf(), log, local })
    assert.equal(await gen.referenceLimit(), 3)
    assert.deepEqual(await gen.generate('散步', { images: [PNG, PNG] }), PNG)
  })

  test('本地多图脚本按声明上限接收数组，单图也兼容数组入口', async (t) => {
    const dir = sandbox(t),
      cfg = cfgOf()
    cfg.local.image = true
    mkdirSync(join(dir, 'local'), { recursive: true })
    writeFileSync(
      join(dir, 'local', 'image.mjs'),
      `export const supportsImages = true; export const maxReferenceImages = 2; export default async ({images}) => { if (!Array.isArray(images) || images.length > 2) throw new Error('数组错误'); return {base64:images[0]} }`,
    )
    const local = createLocal({ getConfig: () => cfg, log })
    assert.equal(await local.referenceLimit(), 2)
    const s = setup(cfg, {
      local,
      look: { references: [{ image: PNG }, { image: PNG }, { image: PNG }] },
    })
    const out = await s.tool.execute({ image: 'self', prompt: '散步' })
    assert.equal(out.ok, true, out.message)
    assert.equal(out.referenceCount, 2)
    assert.match(out.message, /最多支持 2 张/)
    assert.deepEqual(await s.gen.generate('散步', { image: PNG }), PNG)
  })

  test('self 别名：OpenAI edits 收到原图、外貌、构图；发送存图一次', async (t) => {
    sandbox(t)
    const seen = []
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      seen.push({ url, init })
      return response()
    })
    const s = setup(cfgOf())
    for (const image of ['self', ' SELF ', '自己', '人设图']) {
      const out = await s.tool.execute({ prompt: '海边散步', image, shape: 'portrait' })
      assert.equal(out.ok, true, out.message)
      assert.doesNotMatch(out.message, /形象一致性有限|已保存到本机/)
      assert.match(out.message, /画作编号/)
      const request = seen.at(-1)
      assert.match(request.url, /images\/edits$/)
      assert.deepEqual(Buffer.from(await request.init.body.get('image').arrayBuffer()), PNG)
      assert.equal(request.init.body.get('prompt'), '水彩，角色外貌：蓝色短发\n画面要求：海边散步')
      assert.equal(request.init.body.get('size'), '1024x1536')
    }
    assert.equal(seen.length, 4)
    assert.equal(s.sent.length, 4)
    assert.equal(s.events.length, 4)
    assert.match(s.events[0].text, /参考了一张图/)
  })

  test('能力矩阵与拒绝丢失人设图：custom、Codex、img2img 关闭、本地旧脚本', async (t) => {
    const dir = sandbox(t)
    for (const custom of [
      { url: 'https://image.example/draw?text={prompt}' },
      { url: 'https://image.example/draw#{image}' },
      {
        method: 'POST',
        url: 'https://image.example/draw',
        params: [
          { key: 'image', value: '{image}' },
          { key: 'image', value: '' },
        ],
      },
    ])
      assert.equal(
        await createImageGen({
          getConfig: () => cfgOf({ provider: 'custom', custom }),
          log,
        }).supportsReference(),
        false,
      )
    assert.equal(
      await createImageGen({
        getConfig: () =>
          cfgOf({ provider: 'custom', custom: { url: 'https://image.example/draw?image={image}' } }),
        log,
      }).supportsReference(),
      true,
    )
    const codex = createImageGen({ getConfig: () => cfgOf({ provider: 'codex' }), log })
    assert.equal(await codex.supportsReference(), false)
    const seen = []
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      seen.push({ url, init })
      return url.endsWith('/draw')
        ? new Response(PNG, { headers: { 'content-type': 'image/png' } })
        : response()
    })
    for (const extra of [
      { img2img: false },
      {
        provider: 'custom',
        custom: {
          method: 'POST',
          url: 'https://image.example/draw',
          params: [{ key: 'prompt', value: '{prompt}' }],
        },
      },
    ]) {
      const s = setup(cfgOf(extra))
      const out = await s.tool.execute({ prompt: '散步', image: 'self' })
      assert.equal(out.ok, false)
      assert.match(out.message, /参考图/)
      assert.equal(seen.length, 0)
    }
    const cfg = cfgOf()
    cfg.local.image = true
    mkdirSync(join(dir, 'local'), { recursive: true })
    writeFileSync(
      join(dir, 'local', 'image.mjs'),
      `export default async ({ image, prompt }) => { if (image || !prompt.includes('蓝色短发')) throw new Error('参数错误'); return Buffer.from('${PNG.toString('base64')}', 'base64') }`,
    )
    const local = createLocal({ getConfig: () => cfg, log })
    const s = setup(cfg, { local })
    assert.equal(await s.gen.supportsReference(), false)
    const out = await s.tool.execute({ prompt: '散步', image: 'self' })
    assert.equal(out.ok, false)
    assert.match(out.message, /参考图/)
  })

  test('custom GET 的图片参数放在 fragment 之前，能力声明与实际请求一致', async () => {
    const cfg = cfgOf({
      provider: 'custom',
      custom: {
        method: 'GET',
        url: 'https://image.example/draw#preview',
        params: [{ key: 'image', value: '{image}' }],
      },
    })
    assert.equal(await createImageGen({ getConfig: () => cfg, log }).supportsReference(), true)
    const request = customRequest(cfg.imageGen, '散步', PNG)
    assert.equal(new URL(request.url).searchParams.get('image'), PNG.toString('base64'))
    assert.equal(new URL(request.url).hash, '#preview')
  })

  test('服务拒绝参考图时不改用文字，临时故障保留图片重试', async (t) => {
    sandbox(t)
    for (const status of [404, 401, 429, 500]) {
      const seen = []
      const mock = t.mock.method(globalThis, 'fetch', async (url, init) => {
        seen.push({ url, init })
        return seen.length === 1
          ? new Response(JSON.stringify({ error: { message: 'upstream error' } }), { status })
          : response()
      })
      const s = setup(cfgOf())
      const out = await s.tool.execute({ prompt: '散步', image: 'self' })

      assert.equal(out.ok, status === 500)
      assert.equal(seen.length, status === 500 ? 2 : 1)
      assert.ok(seen.every((item) => item.url.endsWith('/edits')))
      assert.equal(s.sent.length, status === 500 ? 1 : 0)
      mock.mock.restore()
    }
    assert.equal(isUnsupportedReference(new Error('network error')), false)
  })

  test('缺少人设时行为不变；权限先于读图；只有文字也可画自己', async (t) => {
    sandbox(t)
    const requests = []
    t.mock.method(globalThis, 'fetch', async (_url, init) => {
      requests.push(JSON.parse(init.body))
      return response()
    })
    const noLook = setup(cfgOf({ img2img: false }), { look: {} })
    const out = await noLook.tool.execute({ prompt: '散步', image: 'self' })
    assert.equal(out.ok, true)
    assert.doesNotMatch(out.message, /形象一致性有限/)
    assert.equal(requests[0].prompt, '水彩，散步')
    const text = setup(cfgOf(), { look: { appearance: '红色裙子' } })
    assert.match(
      (await text.tool.execute({ prompt: '散步', image: 'self' })).message,
      /形象一致性有限/,
    )
    assert.match(requests[1].prompt, /红色裙子/)
    const denied = setup(cfgOf(), { owner: false })
    assert.deepEqual(denied.tool, [])
    assert.equal(denied.reads(), 0)
    assert.equal(requests.length, 2)
    const onlyImage = setup(cfgOf({ img2img: false }), { look: { image: PNG } })
    assert.match(
      (await onlyImage.tool.execute({ prompt: '散步', image: 'self' })).message,
      /无法使用人设参考图/,
    )
  })

  test('self 多图备用服务保留图片、显式尺寸、会话人格和进度通知', async (t) => {
    sandbox(t)
    const seen = []
    t.mock.method(globalThis, 'fetch', async (url, init) => {
      seen.push({ url, init })
      return seen.length === 1
        ? new Response(JSON.stringify({ message: 'unavailable' }), { status: 503 })
        : response()
    })
    const cfg = cfgOf({
      fallbackEnabled: true,
      fallbacks: [
        { id: 'backup', provider: 'openai', baseUrl: 'https://backup.example/v1', model: 'backup' },
      ],
    })
    const s = setup(cfg, {
      look: { references: [{ image: PNG }, { image: PNG }], appearance: '蓝发' },
    })
    const out = await s.tool.execute({
      prompt: '散步',
      image: 'self',
      size: '2048x2048',
      notice: '我来画散步的样子。',
    })
    assert.equal(out.ok, true, out.message)
    assert.equal(out.referenceCount, 2)
    assert.deepEqual(s.lookSessions, ['self-test'])
    assert.equal(seen.length, 2)
    assert.match(seen[1].url, /backup\.example/)
    for (const { init } of seen) {
      assert.equal(init.body.getAll('image[]').length, 2)
      assert.equal(init.body.get('size'), '2048x2048')
      assert.match(init.body.get('prompt'), /蓝发/)
    }
    assert.equal(s.notices[0][1], '我来画散步的样子。')
    assert.match(s.notices[1][1], /换个模型/)
  })

  test('仅外部文生图就绪时拒绝丢失人设图，不读取无法发送的图片', async (t) => {
    sandbox(t)
    const seen = []
    const external = {
      ready: () => true,
      generate: async (prompt, opts) => {
        seen.push({ prompt, opts })
        return PNG
      },
    }
    const s = setup(cfgOf({ baseUrl: '', model: '' }), {
      external,
      look: {
        appearance: '蓝发',
        references: [
          {
            get image() {
              throw new Error('不应读取参考图')
            },
          },
        ],
      },
    })
    const out = await s.tool.execute({ prompt: '散步', image: 'self', size: '2048x2048' })
    assert.equal(out.ok, false)
    assert.match(out.message, /参考图/)
    assert.equal(seen.length, 0)
  })
}
