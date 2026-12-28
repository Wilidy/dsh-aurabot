import { registerV2Install } from './v2-install.ts'
import { importCategories, V1ImportJob } from './v1-job.ts'
import { importStickers } from '../../../../src/core/store/migrations/v1-stickers.ts'
import { isHostOwner } from '../../../../src/core/runtime/host-owner.ts'
import { createHash } from 'node:crypto'
import {
  oneBotAccountId,
  oneBotModule,
} from '../../../../src/core/config/state/onebot.ts'
import { importCards, scanV1 } from '../../../../src/core/store/migrations/v1.ts'
import { applyServices } from '../../../../src/core/store/migrations/v1-services.ts'
import { importHistory } from '../../../../src/core/store/migrations/v1-history.ts'
import {
  legacyRoot,
  hasV1Data,
  v1Inventory,
  backupV1,
} from '../../../../src/core/store/migrations/v1-archive.ts'
import { copyWorks, installSupplement } from '../../../../src/core/store/migrations/v1-assets.ts'
import { queueReminders } from '../../../../src/core/store/migrations/v1-reminders.ts'
import { personaDir } from '../../../../src/persona/personas.ts'

function matchesRevision(previous: unknown, current: string, importing: boolean) {
  if (previous === current) return true
  if (!importing || typeof previous !== 'string' || !/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(previous))
    return false
  return previous.split('.')[0] === current.split('.')[0]
}

