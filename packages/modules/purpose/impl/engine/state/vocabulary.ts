import {
  DEFAULT_EMOTIONS,
  emotionLabels,
  emotionProfiles,
  profileOf,
  resolveEmotion,
} from '../../../../../../src/persona/emotions.ts'

export const DESIRE_RE = /想玩|想吃|想买|想去|想要|好想|想试试|想学|求推荐|求带/
export const PLAN_RE =
  /明天|后天|周末|下周|考试|面试|加班|出差|回家|生日|旅行|医院|搬家|开会|比赛|约会|放假|开学/
export const QUESTION_RE = /[?？]|吗|呢|怎么|为什么|有没有|要不要|能不能|是不是|咋/
export const PROMISE_RE = /回头|下次|改天|待会|晚点|明天|之后|再聊|再告诉|再说/

export const PURPOSE_NEEDS = Object.freeze([
  'play',
  'learn',
  'install',
  'connect',
  'care',
  'share',
  'identity',
  'create',
  'consume',
])

export const NEED_LABELS = Object.freeze({
  play: '玩',
  learn: '学',
  install: '装',
  connect: '陪',
  care: '关心',
  share: '分享',
  identity: '自我',
  create: '创作',
  consume: '体验',
})

export const ACTION_LABELS = Object.freeze({
  share: '分享',
  ask: '索取',
  invite: '邀请',
  confide: '倾诉',
  follow: '追问',
  curiosity: '好奇',
})

export const EMOTION_LABELS = emotionLabels(DEFAULT_EMOTIONS)

export const EMOTION_PROFILES = emotionProfiles(DEFAULT_EMOTIONS)

export function emotionProfile(emotion, emotions = DEFAULT_EMOTIONS) {
  return profileOf(emotions, emotion)
}

export function emotionLabelFor(emotions, emotion) {
  if (!emotion) return ''
  const labels = emotionLabels(emotions)
  if (labels[emotion]) return labels[emotion]
  const resolved = resolveEmotion(emotions, emotion)
  return resolved ? labels[resolved] || '' : ''
}

export const DEFAULT_DRIVES = Object.freeze({
  play: 0.2,
  learn: 0.12,
  install: 0.1,
  connect: 0.28,
  care: 0.22,
  share: 0.2,
  identity: 0.14,
  create: 0.05,
  consume: 0.05,
})

export const NEED_WORDS = Object.freeze({
  play: [
    '游戏',
    '玩',
    '联机',
    '开黑',
    '副本',
    '抽卡',
    '主机',
    'steam',
    'switch',
    '手游',
    '桌游',
    '比赛',
    '攻略',
    '怎么玩',
    'mod',
    '皮肤',
  ],
  learn: [
    '教程',
    '原理',
    '解析',
    '知识',
    '课程',
    '论文',
    '科普',
    '技巧',
    '拆解',
    '学会',
    '怎么做到',
    '为什么',
  ],
  install: [
    '插件',
    '安装',
    '配置',
    '部署',
    '工具',
    '软件',
    '更新',
    '扩展',
    '源码',
    'harness',
    'dsh',
    '装好',
    '装上',
    '装个',
    '想装',
  ],
  connect: [
    '主人',
    '陪',
    '寂寞',
    '孤独',
    '抱',
    '亲',
    '喜欢',
    '爱',
    '关系',
    '一起',
    '聊天',
    '晚安',
    '早安',
    '想你',
  ],
  care: [
    '面试',
    '考试',
    '加班',
    '累',
    '生病',
    '医院',
    '压力',
    '难过',
    '开心',
    '吃饭',
    '睡觉',
    '工作',
    '休息',
  ],
  share: ['好笑', '离谱', '可爱', '好看', '梗', '笑死', '分享', '给你看', '有趣', '震撼', '绝了'],
  identity: ['ai', '机器人', '人机', '意识', '记忆', '自我', '是谁', '模型', '人格', '灵魂'],
  create: ['写文', '画画', '二创', '剪辑', '编曲', '做视频', '手工', '创作', '拍'],
  consume: ['想吃', '想喝', '想买', '想去', '展览', '店', '旅行', '门票', '礼物', '好吃', '好喝'],
})

export const PERSONA_WORDS = Object.freeze({
  play: ['游戏', '爱玩', '贪玩', '娱乐', '二次元', '番剧', '梗', '好玩', '轻松'],
  learn: ['好奇', '好学', '学习', '研究', '知识', '技术', '原理', '聪明', '思考'],
  install: ['技术', '插件', '工具', '动手', '折腾', '配置', '代码', 'dsh', 'harness'],
  connect: ['黏人', '粘人', '怕孤独', '寂寞', '陪伴', '依赖', '亲近', '撒娇', '想主人', '缺爱'],
  care: ['温柔', '关心', '体贴', '照顾', '心软', '共情', '在意'],
  share: ['话多', '话痨', '分享', '表达', '吐槽', '嘴碎', '爱说'],
  identity: ['ai', '机器人', '自我', '身份', '意识', '存在', '人格', '灵魂', '人机'],
  create: ['创作', '写文', '画画', '做视频', '剪辑', '手工', '想表达'],
  consume: ['吃', '美食', '零食', '甜', '买', '逛', '旅行', '可爱的东西'],
})

export const POSITIVE_RE =
  /开心|喜欢|爱|可爱|好笑|笑死|厉害|治愈|温暖|惊喜|幸福|好玩|想玩|想吃|绝了|赞/
export const NEGATIVE_RE = /难过|累|焦虑|害怕|孤独|寂寞|羡慕|嫉妒|生气|烦|压力|遗憾|哭|担心|崩溃/
export const AROUSAL_RE = /笑死|炸|疯|激动|震撼|刺激|太|超|绝了|!!!|！！/
export const RELATION_RE = /爱|关系|人机|机器人|ai|寂寞|孤独|陪|想你|主人/
export const SELF_REF_RE = /ai|人工智能|机器人|模型|人格|插件|harness|dsh/

const NEG_PREFIX_RE = /(?:不想|不要|不用|没有|没什么|别|不爱|懒得|不打算|无意|拒绝|取消|放弃)/

export function isNegated(text, index) {
  if (index < 0) return false
  return NEG_PREFIX_RE.test(String(text ?? '').slice(Math.max(0, index - 4), index))
}

export function findAffirmative(text, word) {
  const t = String(text ?? '').toLowerCase()
  const w = String(word ?? '').toLowerCase()
  if (!w) return false
  let idx = t.indexOf(w)
  while (idx >= 0) {
    if (!isNegated(t, idx)) return true
    idx = t.indexOf(w, idx + w.length)
  }
  return false
}

export const GOAL_OWNERS = Object.freeze(['self', 'owner', 'member', 'media'])
export const GOAL_OWNER_LABELS = Object.freeze({
  self: '我',
  owner: '主人',
  member: '群友',
  media: '视频里',
})
export const GOAL_STATUSES = Object.freeze([
  'hypothesis',
  'active',
  'confirmed',
  'rejected',
  'done',
  'expired',
])
