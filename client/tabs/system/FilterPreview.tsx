import React, { useState } from '../../core/ui/react.ts'
import { Btn } from '../../core/ui/ui.ts'
import { post } from '../../core/api/api.ts'
import { FieldControl } from '../../openaffectui/ui/FieldControl.tsx'
import { TargetPicker } from './TargetPicker.tsx'
import { channelList, groupContents, groupPath, ruleConflict, ruleSummary, scopedValues, scopeKey } from '../../../src/core/config/canvas/scope.ts'

export function FilterPreview({ tree, groupId, rule, instanceId = '', cfg = undefined, creating = false }) {
  const [open, show] = useState(false)
  const [channel, choose] = useState(null)
  const [sender, setSender] = useState('')
  const [report, setReport] = useState(null)
  if (!tree || !groupId) return null
  const parents = new Set(groupPath(tree, groupId))
  const count = creating ? 0 : groupContents(tree, groupId).filter(r => r.moduleId !== 'filter').length
  const filters = tree.instances.filter(i => i.moduleId === 'filter')
  const other = cfg ? filters.filter(i => parents.has(i.groupId) && i.id !== instanceId && i.enabled !== false)
    .map(i => scopedValues(cfg, i)?.rule).filter(Boolean) : []
  const warning = other.length && !ruleConflict(rule) ? ruleConflict({ all: [...other, rule] }) : ''
  const key = JSON.stringify([channel, sender, rule, groupId, instanceId, tree.revision, tree.configRevision])
  const result = report?.key === key ? report.data : null
  const test = async () => {
    const data = await post('/permissions/effective', { channel, userId: sender.trim(),
      test: { rule, groupId, instanceId } }).catch(() => ({ message: '测试失败，请重试' }))
    setReport({ key, data })
  }
  return <div className="ab-scope-stack ab-scope-preview">
    <div className="ab-scope-line">
      {!creating && <small className="ab-muted">影响本组及子分组的 {count} 份插件配置</small>}
      <Btn small onClick={() => {
        if (!open && !channel) choose(channelList(rule)?.[0] || null)
        show(!open)
      }}>{open ? '收起测试' : '测试条件'}</Btn>
    </div>
    {warning && <small className="ab-note warn" role="status">{warning}</small>}
    {open && <>
      <TargetPicker kind="channel" value={channel} onChange={choose} />
      {channel?.type !== 'private' && <FieldControl className="ab-input" aria-label="测试用户 ID" value={sender}
        onChange={e => setSender(e.target.value)} placeholder="发送者 ID（可选）" />}
      <div className="ab-scope-line">
        <small className="ab-muted">仅计算条件，不发消息或执行插件。</small>
        <Btn small onClick={test} disabled={!channel || !rule}>查看结果</Btn>
      </div>
      {result && <div role="status" className="ab-scope-steps">
        {!result.ok ? result.message : <>
          <strong>{result.pass ? '允许通过' : result.steps.some(s => s.pass === false) ? '未通过' : '信息不足，实际会被拦截'}</strong>
          {result.steps.map((s, i) => <div key={i}>{s.pass === true ? '✓' : s.pass === null ? '？' : '×'} {' '}
            {s.reason || (s.key === 'draft' ? '当前条件' : tree.groups.find(g => g.id === s.group)?.label || '全局设置')}
            {s.key && s.key !== 'draft' && !s.reason && cfg &&
              ' · ' + ruleSummary(scopedValues(cfg, filters.find(f => scopeKey(f) === s.key))?.rule)}
            {s.pass === null && ' · 缺少匹配信息，请检查用户 ID 或账号'}</div>)}
        </>}
      </div>}
    </>}
  </div>
}
