import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { voiceSource } from '../../packages/adapters/qq/onebot-v11/src/voice.ts'
import { existsSync, readdirSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import {
  activeNotRainMeowRuntimeCount,
  buildOneBotWsConfig,
  checkNotRainMeowEnv,
  cleanupNotRainMeowStaging,
  downloadAndInstallNotRainMeow,
  downloadNotRainMeowZip,
  ensureNotRainMeowWebuiTokenBootstrap,
  extractNotRainMeowZip,
  fetchWithApifoxFallback,
  findConflictingProcesses,
  formatNotRainMeowConflictError,
  normalizeProcessInfo,
  provisionNotRainMeowOneBotWs,
  notRainMeowWebuiLink,
  qqAvatarUrl,
  releaseNotRainMeowRuntime,
  resolveLatestNotRainMeowRelease,
  retainNotRainMeowRuntime,
  selectNotRainMeowRelease,
} from '../../packages/adapters/qq/onebot-v11/src/notrainmeow.ts'
import { normalize } from '../../src/core/config/state/normalize.ts'
import { BUILTINS } from '../../packages/index.ts'
import { pluginChange } from '../../client/core/ui/plugin-draft.ts'
import { schemaToSettings } from '../../src/core/config/shape/schema.ts'

test('托管协议端只为原生媒体命令等待两分钟，不修改发行文件或其他调用', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'aurabot-meow-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const entry = join(cwd, 'index.mjs')
  const loader = new URL('../../packages/adapters/qq/onebot-v11/src/notrainmeow-media.mjs', import.meta.url)
  const run = (source) => {
    writeFileSync(entry, source)
    const child = spawnSync(process.execPath, ['--import', loader.href, 'index.mjs'], { cwd, encoding: 'utf8' })
    assert.equal(child.status, 0, child.stderr)
    assert.equal(readFileSync(entry, 'utf8'), source)
    return child
  }
  const source = `
    const client = {
      defaultReplyTimeoutMs: 30000,
      send(cmd, body, { replyTimeoutMs = this.defaultReplyTimeoutMs } = {}) { return replyTimeoutMs }
    }
    const requireNativeMediaClient = () => client
    async function sendMediaCommand(command, body) {
      const client = requireNativeMediaClient();
      let reply;
      try {
        reply = await client.send(command, body);
      } catch (e) { throw e }
      return reply
    }
    console.log(await sendMediaCommand('NotRainMeow.Media.Probe', ''), client.send('other', ''))
  `
  assert.equal(run(source).stdout.trim(), '120000 30000')
  const newer = run(source.replace('send(command, body)', 'send(command, body, { replyTimeoutMs: 180000 })'))
  assert.equal(newer.stdout.trim(), '180000 30000')
  assert.match(newer.stderr, /aurabot-media/)
})

test('托管语音读取沿用外层默认超时，外置网关维持原设置', async () => {
  for (const mode of ['notrainmeow', 'external']) {
    const source = voiceSource({
      async internal(action, params, options) {
        assert.equal(action, 'get_record')
        assert.equal(options?.timeoutMs, mode === 'external' ? 30000 : undefined)
        throw Error('已检查超时')
      },
    }, mode)
    await assert.rejects(source({ attrs: { file: 'test' } }).read(), /已检查超时/)
  }
})

function makeStoredZip(entries) {
  const locals = []
  const centrals = []
  let offset = 0
  for (const [name, content] of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30 + nameBuf.length)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    nameBuf.copy(local, 30)
    locals.push(local, data)

    const central = Buffer.alloc(46 + nameBuf.length)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0, 8)
    central.writeUInt16LE(0, 10)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(data.length, 20)
    central.writeUInt32LE(data.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt32LE(offset, 42)
    nameBuf.copy(central, 46)
    centrals.push(central)
    offset += local.length + data.length
  }
  const centralBuf = Buffer.concat(centrals)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, centralBuf, eocd])
}

