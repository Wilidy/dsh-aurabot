import React from '../../core/ui/react.ts'
import { Row, Select } from '../../core/ui/ui.ts'
import type { AdapterChat } from '../../../src/core/config/adapter-chat.ts'

export function AdapterPolicyOptions({ values, change }: {
  values: AdapterChat; change: (patch: Partial<AdapterChat>) => void
}) {
  return <>
    {values.personaId && <Row label="人格优先级" hint={values.personaMode === 'default'
      ? '有匹配的分组人格时优先使用分组设置。' : '所有会话都使用当前人格，分组人格不会生效。'}>
      <Select ariaLabel="人格优先级" value={values.personaMode || 'fixed'}
        options={[{ value: 'default', label: '默认使用' }, { value: 'fixed', label: '固定使用' }]}
        onChange={value => change({ personaMode: value === 'default' ? value : undefined })} />
    </Row>}
    <Row label="多分组匹配" hint={values.independentPolicies ? '人格和模型各自按分组顺序选择，可来自不同分组。' :
      '沿用原有顺序，从第一个匹配的分组及其子分组中选择人格和模型。'}>
      <Select ariaLabel="多分组匹配" value={values.independentPolicies ? 'independent' : 'legacy'}
        options={[{ value: 'legacy', label: '沿用原顺序' }, { value: 'independent', label: '分别匹配' }]}
        onChange={value => change({ independentPolicies: value === 'independent' ? true : undefined })} />
    </Row>
  </>
}
