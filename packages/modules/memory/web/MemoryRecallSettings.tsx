import React from '../../../../client/core/ui/react.ts'
import { Card, Fold, Row } from '../../../../client/core/ui/ui.ts'
import { AssocPreview } from './People.tsx'

export function MemoryRecallSettings({ f, draft, more, stats, toast }) {
  return (
    <>
      <Card
        title="每轮想起多少"
        desc="每轮回复前，ta 会按对方正在说的话翻出最相关的几条。这里是「想起多少」的调节。"
      >
        <div className="ab-preference-rows">
          <Row
            label="每轮最多直接想起几条"
            hint="「直接命中」的条数上限：按你说的关键词/意思直接对上的那几条。联想不占这个名额。"
          >
            {f.range('memory.recallCount', 0, 12, 1, (v) => v + ' 条')}
          </Row>
          <Row
            label="每轮最多带几条联想"
            hint="「间接想起」的条数上限：从上面那几条往外联想出来的。和直接想起各自独立，最后合在一起交给她。"
          >
            {f.range('memory.assoc.recall', 0, 8, 1, (v) => v + ' 条')}
          </Row>
          <Row
            label="想起总数上限（条）"
            hint="直接 + 联想合起来的总条数；0 = 不额外限制（就等于「直接 N 条 + 联想 M 条」）。调小可以在上下文紧张时封顶。"
          >
            {f.num('memory.recallTotal', { min: 0, max: 24 })}
          </Row>
          <Row
            label="常驻记忆上限（字）"
            hint="每一轮都会带上的长期记忆最多多少字，超了从末尾截断。太小会显得忘事，太大会占上下文；默认 1200，范围 200~4000"
          >
            {f.num('memory.residentMaxChars', { min: 200, max: 4000 })}
          </Row>
        </div>
        <div className="ab-note">
          {'当前效果：每轮最多直接想起 ' +
            (draft.memory.recallCount ?? 6) +
            ' 条 + 联想 ' +
            (draft.memory.assoc?.recall ?? 3) +
            ' 条' +
            ((Number(draft.memory.recallTotal) || 0) > 0
              ? '，总数封顶 ' + draft.memory.recallTotal + ' 条'
              : '（不额外限制总数') +
            '。'}
        </div>
        {more('更多设置', [
          <Row
            key="pp"
            label="私人记忆优先"
            hint="想起相关记忆时，如果没在问 B站、视频、最近看了什么，优先带关于某个人 / 她自己记的；问具体视频时仍先想起视频"
          >
            {f.sw('memory.preferPersonal')}
          </Row>,
          <Row
            key="rm"
            label="召回最低相关度"
            hint="默认 0，沿用原有检索门槛；调高会更挑剔，可能减少想起的线索。人物加分不会把无关内容抬过线，上一句和关联补充也要过线。"
          >
            {f.range('memory.recallMinRelevance', 0, 1, 0.05, (v) => Number(v).toFixed(2))}
          </Row>,
          <Row key="md" label="什么时候自动翻旧账">
            {f.select('memory.recallMode', [
              { value: 'always', label: '每轮都查' },
              { value: 'trigger', label: '提到过去时才查' },
            ])}
          </Row>,
          <Row
            key="tg"
            label="翻旧账的触发词"
            hint="一行一个，也可用逗号分隔；主动查记忆的工具不受影响"
          >
            {f.list('memory.recallTriggers')}
          </Row>,
          <Row
            key="st"
            label="记得刚才聊到哪"
            hint="自主整理私聊时，在同一次请求中更新近期印象，方便接着聊。"
          >
            {f.sw('memory.shortTerm')}
          </Row>,
          <Row key="sh" label="记住最近多久的聊天（小时）">
            {f.num('memory.shortTermHours', { min: 0.1, step: 0.1 })}
          </Row>,
          <Row key="sc" label="刚才的印象最多多少字">
            {f.num('memory.shortTermChars', { min: 1 })}
          </Row>,
        ])}
      </Card>
      <Fold
        title="记忆联想与加深"
        icon="🔗"
        summary={
          '联想 ' +
          (draft.memory.assoc?.hops ?? 2) +
          ' 跳 · 已建 ' +
          (stats && stats.assoc ? stats.assoc : '–') +
          ' 条关联'
        }
      >
        <div className="ab-note">
          联想 =
          按意思把相关的事连起来（「睡不好」能带出「熬夜」，再带出「考试焦虑」），靠本地向量建边，不花钱、不联网。A→B→C
          就是「多跳」，下面能调跳数和总量上限，防止无限套娃。记忆加深 =
          常被想起的事（含被联想带出来的）慢慢变重要、档位往上走。
        </div>
        {stats &&
        stats.vectorLocal?.wanted &&
        !stats.vectorLocal.ready &&
        draft.memory.assoc?.enabled !== false
          ? [
              <div className="ab-note">
                ⚠️
                记忆联想现在还没生效：本地向量模型还没就绪（记忆本身仍能按关键词找）。模型第一次用到时会自动下载（约
                23 MB），就绪后会自动开始建关联，不用再改设置。
              </div>,
            ]
          : []}
        {stats &&
        stats.vectorLocal?.wanted &&
        stats.vectorLocal.ready &&
        stats.assoc === 0 &&
        stats.count > 0 &&
        draft.memory.assoc?.enabled !== false
          ? [
              <div className="ab-note">
                {'⏳ 还没有可用的关联：已经有 ' +
                  stats.count +
                  ' 条记忆，系统会在下一分钟自动建边。'}
              </div>,
            ]
          : []}
        <div className="ab-preference-rows">
          <Row
            label="记忆联想"
            hint={
              '已建 ' +
              (stats && stats.assoc ? stats.assoc : '–') +
              ' 条关联' +
              (stats && stats.assocAt
                ? '（' + new Date(stats.assocAt).toLocaleString() + ' 更新）'
                : '')
            }
          >
            {f.sw('memory.assoc.enabled')}
          </Row>
          <Row label="多条相似才算关联" hint="余弦相似度门槛，越高连得越少越准；默认 45%">
            {f.range('memory.assoc.minSim', 0.3, 0.9, 0.05, (v) => Math.round(v * 100) + '%')}
          </Row>
          <Row
            label="联想跳数"
            hint="0 关、1 = A→B、2 = A→B→C（默认）、3 最多。再高就是套娃，已封顶。条数上限在上面「每轮最多带几条联想」里调"
          >
            {f.select(
              'memory.assoc.hops',
              [0, 1, 2, 3].map((value) => ({ value, label: value ? value + ' 跳' : '关' })),
            )}
          </Row>
        </div>
        {more('更多设置', [
          <Row key="al" label="每条最多连几条" hint="度上限，防止一条记忆连到半个库">
            {f.num('memory.assoc.limit', { min: 1, max: 8 })}
          </Row>,
          <Row
            key="hd"
            label="每多跳一次打几折"
            hint="跳得越远越不可信，分数乘以这个系数；默认 55%"
          >
            {f.range('memory.assoc.hopDecay', 0.1, 1, 0.05, (v) => Math.round(v * 100) + '%')}
          </Row>,
          <Row
            key="tg"
            label="记忆加深（行为驱动升档）"
            hint="被想起来的次数和天数够了，重要程度慢慢涨、档位往上走"
          >
            {f.sw('memory.tierGrow.enabled')}
          </Row>,
          <Row
            key="ah"
            label="联想带出的记忆也算想起（次/天）"
            hint="几次联想折算成「想起来一天」。2 = 联想两次算一次想起（比直接命中轻）；1 = 一样重"
          >
            {f.num('memory.tierGrow.assocPerHitDay', { min: 1, max: 20 })}
          </Row>,
          <Row
            key="pd"
            label="被反复想起后每天涨多少"
            hint="默认 0.02/天；要到下面「最少想起几天」才会计入"
          >
            {f.num('memory.tierGrow.perDay', { min: 0, max: 0.2, step: 0.01 })}
          </Row>,
          <Row
            key="mh"
            label="最少想起几天才开始算"
            hint="默认 3 天；偶然想起一两次不该把她记的事推到重要档"
          >
            {f.num('memory.tierGrow.minHitDays', { min: 0, max: 60 })}
          </Row>,
          <Row
            key="cp"
            label="重要程度上限"
            hint="自动加深的天花板，留一点空间给模型标过的重要记忆；默认 0.85"
          >
            {f.range('memory.tierGrow.cap', 0, 1, 0.05, (v) => Math.round(v * 100) + '%')}
          </Row>,
          <Row key="t2" label="升到「一般」需要想起的天数" hint="默认 5 天，需同时满足重要度要求。">
            {f.num('memory.tierGrow.tier2.hitDays', { min: 0, max: 365 })}
          </Row>,
          <Row key="t2imp" label="升到「一般」的最低重要度" hint="默认 60%">
            {f.range('memory.tierGrow.tier2.imp', 0, 1, 0.05, (v) => Math.round(v * 100) + '%')}
          </Row>,
          <Row key="t3" label="升到「重要」需要想起的天数" hint="默认 10 天，需同时满足重要度要求。">
            {f.num('memory.tierGrow.tier3.hitDays', { min: 0, max: 365 })}
          </Row>,
          <Row key="t3imp" label="升到「重要」的最低重要度" hint="默认 75%">
            {f.range('memory.tierGrow.tier3.imp', 0, 1, 0.05, (v) => Math.round(v * 100) + '%')}
          </Row>,
          <AssocPreview key="ap" toast={toast} />,
        ])}
      </Fold>
    </>
  )
}