test('selectNotRainMeowRelease picks latest non-draft lite zip', () => {
  const picked = selectNotRainMeowRelease([
    {
      draft: true,
      tag_name: 'v0.17.0',
      assets: [
        {
          name: 'NotRainMeow-v0.17.0-lite.zip',
          browser_download_url: 'https://example.com/draft.zip',
        },
      ],
    },
    {
      draft: false,
      tag_name: 'v0.16.0',
      name: 'NotRainMeow 0.16.0',
      assets: [
        {
          name: 'SHA256SUMS.txt',
          browser_download_url: 'https://example.com/SHA256SUMS.txt',
          size: 120,
        },
        {
          name: 'NotRainMeow-v0.16.0-lite.zip',
          browser_download_url: 'https://example.com/lite.zip',
          size: 2048,
        },
      ],
    },
  ])
  assert.equal(picked?.tag, 'v0.16.0')
  assert.equal(picked?.assetName, 'NotRainMeow-v0.16.0-lite.zip')
  assert.equal(picked?.downloadUrl, 'https://example.com/lite.zip')
})

test('压缩包优先直连，慢速时比较实际传输并保持进度单调', async () => {
  const zip = makeStoredZip([['sample.txt', 'x'.repeat(4096)]])
  const url = 'https://example.test/example.zip'
  const mirrors = { proxyEnabled: true, proxies: ['apifox'] }
  let proxyCalls = 0
  const fast = await downloadNotRainMeowZip(url, zip.length, {
    mirrors,
    fetcher: async (address) => {
      if (address !== url) proxyCalls++
      return new Response(zip)
    },
  })
  assert.deepEqual(fast, zip)
  assert.equal(proxyCalls, 0)
  const progress = []
  let directSignal
  const winner = await downloadNotRainMeowZip(url, zip.length, {
    mirrors,
    stallCheckMs: 15,
    onProgress: (bytes) => progress.push(bytes),
    fetcher: async (address, init) => {
      if (address !== url) {
        proxyCalls++
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(zip.subarray(0, 16))
              controller.enqueue(zip.subarray(16))
              controller.close()
            },
          }),
        )
      }
      directSignal = init.signal
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(zip.subarray(0, 512))
            directSignal.addEventListener('abort', () => controller.error(new Error('aborted')), {
              once: true,
            })
          },
        }),
      )
    },
  })
  assert.deepEqual(winner, zip)
  assert.equal(proxyCalls, 1)
  assert.equal(directSignal.aborted, true)
  assert.deepEqual(
    progress,
    progress.toSorted((a, b) => a - b),
  )
  assert.equal(progress.at(-1), zip.length)
})

test('fetchWithApifoxFallback uses apifox proxy header contract and falls back on error', async () => {
  const calls = []
  const fetcher = async (url, init) => {
    calls.push({ url, method: init?.method, headers: init?.headers })
    if (String(url).includes('apifox')) {
      return new Response(JSON.stringify({ ok: true, via: 'apifox' }), {
        status: 200,
      })
    }
    return new Response('unavailable', { status: 503 })
  }
  const result = await fetchWithApifoxFallback(
    'https://git.snownative.dpdns.org/api/v1/repos/slowsnowwww/NotRainMeow/releases',
    (res) => res.json(),
    { mirrors: { proxyEnabled: true, proxies: ['apifox'] }, fetcher },
  )
  assert.equal(result.via, 'apifox')
  const apifoxCall = calls.find((item) => String(item.url).includes('apifox'))
  assert.equal(apifoxCall?.method, 'POST')
  assert.equal(new Headers(apifoxCall?.headers).get('api-o0'), 'method=GET')
})

test('fetchWithApifoxFallback rejects apifox HTTP 200 with api-e header and falls back to direct', async () => {
  const fetcher = async (url) => {
    if (String(url).includes('apifox')) {
      return new Response('', {
        status: 200,
        headers: { 'api-e': 'connect ETIMEDOUT' },
      })
    }
    return new Response(JSON.stringify({ ok: true, via: 'direct' }), { status: 200 })
  }
  const result = await fetchWithApifoxFallback(
    'https://git.snownative.dpdns.org/api/v1/repos/slowsnowwww/NotRainMeow/releases',
    (res) => res.json(),
    { mirrors: { proxyEnabled: true, proxies: ['apifox'] }, fetcher, retries: 0 },
  )
  assert.equal(result.via, 'direct')

  await assert.rejects(
    () =>
      resolveLatestNotRainMeowRelease({
        mirrors: { proxyEnabled: false, proxies: [] },
        fetcher: async () => new Response('', { status: 200 }),
        retries: 0,
      }),
    /版本接口返回空响应/,
  )
})

