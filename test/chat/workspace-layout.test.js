import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, relative } from 'node:path'

test('新会话共用一个 Harness 工作区，聊天与后台工具使用独立文件目录', async t => {
  const home = await mkdtemp(join(tmpdir(), 'aurabot-home-'))
  const env = {
    HOME: home, USERPROFILE: home, AURABOT_DATA_DIR: join(home, 'data'),
    AURABOT_WORKSPACE: '', AURABOT_TOOL_WORKSPACE: '',
  }
  const saved = Object.keys(env).map(key => [key, process.env[key]])
  Object.assign(process.env, env)
  t.after(async () => {
    for (const [key, value] of saved) {
      if (value == null) delete process.env[key]
      else process.env[key] = value
    }
    await rm(home, { recursive: true, force: true, maxRetries: 4 })
  })
  assert.equal(homedir(), home)
  const { workspaceLayout } = await import('../../src/core/config/workspace.ts')
  const { openWorkspace } = await import('../../packages/modules/chat/session/workspace.ts')
  const { runInToolWorkspace } = await import('../../src/core/runtime/workspace-scope.ts')
  const { taskDirectory } = await import('../../packages/modules/chat-tools/workspace.ts')
  const { workspaceFile } = await import('../../packages/modules/gallery/folder.ts')
  const { createMediaSender } = await import('../../packages/modules/chat/delivery/media-sender.ts')
  const { checkSendableFile } = createMediaSender({})
  const cfg = { files: { maxMB: 1 } }
  const root = join(home, 'aurabot')
  const { chat, tools, legacy } = workspaceLayout(cfg)
  assert.equal(chat, join(root, 'aurabot-chat'))
  assert.equal(tools, join(root, 'aurabot-tools'))
  assert.equal(legacy, join(home, 'Aurabot', 'chats'))
  const old = join(legacy, 'old.txt')
  await mkdir(legacy, { recursive: true })
  await writeFile(old, '旧资料')
  const previous = { id: 'original', title: 'aurabot', path: legacy, sessionIds: ['previous'] }
  const workspaces = [previous]
  const dsh = {
    workspaceRegistry: {
      list: () => workspaces,
      async create(path, title) {
        await Promise.resolve()
        const ws = { id: workspaces.length, path, title }
        workspaces.push(ws)
        return ws
      },
    },
  }
  const open = (kind, config = cfg) => openWorkspace(dsh, config, { info() {} }, kind)
  const [one, two] = await Promise.all([open('chat'), open('tool')])
  assert.equal(one, two)
  assert.equal(workspaces.length, 2)
  assert.equal(one.title, 'aurabot')
  assert.equal(one.path, await realpath(root))
  assert.equal(await open('tool'), one)
  assert.deepEqual(workspaces[0], { id: 'original', title: 'aurabot', path: legacy, sessionIds: ['previous'] })

  const output = () => taskDirectory(cfg, 'outputs')
  const [chatOutput, toolOutput] = await Promise.all([output(), runInToolWorkspace(output)])
  assert.match(relative(await realpath(chat), chatOutput), /^outputs[\\/]/)
  assert.match(relative(await realpath(tools), toolOutput), /^outputs[\\/]/)
  const toolFile = join(toolOutput, 'result.txt')
  await writeFile(toolFile, '后台资料')
  assert.throws(() => checkSendableFile(cfg, toolFile), /目录/)
  assert.equal(checkSendableFile(cfg, old).src, old)
  assert.equal((await workspaceFile(cfg, 'old.txt', 128)).toString(), '旧资料')
  assert.equal(await readFile(old, 'utf8'), '旧资料')

  const custom = { workspaceDir: join(home, 'custom') }
  const settings = workspaceLayout(custom)
  assert.equal(settings.chat, custom.workspaceDir)
  assert.equal(settings.tools, custom.workspaceDir + '-tool')
  assert.equal(await open('tool', custom), await open('chat', custom))
  assert.equal(workspaces.length, 3)
  process.env.AURABOT_WORKSPACE = join(home, 'environment-chat')
  process.env.AURABOT_TOOL_WORKSPACE = join(home, 'environment-tools')
  const envConfig = await import('../../src/core/config/workspace.ts?environment')
  assert.equal(envConfig.workspaceRootOf(cfg), process.env.AURABOT_WORKSPACE)
  assert.equal(envConfig.workspaceDirOf(cfg), process.env.AURABOT_WORKSPACE)
  assert.equal(envConfig.toolWorkspaceDirOf(cfg), process.env.AURABOT_TOOL_WORKSPACE)
  await rm(chat, { recursive: true, maxRetries: 4 })
  await symlink(tools, chat, 'junction')
  await assert.rejects(open('chat'), /链接/)
  await assert.rejects(taskDirectory(cfg, 'uploads'), /链接/)
  assert.throws(() => checkSendableFile(cfg, toolFile), /链接/)
})
