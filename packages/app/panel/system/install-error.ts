import { redact } from '../../../../src/core/support/log/redact.ts'

const advice = {
  'pnpm-missing': '未找到 pnpm，请检查 DSH 的包管理器设置。',
  timeout: '安装依赖超时，请检查 DSH 的 npm 源和代理后重试。',
  network: '依赖下载失败，请检查 DSH 的 npm 源和代理后重试。',
  'disk-full': '磁盘空间不足，请清理 DSH 所在磁盘后重试。',
  permission: '目录不可写或文件被占用，请关闭重复运行的 DSH 实例并检查配置档目录权限。',
  'build-blocked': '依赖构建被阻止，请在 DSH 插件管理中检查待审批的构建脚本。',
  integrity: '依赖完整性校验失败，请检查软件源并重新安装。',
  'not-found': '软件源未找到所需依赖，请检查 DSH 的 npm 源。',
  'no-matching-version': '软件源缺少所需版本，请检查 DSH 的 npm 源或选择其他版本。',
  'incompatible-version': '当前 DSH 与所选版本不兼容，请升级 DSH 或选择兼容版本。',
  'unexpected-package': '安装后的包名或版本与所选版本不符，请检查 DSH 安装日志。',
  'already-installed': '当前 DSH 已安装该插件，请在 DSH 插件管理中检查版本。',
}

export function installError(result) {
  const run = result?.packageResult
  const code = result?.error?.code || result?.application || 'unknown'
  const diagnostic = [result?.error?.diagnostic, run?.output, result?.error?.message]
    .filter((s) => typeof s === 'string')
    .join('\n')
    .replace(/\x1b\[[0-9;]*m/g, '')
  const lines = diagnostic
    .split(/[\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean)
  const detail =
    lines.find((s) =>
      /ERR_PNPM_|\bE(?:PERM|BUSY|ACCES|NOSPC|CONNRESET|TIMEDOUT|NOTFOUND)\b/i.test(s),
    ) ||
    lines.find((s) => /error|failed|失败/i.test(s)) ||
    lines.at(-1) ||
    ''
  const kind = run?.timedOut
    ? 'timeout'
    : /\b(?:EPERM|EBUSY|EACCES)\b/.test(detail)
      ? 'permission'
      : /\bENOSPC\b/.test(detail)
        ? 'disk-full'
        : /\b(?:ETIMEDOUT|ENOTFOUND|ECONNRESET|EAI_AGAIN)\b/.test(detail)
          ? 'network'
          : run?.kind
  const hint = advice[kind] || advice[code] || '请在 DSH 插件管理中查看本次安装日志。'
  const safe = (s) =>
    redact(s)
      .replace(/(https?:\/\/)[^\s/]+@/gi, '$1***@')
      .replace(/(https?:\/\/[^\s?#]+)[?#]\S+/g, '$1')
      .slice(0, 360)
  return [
    'DSH 安装失败（' + safe(code) + '）。' + hint,
    safe(detail),
    run?.logPath && '安装日志 ' + safe(run.logPath),
  ]
    .filter(Boolean)
    .join('\n')
}