test('内置协议下载一半时取消：释放挂起的流，不写临时配置或影响已有文件', { timeout: 5000 }, async t => {
  const baseDir = mkdtempSync(join(tmpdir(), 'nrm-abort-'))
  t.after(() => rmSync(baseDir, { recursive: true, force: true }))
  const stopped = new AbortController()
  const received = Promise.withResolvers()
  let closed = false
  writeFileSync(join(baseDir, 'existing'), 'keep')
  const task = downloadAndInstallNotRainMeow({
    baseDir, signal: stopped.signal, mirrors: { proxyEnabled: false, proxies: [] },
    fetcher: async url => String(url).includes('/releases')
      ? Response.json([{ tag_name: 'v0.16.0', assets: [{
        name: 'NotRainMeow-v0.16.0-lite.zip', browser_download_url: 'https://example.test/lite.zip', size: 128,
      }] }])
      : new Response(new ReadableStream({
        start(stream) { stream.enqueue(Uint8Array.of(80, 75, 3, 4, ...new Uint8Array(60))) },
        cancel() { closed = true },
      })),
    onProgress(progress) {
      if (progress.downloadedBytes === 64) received.resolve()
    },
  })
  const failed = assert.rejects(task, { name: 'AbortError' })
  await received.promise
  assert.deepEqual(readdirSync(baseDir), ['existing'])
  stopped.abort()
  await failed
  assert.equal(closed, true)
  assert.deepEqual(readdirSync(baseDir), ['existing'])
  assert.equal(readFileSync(join(baseDir, 'existing'), 'utf8'), 'keep')
})

