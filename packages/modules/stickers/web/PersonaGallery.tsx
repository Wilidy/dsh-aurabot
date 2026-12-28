import React, { useEffect, useState } from '../../../../client/core/ui/react.ts'
import { API, get } from '../../../../client/core/api/api.ts'
import { Btn, Card, Empty, RetryNotice, Select } from '../../../../client/core/ui/ui.ts'
import { GalleryPanel } from '../../gallery/Panel.tsx'

export function PersonaGallery({ toast }) {
  const [persona, setPersona] = useState('')
  const [offset, setOffset] = useState(0)
  const [revision, refresh] = useState(0)
  const [page, setPage] = useState(null)
  const retry = () => refresh(n => n + 1)
  useEffect(() => {
    const controller = new AbortController()
    setPage(null)
    void get('/gallery/library?images=1&persona=' + encodeURIComponent(persona) + '&offset=' + offset,
      controller.signal).then(result => {
      if (!controller.signal.aborted) setPage(result)
    })
    return () => controller.abort()
  }, [persona, offset, revision])

  return <div className="ab-grid">
    <GalleryPanel toast={toast} toggle={null} persona={persona || page?.id} />
    <Card title="人格图库" right={<Btn small disabled={!page} onClick={retry}>刷新</Btn>}>
      {!page ? <span role="status">正在读取图库…</span> : !page.ok ?
        <RetryNotice message={page.message || '读取图库失败'} retry={retry} /> :
        <div className="ab-grid">
          <Select ariaLabel="选择图库人格" value={page.id}
            options={page.personas.map(p => ({ value: p.id, label: p.name }))}
            onChange={id => { setPersona(id); setOffset(0) }} />
          {!page.matched ? <Empty text="这个人格还没有保存图片。" /> :
            <div className="ab-persona-images">
              {page.items.map(item => {
                const query = new URLSearchParams({ persona: page.id, id: item.id, category: item.category })
                const url = API + '/gallery/image?' + query
                return <a key={item.id} href={url} target="_blank" rel="noopener noreferrer">
                  <img src={url} alt={item.note || item.name} loading="lazy" />
                  <span>{item.name}</span>
                </a>
              })}
            </div>}
          {(offset > 0 || page.matched > 48) && <div className="ab-flex">
            <Btn small disabled={!offset} onClick={() => setOffset(offset - 48)}>上一页</Btn>
            <span>共 {page.matched} 张</span>
            <Btn small disabled={offset + 48 >= page.matched} onClick={() => setOffset(offset + 48)}>下一页</Btn>
          </div>}
        </div>}
    </Card>
  </div>
}
