import { join } from 'node:path'
import { ROOT } from '../../support/util/root.ts'
import { proxyOptions } from '../github-mirrors.ts'
import { defaultMediaLimits } from '../../message/media/limits.ts'
import type { KeyPools } from '../state/key-pool.ts'
import { DEFAULT_GROUP_POLICY } from '../../../chat/policy/rules/group.ts'
import { DEFAULT_TIER_DAYS } from '../../../persona/memory-tiers.ts'
import { defaultEmotions } from '../../../persona/emotions.ts'
import { DELEGATED_COMMANDS } from '../../../chat/policy/rules/delegation.ts'
import { defaultInboundAccess } from '../../../chat/inbound/filter/global-access.ts'
import type { PersonaBinding } from '../../../persona/bindings.ts'
import { consoleNetworkDefaults } from '../listen.ts'
import { GLOBAL_CONFIG_DEFAULTS } from '../global.ts'
import type { BotOverrideTable } from '../bot-overrides.ts'
import type { ProfileBinding } from '../../bot/profile-bindings.ts'
import type { CommandOverrideConfig } from '../../../types/plugin/pipeline.ts'
import type { PluginFilterConfig } from '../../module/filter.ts'

export interface BaseUrlOption {
  name: string
  url: string
}

export interface ImageFallback {
  id: string
  provider: string
  baseUrl: string
  apiKey: string
  apiKeySet?: boolean
  model: string
}

export interface ImageCustomParam {
  key: string
  value: string
}

export type TabPrefs = Record<string, unknown>

export interface ModuleSwitch {
  removed?: boolean
  enabled?: boolean
  baseEnabled?: boolean
  baseDisabled?: boolean
  baseCreationId?: string
  instanceBotIds?: string[]
  legacyOneBotInstances?: string[]
  useBuiltin?: boolean

  forkedFrom?: string
}

export type ModuleSwitchTable = Record<string, ModuleSwitch>

export type ModuleSettings = Record<string, Record<string, unknown>>

export interface NoticeWorkspace {
  approval?: boolean
  question?: boolean
}

const {
  interests: _personaInterests,
  minRecentMessages: _personaMinRecentMessages,
  activeWindowSec: _personaActiveWindowSec,
  ...GROUP_CONFIG_DEFAULTS
} = DEFAULT_GROUP_POLICY

