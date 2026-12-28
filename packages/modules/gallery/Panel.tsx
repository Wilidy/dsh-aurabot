import React from '../../../client/core/ui/react.ts'
import { Btn, Card, Row } from '../../../client/core/ui/ui.ts'
import { post } from '../../../client/core/api/api.ts'

export function GalleryPanel({ toast, toggle, persona = '' }) {
  async function open() {
    const result = await post('/personas/gallery/open', { persona })
    toast(result.message, result.ok ? 'ok' : 'err')
  }
  return <Card title="机器人的文件夹">
    <Row label={toggle ? '允许机器人使用文件夹' : '图库文件夹'}
      hint={toggle ? '关闭后停止向模型提供文件工具，已保存的文件会保留。' : '图片按人格存放。文件工具开关在「工作区」中。'}>
      <div className="ab-folder-controls">
        <Btn small onClick={open}>打开机器人文件夹目录</Btn>
        {toggle}
      </div>
    </Row>
  </Card>
}
