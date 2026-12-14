import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { harnessAt, harnessSettings } from './resolve-harness.mjs'

const release = /^(\d+)\.(\d+)\.(\d+)(?:-rc\.(\d+))?$/

export function newestHarness({ latest, next }, installed) {
  const versions = [latest, next, installed].filter((v) => typeof v === 'string' && release.test(v))
  const parts = (v) => release.exec(v).slice(1).map((n) => n === undefined ? Infinity : Number(n))
  return versions.sort((a, b) => {
    const x = parts(a)
    const y = parts(b)
    for (let i = 0; i < x.length; ++i) {
      if (x[i] !== y[i]) return y[i] - x[i]
    }
    return 0
  })[0]
}

function install(dir, version) {
  const manifest = join(dir, 'package.json')
  if (!isAbsolute(dir)) throw Error('开发环境路径必须是绝对路径')
  if (!existsSync(manifest)) {
    mkdirSync(dir, { recursive: true })
    writeFileSync(manifest, '{"name":"aurabot-dev-harness","private":true}\n', { flag: 'wx' })
  }
  const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
  if (!pkg.private || (pkg.name !== 'aurabot-dev-harness' && !pkg.dependencies?.['@deepseek-ai/dsh']))
    throw Error('只允许更新独立的 Harness 开发环境')
  const args = [
    'install', '--save-exact', '--ignore-scripts', '--no-audit', '--no-fund',
    '--engine-strict', '--registry=https://registry.npmjs.org', '@deepseek-ai/dsh@' + version,
  ]
  const win = process.platform === 'win32'
  execFileSync(win ? 'cmd.exe' : 'npm', win ? ['/d', '/c', 'npm.cmd', ...args] : args, {
    cwd: dir, stdio: 'inherit', windowsHide: true,
  })
}

export async function syncHarness({
  env = process.env,
  settings = harnessSettings(),
  getTags = async () => {
    const response = await fetch('https://registry.npmjs.org/-/package/@deepseek-ai%2fdsh/dist-tags', {
      signal: AbortSignal.timeout(10000),
    })
    if (!response.ok) throw Error('npm HTTP ' + response.status)
    return response.json()
  },
  installVersion = install,
} = {}) {
  if (env.CI || env.DSH_BIN || env.AURABOT_SKIP_HARNESS_UPDATE === '1' || env.npm_config_offline === 'true') return
  const { cached, managedDir } = settings
  const current = harnessAt(managedDir)
  const pinned = harnessAt(cached.bin)
  if (pinned && pinned.bin !== current?.bin) return
  const tags = await getTags()
  if (!newestHarness(tags)) throw Error('npm 未提供正式版或 RC 版本')
  const version = newestHarness(tags, current?.version)
  if (version !== current?.version) {
    console.log('[dsh] 正在安装开发环境 Harness ' + version)
    await installVersion(managedDir, version)
    if (harnessAt(managedDir)?.version !== version) throw Error('未找到新版本的启动入口')
  }
  console.log('[dsh] 开发环境 Harness ' + version)
}

if (import.meta.main) {
  try {
    await syncHarness()
  } catch (error) {
    console.warn('[dsh] 未能同步 Harness，请检查网络和 Node 版本。' + error.message)
  }
}
