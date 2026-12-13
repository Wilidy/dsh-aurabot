import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, writeFileSync, } from 'node:fs';
import { pluginPackage, publisherScope } from "./plugin-package.js";
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { acquireConfigLock } from "./sqlite-lock.js";
import { followLinks, storageRoot } from "./version-root.js";
import { importPreviousV2 } from "./import-version.js";
const hostRoot = () => resolve(process.env.DSH_HOME || join(homedir(), '.dsh'));
export { storageRoot };
const active = new Set();
export function organized(root = storageRoot()) {
    if (!active.has(root) && existsSync(join(root, 'config/.layout-v2')))
        active.add(root);
    return active.has(root);
}
const folders = ['logs', 'data', 'config', 'mappings'];
const paths = {
    logs: 'logs',
    audit: 'logs/audit',
    chatlog: 'logs/chat',
    backups: '.backup/zips',
    'config.json': 'config/import.json',
    modules: 'data/modules',
    'modules-data': 'data/plugins',
    'module-homes': 'data/homes',
    'owned-sessions.jsonl': 'mappings/owned-sessions.jsonl',
    'sessions.json': 'mappings/sessions.json',
};
export function layoutPath(logical) {
    const [name, ...tail] = logical.split('/');
    if (!name)
        return 'data/framework';
    if (name === 'modules-data' && tail[0]?.startsWith('@')) {
        return ['data/plugins', publisherScope(tail[0].slice(1)), ...tail.slice(1)].join('/');
    }
    if (name === 'modules-data' && tail.length) {
        const owner = tail[0];
        const installed = join(storageRoot(), 'data/modules', owner);
        const scope = ['shangxueink', 'aureth-labs'].includes(owner) ||
            existsSync(join(storageRoot(), 'data/plugins', '@' + owner)) ||
            (existsSync(installed) &&
                !['package.json', 'index.js', 'index.mjs'].some((f) => existsSync(join(installed, f))));
        if (scope && tail.length === 1)
            return 'data/plugins/' + publisherScope(owner);
        const id = scope ? tail.slice(0, 2).join('/') : owner;
        return ['data/plugins', pluginPackage(id), ...tail.slice(scope ? 2 : 1)].join('/');
    }
    if (name === 'persona-data' && tail.length === 2 && tail[1] === 'sessions.json') {
        return 'mappings/personas/' + tail[0] + '/sessions.json';
    }
    if (name === 'persona-data' && tail[1] === 'chatlog') {
        return ['logs/personas', tail[0], 'chat', ...tail.slice(2)].join('/');
    }
    return [paths[name] || 'data/framework/' + name, ...tail].join('/');
}
function directory(path) {
    mkdirSync(path, { recursive: true });
    if (relative(path, realpathSync.native(path)) || !lstatSync(path).isDirectory()) {
        throw Error('数据目录必须是实际目录：' + path);
    }
}
function migratePluginData(root) {
    const plugins = join(root, 'data/plugins');
    if (!existsSync(plugins))
        return;
    directory(plugins);
    const move = (source, id) => {
        const target = join(plugins, pluginPackage(id));
        if (existsSync(target))
            throw Error('插件数据迁移目标已存在：' + target);
        directory(source);
        directory(dirname(target));
        renameSync(source, target);
    };
    const installed = join(root, 'data/modules');
    const owners = new Set(['shangxueink', 'aureth-labs']);
    const configs = join(root, 'config');
    for (const name of readdirSync(configs)) {
        const scope = /^plugin-(?:%40|@)?([a-z0-9._-]+)%2f/i.exec(name)?.[1];
        if (scope)
            owners.add(scope);
    }
    const mappings = join(root, 'mappings/plugin-instances.json');
    if (existsSync(mappings) && lstatSync(mappings).isFile()) {
        for (const { id } of JSON.parse(readFileSync(mappings, 'utf8'))) {
            if (typeof id === 'string' && id.includes('/'))
                owners.add(id.split('/')[0]);
        }
    }
    if (existsSync(installed))
        for (const entry of readdirSync(installed, { withFileTypes: true })) {
            if (entry.isDirectory() &&
                !existsSync(join(installed, entry.name, 'package.json')) &&
                !existsSync(join(installed, entry.name, 'index.js')) &&
                !existsSync(join(installed, entry.name, 'index.mjs')))
                owners.add(entry.name);
        }
    for (const item of readdirSync(plugins, { withFileTypes: true })) {
        if (!item.isDirectory())
            continue;
        const owner = item.name.replace(/^@/, '');
        if (!/^[a-z0-9]/i.test(owner) || item.name === publisherScope(owner))
            continue;
        const source = join(plugins, item.name);
        if (!owners.has(owner) && !item.name.startsWith('@')) {
            move(source, item.name);
            continue;
        }
        for (const plugin of readdirSync(source, { withFileTypes: true })) {
            if (plugin.isDirectory())
                move(join(source, plugin.name), item.name + '/' + plugin.name);
        }
        if (!readdirSync(source).length)
            rmdirSync(source);
    }
}
export function prepareStorage() {
    const root = storageRoot();
    for (const protectedPath of [homedir(), hostRoot(), tmpdir(), process.cwd()].map((path) => followLinks(resolve(path)))) {
        const child = relative(root, protectedPath);
        if (!child || (!isAbsolute(child) && child.split(/[\\/]/)[0] !== '..')) {
            throw Error('不能将宿主、系统或项目目录作为 AuraBot 数据目录');
        }
    }
    importPreviousV2(root);
    directory(root);
    const marker = join(root, 'config/.layout-v2');
    active.delete(root);
    for (const folder of folders)
        directory(join(root, folder));
    directory(join(root, 'data/framework'));
    const lockFile = join(root, 'config/.lock.sqlite');
    const existingLock = lstatSync(lockFile, { throwIfNoEntry: false });
    if (existingLock && (!existingLock.isFile() || existingLock.nlink !== 1))
        throw Error('配置锁文件不是独立文件');
    const lock = acquireConfigLock(lockFile);
    try {
        if (!existsSync(marker)) {
            const entries = readdirSync(root).filter((name) => !folders.includes(name) && name !== '.backup');
            if (entries.length && existsSync(join(root, 'config.json'))) {
                const source = join(root, 'config.json');
                if (!lstatSync(source).isFile())
                    throw Error('旧配置必须是普通文件');
                const config = JSON.parse(readFileSync(source, 'utf8').replace(/^\uFEFF/, ''));
                const known = [
                    'ext',
                    'modules',
                    'owners',
                    'inboundAccess',
                    'persona',
                    'ownerQQ',
                    'chat',
                    'workspaceDir',
                ];
                if (entries.some((name) => name !== 'config.json') &&
                    !known.some((key) => Object.hasOwn(config, key))) {
                    throw Error('无法确认旧配置属于 AuraBot：' + root);
                }
            }
            if (entries.length &&
                !['config.json', 'config/import.json', 'config/global.json'].some((file) => existsSync(join(root, file)))) {
                const recognized = /^(?:modules(?:-data)?|module-homes|personas?|persona-data|sessions\.json|chatlog|audit|bots|dev-build\.(?:pid|lock)|(?:identity|memory|usage|database)\.sqlite(?:-wal|-shm)?|quotes\.db(?:-wal|-shm)?)$/;
                if (entries.some((name) => !recognized.test(name)))
                    throw Error('无法确认旧数据目录属于 AuraBot：' + root);
            }
            const move = (source, target) => {
                const item = lstatSync(source, { throwIfNoEntry: false });
                if (!item)
                    return;
                if (item.isSymbolicLink())
                    throw Error('旧数据路径不能是链接：' + source);
                if (lstatSync(target, { throwIfNoEntry: false }))
                    throw Error('迁移目标已存在：' + target);
                directory(dirname(target));
                renameSync(source, target);
            };
            for (const name of entries.filter((name) => name !== 'config.json'))
                move(join(root, name), join(root, layoutPath(name)));
            const personas = join(root, layoutPath('persona-data'));
            if (existsSync(personas)) {
                directory(personas);
                for (const item of readdirSync(personas, { withFileTypes: true })) {
                    if (!item.isDirectory() || item.isSymbolicLink())
                        continue;
                    for (const name of ['sessions.json', 'chatlog']) {
                        move(join(personas, item.name, name), join(root, layoutPath('persona-data/' + item.name + '/' + name)));
                    }
                }
            }
            move(join(root, 'config.json'), join(root, layoutPath('config.json')));
            writeFileSync(marker, '2\n', { flag: 'wx' });
        }
        migratePluginData(root);
        active.add(root);
    }
    finally {
        lock.close();
    }
}
