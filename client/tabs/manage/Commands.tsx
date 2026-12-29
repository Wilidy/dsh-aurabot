import React from '../../core/ui/react.ts'
import { useState, useEffect } from '../../core/ui/react.ts'
import { get } from '../../core/api/api.ts'
import { pluginTab } from '../../core/nav.ts'
import { Btn, Card } from '../../core/ui/ui.ts'

function CommandList({
  st,
  go,
  visible = true,
  onSelectCommand = undefined,
}: {
  visible?: boolean
  st: any
  go: any
  onSelectCommand?: (name: string) => void
}) {
  const [list, setList] = useState(null)
  const [failed, setFailed] = useState(false)
  const revision = JSON.stringify(
    (st.modules || []).map((m) => [m.id, m.commands, m.instances?.map((i) => i.commands)]),
  )
  useEffect(() => {
    let live = true
    setFailed(false)
    get('/commands')
      .then((r) => {
        if (!Array.isArray(r.list)) throw new Error('命令列表无效')
        if (live) setList(r.list)
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
    }
  }, [revision])
  if (!visible) return null
  return (
    <Card
      title="已注册指令"
      desc="点击指令可在同一页修改名称、触发间隔和权限。触发前缀在全局设置中管理。"
    >
      {failed || !list?.length ? (
        <p className="ab-muted" role="status">
          {failed
            ? '读取指令列表失败，请重新打开此页面。'
            : list
              ? '当前没有已注册的指令。'
              : '正在加载指令…'}
        </p>
      ) : (
        <table className="ab-table ab-command-list">
          <tbody>
            {list.map((c) => (
              <tr key={c.name}>
                <td style={{ whiteSpace: 'nowrap' }}>
                  <Btn
                    small
                    onClick={() =>
                      onSelectCommand ? onSelectCommand(c.name) : go('cmd:' + c.name)
                    }
                  >
                    {c.name}
                  </Btn>
                </td>
                <td>{c.description}</td>
                <td>
                  <Btn small onClick={() => go(pluginTab(c.module))}>
                    {(st.modules || []).find((m) => m.id === c.module)?.name || c.module}
                  </Btn>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  )
}

export { CommandList }
