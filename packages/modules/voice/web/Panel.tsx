import { VoicePreview } from './VoicePreview.tsx'
import React, { useState } from '../../../../client/core/ui/react.ts'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import { post } from '../../../../client/core/api/api.ts'
import { setPath } from '../../../../client/core/ui/format.ts'
import { BoundField, Btn, Card, Row, Select, useField } from '../../../../client/core/ui/ui.ts'
import { VoiceKeyPool, VoiceServiceFields } from './Services.tsx'
import { ExtPage } from '../../../../client/tabs/system/modules.ts'
import styles from './panel.css'

function Voice({ st, draft, setDraft, toast, reload, go, extensions = [], runtimeHint = '' }) {
  const f = useField(draft, setDraft)
  const voiceDirty =
    Boolean(st && st.config) && JSON.stringify(draft.voice) !== JSON.stringify(st.config.voice)
  const [txt, setTxt] = useState(
    '刚才在地铁 2 号线的 C 出口，好像碰到了一个长得很像 Nathaniel 的人。我去，难道真是他？',
  )
  const [src, setSrc] = useState('')
  const [busy, setBusy] = useState(false)
  const [start, setStart] = useState(0)
  const [selectedExt, setSelectedExt] = useState('')
  const currentEngine = draft.voice.engine || 'voxcpm'
  const activeValue = selectedExt || currentEngine
  const providerOptions = [
    {
      value: 'voxcpm',
      label: 'VoxCPM（内置默认）',
      desc: '零配置可用，默认大肥鱼参考音色，支持 ModelBest / Hugging Face / 外置 API',
    },
    {
      value: 'auto',
      label: '微软在线语音',
      desc: '优先微软在线语音，不可用时自动用系统声音兜底',
    },
    {
      value: 'edge',
      label: '微软 TTS',
      desc: st.voice?.edgeInstalled ? 'edge-tts 在线语音（已装好）' : 'edge-tts 在线语音（待安装）',
    },
    {
      value: 'cosyvoice',
      label: 'CosyVoice',
      desc: '自己部署的 CosyVoice 服务，可克隆音色',
    },
    {
      value: 'gptsovits',
      label: 'GPT-SoVITS',
      desc: '用自己准备的录音定音色',
    },
    {
      value: 'volcano',
      label: '豆包语音（火山）',
      desc: '只填 API Key，选个音色就行',
    },
    {
      value: 'fish-free',
      label: 'Fish Audio',
      desc: 'S2.1 Pro Free，可选音色',
    },
    {
      value: 'breeze',
      label: 'Breeze 语音',
      desc: 'BreezeBlue 云端或自建，填 Key + 音色 id',
    },
    {
      value: 'minimax',
      label: 'MiniMax 语音',
      desc: '在线，音色多，支持自定义音色和情绪',
    },
    { value: 'windows', label: 'Windows 自带', desc: '离线可用，机械感重一些' },
    ...extensions.map((m) => ({
      value: 'ext:' + m.id,
      label: m.name || m.id,
      desc: m.description || '已安装的扩展语音服务',
    })),
  ]
  const fieldServiceId = selectedExt ? '' : currentEngine === 'auto' ? 'edge' : currentEngine
  const poolId =
    !selectedExt &&
    (['fish-free', 'minimax', 'volcano'].includes(fieldServiceId) ||
      (fieldServiceId === 'breeze' && draft.voice.breeze?.mode !== 'local'))
      ? fieldServiceId
      : null
  return (
    <div className="ab-grid">
      <Card
        title="说话（文字转语音）"
        right={f.sw('voice.enabled', { title: '允许发送语音' })}
        desc="选择供应商并调整音色。保存后，新的设置将用于聊天。"
      >
        {voiceDirty ? <div className="ab-note">有未保存的改动，聊天仍使用之前的声音。</div> : null}
        <Row label="选择供应商">
          <BoundField
            path="voice.engine"
            draft={draft}
            setDraft={(next) => {
              setSelectedExt('')
              setDraft(next)
            }}
          >
            <Select
              ariaLabel="选择供应商"
              value={activeValue}
              options={providerOptions}
              onChange={(v) => {
                if (v.startsWith('ext:')) {
                  setSelectedExt(v)
                  return
                }
                setSelectedExt('')
                setDraft(setPath(draft, 'voice.engine', v))
              }}
            />
          </BoundField>
        </Row>
        {selectedExt ? (
          <div style={{ marginTop: 10 }}>
            <ExtPage
              key={selectedExt}
              mod={selectedExt.slice(4)}
              st={st}
              draft={draft}
              setDraft={setDraft}
              toast={toast}
              reload={reload}
              embedded
            />
          </div>
        ) : fieldServiceId && fieldServiceId !== 'windows' ? (
          <div className="ab-voice-service" style={{ marginTop: 10 }}>
            <VoiceServiceFields
              id={fieldServiceId}
              st={st}
              draft={draft}
              setDraft={setDraft}
              toast={toast}
              reload={reload}
              go={go}
            />
          </div>
        ) : null}
        {poolId ? (
          <div style={{ marginTop: 10 }}>
            <VoiceKeyPool key={'pool:' + poolId} id={poolId} draft={draft} setDraft={setDraft} />
          </div>
        ) : null}
        <Row className="ab-voice-preview-row" label="试听" hint={runtimeHint || '试听当前设置，不会发到聊天中。'}>
          <div className="voice-preview-input">
            <FieldControl
              className="ab-input"
              aria-label="试听文字"
              value={txt}
              onChange={(e) => setTxt(e.target.value)}
            />
            <Btn
              disabled={!!runtimeHint || busy || !txt.trim()}
              small
              onClick={async () => {
                setBusy(true)
                setStart(performance.now())
                setSrc('')
                try {
                  const r = await post('/voice/test', { text: txt, voice: draft.voice })
                  if (!r.ok) throw Error(r.message || '试听失败')
                  setSrc('data:' + r.mime + ';base64,' + r.data)
                } catch (error) {
                  toast(String(error.message || error))
                } finally {
                  setBusy(false)
                }
              }}
            >
              {busy ? '正在生成…' : '播放试听'}
            </Btn>
          </div>
        </Row>
        {src && <VoicePreview src={src} start={start} />}
      </Card>
      <Card title="什么时候发语音" collapsible>
        <Row label="短回复变语音的概率" hint="设为 0% 时，普通文字回复不会转成语音。模型仍可用 <voice> 标签主动发送语音。">{f.percent('voice.autoChance')}</Row>
        <Row label="多短算短回复">
          {f.range('voice.autoMaxChars', 10, 200, 5, (v) => v + ' 字')}
        </Row>
        <Row label="表情和语音分开发" hint="开启后，表情会作为文字另发；关闭后跳过表情。">
          {f.sw('voice.emojiSeparate')}
        </Row>
      </Card>
    </div>
  )
}

export function VoiceTab({ st, draft, setDraft, toast, reload, go, extensions = [], runtimeHint = '' }) {
  return (
    <div className="ab-voice-panel">
      <style>{styles}</style>
      <Voice
        st={st}
        draft={draft}
        setDraft={setDraft}
        toast={toast}
        reload={reload}
        go={go}
        extensions={extensions}
        runtimeHint={runtimeHint}
      />
    </div>
  )
}
