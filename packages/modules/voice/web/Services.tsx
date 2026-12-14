import { PasswordInput } from '../../../../client/core/ui/PasswordInput.tsx'
import React, { useState, useEffect, useRef, Fragment } from '../../../../client/core/ui/react.ts'
import { get, post } from '../../../../client/core/api/api.ts'
import { getPath, setPath } from '../../../../client/core/ui/format.ts'
import {
  BoundField,
  Btn,
  Card,
  Range,
  Row,
  Select,
  useField,
} from '../../../../client/core/ui/ui.ts'
import { PickerScope, SchemaPath } from '../../../../client/tabs/system/SchemaPath.tsx'
import { ExtPage } from '../../../../client/tabs/system/modules.ts'
import { BreezeVoices, BreezeQuota, VolcanoVoice } from './CloudVoices.tsx'

const pitchNum = (s) => {
  const m = /^([+-]?\d+)Hz$/i.exec(String(s || ''))
  return m ? Math.max(-80, Math.min(80, Number(m[1]))) : 0
}

const pitchText = (n) => (n < 0 ? '-' : '+') + Math.abs(n) + 'Hz'

const pitchLabel = (n) => (n === 0 ? '正常（+0Hz）' : (n > 0 ? '+' : '') + n + ' Hz')

export const VOICE_SERVICES = {
  voxcpm: 'VoxCPM（内置默认）',
  'fish-free': 'Fish Audio',
  breeze: 'Breeze',
  edge: '微软在线语音',
  volcano: '豆包语音',
  minimax: 'MiniMax',
  cosyvoice: 'CosyVoice',
  gptsovits: 'GPT-SoVITS',
  http: '自定义服务',
}

