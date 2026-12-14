import React, { useEffect, useState } from '../../core/ui/react.ts'
import {
  NAV_ARCHIVE_EVENT,
  NAV_ORDER_EVENT,
  SETTINGS_GROUP_NAMES,
  appendToBottom,
  ordered,
  readArchived,
  readKeptVisible,
  readOrder,
  writeArchived,
  writeOrder,
} from '../../core/nav-order.ts'
import { automaticArchive, pagePlugin, settingsGroupOfTab } from '../../core/Navigation.tsx'
import { navIcon } from '../../core/ui/icons.ts'
import { confirmAction } from '../../core/ui/dialog.ts'
import { Btn, Card } from '../../core/ui/ui.ts'

const UNARCHIVE_ICON =
  'M3.5 4h17a.5.5 0 0 1 .5.5v3H3v-3a.5.5 0 0 1 .5-.5zM4.5 7.5h15l-1 11.5a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19L4.5 7.5zM12 16v-5M9.5 13.5 12 11l2.5 2.5'

const WORKBENCH_IDS = new Set([
  'overview',
  'global',
  'archive',
  'page:/sandbox',
  'database',
  'logs',
  'appearance',
  'about',
])

export function ArchiveBox({ navTabs = [], st, go, markTab, toast }: any) {
  const [archived, setArchived] = useState(readArchived)
  const [kept, setKept] = useState(readKeptVisible)
  const mods = st?.modules || []
  const automatic = new Set(automaticArchive(navTabs, mods, kept))
  const [order, setOrder] = useState(readOrder)
  const [folded, setFolded] = useState(() => [] as string[])

  useEffect(() => {
    const onArchive = () => {
      setArchived(readArchived())
      setKept(readKeptVisible())
    }
    const onOrder = () => setOrder(readOrder())
    window.addEventListener(NAV_ARCHIVE_EVENT, onArchive)
    window.addEventListener(NAV_ORDER_EVENT, onOrder)
    return () => {
      window.removeEventListener(NAV_ARCHIVE_EVENT, onArchive)
      window.removeEventListener(NAV_ORDER_EVENT, onOrder)
    }
  }, [])

  const archivedSet = new Set([...archived, ...automatic])
  const disabled: string[] = []
  const byId = new Map<string, any>(navTabs.map((t) => [t.id, t] as const))
  const defaults: Record<string, string[]> = {}
  for (const group of SETTINGS_GROUP_NAMES) defaults[group] = []
  for (const tab of navTabs) {
    if (WORKBENCH_IDS.has(tab.id) || tab.page) continue
    const group = settingsGroupOfTab(tab)
    defaults[group]?.push(tab.id)
    const mod = mods.find((m) => m.id === (tab.ext || pagePlugin(tab.id)))
    if (!tab.instance && mod?.enabled === false && !archivedSet.has(tab.id)) disabled.push(tab.id)
  }

  const grouped = SETTINGS_GROUP_NAMES.map((group) => ({
    group,
    ids: ordered(order, group, defaults[group]).filter((id) => archivedSet.has(id) && byId.has(id)),
  })).filter((entry) => entry.ids.length > 0)

  const total = grouped.reduce((sum, entry) => sum + entry.ids.length, 0)

  const unarchive = (group: string, id: string) => {
    const nextArchived = archived.filter((item) => item !== id)
    setArchived(nextArchived)
    writeArchived(nextArchived, [id])
    const nextOrder = appendToBottom(readOrder(), group, id, defaults[group] || [])
    setOrder(nextOrder)
    writeOrder(nextOrder)
    const label = byId.get(id)?.navLabel || byId.get(id)?.label || id
    toast?.(`已将「${label}」移回「${group}」分组底部`, 'ok')
  }

  const unarchiveAll = async () => {
    if (!total) return
    const confirmed = await confirmAction(
      `确定将收纳箱中的全部 ${total} 个插件入口移回各自原分组的底部吗？`,
    )
    if (!confirmed) return
    let nextOrder = readOrder()
    for (const { group, ids } of grouped) {
      for (const id of ids) {
        nextOrder = appendToBottom(nextOrder, group, id, defaults[group] || [])
      }
    }
    setArchived([])
    writeArchived(
      [],
      grouped.flatMap((g) => g.ids),
    )
    setOrder(nextOrder)
    writeOrder(nextOrder)
    toast?.('已将全部归档入口移回原分组底部', 'ok')
  }

  const toggleGroup = (group: string) => {
    setFolded((prev) =>
      prev.includes(group) ? prev.filter((item) => item !== group) : [...prev, group],
    )
  }

  return (
    <div className="ab-grid">
      <Card
        title="收纳箱"
        desc="环境服务通过本地检查后自动收纳，检测失败时重新显示。手动移出的入口会保留在侧栏。收纳只影响当前浏览器的显示，点击名称即可打开配置。"
        right={
          <div className="ab-flex" style={{ flexWrap: 'wrap' }}>
            {disabled.length > 0 && (
              <Btn
                small
                onClick={() => {
                  writeArchived([...archived, ...disabled])
                  toast?.('已收纳停用的插件，启用状态未改变', 'ok')
                }}
              >
                收纳已停用（{disabled.length}）
              </Btn>
            )}
            {total > 0 && (
              <Btn small onClick={unarchiveAll}>
                全部移出（{total}）
              </Btn>
            )}
          </div>
        }
      >
        {grouped.length === 0 ? (
          <div className="ab-note">
            当前收纳箱为空。在导航中点击插件旁的小盒子即可收纳，按住拖动可调整顺序。使用鼠标时，将指针移到插件上即可看到小盒子。
          </div>
        ) : (
          <div style={{ display: 'grid', gap: 12 }}>
            {grouped.map(({ group, ids }) => {
              const open = !folded.includes(group)
              return (
                <section key={group} className="ab-archive-group">
                  <button
                    type="button"
                    className="ab-archive-head"
                    aria-expanded={open}
                    onClick={() => toggleGroup(group)}
                  >
                    <span className="ab-archive-caret" aria-hidden>
                      {navIcon('M9.5 6.5 15 12l-5.5 5.5')}
                    </span>
                    <span>{group}</span>
                    <small className="v2-archive-count">{ids.length}</small>
                  </button>
                  {open && (
                    <div className="ab-archive-list">
                      {ids.map((id) => {
                        const tab = byId.get(id)
                        if (!tab) return null
                        const label = tab.navLabel || tab.label
                        return (
                          <div key={id} className="ab-archive-card">
                            <button
                              type="button"
                              className="ab-archive-open"
                              title={'打开 ' + label}
                              onClick={() => go?.(id)}
                            >
                              {markTab?.(tab)}
                              <span className="v2-label">{label}</span>
                              {automatic.has(id) && !archived.includes(id) && (
                                <small className="ab-muted">自动</small>
                              )}
                            </button>
                            <Btn
                              small
                              title="移出收纳箱（放回原分组底部）"
                              onClick={() => unarchive(group, id)}
                            >
                              <span
                                style={{
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  gap: 4,
                                }}
                              >
                                <span
                                  style={{
                                    width: 13,
                                    height: 13,
                                    display: 'inline-grid',
                                    placeItems: 'center',
                                  }}
                                >
                                  {navIcon(UNARCHIVE_ICON)}
                                </span>
                                移出
                              </span>
                            </Btn>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </section>
              )
            })}
          </div>
        )}
      </Card>
    </div>
  )
}
