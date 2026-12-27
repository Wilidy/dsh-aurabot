import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { isBuiltinPluginId, pluginPackage } from '../store/plugin-package.ts'
import { repositories, developmentPlugins } from './dev-repositories.ts'
import { ID_RE, idDir, scanUser } from './loader.ts'

export function createPlugin(id: string, displayName: string) {
  return scaffold(id, displayName)
}

export function createRepositoryPlugin(
  root: string,
  slug: string,
  name: string,
  displayName: string,
  panel: boolean,
) {
  const repo = repositories(root).find((item) => item.slug === slug)
  if (!repo) return { ok: false, message: '未找到插件仓库，请先运行 pnpm clone' }
  if (!/^[a-z0-9][a-z0-9-]{0,38}$/.test(name))
    return { ok: false, message: '插件名限 1 到 39 个小写英文字母、数字或短横线，不能以短横线开头' }
  if ([...displayName].length > 40) return { ok: false, message: '显示名称不能超过 40 个字符' }
  const id = repo.owner + '/' + name
  if (
    isBuiltinPluginId(name) ||
    [...scanUser(), ...developmentPlugins(root)].some((u) => u.id === id)
  )
    return { ok: false, message: '插件名与内置或已安装插件重复，请换一个名字' }
  return scaffold(id, displayName, { root, dir: join(repo.modules, name), panel })
}

function scaffold(
  id: string,
  displayName: string,
  project?: { root: string; dir: string; panel: boolean },
) {
  if (id.startsWith('@')) id = id.slice(1)
  if (!ID_RE.test(id))
    return { ok: false, message: '请输入小写插件名，例如 weather 或 team/weather' }
  const dir = project?.dir ?? idDir(id)
  if (existsSync(dir)) return { ok: false, message: '插件目录已存在' }
  const name = id.split('/').at(-1)
  const title = String(displayName || name)
  const parent = dirname(dir)
  mkdirSync(parent, { recursive: true })
  const stage = mkdtempSync(join(parent, '.new-'))
  try {
    const manifest = {
      name: pluginPackage(id),
      version: '0.1.0',
      type: 'module',
      main: project ? 'lib/index.js' : './index.ts',
      ...(project && {
        private: true,
        scripts: {
          check: 'tsc -p tsconfig.json --noEmit' + (project.panel ? ' && tsc -p client' : ''),
          build:
            'esbuild src/index.ts --bundle --platform=node --target=node22 --format=esm --packages=external --external:aurabot --outfile=lib/index.js' +
            (project.panel ? ' && node build.mjs' : ''),
        },
      }),
      ...(project && {
        devDependencies: {
          typescript: '^7.1.2',
          '@types/node': '^26.6.12',
          esbuild: '^0.28.2',
          ...(project.panel && { '@types/react': '^19.3.4' }),
        },
      }),
      aurabot: {
        api: 3,
        ...(project && { category: 'tool', minPluginVersion: '2.0.0-beta.26' }),
        ...(project?.panel && { panel: './dist/panel.js' }),
        displayName: title,
        platforms: ['*'],
        capabilities: [],
        reloadOnConfig: true,
      },
    }
    writeFileSync(join(stage, 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
    const template = readFileSync(new URL('./templates/plugin.ts.tpl', import.meta.url), 'utf8')
    const values = { DISPLAY_NAME: project ? name : title, COMMAND: name }
    const entry = template.replace(/\{\{(DISPLAY_NAME|COMMAND)\}\}/g, (_, key) =>
      JSON.stringify(values[key]),
    )
    const source = project ? 'src/index.ts' : 'index.ts'
    if (project) {
      mkdirSync(join(stage, 'src'))
      const sdk = relative(
        dir,
        join(dirname(project.root), 'packages/sdk/aurabot.d.ts'),
      ).replaceAll('\\', '/')
      const tsconfig = {
        compilerOptions: {
          target: 'ES2022',
          module: 'NodeNext',
          types: ['node'],
          noEmit: true,
          allowImportingTsExtensions: true,
          skipLibCheck: true,
          strict: true,
          paths: { aurabot: [sdk] },
        },
        include: ['src/**/*.ts'],
      }
      writeFileSync(join(stage, 'tsconfig.json'), JSON.stringify(tsconfig, null, 2) + '\n')
      if (project.panel) createPanel(stage, title)
    }
    writeFileSync(join(stage, source), entry)
    renameSync(stage, dir)
    return {
      ok: true,
      dir,
      file: join(dir, source),
      panel: project?.panel ? join(dir, 'client/Panel.tsx') : undefined,
      message: '已创建 TypeScript 插件',
    }
  } finally {
    if (existsSync(stage)) rmSync(stage, { recursive: true, force: true })
  }
}

function createPanel(stage: string, title: string) {
  mkdirSync(join(stage, 'client'))
  writeFileSync(join(stage, 'client/client.ts'), "export { default, Setup } from './Panel'\n")
  writeFileSync(join(stage, 'host-react.js'), 'export default React\n')
  writeFileSync(
    join(stage, 'client/Panel.tsx'),
    `import React from 'react'

interface Props {
  running: boolean
  draftSettings: { greeting?: string }
}

export function Setup({ draftSettings }: Props) {
  return <p>问候语预览：{draftSettings.greeting || '请先填写问候语'}</p>
}

export default function Panel({ draftSettings }: Props) {
  return (
    <section className="ab-card">
      <h3>{${JSON.stringify(title)}}</h3>
      <p>{draftSettings.greeting}</p>
    </section>
  )
}
`,
  )
  writeFileSync(
    join(stage, 'build.mjs'),
    `import { build } from 'esbuild'

await build({
  entryPoints: ['client/client.ts'],
  outfile: 'dist/panel.js',
  bundle: true,
  alias: { react: './host-react.js' },
  format: 'iife',
  globalName: 'AuraPanel',
  footer: { js: 'return AuraPanel.Setup ? AuraPanel : AuraPanel.default;' },
  loader: { '.css': 'text' },
  platform: 'browser',
  target: 'es2022',
  charset: 'utf8',
})
`,
  )
  writeFileSync(
    join(stage, 'client/tsconfig.json'),
    JSON.stringify(
      {
        compilerOptions: {
          target: 'ES2022',
          module: 'ESNext',
          moduleResolution: 'Bundler',
          jsx: 'react',
          strict: true,
          skipLibCheck: true,
          noEmit: true,
          types: ['react'],
        },
        include: ['**/*.tsx', '**/*.ts'],
      },
      null,
      2,
    ) + '\n',
  )
}
