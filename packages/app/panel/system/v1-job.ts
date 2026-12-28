import { randomUUID } from 'node:crypto'

const categories = {
  card: '人格卡与参考图', extra: '人格补全', people: '人物档案', groups: '群印象',
  entries: '普通记忆', days: '聊天记录', reminders: '提醒', stickers: '表情包',
  imagegen: '历史画作', 'video-out': '视频', service: '服务配置', script: '本地脚本',
}

export function importCategories(include: string[]) {
  return [...new Set(include.map(key => categories[String(key).split(':')[0]]).filter(v => typeof v === 'string'))]
}

// 任务仅保留一份脱敏进度，不把 V1 内容、路径、脚本或密钥放到状态接口。
export class V1ImportJob {
  readonly id = randomUUID()
  running = true
  stage = '核对 V1 数据'
  issues: string[] = []
  summary = ''

  async step<T>(label: string, work: () => T | Promise<T>, fallback: T): Promise<T> {
    this.stage = label
    try {
      return await work()
    } catch (error) {
      const reason = ['请先登录目标账号再导入记忆', '请先启动内置记忆插件', '请启用图库插件', '目标人格未导入']
        .includes(error?.message) ? error.message : '请检查插件状态和文件权限后重试'
      this.issues.push(label + '未完整导入。' + reason + '。')
      return fallback
    }
  }

  finish(result) {
    const counts = [
      ['人格卡', result.cards], ['人格补全', result.supplemented], ['人物档案', result.people],
      ['群印象', result.groups], ['普通记忆', result.entries], ['聊天记录', result.messages],
      ['表情包', result.stickers], ['画作', result.paintings], ['视频', result.movies],
      ['提醒', result.queued], ['服务', result.services], ['脚本', result.scripts],
    ].filter(([, count]) => count).map(([name, count]) => name + ' ' + count)
    this.summary = counts.length ? '已导入 ' + counts.join('、') : '没有新增数据'
    if (result.backup) this.summary += '。已保存 V1 备份'
    if (result.invalid) this.issues.push('聊天记录有 ' + result.invalid + ' 行无效，已跳过。')
    if (result.overflow) this.issues.push(result.overflow + ' 份人格补全超长，完整内容已另存。')
    if (result.synced < result.people) this.issues.push('部分人物档案未生成卡片，请在人物墙重新生成。')
    if (result.skipped > 0) this.summary += '。跳过重复、冲突或未写入的项目 ' + result.skipped + ' 项'
    this.running = false
  }
}
