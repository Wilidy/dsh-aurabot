import styles from './panel.css'
import { accountName } from '../../../../client/core/ui/bot-account.ts'
import React, { useState, useEffect } from '../../../../client/core/ui/react.ts'
import { getCached } from '../../../../client/core/api/api.ts'
import { modOn } from '../../../../client/core/nav.ts'
import { pct, setPath } from '../../../../client/core/ui/format.ts'
import {
  Card,
  FaceMapCard,
  Range,
  Row,
  Seg,
  Select,
  useField,
} from '../../../../client/core/ui/ui.ts'
import { Library } from './Library.tsx'
import { StickerCell } from './StickerCell.tsx'
import { PersonaGallery } from './PersonaGallery.tsx'
import { NamingSettings } from './NamingSettings.tsx'

const REACT_MOOD_BANDS = [
  ['85 以上', 1.6],
  ['70–84', 1.25],
  ['50–69', 1],
  ['35–49', 0.5],
  ['35 以下', 0.3],
]

const collectors = [
  { value: 'trusted', label: '权限 4 及以上' },
  { value: 'owner', label: '仅主人' },
  { value: 'all', label: '全部人' },
  { value: 'privateWhitelist', label: '私聊白名单的人' },
]

function Stickers(props) {
  const [tab, setTab] = useState('settings')
  const [openedLibrary, setOpenedLibrary] = useState(false)
  return (
    <div className="ab-grid ab-stickers-panel">
      <style>{styles}</style>
      <div className="ab-page-tabs">
        <Seg
          sliding
          tabs={{ label: '图库插件', id: 'stickers' }}
          value={tab}
          onChange={next => {
            if (next === 'library') setOpenedLibrary(true)
            setTab(next)
          }}
          options={[
            { value: 'settings', label: '表情设置' },
            { value: 'library', label: '账号表情库' },
            { value: 'gallery', label: '人格图库' },
          ]}
        />
      </div>
      <div role="tabpanel" id="stickers-panel-settings" aria-labelledby="stickers-tab-settings" hidden={tab !== 'settings'}>
        <StickerPreferences {...props} />
      </div>
      <div role="tabpanel" id="stickers-panel-library" aria-labelledby="stickers-tab-library" hidden={tab !== 'library'}>
        {openedLibrary && <AccountLibrary active={tab === 'library'} st={props.st} toast={props.toast} />}
      </div>
      {tab === 'gallery' && (
        <div role="tabpanel" id="stickers-panel-gallery" aria-labelledby="stickers-tab-gallery">
          <PersonaGallery toast={props.toast} />
        </div>
      )}
    </div>
  )
}

