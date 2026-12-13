import { randomUUID } from 'node:crypto';
import { createHttp } from "./http.js";
import { createLogger } from "../../src/core/support/log/logger.js";
import { rollbackFailure, rollbackV1 } from "./panel/system/v1-rollback.js";
const hints = [
    [/正在运行的 AuraBot 实例/, '另一个 DSH 正在使用这份 AuraBot 数据。关掉它后重启 DSH，或者回退到 V1。'],
    [
        /无法确认旧数据目录属于 AuraBot|发现未初始化的 v2 目录/,
        'v2 数据目录里有不是 AuraBot 创建的文件。把它们移到别处后重启 DSH，或者回退到 V1。',
    ],
    [/不能将宿主、系统或项目目录/, '数据目录指向了系统或 DSH 自己的目录，请改用单独的文件夹后重启 DSH。'],
    [/链接/, '数据目录里有软链接，请换成真实文件夹后重启 DSH，或者回退到 V1。'],
];
export function startupFailureHint(message) {
    return hints.find(([pattern]) => pattern.test(message))?.[1] || '处理上面的问题后重启 DSH，或者回退到 V1。';
}
export function mountStartupFailure(ctx, { kind, error, version, prefix }) {
    const message = String(error?.message || error || '未知错误');
    const log = createLogger({ dsh: ctx }).child('core');
    log.error('AuraBot 未能启动：' + message);
    const bootId = randomUUID();
    let rollback = null;
    const failure = () => ({
        ok: false,
        code: 'STARTUP_FAILED',
        message: 'AuraBot 未能启动：' + message,
        reason: { kind, message, hint: startupFailureHint(message) },
        version,
        bootId,
        rollback,
    });
    const http = createHttp({
        ctx,
        getConfig: () => ({}),
        log,
        prefix,
        getMods: () => ({ routeAccess: () => 'panel', handle: () => failure() }),
    });
    http.route('/panel/bootstrap', () => failure());
    http.route('/panel/pulse', () => failure());
    const owner = (req) => ctx?.get?.('connection')?.admit?.(req)?.peer?.principal?.kind === 'owner';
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
        if (rollback?.busy || rollback?.restart)
            throw Error('正在回退，请等待本次操作结束。');
        rollback = { phase: 'check', busy: true, startedAt: Date.now() };
        const report = (patch) => {
            rollback = { ...rollback, ...patch };
        };
        void rollbackV1(ctx, undefined, report).then(({ restart }) => report({ phase: 'reload', busy: !restart, restart }), (error) => report({ busy: false, phase: 'failed', message: rollbackFailure(error, rollback.phase) }));
        return { ok: true, rollback };
    });
    http.route('/panel/startup/retry', async (req, res) => {
        if (req.method !== 'POST' ||
            !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || ''))
            return http.send(res, 405, { ok: false, message: '请使用 POST JSON' });
        if (!owner(req))
            throw Error('请使用 DSH 所有者会话重新启动。');
        if (typeof ctx.fiber?.restart !== 'function')
            throw Error('当前 DSH 不支持原地重启，请重启 DSH。');
        if (rollback?.busy)
            throw Error('正在回退，请等待本次操作结束。');
        setTimeout(() => ctx.fiber.restart(), 50);
        return { ok: true };
    });
    return { startupError: { kind, message } };
}
