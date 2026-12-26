import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { storageRoot } from '../src/core/store/version-root.ts'
import { acquireInstance } from '../src/core/runtime/instance.ts'
import { directory, parse } from '../src/core/config/state/disk.ts'
import { loadTree } from '../src/core/config/canvas/storage.ts'
import { checkBindings, UUID } from '../src/core/config/canvas/tree.ts'

const root = storageRoot()
const [command, id, ...extra] = process.argv.slice(2)
const clean = text => String(text).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' ')

function inspect() {
  const dir = directory(root, 'config')
  console.log('配置目录', dir)
  const tree = loadTree(dir)
  if (!tree) throw Error('没有 Canvas 配置，请核对 AURABOT_DATA_DIR 或 DSH_HOME。')
  const bindings = tree.instances.map(({ id, moduleId, instance }) =>
    ({ uuid: id, id: moduleId, instance }))
  const { children, packages, active } = checkBindings(tree, bindings)
  let errors = 0
  function problem(message, path) {
    ++errors
    console.error(message, path)
  }
  const pending = join(dir, '.pending.json')
  if (existsSync(pending)) problem('存在待恢复的配置事务', pending)
  const folder = directory(dir, 'instances')
  const known = new Set(tree.instances.map(item => item.id))
  if (existsSync(folder)) {
    for (const name of readdirSync(folder)) {
      if (!UUID.test(name) || known.has(name)) continue
      const path = join(directory(folder, name), 'config.json')
      if (existsSync(path)) problem('实例缺少描述文件', path)
    }
  }
  function checkFile(path) {
    try {
      const data = parse(path)
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error()
    } catch {
      problem('配置文件损坏或缺失', path)
    }
  }
  const global = join(dir, 'global.json')
  if (existsSync(global)) checkFile(global)
  const stack = [[tree.groups.find(group => group.id === tree.rootId), '']]
  while (stack.length) {
    const [row, parent] = stack.pop()
    const state = row.enabled === false ? '关闭' : !active.has(row.id) ? '暂停' :
      row.enabled ? '开启' : '默认'
    if ('parentId' in row) {
      const path = parent + clean(row.label)
      console.log(state, row.id, path, join(dir, 'groups', row.id + '.json'))
      for (const child of [...children.get(row.id)].reverse()) stack.push([child, path + ' / '])
    } else {
      const path = directory(folder, row.id)
      console.log(state, row.id, parent + clean(row.label || row.instance || row.moduleId),
        packages.get(row.packageId), join(path, 'instance.json'))
      checkFile(join(path, 'config.json'))
    }
  }
  console.log('实例数', tree.instances.length, '错误数', errors)
  return { tree, errors }
}

async function disable(target) {
  if (!UUID.test(target || '')) throw Error('请指定完整 UUID。')
  const { tree } = inspect()
  if (existsSync(join(root, 'config', '.pending.json'))) throw Error('请先恢复未完成的事务。')
  if (!tree.instances.some(row => row.id === target)) throw Error('未找到插件实例。')
  const { canvasTree } = await import('../src/core/config/state/files.ts')
  canvasTree({ type: 'disable', id: target }, tree.revision)
  console.log('已停用', target)
}

async function safe() {
  console.log('安全模式，仅提供离线维护。手工修复后输入 check 复查，disable <UUID> 停用实例，exit 退出。')
  function report(error) {
    process.exitCode = 1
    console.error(clean(error instanceof SyntaxError ? 'JSON 解析失败，请检查配置文件。' : error.message))
  }
  const check = () => {
    try { process.exitCode = inspect().errors ? 1 : 0 } catch (error) { report(error) }
  }
  check()
  const input = createInterface({ input: process.stdin, crlfDelay: Infinity })
  try {
    for await (const line of input) {
      const [action, target, ...rest] = line.trim().split(/\s+/)
      if (action === 'exit') break
      if (action === 'check') check()
      else if (action === 'disable' && !rest.length) {
        try { await disable(target); check() } catch (error) { report(error) }
      } else console.log('可用命令 check、disable <UUID>、exit')
    }
  } finally {
    input.close()
  }
}

try {
  if (extra.length || !['safe', 'doctor', 'disable'].includes(command) ||
      (command === 'disable' ? !UUID.test(id || '') : id !== undefined))
    throw Error('用法 doctor | disable <UUID> | safe')
  if (command === 'doctor') process.exitCode = inspect().errors ? 1 : 0
  else {
    const release = acquireInstance()
    try {
      if (command === 'disable') await disable(id)
      else await safe()
    } finally { release() }
  }
} catch (error) {
  console.error(clean(error instanceof SyntaxError ? 'JSON 解析失败，请检查配置文件。' : error.message))
  process.exitCode = 1
}
