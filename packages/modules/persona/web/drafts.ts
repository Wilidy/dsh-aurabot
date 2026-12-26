import { DEFAULT_GROUP_POLICY } from '../../../../src/chat/policy/rules/group.ts'
import { parseImportedPersonaMarkdown } from '../../../../src/persona/frontmatter.ts'

const readFileAsText = (file) => {
  if (typeof file?.text === 'function') return file.text()
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('文件读取失败'))
    reader.readAsText(file)
  })
}

export async function importPersona(event, setImportError, toast) {
  const file = event?.target?.files?.[0]
  if (event?.target) event.target.value = ''
  if (!file) return
  let rawText = ''
  try {
    rawText = await readFileAsText(file)
  } catch (error) {
    const msg = '导入失败：' + (error?.message || '无法读取文件')
    setImportError(msg)
    toast(msg, 'err')
    return
  }
  const parsed = parseImportedPersonaMarkdown(file.name || '', rawText)
  if (!parsed.ok || 'error' in parsed) {
    const errMsg = 'error' in parsed ? parsed.error : '导入失败'
    setImportError(errMsg)
    toast(errMsg, 'err')
    return
  }
  return {
    id: parsed.id,
    name: parsed.name,
    description: parsed.description,
    tags: parsed.tags.join('，'),
    wakeWords: parsed.wakeWords.join('，'),
    interests: (parsed.interests || []).join('\n'),
    referenceImages: parsed.referenceImages || [],
    minRecentMessages: parsed.minRecentMessages ?? DEFAULT_GROUP_POLICY.minRecentMessages,
    activeWindowSec: parsed.activeWindowSec ?? DEFAULT_GROUP_POLICY.activeWindowSec,
    appearance: parsed.appearance ?? '',
    appearanceSource: 'manual',
    appearanceDirty: parsed.appearance !== undefined,
    body: parsed.body || '',
    supplement: '',
    isNew: true,
    importedFrom: file.name || 'Markdown',
    sourceHeader: parsed.sourceHeader,
  }
}

export function newPersona(id) {
  return {
    id,
    name: '新人格',
    description: '',
    tags: '',
    wakeWords: '',
    interests: '',
    minRecentMessages: DEFAULT_GROUP_POLICY.minRecentMessages,
    activeWindowSec: DEFAULT_GROUP_POLICY.activeWindowSec,
    appearance: '',
    appearanceSource: 'manual',
    appearanceDirty: false,
    body: '你是……\n\n【打字习惯】\n- 短句、口语，一次只说一两句。',
    supplement: '',
    isNew: true,
  }
}
