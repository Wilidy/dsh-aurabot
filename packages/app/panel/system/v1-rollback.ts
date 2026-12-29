import {
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { copyFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { ROOT } from '../../../../src/core/support/util/root.ts'
import { dshHome } from '../../../../src/core/store/index.ts'
import { setTimeout as delay } from 'node:timers/promises'
import { proxyOptions } from '../../../../src/core/config/github-mirrors.ts'
import { compareVersions } from '../../../../src/core/runtime/update.ts'
import { installedCommit } from '../../../../src/core/runtime/revision.ts'
import { githubDownload } from '../../../../src/core/net/github-download.ts'
import { updateTransport, updateProxy } from '../../../../src/core/net/update-fetch.ts'
import { installError } from './install-error.ts'

export class InstallCancelled extends Error {}
export type CancelInstall = () => Promise<{ status: string }>
type InstallControl = { id: string; bind: (cancel?: CancelInstall) => void }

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

async function retry<T>(run: () => Promise<T>, report, wait = delay, signal?: AbortSignal) {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted()
    try {
      return await run()
    } catch (error) {
      signal?.throwIfAborted()
      if (attempt >= 3 || !transient(error)) throw error
      report({ retry: attempt + 1 })
      await wait(1000 * attempt, undefined, { signal })
      report({ retry: 0 })
    }
  }
}

function readJson(mirrors, url, signal, accept) {
  return githubDownload(
    updateTransport(mirrors),
    url,
    { signal, headers: { 'Cache-Control': 'no-cache' } },
    async (response) => {
      if (!response.ok) throw Error('HTTP ' + response.status)
      return accept(await response.json())
    },
  )
}

export async function latestV1(mirrors, cancel?: AbortSignal) {
  const selected = proxyOptions(mirrors)
  if (selected.proxyEnabled && !selected.proxies.length) throw Error('未启用 GitHub 镜像')
  const round = new AbortController()
  const signal = AbortSignal.any([
    round.signal,
    AbortSignal.timeout(10000),
    ...(cancel ? [cancel] : []),
  ])
  const versions: string[] = []
  let grace
  const results = await Promise.allSettled(
    (selected.proxyEnabled ? selected.proxies : ['']).map(async (id) => {
      const version = await readJson(id ? { proxies: [id] } : mirrors, manifest, signal, (body) => {
        if (body.name !== name || !supported(body.version))
          throw new V1Unavailable('无效的 V1 清单')
        return body.version
      })
      versions.push(version)
      if (versions.length === 1) grace = setTimeout(() => round.abort(), 1500)
    }),
  )
  clearTimeout(grace)
  cancel?.throwIfAborted()
  if (!versions.length) {
    const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason] : []))
    throw errors.find(transient) || errors[0]
  }
  return versions.sort((a, b) => compareVersions(b, a))[0]
}

export async function prepareRollback(mirrors, report, wait = delay, signal?: AbortSignal) {
  report({ phase: 'resolve' })
  const version = await retry(() => latestV1(mirrors, signal), report, wait, signal)
  report({ phase: 'metadata', version })
  const prefix =
    'https://github.com/' + repo + '/releases/download/v' + version + '/aurabot-' + version
  const { bytes: total, sha256 } = await retry(
    () =>
      readJson(
        mirrors,
        prefix + '.json',
        AbortSignal.any([AbortSignal.timeout(12000), ...(signal ? [signal] : [])]),
        (info) => {
          if (
            info.version !== version ||
            !Number.isSafeInteger(info.bytes) ||
            info.bytes <= 0 ||
            info.bytes > 128 * 1024 * 1024 ||
            !/^[a-f0-9]{64}$/.test(info.sha256)
          )
            throw Error('无效的 V1 发布包清单')
          return info
        },
      ),
    report,
    wait,
    signal,
  )
  return downloadVerified(
    mirrors,
    version,
    prefix + '.tgz',
    total,
    sha256,
    report,
    wait,
    signal,
  )
}
export async function downloadVerified(
  mirrors,
  version,
  url,
  total,
  sha256,
  report,
  wait = delay,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted()
  const cache = join(dshHome(), 'cache', 'aurabot')
  const file = join(cache, 'aurabot-' + version + '-' + sha256 + '.tgz')
  const valid = (buf) =>
    buf.length === total && createHash('sha256').update(buf).digest('hex') === sha256
  if (existsSync(file) && valid(readFileSync(file))) return { file, version }
  const archive = await retry(
    async () => {
      let received = 0
      let finished = false
      const streams = new Map<Response, number>()
      const progress = () => {
        if (finished || !streams.size) return
        const best = Math.max(...streams.values())
        if (best === received) return
        received = best
        report({ phase: 'download', received, total })
      }
      report({ phase: 'download', received, total })
      const idle = new AbortController()
      const timer = setTimeout(
        () => idle.abort(new DOMException('下载超时', 'TimeoutError')),
        90000,
      )
      const transfer = signal ? AbortSignal.any([signal, idle.signal]) : idle.signal
      try {
        return await githubDownload(
          updateTransport(mirrors),
          url,
          { signal: transfer },
          async (response) => {
            if (!response.ok || !response.body) throw Error('HTTP ' + response.status)
            streams.set(response, 0)
            try {
              const chunks = []
              let bytes = 0
              for await (const chunk of response.body) {
                transfer.throwIfAborted()
                bytes += chunk.length
                if (bytes > total) throw Error('安装包大小异常')
                chunks.push(chunk)
                if (signal && !finished) timer.refresh()
                streams.set(response, bytes)
                progress()
              }
              if (bytes < total) throw Error('安装包下载中断')
              const buf = Buffer.concat(chunks)
              if (!valid(buf)) throw Error('安装包校验失败')
              finished = true
              return buf
            } finally {
              streams.delete(response)
              if (!transfer.aborted) progress()
            }
          },
        )
      } finally {
        finished = true
        clearTimeout(timer)
      }
    },
    report,
    wait,
    signal,
  )
  signal?.throwIfAborted()
  mkdirSync(cache, { recursive: true })
  writeFileSync(file, archive)
  return { file, version }
}

