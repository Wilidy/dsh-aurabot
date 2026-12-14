import './builtin-resolution.mjs'
import { registerHooks } from 'node:module'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

let installed = false

export function install() {
  if (installed) return
  installed = true
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        context.parentURL?.startsWith('file:') &&
        specifier.startsWith('.') &&
        specifier.endsWith('.js')
      ) {
        try {
          const url = new URL(specifier, context.parentURL)
          const tsUrl = new URL(url.href.slice(0, -'.js'.length) + '.ts')
          if (!existsSync(fileURLToPath(url)) && existsSync(fileURLToPath(tsUrl))) {
            return nextResolve(tsUrl.href, context)
          }
        } catch {}
      }
      return nextResolve(specifier, context)
    },
  })
}

install()
