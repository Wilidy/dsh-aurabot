import assert from 'node:assert/strict'
import test from 'node:test'
import { adapterChatPolicy, adapterChatSettings, normalizeAdapterChats } from '../../src/core/config/adapter-chat.ts'
import { mergeFromPanel, publicConfig } from '../../src/core/config/panel.ts'
import { normalize } from '../../src/core/config/state/normalize.ts'
import { migrateOneBot } from '../../src/core/config/state/migrate-onebot.ts'
import { roomSettings } from '../../src/chat/policy/room-settings.ts'
import { replyChanges, replyDraft, splitReplies } from '../../client/tabs/system/adapter-reply-draft.ts'

const first = 'adapter-onebot'
const second = 'adapter-onebot@another'
const model = { provider: 'provider', model: 'model-id', reasoningEffort: 'high' }
const selection = { personaId: 'a', model, timeContext: false, waitMode: 'off' }

test('适配器对话设置只保存明确的选项，沙盒始终使用内置配置', () => {
  const rows = normalizeAdapterChats({
    [first]: { ...selection, unrelated: true },
    [second]: { personaId: ' ', waitMode: 'wrong', timeContext: 'false', model: { model: 'no-provider' } },
    'adapter-sandbox': selection,
    constructor: selection,
  })
  assert.deepEqual(rows, { [first]: selection })
  assert.notEqual(rows[first].model, model)
})

test('同一平台两份独立适配器设置可保存、恢复继承，不增加三份插件配置', () => {
  const base = normalize({ canvasInitialized: true, modules: { [first]: { enabled: true } },
    ext: { [first]: { instances: [{ id: 'another', enabled: false }] } } })
  const saved = mergeFromPanel(base, { adapterChat: { [first]: selection, [second]: { personaId: 'b' } } })
  assert.deepEqual(publicConfig(saved).adapterChat, { [first]: selection, [second]: { personaId: 'b' } })
  assert.deepEqual(saved.modules, base.modules)
  const changed = mergeFromPanel(saved, { adapterChat: { [second]: { personaId: 'b' } } })
  assert.deepEqual(changed.adapterChat, { [second]: { personaId: 'b' } })
  assert.deepEqual(mergeFromPanel(changed, { adapterChat: {} }).adapterChat, {})
  assert.deepEqual(saved.adapterChat[first], selection)
})

test('覆盖沿用服务的运行代次，显式会话选择优先，也不绕过已停用或被过滤的服务', () => {
  const old = { modelInstance: 'llm', personaInstance: 'persona', model: { model: 'old' },
    personaId: 'old', personaGeneration: Symbol(), modelGeneration: Symbol(), signature: 'base' }
  const next = adapterChatPolicy(old, selection)
  assert.equal(next.model, model)
  assert.equal(next.personaId, 'a')
  assert.equal(next.modelGeneration, old.modelGeneration)
  assert.equal(next.personaGeneration, old.personaGeneration)
  assert.notEqual(next.signature, old.signature)
  assert.equal(adapterChatPolicy(old, selection, true).model, old.model)
  assert.equal(adapterChatPolicy(old), old)
  const off = adapterChatPolicy({ modelInstance: null, personaInstance: null, signature: 'off' }, selection)
  assert.equal(off.model, undefined)
  assert.equal(off.personaId, undefined)
})

test('私聊等待方式和时间提示不改变其他实例或覆盖同级配置项', () => {
  const cfg = { ext: { chat: { timeContext: true, other: 'keep' } }, chat: { inputWait: { mode: 'fixed', quietSec: 6 } } }
  const own = adapterChatSettings(cfg, selection)
  assert.deepEqual(own.ext.chat, { timeContext: false, other: 'keep' })
  assert.deepEqual(own.chat.inputWait, { mode: 'off', quietSec: 6 })
  assert.equal(cfg.chat.inputWait.mode, 'fixed')
  assert.equal(cfg.ext.chat.timeContext, true)
  assert.equal(adapterChatSettings(cfg, { personaId: 'b' }), cfg)
})

test('旧版 OneBot 实例迁移保留对话设置，遇到冲突不覆盖目标值', () => {
  const old = 'adapter-qq-onebot-v11'
  const cfg = () => ({ modules: { [old]: { enabled: true } }, adapterChat: { [old + '@another']: selection } })
  const ok = cfg()
  migrateOneBot(ok)
  assert.deepEqual(ok.adapterChat, { [second]: selection })
  const clash = cfg()
  clash.adapterChat[second] = { personaId: 'b' }
  assert.throws(() => migrateOneBot(clash), /对话设置冲突/)
  assert.equal(clash.adapterChat[second].personaId, 'b')
})

