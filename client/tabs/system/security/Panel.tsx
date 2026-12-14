import React from '../../../core/ui/react.ts'
import { setPath } from '../../../core/ui/format.ts'
import { Card, Row, Select, useField } from '../../../core/ui/ui.ts'
import styles from './panel.css'
function Security({ draft, setDraft }) {
  const f = useField(draft, setDraft)
  const mode = (draft.security && draft.security.ssrfMode) || 'loose'
  return (
    <div className="ab-grid ab-security">
      <style>{styles}</style>
      <Card title="更新推送" desc="在概览中检查更新，确认后才安装。历史版本可在全局设置中回退。">
        <Row
          label="更新通道"
          hint="开发版按通过检查的代码提交更新，版本号可能不变。正式版只提示已发布的稳定版本。"
        >
          <Select
            value={draft.update?.channel || 'development'}
            options={[{ value: 'development', label: '开发版（默认）' }, { value: 'stable', label: '正式版' }]}
            onChange={(v) => setDraft(setPath(draft, 'update.channel', v))}
          />
        </Row>
      </Card>
      <Card
        title="危险命令确认"
        right={f.sw('security.dangerConfirm')}
        desc="打开后，ta在私聊里要执行终端危险命令（删根目录、格式化、关机、下载后直接执行等）之前，会先私聊问你；你回复「确认」才执行，回复「取消」或 60 秒没回就拦下。默认开；只拦真正致命的命令，普通删除/构建/改文件不受影响。"
      />
      <Card
        title="SSRF 防护"
        desc="限制 ta 下载图片、语音时能访问哪些地址 —— 防止有人用一条链接诱导 ta 去访问你电脑或内网里的服务（路由器管理页、云服务器的 169.254.169.254、本机端口之类）。"
      >
        <Row label="防护强度">
          <Select
            value={mode}
            onChange={(v) => setDraft(setPath(draft, 'security.ssrfMode', v))}
            options={[
              { value: 'loose', label: '宽松' },
              { value: 'strict', label: '严格' },
            ]}
          />
        </Row>
        {mode === 'loose' ? (
          <Row
            label="内网静态文件目录"
            hint="填专门提供文件的目录，留空仅允许公网下载。支持图片、音视频、PDF 和 ZIP，下载时核对文件头。"
          >
            {f.text('security.lanFileDirectory', {
              size: 'wide',
              placeholder: 'http://192.168.1.20:8080/media/',
            })}
          </Row>
        ) : (
          <div className="ab-note">严格模式拒绝所有内网下载，包括已配置的文件目录。</div>
        )}
      </Card>
    </div>
  )
}

export { Security }
