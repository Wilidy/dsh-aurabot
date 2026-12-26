import { DEFAULT_VOLCANO_CLONE_MODEL } from './volcano.ts'
import { join } from 'node:path'
import { ROOT } from '../../support/util/root.ts'

export const voiceDefaults = {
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
    voiceSource: '',
    customVoiceType: '',
    customResourceId: DEFAULT_VOLCANO_CLONE_MODEL,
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
}
