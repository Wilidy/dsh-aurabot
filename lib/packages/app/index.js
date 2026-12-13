import { lifecycle } from "./runtime/lifecycle.js";
import { registerBehavior } from "./panel/system/behavior.js";
import { migrateSessionTitles } from "../modules/chat/session/ownership.js";
import { botAccountKey } from "../../src/core/bot/account-key.js";
import { createOwnerPairing } from "../../src/core/bot/owner-pairing.js";
import { createIdentityDirectory } from "../../src/core/store/identity.js";
import { createBotProfiles } from "../../src/core/store/bot-profiles.js";
import { createChatEngines, createChatHub } from "./runtime/chat-engine.js";
import { createPluginJournal } from "./runtime/journal.js";
import { createOutboundRuntime } from "./runtime/outbound.js";
import { createMessageCounts } from "./runtime/message-counts.js";
import { createTransport } from "./runtime/transport.js";
import { createChatGateway } from "./runtime/chat-gateway.js";
import { registerUpdateRoutes } from "./panel/system/update.js";
import { registerDiagnostics } from "./panel/platform/diagnostics.js";
import { registerBackups } from "./panel/system/backups.js";
import { registerLocalRoutes } from "./panel/system/local.js";
import { registerConnectionRoutes } from "./panel/platform/connect.js";
import { migrateBilibiliSessions } from "./panel/platform/bilibili-session.js";
import { biliQrFailureMessage, startBiliQr } from "../modules/bilibili/qr.js";
import { qrSessions } from "../qr-sessions.js";
import { qqScanSessions } from "../adapters/qq/qq-official/src/qr.js";
import { createNotRainMeowController, stopNotRainMeowDaemon, } from "../adapters/qq/onebot-v11/src/notrainmeow.js";
import { faceService } from "../../src/core/message/media/sticker.js";
import { connectionRows, registerBootstrap } from "./panel/system/bootstrap.js";
import { registerNoticeHandling } from "./panel/platform/notifications.js";
import { registerActivityRoutes } from "./panel/agent/activity.js";
import { registerOutboundPolicyRoutes } from "./panel/agent/outbound-policy.js";
import { registerConfigRoutes } from "./panel/system/config.js";
import { registerPermissionRoutes } from "./panel/system/permissions.js";
import { registerPersonaRoutes } from "./panel/agent/personas.js";
import { registerV1Migration } from "./panel/system/v1-migration.js";
import { databaseMissing } from "./panel/system/database-hint.js";
import { registerModuleRoutes } from "./panel/system/modules.js";
import { registerContributors } from "./panel/system/contributors.js";
import { registerBridgeRoutes } from "./panel/platform/open-api.js";
import { consoleListener } from "./panel/system/listener.js";
import { registerModelRoutes } from "./panel/agent/models.js";
import { registerAvatarRoutes } from "./panel/platform/avatar.js";
import { readFileSync, mkdirSync } from 'node:fs';
import { join, resolve as resolvePath } from 'node:path';
import { acquireInstance } from "../../src/core/runtime/instance.js";
import { ROOT as packageRoot } from "../../src/core/support/util/root.js";
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { loadConfig, commitConfig, publicConfig, ownerAuthorizationRevision, } from "../../src/core/config/index.js";
import { quietWindowOf } from "../../src/core/support/time/time-window.js";
import { createLogger } from "../../src/core/support/log/logger.js";
import { registerSecret } from "../../src/core/support/log/redact.js";
import { workspaceDirOf, allWorkspaceDirsOf, WORKSPACE_TITLE, TOOL_WORKSPACE_TITLE, } from "../../src/core/config/workspace.js";
import { createPersonaMemoryRuntime } from "./runtime/persona-memory.js";
import { realWorkspace } from "../../src/core/runtime/workspace-move.js";
import { checkAllowed } from "../../src/chat/policy/rules/access.js";
import { canDelegate, commandKey } from "../../src/chat/policy/rules/delegation.js";
import { localMediaServices } from "../../src/local/services.js";
import { createLocal } from "../../src/local/index.js";
import { createSendEvents } from "../../src/core/bot/send-events.js";
import { roomOf } from "../../src/core/bot/room.js";
import { listHostModels } from "../../src/core/llm/catalog.js";
import { defaultModel } from "../../src/core/llm/index.js";
import { sandboxAdapterId } from "../../src/core/bot/sandbox.js";
import { acceptsInbound } from "../../src/chat/inbound/filter/global-access.js";
import { ownerRoom, isOwnerOf, ownerId, setOwnerBots } from "../../src/core/config/owners.js";
import { createDialogue } from "../../src/core/llm/session-turn.js";
import { createMediaAccess } from "../../src/core/message/media/media.js";
import { prepareStorage } from "../../src/core/store/layout.js";
import { dataDir, ensureDir } from "../../src/core/store/index.js";
import { sessionStreamProxy } from "../../src/core/llm/usage/proxy.js";
import { createContextUsage } from "../../src/core/llm/usage/context.js";
import { initUsage, usageReport, closeUsage } from "../../src/core/llm/usage/usage.js";
import { createBotsAccessor } from "../../src/core/bot/instance/registry.js";
import { registerDebugRoutes } from "./debug.js";
import { aurabotSystemPrompt, listPersonas, readPersona, currentPersonaText, resolvePersonaId, rulesText, seedPersonas, personaNow, } from "../../src/persona/personas.js";
import { readLook, lookReferences, appearanceBlock } from "../../src/persona/persona-look.js";
import { createModules, API_VERSION } from "../../src/core/module/index.js";
import { createCommunity } from "../../src/core/module/market/community.js";
import { proxyOptions } from "../../src/core/config/github-mirrors.js";
import { createApprovalRelay } from "../../src/security/approval.js";
import { captureSystemPrompt } from "../../src/security/leak-guard.js";
import { pauseSessionOpening, resumeSessionOpening } from "../modules/chat/session/reset-guard.js";
import { archiveMappedSessions } from "../modules/chat/session/ownership.js";
import { applyPendingReset, applyPendingRollback } from "./backup/reset.js";
import { applyPendingRestore, pendingModules, setPendingModules } from "./backup/backup.js";
import { cleanText } from "../../src/core/support/util/text.js";
import { createBridge } from "../../src/core/runtime/bridge.js";
import { createDangerGuard, safeOwnedSession } from "../../src/security/danger.js";
import { createAuditor } from "../modules/autotelic/index.js";
import { setDownloadLimit, setLanFileDirectory, setSsrpMode } from "../../src/core/net/index.js";
import { BUILTINS } from "../index.js";
import { ensureDevBuild } from "./support.js";
import { createHttp } from "./http.js";
import { mountStartupFailure } from "./startup-failure.js";
export const name = 'aurabot';
export const inject = [
    'agents',
    'sessions',
    'webServer',
    'timer',
    'workspaceRegistry',
    'attachments',
    'systemPrompt',
    'llm',
];
const ROOT = packageRoot;
const PKG = (() => {
    try {
        return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
    }
    catch (error) {
        return { version: '?' };
    }
})();
const VERSION = PKG.version;
const STARTED_AT = Date.now();
const PREFIX = '/aurabot/api';
export function apply(ctx) {
    let release;
    try {
        release = acquireInstance();
    }
    catch (error) {
        return mountStartupFailure(ctx, {
            kind: /正在运行的 AuraBot 实例/.test(String(error?.message)) ? 'INSTANCE_LOCKED' : 'STORAGE',
            error,
            version: VERSION,
            prefix: PREFIX,
        });
    }
    try {
        ctx.effect(() => release, 'aurabot: 运行实例');
        return startAuraBot(ctx);
    }
    catch (error) {
        if (error instanceof StorageUnavailable)
            return mountStartupFailure(ctx, {
                kind: 'STORAGE',
                error: error.cause,
                version: VERSION,
                prefix: PREFIX,
            });
        release();
        throw error;
    }
}
class StorageUnavailable extends Error {
}
function startAuraBot(ctx) {
    let previousData;
    let rolledBack;
    let resetError = '';
    try {
        previousData = applyPendingReset();
        rolledBack = applyPendingRollback();
    }
    catch (error) {
        resetError = error instanceof Error ? error.message : String(error);
    }
    if (!resetError) {
        try {
            prepareStorage();
        }
        catch (cause) {
            throw new StorageUnavailable(String(cause?.message || cause), { cause });
        }
        resumeSessionOpening(ctx);
    }
    const debugSwitch = { on: false };
    const logger = createLogger({ dsh: ctx, debugEnabled: () => debugSwitch.on });
    const log = logger.child('core');
    if (resetError)
        log.error('数据重置未完成：' + resetError);
    if (previousData)
        log.info('数据已重置，原目录已归档：' + previousData);
    if (rolledBack)
        log.info('已回滚至历史快照：' +
            rolledBack.snapshotId +
            (rolledBack.archivedCurrent
                ? '（当前数据已自动备份至 ' + rolledBack.archivedCurrent + '）'
                : ''));
    ensureDevBuild(log, ctx);
    const bootId = randomUUID();
    let panelCoreReady = false;
    let modsReady = false;
    try {
        const restored = applyPendingRestore();
        if (restored)
            log.info(`已恢复备份：${restored} 个文件，原来的文件在 backups/ 里留了底`);
    }
    catch (error) {
        log.error('恢复备份失败：', error.message);
    }
    let cfg = loadConfig();
    const migratedSessions = migrateBilibiliSessions(cfg);
    if (migratedSessions !== cfg)
        cfg = commitConfig(migratedSessions, cfg);
    debugSwitch.on = Boolean(cfg.debug);
    if (cfg.owners.length && !ownerAuthorizationRevision(cfg)) {
        try {
            cfg = commitConfig(cfg, cfg);
        }
        catch {
            log.warn('初始化主人授权记录失败，本次启动使用会话授权');
        }
    }
    let mods = null;
    let bridge = null;
    let backup;
    const getConfig = () => cfg;
    const servicesRuntime = lifecycle((message, error) => log.warn(message, String(error)));
    const onRunning = servicesRuntime.register;
    let runtime;
    let switchRevision = 0;
    let unloaded = false;
    const personaMemoryRuntime = createPersonaMemoryRuntime({
        getConfig,
        selfIdOf: (chatId) => {
            const room = roomOf(chatId);
            return room ? (botRegistry.get(room.botId, room.platform)?.selfId ?? '') : '';
        },
    });
    setLanFileDirectory(() => getConfig().security.lanFileDirectory);
    setDownloadLimit(() => getConfig().files.maxMB * 1024 ** 2);
    setSsrpMode(() => getConfig().security && getConfig().security.ssrfMode === 'loose' ? 'loose' : 'strict');
    const secrets = () => {
        registerSecret(cfg.voice?.fishApiKey);
        for (const pool of Object.values(cfg.voice?.keyPools || {})) {
            for (const account of pool.accounts || [])
                registerSecret(account.apiKey);
        }
        for (const entry of Object.values(cfg.botOverrides?.voice || {})) {
            const vc = entry?.config || {};
            registerSecret(vc.fishApiKey);
            registerSecret(vc.volcano?.apiKey);
            registerSecret(vc.minimax?.apiKey);
            registerSecret(vc.breeze?.key);
            registerSecret(vc.breeze?.password);
            for (const pool of Object.values(vc.keyPools || {})) {
                for (const account of pool?.accounts || [])
                    registerSecret(account?.apiKey);
            }
        }
        registerSecret(cfg.imageGen.apiKey);
        for (const e of cfg.imageGen.fallbacks || [])
            registerSecret(e.apiKey);
        registerSecret(cfg.bridge.token);
        registerSecret(cfg.backup?.remote?.token);
        registerSecret(cfg.backup?.remote?.webdav?.password);
    };
    let pluginConfigApplied = Promise.resolve();
    const setConfig = (next, seededPlugin) => {
        const before = cfg;
        cfg = commitConfig(migrateBilibiliSessions(next), before);
        debugSwitch.on = Boolean(cfg.debug);
        secrets();
        if (!cfg.enabled || !before.enabled) {
            if (mods && before.enabled !== cfg.enabled) {
                const revision = ++switchRevision;
                const enabling = cfg.enabled;
                const stopped = enabling ? null : stopRuntime();
                pluginConfigApplied = pluginConfigApplied
                    .then(async () => {
                    if (stopped)
                        await stopped;
                    if (unloaded)
                        return;
                    if (!enabling)
                        await mods.sync();
                    else if (revision === switchRevision && cfg.enabled)
                        await startRuntime();
                })
                    .catch((error) => {
                    log.warn('切换机器人总开关失败', error.message);
                });
            }
            return cfg;
        }
        if (bridge &&
            (before.bridge.dshTools !== cfg.bridge.dshTools ||
                before.persona.current !== cfg.persona.current))
            bridge.refresh();
        const globalChange = before.safeMode !== cfg.safeMode;
        const moduleChanges = [
            ...new Set([...Object.keys(before.modules), ...Object.keys(cfg.modules)]),
        ].filter((id) => JSON.stringify(before.modules[id]) !== JSON.stringify(cfg.modules[id]));
        if (mods && (globalChange || moduleChanges.length))
            mods.stopDisabled();
        if (mods && JSON.stringify(before.local) !== JSON.stringify(cfg.local))
            refreshLocalServices();
        mods?.emit('config', cfg, before);
        if (mods && before !== cfg) {
            const current = runtime;
            const after = cfg.ext;
            const nextModules = cfg.modules;
            pluginConfigApplied = pluginConfigApplied
                .then(async () => {
                if (!current || current.signal.aborted)
                    return;
                const started = moduleChanges.filter((id) => before.modules[id]?.enabled !== true && nextModules[id]?.enabled === true);
                const prior = { ...before.ext };
                if (seededPlugin)
                    prior[seededPlugin] = after[seededPlugin];
                for (const id of started)
                    prior[id] = after[id];
                await mods.reloadOnConfigChange(prior, after);
                if (globalChange)
                    await mods.sync();
                else if (moduleChanges.length)
                    await mods.syncSelected(moduleChanges);
                if (!current.signal.aborted && cfg.enabled)
                    hub?.remountAll();
            })
                .catch((error) => {
                log.warn('刷新插件配置失败', error.message);
            });
        }
        if (JSON.stringify(before.backup?.remote) !== JSON.stringify(cfg.backup?.remote))
            backup?.scheduleRemoteBackup();
        return cfg;
    };
    secrets();
    seedPersonas(true);
    initUsage(() => mods?.services.get('database') ?? null);
    const variable = (n, fn) => onRunning(() => ctx.systemPrompt.variable(n, (...args) => captureSystemPrompt(n, cleanText(fn(...args)))), `aurabot: 变量 ${n}`);
    const rulesOpts = (kind) => (mods ? { off: mods.builtinOff(), extra: mods.rules(kind) } : {});
    const rewrite = (event, text, ...args) => {
        const r = mods ? mods.filterSync(event, text, ...args) : text;
        return typeof r === 'string' ? r : r === null ? '' : text;
    };
    variable('aurabot_system', () => rewrite('system', aurabotSystemPrompt()));
    variable('aurabot_persona', () => {
        const id = resolvePersonaId(personaNow(cfg));
        return rewrite('persona', currentPersonaText(id) + appearanceBlock(id));
    });
    variable('aurabot_rules_private', () => {
        const base = rewrite('rules', rulesText('private', cfg, rulesOpts('private')), 'private');
        return (base +
            (cfg.security && cfg.security.dangerConfirm
                ? '\n【危险命令】终端命令如果被安全策略拦下（删根目录/格式化/关机/下载后直接执行等），把命令原文和原因如实告诉主人，等主人回复「确认」后再重试；不要换一种写法绕过。'
                : ''));
    });
    variable('aurabot_rules_social', () => rewrite('rules', rulesText('social', cfg, rulesOpts('social')), 'social'));
    variable('aurabot_rules_group_owner', () => {
        const base = rewrite('rules', rulesText('group-owner', cfg, rulesOpts('group-owner')), 'group-owner');
        return (base +
            (cfg.security && cfg.security.dangerConfirm
                ? '\n【危险命令】终端命令如果被安全策略拦下（删根目录/格式化/关机/下载后直接执行等），把命令原文和原因如实告诉主人，等主人回复「确认」后再重试；群里不做绕过。'
                : ''));
    });
    const messageCounts = createMessageCounts(dataDir(), logger.child('stats'));
    const sendEvents = createSendEvents((name, data) => mods?.claim(name, data) ?? Promise.resolve(false), (name, data) => {
        messageCounts.sent(data.elements);
        mods?.emit(name, data);
    });
    let hub = null;
    let dangerGuard = null;
    let approvalRelay = null;
    const directory = createIdentityDirectory(() => {
        ensureDir(dataDir());
        return dataDir('identity.sqlite');
    }, getConfig, (owners) => setConfig({ ...getConfig(), owners }));
    const botProfiles = createBotProfiles();
    const pairing = createOwnerPairing(getConfig, setConfig);
    const gateway = createChatGateway({
        directory,
        ctx,
        logger,
        getConfig,
        personaMemoryRuntime,
        engines: () => engines,
        claimReply: (chat, userId, text) => dangerGuard?.handleReply(chat, userId, text) ||
            approvalRelay?.handleReply(chat, userId, text),
    });
    const { flushOutbox } = gateway;
    const { botRegistry, adapterRegistry, pipeline, dispatchInbound, closeQuoteHistory } = createTransport({
        pairing,
        directory,
        database: () => mods?.services.get('database'),
        getConfig,
        log: logger.child('adapter'),
        speak: async (text) => {
            const voice = await tts.speak(text);
            return typeof voice === 'string' ? voice : String(voice?.file ?? '');
        },
        emit: (event, payload) => mods?.emit(event, payload),
        hasListeners: (event) => mods?.hasListeners(event) ?? false,
        emitAsync: (event, data) => mods?.emitAsync(event, data) ?? Promise.resolve(),
        sendEvents,
        beforeMessage: (bot, message) => {
            if (message.userId !== bot.selfId)
                messageCounts.stats.bump('received');
            return gateway.beforeMessage(bot, message);
        },
        beforeEvent: (event, data, bot, enqueue) => mods?.has('chat') ? gateway.beforeEvent(event, data, bot, enqueue) : undefined,
        respond: (session) => {
            const claimed = mods?.has('chat') && gateway.respond(session, adapterRegistry);
            return claimed ? claimed.result : mods?.emitAsync('llm', session);
        },
    });
    onRunning(() => adapterRegistry.onChange(() => {
        const liveConnections = adapterRegistry.connections();
        void botProfiles.sync(liveConnections);
        const models = cfg.chatModels;
        if (!models || !Object.keys(models.pendingBots).length)
            return;
        const pendingBots = { ...models.pendingBots };
        const bots = { ...models.bots };
        let bound = false;
        for (const row of liveConnections) {
            const account = botAccountKey(row);
            if (row.status !== 'online' || !account || !Object.hasOwn(pendingBots, row.instance))
                continue;
            bots[account] ??= pendingBots[row.instance];
            delete pendingBots[row.instance];
            bound = true;
        }
        if (bound)
            setConfig({ ...cfg, chatModels: { ...models, bots, pendingBots } });
    }));
    onRunning(() => botRegistry.on('online', (bot) => mods?.emit('bot/online', bot)));
    onRunning(() => botRegistry.on('offline', (bot, reason) => mods?.emit('bot/offline', bot, reason)));
    ctx.effect(() => () => adapterRegistry.stopAll(), 'aurabot: 适配器下线');
    const local = createLocal({ getConfig, log: logger });
    const mutes = () => mods?.services.get('mutes') ?? null;
    pipeline.setGrant((session, info) => canDelegate(getConfig(), session, commandKey(info)));
    async function listModels() {
        if (!runtime || !cfg.enabled)
            return [];
        const current = runtime;
        const catalog = mods?.services.get('llm')?.config?.model;
        const out = catalog ? await catalog.list() : await listHostModels(ctx);
        if (current.signal.aborted)
            return [];
        if (out.length)
            modelCache = out;
        return out;
    }
    let modelCache = null;
    onRunning(() => {
        const timer = setTimeout(() => void listModels().catch(() => { }), 3000);
        timer.unref?.();
        return () => clearTimeout(timer);
    });
    const use = (id) => mods?.use(id) || null;
    const stickersFor = (bot) => {
        const library = () => {
            const account = bot();
            return account?.selfId ? use('stickers')?.of?.(account) : undefined;
        };
        return {
            match: (q) => library()?.match(q) ?? null,
            elementFor: (it) => library()?.elementFor(it) ?? null,
            markUsed: (md5) => library()?.markUsed(md5),
            pickForReply: (t) => library()?.pickForReply(t) ?? null,
            collect: async (el, chatId, current) => library()?.collect(el, chatId, current) ?? { ok: false, reason: '表情包模块关着' },
            library: () => library()?.library() ?? { items: [] },
        };
    };
    const tts = {
        speak: async (text, opts) => {
            const v = mods?.services.get('voice');
            if (!v?.speak)
                throw new Error('没有插件提供 voice 服务（语音插件关着？）');
            return v.speak(text, opts);
        },
    };
    const generate = async (options) => {
        if (!runtime || !cfg.enabled)
            throw Error('机器人总开关已关闭');
        return mods.services.require('llm').generate(options);
    };
    onRunning(() => setOwnerBots(() => botRegistry.list(), (platform, id) => adapterRegistry.instanceOf(platform, id) === sandboxAdapterId));
    const engines = createChatEngines({
        active: () => Boolean(runtime && cfg.enabled),
        registry: botRegistry,
        log: logger.child('chat'),
        ownerChat: () => ownerRoom(getConfig()),
        create: (bot, scope) => createChatHub({
            bot,
            scope,
            resolveBot: (id, platform) => botRegistry.get(id, platform),
            getConfig,
            local,
            ctx,
            logger,
            stickers: stickersFor(bot),
            tts,
            use,
            mutes,
            personaMemoryRuntime,
            generate,
            modules: () => mods,
            models: () => modelCache,
            deniedTools: () => bridge?.deniedTools() || [],
        }),
    });
    hub = engines.router;
    onRunning(() => {
        void migrateSessionTitles(ctx, getConfig, log).catch((error) => log.warn('迁移会话标题失败：' + error.message));
    });
    const contextUsage = createContextUsage(() => mods.registeredNames(), (id) => mods.toolCounts(id));
    onRunning(() => ctx.on('llm/stream', sessionStreamProxy((id) => hub.chatOfSession(id), (id) => ctx.sessions?.get(id)?.header?.parentSession, contextUsage.observe)));
    const http = createHttp({ ctx, getConfig, log, prefix: PREFIX, getMods: () => mods });
    const { send, readBody, readRaw, query, answer, route, panelBlocked, adminHostBlocked, csrfBlocked, isLoopbackAddr, } = http;
    const { outbound, wirePolicySources, deliverModule } = createOutboundRuntime({
        getConfig,
        logger,
        hub,
        use,
    });
    const core = {
        hub,
        local,
        mutes,
        logger,
        bridge: null,
        bots: createBotsAccessor(botRegistry),
        canReadMedia: (bot, message) => checkAllowed(getConfig(), {
            kind: message.type,
            groupId: message.channelId,
            userId: message.userId,
            platform: bot.platform,
            botId: bot.id,
        }).allowed,
        pipeline,
        adapters: {
            start: (spec, config, signal, instance, scoped) => adapterRegistry.start(spec, config, signal, instance, scoped),
            list: () => adapterRegistry.list(),
            connections: () => adapterRegistry.connections(),
        },
        root: ROOT,
        outbound,
        ask: generate,
        tts,
        listModels,
        defaultModel: () => defaultModel(ctx, { model: {} }),
        http: { body: readBody, raw: readRaw, query, send },
        media: createMediaAccess({ root: ROOT, use, config: getConfig }),
        identity: { owner: () => String(ownerId(cfg) || '') },
        personas: {
            list: listPersonas,
            read: readPersona,
            current: () => currentPersonaText(cfg.persona.current),
            look: (sessionId) => {
                const id = resolvePersonaId((sessionId && hub.personaOf(sessionId)) || personaNow(cfg));
                const references = id ? lookReferences(id, { lazy: true }) : [];
                return {
                    get image() {
                        return references[0]?.image || null;
                    },
                    references,
                    appearance: id ? readLook(id).appearance : '',
                };
            },
        },
        getConfig,
        modules: undefined,
        dangerGuard: undefined,
        autotelicAudit: undefined,
        autotelicAuditOn: false,
    };
    const dialogue = createDialogue({
        isOwner: (session) => session.authority >= 4 &&
            directory.authority({ platform: session.platform, botId: session.bot.id }, session) >= 4,
        tools: (where, options) => mods.chatTools(where, true, options),
        generate: (prompt, turn) => generate({ ...prompt, module: 'chat', turn, observeChat: contextUsage.observe }),
    });
    mods = createModules({
        ctx,
        core,
        deliverModule,
        chatLog: createPluginJournal(hub),
        isRunning: () => Boolean(runtime),
        getConfig,
        setConfig,
        logger,
        version: VERSION,
        builtins: BUILTINS,
        personaMemoryRuntime,
        initialServices: {
            dialogue,
            'room-timeline': engines.timeline,
            'identity-directory': directory,
            'bot-profiles': botProfiles,
            'log-stream': logger,
            'local-scripts': local,
        },
    });
    const mediaServices = localMediaServices(local, getConfig);
    function refreshLocalServices() {
        for (const { slot, name, service } of mediaServices) {
            const active = local.active(slot);
            cfg.local[slot] = active;
            mods.services.setOverride(name, active ? service : null);
        }
    }
    onRunning(() => {
        refreshLocalServices();
        const off = local.watch(refreshLocalServices);
        return () => {
            off();
            for (const { name } of mediaServices)
                mods.services.setOverride(name, null);
        };
    });
    bridge = createBridge({
        ctx,
        getConfig,
        setConfig,
        hub,
        mods,
        log: logger.child('bridge'),
        version: String(VERSION),
        apiVersion: API_VERSION,
        overview: () => overview(),
        resolveBot: (id, platform) => botRegistry.get(id, platform),
    });
    core.bridge = bridge;
    core.modules = mods;
    const qqScans = qqScanSessions();
    const biliScans = qrSessions(startBiliQr, biliQrFailureMessage);
    const notRainMeow = createNotRainMeowController({
        getGithubOptions: () => getConfig().github,
        log: logger.child('notrainmeow'),
    });
    const configuredConnections = registerConnectionRoutes({
        pairing,
        http,
        mods,
        adapterRegistry,
        botProfiles,
        getConfig,
        setConfig,
        qqScans,
        biliScans,
        notRainMeow,
        onReloadError: (error) => log.warn('重试平台连接失败', error.message),
    });
    mods.services.provide('bot-connections', {
        list: () => connectionRows(Boolean(cfg.enabled), configuredConnections()),
    });
    registerBootstrap({
        getConfig,
        connections: configuredConnections,
        mods,
        coreIsReady: () => panelCoreReady,
        http,
        bootId,
        VERSION,
        areModulesReady: () => modsReady,
        adapterRegistry,
    });
    panelCoreReady = true;
    dangerGuard = createDangerGuard({
        getConfig,
        log: logger.child('危险命令'),
        deliver: (chatId, text) => hub.sendText(chatId, text),
        chatOfSession: (sessionId) => {
            try {
                return hub.chatOfSession?.(sessionId) || '';
            }
            catch (error) {
                return '';
            }
        },
        isOwnedSession: safeOwnedSession(typeof hub?.isOwnedSession === 'function'
            ? (sessionId) => hub.isOwnedSession(sessionId)
            : null),
    });
    core.dangerGuard = dangerGuard;
    approvalRelay = createApprovalRelay({
        getConfig,
        deliver: (chatId, text) => hub.sendText(chatId, text),
        chatOfSession: (id) => hub.chatOfSession(id),
        timeoutMs: (Number(getConfig().approvalTimeoutSec) || 300) * 1000,
        log,
    });
    onRunning(() => {
        let off = null;
        try {
            off = ctx.on('approval/request', (request, next) => approvalRelay.onRequest(request, next));
        }
        catch (error) {
            log.debug('挂审批应答失败：', error.message);
        }
        return () => {
            try {
                if (typeof off === 'function')
                    off();
            }
            catch (error) { }
        };
    }, 'aurabot: QQ 审批');
    onRunning(() => {
        let off = null;
        try {
            off = ctx.on('tools/pre-execute', (exec, next) => dangerGuard.preExecute(exec, next));
        }
        catch (error) {
            log.debug('挂危险命令确认失败：', error.message);
        }
        return () => {
            try {
                if (typeof off === 'function')
                    off();
            }
            catch (error) { }
        };
    }, 'aurabot: 危险命令确认');
    const autotelicAudit = createAuditor({
        dir: dataDir('modules-data', 'autotelic', 'audit'),
        chatOfSession: (sessionId) => {
            try {
                return hub.chatOfSession?.(sessionId) || '';
            }
            catch (error) {
                return '';
            }
        },
        isOwnedSession: safeOwnedSession(typeof hub?.isOwnedSession === 'function'
            ? (sessionId) => hub.isOwnedSession(sessionId)
            : null),
        ownRoot: dataDir('modules-data', 'autotelic'),
        log: logger.child('自驱审计'),
    });
    core.autotelicAuditOn = true;
    mods.services.provide('autotelic-audit', autotelicAudit);
    mods.services.provide('session-authority', {
        read: directory.authority,
        displayName: directory.displayName,
        accepts: (scope, message) => acceptsInbound(getConfig().inboundAccess, { platform: scope.platform, id: scope.botId }, message),
    });
    mods.services.provide('modules', {
        list: () => mods.summarizeModules().modules,
        sync: () => mods.sync(),
        status: () => mods.status(),
        dir: () => mods.dir(),
    });
    onRunning(() => {
        let off = null;
        try {
            off = ctx.on('tools/pre-execute', (exec, next) => autotelicAudit.preExecute(exec, next));
        }
        catch (error) {
            log.debug('挂自驱审计失败：', error.message);
        }
        return () => {
            try {
                if (typeof off === 'function')
                    off();
            }
            catch (error) { }
        };
    }, 'aurabot: 自驱审计（工具意图）');
    ctx.effect(() => {
        try {
            core.autotelicAudit = autotelicAudit;
        }
        catch { }
        return () => {
            autotelicAudit.dispose().catch(() => { });
        };
    }, 'aurabot: 自驱审计（卸载冲账）');
    const community = createCommunity({
        mods,
        getConfig,
        setConfig,
        log: logger.child('modules'),
        version: VERSION,
        httpTransport: () => mods.services.get('http')?.transport?.('market', 'market', '模块市场') ?? {
            fetcher: fetch,
            mirrors: proxyOptions(getConfig().github),
        },
    });
    onRunning(() => mods.listen('bot/online', () => flushOutbox()));
    async function restorePending(signal) {
        const left = [];
        for (const id of pendingModules()) {
            if (signal.aborted)
                return;
            const r = (await community.install(id));
            if (!r.ok && !/自己的文件夹/.test(r.message)) {
                left.push(id);
                log.warn(`恢复模块「${id}」没装上，下次启动再试：`, r.message);
            }
        }
        if (!signal.aborted)
            setPendingModules(left);
    }
    async function startRuntime() {
        if (unloaded || runtime)
            return;
        if (!cfg.enabled) {
            await mods.sync();
            modsReady = true;
            return;
        }
        const current = new AbortController();
        runtime = current;
        modsReady = false;
        try {
            servicesRuntime.start();
            await mods.boot();
        }
        catch (error) {
            await stopRuntime();
            throw error;
        }
        if (current.signal.aborted)
            return;
        modsReady = true;
        wirePolicySources();
        bridge.refresh();
        if (cfg.debug)
            hub.ensureDebugSession().catch((error) => log.warn('建调试会话失败：', error.message));
        void restorePending(current.signal).catch((error) => log.warn('恢复模块失败：', error.message));
    }
    function releaseEffects() {
        runtime?.abort();
        runtime = undefined;
        return servicesRuntime.stop();
    }
    onRunning(() => {
        backup?.scheduleRemoteBackup();
        return () => backup?.dispose();
    }, '远程备份');
    onRunning(() => () => qqScans.dispose(), 'QQ 登录');
    onRunning(() => () => biliScans.dispose(), 'B站登录');
    onRunning(() => () => notRainMeow.dispose(), 'NotRainMeow');
    onRunning(() => () => stopNotRainMeowDaemon(), 'NotRainMeow 守护进程');
    onRunning(() => () => noticeRelay.clear(), '推送通知');
    onRunning(() => () => dangerGuard.clear(), '指令确认');
    onRunning(() => () => approvalRelay.clear(), '审批');
    function stopRuntime() {
        const released = releaseEffects();
        mods.stopDisabled();
        hub.dispose();
        bridge.refresh();
        modelCache = null;
        modsReady = true;
        return Promise.allSettled([released, adapterRegistry.stopAll(), autotelicAudit.dispose()]);
    }
    const { relay: noticeRelay, workspaceList, notifyApproval, noticeQuestion, } = registerNoticeHandling({ ctx, getConfig, log, hub, approvalRelay });
    onRunning(() => {
        const off = ctx.on('session/event', (session, event) => {
            try {
                hub.onSessionEvent(session, event);
            }
            catch (error) {
                log.warn('会话事件处理出错：', error.message);
            }
            try {
                autotelicAudit.onSessionEvent(session, event);
            }
            catch (error) {
                log.debug?.('自驱审计补记失败：', error.message);
            }
            if (event && event.type === 'approval/asked')
                notifyApproval(session, event, runtime?.signal);
            if (event && event.type === 'approval/decided') {
                try {
                    noticeRelay?.cancel(String(event.data?.id || ''));
                }
                catch (error) { }
            }
            if (event && (event.type === 'tool/call' || event.type === 'tool/result'))
                noticeQuestion(session, event);
        });
        return () => {
            try {
                if (typeof off === 'function')
                    off();
            }
            catch (error) { }
        };
    }, 'aurabot: 盯会话');
    ctx.effect(() => () => {
        unloaded = true;
        const released = releaseEffects();
        noticeRelay.dispose();
        dangerGuard?.dispose();
        approvalRelay?.dispose();
        closeQuoteHistory();
        messageCounts.stats.save(true);
        directory.close();
        hub.dispose();
        const usageClosed = closeUsage();
        bridge.dispose();
        return Promise.all([released, usageClosed, mods.shutdown()]);
    }, 'aurabot: 收尾');
    async function overview(includeDiagnostics = true) {
        const memory = use('memory');
        const connections = connectionRows(Boolean(cfg.enabled), configuredConnections());
        const moodState = use('mood')?.state?.() ?? {
            value: 0,
            label: '心情模块关着',
            reason: '',
            history: [],
        };
        const { history: _moodHistory, ...moodSummary } = moodState;
        const moodBots = use('mood')?.listBots?.(connections) ?? [];
        return {
            ok: true,
            version: VERSION,
            startedAt: STARTED_AT,
            apiVersion: API_VERSION,
            config: publicConfig(cfg, mods?.fields),
            connections,
            faceMaps: adapterRegistry
                .connections()
                .filter((row) => row.status === 'online' && mods?.services.has(faceService(row.platform, row.instance)))
                .map((row) => {
                const [moduleId, instance] = row.instance.split('@');
                return {
                    label: row.nickname || row.selfId || row.id,
                    platform: row.platform,
                    route: '/ext/' + moduleId + (instance ? '/i/' + instance : '') + '/faces',
                };
            }),
            problem: connectionProblem(),
            stats: { ...messageCounts.stats.value, errors: hub.stats().errors || 0 },
            mood: moodSummary,
            moodBots,
            stickers: { count: use('stickers')?.count?.() ?? 0 },
            speakUp: use('purpose')?.state?.() ?? { count: 0 },
            purpose: purposeOverview(),
            memory: { lastConsolidate: memory?.lastConsolidate?.() ?? 0 },
            avatar: avatarInfo(),
            voice: { edgeInstalled: use('voice')?.edgeInstalled?.() ?? false },
            ...(includeDiagnostics && { song: use('song')?.status?.() ?? null }),
            sessions: hub.sessions(),
            sessionHealth: hub.sessionHealth(),
            workspaceDir: workspaceDirOf(cfg),
            workspaceReal: realWorkspace(workspaceDirOf(cfg)),
            personas: listPersonas(),
            persona: {
                current: cfg.persona.current,
            },
            modules: mods.status(),
            bridge: {
                dshTools: cfg.bridge.dshTools,
                http: cfg.bridge.http,
                hasToken: Boolean(cfg.bridge.token),
                tools: bridge.deniedTools(),
                toolsService: Boolean(ctx.get?.('tools')),
            },
        };
    }
    const HEX_RE = /[0-9a-f]{32,}/gi;
    function redactTokens(value) {
        const walk = (v) => typeof v === 'string'
            ? v.replace(HEX_RE, (m) => '（已脱敏…' + m.slice(-4) + '）')
            : Array.isArray(v)
                ? v.map(walk)
                : v && typeof v === 'object'
                    ? Object.fromEntries(Object.entries(v).map(([k, x]) => /token|secret/i.test(k) && typeof x === 'string' && x
                        ? [k, '（已脱敏…' + String(x).slice(-4) + '）']
                        : [k, walk(x)]))
                    : v;
        return walk(value);
    }
    function purposeOverview(target) {
        const pu = use('purpose');
        const account = target && pu?.settings?.(target);
        const ext = account ?? ((cfg.ext && cfg.ext.purpose) || {});
        const sp = account ?? cfg.speakUp ?? {};
        const awakeFrom = Number.isFinite(ext.awakeFrom)
            ? ext.awakeFrom
            : Number.isFinite(sp.awakeFrom)
                ? sp.awakeFrom
                : 8;
        const awakeTo = Number.isFinite(ext.awakeTo)
            ? ext.awakeTo
            : Number.isFinite(sp.awakeTo)
                ? sp.awakeTo
                : 23;
        const quiet = quietWindowOf(awakeFrom, awakeTo);
        const state = pu?.state?.(target);
        return {
            available: typeof pu?.status === 'function',
            enabled: target ? Boolean(account?.enabled) : Boolean(pu),
            targets: pu?.targets?.() ?? [],
            status: pu?.status?.(target) ?? null,
            count: state?.count ?? 0,
            reminders: state?.reminders ?? [],
            intentions: state?.intentions ?? [],
            pacing: ['conservative', 'default', 'active'].includes(ext.pacing) ? ext.pacing : 'default',
            scoringModel: ext.scoringModel && ext.scoringModel.provider && ext.scoringModel.model
                ? {
                    provider: ext.scoringModel.provider,
                    model: ext.scoringModel.model,
                    reasoningEffort: ext.scoringModel.reasoningEffort || '',
                }
                : null,
            quietStart: quiet.quietStart,
            quietEnd: quiet.quietEnd,
            dailyMax: Number.isFinite(ext.maxPerDay)
                ? ext.maxPerDay
                : Number.isFinite(sp.maxPerDay)
                    ? sp.maxPerDay
                    : null,
            awakeFrom,
            awakeTo,
        };
    }
    route('/state', async () => overview());
    route('/panel/state', () => overview(false));
    route('/usage', async (req) => {
        const { range, from, to } = query(req);
        try {
            return {
                ok: true,
                ...(await usageReport({ range, from, to })),
                latestContext: contextUsage.latest(),
            };
        }
        catch (error) {
            return {
                ok: false,
                message: error instanceof RangeError ? error.message : '用量暂时无法读取',
            };
        }
    });
    let versionBusy = () => false;
    const dataBusy = registerConfigRoutes({
        versionBusy: () => versionBusy(),
        listener: consoleListener(ctx, log),
        bootId,
        resetError,
        archiveSessions: async () => {
            await pauseSessionOpening(ctx);
            await archiveMappedSessions(ctx.workspaceRegistry || ctx.get('workspaceRegistry'), ctx.get('subagents'), {
                workspaceDirs: allWorkspaceDirsOf(getConfig()),
                workspaceTitles: [WORKSPACE_TITLE, TOOL_WORKSPACE_TITLE, 'Aurabot'],
            });
        },
        resumeSessions: () => resumeSessionOpening(ctx),
        restart: typeof ctx.fiber?.restart === 'function' ? () => ctx.fiber.restart() : undefined,
        http,
        waitPlugins: () => pluginConfigApplied,
        getConfig,
        setConfig,
        mods,
        log,
        hub,
        overview: () => overview(false),
        connections: () => adapterRegistry.connections(),
    });
    route('/debug/session', async () => {
        try {
            return await hub.ensureDebugSession();
        }
        catch (error) {
            return { ok: false, message: error.message };
        }
    });
    route('/debug/say', async (req) => {
        const b = await readBody(req);
        try {
            return await hub.debugSay(String(b.text || ''));
        }
        catch (error) {
            return { ok: false, message: error.message };
        }
    });
    registerDebugRoutes(http, pipeline, adapterRegistry, dispatchInbound, () => getConfig().inboundAccess, (message) => log.error(message));
    registerActivityRoutes({
        http,
        purposeOverview,
        getModels: () => modelCache,
        use,
        redactTokens,
        workspaceList,
        setConfig,
        getConfig,
        mods,
        log,
    });
    registerOutboundPolicyRoutes({ http, getConfig, setConfig, outbound, log });
    registerBehavior({ http, logger, mods, generate });
    registerPermissionRoutes({
        http,
        logger,
        pipeline,
        directory,
        getConfig,
        setConfig,
        bots: botRegistry,
    });
    registerUpdateRoutes({ PKG, log, getConfig, http, ROOT, VERSION });
    const { connectionProblem } = registerDiagnostics({
        http,
        getConfig,
        connections: () => adapterRegistry.connections(),
        mods,
        hub,
    });
    const openFolder = (dir) => {
        mkdirSync(dir, { recursive: true });
        const opener = process.platform === 'win32'
            ? 'explorer.exe'
            : process.platform === 'darwin'
                ? 'open'
                : 'xdg-open';
        return new Promise((resolve) => {
            const child = spawn(opener, [resolvePath(dir)], {
                detached: true,
                stdio: 'ignore',
                windowsHide: false,
            });
            child.once('error', (error) => resolve({ ok: false, message: `打不开文件夹：${dir}（${error.message}）` }));
            child.once('spawn', () => {
                child.unref();
                resolve({ ok: true, message: `已请求打开 ${dir}` });
            });
        });
    };
    versionBusy = registerV1Migration({
        dataBusy,
        http,
        ctx,
        database: () => mods?.services.get('database'),
        databaseHint: () => databaseMissing(mods?.status?.() || []),
        local,
        use,
        connections: configuredConnections,
        getConfig,
        setConfig,
        hub,
        bridge,
    });
    registerPersonaRoutes({
        http,
        ctx,
        generate,
        getConfig,
        bridge,
        hub,
        setConfig,
        log,
        community,
        openFolder,
    });
    route('/permissions/groups', async () => {
        const groups = await Promise.all(cfg.allow.groups.map(async (groupId) => ({ groupId, name: await hub.groupName(groupId) })));
        return { ok: true, groups };
    });
    backup = registerBackups({
        database: () => mods?.services.get('database'),
        http,
        VERSION,
        getConfig,
        log,
        openFolder,
        isUnloaded: () => unloaded,
        setConfig,
    });
    registerLocalRoutes({ http, local, openFolder, getConfig });
    registerContributors({ http, log });
    registerModuleRoutes({
        bots: botRegistry,
        http,
        mods,
        getConfig,
        community,
        setConfig,
        log,
        openFolder,
        hub,
        pipeline,
    });
    registerBridgeRoutes({ http, getConfig, bridge });
    registerModelRoutes({ http, listModels, generate, getConfig });
    const { avatarInfo } = registerAvatarRoutes({ http, ROOT, log });
    const booted = startRuntime();
    log.info(`Aurabot v${VERSION} 已加载｜总开关 ${cfg.enabled ? '开' : '关'}｜工作区 ${workspaceDirOf(cfg)}`);
    return {
        hub,
        bots: botRegistry,
        getConfig,
        setConfig,
        logger,
        modules: mods,
        bridge,
        ready: booted,
        get stickers() {
            return use('stickers');
        },
        get mood() {
            return use('mood');
        },
        get memory() {
            return use('memory');
        },
    };
}
