type Control = [path: string, label: string, kind?: 'secret' | 'number' | 'text']
export const voiceEngines: { value: string; label: string; fields: Control[] }[] = [
  { value: 'voxcpm', label: 'VoxCPM', fields: [
    ['voxcpm.apiOrigin', '服务地址'], ['voxcpm.referenceAudio', '参考音频路径'], ['voxcpm.transcript', '参考文本', 'text'],
  ] },
  ...['auto', 'edge'].map(value => ({
    value, label: value === 'auto' ? '微软在线语音（自动）' : '微软 TTS',
    fields: [['voice', '音色'], ['rate', '语速'], ['pitch', '音高']] as Control[],
  })),
  { value: 'windows', label: 'Windows 自带', fields: [] },
  { value: 'cosyvoice', label: 'CosyVoice', fields: [
    ['cosyvoice.url', '服务地址'], ['cosyvoice.mode', '模式'], ['cosyvoice.spkId', '音色'],
    ['cosyvoice.instruct', '风格指令'], ['cosyvoice.sampleRate', '采样率', 'number'],
  ] },
  { value: 'gptsovits', label: 'GPT-SoVITS', fields: [
    ['gptsovits.url', '服务地址'], ['gptsovits.refAudio', '参考音频路径'], ['gptsovits.promptText', '参考文本', 'text'],
    ['gptsovits.promptLang', '参考语言'], ['gptsovits.textLang', '合成语言'],
  ] },
  { value: 'volcano', label: '火山引擎', fields: [
    ['volcano.apiKey', 'API Key', 'secret'], ['volcano.resourceId', '资源 ID'], ['volcano.voiceType', '音色'],
    ['volcano.voiceSource', '音色来源'], ['volcano.customVoiceType', '复刻音色'], ['volcano.customResourceId', '复刻资源 ID'],
    ['volcano.speedRatio', '语速', 'number'],
  ] },
  { value: 'fish-free', label: 'Fish Audio', fields: [
    ['fishApiKey', 'API Key', 'secret'], ['fishReferenceId', '音色 ID'],
  ] },
  { value: 'breeze', label: 'Breeze 语音', fields: [
    ['breeze.mode', '模式'], ['breeze.url', '服务地址'], ['breeze.key', 'API Key', 'secret'],
    ['breeze.voiceId', '音色 ID'], ['breeze.model', '模型'], ['breeze.languageCode', '语言'],
    ['breeze.instructions', '风格指令'],
  ] },
  { value: 'minimax', label: 'MiniMax 语音', fields: [
    ['minimax.apiKey', 'API Key', 'secret'], ['minimax.baseUrl', '服务地址'], ['minimax.voiceId', '音色 ID'],
    ['minimax.model', '模型'], ['minimax.emotion', '情绪'], ['minimax.speed', '语速', 'number'], ['minimax.pitch', '音高', 'number'],
  ] },
  { value: 'http', label: '自定义 HTTP 服务', fields: [
    ['http.urlTemplate', '地址模板'], ['http.method', '请求方法'], ['http.headers', '请求头', 'secret'],
    ['http.body', '请求体', 'secret'], ['http.sampleRate', '采样率', 'number'], ['http.fallback', '失败回退'],
  ] },
]

export const voiceInstanceFields: Control[] = [['engine', '供应商'], ...voiceEngines.flatMap(row => row.fields)]