export function registerV1Migration({
  http,
  ctx = undefined,
  openFolder = undefined,
  prepareV1 = undefined,
  currentVersion = '',
  pluginCheck = () => ({}),
  checkUpdate = undefined,
  dataBusy = () => false,
  use,
  connections,
  getConfig,
  setConfig,
  hub,
  bridge,
  database,
  local,
}) {
  function targets() {
    const bots = new Map<string, string>()
    const legacy = getConfig().modules?.[oneBotModule]?.legacyOneBotInstances
    for (const row of connections()) {
      if (row.platform !== 'qq' || !row.id || row.configured === false) continue
      const id = oneBotAccountId(row.id, legacy)
      bots.set(id, [row.nickname, row.selfId, id].filter(Boolean).join(' · '))
    }

    if (!bots.size) {
      bots.set(oneBotAccountId(oneBotModule, legacy), 'OneBot v11（待接入）')
    }
    return [...bots].map(([id, label]) => ({ id, label }))
  }

  async function scan() {
    try {
      const inventory = await v1Inventory()

      let source: Awaited<ReturnType<typeof scanV1>> & {
        inventory: typeof inventory
        unreadable: boolean
      }
      try {
        source = { ...(await scanV1()), inventory, unreadable: false }
      } catch (error) {
        if (!inventory.count) throw error
        source = {
          inventory,
          unreadable: true,
          stickers: [],
          stickerIndexError: false,
          cards: [],
          memories: [],
          current: '',
          blocked: [],
          rules: [],
          ownerQQ: '',
          services: [],
          scripts: [],
          additions: {},
          works: { imagegen: [], 'video-out': [] },
        }
      }
      const importRevision = createHash('sha256')
        .update(JSON.stringify({ ...source, inventory: inventory.worksRevision }))
        .digest('hex')
      const revision = importRevision + '.' + inventory.revision
      return { ...source, revision }
    } catch {
      throw Error('无法读取 V1 数据，请关闭 V1 并检查配置、人格卡和记忆库后重试。')
    }
  }

  http.route('/panel/v1/preview', async (req) => {
    if (ctx && !owner(req)) throw Error('请使用 DSH 所有者会话查看旧数据')
    const {
      cards,
      memories,
      current,
      revision,
      services,
      scripts,
      works,
      additions,
      inventory,
      ownerQQ,
      unreadable,
      stickers,
      stickerIndexError,
    } = await scan()
    return {
      ok: true,
      current,
      revision,
      detected: inventory.count > 0,
      unreadable,
      count: inventory.count,
      backupCount: inventory.backupCount,
      bytes: inventory.bytes,
      roots: inventory.names,
      rollback: req && owner(req) ? versionBusy.rollback() : null,
      works: { imagegen: works.imagegen.length, 'video-out': works['video-out'].length },
      additions: Object.keys(additions),
      cards: cards.map(({ id, name, look }) => ({
        id,
        name,
        images: look?.images.length || 0,
        appearance: !!look?.meta.appearance,
      })),
      memories: memories.map(({ id, name, people, groups, entries, days, reminders }) => ({
        reminders: reminders.length,
        canRemind: /^\d+$/.test(ownerQQ),
        id,
        name,
        people,
        groups,
        entries,
        days,
      })),
      services: services.map((s) => s.name),
      scripts: scripts.map(({ slot, file, enabled }) => ({ slot, file, enabled })),
      stickers: stickers.length,
      stickerIndexError,
      bots: memories.length || stickers.length ? targets() : [],
    }
  })

  let running = false
  let job: V1ImportJob | undefined
  const owner = (req) => isHostOwner(ctx, req)
  const versionBusy = registerV2Install({
    http,
    ctx,
    owner,
    getConfig,
    checkUpdate,
    prepareV1,
    currentVersion,
    pluginCheck,
    busy: () => running || dataBusy() || hub.busy(),
  })
  function startRollback() {
    if (dataBusy()) throw Error('请先完成或取消数据重置或历史回滚。')
    if (hub.busy()) throw Error('请等待机器人空闲后再回退。')
    return versionBusy.startRollback()
  }

  http.route('/panel/v1/rollback', async (req, res) => {
    if (req.method === 'GET')
      return { ok: true, rollback: owner(req) ? versionBusy.rollback() : null }
    if (
      req.method !== 'POST' ||
      !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || '')
    )
      return http.send(res, 405, { ok: false, message: '请使用 POST JSON' })
    if (!owner(req)) throw Error('请使用 DSH 所有者会话回退版本。')
    const body = await http.readBody(req)
    if (body?.confirm !== true || body.verify !== 'rollback') throw Error('请确认回退到 V1 版本。')
    if (running || versionBusy()) throw Error('正在迁移或回退，请等待本次操作结束。')
    return startRollback()
  })
  http.route('/panel/v1/detected', async (req) => {
    if (!ctx || !owner(req))
      return { ok: false, detected: false, message: '请使用 DSH 所有者会话检测 V1 数据。' }
    return { ok: true, detected: await hasV1Data() }
  })
  http.route('/panel/v1/open-folder', async (req, res) => {
    if (
      req.method !== 'POST' ||
      !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || '')
    )
      return http.send(res, 405, { ok: false, message: '请使用 POST JSON' })
    if (!ctx || !owner(req)) throw Error('请使用 DSH 所有者会话打开数据目录。')
    if (!openFolder || !(await hasV1Data())) throw Error('未检测到 V1 数据')
    return openFolder(legacyRoot())
  })
  http.route('/panel/v1/import-status', async req => {
    if (ctx && !owner(req)) throw Error('请使用 DSH 所有者会话查看导入进度')
    return { ok: true, job: job ? structuredClone(job) : null }
  })
  http.route('/panel/v1/import', async (req, res) => {
    if (
      req.method !== 'POST' ||
      !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || '')
    )
      return http.send(res, 405, { ok: false, message: '请使用 POST JSON' })
    if (ctx && !owner(req)) throw Error('请使用 DSH 所有者会话处理旧数据')
    const body = await http.readBody(req)
    if (dataBusy()) throw Error('请先完成或取消数据重置或历史回滚。')
    if (body?.confirm !== true || running || versionBusy())
      throw Error('请确认迁移，或等待本次迁移结束')
    running = true
    if (body.background === true && body.action === 'import' && Array.isArray(body.include)) {
      const task = job = new V1ImportJob()
      void migrate(body, task).then(result => task.finish(result)).catch(error => {
        const names = importCategories(body.include).join('、')
        const reason = task.stage === '核对 V1 数据' && /^(V1 |无法读取 V1|请|没有可导入|缺少)/.test(error?.message)
          ? error.message : '请检查文件权限和可用空间后重试。'
        task.issues.push(task.stage + '失败。' + reason + (names ? ' 请核对以下项目：' + names : ''))
        task.running = false
      })
      return { ok: true, jobId: task.id }
    }
    return migrate(body)
  })
  async function migrate(body, task?: V1ImportJob) {
    const step = async (label, work, fallback) => task ? task.step(label, work, fallback) : work()
    try {
      const originalPersona = getConfig().persona?.current
      const {
        cards: allCards,
        memories,
        current,
        revision,
        services,
        scripts,
        blocked,
        rules,
        inventory,
        works,
        additions,
        ownerQQ,
        stickers,
        stickerIndexError,
        unreadable,
      } = await scan()
      const importing = body.action === 'import' || body.action === undefined
      if (!matchesRevision(body.revision, revision, importing))
        throw Error(
          importing
            ? 'V1 待迁移内容已变化，本次未导入。请先关闭其他 V1 实例，点击「重新检测」后核对迁移内容。'
            : 'V1 文件已变化，本次未执行操作。请先关闭其他 V1 实例，再点击「重新检测」。',
        )
      if (body.action === 'rollback') {
        if (!ctx) throw Error('缺少所有者身份')
        if (!inventory.count || body.verify !== body.action)
          throw Error('请再次确认操作，并等待机器人空闲')
        return startRollback()
      }
      if (body.action === 'backup' && inventory.count)
        return { ok: true, backup: await backupV1(inventory) }
      if (body.action !== undefined && body.action !== 'import') throw Error('无效操作')
      if (unreadable) throw Error('没有可导入的数据。V1 数据无法读取，请先检查原件。')
      if (stickerIndexError) task?.issues.push('表情包未导入，无法读取 V1 的 stickers/index.json。')
      if (body.action === 'import' && !Array.isArray(body.include)) throw Error('缺少迁移清单')
      const list = Array.isArray(body.include) ? new Set(body.include) : null
      const has = (key: string) => (list ? list.has(key) : false)
      const cards = allCards.filter((c) => !list || has('card:' + c.id))
      const extras = Object.keys(additions).filter(
        (id) =>
          has('extra:' + id) &&
          (!allCards.some((c) => c.id === id) || cards.some((c) => c.id === id)),
      )
      const selected = memories.find((m) => m.id === body.persona)
      if (body.persona !== '' && !selected) throw Error('请重新选择 V1 人格')
      const settings = services.filter((s) =>
        list ? has('service:' + s.name) : body.services === true,
      )
      const files = scripts.filter((s) =>
        list
          ? has('script:' + s.slot)
          : Array.isArray(body.scripts) && body.scripts.includes(s.slot),
      )
      if (list && files.length && body.trustScripts !== true) throw Error('请确认信任选中的脚本')
      const pics = has('imagegen') ? works.imagegen : []
      const videos = has('video-out') ? works['video-out'] : []
      const peopleData = selected && (!list || has('people')) ? selected.data.people : {}
      const groupData = selected && (!list || has('groups')) ? selected.data.groups : {}
      const items = selected && (!list || has('entries')) ? selected.data.items : []
      const total = Object.keys(peopleData).length + Object.keys(groupData).length + items.length
      const days = selected && (!list || has('days')) ? selected.days : 0
      const reminders = selected && has('reminders') ? selected.reminders : []
      const images = has('stickers') ? stickers : []
      if (reminders.length && !/^\d+$/.test(ownerQQ)) throw Error('缺少原主人 QQ，请取消提醒选项')
      if (
        !total &&
        !days &&
        !images.length &&
        !reminders.length &&
        !pics.length &&
        !videos.length &&
        !extras.length &&
        !cards.length &&
        !settings.length &&
        !files.length
      )
        throw Error('没有可导入的数据')
      if (!task && body.activate && hub.busy()) throw Error('机器人正在工作，请稍后再切换人格')
      let people = 0,
        groups = 0,
        synced = 0,
        entries = 0,
        copied = 0
      let history = { messages: 0, duplicates: 0, invalid: 0 }
      let store, bot
      const db = days ? database?.() : null
      if (days && !db && !task) throw Error('请先启动数据库插件')
      if (total || days || reminders.length || images.length) {
        bot = targets().find((row) => row.id === body.botId)
        if (!bot) throw Error('请重新选择目标 QQ 机器人')
      }
      if (!task && (total || days) && !use('memory')?.forBot) throw Error('请先启动内置记忆插件')
      if (task && body.backup) task.stage = '备份 V1 原件'
      const backup = body.backup === true ? await backupV1(inventory) : ''
      const ids = new Map<string, string>()
      let added = 0
      for (const card of cards) {
        await step('人格卡和参考图「' + card.name + '」', () => {
          const result = importCards([card], personaDir())
          ids.set(card.id, result.ids.get(card.id)!)
          added += result.added
        }, undefined)
      }
      let supplemented = 0,
        overflow = 0
      for (const id of extras) {
        const extra = await step('人格补全「' + id + '」', () => {
          if (cards.some(c => c.id === id) && !ids.has(id)) throw Error('人格卡未导入')
          return installSupplement(ids.get(id) || id, additions[id])
        }, {})
        if (extra.added) supplemented++
        if (extra.overflow) overflow++
      }
      const paintings = await step('历史画作', () => copyWorks(legacyRoot(), 'imagegen', pics), 0)
      const movies = await step('生成的视频', () => copyWorks(legacyRoot(), 'video-out', videos), 0)
      const queued = reminders.length ? await step('提醒', () => queueReminders(bot.id, ownerQQ, reminders), 0) : 0
      const imported = images.length ? await step('表情包', async () => {
        const writer = use('stickers')?.legacyWriter?.(bot.id)
        if (!writer) throw Error('请启用图库插件')
        try {
          return await importStickers(legacyRoot(), images, writer.save)
        } finally { writer.close() }
      }, { added: 0, failed: 0 }) : { added: 0, failed: 0 }
      if (imported.failed) task?.issues.push(imported.failed + ' 张表情包未导入，请检查原图及图库插件。')
      const destination = ids.get(selected?.id) || originalPersona || 'dafeiyu'
      if (total || days) {
        const categories = importCategories(['people', 'groups', 'entries', 'days'].filter(k => !list || has(k)))
        store = await step(categories.join('、') + '（目标账号或人格）', () => {
          if (cards.some(c => c.id === selected.id) && !ids.has(selected.id)) throw Error('目标人格未导入')
          const memory = use('memory')
          const ref = { platform: 'qq', botId: bot.id }
          const target = memory?.forImport ? memory.forImport(ref, destination) : memory?.forBot?.(ref)
          if (!target?.importImpressions || (!task && !target.syncImportedCards)) throw Error('请先启动内置记忆插件')
          return target
        }, null)
      }
      if (total && store) await step(importCategories(['people', 'groups', 'entries'].filter(k => !list || has(k))).join('、'), async () => {
        const result = await store.importImpressions(
          { people: peopleData, groups: groupData, items },
          bot.id,
        )
        entries = result.entries
        people = result.imported.length
        groups = result.chats
        if (people) synced = store.syncImportedCards(result.imported)
      }, undefined)
      if (days && store) await step('聊天记录', async () => {
        if (!db) throw Error('无法写入聊天记录')
        const excluded = new Set<string>([...blocked, ...(await store.noMemoryIds())])
        history = await importHistory(db, getConfig(), destination, bot.id, selected.history, excluded, rules)
      }, undefined)
      for (const file of files) {
        await step('本地脚本「' + file.slot + '」', () => {
          if (!local || local.active(file.slot)) {
            task?.issues.push('本地脚本「' + file.slot + '」未导入，服务不可用或位置已被占用。')
            return
          }
          local.install(file.slot, file.source)
          copied++
        }, undefined)
      }
      if (task) task.stage = '应用人格和服务配置'
      let active = body.activate === true && ids.get(current)
      if (active && task && (getConfig().persona?.current !== originalPersona || hub.busy())) {
        active = undefined
        task.issues.push('当前人格已变化或正在使用，已保留当前选择。请在「人格管理」手动切换。')
      }
      const { cfg, added: configured, conflicts } = applyServices(getConfig(), settings)
      if (conflicts.length) task?.issues.push('保留了现有配置，未导入冲突的服务：' + conflicts.join('、'))
      if (configured || (active && cfg.persona.current !== active)) {
        if (active) cfg.persona.current = active
        try {
          setConfig(cfg)
        } catch {
          throw Error('V2 配置保存失败，请检查写入权限后重试')
        }
      }
      bridge.refresh()
      return {
        ok: true,
        ...(list ? { paintings, movies, queued, supplemented, overflow, backup } : {}),
        ...(images.length ? { stickers: imported.added, stickerFailures: imported.failed } : {}),
        cards: added,
        people,
        groups,
        synced,
        entries,
        messages: history.messages,
        invalid: history.invalid,
        services: configured,
        scripts: copied,
        skipped:
          history.duplicates +
          images.length - imported.added +
          settings.length -
          configured +
          files.length -
          copied +
          cards.length -
          added +
          total -
          people -
          groups -
          entries +
          pics.length +
          videos.length -
          paintings -
          movies +
          extras.length -
          supplemented +
          reminders.length -
          queued,
      }
    } finally {
      running = false
    }
  }
  return Object.assign(() => running || versionBusy(), versionBusy)
}
