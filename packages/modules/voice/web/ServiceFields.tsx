import React, { useState, useEffect, useRef } from '../../../../client/core/ui/react.ts'
import { post } from '../../../../client/core/api/api.ts'
import { setPath } from '../../../../client/core/ui/format.ts'
import { BoundField, Btn, Range, Row, useField } from '../../../../client/core/ui/ui.ts'
import { PickerScope, SchemaPath } from '../../../../client/tabs/system/SchemaPath.tsx'
import { cloudFields } from './CloudFields.tsx'

const pitchNum = (s) => {
  const m = /^([+-]?\d+)Hz$/i.exec(String(s || ''))
  return m ? Math.max(-80, Math.min(80, Number(m[1]))) : 0
}

const pitchText = (n) => (n < 0 ? '-' : '+') + Math.abs(n) + 'Hz'

const pitchLabel = (n) => (n === 0 ? '正常（+0Hz）' : (n > 0 ? '+' : '') + n + ' Hz')

export function VoiceServiceFields({ id, st, draft, setDraft, toast, reload, go = undefined }) {
  const f = useField(draft, setDraft)
  const sequence = useRef(0)
  const [recognizing, setRecognizing] = useState(false)
  useEffect(() => {
    setRecognizing(false)
    return () => {
      sequence.current++
    }
  }, [id])
  const selectReference = async (path) => {
    const request = ++sequence.current
    const originalTranscript = draft.voice.voxcpm.transcript
    setDraft((current) => setPath(current, 'voice.voxcpm.referenceAudio', path))
    setRecognizing(Boolean(path))
    if (!path) return
    const result = await post('/voice/transcribe-file', { path })
    if (request !== sequence.current) return
    setRecognizing(false)
    if (!result.ok) return toast(result.message || '字幕识别失败，可手动填写')
    setDraft((current) => {
      const ref = current.voice.voxcpm
      if (ref.referenceAudio !== path || ref.transcript !== originalTranscript) return current
      return setPath(current, 'voice.voxcpm.transcript', result.text)
    })
  }
  if (id === 'voxcpm')
    return [
      <div key="note" className="ab-note">
        开箱即用：默认使用内置大肥鱼参考音频与字幕，无需额外配置即可直接试听和发语音；也可换成自己的参考音频或
        Hugging Face / 自建 Gradio 地址。
      </div>,
      <Row
        key="origin"
        label="接口地址"
        hint="默认 ModelBest（https://voxcpm.modelbest.cn），也可填 Hugging Face Space 或自建 Gradio API 地址。"
      >
        {f.text('voice.voxcpm.apiOrigin', {
          size: 'wide',
          placeholder: 'https://voxcpm.modelbest.cn',
        })}
      </Row>,
      <Row
        key="ref"
        label="参考音频路径"
        hint={
          <>
            选择最长 40 秒的参考音频。内置大肥鱼音色取自{' '}
            <a href="https://www.bilibili.com/video/BV1bByDzsERR" target="_blank" rel="noreferrer">
              B 站视频 BV1bByDzsERR
            </a>
            。
          </>
        }
      >
        <PickerScope.Provider value={{ id: 'voice', trail: ['voxcpm', 'referenceAudio'] }}>
          <BoundField path="voice.voxcpm.referenceAudio" draft={draft} setDraft={setDraft}>
            <SchemaPath
              field={{
                key: 'referenceAudio',
                label: '参考音频',
                type: 'path',
                path: {
                  allowCreate: true,
                  filters: ['.wav', '.mp3', '.ogg', '.m4a', '.aac', '.flac', '.opus', '.webm'],
                },
              }}
              value={draft.voice?.voxcpm?.referenceAudio || ''}
              placeholder="选择参考音频（留空用默认大肥鱼）"
              onChange={selectReference}
            />
          </BoundField>
        </PickerScope.Provider>
      </Row>,
      <Row
        key="tr"
        label="参考音频字幕"
        hint={recognizing ? '正在识别参考音频字幕…' : '选择参考音频后自动识别，可手动修改逐字稿。'}
      >
        {f.area('voice.voxcpm.transcript', {
          size: 'wide',
          rows: 4,
          placeholder: '填写参考音频对应的字幕内容',
        })}
      </Row>,
    ]
  if (id === 'edge')
    return [
      !st.voice.edgeInstalled ? (
        <Row
          key="i"
          label="edge-tts"
          hint="已检查当前 Python 环境。点击安装会将缺少的组件装入插件专用环境。"
        >
          <Btn
            small
            onClick={async () => {
              toast('正在安装，可能要一两分钟…')
              const r = await post('/voice/install')
              toast(r.message)
              reload()
            }}
          >
            安装 edge-tts
          </Btn>
        </Row>
      ) : null,
      <Row key="v" label="音色">
        {f.select(
          'voice.voice',
          [
            {
              value: 'zh-CN-XiaoyiNeural',
              label: '晓伊',
              desc: '活泼女声',
              group: '普通话',
            },
            {
              value: 'zh-CN-XiaoxiaoNeural',
              label: '晓晓',
              desc: '温柔女声',
              group: '普通话',
            },
            {
              value: 'zh-CN-YunxiNeural',
              label: '云希',
              desc: '少年男声',
              group: '普通话',
            },
            {
              value: 'zh-CN-liaoning-XiaobeiNeural',
              label: '晓北',
              desc: '东北女声',
              group: '方言',
            },
            {
              value: 'zh-CN-shaanxi-XiaoniNeural',
              label: '晓妮',
              desc: '陕西女声',
              group: '方言',
            },
            {
              value: 'zh-TW-HsiaoChenNeural',
              label: '曉臻',
              desc: '台湾女声',
              group: '方言',
            },
          ],
        )}
      </Row>,
      <Row key="r" label="语速">
        {f.select(
          'voice.rate',
          [
            { value: '-20%', label: '慢一点' },
            { value: '-10%', label: '稍慢' },
            { value: '+0%', label: '正常' },
            { value: '+10%', label: '稍快' },
            { value: '+20%', label: '快一点' },
          ],
        )}
      </Row>,
      <Row key="p" label="音调" hint="只调整微软在线声音的高低。">
        <Range
          min={-80}
          max={80}
          step={10}
          value={pitchNum(draft.voice.pitch)}
          fmt={pitchLabel}
          onChange={(v) => setDraft(setPath(draft, 'voice.pitch', pitchText(v)))}
        />
      </Row>,
    ]
  if (id === 'cosyvoice')
    return [
      <Row key="u" label="服务地址" hint="填写已启动的 CosyVoice 服务地址。">
        {f.text('voice.cosyvoice.url', {
          size: 'wide',
          placeholder: 'http://127.0.0.1:50000',
        })}
      </Row>,
      <Row key="m" label="模式">
        {f.select(
          'voice.cosyvoice.mode',
          [
            { value: 'sft', label: '预置音色（sft）' },
            { value: 'instruct', label: '带语气指令（instruct）' },
          ],
        )}
      </Row>,
      <Row key="s" label="音色 ID" hint="例如 中文女、中文男">
        {f.text('voice.cosyvoice.spkId')}
      </Row>,
      draft.voice.cosyvoice.mode === 'instruct' ? (
        <Row key="i" label="语气指令" hint="例如：用甜美撒娇的语气说">
          {f.text('voice.cosyvoice.instruct', { size: 'wide' })}
        </Row>
      ) : null,
      <Row key="r" label="采样率" hint="CosyVoice 1 是 22050，CosyVoice 2 是 24000">
        {f.select(
          'voice.cosyvoice.sampleRate',
          [
            { value: 22050, label: '22050 Hz' },
            { value: 24000, label: '24000 Hz' },
          ],
        )}
      </Row>,
    ]
  if (id === 'gptsovits')
    return [
      <Row key="u" label="服务地址" hint="填写已启动的 GPT-SoVITS v2 服务地址。">
        {f.text('voice.gptsovits.url', {
          size: 'wide',
          placeholder: 'http://127.0.0.1:9880',
        })}
      </Row>,
      <Row key="a" label="参考音频路径" hint="服务那台电脑上的路径">
        {f.text('voice.gptsovits.refAudio', { size: 'wide' })}
      </Row>,
      <Row key="p" label="参考音频的文字">
        {f.text('voice.gptsovits.promptText', { size: 'wide' })}
      </Row>,
    ]
  return cloudFields({ id, draft, setDraft, f, toast })
}
