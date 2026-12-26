import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { nudgeMoodAfterSong } from '../../packages/modules/song/index.ts'
import { cleanupDir } from '../helpers/cleanup.js'

export function registerProvidersTests({ makeZip, fakePth }, fixture) {
  test('导入音色：zip 里的 .pth 和 .index 自动识别，单个音色时 index 自动配对，中文文件名不乱码', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'import-'))
    const gbkName = Buffer.from([0xd0, 0xa1, 0xd3, 0xe3, 0x2e, 0x70, 0x74, 0x68])
    const zip = await makeZip([
      { name: gbkName, data: fakePth() },
      { name: 'logs/added_IVF256_Flat_nprobe_1_v2.index', data: Buffer.from('idx') },
      { name: '__MACOSX/._x.pth', data: Buffer.from('junk') },
      { name: 'readme.txt', data: Buffer.from('hi') },
    ])
    const r = fixture.studio.importModels(dir, 'models.zip', zip)
    assert.equal(r.ok, true, r.message)
    assert.deepEqual(r.added, ['小鱼'])
    const v = fixture.studio.listVoices(dir)
    assert.equal(v.length, 1)
    assert.equal(v[0].id, '小鱼')
    assert.ok(v[0].index.endsWith('小鱼.index'), '唯一的 index 自动配上')
  })

  test('导入音色：单个 .pth 直接导入；不是模型、不支持的格式会拒绝；可以删除', () => {
    const dir = mkdtempSync(join(tmpdir(), 'import-'))
    assert.equal(fixture.studio.importModels(dir, 'voiceX.pth', fakePth()).ok, true)
    assert.match(fixture.studio.importModels(dir, 'fake.pth', Buffer.from('hello')).message, /不是 RVC 模型/)
    assert.match(fixture.studio.importModels(dir, 'song.mp3', Buffer.from('x')).message, /只支持/)
    assert.throws(() => fixture.studio.importModels(dir, 'broken.zip', Buffer.from('not a zip')), /不是 zip/)
    assert.deepEqual(
      fixture.studio.listVoices(dir).map((x) => x.id),
      ['voiceX'],
    )
    assert.equal(fixture.studio.deleteVoice(dir, 'voiceX').ok, true)
    assert.deepEqual(fixture.studio.listVoices(dir), [])

    assert.equal(fixture.studio.importModels(dir, '..\\..\\evil.pth', fakePth()).ok, true)
    assert.deepEqual(
      fixture.studio.listVoices(dir).map((x) => x.id),
      ['evil'],
    )
  })

  test('安装：报错翻译成人话、安装位置检查、列出各个盘', async (t) => {
    assert.match(fixture.studio.explainInstallError('spawn uv ENOENT'), /找不到需要的程序（uv）/)
    assert.match(
      fixture.studio.explainInstallError('error sending request for url ... connection reset'),
      /国内镜像/,
    )
    assert.match(fixture.studio.explainInstallError('30 秒没进度'), /超时/)
    assert.match(fixture.studio.explainInstallError('No space left on device'), /磁盘空间/)

    const cert = fixture.studio.explainInstallError(
      'URLError [SSL: CERTIFICATE_VERIFY_FAILED] unable to get local issuer certificate',
    )
    assert.match(cert, /证书校验没通过/)
    assert.match(cert, /手动放置预训练文件/)
    assert.equal(fixture.studio.checkRoot('rvc').ok, false)
    assert.equal(fixture.studio.checkRoot('').ok, true)
    await t.test(
      'Windows 安装位置检查和盘符列表',
      { skip: process.platform !== 'win32' && '安装位置检查和盘符列表依赖 Windows 盘符' },
      () => {
        assert.match(fixture.studio.checkRoot('C:\\我的 文件\\rvc').warn, /中文或空格/)
        assert.ok(fixture.studio.checkRoot('C:\\Aurabot\\rvc').freeGB > 0)
        const drives = fixture.studio.listDrives()
        assert.ok(
          drives.some((d) => d.drive === 'C:' && d.root === 'C:\\Aurabot\\rvc' && d.totalGB > 0),
        )
      },
    )
    assert.equal(fixture.studio.INSTALL_STEPS.length, 5)
  })

  test('翻唱缓存只留最新的几个', async () => {
    const { utimesSync } = await import('node:fs')
    const dir = mkdtempSync(join(tmpdir(), 'cache-'))
    for (let i = 0; i < 5; i++) {
      writeFileSync(join(dir, i + '.mp3'), 'x')
      utimesSync(join(dir, i + '.mp3'), new Date(1000 * i), new Date(1000 * i))
    }
    assert.equal(fixture.studio.pruneCache(dir, 2), 3)
    const { readdirSync } = await import('node:fs')
    assert.deepEqual(readdirSync(dir).sort(), ['3.mp3', '4.mp3'])
  })

  test('人声分离模型：手动导入要核对校验值；下载地址先给国内能下的', async () => {
    const { createHash } = await import('node:crypto')
    const { existsSync } = await import('node:fs')
    const dir = mkdtempSync(join(tmpdir(), 'aurabot-sep-'))
    assert.equal(fixture.studio.importSeparator(dir, 'x.ckpt', Buffer.from('不是模型')).ok, false)
    const buf = Buffer.from('假的模型内容')
    fixture.studio.SEPARATOR_FILES['fake.ckpt'] = [
      ['fake.ckpt', [], createHash('sha256').update(buf).digest('hex')],
    ]
    const r = fixture.studio.importSeparator(dir, '随便叫啥.ckpt', buf)
    assert.equal(r.ok, true, r.message)
    assert.ok(existsSync(join(dir, 'fake.ckpt')), '按模型要的文件名存')
    delete fixture.studio.SEPARATOR_FILES['fake.ckpt']
    const links = fixture.studio.separatorLinks('model_bs_roformer_ep_317_sdr_12.9755.ckpt')
    assert.match(links[0], /^https:\/\/hf-mirror\.com\//)
  })

  test('下载源：自动模式下官方源慢就用国内镜像；老配置自动迁移', async () => {
    const fast = async () => ({ status: 200 })
    const down = async (url) => {
      if (url.includes('pytorch')) throw new Error('timeout')
      return { status: 200 }
    }
    assert.equal(await fixture.studio.shouldUseCnMirror('auto', fast), false)
    assert.equal(await fixture.studio.shouldUseCnMirror('auto', down), true)
    assert.equal(await fixture.studio.shouldUseCnMirror('cn', fast), true)
    assert.equal(await fixture.studio.shouldUseCnMirror('off', down), false)
    assert.equal(fixture.normalize({}).song.pypiMirror, 'auto')
    assert.equal(fixture.normalize({ song: { pypiMirror: '' } }).song.pypiMirror, 'auto')
  })

  test('翻唱失败那句话：让她自己说，提示词带上歌名和真实原因、明说别念内部信息', async () => {
    const { failPrompt } = await import('../../packages/modules/song/index.ts')
    const p = failPrompt('雨爱', '翻唱环境不完整，在面板里点「重新检查」')
    assert.ok(p.includes('《雨爱》'))
    assert.ok(p.includes('翻唱环境不完整'))
    assert.ok(p.includes('不要念出来'))
    assert.ok(p.includes('只输出 /'))
  })

  test('翻唱失败那句话：清洗只留一句口语，[沉默] 和念了内部信息的都当没说话', async () => {
    const { cleanFailLine } = await import('../../packages/modules/song/index.ts')
    assert.equal(
      cleanFailLine('  「这次嗓子有点哑，等我润润再来～」\n后面还有废话'),
      '这次嗓子有点哑，等我润润再来～',
    )
    assert.equal(cleanFailLine('大肥鱼：刚没唱成，回头再试试？'), '刚没唱成，回头再试试？')
    assert.equal(cleanFailLine('**好，我记下了。**'), '好，我记下了。')
    assert.equal(cleanFailLine('/'), '')
    assert.equal(cleanFailLine('[沉默]'), '')
    assert.equal(cleanFailLine('（沉默）'), '')
    assert.equal(cleanFailLine('   '), '')

    assert.equal(cleanFailLine('下载失败：Error: ENOENT /root/x.mp3，额度不够'), '')

    assert.equal(
      cleanFailLine(
        '今天嗓子不太行呀，这个调太高了，我唱不上去，等我想想办法再录一次好不好。要是还不行，我回头自己练两天，练好了再给你唱一遍试试',
      ),
      '今天嗓子不太行呀，这个调太高了，我唱不上去，等我想想办法再录一次好不好。',
    )
  })

  test('翻唱完成的心情原因带上当前聊天，避免原因在所有聊天里消失', () => {
    const calls = []
    nudgeMoodAfterSong(
      { nudge: (...args) => calls.push(args) },
      '小幸运',
      'group:12345#qq/adapter-onebot',
    )
    assert.deepEqual(calls, [[8, '唱完了「小幸运」', 'group:12345#qq/adapter-onebot']])
    assert.doesNotThrow(() => nudgeMoodAfterSong(null, '小幸运', 'private:1#qq/adapter-onebot'))
  })

  test('本地翻唱脚本可在空环境中接收原曲，优先于第三方制作服务', async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'aurabot-song-script-'))
    t.after(() => cleanupDir(root))
    const audio = join(root, 'input.wav')
    writeFileSync(audio, 'local song fixture')
    const cfg = fixture.normalize({ song: { root, enabled: true } })
    const { promise: delivered, resolve, reject } = Promise.withResolvers()
    const service = fixture.studio.createSongStudio({
      getConfig: () => cfg,
      workDir: join(root, 'jobs'),
      log: { info() {}, warn() {}, debug() {} },
      renderer: () => ({
        render() {
          throw Error('unexpected remote renderer')
        },
      }),
      local: {
        active: (slot) => slot === 'song',
        async call(slot, options) {
          assert.equal(slot, 'song')
          assert.equal(options.inputKind, 'song')
          assert.equal(options.input, audio)
          writeFileSync(options.output, 'converted')
          return options.output
        },
      },
      sendVoiceFile: (_id, file) => {
        resolve(readFileSync(file, 'utf8'))
        return true
      },
      say: ({ why }) => reject(Error(why)),
    })
    t.after(() => service.dispose())
    assert.equal(service.status().ready, true)
    assert.equal(service.request({ file: audio, chatId: 'local' }).ok, true)
    assert.equal(await delivered, 'converted')
  })
}
