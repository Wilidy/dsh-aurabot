import { PageEdits } from '../../core/ui/page-edits.ts'
import React from '../../core/ui/react.ts'
import { useState, useRef } from '../../core/ui/react.ts'
import { post } from '../../core/api/api.ts'
import { Seg } from '../../core/ui/ui.ts'
import { InboundAccessPage } from './InboundAccess.tsx'
import { IdentityDirectoryPage } from './IdentityDirectory.tsx'
function Access(props) {
  const [tab, setTab] = useState(() => {
    const value = window.location && new URL(window.location.href).searchParams.get('aurabotAccess')
    return ['blacklist', 'directory'].includes(value) ? value : 'whitelist'
  })
  const edits = React.useContext(PageEdits)
  const selectTab = async (next) => {
    if (tab === 'directory' && next !== tab && edits && !(await edits.confirmLeave())) return
    const url = new URL(location.href)
    url.searchParams.set('aurabotAccess', next)
    history.replaceState(history.state, '', url)
    setTab(next)
  }
  return (
    <div className="ab-grid">
      <div className="ab-page-tabs">
        <Seg
          sliding
          tabs={{ label: '会话限制', id: 'access' }}
          value={tab}
          onChange={selectTab}
          options={[
            { value: 'whitelist', label: '平台白名单' },
            { value: 'blacklist', label: '平台黑名单' },
            { value: 'directory', label: '平台权限' },
          ]}
        />
      </div>
      <div role="tabpanel" id={'access-panel-' + tab} aria-labelledby={'access-tab-' + tab}>
      {tab === 'directory' ? (
        <IdentityDirectoryPage />
      ) : (
        <InboundAccessPage {...props} key={tab} blacklist={tab === 'blacklist'} />
      )}
      </div>
    </div>
  )
}

function usePermissionSave(toast, reload) {
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const save = async (path, payload) => {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    try {
      const result = await post(path, payload)
      if (!result.ok) {
        toast(result.message || '保存权限失败', 'err')
        return false
      }
      if (path === '/permissions/subject' || result.changed) await reload()
      toast(result.message || '权限已保存', 'ok')
      return true
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const apply = (id, kind, changes) => save('/permissions/subject', { id, kind, changes })
  return { busy, apply }
}

export { Access, usePermissionSave }