function StickerPreferences({ st, draft, setDraft }) {
  const moodEnabled = modOn(st, 'mood')
  const f = useField(draft, setDraft)

  const [models, setModels] = useState(null)
  useEffect(() => {
    getCached('/models')
      .then((r) => setModels(r.list || []))
      .catch(() => setModels([]))
  }, [])
  const cm = (draft.stickers && draft.stickers.captionModel) || {}
  const cmKey = cm.provider && cm.model ? cm.provider + '::' + cm.model : ''
  const cmHit = cmKey && models ? models.find((m) => m.provider + '::' + m.model === cmKey) : null
  const pickCaptionModel = (v) => {
    const [p, ...rest] = String(v || '').split('::')
    setDraft(
      setPath(
        setPath(draft, 'stickers.captionModel.provider', v ? p : ''),
        'stickers.captionModel.model',
        v ? rest.join('::') : '',
      ),
    )
  }
  return (
    <div className="ab-grid">
      <Card
        className="ab-sticker-preferences"
        title="表情包"
        right={f.sw('stickers.enabled')}
        desc="模型按角色和画面选择表情。存入本账号图库的图片也可能发到该账号的其他私聊和群聊。"
      >
        <Row
          label="自动配表情的概率"
          hint="模型最终只回复文字时，按此概率从当前机器人的图库补一张表情。多条文字只抽一次。中途进度、代码块、已有媒体或没有可用素材时不补。"
        >
          {f.percent('stickers.autoChance')}
        </Row>
        <Row
          label="回复里的表情也受概率限制"
          hint="关闭时保留模型自己选的表情。开启后按上方概率决定是否保留，未抽中时仍发送正文，不再补图。单独调用工具发表情不受影响。"
        >
          {f.sw('stickers.limitTagged', { title: '回复里的表情也受概率限制' })}
        </Row>
        {draft.stickers.limitTagged ? (
          <Row
            label="纯表情或提到图片时保留（实验性）"
            hint="只发表情，或正文命中“图、表情、一张、看看”等词时保留；其余按概率。关键词匹配可能误判。"
          >
            {f.sw('stickers.keywordExemption', {
              title: '纯表情或提到图片时保留（实验性）',
            })}
          </Row>
        ) : null}
        <Row
          label="收到已识别的表情包时"
          hint="仅描述最省视觉用量。没有有效描述时仍提供原图。关闭偷表情后也能复用描述，普通照片和截图不受影响。"
        >
          <Select
            value={draft.stickers.receiveMode ?? 'description'}
            onChange={(v) => setDraft(setPath(draft, 'stickers.receiveMode', v))}
            options={[
              { value: 'description', label: '仅提供文字描述' },
              { value: 'both', label: '同时提供描述和原图' },
              { value: 'original', label: '始终提供原图' },
            ]}
          />
        </Row>
        <Row label="偷表情" hint="自动收藏收到的表情包，普通图片另行设置。">
          {f.sw('stickers.collect')}
        </Row>
        <Row
          label="主动挑选普通图片"
          hint="只允许模型从主人（权限 4 及以上）的私聊中挑选梗图，每轮最多一张，与偷表情共用小时额度。默认补白成方形发送，原图保留。"
        >
          {f.sw('stickers.autoPickImages')}
        </Row>
        <Row
          label="允许收藏的来源"
          hint="手动和自动收藏都遵循下方的来源范围。主动挑图只限主人私聊。"
        >
          <div className="ab-sticker-mode">{f.choices('stickers.collectWho', collectors)}</div>
        </Row>
        <div className="ab-sticker-sources">
          <Row label="从群里收藏">{f.sw('stickers.fromGroups')}</Row>
          <Row label="从私聊收藏">{f.sw('stickers.fromPrivate')}</Row>
        </div>
        <Row
          label="普通图片同步至 QQ 收藏"
          hint="默认仅保存到本地图库。开启后，新收藏的普通图片也会上传原图到 QQ 收藏夹。"
        >
          {f.sw('stickers.syncImages')}
        </Row>
        <Row label="每小时最多收（张）" hint="偷表情与主动挑图共用，手动收藏不占额度。">
          {f.num('stickers.maxPerHour', { min: 0 })}
        </Row>
        <Row
          label="表情库最多存（张）"
          hint="平台收藏表情有数量上限，满了就收不进去了。超过这个数会自动清掉最少用的偷来的表情（你自己加的不会动）"
        >
          {f.num('stickers.maxLibrary', { min: 20, max: 2000 })}
        </Row>
        <Row
          label="收录时整理画面"
          hint="为每张图生成十字以内的画面描述，并识别主体、分类和标签。动图以关键帧识别，发送时使用原 GIF。"
        >
          {f.sw('stickers.caption')}
        </Row>
        <Row
          label="整理图库的视觉模型"
          hint="留空使用聊天模型，也可以为图片整理单独指定一个支持视觉的模型。"
        >
          <Select
            value={cmKey}
            options={[
              {
                value: '',
                label: '跟随聊天模型',
                desc: '和「模型」页选的一样',
              },
            ].concat(
              (models || []).map((m) => ({
                value: m.provider + '::' + m.model,
                label:
                  m.name +
                  (m.vision === true ? '（能看图）' : m.vision === false ? '（不看图）' : ''),
                desc: m.provider,
                group: m.provider,
              })),
            )}
            onChange={pickCaptionModel}
          />
          {models === null ? <span className="ab-muted ab-small">{' 正在查模型…'}</span> : null}
          {cmHit && cmHit.vision === false ? (
            <span className="ab-small sticker-warning">{' 这个模型看不了图，起名会被跳过'}</span>
          ) : null}
        </Row>
      </Card>
      <NamingSettings st={st} draft={draft} setDraft={setDraft} />
      <Card
        title="贴表情"
        right={f.sw('stickers.react')}
        desc="默认开启。QQ 仅支持群消息。主动概率为 0% 时仍可按指令贴表情。"
      >
        <Row
          label="主动贴表情的概率"
          hint={'默认 0%，与自动配表情独立。' + (moodEnabled ? '调高后，实际概率会随心情变化。' : '')}
        >
          <Range
            min={0}
            max={100}
            value={pct(draft.stickers.reactChance ?? 0)}
            onChange={(v) => setDraft(setPath(draft, 'stickers.reactChance', v / 100))}
            fmt={(v) => v + '%'}
          />
        </Row>
        {moodEnabled && <Row
          label="概率表"
          hint="实际概率 = 拖拽条的值 × 心情系数（心情越高越爱贴；超过 100% 就是必贴）"
        >
          {(() => {
            const base = Number(draft.stickers.reactChance ?? 0) || 0
            return (
              <table className="sticker-probabilities">
                <thead>
                  <tr>
                    <th scope="col">心情</th>
                    <th scope="col">系数</th>
                    <th scope="col">实际概率</th>
                  </tr>
                </thead>
                <tbody>
                  {REACT_MOOD_BANDS.map(([label, mult]) => (
                    <tr key={label}>
                      <td>{label}</td>
                      <td>{mult}×</td>
                      <td>{Math.min(100, Math.round(base * Number(mult) * 1000) / 10)}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )
          })()}
        </Row>}
        <Row label="每小时上限" hint="每个会话单独算，免得在热闹的群里刷屏">
          {f.range('stickers.reactMaxPerHour', 0, 60, 1, (v) => v + ' 次')}
        </Row>
      </Card>
      <FaceMapCard sources={st?.faceMaps || []} />
    </div>
  )
}

function AccountLibrary({ active, st, toast }) {
  const [selected, setSelected] = useState('')
  const persona = st.config?.persona?.current || 'dafeiyu'
  const naming = !!st.config?.stickers?.naming?.[persona]?.enabled
  const accounts = (st.connections || []).filter((row) => row.platform && row.platform !== 'sandbox' && row.id && row.selfId)
  const options = accounts.map((row) => ({
    value: new URLSearchParams({
      platform: row.platform,
      botId: row.id,
      selfId: row.selfId,
    }).toString(),
    label: row.platform + ' · ' + accountName(row, accounts),
  }))
  const scope = options.some((o) => o.value === selected)
    ? selected
    : options[0]?.value || ''
  return (
    <Card title="账号表情库">
      {options.length ? (
        <div className="ab-flex">
          <span>机器人账号</span>
          <Select
            ariaLabel="表情库所属机器人"
            value={scope}
            placeholder="请选择机器人"
            options={options}
            onChange={setSelected}
          />
        </div>
      ) : (
        <p className="ab-muted">接入机器人后即可管理它的表情。</p>
      )}
      {scope && <Library key={[scope, persona, naming].join(':')} scope={scope}
        active={active} toast={toast} namingEnabled={naming} />}
    </Card>
  )
}

export { Stickers, StickerCell }