test('extractNotRainMeowZip strips single root folder and downloads cleanly with staging cleanup', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nrm-test-'))
  try {
    const zip = makeStoredZip([
      ['NotRainMeow-v0.16.0/index.mjs', 'export default 42\n'],
      ['NotRainMeow-v0.16.0/package.json', '{"name":"nrm"}'],
    ])
    const extractedDir = join(dir, 'extract-check')
    extractNotRainMeowZip(zip, extractedDir)
    assert.equal(readFileSync(join(extractedDir, 'index.mjs'), 'utf8'), 'export default 42\n')

    const fetcher = async (url) => {
      const u = String(url)
      if (u.includes('/releases')) {
        return new Response(
          JSON.stringify([
            {
              draft: false,
              tag_name: 'v0.16.0',
              assets: [
                {
                  name: 'NotRainMeow-v0.16.0-lite.zip',
                  browser_download_url: 'https://example.com/lite.zip',
                  size: zip.length,
                },
              ],
            },
          ]),
          { status: 200 },
        )
      }
      return new Response(zip, {
        status: 200,
        headers: { 'content-length': String(zip.length) },
      })
    }
    const installed = await downloadAndInstallNotRainMeow({
      baseDir: join(dir, 'base'),
      mirrors: { proxyEnabled: false, proxies: [] },
      fetcher,
    })
    assert.equal(installed.release.tag, 'v0.16.0')
    assert.equal(existsSync(join(dir, 'base', 'runtime', 'index.mjs')), true)
    cleanupNotRainMeowStaging(join(dir, 'base'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('内置网关应用配置失败时换端口，第二次仍失败就返回明确原因', async (t) => {
  const baseDir = mkdtempSync(join(tmpdir(), 'aurabot-onebot-ws-'))
  t.after(() => rmSync(baseDir, { recursive: true, force: true }))
  const ports = []
  const daemon = { url: 'http://localhost', token: 'test' }
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, daemon.url + '/api/config/12345')
    assert.ok(init.signal)
    if (init.method === 'GET') return Response.json({ config: {} })
    ports.push(JSON.parse(init.body).networks.wsServers[0].port)
    return Response.json({ applied: ports.length === 4 })
  })
  const preferred = { baseDir, wsUrl: 'ws://127.0.0.1:1234' }
  await assert.rejects(provisionNotRainMeowOneBotWs(daemon, '12345', preferred), /换用空闲端口后仍失败/)
  assert.equal(ports.length, 2)
  const ws = await provisionNotRainMeowOneBotWs(daemon, '12345', preferred)
  assert.equal(ports.length, 4)
  assert.equal(ports[2], 1234)
  assert.notEqual(ports[3], 1234)
  assert.equal(ws.wsUrl, 'ws://127.0.0.1:' + ports[3])
})

test('buildOneBotWsConfig and normalizeProcessInfo produce valid OneBot WS entry', () => {
  const cfg = buildOneBotWsConfig(undefined, {
    port: 43210,
    accessToken: 'tok123',
  })
  assert.equal(cfg.networks.wsServers.length, 1)
  assert.equal(cfg.networks.wsServers[0].name, 'aurabot')
  assert.equal(cfg.networks.wsServers[0].port, 43210)
  assert.equal(cfg.networks.wsServers[0].accessToken, 'tok123')

  const proc = normalizeProcessInfo({
    pid: 12345,
    name: 'QQ.exe',
    injected: true,
    account: { uin: '10001', nickname: 'Bot' },
  })
  assert.equal(proc?.uin, '10001')
  assert.equal(proc?.nickname, 'Bot')
  assert.equal(proc?.loggedIn, true)

  const env = checkNotRainMeowEnv({
    platform: 'win32',
    arch: 'x64',
    nodeVersion: '24.24.0',
  })
  assert.equal(env.ok, true)
})

test('qqAvatarUrl, notRainMeowWebuiLink, and WebUI token bootstrap work idempotently', () => {
  assert.equal(qqAvatarUrl('3473528027'), 'https://q1.qlogo.cn/g?b=qq&nk=3473528027&s=100')
  assert.equal(qqAvatarUrl('invalid'), '')
  assert.equal(
    notRainMeowWebuiLink('http://127.0.0.1:41234', 'tok+abc=1'),
    'http://127.0.0.1:41234/?token=tok%2Babc%3D1',
  )

  const dir = mkdtempSync(join(tmpdir(), 'nrm-html-'))
  try {
    const clientDir = join(dir, 'client')
    mkdirSync(clientDir, { recursive: true })
    const htmlPath = join(clientDir, 'index.html')
    writeFileSync(
      htmlPath,
      '<!doctype html><html><head><title>NRM</title></head><body></body></html>',
    )
    assert.equal(ensureNotRainMeowWebuiTokenBootstrap(dir), true)
    const once = readFileSync(htmlPath, 'utf8')
    assert.match(once, /notrainmeow_token/)
    assert.equal(ensureNotRainMeowWebuiTokenBootstrap(dir), true)
    assert.equal(readFileSync(htmlPath, 'utf8'), once)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('OneBot 是唯一可复制入口，内外置模式不改动机器人绑定', () => {
  const manual = BUILTINS.find(m => m.id === 'adapter-onebot')
  assert.equal(manual.kind, 'adapter')
  assert.equal(manual.reusable, true)
  assert.equal(manual.protocol, 'onebot')
  assert.equal(BUILTINS.some(m => m.id === 'adapter-onebot-notrainmeow'), false)
  const botId = 'adapter-onebot@a'
  const cfg = normalize({
    owners: [{ platform: 'qq', botId, userId: '1' }],
    ext: {
      'adapter-onebot': { instances: [{ id: 'a', config: { connectionMode: 'notrainmeow', selfId: '2' } }] },
      'adapter-onebot-notrainmeow': { selfId: '3' },
    },
  })
  assert.equal(cfg.owners[0].botId, botId)
  assert.equal(cfg.ext['adapter-onebot'].instances[0].config.connectionMode, 'notrainmeow')
  assert.equal(cfg.ext['adapter-onebot'].instances[0].config.selfId, '2')
})

test('buildOneBotWsConfig disables default 3000/3001 only on first init without deleting them', () => {
  const defaults = {
    networks: {
      httpServers: [{ name: 'http-default', host: '127.0.0.1', port: 3000, path: '/' }],
      wsServers: [{ name: 'ws-default', host: '127.0.0.1', port: 3001, path: '/' }],
    },
  }
  const first = buildOneBotWsConfig(defaults, {
    port: 61510,
    accessToken: 'tok1',
    disableDefaultEndpoints: true,
  })
  assert.equal(first.networks.httpServers.length, 1)
  assert.equal(first.networks.httpServers[0].name, 'http-default')
  assert.equal(first.networks.httpServers[0].enabled, false)
  assert.equal(first.networks.wsServers.length, 2)
  const wsDefault = first.networks.wsServers.find((item) => item.name === 'ws-default')
  const wsAurabot = first.networks.wsServers.find((item) => item.name === 'aurabot')
  assert.equal(wsDefault.enabled, false)
  assert.equal(wsDefault.port, 3001)
  assert.equal(wsAurabot.enabled, true)
  assert.equal(wsAurabot.port, 61510)

  const userReenabled = {
    networks: {
      httpServers: [{ name: 'http-default', enabled: true, host: '127.0.0.1', port: 3000 }],
      wsServers: [{ name: 'ws-default', enabled: true, host: '127.0.0.1', port: 3001 }],
    },
  }
  const later = buildOneBotWsConfig(userReenabled, {
    port: 61511,
    accessToken: 'tok2',
    disableDefaultEndpoints: false,
  })
  assert.equal(later.networks.httpServers[0].enabled, true)
  assert.equal(later.networks.wsServers.find((item) => item.name === 'ws-default').enabled, true)
  assert.equal(later.networks.wsServers.find((item) => item.name === 'aurabot').port, 61511)
})

test('findConflictingProcesses detects pmhq/LLOneBot and SnowLuma while ignoring NotRainMeow', () => {
  const conflicts = findConflictingProcesses(
    [
      {
        pid: 49540,
        name: 'pmhq.exe',
        commandLine: '"D:\\LLOneBot\\bin\\pmhq\\pmhq.exe" --port 13001',
      },
      {
        pid: 44732,
        name: 'node.exe',
        commandLine: 'D:\\LLOneBot\\bin\\llbot\\node.exe llbot.js -- --pmhq-port=13001',
      },
      {
        pid: 51000,
        name: 'node.exe',
        commandLine: 'node.exe D:\\tools\\snowluma\\index.mjs',
      },
      {
        pid: 52000,
        name: 'node.exe',
        commandLine: 'node.exe C:\\data\\framework\\notrainmeow\\runtime\\index.mjs',
      },
      { pid: 53000, name: 'node.exe', commandLine: 'node.exe server.js' },
    ],
    { runtimeDir: 'C:\\data\\framework\\notrainmeow\\runtime' },
  )
  assert.equal(conflicts.length, 3)
  assert.equal(conflicts[0].kind, 'pmhq')
  assert.equal(conflicts[1].kind, 'pmhq')
  assert.equal(conflicts[2].kind, 'snowluma')
  assert.equal(
    formatNotRainMeowConflictError(conflicts),
    '检测到冲突进程：pmhq.exe（PID 49540）、node.exe（PID 44732）、node.exe（PID 51000）。请先退出冲突程序并重启 QQ，或改用手动 OneBot V11。',
  )
})

test('retainNotRainMeowRuntime and releaseNotRainMeowRuntime reference-count instances', () => {
  assert.equal(retainNotRainMeowRuntime('adapter-onebot-notrainmeow@a'), 1)
  assert.equal(retainNotRainMeowRuntime('adapter-onebot-notrainmeow@b'), 2)
  assert.equal(activeNotRainMeowRuntimeCount(), 2)
  assert.equal(releaseNotRainMeowRuntime('adapter-onebot-notrainmeow@a'), false)
  assert.equal(activeNotRainMeowRuntimeCount(), 1)
  assert.equal(releaseNotRainMeowRuntime('adapter-onebot-notrainmeow@b', { immediate: true }), true)
  assert.equal(activeNotRainMeowRuntimeCount(), 0)
})

test('pluginChange toggles reusable adapter base and sub-instances independently', () => {
  const mod = {
    id: 'adapter-onebot',
    kind: 'adapter',
    reusable: true,
    builtin: true,
  }
  const baseline = {
    modules: { 'adapter-onebot': { enabled: true, baseEnabled: true } },
    ext: {
      'adapter-onebot': {
        selfId: '111',
        instances: [{ id: 'copy-1', enabled: true, config: { selfId: '222' } }],
      },
    },
  }
  const stopBase = pluginChange(mod, false, baseline, baseline, '')
  assert.deepEqual(stopBase.patch, {
    modules: { 'adapter-onebot': { baseEnabled: false } },
  })

  const stopSub = pluginChange(mod, false, baseline, baseline, 'copy-1')
  assert.equal(stopSub.patch.modules, undefined)
  assert.equal(stopSub.patch.ext['adapter-onebot'].instances[0].enabled, false)

  const disabledBase = {
    modules: { 'adapter-onebot': { enabled: false } },
    ext: {
      'adapter-onebot': {
        selfId: '111',
        instances: [{ id: 'copy-1', enabled: false, config: { selfId: '222' } }],
      },
    },
  }
  const startSubOnly = pluginChange(mod, true, disabledBase, disabledBase, 'copy-1')
  assert.equal(startSubOnly.patch.modules['adapter-onebot'].enabled, true)
  assert.equal(startSubOnly.patch.modules['adapter-onebot'].baseEnabled, false)
  assert.equal(startSubOnly.patch.ext['adapter-onebot'].instances[0].enabled, true)
})
