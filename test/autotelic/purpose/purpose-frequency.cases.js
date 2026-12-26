import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync, readFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'

export function registerFrequencyTests({ MIN, makeHub, makePurpose, stateFile, OWNER }, fixture) {
  test('星期分桶：分散度门槛的边界——两桶即生效，单桶再多也不挪', () => {
    const friday = (() => {
      const d = new Date()
      d.setHours(9, 16, 0, 0)
      while (d.getDay() !== 5) d.setDate(d.getDate() + 1)
      return d.getTime()
    })()

    assert.equal(
      fixture.engine.bestReplyWeekdayShift(friday, [0, 0, 0, 1, 30, 0, 0]),
      6 * 24 * 60 * MIN,
      '两桶（哪怕第二桶只有 1 条）就照常偏置',
    )

    assert.equal(
      fixture.engine.bestReplyWeekdayShift(friday, [0, 0, 0, 0, 500, 0, 0]),
      0,
      '单桶 500 条仍不偏置',
    )

    assert.equal(fixture.engine.bestReplyWeekdayShift(friday, [0, 0, 0, 0, 0, 0, 0]), 0)

    assert.equal(
      fixture.engine.bestReplyWeekdayShift(friday, [0, 0, 0, 3, 3, 0, 0]),
      0,
      '总数 6 < minSamples 不偏置',
    )
    assert.equal(
      fixture.engine.bestReplyWeekdayShift(friday, [0, 0, 0, 3, 4, 0, 0]),
      6 * 24 * 60 * MIN,
      '总数 7 达标且分散 → 偏置',
    )
  })

  test('朋友分账：朋友线的直方图与反馈账本落在朋友自己的状态文件里', async () => {
    const FRIEND = '20000011'
    const now = Date.now()
    const rows = Array.from({ length: 6 }, (_, i) => ({
      chatId: `private:${FRIEND}#qq/adapter-onebot`,
      who: 'them',
      uid: FRIEND,
      text: `朋友聊的第 ${i} 件事，想玩游戏`,
      t: now - i * MIN,
    }))
    const hub = makeHub({ reply: '想一起玩吗\n【目的】想一起玩\n【需求】玩\n【状态】完成' })
    hub.chatLogDays = () => ['day1']
    hub.chatLogOf = (day) => rows
    hub.lastPrivateAt = (qq) => (qq === FRIEND ? now : 0)
    const { p } = makePurpose(hub, {
      speakUp: {
        enabled: false,
        awakeFrom: 0,
        awakeTo: 24,
        idleMinutes: 30,
        minIntervalMinutes: 5,
        maxIntervalMinutes: 5,
        maxPerDay: 10,
        nudge: false,
        allow: [FRIEND],
      },
    })

    const friendFile = join(process.env.AURABOT_DATA_DIR, 'purpose', 'friends', `${FRIEND}.json`)
    mkdirSync(join(process.env.AURABOT_DATA_DIR, 'purpose', 'friends'), { recursive: true })
    writeFileSync(friendFile, JSON.stringify(fixture.engine.createPurposeState(now)))
    await p.tick()
    const s = JSON.parse(readFileSync(friendFile, 'utf8'))
    const ownerFile = JSON.parse(readFileSync(stateFile(), 'utf8'))
    assert.ok(
      !ownerFile.replyHoursSeen?.length || ownerFile.replyHoursSeen.length === 0,
      '朋友的素材不进主人直方图',
    )
    assert.ok(
      Array.isArray(s.replyHours) && Array.isArray(s.replyWeekday),
      '朋友状态带自己的分桶字段',
    )
    assert.ok(
      !ownerFile.needFeedback || Object.keys(ownerFile.needFeedback).length === 0,
      '主人的 needFeedback 不被朋友线污染',
    )
  })

  test('素材口：rss-reader 的条目进素材池，朋友线不吃', async () => {
    const now = Date.now()
    const rssModule = {
      materials: () => [
        {
          id: 'rss:https://f|k1',
          title: 'DeepSeek 发布新模型',
          text: '在「某周刊」看到《DeepSeek 发布新模型》。大模型推理提升',
          url: 'https://e/1',
          at: now,
        },
        {
          id: 'rss:https://f|k2',
          title: '新的开源插件',
          text: '在「某周刊」看到《新的开源插件》。装在自己身上会很好用',
          url: 'https://e/2',
          at: now - MIN,
        },
      ],
    }
    const hub = makeHub({
      reply: '我看到一个挺有意思的东西\n【目的】想跟你说说\n【需求】分享\n【状态】完成',
    })
    const { p } = makePurpose(hub, { modules: { 'rss-reader': rssModule } })
    const pv = await p.preview()
    const rss = pv.materials.filter((m) => String(m.text || '').includes('某周刊'))
    assert.ok(rss.length >= 1, `自主上网的条目应进素材池（实际 ${pv.materials.length} 条素材）`)
    assert.equal(rss[0].source, 'feed', '走引擎的外部素材分支')
    assert.ok(/DeepSeek|插件/.test(rss[0].text))

    const broken = makePurpose(hub, {
      modules: {
        'rss-reader': {
          materials: () => {
            throw new Error('炸了')
          },
        },
      },
    })
    const pv2 = await broken.p.preview()
    assert.ok(pv2.materials.length >= 1, '素材口炸了也照常出提示词')

    const plain = await makePurpose(hub).p.preview()
    assert.ok(plain.materials.length >= 1)
  })

  test('代发决断：固定一条工作区会话（system:purpose-broker），不按模块/条目分会话', async () => {
    const hub = makeHub({ reply: '原样' })
    const { p } = makePurpose(hub)

    await p.brokerReview({
      to: `private:${OWNER}#qq/adapter-onebot`,
      text: '抖音日报',
      moduleId: 'douyin',
      itemId: 'i-douyin',
    })
    await p.brokerReview({
      to: `private:${OWNER}#qq/adapter-onebot`,
      text: 'B站周报',
      moduleId: 'bili',
      itemId: 'i-bili',
    })
    await p.brokerReview({
      to: `private:${OWNER}#qq/adapter-onebot`,
      text: '热榜摘要',
      moduleId: 'tophub',
      itemId: 'i-tophub',
    })
    assert.equal(hub.turns.length, 3, '每条都要真的开决断回合（会话窗口里才看得到过程）')
    assert.deepEqual(
      hub.turns.map((t) => t.name),
      ['purpose-broker', 'purpose-broker', 'purpose-broker'],
      '会话名固定，不随模块/条目变',
    )

    assert.deepEqual(
      hub.turns.map((t) => t.title),
      ['目的引擎（代发决断）', '目的引擎（代发决断）', '目的引擎（代发决断）'],
    )
  })

  test('代发决断：会话提示词写明是哪个模块提交的（工作区里看得见来源）', async () => {
    const hub = makeHub({ reply: '原样' })
    const { p } = makePurpose(hub)
    await p.brokerReview({
      to: `private:${OWNER}#qq/adapter-onebot`,
      text: '今天刷到一条视频',
      moduleId: 'douyin',
      itemId: 'x',
    })
    assert.match(hub.turns[0].prompt, /模块「douyin」/, '提示词要交代提交方')
    assert.match(hub.turns[0].prompt, /今天刷到一条视频/, '要把原文本带进会话')
  })

  test('代发决断：记忆里刚记下同样的内容 ≠ 已经跟主人说过（先写记忆再推送的模块不能因此沉默）', async () => {
    const now = Date.now()
    const CONTENT = '刷到条电竞锐评我完全看不懂，可热评有人立flag：IG进决赛就抽十个兄弟喝奶茶'
    const memories = [
      {
        id: 'm-fresh',
        text: '比赛我一个字没看懂，倒被热评那条「进决赛抽十个兄弟喝奶茶」甜到了，这股高兴劲儿比锐评好看多了',
        importance: 0.8,
        at: now - 3000,
        source: 'tool',
      },
      {
        id: 'm-old',
        text: '主人喜欢看我讲刷到的东西',
        importance: 0.7,
        at: now - 3 * 24 * 3600 * 1000,
        source: 'tool',
      },
    ]

    const rows = [
      {
        t: now - 3600000,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        who: '主人',
        uid: OWNER,
        text: '早点睡',
      },
      {
        t: now - 3000000,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        who: 'bot',
        text: '好，你也早点睡',
      },
    ]
    const hub = { ...makeHub({ reply: '原样' }), chatLogDays: () => ['d'], chatLogOf: () => rows }
    const p = fixture.createPurpose({
      socialRandom: () => 0.8,
      getConfig: () => ({
        enabled: true,
        owners: [{ platform: 'qq', userId: String(OWNER) }],
        ownerName: '主人',
        speakUp: {
          enabled: false,
          awakeFrom: 0,
          awakeTo: 24,
          idleMinutes: 30,
          minIntervalMinutes: 5,
          maxIntervalMinutes: 5,
          maxPerDay: 10,
          nudge: false,
        },
        ext: { purpose: { enabled: true, initialDelayMinutes: 1, minMaterials: 0 } },
      }),
      hub,
      log: { info() {}, warn() {}, debug() {} },
      isMuted: () => false,
      mood: () => null,
      memory: () => ({
        list: () => memories,
        recall: () => memories.map((m) => ({ it: m, score: 0.9 })),
        personaPerson: () => null,
      }),
      personaText: () => '爱撒娇的大肥鱼',
    })
    const r = await p.brokerReview({
      to: `private:${OWNER}#qq/adapter-onebot`,
      text: CONTENT,
      moduleId: 'bili',
    })
    assert.equal(r.send, true, '记忆里有同样内容不算说过，不能因此沉默')
    const prompt = hub.turns[0].prompt
    assert.match(prompt, /不等于你已经/, '要明确记忆不等于讲过')
    assert.match(prompt, /先把看到的东西记进记忆，再推送消息/, '要点明浏览模块「先记忆后推送」的顺序')
    assert.match(prompt, /只以【你们最近聊过】/, '要以聊天流水作为说过的依据')
    assert.match(prompt, /刚刚记下的/, '刚写的记忆要标注出来')
    assert.match(prompt, /最近没发过几乎一样的内容/, '要给出「没说过」的硬证据')
  })

  test('代发决断：聊天流水里确实发过类似内容 → 明确提示重复', async () => {
    const now = Date.now()
    const CONTENT = '刷到条电竞锐评我完全看不懂，可热评有人立flag：IG进决赛就抽十个兄弟喝奶茶'
    const rows = [
      {
        t: now - 3000000,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        who: 'bot',
        text: '爸爸，刷到条电竞锐评我完全看不懂，可热评有人立flag：IG进决赛就抽十个兄弟喝奶茶～',
      },
      {
        t: now - 2000000,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        who: '主人',
        uid: OWNER,
        text: '哈哈哈有意思',
      },
    ]
    const hub = { ...makeHub({ reply: '原样' }), chatLogDays: () => ['d'], chatLogOf: () => rows }
    const p = fixture.createPurpose({
      socialRandom: () => 0.8,
      getConfig: () => ({
        enabled: true,
        owners: [{ platform: 'qq', userId: String(OWNER) }],
        ownerName: '主人',
        speakUp: {
          enabled: false,
          awakeFrom: 0,
          awakeTo: 24,
          idleMinutes: 30,
          minIntervalMinutes: 5,
          maxIntervalMinutes: 5,
          maxPerDay: 10,
          nudge: false,
        },
        ext: { purpose: { enabled: true, initialDelayMinutes: 1, minMaterials: 0 } },
      }),
      hub,
      log: { info() {}, warn() {}, debug() {} },
      isMuted: () => false,
      mood: () => null,
      memory: () => ({ list: () => [], recall: () => [] }),
      personaText: () => '',
    })
    await p.brokerReview({
      to: `private:${OWNER}#qq/adapter-onebot`,
      text: CONTENT,
      moduleId: 'bili',
    })
    const prompt = hub.turns[0].prompt
    assert.match(prompt, /最近已经发过很像的话/, '真发过要明确告诉模型')
  })

  test('代发决断：提示词注入人格、心情、相关记忆、人物档案与最近聊天（不再只有一段干巴巴的原文）', async () => {
    const now = Date.now()
    const rows = [
      {
        t: now - 600000,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        who: '主人',
        uid: OWNER,
        text: '今天有点累，先睡了',
      },
      {
        t: now - 300000,
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        who: 'bot',
        text: '好，那你早点休息',
      },
    ]
    const hub = { ...makeHub({ reply: '原样' }), chatLogDays: () => ['d'], chatLogOf: () => rows }
    const memories = [
      { id: 'm1', text: '主人最近在准备一个很重要的面试', importance: 0.9, about: OWNER },
      { id: 'm2', text: '主人喜欢大肥鱼叫他爸爸', importance: 0.8, about: OWNER },
      { id: 'm3', text: '主人说别再半夜发消息吵他', importance: 0.7, about: OWNER },
    ]
    const nudges = []
    const moodChats = []
    const p = fixture.createPurpose({
      socialRandom: () => 0.8,
      getConfig: () => ({
        enabled: true,
        owners: [{ platform: 'qq', userId: String(OWNER) }],
        ownerName: '主人',
        speakUp: {
          enabled: false,
          awakeFrom: 0,
          awakeTo: 24,
          idleMinutes: 30,
          minIntervalMinutes: 5,
          maxIntervalMinutes: 5,
          maxPerDay: 10,
          nudge: false,
        },
        ext: { purpose: { enabled: true, initialDelayMinutes: 1, minMaterials: 0 } },
      }),
      hub,
      log: { info() {}, warn() {}, debug() {} },
      isMuted: () => false,

      mood: () => ({
        contextLine: (chat) => {
          moodChats.push(chat)
          return '（你现在有点低落，因为主人刚说要去睡。这会自然地影响你说话：话少一点、别太闹。）'
        },
        nudge: (d, r) => nudges.push({ d, r }),
      }),
      memory: () => ({
        list: (q) => memories,
        recall: () => memories.map((m) => ({ it: m, score: 0.8 })),
        personaPerson: () => ({ alias: '爸爸', persona: '工作很忙但会陪她', handle: '互相惦记着' }),
      }),
      personaText: () => '她是一条住在 QQ 里的大肥鱼，说话软糯、爱撒娇、偶尔犯傻但很贴心。',
    })
    await p.brokerReview({
      to: `private:${OWNER}#qq/adapter-onebot`,
      text: 'B站上有个「怎么养大肥鱼」的教程',
      moduleId: 'bili',
    })
    const prompt = hub.turns[0].prompt

    assert.match(prompt, /大肥鱼/, '要带人格（她是谁）')
    assert.match(prompt, /软糯|撒娇/, '人格描述要进提示词')

    assert.match(prompt, /有点低落/, '心情 contextLine 要进提示词')
    assert.match(prompt, /别太闹|话少/, '心情对说话风格的影响要进提示词')
    assert.deepEqual(moodChats, [{ chatId: `private:${OWNER}#qq/adapter-onebot` }])

    assert.match(prompt, /面试|爸爸|半夜/, '相关记忆要进提示词')

    assert.match(prompt, /爸爸/, '人物档案（称呼）要进提示词')
    assert.match(prompt, /互相惦记着/, '相处方式要进提示词')

    assert.match(prompt, /今天有点累|早点休息/, '最近的聊天来往要进提示词')

    assert.doesNotMatch(prompt, /下次可开口|剩余额度|额度已用/, '审查上下文不该掺排程与额度')
  })

  test('代发决断：引擎没开时不过目，按原文放行（决断是增强不是新闸门）', async () => {
    const hub = makeHub()
    const { p, cfg } = makePurpose(hub)
    cfg.ext.purpose.enabled = false
    const r = await p.brokerReview({
      to: `private:${OWNER}#qq/adapter-onebot`,
      text: '抖音日报来了',
      moduleId: 'douyin',
    })
    assert.deepEqual(r, { ok: true, send: true, text: '抖音日报来了', reviewed: false })
    assert.equal(hub.turns.length, 0, '不该起决断回合')
  })
}
