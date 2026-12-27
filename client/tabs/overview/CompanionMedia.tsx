import { previewKind } from '../../../packages/adapters/sandbox/web/preview.ts'
import { MediaPlayer } from '../../core/ui/MediaPlayer.tsx'
import React from '../../core/ui/react.ts'
import { API } from '../../core/api/api.ts'
import { type SandboxMessage } from '../../../packages/adapters/sandbox/protocol.ts'
import type { Element } from '../../../src/types/core/element.ts'

const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
export const timeLabel = (at: number) => clock.format(at)

export function content(message: SandboxMessage, query: string) {
  if (!message.elements?.length) return message.content
  function part(node: Element, index: number) {
    const { type, attrs } = node
    if (type === 'text') return attrs.content
    if (type === 'br') return <br key={index} />
    if (type === 'at') return '@' + (attrs.name || attrs.id)
    if (type === 'quote') return <small key={index}>{attrs.preview || '引用消息'}</small>
    const file = /^\/_sandbox\/assets\/([\w-]+)$/.exec(String(attrs.url || ''))
    if (file) {
      const src = API + '/companion/media?message=' + encodeURIComponent(message.id) + '&id=' + file[1] + '&' + query
      const preview = previewKind(type, attrs, file[1])
      if (preview === 'image') return <a href={src} target="_blank" rel="noreferrer" key={index}>
        <img src={src} loading="lazy" alt={attrs.title || '图片'} />
      </a>
      if (preview === 'voice' || preview === 'video') return <MediaPlayer key={index} src={src}
        label={String(attrs.name || attrs.title || '')} video={preview === 'video'} />
      return <a key={index} download={attrs.title || '附件'} href={src}>{attrs.title || '下载附件'}</a>
    }
    return node.children?.length ? node.children.map(part) : attrs.content || attrs.name || '[' + type + ']'
  }
  return message.elements.map(part)
}

export function upload(file: File) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve({ name: file.name, data: reader.result })
    reader.onerror = () => reject(Error('读取附件失败，请重新选择'))
    reader.readAsDataURL(file)
  })
}
