import React, { useEffect, useState } from '../../../core/ui/react.ts'
import { get } from '../../../core/api/api.ts'
import { setPath } from '../../../core/ui/format.ts'
import { Btn, Card, Row, Select, useField } from '../../../core/ui/ui.ts'
import { PocketLanPin } from './PocketLanPin.tsx'
import styles from './panel.css'

function LanAccess() {
  const [network, setNetwork] = useState(null)
  const [lan, setLan] = useState(null)
  const [check, setCheck] = useState(0)
  const [pocketCheck, setPocketCheck] = useState(0)
  function recheck() {
    setCheck((n) => n + 1)
    setPocketCheck((n) => n + 1)
  }
  useEffect(() => {
    get('/panel/console-addresses').then(setNetwork)
  }, [])
  useEffect(() => {
    let current = true
    setLan(null)
    get('/panel/lan-console').then((result) => {
      if (current) setLan(result)
    })
    return () => {
      current = false
    }
  }, [check])
  const lanUrls: string[] = lan?.entry?.urls ?? []
  const currentLanUrl = lanUrls.find((url) => new URL(url).origin === location.origin)
  return (
    <Card
      title="局域网访问"
      desc="面板沿用 DSH 的访问地址和登录状态。要从同一局域网打开控制台，也可以在这里安装并启用 DSH Pocket。"
    >
      <Row label="DSH 监听地址">
        {network?.host ? network.host + ':' + network.port : '尚未读取到监听地址'}
      </Row>
      <Row label="局域网控制台">
        <div className="ab-flex">
          {lan?.entry ? (
            <>
              <span>
                局域网入口已连通（{lan.entry.provider}）
                {
                  {
                    'pocket-pin': '，首次访问需要 Pocket 局域网密码',
                    'pocket-no-pin': '，Pocket 未启用局域网密码',
                  }[lan.entry.access]
                }
              </span>
              {(currentLanUrl ? [currentLanUrl] : lanUrls).map((url) => (
                <a key={url} href={url} target="_blank" rel="noreferrer">
                  {new URL(url).host}
                </a>
              ))}
            </>
          ) : (
            <span>{!lan ? '正在检测局域网入口…' : '尚未验证到可用的局域网入口'}</span>
          )}
          <Btn small kind="ghost" disabled={!lan} onClick={recheck}>
            重新检测
          </Btn>
        </div>
      </Row>
      <PocketLanPin
        key={pocketCheck}
        onUpdated={recheck}
        onClosed={() => setCheck((n) => n + 1)}
      />
    </Card>
  )
}

function Security({ st, draft, setDraft, outboundSettings }) {
  const f = useField(draft, setDraft)
  const mode = (draft.security && draft.security.ssrfMode) || 'loose'
  return (
    <div className="ab-grid ab-security">
      <style>{styles}</style>
      <Card title="更新推送" desc={st?.sourceCheckout
        ? '当前运行本地源码，检查更新时跟随 GitHub v2 分支。下方选择会保存，使用发布包时生效。'
        : '可在运行概览或关于中检查更新，确认后才安装。可在备份页重装可用版本。'}>
        <Row label="更新通道">
          <Select
            value={draft.update?.channel || 'development'}
            options={[{ value: 'development', label: '开发版' }, { value: 'stable', label: '稳定版' }]}
            onChange={(v) => setDraft(setPath(draft, 'update.channel', v))}
          />
        </Row>
      </Card>
      <Card title="群管理与本机工具">
        <Row label="群里的本机工具" hint="仅对通过会话限制的群生效。">
          {f.choices('group.ownerTools', [
            { value: 'off', label: '关闭' },
            { value: 'owner', label: '管理员及主人（权限 ≥ 4）' },
            { value: 'members', label: '允许群成员读取本群上传的文件',
              desc: '本机命令和文件工具仍限管理员及主人使用。' },
          ])}
        </Row>
      </Card>
      <Card
        title="危险命令确认"
        right={f.sw('security.dangerConfirm')}
        desc="已核实的 4 级管理员和主人直接发起的请求免确认。此保护默认开启。其他私聊请求涉及格式化、关机等危险命令时，会先向主人确认。回复「取消」或 60 秒内未回复都会阻止执行。"
      />
      <LanAccess />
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
      {outboundSettings}
    </div>
  )
}

export { Security }
