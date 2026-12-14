import { existsSync, realpathSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { ROOT } from '../../../../src/core/support/util/root.ts'
import { dshHome } from '../../../../src/core/store/index.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { customMirrorsFor, proxyOptions } from '../../../../src/core/config/github-mirrors.ts'
import { compareVersions } from '../../../../src/core/runtime/update.ts'
import { installedCommit } from '../../../../src/core/runtime/revision.ts'
import { githubDownload } from '../../../../src/core/net/github-download.ts'

const name = 'dsh-aurabot-qq'
const repo = 'aureth-labs/dsh-aurabot'
const manifest = 'https://raw.githubusercontent.com/' + repo + '/main/package.json'
export class V1Unavailable extends Error {}
const supported = (v) =>
  typeof v === 'string' && /^1\.\d+\.\d+$/.test(v) && compareVersions(v, '1.3.3') >= 0

function transient(error) {
  return /fetch failed|terminated|network|timeout|timed out|EAI_AGAIN|ENOTFOUND|ECONN|ETIMEDOUT|ENET|EHOST|EPIPE|socket|(?:FETCH_|HTTP )(?:408|429|5\d\d)|下载中断/i.test(
    [
      error?.name,
      error?.message,
      error?.cause?.code,
      error?.code,
      error?.stderr,
      error?.stdout,
    ].join(' '),
  )
}

async function retry<T>(run: () => Promise<T>, report, wait = delay) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (attempt >= 3 || !transient(error)) throw error
      report({ retry: attempt + 1 })
      await wait(1000 * attempt)
      report({ retry: 0 })
    }
  }
}

function readJson(mirrors, url, signal, accept) {
  return githubDownload(
    { fetcher: fetch, mirrors, mirrorOnly: true },
    url,
    { signal, headers: { 'Cache-Control': 'no-cache' } },
    async (response) => {
      if (!response.ok) throw Error('HTTP ' + response.status)
      return accept(await response.json())
    },
  )
}

export async function latestV1(mirrors) {
  const selected = proxyOptions(mirrors)
  const custom = customMirrorsFor(mirrors, 'github')
  if (!selected.proxyEnabled || (!selected.proxies.length && !custom.length))
    throw Error('未启用 GitHub 镜像')
  const routes = [
    ...selected.proxies.map((id) => ({ proxies: [id] })),
    ...custom.map((mirror) => ({ proxies: [], custom: [mirror] })),
  ]
  const round = new AbortController()
  const signal = AbortSignal.any([round.signal, AbortSignal.timeout(10000)])
  const versions: string[] = []
  let grace
  const results = await Promise.allSettled(
    routes.map(async (route) => {
      const version = await readJson(route, manifest, signal, (body) => {
        if (body.name !== name || !supported(body.version))
          throw new V1Unavailable('无效的 V1 清单')
        return body.version
      })
      versions.push(version)
      if (versions.length === 1) grace = setTimeout(() => round.abort(), 1500)
    }),
  )
  clearTimeout(grace)
  if (!versions.length) {
    const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []))
    throw errors.find(transient) || errors[0]
  }
  return versions.sort((a, b) => compareVersions(b, a))[0]
}

export async function prepareRollback(mirrors, report, wait = delay) {
  report({ phase: 'resolve' })
  const version = await retry(() => latestV1(mirrors), report, wait)
  report({ phase: 'metadata', version })
  const prefix =
    'https://github.com/' + repo + '/releases/download/v' + version + '/aurabot-' + version
  const { bytes: total, sha256 } = await retry(
    () =>
      readJson(mirrors, prefix + '.json', AbortSignal.timeout(12000), (info) => {
        if (
          info.version !== version ||
          !Number.isSafeInteger(info.bytes) ||
          info.bytes <= 0 ||
          info.bytes > 128 * 1024 * 1024 ||
          !/^[a-f0-9]{64}$/.test(info.sha256)
        )
          throw Error('无效的 V1 发布包清单')
        return info
      }),
    report,
    wait,
  )
  return downloadVerified(mirrors, version, prefix + '.tgz', total, sha256, report, wait, true)
}
export async function downloadVerified(
  mirrors,
  version,
  url,
  total,
  sha256,
  report,
  wait = delay,
  mirrorOnly = false,
) {
  const cache = join(dshHome(), 'cache', 'aurabot')
  const file = join(cache, 'aurabot-' + version + '-' + sha256 + '.tgz')
  const valid = (buf) =>
    buf.length === total && createHash('sha256').update(buf).digest('hex') === sha256
  if (existsSync(file) && valid(readFileSync(file))) return { file, version }
  const archive = await retry(
    async () => {
      let received = 0
      report({ phase: 'download', received, total })
      return githubDownload(
        { fetcher: fetch, mirrors, mirrorOnly },
        url,
        { signal: AbortSignal.timeout(90000) },
        async (response) => {
          if (!response.ok || !response.body) throw Error('HTTP ' + response.status)
          const chunks = []
          let bytes = 0
          for await (const chunk of response.body) {
            bytes += chunk.length
            if (bytes > total) throw Error('安装包大小异常')
            chunks.push(chunk)
            if (bytes > received) {
              received = bytes
              report({ phase: 'download', received, total })
            }
          }
          if (bytes < total) throw Error('安装包下载中断')
          const buf = Buffer.concat(chunks)
          if (!valid(buf)) throw Error('安装包校验失败')
          return buf
        },
      )
    },
    report,
    wait,
  )
  mkdirSync(cache, { recursive: true })
  writeFileSync(file, archive)
  return { file, version }
}

