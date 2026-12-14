import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createOutbound } from '../../packages/modules/chat/delivery/outbound.ts'
import { importWorkspaceFile } from '../../packages/modules/chat-tools/import-file.ts'

test('任意目录的文件可导入并发送工作区副本，同名不覆盖', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'aura-import-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const music = join(dir, '单曲循环')
  await mkdir(music)
  const cfg = {
    enabled: true,
    workspaceDir: join(dir, 'workspace'),
    files: { enabled: true, dirs: [], maxMB: 1 },
  }
  const original = join(music, 'snippet.mp4')
  await writeFile(original, 'video bytes')
  const first = await importWorkspaceFile(cfg, original)
  const second = await importWorkspaceFile(cfg, original)
  assert.notEqual(first, second)
  assert.equal(dirname(dirname(first)), join(cfg.workspaceDir, 'imports'))
  await writeFile(first, 'edited copy')
  assert.equal(await readFile(original, 'utf8'), 'video bytes')
  assert.equal(await readFile(second, 'utf8'), 'video bytes')
  const messages = []
  const outbound = createOutbound({
    getConfig: () => cfg,
    isDisposed: () => false,
    cleaningFor: () => ({}),
    log: { info() {} },
    bump() {},
    bot: () => ({
      supports: () => true,
      sendPrivateMessage: async (_id, elements) => {
        messages.push(elements)
        return { message_id: '1' }
      },
    }),
  })
  assert.throws(() => outbound.checkSendableFile(cfg, original), /允许发送的目录/)
  await outbound.sendFile('private:1#qq/adapter-onebot', second, 'snippet.mp4')
  assert.equal(fileURLToPath(messages[0][0].attrs.url), second)
  assert.equal(messages[0][0].attrs.name, 'snippet.mp4')
  await assert.rejects(importWorkspaceFile(cfg, 'snippet.mp4'), /绝对路径/)
  await assert.rejects(importWorkspaceFile(cfg, music), /普通文件/)
  await assert.rejects(
    importWorkspaceFile({ ...cfg, files: { enabled: false } }, original),
    /开启文件发送/,
  )
  await writeFile(original, Buffer.alloc(1024 * 1024 + 1))
  await assert.rejects(importWorkspaceFile(cfg, original), /大小/)
})
