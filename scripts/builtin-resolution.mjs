import { registerHooks } from 'node:module'

const modules = new URL('../packages/modules/', import.meta.url).href
const api = new URL('../src/core/module/public-api.ts', import.meta.url).href

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'aurabot' && context.parentURL?.startsWith(modules))
      return nextResolve(api, context)
    return nextResolve(specifier, context)
  },
})
