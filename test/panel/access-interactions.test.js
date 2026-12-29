import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadPanel } from '../helpers/panel-render.js'

test('消息体右键只打开元素菜单，头像左键和右键均打开用户权限', () => {
  const { panelTest } = loadPanel(['MessageBody','FeedInspector'])
  const message={ userId:'@a:example.net', sender:'成员', seq:1, time:Date.now(), text:'正文' }
  let view
  const inspect=next=>{view=next}
  const article=panelTest.MessageBody({ message, inspect })
  const [avatar, body] = article.children
  const event = {preventDefault(){},clientX:8,clientY:9}
  avatar.props.onClick()
  assert.equal(view.kind,'person')
  avatar.props.onContextMenu(event)
  assert.equal(view.message.userId, message.userId)
  const bubble=body.children.find(c=>c?.props?.className==='feed-bubble')
  bubble.props.onContextMenu(event)
  assert.equal(view.kind,'menu')
  const menu=panelTest.FeedInspector({view,setView:inspect,epoch:'token'})
  assert.equal(menu.props.role,'menuitem')
  assert.equal(menu.children.join(''),'查看原始消息元素')
  menu.props.onClick()
  assert.equal(view.kind,'raw')
})