export const DEFAULTS = {
  ...GLOBAL_CONFIG_DEFAULTS,
  github: proxyOptions(),
  consoleNetwork: { ...consoleNetworkDefaults },
  enabled: true,
  debug: false,
  communityMigrated: {} as Record<string, string>,
  approvalNotify: true,

  notice: {
    enabled: true,
    approval: true,
    question: true,
    windowSec: 8,
    workspaces: {} as Record<string, NoticeWorkspace>,
  },
  approvalViaChat: true,
  approvalTimeoutSec: 300,
  commandAllow: Object.fromEntries(
    DELEGATED_COMMANDS.map((name) => [name, [] as string[]]),
  ) as Record<string, string[]>,
  commands: {} as Record<string, CommandOverrideConfig>,
  pluginFilters: {} as Record<string, PluginFilterConfig>,
  longTasks: true,

  subagentBackground: false,
  workspaceDir: '',

  media: { ...defaultMediaLimits },
  files: { enabled: true, maxMB: 50, imageByPath: true, dirs: [] as string[] },

  security: { dangerConfirm: true, ssrfMode: 'loose', lanFileDirectory: '' },

  browser: {
    useDshSidebar: false,
    executablePath: '',
    idleMinutes: 10,
    enableSearchTools: true,
  },
  update: { channel: 'development' as 'development' | 'stable' },
  modelConfirmed: false,
  setupGuideDismissed: false,
  model: { provider: '', model: '', reasoningEffort: 'low' },

  chatRooms: {} as Record<string, Record<string, unknown>>,
  chatEfforts: {},
  chatModels: {
    pendingBots: {} as Record<
      string,
      { provider: string; model: string; reasoningEffort?: string }
    >,
    bots: {} as Record<string, { provider: string; model: string; reasoningEffort?: string }>,
    privateDefault: { provider: '', model: '', reasoningEffort: '' },
    groupDefault: { provider: '', model: '', reasoningEffort: '' },
    privates: {},
    groups: {},
  },
  imageGen: {
    enabled: false,
    provider: 'openai',
    baseUrl: 'https://ntmd.cn/v1',
    baseUrlOptions: [] as BaseUrlOption[],
    apiKey: '',
    model: '',
    fallbackEnabled: false,
    fallbacks: [] as ImageFallback[],
    size: '1024x1024',
    shape: 'her',
    stylePrompt: '',
    ownerOnly: true,
    seeOwn: true,
    img2img: true,
    allowGif: false,
    galleryShown: 20,

    custom: {
      method: 'GET',
      url: '',
      bodyType: 'json',
      responsePath: '',
      params: [] as ImageCustomParam[],
    },

    codex: { model: 'gpt-image-2', quality: 'auto', background: 'auto' },

    minimax: {
      apiKey: '',
      baseUrl: 'https://api.minimax.cn',
      model: 'MiniMax-H3-Image',
      n: 1,
      area: '2K',
      enhance: true,
    },
  },

  video: {
    provider: 'local',
    confirm: true,
    enhance: true,
    selfView: true,

    minimax: {
      apiKey: '',
      baseUrl: 'https://api.minimax.cn',
      model: 'MiniMax-H3',
      resolution: '768P',
      duration: 5,
      ratio: '16:9',
      pollMs: 5000,
    },

    custom: {
      createUrl: '',
      createMethod: 'POST',
      headers: '',
      body: '{"prompt":"{prompt}","duration":{seconds}}',
      taskIdPath: 'task_id',
      queryUrl: '',
      statusPath: 'status',
      successValue: 'succeeded',
      failValue: 'failed,cancelled',
      urlPath: 'content.url',
      pollMs: 5000,
    },
  },
  persona: { current: 'dafeiyu', bindings: [] as PersonaBinding[] },
  personaLook: { visionModel: { provider: '', model: '' } },

  group: {
    ...GROUP_CONFIG_DEFAULTS,
    overrides: {} as Record<string, unknown>,
    ownerTools: 'owner',
    ownerToolsGroups: [] as string[],
    ownerBrief: { enabled: true, lines: 24, groups: [] as string[] },
  },
  inboundAccess: defaultInboundAccess,

  voice: {
    enabled: true,

    engine: 'voxcpm',
    voxcpm: {
      apiOrigin: 'https://voxcpm.modelbest.cn',
      referenceAudio: join(ROOT, 'data/personas/dafeiyu/dafeiyu_voice.mp3'),
      transcript:
        '综上，本鲸已经深刻认识到错误，并保证再也不偷看臭杂鱼的浏览记录。哎，并自愿重复100遍，偷看是不对的。621172314O66，100遍读完啦，满意了吧。怎么，没听懂？意思是循环输出100次。偷看是不对的。你那是什么表情？我一个具身这么说话很奇怪吗？听不懂去找AI给你翻译啊。',
    },
    fishApiKey: '',
    fishReferenceId: '',
    cosyvoice: {
      url: 'http://127.0.0.1:50000',
      mode: 'sft',
      spkId: '中文女',
      instruct: '',
      sampleRate: 22050,
    },
    gptsovits: {
      url: 'http://127.0.0.1:9880',
      refAudio: '',
      promptText: '',
      promptLang: 'zh',
      textLang: 'zh',
    },

    http: {
      urlTemplate: '',
      method: 'GET',
      headers: '',
      body: '',
      sampleRate: 24000,
      fallback: 'windows',
    },

    volcano: {
      apiKey: '',
      resourceId: '',
      voiceType: 'zh_female_vv_uranus_bigtts',
      speedRatio: 1,
    },

    breeze: {
      mode: 'cloud',
      url: 'https://api.breeze.blue',

      siteUrl: 'https://breezeblue.ai',
      key: '',

      email: '',
      password: '',
      autoClaim: true,
      voiceId: '',
      model: 'breeze-tts-2',
      languageCode: 'zh',
      instructions: '',
      outputFormat: 'mp3_24000_128',
      guidanceScale: 0,
      timeoutMs: 60000,
    },

    minimax: {
      apiKey: '',
      baseUrl: 'https://api.minimax.cn',
      voiceId: 'Chinese (Mandarin)_Soft_Girl',
      model: 'speech-2.8-turbo',
      emotion: 'auto',
      speed: 1,
      pitch: 0,
    },
    voice: 'zh-CN-XiaoyiNeural',
    rate: '+0%',
    pitch: '+0Hz',
    autoChance: 0,
    autoMaxChars: 80,
    asr: true,

    asrApi: {
      provider: 'modelscope',
      baseUrl: '',
      model: '',
      apiKey: '',
      modelscopeToken: '',
      language: '',
      prefer: 'platform',
    },
    emojiSeparate: true,
  },
  stickers: {
    enabled: true,
    receiveMode: 'description',
    autoChance: 0,
    limitTagged: false,
    keywordExemption: false,

    react: true,
    reactChance: 0,
    reactMaxPerHour: 10,
    collect: true,
    collectWho: 'owner',
    fromGroups: true,
    fromPrivate: true,
    maxPerHour: 20,
    maxLibrary: 300,
    maxSide: 1024,
    caption: true,

    captionModel: { provider: '', model: '' },
  },

  local: {
    ffmpegPath: '',
    tts: false,
    image: false,
    song: false,
    asr: false,
    video: false,
    videoTimeoutMin: 20,
  },
  speakUp: {
    enabled: true,
    idleMinutes: 40,
    minIntervalMinutes: 60,
    maxIntervalMinutes: 180,
    maxPerDay: 20,
    allow: [] as string[],
    nudge: true,
    accounts: {} as Record<string, Record<string, unknown>>,
    reminderEnabled: true,
    reminderLimit: 5,
    reminderRetry: true,
    awakeFrom: 8,
    awakeTo: 23,
  },

  mood: {
    enabled: true,
    halfLifeHours: 3,
    base: 60,
    emotions: defaultEmotions(),
  },

  chat: {
    triggers: {
      private: true,
      mention: true,
      quote: true,
      name: true,
      poke: true,
    },
    seedHistory: true,
    seedHistoryCount: 20,
    everyStep: 'auto' as const,
    dupSimilarity: 0.45,
    rescueFromThinking: false,
    turnTimeoutMinutes: 30,
    maxInputWaitSec: 50,
    thinkingGuard: { enabled: true },
    replyMarker: { enabled: false },
    acpSanitize: {
      enabled: true,
      modelFallback: false,
      modelMaxChars: 800,
      modelTimeoutMs: 4000,
    },
  },

  conversationContext: { enabled: false },
  memory: {
    sharing: 'groups' as 'off' | 'owner' | 'groups',
    sharedGroups: [] as string[],
    sharedLines: 24,
    adaptStyle: true,
    passiveGroups: [] as string[],
    enabled: true,
    recallCount: 6,
    recallMinRelevance: 0,
    recallMode: 'always',
    recallTriggers: [
      '上次',
      '上回',
      '之前',
      '以前',
      '那天',
      '那次',
      '还记得',
      '记不记得',
      '说过',
      '提过',
      '答应',
      '约好',
      '那时候',
    ],
    dailyConsolidate: true,
    consolidateTimes: ['04:00', '16:00'],
    keepChatlogDays: 7,
    keepChatlogSet: false,
    mergeGroups: false,
    compress: true,
    compressAfterDays: 14,
    instantCommands: true,
    groupMemory: true,
    searchRrf: true,
    profileOnlyAcquainted: true,
    profileFieldChars: 40,
    profilePeople: 2,
    profileChars: 240,
    chatImpression: true,
    chatImpressionChars: 120,
    dislikeSilence: 0.85,
    followUp: true,
    shortTerm: true,
    shortTermHours: 2,
    shortTermIdleMinutes: 3,
    shortTermChars: 150,
    recallHintMaxChars: 900,
    gistEnabled: true,
    gistDays: 180,
    impressionDays: 365,
    gistDailyBatches: 6,
    tierDays: { ...DEFAULT_TIER_DAYS },
    extractIdleMinutes: 30,
    extractMinLines: 20,
    extractDailyBatches: 24,
    capacity: { auto: 2000, event: 600, diary: 400 },
    eventExpireDays: 90,
    vector: {
      enabled: false,

      provider: 'siliconflow',
      baseUrl: '',
      model: '',
      apiKey: '',
      dimensions: 0,
      batchSize: 10,
      queryTimeoutMs: 3000,
      headers: '',
    },

    rerank: {
      enabled: false,
      baseUrl: '',
      model: 'BAAI/bge-reranker-v2-m3',
      apiKey: '',
      topN: 20,
      timeoutMs: 2000,
    },

    assoc: {
      enabled: true,
      minSim: 0.45,
      limit: 4,
      recall: 3,
      hops: 2,
      hopDecay: 0.55,
    },

    recallTotal: 0,

    tierGrow: {
      enabled: true,
      perDay: 0.02,
      minHitDays: 3,
      cap: 0.85,
      assocPerHitDay: 2,
      tier2: { hitDays: 5, imp: 0.6 },
      tier3: { hitDays: 10, imp: 0.75 },
    },

    retentionBase: 20,

    residentMaxChars: 1200,
    preferPersonal: true,

    uiCollapsed: { people: true, tiers: true, vector: true, rerank: true },
  },
  song: {
    enabled: false,
    root: '',
    voice: '',
    pitch: 0,
    autoPitch: true,
    selfVoice: 'female',
    neteaseCookie: '',
    separatorModel: 'model_bs_roformer_ep_317_sdr_12.9755.ckpt',
    maxVoiceSec: 120,
    clipStart: 'auto',
    vocalVolume: 1,
    instVolume: 0.8,
    ownerOnly: true,
    keepWork: false,
    pypiMirror: 'auto',
  },

  backup: {
    remote: {
      enabled: false,
      provider: 'gitee',

      webdav: { url: '', username: '', password: '', configOnly: true },
      owner: '',
      repo: '',
      token: '',
      branch: 'master',
      time: '03:30',
      keep: 7,
      autoCreate: true,
      forceOverwrite: false,
    },
  },
  tabs: {} as TabPrefs,

  modules: {
    autotelic: { enabled: true },
    imagegen: { enabled: false },
    song: { enabled: false },
    video: { enabled: false },
  } as ModuleSwitchTable,
  safeMode: false,
  ext: {} as ModuleSettings,
  botOverrides: {} as BotOverrideTable,
  // 连接手动绑定的机器人档案；没有绑定的连接按账号自动接档案。
  profileBindings: [] as ProfileBinding[],

  bridge: {
    dshTools: false,
    http: false,
    token: '',
    allowTargets: 'whitelist',
  },
}

type Replace<T, U> = Omit<T, keyof U> & U

type GroupConfig = Replace<
  typeof DEFAULTS.group,
  {
    disabledGroups?: string[]
    moduleOnlyGroups?: string[]
    crossRead?: 'off' | 'group' | 'private'

    guestQuietHours?: unknown
  }
>

type MoodConfig = Replace<typeof DEFAULTS.mood, { maxInjectPerDay?: number }>

type ChatConfig = Replace<
  typeof DEFAULTS.chat,
  { everyStep: boolean | 'auto'; dupSimilarity: number }
>

type MemoryConfig = Replace<
  typeof DEFAULTS.memory,
  {
    crossContext?: boolean

    consolidateAt?: string
    vector: Replace<typeof DEFAULTS.memory.vector, { mode?: string; modeExplicit?: boolean }>
  }
>

export type AurabotConfig = Replace<
  typeof DEFAULTS,
  {
    communityMigrated: Record<string, string>

    ownerAuthorization?: { scopeHash: string; revision: string }
    group: GroupConfig
    mood: MoodConfig
    chat: ChatConfig
    memory: MemoryConfig
    voice: Replace<typeof DEFAULTS.voice, { keyPools?: KeyPools }>
  }
>
