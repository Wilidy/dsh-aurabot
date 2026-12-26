import {
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  readFileSync,
  rmSync,
  copyFileSync,
  renameSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import {
  APPLIO_COMMIT,
  TORCH_INDEX,
  TORCH_CPU_INDEX,
  CN_PYPI,
  CN_TORCH,
  CN_PYTHON,
  shouldUseCnMirror,
  PREREQS,
  downloadWithMirror,
  fetchFile,
  dirSize,
  explainInstallError,
  INSTALL_STEPS,
  SEPARATOR_FILES,
  BUNDLED_SEP,
  SEPARATOR_LIST,
  pathsOf,
} from './env/install.ts'

export function createInstaller({
  P, signal, log, cfg, python, linux, probeEnv, platform, runInstallCommand, run, ctx,
}) {
  let install: Record<string, any> = { running: false, step: '', log: [], ok: null, message: '' }

  async function runInstall() {
    if (install.running) return { ok: false, message: '已经在装了' }
    let p = P()
    install = {
      running: true,
      step: '',
      stepIndex: -1,
      steps: INSTALL_STEPS,
      stepHint: '',
      stepAt: 0,
      startedAt: Date.now(),
      progress: null,
      log: [],
      ok: null,
      message: '',
    }
    const note = (s) => {
      install.log.push(s)
      if (install.log.length > 200) install.log.shift()
    }
    const step = async (name, hint, fn) => {
      signal.throwIfAborted()
      Object.assign(install, {
        step: name,
        stepIndex: INSTALL_STEPS.indexOf(name),
        stepHint: hint,
        stepAt: Date.now(),
        progress: null,
      })
      note('▶ ' + name)
      log.info('翻唱安装：' + name)
      await fn()
    }

    const cacheDir = join(p.root, 'uv-cache')
    const cn = await shouldUseCnMirror(cfg().pypiMirror)
    if (cn)
      note(cfg().pypiMirror === 'cn' ? '用国内镜像下载' : '官方源连得慢，自动改用国内镜像下载')
    const uvEnv = {
      UV_CACHE_DIR: cacheDir,
      UV_HTTP_TIMEOUT: '300',
      UV_HTTP_RETRIES: '6',
      UV_PYTHON_INSTALL_DIR: join(p.root, 'python'),
      ...(cn ? { UV_PYTHON_INSTALL_MIRROR: CN_PYTHON } : {}),
    }
    const mirror = cn ? ['--default-index', CN_PYPI] : []
    let uv = 'uv'
    try {
      mkdirSync(p.root, { recursive: true })
      mkdirSync(p.models, { recursive: true })
      await step(
        '创建 Python 环境',
        '第一次要下载 Python 3.12（约 30 MB）和安装工具，一般 1~3 分钟',
        async () => {
          uv = await python().ensureUv({ executable: join(p.bin, linux ? 'uv' : 'uv.exe'), signal })
          if (probeEnv(p).python) return note('  已经有了，跳过')
          if (linux) p = { ...p, ...pathsOf(p.root, { platform, allowLegacy: false }) }
          const stop = watchDownload(join(p.root, 'python'))
          try {
            await python().prepare(join(p.root, 'env'), { version: '3.12', uv, env: uvEnv, signal })
          } finally {
            stop()
          }
        },
      )
      await step('下载 Applio（RVC 推理引擎）', '要下载几十 MB，一般 1~3 分钟', async () => {
        if (existsSync(join(p.applio, 'core.py'))) return note('  已经有了，跳过')

        const zip = join(p.root, 'downloads', 'applio.zip')
        const tmp = join(p.root, 'downloads', 'applio-src')
        const urls = [
          `https://github.com/IAHispano/Applio/archive/${APPLIO_COMMIT}.zip`,
          `https://codeload.github.com/IAHispano/Applio/zip/${APPLIO_COMMIT}`,
        ]
        const downloadApplio = async () => {
          try {
            if (
              existsSync(zip) &&
              (!statSync(zip).size || readFileSync(zip).subarray(0, 2).toString() !== 'PK')
            )
              rmSync(zip, { force: true })
          } catch {
            try {
              rmSync(zip, { force: true })
            } catch {}
          }
          try {
            await fetchFile(
              p.python,
              zip,
              urls,
              note,
              log,
              (done, total) => {
                install.progress = { kind: 'file', name: 'Applio', done, total }
              },
              undefined,
              '',
              signal,
            )
          } catch (error) {
            if (linux || signal.aborted) throw error
            note('  换个方式再下一次')
            await fetchWithProgress(urls[0], zip)
          }
        }
        await downloadApplio()
        rmSync(tmp, { recursive: true, force: true })
        try {
          await expandZip(p.python, zip, tmp)
        } catch (error) {
          signal.throwIfAborted()

          rmSync(tmp, { recursive: true, force: true })
          rmSync(zip, { force: true })
          note('  压缩包不完整，已清理并重新下载')
          await downloadApplio()
          await expandZip(p.python, zip, tmp)
        }
        const inner = readdirSync(tmp).find((n) => existsSync(join(tmp, n, 'core.py')))
        if (!inner) throw new Error('下载的 Applio 压缩包不完整')
        rmSync(p.applio, { recursive: true, force: true })
        renameSync(join(tmp, inner), p.applio)
        rmSync(join(p.root, 'downloads'), { recursive: true, force: true })
      })
      await step(
        '安装 PyTorch、RVC 和人声分离（最大的一步）',
        '要下载约 3~4 GB，看网速一般 10~40 分钟；下面的「已下载」在涨就说明没卡住',
        async () => {
          const stop = watchDownload(cacheDir)
          try {
            const separator = linux ? 'audio-separator[cpu]' : 'audio-separator[gpu]'
            const torch = linux
              ? ['--extra-index-url', TORCH_CPU_INDEX]
              : cn
                ? ['--find-links', CN_TORCH]
                : ['--extra-index-url', TORCH_INDEX]
            await runInstallCommand(
              uv,
              [
                'pip',
                'install',
                '--python',
                p.python,
                '-r',
                join(p.applio, 'requirements-engine.txt'),
                separator,
                ...mirror,
                ...torch,
                '--index-strategy',
                'unsafe-best-match',
              ],
              { log, onLine: note, env: uvEnv, timeoutMs: 120 * 60_000 },
            )
          } finally {
            stop()
          }
        },
      )
      await step(
        '下载 RVC 需要的预训练文件（音高、音色特征）',
        '约 560 MB，看网速几分钟',
        async () => {
          for (const [rel, dest, sha] of PREREQS) {
            await downloadWithMirror(
              p.python,
              rel,
              join(p.applio, dest),
              note,
              log,
              (done, total) => {
                install.progress = { kind: 'file', name: rel.split('/').pop(), done, total }
              },
              sha,
              signal,
            )
          }
        },
      )
      await step(
        '下载人声分离模型',
        '约 640 MB，看网速几分钟；下好以后第一次点歌就不用再等',
        async () => {
          mkdirSync(p.separatorModels, { recursive: true })
          for (const n of readdirSync(BUNDLED_SEP))
            if (!existsSync(join(p.separatorModels, n)))
              copyFileSync(join(BUNDLED_SEP, n), join(p.separatorModels, n))
          const files: Array<[string, string[], string?]> = [
            ...(SEPARATOR_FILES[cfg().separatorModel] || []),
            SEPARATOR_LIST,
          ]
          for (const [name, urls, sha] of files) {
            await fetchFile(
              p.python,
              join(p.separatorModels, name),
              urls,
              note,
              log,
              (done, total) => {
                install.progress = { kind: 'file', name, done, total }
              },
              name,
              sha || '',
              signal,
            )
          }
        },
      )

      try {
        rmSync(cacheDir, { recursive: true, force: true })
      } catch (error) {}
      install = {
        ...install,
        running: false,
        ok: true,
        step: '',
        progress: null,
        message: `装好了，用时 ${Math.round((Date.now() - install.startedAt) / 60000)} 分钟`,
      }
      log.info('翻唱环境装好了')
    } catch (error) {
      install = {
        ...install,
        running: false,
        ok: false,
        progress: null,
        message: `「${install.step}」这步失败了：${explainInstallError(error.message)}`,
        error: String(error.message).slice(0, 2000),
      }
      log.warn('翻唱安装失败：', install.message)
    }
    probeEnv(p, true)
    return { ok: install.ok, message: install.message }
  }

  async function fetchWithProgress(url, dest, timeoutSec = 600) {
    mkdirSync(dirname(dest), { recursive: true })
    rmSync(dest, { force: true })
    const stop = watchDownload(dirname(dest))
    try {
      await run(
        'powershell.exe',
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          "$ProgressPreference='SilentlyContinue'; [Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; Invoke-WebRequest -Uri $env:AB_URL -OutFile $env:AB_OUT -UseBasicParsing -TimeoutSec $env:AB_TIMEOUT",
        ],
        {
          log,
          env: { AB_URL: url, AB_OUT: dest, AB_TIMEOUT: String(timeoutSec) },
          timeoutMs: (timeoutSec + 60) * 1000,
        },
      )
    } finally {
      stop()
    }
    if (!existsSync(dest) || !statSync(dest).size) throw new Error('下载失败：' + url)
  }

  async function expandZip(python, zip, dir) {
    mkdirSync(dir, { recursive: true })
    await runInstallCommand(python, ['-m', 'zipfile', '-e', zip, dir], {
      log,
      timeoutMs: 10 * 60_000,
    })
  }

  function watchDownload(dir) {
    signal.throwIfAborted()
    let last = { at: Date.now(), bytes: dirSize(dir) }
    const base = last.bytes

    const cancel = ctx.setInterval(() => {
      const bytes = dirSize(dir)
      const now = Date.now()
      const speed = Math.max(0, (bytes - last.bytes) / ((now - last.at) / 1000))
      install.progress = { kind: 'download', done: bytes - base, speed }
      last = { at: now, bytes }
    }, 4000, '翻唱下载进度')
    const stop = () => {
      cancel()
      signal.removeEventListener('abort', stop)
    }
    signal.addEventListener('abort', stop, { once: true })
    return stop
  }

  return { runInstall, status: () => install }
}
