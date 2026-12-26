import { registerReleasesTests } from './notrainmeow-releases.cases.js'
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { voiceSource } from '../../packages/adapters/qq/onebot-v11/src/voice.ts'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32 } from 'node:zlib'
import { pluginChange } from '../../client/core/ui/plugin-draft.ts'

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

registerReleasesTests({ makeStoredZip })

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