test('回复规则跟随适配器保存，未更改字段、其它同平台账号与单会话覆盖彼此独立', () => {
  const base = normalize({ canvasInitialized: true, group: { cooldownSec: 120 } })
  const mine = {
    group: { minRecentMessages: 0, activeWindowSec: 120, proactiveEnabled: false, interjectChance: 0,
      burstMax: 4, guestQuietFrom: '22:30', guestQuietTo: '07:05', quietHours: [23, 7] },
    chat: { triggers: { mention: false, private: false }, inputWait: { quietSec: 8, threshold: 0.2 }, maxInputWaitSec: 36 },
    waitMode: 'fixed',
  }
  const other = { group: { engagedMax: 0 }, chat: { triggers: { quote: false } } }
  const saved = mergeFromPanel(base, { adapterChat: { [first]: mine, [second]: other } })
  assert.deepEqual(publicConfig(saved).adapterChat, { [first]: mine, [second]: other })
  const a = adapterChatSettings(saved, saved.adapterChat[first])
  const b = adapterChatSettings(saved, saved.adapterChat[second])
  assert.equal(a.chat.triggers.mention, false)
  assert.equal(b.chat.triggers.mention, true)
  assert.equal(a.chat.triggers.quote, true)
  assert.equal(b.chat.triggers.quote, false)
  assert.equal(a.group.minRecentMessages, 0)
  assert.equal(a.group.cooldownSec, 120)
  assert.equal(b.group.engagedMax, 0)
  assert.equal(a.chat.inputWait.mode, 'fixed')
  assert.equal(b.chat.inputWait.quietSec, 5)
  assert.equal(saved.chat.triggers.private, true)
  const key = JSON.stringify(['qq', 'group', '123'])
  const room = roomSettings({ ...a, chatRooms: { [key]: {
    chat: { triggers: { mention: true } }, group: { interjectChance: 0.8 },
  } } }, key)
  assert.equal(room.chat.triggers.mention, true)
  assert.equal(room.chat.triggers.private, false)
  assert.equal(room.group.interjectChance, 0.8)
  assert.equal(room.group.proactiveEnabled, false)
  assert.notEqual(adapterChatPolicy({ signature: 'a' }, mine).signature,
    adapterChatPolicy({ signature: 'a' }, { ...mine, group: other.group }).signature)
})

test('只接受回复相关的有效字段，不允许通过适配器改权限、文件或其它服务', () => {
  const rows = normalizeAdapterChats({ [first]: {
    group: { ownerTools: true, overrides: { 123: {} }, quietHours: [0, 24], guestQuietFrom: '25:00',
      interjectChance: 3, activeWindowSec: -3, engagedMax: 15, mustMaxPerHour: 0, guestQuietTo: null },
    chat: { triggers: { private: 'false', name: false }, inputWait: { threshold: NaN, quietSec: 18, incompleteSec: 1 },
      maxInputWaitSec: 1, seedHistory: false, acpSanitize: { enabled: false } },
    files: { maxMB: 20 }, voice: { enabled: true },
  } })
  assert.deepEqual(rows[first], {
    group: { interjectChance: 1, activeWindowSec: 30, engagedMax: 10, mustMaxPerHour: 0, guestQuietTo: null },
    chat: { triggers: { name: false }, inputWait: { quietSec: 15, incompleteSec: 1 }, maxInputWaitSec: 30, seedHistory: false },
  })
  assert.equal(adapterChatSettings(normalize({}), rows[first]).chat.inputWait.incompleteSec, 15)
})

test('适配器表单只写改动项，分区恢复时不丢失其他区域和原有等待方式', () => {
  const cfg = normalize({})
  const card = { minRecentMessages: 6, activeWindowSec: 150 }
  const own = { ...selection, chat: { triggers: { private: false }, maxInputWaitSec: 55 },
    group: { ignoreAtOthers: false, interjectChance: 0.6 } }
  const base = replyDraft(cfg, card)
  const view = replyDraft(cfg, card, own)
  assert.equal(view.group.minRecentMessages, 6)
  assert.equal(view.chat.inputWait.mode, 'off')
  const next = structuredClone(view)
  next.group.minRecentMessages = 8
  next.group.interjectChance = base.group.interjectChance
  next.chat.triggers.poke = false
  const edited = replyChanges(base, view, next, own)
  assert.deepEqual(edited.group, { minRecentMessages: 8, ignoreAtOthers: false })
  const parts = splitReplies(edited)
  assert.deepEqual(parts.group, { minRecentMessages: 8 })
  assert.deepEqual(parts.triggers, { ignoreAtOthers: false })
  assert.deepEqual(parts.calls, { private: false, poke: false })
  assert.deepEqual(parts.messages, { maxInputWaitSec: 55 })
})