export async function rollbackV1(ctx, mirrors, report, prepare = prepareRollback, targetV2 = '', commit = '') {
  const manager = ctx?.get?.('pluginManager', false)
  const installed = (await manager?.listBundles?.())?.find((row) => row.name === name)
  if (
    !installed?.installed ||
    installed.availability !== 'profile' ||
    (!installed.version?.startsWith('2.') && !supported(installed.version)) ||
    process.env.AURABOT_DEV === '1'
  )
    throw Error(targetV2 ? '仅支持在 Harness 配置档内更换版本，本地开发请使用 Git。' : '源码或外部启动器无法自动回退，请关闭 V2 并启动原 V1。')

  const hostProfile = ctx.get('profileContext', false)
  const profile = hostProfile?.name || process.env.DSH_PROFILE || 'web'
  const hmr = profile === 'desktop' ? undefined : ctx.get('hmr', false)
  const profileDir = hostProfile?.dir || join(dshHome(), 'profiles', profile)
  const dir = join(profileDir, 'node_modules', name)
  const bin = process.argv[1]
  if (
    hmr &&
    (!/^[\w-][\w.-]*$/.test(profile) ||
      !/[\\/]dsh[\\/]lib[\\/]bin\.js$/.test(bin) ||
      !existsSync(dir) ||
      realpathSync(dir) !== realpathSync(ROOT))
  )
    throw Error('无法确认当前 DSH 安装位置，请从原启动器恢复 V1。')

  const { file, version } = await prepare(mirrors, report)
  if (targetV2 ? version !== targetV2 || !version.startsWith('2.') : !supported(version))
    throw Error('无效的回退版本')
  if (targetV2 || installed.version !== version) {
    report({ phase: 'install', version })
    if (!hmr) {
      const result = await retry<any>(
        () => manager.installBundle(file, { enabled: true, expected: { name, version } }),
        report,
      )
      if (!['applied', 'restart-required'].includes(result?.application))
        throw Error('DSH 未能安装所选版本。' + (result?.error?.code || ''))
      if (commit && installedCommit(dir) !== commit)
        throw Error('安装后的提交标识与所选版本不符，请检查 Harness 安装目录')
      return { restart: result.application === 'restart-required' }
    }
    await retry(
      () =>
        promisify(execFile)(
          process.execPath,
          [bin, 'plugin', '--profile', profile, 'add', file, '--ignore-scripts'],
          { windowsHide: true, timeout: 180000 },
        ),
      report,
    )
  }
  report({ phase: 'verify' })
  const actual = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  if (
    actual.name !== name ||
    actual.version !== version ||
    (commit && installedCommit(dir) !== commit) ||
    (commit
      ? ['index.mjs', 'scripts/source-runtime.mjs', 'packages/app/index.ts', 'cordis.patch.yml']
      : targetV2
      ? ['index.mjs', 'dist/client.js', 'cordis.patch.yml']
      : ['src/host.js', 'client/client.js', 'cordis.patch.yml', 'assets/dafeiyu.jpg']
    ).some((f) => !existsSync(join(dir, f)))
  )
    throw Error('安装结果与目标版本不符')
  report({ phase: 'reload' })
  try {
    const result = await hmr.runExclusive(() => hmr.reconcileProfile(['aurabot']))
    return {
      restart: !!(
        result?.restartReason ||
        result?.pending?.some((row) => row.url?.includes('/dsh-aurabot-qq/'))
      ),
    }
  } catch {
    return { restart: true }
  }
}
