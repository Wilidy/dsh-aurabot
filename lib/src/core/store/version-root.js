import { lstatSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve } from 'node:path';
const followed = new Map();
export function followLinks(path) {
    const cached = followed.get(path);
    if (cached)
        return cached;
    let existing = path;
    while (!lstatSync(existing, { throwIfNoEntry: false })) {
        const parent = dirname(existing);
        if (parent === existing)
            return path;
        existing = parent;
    }
    let linked = false;
    for (let at = existing;; at = dirname(at)) {
        if (lstatSync(at, { throwIfNoEntry: false })?.isSymbolicLink())
            linked = true;
        if (dirname(at) === at)
            break;
    }
    if (!linked) {
        if (existing === path)
            followed.set(path, path);
        return path;
    }
    let real;
    try {
        real = realpathSync.native(existing);
    }
    catch {
        return path;
    }
    const result = join(real, relative(existing, path));
    followed.set(path, result);
    return result;
}
export function storageBase() {
    return followLinks(resolve(process.env.AURABOT_DATA_DIR ||
        join(process.env.DSH_HOME || join(homedir(), '.dsh'), 'plugins-data', 'aurabot')));
}
export function storageRoot() {
    const base = storageBase();
    return basename(base) === 'v2' ? base : join(base, 'v2');
}
