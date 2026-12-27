import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { createImageGen, customRequest, resolveDrawImage } from '../../packages/modules/imagegen/engine.ts'
import { createLocal } from '../../src/local/index.ts'
import { savePainting } from '../../packages/modules/imagegen/paintings.ts'

export function registerReferencesTests({ config, log, result, PNG, unsupported, b64, sandbox, privateChat }) {
  test('OpenAI 参考图：只请求 edits，multipart 包含图片、完整提示词、模型和本次尺寸', async () => {
    const seen = [],
      cfg = config()
    const gen = createImageGen({
      getConfig: () => cfg,
      log,
      fetchImpl: async (url, init) => {
        seen.push({ url, init })
        return result()
      },
    })
    assert.deepEqual(await gen.generate('把猫改成蓝色', { image: PNG, shape: 'portrait' }), PNG)
    assert.equal(seen.length, 1)
    const { url, init } = seen[0]
    assert.equal(url, 'https://image.example/v1/images/edits')
    assert.equal(init.method, 'POST')
    assert.equal(init.headers.authorization, 'Bearer key')
    assert.equal(init.headers['content-type'], undefined, 'multipart boundary 由 fetch 设置')
    assert.ok(init.body instanceof FormData)
    assert.deepEqual([...init.body.keys()].sort(), ['image', 'model', 'prompt', 'size'])
    assert.equal(init.body.get('prompt'), '水彩，把猫改成蓝色')
    assert.equal(init.body.get('model'), 'image-test')
    assert.equal(init.body.get('size'), '1024x1536')
    const image = init.body.get('image')
    assert.equal(image.type, 'image/png')
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), PNG)
    await gen.generate('猫')
    assert.equal(seen[1].url, 'https://image.example/v1/images/generations')
    assert.equal(JSON.parse(seen[1].init.body).image, undefined)
  })

  test('OpenAI 不支持 edits / 参考图时明确报错，只发一次请求；其他失败保留原因', async () => {
    for (const [status, message, expected] of [
      [404, 'Not found', unsupported],
      [405, 'Method not allowed', unsupported],
      [400, 'This model does not support image edits', unsupported],
      [422, 'Unknown parameter: image', unsupported],
      [400, 'unsupported size', /unsupported size/],
      [401, 'invalid API key', /invalid API key/],
    ]) {
      let calls = 0
      const gen = createImageGen({
        getConfig: () => config(),
        log,
        fetchImpl: async (url) => {
          calls++
          assert.match(url, /\/images\/edits$/)
          return new Response(JSON.stringify({ error: { message } }), { status })
        },
      })
      await assert.rejects(gen.generate('猫', { image: PNG }), expected)
      assert.equal(calls, 1, '不退回 generations，也不丢掉 image 重试')
    }
  })

  test('custom JSON / 表单：{image} 是原始 base64，继续沿用提示词和尺寸占位符', async () => {
    for (const bodyType of ['json', 'form']) {
      let seen
      const cfg = config({
        provider: 'custom',
        custom: {
          method: 'POST',
          url: 'https://image.example/edit',
          bodyType,
          params: [
            { key: 'reference', value: '{image}' },
            { key: 'text', value: '{prompt}' },
            { key: 'size', value: '{size}' },
          ],
        },
      })
      const gen = createImageGen({
        getConfig: () => cfg,
        log,
        fetchImpl: async (_url, init) => {
          seen = init
          return new Response(PNG, { headers: { 'content-type': 'image/png' } })
        },
      })
      assert.deepEqual(await gen.generate('猫', { image: PNG, shape: 'wide' }), PNG)
      const body =
        bodyType === 'json'
          ? JSON.parse(seen.body)
          : Object.fromEntries(new URLSearchParams(seen.body))
      assert.deepEqual(body, { reference: b64, text: '水彩，猫', size: '1536x864' })
      assert.equal(
        seen.headers['content-type'],
        bodyType === 'json' ? 'application/json' : 'application/x-www-form-urlencoded',
      )
    }
  })

  test('custom GET：URL 和参数里的参考图都正确编码，包括 + / =', () => {
    const image = Buffer.from([0xfb, 0xff])
    const req = customRequest(
      {
        size: '1024x1024',
        custom: {
          method: 'GET',
          url: 'https://image.example/edit?img={image}',
          params: [{ key: 'reference', value: '{image}' }],
        },
      },
      '猫',
      image,
    )
    const url = new URL(req.url)
    assert.equal(url.searchParams.get('img'), image.toString('base64'))
    assert.equal(url.searchParams.get('reference'), image.toString('base64'))
    assert.equal(req.body, undefined)
  })

  test('custom 没有有效 {image} 占位时拒绝请求，服务拒绝参考图也不退回文生图', async () => {
    let calls = 0
    const cfg = config({
      provider: 'custom',
      custom: {
        method: 'POST',
        url: 'https://image.example/edit',
        params: [{ key: '', value: '{image}' }],
      },
    })
    const gen = createImageGen({
      getConfig: () => cfg,
      log,
      fetchImpl: async () => {
        calls++
        return new Response(JSON.stringify({ message: 'image input is not supported' }), {
          status: 400,
        })
      },
    })
    await assert.rejects(gen.generate('猫', { image: PNG }), unsupported)
    assert.equal(calls, 0)
    cfg.imageGen.custom.params = [{ key: 'image', value: '{image}' }]
    await assert.rejects(gen.generate('猫', { image: PNG }), unsupported)
    assert.equal(calls, 1)
  })

  test('本地 call(image) 收到纯 base64 image 和原有 prompt / size；无图时不增加字段', async () => {
    const seen = [],
      cfg = config()
    const local = {
      active: () => true,
      call: async (slot, args) => {
        seen.push({ slot, args })
        return PNG
      },
    }
    const gen = createImageGen({ getConfig: () => cfg, log, local })
    assert.deepEqual(await gen.generate('猫', { image: PNG, shape: 'landscape' }), PNG)
    assert.deepEqual(seen[0], {
      slot: 'image',
      args: { prompt: '水彩，猫', size: '1536x1024', image: b64 },
    })
    await gen.generate('猫')
    assert.deepEqual(seen[1].args, { prompt: '水彩，猫', size: '1024x1024' })
  })

  test('本地旧脚本未声明支持时，在执行前报错；已适配脚本可收到参考图', async (t) => {
    const dir = sandbox(t),
      cfg = config()
    cfg.local.image = true
    const local = createLocal({ getConfig: () => cfg, log })
    mkdirSync(join(dir, 'local'), { recursive: true })
    writeFileSync(
      local.pathOf('image'),
      'export default async () => { throw new Error("不该执行旧脚本") }',
    )
    const gen = createImageGen({ getConfig: () => cfg, log, local })
    await assert.rejects(gen.generate('猫', { image: PNG }), unsupported)

    process.env.AURABOT_DATA_DIR = join(dir, 'adapted', 'dive')
    mkdirSync(join(dir, 'adapted', 'dive', 'local'), { recursive: true })
    writeFileSync(
      local.pathOf('image'),
      'export const supportsImage = true; export default async ({ image }) => ({ base64: image })',
    )
    assert.deepEqual(await gen.generate('猫', { image: PNG }), PNG)
  })

  test('图库只接受文件名；任意路径、URL、base64 输入、伪图片一律拒绝', async (t) => {
    sandbox(t)
    const path = savePainting(PNG, '旧画'),
      file = basename(path)
    const context = {
      chat: privateChat,
      hub: {
        referenceImage: () => {
          throw new Error('不该查询聊天')
        },
      },
    }
    assert.deepEqual(await resolveDrawImage(file, context), PNG)
    for (const ref of [
      path,
      '../secret.png',
      '..\\secret.png',
      'C:\\secret.png',
      'C:/secret.png',
      '/tmp/secret.png',
      'https://image.example/a.png',
      'file:///tmp/secret.png',
      'base64://' + b64,
      'a.png\0',
      { file },
    ]) {
      await assert.rejects(resolveDrawImage(ref, context), /只接受/)
    }
    writeFileSync(path, '不是图片')
    await assert.rejects(resolveDrawImage(file, context), /不是可用的图片/)
    assert.equal(await resolveDrawImage(undefined, context), null)
  })
}