function FishBalance() {
  const [busy, setBusy] = useState(false),
    [result, setResult] = useState(null)
  const check = async () => {
    setBusy(true)
    try {
      setResult(await get('/voice/fish-balances'))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Row label="账号余额">
      <div>
        <Btn small disabled={busy} onClick={check}>
          {busy ? '查询中…' : '查询已保存账号'}
        </Btn>
        {result && (
          <div role="status" className="voice-status">
            {result.ok && Array.isArray(result.rows) && result.rows.length
              ? [
                  ...result.rows.map(({ name, wallet, pack }, i) => (
                    <div key={i}>
                      <b>{name}</b>
                      {' · API 余额：'}
                      {wallet.error || '$' + wallet.usd}
                      {' · 套餐点数：'}
                      {pack.error ||
                        pack.remaining.toLocaleString() +
                          ' / ' +
                          pack.total.toLocaleString() +
                          (pack.extra ? '，额外 ' + pack.extra.toLocaleString() : '')}
                    </div>
                  )),
                  <small className="ab-muted" key="note">
                    免费语音不扣 API 余额。Fish 未提供免费语音的剩余字数。
                  </small>,
                ]
              : result.ok
                ? '还没有已保存的 Fish 密钥。'
                : '查询失败，请稍后重试。'}
          </div>
        )}
      </div>
    </Row>
  )
}

export function VoiceKeyPool({ id, draft, setDraft }) {
  const path = 'voice.keyPools.' + id
  const pool = getPath(draft, path) || {},
    rows = pool.accounts || []
  let origin = ''
  if (id === 'http') {
    try {
      const u = new URL(draft.voice.http.urlTemplate)
      if (u.protocol === 'https:') origin = u.origin
    } catch {}
  }
  const update = (field, value) => setDraft(setPath(draft, path + '.' + field, value))
  const edit = (row, patch) =>
    update(
      'accounts',
      rows.map((a) => (a.id === row.id ? { ...a, ...patch } : a)),
    )
  return (
    <details className="ab-card ab-pool" open>
      <summary>{'多账号设置' + (rows.length ? ' · ' + rows.length + ' 个附加账号' : '')}</summary>
      <Row label="分配方式">
        <Select
          ariaLabel="分配方式"
          value={pool.strategy || 'balanced'}
          onChange={(v) => update('strategy', v)}
          options={[
            {
              value: 'balanced',
              label: '均衡使用（推荐）',
              desc: '优先空闲账号，同样空闲就轮流用',
            },
            {
              value: 'ordered',
              label: id === 'http' ? '按添加顺序' : '优先主账号',
              desc: id === 'http' ? '先用排在前面的账号' : '主账号不可用时，按添加顺序使用',
            },
          ]}
        />
      </Row>
      {rows.map((row, i) => (
        <Row
          key={row.id}
          label={'附加账号 ' + (i + 1)}
          hint={id === 'http' && row.origin !== origin ? '服务地址已更换，请重新填写密钥。' : ''}
        >
          <input
            className="ab-input"
            aria-label={'账号备注 ' + (i + 1)}
            placeholder="账号备注（可选）"
            value={row.name || ''}
            maxLength={80}
            onChange={(e) => edit(row, { name: e.target.value })}
          />
          <PasswordInput
            className="ab-input"
            aria-label={'附加密钥 ' + (i + 1)}
            source={{ kind: 'voice', provider: id, row: row.id }}
            saved={row.apiKeySet}
            value={row.apiKey}
            placeholder="粘贴 API Key"
            onValue={(apiKey) => edit(row, { apiKey, ...(id === 'http' && { origin }) })}
          />
          <Btn
            small
            onClick={() =>
              update(
                'accounts',
                rows.filter((a) => a.id !== row.id),
              )
            }
          >
            移除
          </Btn>
        </Row>
      ))}
      {id === 'http' && !origin ? (
        <span className="ab-muted">先填写 HTTPS 服务地址。</span>
      ) : (
        <Btn
          small
          onClick={() =>
            update('accounts', [
              ...rows,
              {
                id:
                  globalThis.crypto?.randomUUID?.() ||
                  'k-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2),
                name: '',
                apiKey: '',
                ...(id === 'http' && { origin }),
              },
            ])
          }
        >
          添加账号
        </Btn>
      )}
    </details>
  )
}

export function VoiceServices({
  selected,
  onSelect,
  extensions = [],
  st,
  draft,
  setDraft,
  toast,
  reload,
}) {
  const options = [
    ...Object.entries(VOICE_SERVICES).map(([value, label]) => ({
      value,
      label,
    })),
    ...extensions.map((m) => ({ value: 'ext:' + m.id, label: m.name || m.id })),
  ]
  const active = options.find((o) => o.value === selected) || options[0]
  const httpPool =
    active.value === 'http' && String(draft.voice.http?.headers || '').includes('{apiKey}')
  const poolId = httpPool
    ? 'http'
    : ['fish-free', 'minimax', 'volcano'].includes(active.value) ||
        (active.value === 'breeze' && draft.voice.breeze?.mode !== 'local')
      ? active.value
      : null
  return (
    <div className="ab-grid ab-voice-services">
      <div className="ab-flex">
        <b>配置服务</b>
        <Select
          ariaLabel="配置服务"
          options={options}
          value={active.value}
          onChange={onSelect}
          width={220}
        />
      </div>
      {active.value.startsWith('ext:') ? (
        <ExtPage
          key={active.value}
          mod={active.value.slice(4)}
          st={st}
          draft={draft}
          setDraft={setDraft}
          toast={toast}
          reload={reload}
          embedded
        />
      ) : (
        <Card key={active.value} className="ab-voice-service" title={active.label}>
          <VoiceServiceFields
            id={active.value}
            st={st}
            draft={draft}
            setDraft={setDraft}
            toast={toast}
            reload={reload}
          />
        </Card>
      )}
      {poolId ? (
        <VoiceKeyPool key={'pool:' + poolId} id={poolId} draft={draft} setDraft={setDraft} />
      ) : null}
    </div>
  )
}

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
  if (id === 'fish-free')
    return (
      <Fragment>
        <Row label="API 密钥" hint={draft.voice.fishApiKeySet ? '' : '已在 DSH 配过密钥可留空。'}>
          <PasswordInput
            className="ab-input wide"
            aria-label="Fish API Key"
            source={{ path: 'voice.fishApiKey' }}
            saved={draft.voice.fishApiKeySet}
            value={draft.voice.fishApiKey}
            placeholder={draft.voice.fishApiKey === null ? '保存后移除' : '粘贴 Fish API Key'}
            onValue={(v) => setDraft((current) => setPath(current, 'voice.fishApiKey', v))}
          />
          <a
            href="https://fish.audio/app/developers/get-started/"
            target="_blank"
            rel="noreferrer"
            className="ab-btn sm"
          >
            获取密钥 ↗
          </a>
          {draft.voice.fishApiKeySet ? (
            <Btn
              small
              onClick={() =>
                setDraft(
                  setPath(draft, 'voice.fishApiKey', draft.voice.fishApiKey === null ? '' : null),
                )
              }
            >
              {draft.voice.fishApiKey === null ? '撤销移除' : '移除已存密钥'}
            </Btn>
          ) : null}
        </Row>
        <FishBalance />
        <Row label="音色 ID" hint="留空使用默认声音。">
          {f.text('voice.fishReferenceId', {
            size: 'wide',
            placeholder: '音色 ID（32 位）',
          })}
        </Row>
      </Fragment>
    )
  if (id === 'volcano') return <VolcanoVoice key="volcano" draft={draft} setDraft={setDraft} />
  if (id === 'breeze')
    return [
      (() => {
        const b = draft.voice.breeze || {}
        const miss =
          b.mode === 'local'
            ? !String(b.url || '').trim()
              ? ['服务地址']
              : []
            : [
                !String(b.key || '').trim() &&
                !b.keySet &&
                !draft.voice.keyPools?.breeze?.accounts?.some((a) => a.apiKeySet || a.apiKey)
                  ? 'API Key'
                  : '',
                !String(b.voiceId || '').trim() ? '音色 id' : '',
              ].filter(Boolean)
        const localDown = b.mode === 'local' && !String(b.url || '').trim()
        return miss.length ? (
          <div className="ab-note warn voice-warning">
            {'还差：' +
              miss.join('、') +
              '。不填的话说话会退回 系统语音（照常发声，只是不是 Breeze 的音色）。'}
            {localDown
              ? '本地模式要先把 breeze_infer 跑起来，地址填它的 /v1 前缀（例如 http://127.0.0.1:7860）。'
              : ''}
          </div>
        ) : null
      })(),
      <Row key="mode" label="模式" hint="云端走 BreezeBlue 官方接口；本地走自己跑的 breeze_infer">
        <Select
          value={draft.voice.breeze?.mode || 'cloud'}
          options={[
            { value: 'cloud', label: '云端（BreezeBlue）' },
            { value: 'local', label: '本地自建（breeze_infer）' },
          ]}
          onChange={(v) => {
            const cur = String(draft.voice.breeze?.url || '').trim()
            const defaults = ['', 'https://api.breeze.blue', 'http://127.0.0.1:7860']
            const url = defaults.includes(cur)
              ? v === 'local'
                ? 'http://127.0.0.1:7860'
                : 'https://api.breeze.blue'
              : cur
            setDraft(setPath(setPath(draft, 'voice.breeze.mode', v), 'voice.breeze.url', url))
          }}
        />
      </Row>,
      <Row key="u" label="服务地址" hint="云端填 https://api.breeze.blue；自建就填自己的地址">
        {f.text('voice.breeze.url', {
          size: 'wide',
          placeholder: 'https://api.breeze.blue',
        })}
      </Row>,
      draft.voice.breeze?.mode === 'local' ? null : (
        <Row key="k" label="API Key" hint="Breeze 控制台 → API Keys 生成，brz_ 开头">
          {f.text('voice.breeze.key', {
            type: 'password',
            placeholder: 'brz_…',
            size: 'wide',
          })}
        </Row>
      ),
      draft.voice.breeze?.mode === 'local' ? null : (
        <Row key="v" label="音色 id" hint="从音色库复制，或点下方「列出音色」选择。">
          {f.text('voice.breeze.voiceId', {
            size: 'wide',
            placeholder: 'voc_…',
          })}
        </Row>
      ),
      draft.voice.breeze?.mode === 'local' ? null : (
        <BreezeVoices key="voices" b={draft.voice.breeze} draft={draft} setDraft={setDraft} />
      ),
      <details key="tuning" className="ab-voice-options" open>
        <summary>Breeze 声音微调</summary>
        <Row key="m" label="模型" hint="默认 breeze-tts-2">
          {f.text('voice.breeze.model', { placeholder: 'breeze-tts-2' })}
        </Row>
        <Row key="l" label="语种">
          {f.text('voice.breeze.languageCode', { placeholder: 'zh' })}
        </Row>
        {draft.voice.breeze?.mode === 'local' ? (
          <Row
            key="i"
            label="语气说明"
            hint="本地模式用：这段描述就是音色设计（voice design），不填就用模型默认声音"
          >
            {f.text('voice.breeze.instructions', {
              size: 'wide',
              placeholder: '清亮柔软、略带奶气的普通话少女音',
            })}
          </Row>
        ) : null}
        {draft.voice.breeze?.mode === 'local' ? (
          <Row key="g" label="指令遵循强度" hint="数值越高，声音越接近你的描述。">
            {f.range('voice.breeze.guidanceScale', 0, 10, 0.5, (v) => String(v || '4'))}
          </Row>
        ) : null}
      </details>,
      draft.voice.breeze?.mode === 'local' ? null : (
        <details key="quota-settings" className="ab-voice-options" open>
          <summary>每日额度与签到</summary>
          <Row key="em" label="账号邮箱" hint="填了才能自动领每日额度（免费额度约 250 句短话）">
            {f.text('voice.breeze.email', {
              size: 'wide',
              placeholder: 'you@example.com',
            })}
          </Row>
          <Row key="pw" label="账号密码" hint="用于自动领取 Breeze 每日额度">
            {f.text('voice.breeze.password', {
              type: 'password',
              placeholder: '不填就不自动领额度',
            })}
          </Row>
          <Row key="ac" label="自动领每日额度" hint="使用 Breeze 云端合成语音时按需领取，失败后至少间隔一小时再试">
            {f.sw('voice.breeze.autoClaim')}
          </Row>
          <BreezeQuota key="quota" b={draft.voice.breeze} toast={toast} />
        </details>
      ),
    ]
  if (id === 'minimax')
    return [
      (() => {
        const m = draft.voice.minimax || {}
        const miss = [
          !String(m.apiKey || '').trim() &&
          !m.apiKeySet &&
          !draft.voice.keyPools?.minimax?.accounts?.some((a) => a.apiKeySet || a.apiKey)
            ? 'API Key'
            : '',
          !String(m.voiceId || '').trim() ? 'Voice ID' : '',
        ].filter(Boolean)
        return miss.length ? (
          <div className="ab-note warn voice-warning">
            {'还差：' +
              miss.join('、') +
              '。不填的话说话会退回 系统语音（照常发声，只是不是 MiniMax 的音色）。'}
          </div>
        ) : null
      })(),
      <Row key="k" label="API Key" hint="MiniMax 开放平台「接口密钥」里创建；只存在本机">
        {f.text('voice.minimax.apiKey', {
          size: 'wide',
          type: 'password',
          placeholder: 'sk-api-…',
        })}
      </Row>,
      <Row key="l" label="开放平台" hint="还没注册就先注册；拿 Key 在「接口密钥」页">
        <div className="ab-flex">
          <a href="https://platform.minimax.cn/console/home" target="_blank" rel="noreferrer">
            注册 / 登录开放平台 ↗
          </a>
          <span className="ab-muted">·</span>
          <a href="https://platform.minimax.cn/audio/voices" target="_blank" rel="noreferrer">
            音色库（试听后复制 Voice ID）↗
          </a>
        </div>
      </Row>,
      <Row
        key="v"
        label="Voice ID"
        hint="音色库右侧「复制 Voice ID」；声音设计 / 复刻拿到的自定义 id 也填这里"
      >
        {f.text('voice.minimax.voiceId', {
          size: 'wide',
          placeholder: 'Chinese (Mandarin)_Soft_Girl',
        })}
      </Row>,
      <details key="tuning" className="ab-voice-options" open>
        <summary>MiniMax 声音与服务设置</summary>
        <Row key="m" label="模型">
          {f.select(
            'voice.minimax.model',
            [
              { value: 'speech-2.8-turbo', label: '2.8 Turbo（快、便宜）' },
              { value: 'speech-2.8-hd', label: '2.8 HD（更细腻）' },
              { value: 'speech-2.6-turbo', label: '2.6 Turbo（没有语气词）' },
              { value: 'speech-2.6-hd', label: '2.6 HD（没有语气词）' },
            ],
          )}
        </Row>
        <Row key="e" label="情绪" hint="选「自动」会按文字判断。">
          {f.select(
            'voice.minimax.emotion',
            [
              { value: 'auto', label: '自动' },
              { value: 'happy', label: '高兴' },
              { value: 'sad', label: '难过' },
              { value: 'angry', label: '生气' },
              { value: 'fearful', label: '害怕' },
              { value: 'disgusted', label: '嫌弃' },
              { value: 'surprised', label: '惊讶' },
              { value: 'calm', label: '平静' },
            ],
          )}
        </Row>
        <Row key="s" label="语速">
          {f.range('voice.minimax.speed', 0.5, 2, 0.05, (v) => (Number(v) || 1).toFixed(2) + '×')}
        </Row>
        <Row key="p" label="语调">
          {f.range(
            'voice.minimax.pitch',
            -12,
            12,
            1,
            (v) => (Number(v) > 0 ? '+' : '') + (Number(v) || 0),
          )}
        </Row>
        <Row key="b" label="服务地址" hint="国内用 api.minimax.cn；海外账号改 api.minimax.io">
          {f.text('voice.minimax.baseUrl', {
            size: 'wide',
            placeholder: 'https://api.minimax.cn',
          })}
        </Row>
      </details>,
    ]
  if (id === 'http')
    return (
      <div className="ab-note ab-flex" style={{ gap: 10, flexWrap: 'wrap' }}>
        <span>其他 HTTP 接口与本地脚本统一在「自定义服务」中配置。</span>
        {go ? (
          <Btn small kind="primary" onClick={() => go('local')}>
            前往自定义服务 →
          </Btn>
        ) : null}
      </div>
    )
  return null
}
