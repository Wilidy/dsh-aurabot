import React, { useEffect, useState } from './react.ts'
import { get, getCache, getCached } from '../api/api.ts'
import { Btn } from './ui.ts'

export function useModels() {
  const [data, setData] = useState(null)
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    let alive = true
    let timer
    async function load() {
      const result = await getCached('/models')
      if (!alive) return
      setData(result)
      timer = setTimeout(load, 31_000)
    }
    void load()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [])
  async function refresh() {
    setBusy(true)
    try {
      const result = await get('/models?refresh=1')
      if (result.ok) getCache.set('/models', { at: Date.now(), data: result })
      setData(result)
    } finally {
      setBusy(false)
    }
  }
  const issue = data?.issue || (data?.ok === false ? data.message : '')
  const notice = issue ? (
    <div className="ab-note warn" role="status">
      {issue} 已保存的模型设置会保留。
      <Btn kind="ghost" small disabled={busy} onClick={refresh}>
        {busy ? '正在检查…' : '重新检测'}
      </Btn>
    </div>
  ) : null
  return { list: data?.list ?? null, issue, notice, busy, refresh }
}

export function ModelAvailability() {
  return useModels().notice
}

export function useModelOptions(values, inherit = '跟随全局模型') {
  const { list, notice } = useModels()
  const key = model => JSON.stringify([model?.provider, model?.model])
  const value = values?.provider && values.model ? key(values) : ''
  const selected = list?.find(model => key(model) === value)
  const options = [
    { value: '', label: inherit },
    ...(value && !selected ? [{ value, label: values.model, desc: list ? '当前不可用' : '正在检查' }] : []),
    ...(list || []).map(model => ({
      value: key(model), label: model.name || model.model, group: model.provider, desc: model.provider,
    })),
  ]
  function resolve(next) {
    const match = list?.find(model => key(model) === next)
    return { provider: match?.provider || '', model: match?.model || '' }
  }
  return { value, selected, options, resolve, notice }
}
