import { frameworkVersions } from "../../../../src/core/runtime/releases.js";
import { downloadVerified } from "./v1-rollback.js";
import { createHash } from 'node:crypto';
import { oneBotAccountId, oneBotModule, notRainMeowOneBotModule, } from "../../../../src/core/config/state/onebot.js";
import { importCards, scanV1 } from "../../../../src/core/store/migrations/v1.js";
import { applyServices } from "../../../../src/core/store/migrations/v1-services.js";
import { importHistory } from "../../../../src/core/store/migrations/v1-history.js";
import { rollbackFailure, rollbackV1 } from "./v1-rollback.js";
import { legacyRoot, v1Inventory, clearV1, backupV1, } from "../../../../src/core/store/migrations/v1-archive.js";
import { copyWorks, installSupplement } from "../../../../src/core/store/migrations/v1-assets.js";
import { queueReminders } from "../../../../src/core/store/migrations/v1-reminders.js";
import { personaDir } from "../../../../src/persona/personas.js";
export function registerV1Migration({ http, ctx = undefined, prepareV1 = undefined, dataBusy = () => false, use, connections, getConfig, setConfig, hub, bridge, database, databaseHint = () => '', local, }) {
    function targets() {
        const bots = new Map();
        const legacy = getConfig().modules?.[oneBotModule]?.legacyOneBotInstances;
        for (const row of connections()) {
            if (row.platform !== 'qq' || !row.id || row.configured === false)
                continue;
            const id = oneBotAccountId(row.id, legacy);
            bots.set(id, [row.nickname, row.selfId, id].filter(Boolean).join(' · '));
        }
        if (!bots.size) {
            bots.set(oneBotAccountId(oneBotModule, legacy), 'OneBot v11（待接入）');
            bots.set(notRainMeowOneBotModule, 'NotRainMeow（待接入）');
        }
        return [...bots].map(([id, label]) => ({ id, label }));
    }
    async function scan() {
        try {
            const inventory = await v1Inventory();
            let source;
            try {
                source = { ...(await scanV1()), inventory, unreadable: false };
            }
            catch (error) {
                if (!inventory.count)
                    throw error;
                source = {
                    inventory,
                    unreadable: true,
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
                };
            }
            const revision = createHash('sha256').update(JSON.stringify(source)).digest('hex');
            return { ...source, revision };
        }
        catch (error) {
            const reason = String(error?.message || error || '').trim();
            throw Error('无法读取 V1 数据' +
                (reason ? '：' + reason : '') +
                '。请关闭 V1 并检查配置、人格卡和记忆库后重试。');
        }
    }
    http.route('/panel/v1/preview', async () => {
        const { cards, memories, current, revision, services, scripts, works, additions, inventory, ownerQQ, unreadable, } = await scan();
        return {
            ok: true,
            current,
            revision,
            detected: inventory.count > 0,
            unreadable,
            count: inventory.count,
            backupCount: inventory.backupCount,
            bytes: inventory.bytes,
            skipped: inventory.skipped.length,
            skippedSample: inventory.skipped.slice(0, 5),
            roots: inventory.names,
            rollback,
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
            bots: memories.length ? targets() : [],
        };
    });
    let changingV2 = false;
    http.route('/panel/v2/versions', async (req) => {
        if (!owner(req))
            throw Error('需要 DSH 所有者权限');
        const rows = await frameworkVersions();
        return { ok: true, versions: rows.map((r) => r.version) };
    });
    http.route('/panel/v2/install', async (req) => {
        if (req.method !== 'POST' || !owner(req))
            throw Error('需要所有者提交安装确认');
        const body = await http.readBody(req);
        if (body.confirm !== true || typeof body.version !== 'string')
            throw Error('请确认所选版本');
        if (running || versionBusy() || dataBusy() || hub.busy())
            throw Error('当前有任务正在执行，请稍后重试');
        changingV2 = true;
        try {
            const target = (await frameworkVersions()).find((r) => r.version === body.version);
            if (!target)
                throw Error('目标版本缺少可校验的 V2 发行包，当前版本未修改');
            const { restart } = await rollbackV1(ctx, getConfig().github, () => { }, (mirrors, report) => downloadVerified(mirrors, target.version, target.url, target.size, target.sha256, report), target.version);
            if (restart)
                rollback = { phase: 'reload', busy: false, restart: true, startedAt: Date.now() };
            return {
                ok: true,
                message: restart ? '安装完成，请重启 DSH' : '已安装 v' + target.version + '，请刷新控制台',
            };
        }
        finally {
            changingV2 = false;
        }
    });
    let running = false;
    let rollback = null;
    const versionBusy = () => changingV2 || !!(rollback?.busy || rollback?.restart);
    const owner = (req) => ctx?.get?.('connection')?.admit?.(req)?.peer?.principal?.kind === 'owner';
    function startRollback() {
        if (dataBusy())
            throw Error('请先完成或取消数据重置或历史回滚。');
        if (hub.busy())
            throw Error('请等待机器人空闲后再回退。');
        rollback = { phase: 'check', busy: true, startedAt: Date.now() };
        const report = (patch) => {
            rollback = { ...rollback, ...patch };
        };
        void rollbackV1(ctx, getConfig().github, report, prepareV1).then(({ restart }) => report({ phase: 'reload', busy: !restart, restart }), (error) => report({ busy: false, phase: 'failed', message: rollbackFailure(error, rollback.phase) }));
        return { ok: true, rollback };
    }
    http.route('/panel/v1/rollback', async (req, res) => {
        if (req.method === 'GET')
            return { ok: true, rollback };
        if (req.method !== 'POST' ||
            !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || ''))
            return http.send(res, 405, { ok: false, message: '请使用 POST JSON' });
        if (!owner(req))
            throw Error('请使用 DSH 所有者会话回退版本。');
        const body = await http.readBody(req);
        if (body?.confirm !== true || body.verify !== 'rollback')
            throw Error('请确认回退到 V1 版本。');
        if (running || versionBusy())
            throw Error('正在迁移或回退，请等待本次操作结束。');
        return startRollback();
    });
    http.route('/panel/v1/import', async (req, res) => {
        if (req.method !== 'POST' ||
            !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || ''))
            return http.send(res, 405, { ok: false, message: '请使用 POST JSON' });
        const body = await http.readBody(req);
        if (body?.confirm !== true || running || versionBusy())
            throw Error('请确认迁移，或等待本次迁移结束');
        running = true;
        try {
            const { cards: allCards, memories, current, revision, services, scripts, blocked, rules, inventory, works, additions, ownerQQ, } = await scan();
            if (body.revision !== revision)
                throw Error('V1 数据已变化，请重新检测');
            if (ctx && !owner(req))
                throw Error('请使用 DSH 所有者会话处理旧数据');
            if (body.action === 'clear' || body.action === 'rollback') {
                if (!ctx)
                    throw Error('缺少所有者身份');
                if (!inventory.count || body.verify !== body.action)
                    throw Error('请再次确认操作，并等待机器人空闲');
                if (body.action === 'rollback')
                    return startRollback();
                if (hub.busy())
                    throw Error('请再次确认操作，并等待机器人空闲');
                await clearV1(inventory);
                return { ok: true, cleared: inventory.count };
            }
            if (body.action === 'backup' && inventory.count)
                return { ok: true, backup: await backupV1(inventory) };
            if (body.action !== undefined && body.action !== 'import')
                throw Error('无效操作');
            if (body.action === 'import' && !Array.isArray(body.include))
                throw Error('缺少迁移清单');
            const list = Array.isArray(body.include) ? new Set(body.include) : null;
            const has = (key) => (list ? list.has(key) : false);
            const cards = allCards.filter((c) => !list || has('card:' + c.id));
            const extras = Object.keys(additions).filter((id) => has('extra:' + id) &&
                (!allCards.some((c) => c.id === id) || cards.some((c) => c.id === id)));
            const selected = memories.find((m) => m.id === body.persona);
            if (body.persona !== '' && !selected)
                throw Error('请重新选择 V1 人格');
            const settings = services.filter((s) => list ? has('service:' + s.name) : body.services === true);
            const files = scripts.filter((s) => list
                ? has('script:' + s.slot)
                : Array.isArray(body.scripts) && body.scripts.includes(s.slot));
            if (list && files.length && body.trustScripts !== true)
                throw Error('请确认信任选中的脚本');
            const pics = has('imagegen') ? works.imagegen : [];
            const videos = has('video-out') ? works['video-out'] : [];
            const peopleData = selected && (!list || has('people')) ? selected.data.people : {};
            const groupData = selected && (!list || has('groups')) ? selected.data.groups : {};
            const items = selected && (!list || has('entries')) ? selected.data.items : [];
            const total = Object.keys(peopleData).length + Object.keys(groupData).length + items.length;
            const days = selected && (!list || has('days')) ? selected.days : 0;
            const reminders = selected && has('reminders') ? selected.reminders : [];
            if (reminders.length && !/^\d+$/.test(ownerQQ))
                throw Error('缺少原主人 QQ，请取消提醒选项');
            if (!total &&
                !days &&
                !reminders.length &&
                !pics.length &&
                !videos.length &&
                !extras.length &&
                !cards.length &&
                !settings.length &&
                !files.length)
                throw Error('没有可导入的数据');
            if (body.activate && hub.busy())
                throw Error('机器人正在工作，请稍后再切换人格');
            let people = 0, groups = 0, synced = 0, entries = 0, copied = 0;
            let history = { messages: 0, duplicates: 0, invalid: 0 };
            let store, bot;
            const db = days ? database() : null;
            if (days && !db)
                throw Error(databaseHint() || '请先启动数据库插件');
            if (total || days || reminders.length) {
                bot = targets().find((row) => row.id === body.botId);
                if (!bot)
                    throw Error('请重新选择目标 QQ 机器人');
            }
            if (total || days) {
                store = use('memory')?.forBot?.({ platform: 'qq', botId: bot.id });
                if (!store?.importImpressions || !store.syncImportedCards)
                    throw Error('请先启动内置记忆插件');
            }
            const backup = body.backup === true ? await backupV1(inventory) : '';
            const { ids, added } = cards.length
                ? importCards(cards, personaDir())
                : { ids: new Map(), added: 0 };
            let supplemented = 0, overflow = 0;
            for (const id of extras) {
                const extra = installSupplement(ids.get(id) || id, additions[id]);
                if (extra.added)
                    supplemented++;
                if (extra.overflow)
                    overflow++;
            }
            const paintings = await copyWorks(legacyRoot(), 'imagegen', pics);
            const movies = await copyWorks(legacyRoot(), 'video-out', videos);
            const queued = reminders.length ? queueReminders(bot.id, ownerQQ, reminders) : 0;
            if (total || days) {
                const result = await store.importImpressions({ people: peopleData, groups: groupData, items }, bot.id);
                entries = result.entries;
                people = result.imported.length;
                groups = result.chats;
                if (people)
                    synced = store.syncImportedCards(result.imported);
                if (days) {
                    const excluded = new Set([...blocked, ...(await store.noMemoryIds())]);
                    history = await importHistory(db, getConfig(), ids.get(selected.id) || selected.id, bot.id, selected.history, excluded, rules);
                }
            }
            for (const file of files) {
                if (!local || local.active(file.slot))
                    continue;
                local.install(file.slot, file.source);
                copied++;
            }
            const active = body.activate === true && ids.get(current);
            const { cfg, added: configured } = applyServices(getConfig(), settings);
            if (configured || (active && cfg.persona.current !== active)) {
                if (active)
                    cfg.persona.current = active;
                try {
                    setConfig(cfg);
                }
                catch {
                    throw Error('V2 配置保存失败，请检查写入权限后重试');
                }
            }
            bridge.refresh();
            return {
                ok: true,
                ...(list ? { paintings, movies, queued, supplemented, overflow, backup } : {}),
                cards: added,
                people,
                groups,
                synced,
                entries,
                messages: history.messages,
                invalid: history.invalid,
                services: configured,
                scripts: copied,
                skipped: history.duplicates +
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
            };
        }
        finally {
            running = false;
        }
    });
    return versionBusy;
}
