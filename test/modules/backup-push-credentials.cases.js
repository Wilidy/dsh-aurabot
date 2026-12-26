import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export function registerCredentialsTests({ fresh, backup, remote, root, okApi, readGitConfig, notFoundApi, fakeSpawn, failChild, childOf }, fixture) {
  test('#556 凭据助手：env 里有 credential.helper，且助手能从环境变量吐出正确 username/password', async () => {
    fresh()
    backup('aurabot-backup-20261103-0330.zip')
    await fixture.push.pushBackup(remote)
    const env = fixture.commands[0].env
    assert.equal(env.GIT_CONFIG_KEY_0, 'credential.helper')
    assert.ok(env.GIT_CONFIG_VALUE_1.startsWith('!'), '助手必须是 `!` 前缀的 shell 一行式')

    const { execFileSync } = await import('node:child_process')
    assert.equal(env.GIT_CONFIG_VALUE_0, '')
    const out = execFileSync('git', ['credential', 'fill'], {
      env,
      cwd: root,
      encoding: 'utf8',
      input: 'protocol=https\nhost=example.invalid\n\n',
    })
    assert.ok(out.split(/\r?\n/).includes('username=owner-x'))
    assert.ok(out.split(/\r?\n/).includes('password=SECRET_TOKEN_A1'))
  })

  test('#556 令牌不出现在 git spawn 参数，也不出现在任何 GIT_CONFIG_VALUE 里', async () => {
    fresh()
    backup('aurabot-backup-20261103-0330.zip')
    await fixture.push.pushBackup(remote)
    for (const c of fixture.commands) {
      assert.equal(
        c.args.some((a) => String(a).includes('SECRET_TOKEN_A1')),
        false,
        '令牌出现在命令行参数里',
      )
      for (const [k, v] of Object.entries(c.env)) {
        if (/^GIT_CONFIG/.test(k))
          assert.equal(String(v).includes('SECRET_TOKEN_A1'), false, `令牌出现在 ${k} 里`)
      }
    }

    assert.ok(fixture.commands[0].env.AURABOT_GITEE_TOKEN === 'SECRET_TOKEN_A1')
    assert.equal(fixture.commands[0].env.GIT_CONFIG_VALUE_1.includes('SECRET_TOKEN_A1'), false)
  })

  test('#556 用户名白名单：非法字符回落 oauth2，合法用户名原样拼进助手', () => {
    const okEnv = fixture.push.gitEnv('SECRET_TOKEN_A1', 'a-b.c_d')
    assert.ok(okEnv.GIT_CONFIG_VALUE_1.includes('username=a-b.c_d'))

    for (const bad of ['a;b', 'a b', '$x', 'a`b', 'x'.repeat(65), '', 'a"b']) {
      const e = fixture.push.gitEnv('SECRET_TOKEN_A1', bad)
      assert.ok(
        e.GIT_CONFIG_VALUE_1.includes('username=oauth2'),
        `非法用户名 ${JSON.stringify(bad)} 未回落 oauth2`,
      )
      assert.equal(e.GIT_CONFIG_VALUE_1.includes('SECRET_TOKEN_A1'), false)
    }

    assert.ok(fixture.push.gitEnv('SECRET_TOKEN_A1').GIT_CONFIG_VALUE_1.includes('username=oauth2'))
  })

  test('保留 N 份的淘汰计划：文件夹倒序留前 N 个，非备份文件夹不掺和', () => {
    const plan = fixture.push.prunePlan(
      [
        'aurabot-backup-20261102-0330',
        'aurabot-backup-20261101-0330',
        'aurabot-backup-20261031-0330',
        'not-backup',
      ],
      2,
    )
    assert.deepEqual(plan.keep, ['aurabot-backup-20261102-0330', 'aurabot-backup-20261101-0330'])
    assert.deepEqual(plan.drop, ['aurabot-backup-20261031-0330'])
  })

  test('令牌在任何输出里都不出现', () => {
    const leak = `fatal: could not read Username for 'https://oauth2:SECRET_TOKEN_A1@gitee.com': terminal prompts disabled`
    assert.equal(fixture.push.redact(leak, 'SECRET_TOKEN_A1').includes('SECRET_TOKEN_A1'), false)
    assert.ok(fixture.push.redact(leak, 'SECRET_TOKEN_A1').includes('***'))
  })

  test('完整推送：init → remote → 校验私有 → ls-remote → add → commit → push（首次中转目录是空的，没有旧的可清）', async () => {
    fresh()
    backup('aurabot-backup-20261101-0330.zip')
    backup('aurabot-backup-20261102-0330.zip')
    backup('aurabot-backup-20261103-0330.zip')
    const r = await fixture.push.pushBackup(remote, { version: '1.2.0' })
    assert.equal(r.ok, true)
    assert.equal(r.name, 'aurabot-backup-20261103-0330.zip')
    assert.equal(r.kept, 1)
    assert.equal(r.dropped, 0)
    const names = fixture.commands.map((c) => c.args[0])
    assert.deepEqual(names, ['init', 'remote', 'ls-remote', 'add', 'commit', 'push'])

    const urlArg = fixture.commands
      .find((c) => c.args[0] === 'remote')
      .args.find((a) => a.startsWith('https://'))
    assert.equal(urlArg, 'https://gitee.com/owner-x/repo-x.git')

    const env = fixture.commands[0].env
    assert.equal(env.GIT_CONFIG_KEY_0, 'credential.helper')
    assert.ok(env.GIT_CONFIG_VALUE_1.includes('username=owner-x'))
    assert.equal(env.AURABOT_GITEE_TOKEN, 'SECRET_TOKEN_A1')
    assert.equal(env.GIT_TERMINAL_PROMPT, '0')
    assert.equal(env.GIT_AUTHOR_NAME, 'Aurabot')
    assert.equal(env.GIT_COMMITTER_EMAIL, 'aurabot@localhost')

    let fetchUrl = ''
    fixture.push.pushHooks.fetch = async (url) => {
      fetchUrl = url
      return okApi()
    }
    await fixture.push.pushBackup({ ...remote, keep: 1 })
    assert.ok(fetchUrl.includes('/repos/owner-x/repo-x'))
    assert.ok(fetchUrl.includes('access_token=SECRET_TOKEN_A1'))
    fixture.push.pushHooks.fetch = okApi

    assert.equal(r.folder, 'backups/aurabot-backup-20261103-0330')
    assert.equal(
      readFileSync(
        join(root, 'backups', '.gitee', 'backups', 'aurabot-backup-20261103-0330', r.name),
        'utf8',
      ),
      r.name,
    )

    assert.equal(readGitConfig(join(root, 'backups', '.gitee')).includes('SECRET_TOKEN_A1'), false)
    assert.equal(existsSync(join(root, 'backups', '.gitee', '.aurabot-backup-marker')), true)
  })

  test('第二次推送会清掉旧备份文件夹（远端跟着清，keep=1 只留最新）', async () => {
    fresh()
    backup('aurabot-backup-20261103-0330.zip')
    await fixture.push.pushBackup(remote)
    backup('aurabot-backup-20261104-0330.zip')
    const r = await fixture.push.pushBackup({ ...remote, keep: 1 }, { version: 'x' })
    assert.equal(r.kept, 1)
    assert.equal(r.dropped, 1)
    const rms = fixture.commands.filter((c) => c.args[0] === 'rm').map((c) => c.args[c.args.length - 1])
    assert.ok(rms.includes('backups/aurabot-backup-20261103-0330'))
    const root_ = join(root, 'backups', '.gitee', 'backups')
    assert.deepEqual(
      readdirSync(root_).filter((n) => n.startsWith('aurabot')),
      ['aurabot-backup-20261104-0330'],
    )
  })

  test('没填令牌/仓库直接拒绝，且报错不带令牌', async () => {
    await assert.rejects(fixture.push.pushBackup({ ...remote, token: '' }), /私人令牌/)
    await assert.rejects(fixture.push.pushBackup({ ...remote, owner: '', repo: '' }), /用户名和仓库/)
  })

  test('P1-4 输入注入：owner/repo/branch 的非法字符一律拒绝；令牌永远不进命令行', async () => {
    await assert.rejects(fixture.push.pushBackup({ ...remote, owner: '../evil' }), /用户名格式不对/)
    await assert.rejects(fixture.push.pushBackup({ ...remote, repo: '../other/repo' }), /仓库名格式不对/)
    await assert.rejects(fixture.push.pushBackup({ ...remote, repo: 'a?b' }), /仓库名格式不对/)
    await assert.rejects(fixture.push.pushBackup({ ...remote, branch: '--bare' }), /分支名格式不对/)
    await assert.rejects(fixture.push.pushBackup({ ...remote, branch: 'a..b' }), /分支名格式不对/)

    fresh()
    backup('aurabot-backup-20261103-0330.zip')
    await fixture.push.pushBackup({ ...remote, token: 'x@evil.example/' })
    for (const c of fixture.commands) {
      assert.equal(
        c.args.some((a) => String(a).includes('x@evil.example/')),
        false,
        '令牌出现在命令行参数里：' + c.args.join(' '),
      )
      assert.equal(
        c.args.some((a) => String(a).includes('evil.example')),
        false,
        '推送被引去 evil.example 了',
      )
    }
  })

  test('P1-1 私有性硬闸：公开仓库直接拒绝推送，报错不带令牌', async () => {
    fresh()
    backup('aurabot-backup-20261103-0330.zip')
    fixture.apiRepo = { private: false }
    await assert.rejects(fixture.push.pushBackup(remote), /不是私有仓库，已拒绝推送/)
    assert.equal(
      fixture.commands.filter((c) => c.args[0] === 'push').length,
      0,
      '公开仓连 git push 都不许发生',
    )

    await assert.rejects(fixture.push.pushBackup(remote), (e) => {
      assert.equal(String(e.message).includes('SECRET_TOKEN_A1'), false)
      return /不是私有仓库，已拒绝推送/.test(e.message)
    })
  })

  test('P1-1 私有性硬闸：校验接口挂了也不推（fail-closed），异常里的令牌被脱掉', async () => {
    fresh()
    backup('aurabot-backup-20261103-0330.zip')

    fixture.push.pushHooks.fetch = async () => {
      throw new TypeError(
        'fetch failed: https://gitee.com/api/v5/repos/owner-x/repo-x?access_token=SECRET_TOKEN_A1 connect ECONNREFUSED',
      )
    }
    await assert.rejects(fixture.push.pushBackup(remote), (e) => {
      assert.equal(String(e.message).includes('SECRET_TOKEN_A1'), false, '抛出去的错误不能带令牌')
      return /Gitee 接口连不上/.test(e.message)
    })
    assert.equal(fixture.commands.filter((c) => c.args[0] === 'push').length, 0)
  })

  test('P1-3 真实错误路径脱敏：createRepo 的 fetch 异常/HTTP 失败都只给人话，不带令牌', async () => {
    fresh()
    backup('aurabot-backup-20261103-0330.zip')

    let first = true
    fixture.push.pushHooks.fetch = async () => {
      if (first) {
        first = false
        return notFoundApi()
      }
      throw Object.assign(
        new TypeError(
          'fetch failed: https://gitee.com/api/v5/user/repos?access_token=SECRET_TOKEN_A1',
        ),
        { cause: { code: 'ECONNRESET' } },
      )
    }
    await assert.rejects(fixture.push.pushBackup({ ...remote, repo: 'repo-new' }), (e) => {
      assert.equal(
        String(e.message).includes('SECRET_TOKEN_A1'),
        false,
        'createRepo 的 fetch 异常不能带令牌',
      )
      return /Gitee 接口连不上/.test(e.message)
    })

    fresh()
    backup('aurabot-backup-20261103-0330.zip')
    let saw404 = false
    fixture.push.pushHooks.fetch = async (url) => {
      if (String(url).includes('/user/repos')) return { ok: false, status: 403 }
      if (!saw404) {
        saw404 = true
        return notFoundApi()
      }
      return okApi()
    }
    await assert.rejects(
      fixture.push.pushBackup({ ...remote, repo: 'repo-new' }),
      /自动建仓库失败（HTTP 403）/,
    )
  })

  test('仓库不存在时自动建一个私有的，建完复核私有性；access_token 不进请求体', async () => {
    fresh()
    backup('aurabot-backup-20261103-0330.zip')
    let sawNotFound = false
    fixture.push.pushHooks.fetch = async (url, init) => {
      if (String(url).includes('/user/repos')) {
        fixture.apiBodies.push({ url: String(url), body: JSON.parse(init.body) })
        return { ok: true, status: 201 }
      }
      if (!sawNotFound) {
        sawNotFound = true
        return notFoundApi()
      }
      return okApi()
    }
    const r = await fixture.push.pushBackup(remote)
    assert.equal(r.ok, true)
    assert.equal(fixture.apiBodies.length, 1)
    assert.equal(fixture.apiBodies[0].body.access_token, undefined, '令牌走 URL 查询参数，不进 JSON 请求体')
    assert.deepEqual(
      {
        name: fixture.apiBodies[0].body.name,
        private: fixture.apiBodies[0].body.private,
        auto_init: fixture.apiBodies[0].body.auto_init,
      },
      { name: 'repo-x', private: true, auto_init: false },
    )
    assert.equal(sawNotFound, true)
  })

  test('autoCreate 建出来的仓不是私有（服务端异常），复核后拒绝推送', async () => {
    fresh()
    backup('aurabot-backup-20261103-0330.zip')
    let first = true
    fixture.push.pushHooks.fetch = async (url) => {
      if (String(url).includes('/user/repos')) return { ok: true, status: 201 }
      if (first) {
        first = false
        return notFoundApi()
      }
      return { ok: true, status: 200, json: async () => ({ private: false }) }
    }
    await assert.rejects(fixture.push.pushBackup(remote), /不是私有仓库，已拒绝推送/)
  })

  test('P1-2 换仓库后 remote URL 会更新（set-url），令牌永远不在 .git/config 里', async () => {
    fresh()
    backup('aurabot-backup-20261103-0330.zip')
    await fixture.push.pushBackup(remote)
    const wd = join(root, 'backups', '.gitee')
    const urlOf = () => {
      const c = fixture.commands.filter((x) => x.args[0] === 'remote')
      const last = c[c.length - 1]
      return last.args.find((a) => a.startsWith('https://'))
    }

    await fixture.push.pushBackup({ ...remote, repo: 'repo-y' })
    assert.equal(urlOf(), 'https://gitee.com/owner-x/repo-y.git')
    assert.equal(readGitConfig(wd).includes('SECRET_TOKEN_A1'), false)

    rmSync(join(wd, '.git'), { recursive: true, force: true })
    mkdirSync(join(wd, '.git'), { recursive: true })
    writeFileSync(
      join(wd, '.git', 'config'),
      `[remote "origin"]\n\turl = https://oauth2:SECRET_TOKEN_A1@gitee.com/owner-x/repo-x.git\n`,
    )
    await assert.rejects(fixture.push.pushBackup(remote), /残留了明文令牌/)
    assert.equal(existsSync(join(wd, '.git')), false, '带明文令牌的 .git 已被清掉')
  })

  test('git 没装时报「去装 git」而不是甩原始错误', async () => {
    fresh()
    backup('aurabot-backup-20261103-0330.zip')
    try {
      fixture.push.pushHooks.spawn = (cmd) => ({
        stdout: { on() {} },
        stderr: { on() {} },
        on(ev, fn) {
          if (ev === 'error')
            setImmediate(() => fn(Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' })))
        },
      })
      await assert.rejects(fixture.push.pushBackup(remote), /没装 git/)
    } finally {
      fixture.push.pushHooks.spawn = fakeSpawn
    }
  })

  test('被 pre-receive 拒收时自动重置历史再推一次（autoCreate + 空仓场景）', async () => {
    fresh()
    backup('aurabot-backup-20261103-0330.zip')
    const realSpawn = fixture.push.pushHooks.spawn
    let inits = 0
    let pushes = 0
    fixture.push.pushHooks.spawn = (cmd, args, opts) => {
      const name = args[0]
      if (name === 'init') inits++
      if (name === 'push') {
        pushes++
        if (pushes === 1)
          return failChild(
            'To https://gitee.com/x.git\n ! [remote rejected] HEAD -> master (pre-receive hook declined)',
          )
      }
      return realSpawn(cmd, args, opts)
    }
    try {
      const r = await fixture.push.pushBackup(remote, { version: 'x' })
      assert.equal(r.ok, true)
      assert.equal(inits, 2)
      assert.equal(pushes, 2)
      assert.ok(fixture.commands.filter((c) => c.args[0] === 'commit').length >= 2)

      const pushesRecorded = fixture.commands.filter((c) => c.args[0] === 'push')
      assert.equal(pushesRecorded.length, 1)
      assert.ok(pushesRecorded[0].args.includes('--force'))
    } finally {
      fixture.push.pushHooks.spawn = realSpawn
    }
  })

  test('P1-5 force 保护：远端已有内容且没勾「允许覆盖」时，分叉不自动 --force，报错提示去面板勾', async () => {
    fresh()
    backup('aurabot-backup-20261103-0330.zip')
    const realSpawn = fixture.push.pushHooks.spawn
    fixture.push.pushHooks.spawn = (cmd, args, opts) => {
      if (args[0] === 'ls-remote') return childOf({ code: 0, out: 'abc123\trefs/heads/master\n' })
      if (args[0] === 'push') return failChild(' ! [rejected] master -> master (fetch first)')
      return realSpawn(cmd, args, opts)
    }
    try {
      await assert.rejects(fixture.push.pushBackup(remote), (e) => {
        assert.equal(String(e.message).includes('允许覆盖'), true)
        assert.equal(String(e.message).includes('SECRET_TOKEN_A1'), false)
        return true
      })
      assert.equal(
        fixture.commands.filter((c) => c.args[0] === 'push' && c.args.includes('--force')).length,
        0,
        '没勾「允许覆盖」绝不 --force',
      )
    } finally {
      fixture.push.pushHooks.spawn = realSpawn
    }
  })
}
