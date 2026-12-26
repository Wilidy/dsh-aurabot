import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export function registerPersonasTests({ fakePng, BOT, sentTo, OWNER, priv, text, until, sleep }, fixture) {
  test('人格外貌：管理接口、视觉解析、切换注入及方法和访问门禁', async () => {
    const id = 'look-e2e'
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=',
      'base64',
    )
    const data = 'data:image/png;base64,' + png.toString('base64')
    const original = (await fixture.fake.call('/state')).json().config.persona
    try {
      assert.equal((await fixture.fake.call('/persona/look/upload', { id, data })).json().ok, false)
      assert.equal(
        (
          await fixture.fake.call('/persona/save', {
            id,
            body: '你是图像测试人格。',
            appearance: '蓝色短发',
            appearanceSource: 'manual',
          })
        ).json().ok,
        true,
      )
      const up = (await fixture.fake.call('/persona/look/upload', { id, data })).json()
      assert.equal(up.ok, true)
      assert.equal(up.look.stale, true)
      assert.deepEqual((await fixture.fake.call(`/persona/look/image?id=${id}`)).raw(), png)
      assert.equal((await fixture.fake.call(`/persona/get?id=${id}`)).json().look.appearance, '蓝色短发')
      const added = (await fixture.fake.call('/persona/look/upload', { id, data, append: true })).json()
      assert.equal(added.look.images.length, 2)
      const secondId = added.look.images[1].id
      const settings = (
        await fixture.fake.call('/persona/look/configure', {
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
          await fixture.fake.call('/persona/look/configure', { id, imageId: secondId, reference: 'yes' })
        ).json().ok,
        false,
      )
      assert.equal(
        (await fixture.fake.call('/persona/look/configure', { id, imageId: '../bad', note: 'x' })).json().ok,
        false,
      )
      const changed = Buffer.concat([png, Buffer.from([1])])
      const replaced = (
        await fixture.fake.call('/persona/look/upload', {
          id,
          imageId: secondId,
          data: 'data:image/png;base64,' + changed.toString('base64'),
        })
      ).json()
      assert.equal(replaced.look.images.length, 2)
      assert.deepEqual(
        (await fixture.fake.call(`/persona/look/image?id=${id}&imageId=${secondId}`)).raw(),
        changed,
      )
      assert.deepEqual(
        (await fixture.fake.call(`/persona/look/image?id=${id}&imageId=${up.look.images[0].id}`)).raw(),
        png,
      )
      assert.equal(
        (await fixture.fake.call('/persona/look/delete', { id })).json().ok,
        false,
        '多图删除须明确选择',
      )
      assert.equal(
        (await fixture.fake.call('/persona/look/upload', { id, data, imageId: '../bad' })).json().ok,
        false,
      )
      assert.equal(
        (await fixture.fake.call('/persona/look/delete', { id, imageId: '0'.repeat(32) })).json().ok,
        false,
      )
      const described = (await fixture.fake.call('/persona/look/describe', { id })).json()
      const removed = (await fixture.fake.call('/persona/look/delete', { id, imageId: secondId })).json()
      assert.equal(removed.look.images.length, 1)
      assert.equal(removed.look.images[0].id, up.look.images[0].id)
      const originalStream = fixture.fake.ctx.llm.stream
      let finishVision, startedVision
      const visionStarted = new Promise((resolve) => {
        startedVision = resolve
      })
      const visionGate = new Promise((resolve) => {
        finishVision = resolve
      })
      try {
        fixture.fake.ctx.llm.stream = async function* () {
          startedVision()
          await visionGate
          yield { type: 'text-delta', text: '过期的外貌' }
        }
        const pendingDescription = fixture.fake.call('/persona/look/describe', { id })
        await visionStarted
        await fixture.fake.call('/persona/look/upload', { id, append: true, data })
        finishVision()
        const staleResult = (await pendingDescription).json()
        assert.equal(staleResult.ok, false)
        assert.match(staleResult.message, /已变化/)
        const currentImages = (await fixture.fake.call(`/persona/look?id=${id}`)).json().look.images
        await fixture.fake.call('/persona/look/delete', { id, imageId: currentImages[1].id })
      } finally {
        finishVision?.()
        fixture.fake.ctx.llm.stream = originalStream
      }
      assert.equal(described.ok, true)
      assert.ok(described.text)
      assert.equal(
        (await fixture.fake.call(`/persona/look?id=${id}`)).json().look.appearance,
        '蓝色短发',
        '解析不直接保存',
      )
      await fixture.fake.call('/save', { persona: { ...original, lookTestKey: 'preserved' } })
      await fixture.fake.call('/persona/use', { id })
      assert.match(fixture.fake.variables.get('aurabot_persona')(), /蓝色短发/)
      assert.equal((await fixture.fake.call('/state')).json().config.persona.lookTestKey, 'preserved')
      await fixture.fake.call('/persona/use', { id: 'dafeiyu' })
      assert.doesNotMatch(fixture.fake.variables.get('aurabot_persona')(), /蓝色短发/)
      assert.equal(
        (await fixture.fake.call('/persona/look/delete', { id })).json().look.appearance,
        '蓝色短发',
      )
      assert.equal((await fixture.fake.call(`/persona/look/image?id=${id}`)).status, 404)
      assert.equal((await fixture.fake.call('/persona/look/describe', { id })).json().ok, false)
      for (const path of [
        '/persona/look/upload',
        '/persona/look/delete',
        '/persona/look/configure',
        '/persona/look/describe',
        '/persona/save',
      ]) {
        assert.equal(
          (await fixture.fake.call(path, { id, data, body: 'x' }, {}, undefined, 'GET')).status,
          405,
        )
        assert.equal(
          (await fixture.fake.call(path, { id, data }, { origin: 'https://evil.example' })).status,
          403,
        )
        assert.equal((await fixture.fake.call(path, { id, data }, {}, '203.0.113.7')).status, 403)
        assert.equal((await fixture.fake.call(path, { id, data }, { host: 'evil.example' })).status, 403)
      }
      assert.equal(
        (
          await fixture.fake.call('/persona/look/upload', { id, data: 'data:image/png;base64,bm90LWltYWdl' })
        ).json().ok,
        false,
      )
      assert.equal(
        (await fixture.fake.call('/persona/look/upload', { id: '../look-e2e', data })).json().ok,
        false,
      )
      assert.equal(
        (
          await fixture.fake.call('/persona/look/upload', {
            id,
            data: 'data:image/png;base64,' + Buffer.alloc(5 * 1024 * 1024 + 1).toString('base64'),
          })
        ).json().ok,
        false,
      )
      assert.equal(
        (await fixture.fake.call('/persona/look/upload', { id, data: 'x'.repeat(8 * 1024 * 1024) })).json()
          .ok,
        false,
      )
      await fixture.fake.call('/persona/look/upload', { id, data })
      await fixture.fake.call('/persona/delete', { id })
      assert.equal(
        readdirSync(fixture.storeDir('personas')).some((name) => name.startsWith(id + '.')),
        false,
      )
    } finally {
      await fixture.fake.call('/persona/use', { id: original.current })
      await fixture.fake.call('/persona/delete', { id })
    }
  })

  test('头像：上传自定义头像、同步成 QQ 头像、恢复默认', async () => {
    const before = (await fixture.fake.call('/avatar')).raw()
    assert.ok(before.length > 1000, '默认头像是插件自带的那张')
    const png = fakePng(200, 200, 7)
    const up = (
      await fixture.fake.call('/avatar/upload', { data: 'data:image/png;base64,' + png.toString('base64') })
    ).json()
    assert.equal(up.ok, true)
    assert.equal((await fixture.fake.call('/state')).json().avatar.custom, true)
    assert.deepEqual(Buffer.from((await fixture.fake.call('/avatar')).raw()), png)
    assert.equal(
      (
        await fixture.fake.call('/avatar/upload', {
          data: Buffer.from('not an image at all').toString('base64'),
        })
      ).json().ok,
      false,
    )
    const data = Buffer.from((await fixture.fake.call('/avatar')).raw()).toString('base64')
    assert.equal((await fixture.fake.call('/ext/adapter-onebot/avatar', { data })).json().ok, true)
    assert.ok(fixture.mock.sent('set_qq_avatar')[0].params.file.startsWith('base64://'))
    await fixture.fake.call('/avatar/reset')
    assert.equal((await fixture.fake.call('/state')).json().avatar.custom, false)
    assert.equal((await fixture.fake.call('/avatar')).raw().length, before.length)
  })

  test('日志里没有令牌原文', async () => {
    const files = readdirSync(join(fixture.dataDir, 'logs'))
    const all = files.map((f) => readFileSync(join(fixture.dataDir, 'logs', f), 'utf8')).join('\n')
    assert.ok(all.length > 0)
    assert.ok(!all.includes(fixture.mock.token), '日志里出现了 token')
  })

  test('重新开始：归档会话，下一条消息开新会话', async () => {
    const before = Object.keys((await fixture.fake.call('/state')).json().sessions).length
    assert.ok(before > 0)
    const { recordUsage } = await import('../../src/core/llm/usage/usage.ts')
    await recordUsage({ module: 'memory', usage: { inputTokens: 95 } })
    await recordUsage({ module: 'chat', chat: 'private:1#qq/adapter-onebot', usage: { outputTokens: 31 } })
    const read = async () => (await fixture.fake.call('/usage?range=all')).json()
    assert.ok((await read()).current.totalTokens >= 126)
    const r = (await fixture.fake.call('/sessions/reset', {
      platform: 'qq', botId: 'adapter-onebot', selfId: BOT, resetUsage: true,
    })).json()
    assert.equal(r.ok, true, r.message)
    assert.equal(Object.keys((await fixture.fake.call('/state')).json().sessions).length, 0)
    const after = await read()
    assert.equal(after.current.totalTokens, 0)
    assert.equal(after.latestContext, undefined)
    assert.deepEqual(after.current.byModule, [])
    assert.equal(after.current.runs, 0)
    await recordUsage({ module: 'memory', usage: { inputTokens: 12 } })
    assert.equal((await read()).current.totalTokens, 12)
  })

  test('语音发不出去时退回成发文字', async () => {
    fixture.mock.state.failRecord = true
    const n = sentTo('private', OWNER).length
    fixture.mock.push(priv(OWNER, text('晚安')))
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
    fixture.mock.state.failRecord = false
  })

  test(
    '明确要语音但她只打了字：插件强制转成语音',
    { skip: process.platform !== 'win32' && '依赖 Windows TTS 引擎' },
    async () => {
      const n = sentTo('private', OWNER).length
      fixture.mock.push(priv(OWNER, text('用语音说你好')))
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
    const before = fixture.fake.turns.length
    fixture.mock.push(priv(OWNER, text('第一句')))
    await sleep(150)
    fixture.mock.push(priv(OWNER, text('第二句')))
    await until(() => fixture.fake.turns.length > before)
    await sleep(800)
    assert.equal(fixture.fake.turns.length, before + 1, '两句合成了一轮')
    assert.match(fixture.fake.turns.at(-1).userText, /第一句[\s\S]*第二句/)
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
    await fixture.fake.call('/save', {
      voice: {
        engine: 'cosyvoice',
        cosyvoice: { url: `http://127.0.0.1:${srv.address().port}`, spkId: '中文女' },
      },
    })
    const r = (await fixture.fake.call('/voice/test', { text: '你好呀' })).json()
    srv.close()
    await fixture.fake.call('/save', { voice: { engine: 'windows' } })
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
    await fixture.fake.call('/save', {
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
    fixture.mock.push(priv(OWNER, text('画一只鲸鱼，测试网关发图。')))
    await until(
      () =>
        sentTo('private', OWNER)
          .slice(n)
          .some((c) => c.params.message[0].type === 'image'),
      28000,
    )
    assert.equal(body.model, 'test-model')
    assert.match(body.prompt, /可爱风.*一只蓝色小鲸鱼/)
    const st = (await fixture.fake.call('/state')).json()
    assert.equal(st.config.imageGen.apiKey, '', '生图密钥不回传')
    assert.equal(st.config.imageGen.apiKeySet, true)
  })
}
