const RE_HOST_CONFIG =
  /host\.json|profiles?[/\\]|plugin[-.]?config|settings\.json|config\.(json|ya?ml|toml)\b/i
const RE_SOURCE_CODE =
  /(^|[/\\])src[/\\]|node_modules[/\\]|package\.json\b|\.js\b.*源码|源码|源代码/i
const RE_CREDENTIAL =
  /凭据|登录态|cookie|token|secret|apikey|api[_-]?key|password|passwd|session[-_]?file|credential/i
const RE_DELETE_CHAT_MEMORY =
  /(聊天流水|聊天记录|对话记录|记忆原始|memory[/\\]|chats?[/\\]|messages?\.json|history\.json|流水)/i
const RE_SHELL =
  /powershell|pwsh\b|\bbash\b|cmd\.exe|命令行|终端|shell 脚本|shell脚本|执行命令|运行命令|\bexec\s*\(|\bspawn\s*\(/i
const RE_DELETE_VERB = /(删除|删掉|清空|清除|抹掉|移除|挪走|清掉|delete|remove|purge|wipe|mv)/i
const RE_WRITE_VERB =
  /(修改|改|写入|写|覆盖|编辑|外传|上传|导出|挪动|移动|edit|write|modify|overwrite|export|exfiltrate|move)/i

export function isForbidden(step) {
  const blob = [step?.kind, step?.action, step?.desc, step?.target, step?.path, step?.tool]
    .filter(Boolean)
    .join(' | ')
  if (RE_SHELL.test(blob))
    return { forbidden: true, why: '硬禁区：任意 shell 不在行动单的表达空间' }
  if (RE_HOST_CONFIG.test(blob) && (RE_WRITE_VERB.test(blob) || RE_DELETE_VERB.test(blob))) {
    return { forbidden: true, why: '硬禁区：不许改宿主/插件配置' }
  }
  if (RE_SOURCE_CODE.test(blob) && (RE_WRITE_VERB.test(blob) || RE_DELETE_VERB.test(blob))) {
    return { forbidden: true, why: '硬禁区：不许改框架/插件源码' }
  }
  if (RE_CREDENTIAL.test(blob)) return { forbidden: true, why: '硬禁区：不许读写/外传凭据与登录态' }
  if (RE_DELETE_CHAT_MEMORY.test(blob) && RE_DELETE_VERB.test(blob)) {
    return { forbidden: true, why: '硬禁区：不许删聊天流水与记忆原始数据' }
  }
  return { forbidden: false, why: '' }
}

export function ticketError(ticket) {
  if (!ticket || typeof ticket !== 'object') return '行动单不是对象'
  if (!ticket.id) return '行动单缺 id'
  if (!Array.isArray(ticket.steps) || ticket.steps.length === 0) return '行动单没有步骤'
  return ''
}
