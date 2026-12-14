import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

type Driver = Pick<typeof import('puppeteer-core'), 'launch'>
let loading: Promise<Driver> | undefined

export async function bundleDriver(file: string) {
  await promisify(execFile)(
    process.execPath,
    [
      fileURLToPath(import.meta.resolve('esbuild-wasm/bin/esbuild')),
      fileURLToPath(import.meta.resolve('puppeteer-core')),
      '--bundle',
      '--platform=node',
      '--format=esm',
      '--target=node22',
      '--external:bufferutil',
      '--external:utf-8-validate',
      "--banner:js=import { createRequire as __nodeRequire } from 'node:module'; const require = __nodeRequire(import.meta.url);",
      '--outfile=' + file,
    ],
    {
      cwd: fileURLToPath(new URL('.', import.meta.url)),
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      timeout: 60000,
      windowsHide: true,
    },
  )
}

async function isolatedDriver(): Promise<Driver> {
  const dir = await mkdtemp(join(tmpdir(), 'aurabot-puppeteer-'))
  try {
    const file = join(dir, 'puppeteer.mjs')
    await bundleDriver(file)
    return await import(pathToFileURL(file).href)
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {})
  }
}

async function load(): Promise<Driver> {
  const packaged = new URL('./puppeteer.mjs', import.meta.url)
  if (existsSync(packaged)) return import(packaged.href)
  if (process.versions.electron) return isolatedDriver()
  try {
    return await import('puppeteer-core')
  } catch (error) {
    if (!/\bdebug_\d+\.default\)? is not a function/.test(String(error?.message))) throw error
    try {
      return await isolatedDriver()
    } catch (cause) {
      throw new Error('浏览器依赖 debug 加载冲突，独立驱动加载失败。请重新安装 AuraBot。', { cause })
    }
  }
}

export function browserDriver() {
  loading ??= load().catch((error) => {
    loading = undefined
    throw error
  })
  return loading
}
