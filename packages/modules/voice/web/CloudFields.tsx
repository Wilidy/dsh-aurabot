import { PasswordInput } from '../../../../client/core/ui/PasswordInput.tsx'
import React, { useState, Fragment } from '../../../../client/core/ui/react.ts'
import { get } from '../../../../client/core/api/api.ts'
import { setPath } from '../../../../client/core/ui/format.ts'
import { Btn, Row, Select } from '../../../../client/core/ui/ui.ts'
import { BreezeVoices, BreezeQuota, VolcanoVoice } from './CloudVoices.tsx'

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

export function cloudFields({ id, draft, setDraft, f, toast }) {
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
  if (id === 'volcano')
    return (
      <VolcanoVoice
        draft={draft}
        setDraft={setDraft}
      />
    )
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
  if (id === 'http') return <p className="ab-note">旧接口继续按已保存的配置运行。新增供应商请在所在分组添加语音插件。</p>
  return null
}
