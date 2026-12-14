import { existsSync } from 'node:fs'

const entry = new URL('./lib/packages/app/index.js', import.meta.url)
const app = existsSync(entry)
  ? await import(entry.href)
  : await import('./scripts/source-runtime.mjs').then((runtime) => runtime.loadSource())

export const { name, inject, apply } = app
