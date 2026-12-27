import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import {
  appearanceCss,
  paletteCss,
  followsMode,
  schemeIds,
} from '../../../src/core/config/appearance-css.ts'
import { typographyCss } from '../../../src/core/config/typography.ts'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import type { ServerResponse } from 'node:http'
import { stripTypeScriptTypes } from 'node:module'

const source = new URL(import.meta.url).pathname.endsWith('.ts')
const accents = readFileSync(
  new URL(
    source ? '../../../src/core/config/appearance.css' : './web/appearance.css',
    import.meta.url,
  ),
  'utf8',
)
const feedStyles = readFileSync(new URL(
  source ? '../../../client/tabs/system/message-feed.css' : './web/message-feed.css', import.meta.url,
), 'utf8')
const playerStyles = readFileSync(new URL(
  source ? '../../../client/core/ui/media-player.css' : './web/media-player.css', import.meta.url,
), 'utf8')
const buttonHints = readFileSync(new URL(
  source ? '../../../client/core/ui/button-hints.css' : './web/button-hints.css', import.meta.url,
), 'utf8')
const adaptiveSchemes = schemeIds.filter(followsMode).join(' ')
const assets = new Map([
  ['/', ['index.html', 'text/html']],
  ['/index.html', ['index.html', 'text/html']],
  ['/chat.css', ['chat.css', 'text/css']],
  ['/chat.js', [source ? 'chat.ts' : 'chat.js', 'text/javascript']],
  [
    '/microphone-worklet.mjs',
    [source ? 'microphone-worklet.ts' : 'microphone-worklet.mjs', 'text/javascript'],
  ],
  ['/markdown-it.js', ['markdown-it.min.js', 'text/javascript']],
])

if (source) {
  assets.set('/client/core/ui/media-playback.ts', ['../../../../client/core/ui/media-playback.ts', 'text/javascript'])
  assets.set('/client/core/ui/button-hints.ts', ['../../../../client/core/ui/button-hints.ts', 'text/javascript'])
  for (const name of ['preview', 'feed-row', 'microphone', 'chat-view', 'chat-input', 'chat-message']) {
    assets.set('/' + name + '.ts', [name + '.ts', 'text/javascript'])
  }
}

export async function servePage(
  path: string,
  response: ServerResponse,
  themes: Record<string, { mode: string; colors: string }> = {},
) {
  const asset = assets.get(path)
  if (!asset) return false
  const [file, type] = asset
  const url =
    source && file === 'markdown-it.min.js'
      ? pathToFileURL(createRequire(import.meta.url).resolve('markdown-it/browser'))
      : new URL('./web/' + file, import.meta.url)
  const data = await readFile(url, 'utf8')
  response.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-cache' })
  if (file === 'index.html') response.end(data.replace('{{adaptiveSchemes}}', adaptiveSchemes))
  else if (file === 'chat.css')
    response.end(
      appearanceCss +
        accents +
        Object.entries(themes).map(paletteCss).join('\n') +
        feedStyles +
        playerStyles +
        buttonHints +
        data +
        typographyCss(':root'),
    )
  else response.end(file.endsWith('.ts') ? stripTypeScriptTypes(data) : data)
  return true
}
