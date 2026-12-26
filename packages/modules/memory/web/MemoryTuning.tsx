import React from '../../../../client/core/ui/react.ts'
import { setPath } from '../../../../client/core/ui/format.ts'
import { Btn, Fold, Row } from '../../../../client/core/ui/ui.ts'

export function MemoryTuning({ more, stats, f, draft, toast, setDraft, post, load, q }) {
  return more('高级调优', [
    <Fold
      key="vec"
      title="向量检索（实验性）"
      icon="🧭"
      summary={
        stats ? '已同步 ' + (stats.vector || 0) + ' / ' + (stats.count || 0) + ' 条' : ''
      }
    >
      <div className="ab-note">
        默认关闭。打开后可以按意思找记忆：推荐用自带的本地小模型（纯离线、不联网、不花钱）；也可以改成自己的在线服务，那时会把记忆文字和查询文字发给你填的地址。
      </div>
      {stats?.vectorLastError && stats.vectorLastErrorAt != null ? (
        <div className="ab-note">
          {'最近失败（' +
            new Date(stats.vectorLastErrorAt).toLocaleString() +
            '）：' +
            stats.vectorLastError}
        </div>
      ) : null}
      <Row
        label="向量检索（实验性）"
        hint={
          '补充按意思找记忆；已同步 ' +
          (stats ? stats.vector || 0 : '–') +
          ' 条（可刷新页面查看）'
        }
      >
        {f.sw('memory.vector.enabled')}
      </Row>
      <Row label="检索方式" hint="本地模型不用联网；在线服务需要自己准备兼容 OpenAI 的接口">
        {f.select('memory.vector.mode', [
          { value: 'local', label: '本地模型（离线）' },
          { value: 'remote', label: '在线服务' },
        ])}
      </Row>
      {draft.memory.vector?.mode === 'remote'
        ? [
            <Row label="服务预设" hint="只是帮你填地址和模型，填完还能改">
              {f.select(
                'memory.vector.provider',
                [
                  { value: 'siliconflow', label: '硅基流动' },
                  { value: 'ark', label: '火山方舟（豆包）' },
                  { value: 'openai', label: 'OpenAI' },
                  { value: 'ollama', label: '本地 Ollama' },
                  { value: 'custom', label: '其他兼容服务' },
                ],
              )}
              <Btn
                small
                kind="ghost"
                onClick={() => {
                  const p = draft.memory.vector?.provider || 'siliconflow'
                  const preset = {
                    siliconflow: ['https://api.siliconflow.cn/v1', 'BAAI/bge-m3'],
                    ark: [
                      'https://ark.cn-beijing.volces.com/api/v3',
                      'doubao-embedding-large-text-250515',
                    ],
                    openai: ['https://api.openai.com/v1', 'text-embedding-3-small'],
                    ollama: ['http://127.0.0.1:11434/v1', 'bge-m3'],
                  }[p]
                  if (!preset) return toast('自定义服务请自己填地址和模型')
                  let next = setPath(draft, 'memory.vector.baseUrl', preset[0])
                  next = setPath(next, 'memory.vector.model', preset[1])
                  setDraft(next)
                }}
              >
                填入推荐值
              </Btn>
            </Row>,
            <Row label="服务地址" hint="OpenAI 兼容接口根地址，一般以 /v1 结尾；方舟是 /api/v3">
              {f.text('memory.vector.baseUrl', {
                size: 'wide',
                placeholder: 'https://api.siliconflow.cn/v1',
              })}
            </Row>,
            <Row label="模型" hint="硅基 BAAI/bge-m3；方舟填控制台开通的 doubao-embedding-*">
              {f.text('memory.vector.model', { size: 'wide', placeholder: 'BAAI/bge-m3' })}
            </Row>,
            <Row label="API Key" hint="使用本地服务时可留空">
              {f.text('memory.vector.apiKey', {
                type: 'password',
                placeholder: '没有就留空',
              })}
            </Row>,
            <Row
              label="自定义请求头"
              hint="一行一个「Key: Value」；给 OneAPI/NewAPI 之类加额外头。填了 Authorization 就不再自动加 Bearer"
            >
              {f.area('memory.vector.headers', {
                size: 'wide',
                rows: 2,
                placeholder: 'X-Api-Key: ...',
              })}
            </Row>,
            <Row
              label="向量维度"
              hint="0 = 不传；Qwen3 / OpenAI 的 MRL 模型可以截断，改完建议重建索引"
            >
              {f.num('memory.vector.dimensions', { min: 0, max: 8192 })}
            </Row>,
            <Row label="每批多少条" hint="方舟等单次 input 上限小，默认 10；本地服务可以调大">
              {f.num('memory.vector.batchSize', { min: 1, max: 64 })}
            </Row>,
            <Row label="查询超时" hint="超过就这一轮先用关键词，不拖慢回复">
              {f.num('memory.vector.queryTimeoutMs', { min: 500, max: 15000, step: 500 })}
            </Row>,
            <div className="ab-flex" style={{ marginTop: 6 }}>
              <Btn
                small
                onClick={async () => {
                  const r = await post('/memory/vector/test', { text: '今天想吃白米饭' })
                  toast(r.ok ? `向量正常：${r.dims} 维，用时 ${r.ms}ms` : r.message)
                  await load(q)
                }}
              >
                测试
              </Btn>
              <Btn
                small
                kind="ghost"
                onClick={async () => {
                  toast('正在按已保存的设置重建，条数多会分批…')
                  const r = await post('/memory/vector/rebuild', {})
                  toast(r.message)
                  setTimeout(() => load(q), 1500)
                }}
              >
                重建索引
              </Btn>
            </div>,
            <div className="ab-muted ab-small">
              「测试」用已保存的设置；改完先点顶部「保存设置」，再测试/重建。
            </div>,
          ]
        : [
            <div className="ab-note">
              本地模型：bge-small-zh-v1.5（512 维），第一次使用时自动下载（约 23
              MB，存到插件数据目录的 models
              文件夹）。没装向量运行时会自动退回关键词检索，不影响其他功能。
            </div>,
            ...(stats && stats.vectorModel && stats.vectorModel.running
              ? [
                  <div className="ab-note">
                    {'⏳ 正在下载本地模型：' +
                      (stats.vectorModel.file || '准备中') +
                      '（' +
                      Math.round((stats.vectorModel.bytes || 0) / 1048576) +
                      ' MB）。下完会自动开始建索引，期间先按关键词找记忆。'}
                  </div>,
                ]
              : []),
            ...(stats && stats.vectorModel && stats.vectorModel.error && !stats.vectorReady
              ? [
                  <div className="ab-note">
                    {'⚠️ ' +
                      stats.vectorModel.error +
                      '。现在会按关键词找记忆，装好模型后会自动开始索引；也可以自己把 model_int8.onnx / vocab.txt 放进数据目录的 models 文件夹。'}
                  </div>,
                ]
              : []),

            ...(stats &&
            stats.vectorLocal?.wanted &&
            !stats.vectorLocal.ready &&
            !(stats.vectorModel && stats.vectorModel.running) &&
            !(stats.vectorModel && stats.vectorModel.error) &&
            draft.memory.vector?.enabled
              ? [
                  <div className="ab-note">
                    ⏳
                    本地模型还没下载好：记忆能用（按关键词找），但「记忆联想」要等模型就绪才会生效。第一次用到时会自动下载（约
                    23 MB），下一分钟开始。
                  </div>,
                ]
              : []),
            ...(draft.memory.vector?.enabled &&
            stats &&
            (stats.vector || 0) === 0 &&
            (stats.count || 0) > 0 &&
            stats.vectorReady
              ? [
                  <div className="ab-note">
                    {'⏳ 等待开始建索引：' +
                      (stats.count || 0) +
                      ' 条记忆还没同步，下一分钟会自动开始。'}
                  </div>,
                ]
              : []),
            ...(draft.memory.vector?.enabled &&
            (stats
              ? (stats.vector || 0) < (stats.count || 0) && (stats.vector || 0) > 0
              : false)
              ? [
                  <div className="ab-note">
                    {'⏳ 正在后台建立索引：' +
                      (stats.vector || 0) +
                      ' / ' +
                      (stats.count || 0) +
                      ' 条。分批进行，不影响聊天；索引没建完时先按关键词找记忆。'}
                  </div>,
                ]
              : []),
            <div className="ab-note">空间占用约每万条记忆 26 MB；换模型后需要重新索引。</div>,
          ]}
    </Fold>,

    <Fold title="重排候选（Reranker，可选）" icon="🎯">
      <div className="ab-note">
        语义检索会多取一些候选，再由重排模型按「查询 +
        记忆」逐条打分，取最相关的几条进提示词。默认关；地址/Key 留空会复用 embedding
        服务。超时或失败自动保留原顺序，不影响回复。
      </div>
      <Row label="启用重排" hint="只在已经通过群聊/人物权限过滤的候选上跑">
        {f.sw('memory.rerank.enabled')}
      </Row>
      <Row label="服务地址" hint="留空复用 embedding 的地址">
        {f.text('memory.rerank.baseUrl', {
          size: 'wide',
          placeholder: 'https://api.siliconflow.cn/v1',
        })}
      </Row>
      <Row label="重排模型">
        {f.text('memory.rerank.model', {
          size: 'wide',
          placeholder: 'BAAI/bge-reranker-v2-m3',
        })}
      </Row>
      <Row label="API Key" hint="留空复用 embedding 的 Key">
        {f.text('memory.rerank.apiKey', { type: 'password', placeholder: '没有就留空' })}
      </Row>
      <Row label="取前多少条候选重排">
        {f.num('memory.rerank.topN', { min: 2, max: 50 })}
      </Row>
      <Row label="超时多少毫秒放弃">
        {f.num('memory.rerank.timeoutMs', { min: 500, max: 10000 })}
      </Row>
      <div className="ab-flex" style={{ marginTop: 6 }}>
        <Btn
          small
          onClick={async () => {
            const r = await post('/memory/rerank/test', { text: '主人喜欢吃什么' })
            if (r.moduleOff) toast('重排接口还没生效：把 DSH 完全退出再打开，不是刷新页面')
            else
              toast(
                r.ok ? `重排正常：${r.model}，最高分 ${Number(r.score).toFixed(3)}` : r.message,
              )
          }}
        >
          测试重排
        </Btn>
      </div>
      <div className="ab-muted ab-small">
        重排只处理已经通过群聊/人物权限过滤的候选，不会看到不该带出的记忆。
      </div>
    </Fold>,

    more('人物与群印象', [
      <Row
        key="oa"
        label="只记住有交集的人"
        hint="只给私聊过、在群里 @ 她、回复她或被她回复过的人，以及好友和白名单朋友建立人物记忆。路过群友不占位置，群里的公共事情照常记；已有画像保留。"
      >
        {f.sw('memory.profileOnlyAcquainted')}
      </Row>,
      <Row
        key="ds"
        label="讨厌的人说话时不接的几率"
        hint="消息仍会看到和记住；0% 表示照常回复，主人和一起说话的其他人不受影响"
      >
        {f.range('memory.dislikeSilence', 0, 1, 0.05, (v) => Math.round(v * 100) + '%')}
      </Row>,
      <Row key="fc" label="每项人物印象最多多少字">
        {f.num('memory.profileFieldChars', { min: 0 })}
      </Row>,
      <Row key="pp" label="群里最多带几个人的画像">
        {f.num('memory.profilePeople', { min: 0 })}
      </Row>,
      <Row key="pc" label="人物画像总字数上限">
        {f.num('memory.profileChars', { min: 0 })}
      </Row>,
      <Row key="ci" label="记住群印象" hint="包括短期话题见闻，主人私聊也可以回忆授权群的近况">
        {f.sw('memory.chatImpression')}
      </Row>,
      <Row key="cc" label="群印象字数上限">
        {f.num('memory.chatImpressionChars', { min: 0 })}
      </Row>,
    ]),

    <Fold title="分层记忆与遗忘" icon="📚">
      <Row
        label="压缩旧聊天和记忆"
        hint="开启后，过期流水留到手动整理时先压成梗概，成功后再清理原文。"
      >
        {f.sw('memory.gistEnabled')}
      </Row>
      <Row label="梗概过多少天变成印象">{f.num('memory.gistDays', { min: 0 })}</Row>
      <Row label="印象保留多少天">{f.num('memory.impressionDays', { min: 0 })}</Row>
      <Row label="每天最多压缩多少批" hint="压缩同时占用下面的每日整理批次">
        {f.num('memory.gistDailyBatches', { min: 0 })}
      </Row>
      <Row label="每天整理和压缩共用批次">
        {f.num('memory.extractDailyBatches', { min: 0 })}
      </Row>
      {(stats?.factTiers || [])
        .filter((t) => t.days !== null)
        .map((t) => (
          <Row key={t.id} label={t.label + '事实保留多少天'}>
            {f.num('memory.tierDays.' + t.id, { min: 0 })}
          </Row>
        ))}
      <Row
        label="忘得多快（天）"
        hint="默认 20 天。数值越小忘得越快、越像真人：8 左右时一天后剩七成、一个月后基本淡忘；20 时普通记忆约两个月才淡掉。重要度 0.6 以上的和永久档不受影响。"
      >
        {f.num('memory.retentionBase', { min: 1, max: 365 })}
      </Row>
      <Row
        label="把细节浓缩成长期印象"
        hint="具体的事慢慢淡忘，留下更概括的关系和感受（比如「主人很疼她，总惦记她爱吃的东西」）。这些印象不会被自动整理改掉，也不会过期；手动加的和你自己总结的不会被压缩。每次整理最多多两次模型调用，默认开。"
      >
        {f.sw('memory.compress')}
      </Row>
      <Row
        label="多久以前的事开始浓缩（天）"
        hint="这些天以前的琐碎记忆才会被概括；最近的事先留着具体细节。默认 14 天"
      >
        {f.num('memory.compressAfterDays', { min: 1, max: 365 })}
      </Row>
    </Fold>,
  ])
}
