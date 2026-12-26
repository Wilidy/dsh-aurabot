import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT as packageRoot } from '../../src/core/support/util/root.ts'

export const ROOT = packageRoot
export const PKG = (() => {
  try {
    return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
  } catch (error) {
    return { version: '?' }
  }
})()
export const VERSION = PKG.version
export const STARTED_AT = Date.now()
export const PREFIX = '/aurabot/api'
