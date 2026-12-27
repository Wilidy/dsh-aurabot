import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { build } from 'esbuild'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

async function bundleSandboxWeb(root, source, target) {
  const web = join(target, 'web')
  await mkdir(web, { recursive: true })
  await build({
    entryPoints: [join(source, 'web/chat.ts')],
    outfile: join(web, 'chat.js'),
    platform: 'browser',
    target: 'es2022',
    format: 'esm',
    bundle: true,
    charset: 'utf8',
    minifyWhitespace: true,
    legalComments: 'none',
  })
  await build({
    entryPoints: [join(source, 'web/microphone-worklet.ts')],
    outfile: join(web, 'microphone-worklet.mjs'),
    platform: 'browser',
    target: 'es2022',
    format: 'esm',
  })
  for (const file of ['index.html', 'chat.css']) {
    await copyFile(join(source, 'web', file), join(web, file))
  }
  await copyFile(join(root, 'client/core/ui/media-player.css'), join(web, 'media-player.css'))
  await copyFile(join(root, 'client/core/ui/button-hints.css'), join(web, 'button-hints.css'))
  await copyFile(join(root, 'client/tabs/system/message-feed.css'), join(web, 'message-feed.css'))
  await copyFile(join(root, 'src/core/config/appearance.css'), join(web, 'appearance.css'))
  const markdown = pathToFileURL(createRequire(import.meta.url).resolve('markdown-it/browser'))
  await copyFile(markdown, join(web, 'markdown-it.min.js'))
  await copyFile(new URL('./LICENSE', import.meta.resolve('markdown-it/package.json')), join(web, 'markdown-it.LICENSE'))
}

export async function bundleAdapters(root, output) {
  const silk = join(root, 'node_modules/silk-wasm')
  const alias = { 'silk-wasm': join(silk, 'lib/index.mjs') }
  for (const folder of [
    'qq/onebot-v11',
    'qq/qq-official',
    'satori',
    'telegram',
    'yunhu',
    'iirose',
    'bilibili',
    'sandbox',
  ]) {
    const source = join(root, 'packages', 'adapters', folder)
    const manifest = JSON.parse(await readFile(join(source, 'package.json'), 'utf8'))
    const target = join(output, manifest.name)
    await mkdir(target, { recursive: true })
    await build({
      entryPoints: [join(source, manifest.main)],
      alias,
      outfile: join(target, 'index.js'),
      bundle: true,
      platform: 'node',
      target: 'node22',
      format: 'esm',
      banner: {
        js: "import { createRequire as createAdapterRequire } from 'node:module'; const require = createAdapterRequire(import.meta.url);",
      },
      minifyWhitespace: true,
      legalComments: 'none',
    })
    await writeFile(
      join(target, 'package.json'),
      JSON.stringify({ ...manifest, main: './index.js' }, null, 2) + '\n',
    )
    await copyFile(join(root, 'LICENSE'), join(target, 'LICENSE'))
    if (['iirose', 'yunhu', 'bilibili'].includes(folder)) {
      await copyFile(
        folder === 'bilibili'
          ? join(root, 'packages/modules/bilibili/protocol/LICENSE.txt')
          : join(source, 'src/protocol/LICENSE.txt'),
        join(target, 'LICENSE.upstream.txt'),
      )
    }
    if (folder.startsWith('qq/'))
      await copyFile(join(silk, 'LICENSE'), join(target, 'LICENSE.silk-wasm.txt'))
    if (folder === 'qq/onebot-v11') {
      const loader = 'notrainmeow-media.mjs'
      await copyFile(join(source, 'src', loader), join(target, loader))
    }
    if (folder === 'qq/onebot-v11' || folder === 'qq/qq-official') {
      await copyFile(join(silk, 'lib/silk.wasm'), join(target, 'silk.wasm'))
      await build({
        entryPoints: [join(root, 'packages/adapters/qq/silk/codec.mjs')],
        alias,
        outfile: join(target, 'codec.mjs'),
        platform: 'node',
        format: 'esm',
        target: 'node22',
        bundle: true,
        legalComments: 'none',
      })
    }
    if (folder === 'sandbox') await bundleSandboxWeb(root, source, target)
  }
}
