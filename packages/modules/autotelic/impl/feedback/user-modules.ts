import { mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { readJson, writeJson } from '../../../../../src/core/store/index.ts'
import { ID_RE } from './skill-files.ts'

const MAX_CODE = 256 * 1024

export function createSkills(dir) {
  const fileOf = (id) => join(dir, 'skills', id, 'manifest.json')

  function save({ id, title = '', script }) {
    const key = String(id || '').trim()
    if (!ID_RE.test(key))
      return { ok: false, why: `技能 id「${key}」不对：小写字母开头，小写字母/数字/-，2~40 字` }
    if (typeof script !== 'string' || !script.trim()) return { ok: false, why: '脚本是空的' }
    if (script.length > MAX_CODE) return { ok: false, why: '脚本太大（>256KB）' }
    const prev = readJson(fileOf(key), null)
    const manifest = {
      id: key,
      title: String(title || prev?.title || key).slice(0, 80),
      script,
      status: 'candidate',
      streak: { ok: 0, fail: 0 },
      runs: (prev?.runs || []).slice(-40),
      createdAt: prev?.createdAt || Date.now(),
      updatedAt: Date.now(),
    }
    try {
      mkdirSync(join(dir, 'skills', key), { recursive: true })
      writeJson(fileOf(key), manifest)
    } catch (error) {
      return { ok: false, why: `写不了：${error?.message || error}` }
    }
    return { ok: true, manifest }
  }

  function get(id) {
    return readJson(fileOf(String(id || '').trim()), null)
  }

  function recordRun(id, ok) {
    const key = String(id || '').trim()
    const m = get(key)
    if (!m) return { status: 'missing', changed: false, why: '没有这个技能' }
    m.runs = [...(m.runs || []), { at: Date.now(), ok: Boolean(ok) }].slice(-40)
    m.streak = m.streak || { ok: 0, fail: 0 }
    if (ok) {
      m.streak.ok += 1
      m.streak.fail = 0
      if (m.status === 'retired') m.status = 'candidate'
      if (m.streak.ok >= 2 && m.status === 'candidate') {
        m.status = 'learned'
        m.why = `连续复现 ${m.streak.ok} 次成功，算学会了`
      }
    } else {
      m.streak.fail += 1
      m.streak.ok = 0
      if (m.status === 'learned' && m.streak.fail >= 3) {
        m.status = 'candidate'
        m.why = '连续失败 3 次，降回候选'
      } else if (m.status === 'candidate' && m.streak.fail >= 3) {
        m.status = 'retired'
        m.why = '连续失败 3 次，退役（想重学就重新保存）'
      }
    }
    m.updatedAt = Date.now()
    try {
      writeJson(fileOf(key), m)
    } catch (error) {
      return { status: m.status, changed: false, why: error?.message }
    }
    return { status: m.status, changed: true, why: m.why }
  }

  function list() {
    const out = []
    try {
      for (const d of readdirSync(join(dir, 'skills'))) {
        const m = get(d)
        if (m)
          out.push({
            id: m.id,
            title: m.title,
            status: m.status,
            streak: m.streak,
            runs: (m.runs || []).length,
            updatedAt: m.updatedAt,
          })
      }
    } catch {}
    return out.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
  }

  return { save, get, recordRun, list }
}

const NAMED_APPLY_RE =
  /\bexport\s+(?:async\s+)?function\s+apply\b|\bexport\s+(?:const|let|var)\s+apply\b|\bexport\s*\{[^}]*\bapply\b[^}]*\}/

export function writeUserModule({ dir, id, code }) {
  const key = String(id || '').trim()
  if (!ID_RE.test(key))
    return { ok: false, why: `模块 id「${key}」不对：小写字母开头，小写字母/数字/-，2~40 字` }
  if (typeof code !== 'string' || !NAMED_APPLY_RE.test(code)) {
    return {
      ok: false,
      why: '单文件脚本必须使用 ESM 具名导出 apply(ctx, config)（例如 `export function apply(ctx, config) { ... }`）',
    }
  }
  if (code.length > MAX_CODE) return { ok: false, why: '模块太大（>256KB）' }
  if (/from\s+['"](\.\.\/)+/.test(code))
    return { ok: false, why: '不许 import 用户模块目录外面的东西（写不到框架，src/ 对她锁死）' }
  const file = join(dir, `${key}.js`)
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, code, 'utf8')
  } catch (error) {
    return { ok: false, why: `写不了：${error?.message || error}` }
  }
  return {
    ok: true,
    file,

    note: '几秒后自动热加载；同名内置被替换时写坏了会回退内置，全新 id 写坏了只是这个模块不可用（面板「已安装」看报错）',
  }
}
