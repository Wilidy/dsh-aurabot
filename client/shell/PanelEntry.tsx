import React from '../core/ui/react.ts'
import { Component } from 'react'
import { AurabotPage } from './panel.ts'

export class PanelEntry extends Component<object, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  componentDidCatch(error: Error) {
    console.error('[AuraBot] 控制台渲染失败', error)
  }
  render() {
    if (!this.state.failed) return <AurabotPage />
    return (
      <section role="alert" style={{ padding: '2rem', lineHeight: 1.6 }}>
        <h2>AuraBot 控制台暂时无法显示</h2>
        <p>重新加载面板后仍有问题，请查看浏览器控制台中的报错。</p>
        <button type="button" onClick={() => this.setState({ failed: false })}
          style={{ padding: '8px 16px', border: '1px solid currentColor', borderRadius: 8, cursor: 'pointer', color: 'inherit', background: 'transparent' }}>
          重新加载面板
        </button>
      </section>
    )
  }
}
