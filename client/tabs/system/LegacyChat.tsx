import React from '../../core/ui/react.ts'
import { Btn, Card } from '../../core/ui/ui.ts'
import { instanceTab } from '../../core/nav-tabs.ts'

/** Keep existing canvas rows and bookmarks reachable without inventing a plugin for new users. */
export function legacyChatTabs(cfg, tree, route: string) {
  const rows = new Map<string, string>()
  if (cfg.modules?.chat && !cfg.modules.chat.baseDisabled) rows.set('group', '')
  for (const item of cfg.ext?.chat?.instances || []) {
    const instance = item.id || item.name
    if (instance) rows.set(instanceTab({ moduleId: 'chat', instance }), item.label || instance)
  }
  for (const item of tree?.instances || []) {
    if (item.moduleId !== 'chat') continue
    const key = instanceTab(item)
    rows.set(key, item.label || rows.get(key) || item.instance || '')
  }
  if (isLegacyChat(route) && !rows.has(route)) rows.set(route, '')
  return Array.from(rows, ([id, name]) => ({
    id, label: (name ? '聊天 · ' + name : '聊天') + '（无效配置）', navGroup: 'builtin',
  }))
}

export const isLegacyChat = (id: string) => id === 'group' || id === 'ext:chat' || id.startsWith('ext:chat@')

export function LegacyChat({ st, navTabs, go, onAddBot }) {
  const adapters = new Set(st.modules?.filter(m => m.kind === 'adapter').map(m => m.id))
  const targets = navTabs.filter(tab => tab.ext && adapters.has(tab.ext))
  return <Card title="未能在本地加载此插件">
    <p role="status" className="ab-note warn">这是一项无效配置。独立的聊天插件已移除，原有会话记录已保留。</p>
    <p className="ab-desc">请在对应适配器顶部的「对话与回复」中设置对话、回复触发、群聊接话和消息处理。</p>
    <div className="ab-flex">
      {targets.length ? targets.map(tab =>
        <Btn key={tab.id} onClick={() => go(tab.id, 'ab-adapter-chat')}>{tab.pageTitle || tab.label}</Btn>)
        : <Btn kind="primary" onClick={onAddBot}>添加机器人</Btn>}
    </div>
  </Card>
}