function localBundle(profileDir: string) {
  const manifest = JSON.parse(readFileSync(join(profileDir, 'package.json'), 'utf8'))
  const spec = manifest.dependencies?.[name]
  return typeof spec === 'string' && spec.startsWith('file:')
    ? resolve(profileDir, spec.slice(5))
    : ''
}

function profileDirectory(ctx) {
  const host = ctx?.get?.('profileContext', false)
  return host?.dir || join(dshHome(), 'profiles', host?.name || process.env.DSH_PROFILE || 'web')
}

const installationFile = /^([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\.tgz$/

export function runningInstallation(ctx, root = ROOT) {
  try {
    const profile = profileDirectory(ctx)
    const file = localBundle(profile)
    if (dirname(file) !== join(profile, '.aurabot-install')) return
    const id = installationFile.exec(basename(file))?.[1]
    if (
      !id ||
      realpathSync.native(join(profile, 'node_modules', name)) !== realpathSync.native(root)
    )
      return
    const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    return { id, version, commit: installedCommit(root) }
  } catch {
    return
  }
}

async function installFresh(
  profileDir: string,
  dir: string,
  archive: string,
  install: (file: string) => Promise<boolean>,
  id: string = randomUUID(),
) {
  const previous = localBundle(profileDir)
  const linked = lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()
  const oldRoot = linked && existsSync(dir) ? realpathSync.native(dir) : ''
  const folder = resolve(profileDir, '.aurabot-install')
  mkdirSync(folder, { recursive: true })
  if (!lstatSync(folder).isDirectory()) throw Error('请检查配置档中的安装包目录。')
  if (!installationFile.test(id + '.tgz')) throw Error('安装任务标识无效')
  const file = join(folder, id + '.tgz')
  await copyFile(archive, file, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
  try {
    const restart = await install(file)
    if (localBundle(profileDir) !== file || (oldRoot && realpathSync.native(dir) === oldRoot))
      throw Error('DSH 仍在使用旧安装目录，未确认更新生效。请完全退出 DSH 后重试。')
    if (dirname(previous) === folder && installationFile.test(basename(previous))) {
      try {
        unlinkSync(previous)
      } catch {}
    }
    return restart
  } catch (error) {
    try {
      if (localBundle(profileDir) !== file) unlinkSync(file)
      else if (error instanceof Error && !(error instanceof InstallCancelled)) {
        const actual = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
        if (actual.name === name)
          error.message += '\n配置档已写入本次安装记录，磁盘版本 v' + actual.version + '。尚未确认运行版本，请先在 DSH 插件管理中核对。'
      }
    } catch {}
    throw error
  }
}

export async function installFramework(
  ctx,
  mirrors,
  report,
  prepare = prepareRollback,
  targetV2 = '',
  commit = '',
  control?: InstallControl,
) {
  if (targetV2 && process.env.AURABOT_DEV === '1')
    throw Error('请停止开发实例，在主框架根目录运行 pnpm run upgrade。')
  const manager = ctx?.get?.('pluginManager', false)
  const installed = (await manager?.listBundles?.())?.find((row) => row.name === name)
  if (
    !installed?.installed ||
    installed.availability !== 'profile' ||
    (!installed.version?.startsWith('2.') && !supported(installed.version)) ||
    process.env.AURABOT_DEV === '1'
  )
    throw Error(
      targetV2
        ? '仅支持在 Harness 配置档内更换版本。请在 DSH 插件管理中确认当前配置档已安装 AuraBot。'
        : '源码或外部启动器无法自动回退，请关闭 V2 并启动原 V1。',
    )

  const hostProfile = ctx.get('profileContext', false)
  const profile = hostProfile?.name || process.env.DSH_PROFILE || 'web'
  const hmr = ctx.get('hmr', false)
  const useCli = profile !== 'desktop' && !!hmr
  const profileDir = profileDirectory(ctx)
  const dir = join(profileDir, 'node_modules', name)
  const bin = process.argv[1]
  if (
    useCli &&
    (!/^[\w-][\w.-]*$/.test(profile) ||
      !/[\\/]dsh[\\/]lib[\\/]bin\.js$/.test(bin) ||
      !existsSync(dir) ||
      realpathSync(dir) !== realpathSync(ROOT))
  )
    throw Error('无法确认当前 DSH 安装位置，请在原配置档中通过 DSH 插件管理手动安装。')

  const { file, version } = await prepare(mirrors, report)
  if (targetV2 ? version !== targetV2 || !version.startsWith('2.') : !supported(version))
    throw Error('无效的安装目标版本')
  let reason = ''
  report({ phase: 'install', version })
  const install = async (file: string) => {
    if (!useCli) {
      const result = await retry<any>(async () => {
        const requestId = control?.id
        const canStop = requestId && typeof manager.cancelInstall === 'function'
        const dispose =
          canStop &&
          ctx.on?.('plugin-manager/install-state', (event) => {
            if (event?.requestId === requestId && event.phase === 'applying') control.bind()
          })
        try {
          if (canStop) control.bind(() => manager.cancelInstall(requestId))
          return await manager.installBundle(file, {
            enabled: true,
            expected: { name, version },
            ...(requestId && { requestId }),
          })
        } finally {
          control?.bind()
          if (typeof dispose === 'function') dispose()
        }
      }, report)
      if (result?.application === 'cancelled') throw new InstallCancelled()
      if (!['applied', 'restart-required'].includes(result?.application))
        throw Error(installError(result))
      reason = result.restartReason || ''
      return result.application === 'restart-required'
    }
    const proxy = await updateProxy()
    await retry(
      () =>
        promisify(execFile)(
          process.execPath,
          [bin, 'plugin', '--profile', profile, 'add', file, '--ignore-scripts'],
          {
            windowsHide: true,
            timeout: 180000,
            env: proxy ? { ...process.env, HTTPS_PROXY: proxy } : process.env,
          },
        ).catch((err) => {
          throw Error(
            installError({
              error: {
                code: err.killed ? 'timeout' : 'cli',
                diagnostic: err.stderr || err.stdout || err.message,
              },
            }),
          )
        }),
      report,
    )
    return false
  }
  let restart = await installFresh(profileDir, dir, file, install, control?.id)
  report({ phase: 'verify' })
  const root = realpathSync.native(dir)
  const actual = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  if (actual.name !== name || actual.version !== version)
    throw Error(
      '安装结果与目标版本不符，目标 v' +
        version +
        '，磁盘 ' +
        actual.name +
        ' v' +
        actual.version +
        '。',
    )
  if (commit && installedCommit(root) !== commit)
    throw Error(
      '安装结果与目标版本不符，开发版提交应为 ' +
        commit.slice(0, 8) +
        '，磁盘为 ' +
        (installedCommit(root)?.slice(0, 8) || '未知') +
        '。',
    )
  const required = targetV2
    ? ['index.mjs', 'cordis.patch.yml', 'lib/packages/app/index.js', 'dist/client.js']
    : ['src/host.js', 'client/client.js', 'cordis.patch.yml', 'assets/dafeiyu.jpg']
  const missing = required.filter((f) => {
    const file = lstatSync(join(root, f), { throwIfNoEntry: false })
    return !file?.isFile() || !file.size
  })
  if (missing.length) throw Error('安装包缺少必要文件或文件为空 ' + missing.join('、'))
  if (targetV2) report({ installedCommit: installedCommit(root) })
  // The checkout patch keeps dev.mjs mounted even after the profile package is replaced.
  if (process.env.AURABOT_SOURCE_PREVIEW === '1')
    return { restart: true, reason: '当前仍在加载本地源码，退出后用 pnpm start 启动已安装版本' }
  const canReload =
    typeof hmr?.runExclusive === 'function' && typeof hmr?.reconcileProfile === 'function'
  if (restart && (!canReload || (reason && reason !== 'no-hmr')))
    return { restart, ...(reason && { reason }) }
  report({ phase: 'reload' })
  try {
    const clients = targetV2 ? ctx.get('clientModules', false) : undefined
    if (canReload) {
      const result = await hmr.runExclusive(() => hmr.reconcileProfile(['aurabot']))
      const pending = result?.pending?.find((row) => row.url?.includes('/dsh-aurabot-qq/'))
      reason = result?.restartReason || pending?.reason || ''
      restart = !!reason || !!pending
    }
    if (!restart) await clients?.rebuilt?.(name)
    return { restart, ...(reason && { reason }) }
  } catch (error) {
    return { restart: true, reason: error.message || '热重载失败' }
  }
}

export { installFramework as rollbackV1 }
