import { registerProfilesTests } from './persona-panel-profiles.cases.js'
import { registerRelationsTests } from './persona-panel-relations.cases.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../../src/core/config/index.ts'
import { createMemoryStore } from '../helpers/memory-engine.js'
import { readMemoryState } from '../helpers/memory-state.js'
import { cleanupDir } from '../helpers/cleanup.js'

const OWNER = '10000001'
const ALICE = '30000001'
const BOB = '30000002'
const CHARLIE = '30000003'
const log = { info() {}, warn() {}, debug() {} }

function setup(t) {
  const dir = tempV2Dir(join(tmpdir(), 'aurabot-persona-panel-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  const now = Date.now()
  const file = join(dir, 'memories.json')
  const initial = {
    rev: 7,
    items: [
      {
        id: 'owner',
        text: '主人喜欢喝茶',
        about: OWNER,
        aboutName: '主人',
        speaker: OWNER,
        status: 'fact',
        tier: 0,
        at: now - 1000,
        saidAt: now - 1000,
      },
      {
        id: 'alice-fact',
        text: '阿明喜欢画画',
        about: ALICE,
        aboutName: '阿明',
        speaker: ALICE,
        status: 'fact',
        tier: 2,
        at: now - 300,
        saidAt: now - 500,
      },
      {
        id: 'alice-hearsay',
        text: '听说阿明喜欢爬山',
        about: ALICE,
        speaker: BOB,
        status: 'hearsay',
        tier: 1,
        at: now - 400,
        saidAt: now - 400,
      },
      {
        id: 'alice-old',
        text: '阿明也许喜欢看球',
        about: ALICE,
        status: 'guess',
        tier: 3,
        invalidAt: now - 200,
        at: now - 600,
      },
      {
        id: 'bob',
        text: '阿杰喜欢种花',
        about: BOB,
        aboutName: '阿杰',
        speaker: BOB,
        at: now - 900,
      },
      {
        id: 'unrelated',
        text: '群里聊了天气',
        about: '',
        scope: 'group',
        chatId: 'group:777#qq/adapter-onebot',
        at: now - 100,
      },
    ],
    profiles: {
      [OWNER]: { text: '主人的小档案', name: '主人', at: now - 100 },
      [ALICE]: {
        text: '旧档案',
        name: '明明',
        alias: '阿明',
        style: '话很短',
        persona: '安静',
        handle: '慢慢聊',
        at: now - 50,
        extra: '保留',
      },
    },
    dirtyProfiles: { [ALICE]: true },
    chats: {
      'group:777#qq/adapter-onebot': {
        vibe: '热闹',
        topics: '画画',
        impression: '很友好',
        updatedAt: now - 300,
        extra: '保留',
      },
      'group:888#qq/adapter-onebot': {
        vibe: '安静',
        topics: '',
        impression: '',
        updatedAt: now - 100,
      },
      [`private:${ALICE}#qq/adapter-onebot`]: { vibe: '旧格式私聊', updatedAt: now },
    },
    gists: [
      {
        id: 'alice-gist',
        kind: 'gist',
        chatId: 'group:777#qq/adapter-onebot',
        about: ALICE,
        level: 1,
        text: '我记得阿明喜欢画画',
        at: now - 100,
        saidAt: now - 500,
      },
      {
        id: 'owner-impression',
        kind: 'gist',
        chatId: `private:${OWNER}#qq/adapter-onebot`,
        about: OWNER,
        level: 2,
        text: '主人关心我',
        at: now - 300,
        saidAt: now - 400,
      },
      {
        id: 'group-gist',
        kind: 'gist',
        chatId: 'group:777#qq/adapter-onebot',
        about: '',
        scope: 'group',
        level: 1,
        text: '寒潮围巾话题热闹',
        at: now - 500,
        saidAt: now - 200,
      },
      {
        id: 'charlie-gist',
        kind: 'gist',
        chatId: `private:${CHARLIE}#qq/adapter-onebot`,
        about: CHARLIE,
        level: 1,
        text: '我和朋友聊过旅行',
        at: now - 700,
        saidAt: now - 600,
      },
      { id: 'other-kind', kind: 'other', text: '不属于梗概', at: now },
    ],
  }
  writeFileSync(file, JSON.stringify(initial))
  const hub = {
    groupNames: new Map([['777', '绘画群']]),
    chatLogDays: () => ['today'],
    chatLogOf: () => [
      { uid: OWNER, who: '主人', t: now - 2000 },
      { uid: ALICE, who: '阿明', t: now - 100 },
      { uid: ALICE, who: '阿明', t: now - 20, forgottenAt: now - 10 },
      { uid: ALICE, who: 'bot', t: now - 10 },
    ],
  }
  const cfg = normalize({
    owners: [{ platform: 'qq', userId: String(OWNER) }],
    inboundAccess: {
      privateUsers: [ALICE, BOB, '424242'].map((id) => ({
        platform: 'qq',
        botId: 'adapter-onebot',
        id,
      })),
    },
    memory: { dailyConsolidate: false },
  })
  const make = () => createMemoryStore({ getConfig: () => cfg, hub, log, accountSelfId: () => 'bot' })
  const state = () => readMemoryState(dir)
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(dir)
  })
  return { cfg, hub, make, state, now }
}

registerProfilesTests({ setup, OWNER, ALICE, BOB, CHARLIE, log })

test('人物关系：只认本人或主人说的，别人传的和规则都不记', async () => {
  const { normalizeRelation } = await import('../helpers/memory-engine.js')
  const names = new Map([
    ['111', '小明'],
    ['222', '路人'],
    ['999', '主人'],
  ])
  const base = { chatId: 'group:1#qq/adapter-onebot', names, owner: '999' }
  assert.equal(
    normalizeRelation({ subj: '小明', pred: '的女朋友是', obj: '阿花', speaker: '111' }, base).subj,
    '小明',
  )
  assert.deepEqual(
    [
      normalizeRelation({ subj: '主人', pred: '是', obj: '小明', speaker: '111' }, base).subj,
      normalizeRelation({ subj: '主人', pred: '是', obj: '小明', speaker: '111' }, base).obj,
    ],
    ['小明', '主人'],
    '说话人被写成宾语时要翻回主语',
  )
  assert.equal(
    normalizeRelation({ subj: '小明', pred: '的女朋友是', obj: '阿花', speaker: '222' }, base),
    null,
  )
  assert.ok(
    normalizeRelation({ subj: '小明', pred: '的女朋友是', obj: '阿花', speaker: '999' }, base),
  )
  assert.equal(
    normalizeRelation({ subj: '小明', pred: '的女朋友是', obj: '阿花', speaker: '333' }, base),
    null,
    '不在这批发言人里',
  )
  assert.equal(
    normalizeRelation({ subj: '小明', pred: '', obj: '阿花', speaker: '111' }, base),
    null,
  )
})

const relation = (over) => ({
  id: 'r' + Math.random(),
  subj: '小明',
  subjQq: '424242',
  pred: '的女朋友是',
  obj: '阿花',
  objQq: '',
  chatId: 'group:777#qq/adapter-onebot',
  speaker: '424242',
  at: 1,
  ...over,
})

registerRelationsTests({ setup, relation, OWNER, ALICE, BOB })
