/**
 * 每个场景一个 scene.json（kind "scene"，路径 /<场景>~id6/scene.json）。
 *
 * 读：场景全貌（状态、入口、顺序、角色名单、跨场景角色）。写：只有 name / order / isEntry:true，
 * 走 VM 的 renameScene / reorderScene / setEntryScene，校验失败给 E_SCENE_*。
 * 撤销：snapshot / restore（turns.ts 的整文件快照），所以一轮里的改名、改顺序、换入口都能 undo_turn。
 * 不能删：删场景用 scene_edit delete（要 confirm、先回收角色）。
 */
import {FileError, type CommitGuard, type FileSource} from './virtualFiles';
import {sceneDocument, sceneTable} from './sceneModel';
import {sceneDirectory, viaVm} from './scenePaths';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const fieldError = (message: string, path: string, details?: unknown): FileError =>
    new FileError('E_SCENE_FIELD', message, path, details);

export const sceneSources = (vm: Any, scenes: Any[], assertOptions: () => void): FileSource[] => scenes.map((scene: Any) => {
    const id = `scene:${scene.id}`;
    const path = `${sceneDirectory(scene)}/scene.json`;
    const row = () => {
        const found = sceneTable(vm).scenes.find(item => item.id === scene.id);
        if (!found) throw new FileError('E_CONFLICT', 'Scene was removed; list files again', path);
        return found;
    };
    const unloaded = scene.loaded === false;
    return {
        id, path, kind: 'scene',
        ...(unloaded ? {unloadedScene: {id: scene.id, name: scene.name,
            spriteIds: (scene.targets ?? []).map((info: Any) => String(info.id))}} : {}),
        // 修订号只看能写的那几项：游戏运行中前台 / 暂停 / 线程数一直在变，不该让 scene.json 的写入无谓冲突
        stamp: () => JSON.stringify([scene.id, ...(() => {const r = row(); return [r.name, r.order, r.isEntry, r.state === 'unloaded'];})()]),
        get: () => JSON.stringify(sceneDocument(vm, scene.id), null, 2) + '\n',
        snapshot: () => {
            const r = row();
            return {name: r.name, order: r.order, entryId: sceneTable(vm).entryScene?.id ?? null};
        },
        restore: (saved: unknown, commitGuard?: CommitGuard) => {
            assertOptions();
            const snap = saved as {name: string; order: number; entryId: string | null};
            const now = row();
            const table = sceneTable(vm);
            if (snap.name !== now.name && table.scenes.some(item => item.id !== now.id && item.name === snap.name))
                throw new FileError('E_SCENE_NAME_TAKEN', `Cannot restore the scene name "${snap.name}": another scene uses it now`, path);
            const entry = snap.entryId && snap.entryId !== table.entryScene?.id ? table.scenes.find(item => item.id === snap.entryId) : undefined;
            if (entry && entry.state !== 'live' && entry.state !== 'dormant')
                throw new FileError('E_SCENE_ENTRY_STATE', 'The previous entry scene is not loaded', path);
            commitGuard?.();
            if (snap.name !== now.name) viaVm(() => vm.renameScene(scene.id, snap.name));
            if (entry) viaVm(() => vm.setEntryScene(entry.id));
            if (snap.order !== now.order) viaVm(() => vm.reorderScene(scene.id, snap.order));
            commitGuard?.committed();
        },
        put: (value: string | Uint8Array, commitGuard?: CommitGuard) => {
            assertOptions();
            if (typeof value !== 'string') throw new FileError('E_ENCODING', 'scene.json must be text', path);
            let next: Any;
            try { next = JSON.parse(value); } catch { throw new FileError('E_JSON', 'scene.json must be JSON', path); }
            if (!next || Array.isArray(next) || typeof next !== 'object') throw new FileError('E_JSON', 'scene.json must be an object', path);
            const now = row();
            const table = sceneTable(vm);
            if (next.id !== undefined && next.id !== now.id) throw fieldError('id is read-only', path, {field: 'id'});
            let rename: string | null = null;
            if (next.name !== undefined) {
                if (typeof next.name !== 'string') throw fieldError('name must be a string', path, {field: 'name'});
                const name = next.name.trim();
                if (!name) throw new FileError('E_SCENE_NAME', 'Scene name cannot be empty', path);
                if (name !== now.name) {
                    if (table.scenes.some(item => item.id !== now.id && item.name === name))
                        throw new FileError('E_SCENE_NAME_TAKEN', `A scene named "${name}" already exists`, path);
                    rename = name;
                }
            }
            let makeEntry = false;
            if (next.isEntry !== undefined) {
                if (typeof next.isEntry !== 'boolean') throw fieldError('isEntry must be true or false', path, {field: 'isEntry'});
                if (next.isEntry && !now.isEntry) {
                    if (now.state !== 'live' && now.state !== 'dormant')
                        throw new FileError('E_SCENE_ENTRY_STATE', 'An unloaded or loading scene cannot become the entry scene; load it first', path, {state: now.state});
                    makeEntry = true;
                } else if (!next.isEntry && now.isEntry)
                    throw new FileError('E_SCENE_ENTRY', 'The entry scene cannot be unset; set another scene as the entry instead', path);
            }
            let order: number | null = null;
            if (next.order !== undefined) {
                if (!Number.isInteger(next.order) || next.order < 0) throw fieldError('order must be a whole number from 0', path, {field: 'order'});
                const wanted = Math.min(next.order, table.scenes.length - 1);
                if (wanted !== now.order) order = wanted;
            }
            commitGuard?.();
            if (rename === null && !makeEntry && order === null) {commitGuard?.committed(); return;} // nothing to change
            if (rename !== null) viaVm(() => vm.renameScene(scene.id, rename));
            if (makeEntry) viaVm(() => vm.setEntryScene(scene.id));
            if (order !== null) viaVm(() => vm.reorderScene(scene.id, order));
            commitGuard?.committed();
        }
    } as FileSource;
});
