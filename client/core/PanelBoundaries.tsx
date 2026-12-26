import { Component, type ReactNode } from 'react'
import React from './ui/react.ts'
import { Btn, Card } from './ui/ui.ts'

export function ModOff({ name }) {
  return (
    <Card title={name}>
      <div className="ab-muted ab-small">
        {'「' + name + '」模块关着，这部分用不了。要用的话去「扩展」页把它打开。'}
      </div>
    </Card>
  )
}

export class TabBoundary extends Component<
  { children?: ReactNode; onHome?: () => void },
  { error: Error | null }
> {
  constructor(p) {
    super(p)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error) {
    return { error }
  }
  componentDidCatch(error) {
    try {
      localStorage.setItem('aurabot.tab', 'overview')
    } catch (e) {}
  }
  render() {
    if (!this.state.error) return this.props.children
    return (
      <Card title="这一页出错了">
        <div className="ab-note err">
          {String((this.state.error && this.state.error.message) || this.state.error)}
        </div>
        <div className="ab-small ab-muted" style={{ margin: '8px 0' }}>
          别的页面不受影响。把这段报错截图发给作者就行。
        </div>
        <div className="ab-flex">
          <Btn small kind="primary" onClick={() => this.props.onHome && this.props.onHome()}>
            回到概览
          </Btn>
          <Btn small kind="ghost" onClick={() => this.setState({ error: null })}>
            再试一次
          </Btn>
        </div>
      </Card>
    )
  }
}

export class PanelBoundary extends Component<{ children?: ReactNode }, { error: Error | null }> {
  constructor(p) {
    super(p)
    this.state = { error: null }
  }
  static getDerivedStateFromError(error) {
    return { error }
  }
  render() {
    return this.state.error ? (
      <div className="ab-note err">
        {'这个模块的面板出错了：' +
          String((this.state.error && this.state.error.message) || this.state.error)}
      </div>
    ) : (
      this.props.children
    )
  }
}
