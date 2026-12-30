import test from 'node:test'
import assert from 'node:assert/strict'
import { lstat, mkdir, readFile, realpath, symlink, writeFile, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { tempV2Dir } from '../helpers/v2-data.js'
import { workspaceDestination, workspaceTransfer } from '../../src/core/runtime/workspace-transfer.ts'

async function setup() {
  const root = tempV2Dir(join(tmpdir(), 'workspace-transfer-'))
  const from = join(root, 'source')
  const to = join(root, 'copy')
  let active = from
  const transfer = workspaceTransfer(() => active)
  const name = join('sub', 'notes.txt')
  await mkdir(join(from, 'sub'), { recursive: true })
  await writeFile(join(from, name), 'original')
  return { from, to, name, transfer, activate: () => { active = to } }
}

test('工作区迁移保留原件，切换成功且二次确认后仅删除已校验文件', async () => {
  const { from, to, name, transfer, activate } = await setup()
  const result = await transfer({ from, to })
  assert.equal(result.ok, true, result.message)
  assert.equal(await readFile(join(to, name), 'utf8'), 'original')
  assert.equal((await transfer({ receipt: result.receipt })).ok, false)
  assert.equal(await readFile(join(from, name), 'utf8'), 'original')
  activate()
  await writeFile(join(from, 'new'), 'keep')
  const cleanup = { receipt: result.receipt, confirm: true }
  assert.equal((await transfer(cleanup)).ok, true)
  assert.deepEqual(await readdir(from), ['new'])
  assert.equal((await transfer(cleanup)).ok, false)
})
test('拒绝嵌套路径，未切换工作区及副本变化时保留原件', async () => {
  for (const changed of [false, true]) {
    const { from, to, name, transfer, activate } = await setup()
    assert.equal((await transfer({ from, to: join(from, 'inside') })).ok, false)
    const result = await transfer({ from, to })
    assert.equal(result.ok, true, result.message)
    if (changed) {
      activate()
      await writeFile(join(to, name), 'edited')
    }
    assert.equal((await transfer({ receipt: result.receipt, confirm: true })).ok, false)
    assert.equal(await readFile(join(from, name), 'utf8'), 'original')
  }
})

const linkDirectory = (target, link) => symlink(target, link, process.platform === 'win32' ? 'junction' : 'dir')

test('旧版 qq-chats 联接先显示物理源，确认后仅向新目录复制，旧链接与原件不删除', async () => {
  const { from, to, name } = await setup()
  const legacy = join(from, '..', 'qq-chats')
  await linkDirectory(from, legacy)
  const transfer = workspaceTransfer(() => legacy)
  const preview = await transfer({ from: legacy, to, preview: true })
  assert.equal(preview.linked, true)
  assert.equal(preview.sourceReal, await realpath(from))
  assert.equal(preview.to, to)
  assert.equal(preview.canCopy, true)
  await assert.rejects(lstat(to), { code: 'ENOENT' })
  assert.equal((await transfer({ from: legacy, to })).ok, false)
  assert.equal((await transfer({ from: legacy, to, sourceReal: to })).ok, false)
  const result = await transfer({ from: legacy, to, sourceReal: preview.sourceReal })
  assert.ok(result.ok, result.message)
  assert.equal(result.receipt, undefined)
  assert.equal((await lstat(to)).isSymbolicLink(), false)
  assert.equal(await realpath(legacy), await realpath(from))
  await writeFile(join(to, name), 'new folder only')
  assert.equal(await readFile(join(legacy, name), 'utf8'), 'original')
})
test('阻止新位置指回其他盘的旧目录，包括仅保存路径、父级联接及颠倒请求', async () => {
  const { from, to, name, transfer } = await setup()
  await linkDirectory(from, to)
  for (const dest of [to, join(to, 'future')]) {
    await assert.rejects(workspaceDestination(dest), /目录链接/)
    assert.equal((await transfer({ from, to: dest, preview: true })).ok, false)
    assert.equal((await transfer({ from, to: dest })).ok, false)
  }
  assert.equal((await transfer({ from: to, to: from })).ok, false)
  assert.deepEqual(await readdir(from), ['sub'])
  assert.equal(await readFile(join(from, name), 'utf8'), 'original')
})
test('非空目标只允许明确切换，预检不写入或覆盖文件', async () => {
  const { from, to, name, transfer } = await setup()
  await mkdir(to)
  await writeFile(join(to, 'existing'), 'keep me')
  assert.equal((await transfer({ from, to, preview: true })).canCopy, false)
  assert.equal((await transfer({ from, to })).ok, false)
  assert.equal(await readFile(join(to, 'existing'), 'utf8'), 'keep me')
  assert.equal(await readFile(join(from, name), 'utf8'), 'original')
})
