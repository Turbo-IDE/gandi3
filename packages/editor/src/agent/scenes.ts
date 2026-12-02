/**
 * list_scenes / scene_edit：场景管理工具的实现（纯 VM 层，不依赖编辑器 UI；回收站、空舞台、还原点由调用方注入）。
 *
 * 原则：
 * - 全部走 VM 的场景 API（addScene / renameScene / deleteScene / setEntryScene / reorderScene / moveSpriteToScene /
 *   setSpriteScenes / setVariableScope），不自己动场景表、变量表。
 * - 不切换用户的视野：除 action:"edit" 之外，所有动作前后编辑场景、前台场景都不变。
 * - 拒绝原因结构化：把 scene-manager.js 的中文异常原样映射成 E_SCENE_*（见 scenePaths.ts 的 sceneError），不吞错误。
 * - 删除和作用域修改先 dry-run：不带 confirm:true 只返回将发生什么。
 */
import {FileError} from './virtualFiles';
import type {TurnLog} from './turns';
import {sceneHasSpriteName, sceneTable, spriteNamesInScene, supportsScenes, unusedSpriteName, type SceneRow, type SceneTable} from './sceneModel';
import {viaVm, viaVmAsync} from './scenePaths';
import {resolveSceneRef, resolveSceneRefs, type SceneListItem} from './sceneRef';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export const SCENE_ACTIONS = ['create', 'rename', 'duplicate', 'delete', 'reorder', 'set_entry', 'edit', 'move_sprite',
    'copy_sprite', 'set_sprite_scenes', 'set_variable_scope'] as const;
export type SceneAction = typeof SCENE_ACTIONS[number];

/** 调用方注入的、依赖编辑器 UI 的部分。 */
export interface SceneEditHooks {
    /** 一份空场景舞台的 sb3 JSON（编辑器的 blankStage）。create 不带 copyFrom 时必须有。 */
    blankStage?: () => Record<string, unknown>;
    /** 把角色收进回收站（编辑器的 rememberSprite）。delete 前对场景里每个角色调一次。 */
    recycleSprite?: (targetId: string) => Promise<unknown> | unknown;
    /** 第一次真正改作品之前调（dry-run 不调）：登记「本轮含场景操作」并存还原点。 */
    beforeEdit?: (action: SceneAction) => Promise<unknown> | unknown;
    /** 每个 await 之后调：操作被取消 / 会话失效时抛错。 */
    check?: () => void;
}

/** 协作中每个动作要哪些权限（执行前一次判完，缺哪项说哪项）。 */
export const scenePermissions = (action: string): string[] => {
    switch (action) {
    case 'edit': return []; // 只换本机的编辑视野，不改作品
    case 'create': case 'duplicate': return ['edit.scenes', 'edit.sprites'];
    // delete 还会把其它角色积木里引用该场景的字段改成场景名并发积木变更（服务端 targets/<id>/blocks 要 edit.blocks）：一律要求
    case 'delete': return ['edit.scenes', 'edit.sprites', 'edit.blocks'];
    case 'move_sprite': case 'copy_sprite': case 'set_sprite_scenes': return ['edit.scenes', 'edit.sprites'];
    case 'set_variable_scope': return ['edit.scenes', 'edit.blocks'];
    default: return ['edit.scenes'];
    }
};

/**
 * 协作中执行前的权限判断（在改 VM 之前；缺哪项说哪项）。正在进入协作时一律不许。
 * state 由调用方给（tools.tsx 从协作状态取），方便不起浏览器就能测。
 */
export const assertScenePermission = (action: string, state: {joining: boolean; collab: boolean; perms: string[]}): void => {
    if (state.joining) throw new FileError('E_PERM', 'Joining a collaboration room: wait before writing', undefined, {missingPermission: 'edit.*'});
    if (!state.collab) return;
    for (const perm of scenePermissions(action)) {
        if (!state.perms.includes(perm)) throw new FileError('E_PERM', `No permission in this collaboration room: ${perm}` +
            (action === 'delete' && perm === 'edit.blocks' ? ' (deleting a scene rewrites the scene-switch blocks in other sprites that point at it)' : ''),
        undefined, {missingPermission: perm});
    }
};

const brief = (row: SceneRow) => ({id: row.id, name: row.name, ref: row.ref, path: row.path, order: row.order, isEntry: row.isEntry,
    isForeground: row.isForeground, isEditing: row.isEditing, state: row.state});

/** get_overview 里的场景小结：状态、入口、角色数；要全貌用 list_scenes。 */
export const sceneOverview = (vm: Any) => {
    const table = sceneTable(vm);
    return table.scenes.length ? {scenes: table.scenes.map(row => ({id: row.id, name: row.name, path: row.path, order: row.order,
        state: row.state, isEntry: row.isEntry, isForeground: row.isForeground, isEditing: row.isEditing,
        sprites: row.sprites.filter(item => !item.shared).length})),
    ...(table.sharedSprites.length ? {sharedSprites: table.sharedSprites.map(item => item.name)} : {}),
    sceneTools: 'list_scenes (full table), scene_edit (create/rename/move sprites…); each scene has a scene.json; cross-scene sprites live under /全局~shared'} : {}; // @i18n-ignore virtual path
};

/** list_scenes：场景全貌。 */
export const listScenes = (vm: Any) => {
    const table = sceneTable(vm);
    return {count: table.scenes.length, ...table,
        note: table.scenes.length ? 'Paths are directory prefixes of every file of that scene/sprite in list_files. ' +
            'Cross-scene sprites live under /全局~shared. A scene with state "unloaded" shows only its scene.json until it is loaded.' : // @i18n-ignore virtual path
            'This VM reports no scenes.'};
};

const argString = (args: Record<string, unknown>, key: string): string => {
    const value = args[key];
    if (typeof value !== 'string' || !value.trim()) throw new FileError('E_ARGS', `${key} is required (a non-empty string)`, undefined, {key});
    return value;
};

const need = (vm: Any): void => {
    if (!supportsScenes(vm)) throw new FileError('E_SCENE', 'This project has no scene support');
};

const sceneItems = (table: SceneTable): SceneListItem[] => table.scenes as unknown as SceneListItem[];
const rowOf = (table: SceneTable, ref: unknown): SceneRow => resolveSceneRef(sceneItems(table), ref) as unknown as SceneRow;

/** 目录路径表：scene:<id> / target:<id> → 目录路径。改名、删除、移动前后各取一次，差出 pathMap。 */
const directories = (table: SceneTable): Map<string, string> => {
    const map = new Map<string, string>();
    for (const row of table.scenes) {
        map.set(`scene:${row.id}`, row.path);
        if (row.stage.id) map.set(`target:${row.stage.id}`, row.stage.path);
        for (const sprite of row.sprites) if (!sprite.shared) map.set(`target:${sprite.id}`, sprite.path);
    }
    for (const sprite of table.sharedSprites) map.set(`target:${sprite.id}`, sprite.path);
    return map;
};
const diffPaths = (before: Map<string, string>, after: Map<string, string>): Record<string, string | null> => {
    const out: Record<string, string | null> = {};
    for (const [key, old] of before) {
        const now = after.get(key) ?? null;
        if (now !== old) out[old] = now;
    }
    return out;
};
const newPaths = (before: Map<string, string>, after: Map<string, string>): string[] =>
    [...after].filter(([key]) => !before.has(key)).map(([, path]) => path);

/** sprite 引用：目标 id（可带 sprite: 前缀）、角色目录路径（或其 sprite.json）、角色名（跨场景重名时要给路径或 id）。 */
export const resolveSprite = (vm: Any, ref: unknown, table: SceneTable = sceneTable(vm)): {target: Any; id: string; path: string;
    scene: SceneRow | null; shared: boolean} => {
    const raw = typeof ref === 'string' ? ref.trim() : '';
    if (!raw) throw new FileError('E_ARGS', 'sprite is required: a sprite id, its directory path, or its name', undefined, {key: 'sprite'});
    // ids are random strings that may end in "/" or contain "~": try the raw text as an id first, only then as a path
    const idKey = raw.replace(/^sprite:/, '');
    const key = idKey.replace(/\/sprite\.json$/, '').replace(/\/$/, '');
    interface Candidate {id: string; name: string; path: string; scene: SceneRow | null; shared: boolean}
    const all: Candidate[] = [];
    for (const row of table.scenes) {
        for (const sprite of row.sprites) if (!sprite.shared) all.push({...sprite, scene: row, shared: false});
    }
    for (const sprite of table.sharedSprites) all.push({id: sprite.id, name: sprite.name, path: sprite.path, scene: null, shared: true});
    const stage = table.scenes.find(row => row.stage.id === idKey || row.stage.id === key || row.stage.path === key);
    if (stage) throw new FileError('E_SPRITE_STAGE', 'The stage cannot be moved, copied or shared; every scene has its own stage', undefined, {scene: stage.name});
    let hits = all.filter(item => item.id === idKey);
    if (!hits.length) hits = all.filter(item => item.id === key);
    if (!hits.length) hits = all.filter(item => item.path === key);
    if (!hits.length) hits = all.filter(item => item.name === raw);
    if (hits.length > 1) throw new FileError('E_AMBIGUOUS_SPRITE', `Sprite name ${JSON.stringify(raw)} exists in ${hits.length} scenes; ` +
        'pass the sprite id or its directory path', undefined, {candidates: hits.map(item => ({id: item.id, path: item.path, scene: item.scene?.name ?? null}))});
    if (!hits.length) throw new FileError('E_UNKNOWN_SPRITE', `No sprite matches ${JSON.stringify(raw)}`, undefined,
        {sprites: all.slice(0, 50).map(item => ({name: item.name, id: item.id, path: item.path}))});
    const hit = hits[0];
    if (hit.scene && (hit.scene.state === 'unloaded' || hit.scene.state === 'loading'))
        throw new FileError('E_SCENE_UNLOADED', `Scene "${hit.scene.name}" is unloaded: load it first (scene_runtime load with runner:"host-stage", confirmHostStage:true; a plain load only affects the background runner)`, hit.path, {scene: hit.scene.id});
    const target = vm.runtime.scenes.getTargetInAnyScene(hit.id);
    if (!target) throw new FileError('E_UNKNOWN_SPRITE', `Sprite is no longer available: ${hit.id}`);
    return {target, id: hit.id, path: hit.path, scene: hit.scene, shared: hit.shared};
};

/**
 * 角色刚进了某个场景：VM 只拿场景自己的角色判重，跨场景角色（每个场景都看得见）不在里面，同一个场景里会出现两个同名角色。
 * 用和创建路径同一个判重函数（含跨场景角色）再看一遍，撞了就换一个名字，返回最终的名字。
 */
const settleSpriteName = (vm: Any, target: Any, sceneId: string): string => {
    const name = String(target.getName());
    if (!sceneHasSpriteName(vm, sceneId, name, target.id)) return name;
    const unique = unusedSpriteName(name, spriteNamesInScene(vm, sceneId, target.id));
    viaVm(() => vm.renameSprite(target.id, unique));
    return String(target.getName());
};

const blockCount = (target: Any): number => Object.values(target.blocks?._blocks ?? {}).filter((block: Any) => !block.shadow).length;

/** 别处的积木里有多少块引用了这个场景（场景切换菜单的字段值是场景 id）。卸载的场景没法扫，单列。 */
const referencesTo = (vm: Any, sceneId: string): {blocks: number; sprites: string[]; unscanned: string[]} => {
    const manager = vm.runtime.scenes;
    let blocks = 0;
    const sprites = new Set<string>();
    for (const target of manager.allOriginalTargets()) {
        const own = manager.sceneIdOf(target) === sceneId;
        if (own) continue;
        for (const block of Object.values(target.blocks?._blocks ?? {}) as Any[]) {
            if (Object.values(block.fields ?? {}).some((field: Any) => field?.value === sceneId)) {
                blocks++; sprites.add(`${target.getName()}`);
            }
        }
    }
    const unscanned = sceneTable(vm).scenes.filter(row => row.id !== sceneId && (row.state === 'unloaded' || row.state === 'loading')).map(row => row.name);
    return {blocks, sprites: [...sprites], unscanned};
};

/** 删入口场景时的新入口：第一个已加载的剩余场景（VM 自己只会取第一个剩余场景，可能是没加载的，那个不能当入口）。 */
const loadedSuccessor = (table: SceneTable, row: SceneRow): SceneRow | null =>
    table.scenes.find(item => item.id !== row.id && (item.state === 'live' || item.state === 'dormant')) ?? null;

const deleteImpact = (vm: Any, row: SceneRow, table: SceneTable) => {
    const manager = vm.runtime.scenes;
    const scene = manager.get(row.id);
    const targets: Any[] = scene ? manager.targetsOfScene(scene) : [];
    const sprites = targets.filter(target => !target.isStage && !manager.isSharedTarget(target)).map(target => ({
        name: target.getName(), id: target.id, path: row.sprites.find(item => item.id === target.id)?.path,
        blocks: blockCount(target), costumes: target.getCostumes().length, sounds: target.getSounds().length}));
    const unloaded = row.state === 'unloaded' || row.state === 'loading';
    const named = row.sprites.filter(item => !item.shared);
    const references = referencesTo(vm, row.id);
    const newEntry = row.isEntry ? loadedSuccessor(table, row) : null;
    // 删前台场景时 VM 切回入口场景（删的就是入口时，入口已经先换成 newEntry），入口不可用才取相邻的
    const fallback = row.isForeground ? ((row.isEntry ? newEntry : table.scenes.find(item => item.isEntry && item.id !== row.id)) ??
        table.scenes[table.scenes.indexOf(row) + 1] ?? table.scenes[table.scenes.indexOf(row) - 1]) : null;
    return {
        scene: brief(row), spriteCount: unloaded ? named.length : sprites.length,
        sprites: unloaded ? named.map(item => ({name: item.name, id: item.id, path: item.path})) : sprites,
        blocks: sprites.reduce((sum, item) => sum + item.blocks, 0),
        sceneReferences: references,
        sharedSpritesKept: table.sharedSprites.filter(item => item.scenes === '*' || item.scenes.includes(row.id))
            .map(item => ({name: item.name, id: item.id})),
        ...(row.isEntry ? {entrySceneMovesTo: newEntry?.name ?? null} : {}),
        ...(fallback ? {foregroundMovesTo: fallback.name, fallbackState: fallback.state} : {}),
        recycleBin: unloaded ? 'not possible: the scene is unloaded, so its sprites cannot be exported' :
            'sprites are put in the editor recycle bin first (the scene itself, its scene variables and order cannot be restored)'};
};

const finish = async (vm: Any, hooks: SceneEditHooks): Promise<void> => {
    // 第二个场景出现时 VM 自动装 gandiScene 扩展：等它装完，否则紧接着写场景积木会因为 schema 里没有而失败
    try { await vm._ensureSceneExtension?.(); } catch { /* the extension is reported by add_extension paths */ }
    hooks.check?.();
};

const needLoaded = (row: SceneRow, what: string): void => {
    if (row.state === 'unloaded' || row.state === 'loading')
        throw new FileError('E_SCENE_UNLOADED', `Scene "${row.name}" is ${row.state}: load it before ${what} (scene_runtime load with runner:"host-stage", confirmHostStage:true; a plain load only affects the background runner)`,
            undefined, {scene: row.id, state: row.state});
};

const checkName = (table: SceneTable, name: string, exceptId?: string): string => {
    const trimmed = name.trim();
    if (!trimmed) throw new FileError('E_SCENE_NAME', 'Scene name cannot be empty');
    if (trimmed.length > 64) throw new FileError('E_SCENE_NAME', 'Scene name is at most 64 characters');
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x1f\x7f]/.test(trimmed)) throw new FileError('E_SCENE_NAME', 'Scene name cannot contain line breaks or other control characters');
    if (table.scenes.some(row => row.id !== exceptId && row.name === trimmed))
        throw new FileError('E_SCENE_NAME_TAKEN', `A scene named "${trimmed}" already exists`, undefined, {name: trimmed});
    return trimmed;
};

/** scene_edit：改场景。 */
export const sceneEdit = async (vm: Any, args: Record<string, unknown>, hooks: SceneEditHooks = {}): Promise<Record<string, unknown>> => {
    need(vm);
    const action = args.action as SceneAction;
    if (!SCENE_ACTIONS.includes(action)) throw new FileError('E_ARGS', `action must be one of ${SCENE_ACTIONS.join(', ')}`, undefined, {key: 'action'});
    const manager = vm.runtime.scenes;
    const table = sceneTable(vm);
    const before = directories(table);
    const editingBefore = manager.editingId ?? null;
    const foregroundBefore = manager.currentId ?? null;
    const editingTargetBefore = vm.editingTarget?.id ?? null;
    const result = (extra: Record<string, unknown>) => {
        const after = sceneTable(vm);
        const afterDirs = directories(after);
        const pathMap = diffPaths(before, afterDirs);
        const created = newPaths(before, afterDirs);
        return {action, ok: true, ...extra, ...(Object.keys(pathMap).length ? {pathMap} : {}),
            ...(created.length ? {created} : {}),
            scenes: after.scenes.map(brief), entryScene: after.entryScene, editingScene: after.editingScene,
            foregroundScene: after.foregroundScene,
            viewUnchanged: (manager.editingId ?? null) === editingBefore && (manager.currentId ?? null) === foregroundBefore &&
                (vm.editingTarget?.id ?? null) === editingTargetBefore};
    };
    const begin = async (): Promise<void> => {
        await hooks.beforeEdit?.(action);
        hooks.check?.();
    };

    switch (action) {
    case 'create': {
        const name = checkName(table, argString(args, 'name'));
        if (args.copyFrom !== undefined) {
            const source = rowOf(table, args.copyFrom);
            needLoaded(source, 'copying it');
            await begin();
            const id: string = await viaVmAsync(() => vm.duplicateScene(source.id));
            hooks.check?.();
            viaVm(() => vm.renameScene(id, name));
            await finish(vm, hooks);
            return result({scene: id, name: sceneTable(vm).scenes.find(item => item.id === id)?.name ?? name, copiedFrom: source.name,
                note: 'The copy was inserted after its source; your editing scene and the running scene did not change.'});
        }
        if (!hooks.blankStage) throw new FileError('E_SCENE', 'Creating a blank scene is unavailable here (no blank stage source)');
        await begin();
        const id: string = await viaVmAsync(() => vm.addScene(name, hooks.blankStage!()));
        await finish(vm, hooks);
        // addScene 遇到重名会自己加数字后缀：返回 VM 实际用的名字
        const actual = sceneTable(vm).scenes.find(item => item.id === id)?.name ?? name;
        return result({scene: id, name: actual, ...(actual !== name ? {requestedName: name} : {}),
            note: 'The new scene is dormant. Its files appear under its path in list_files; your editing scene and the running scene did not change.'});
    }
    case 'rename': {
        const row = rowOf(table, args.scene);
        const name = checkName(table, argString(args, 'name'), row.id);
        if (name === row.name) return result({changed: false, scene: row.id, name});
        await begin();
        viaVm(() => vm.renameScene(row.id, name));
        hooks.check?.();
        return result({changed: true, scene: row.id, name, from: row.name,
            note: 'Scene blocks that referenced the old name by text are not rewritten; check them with search_files.'});
    }
    case 'duplicate': {
        const row = rowOf(table, args.scene);
        needLoaded(row, 'duplicating it');
        const wanted = typeof args.name === 'string' && args.name.trim() ? checkName(table, args.name) : null;
        await begin();
        const id: string = await viaVmAsync(() => vm.duplicateScene(row.id));
        hooks.check?.();
        if (wanted) viaVm(() => vm.renameScene(id, wanted));
        await finish(vm, hooks);
        const name = sceneTable(vm).scenes.find(item => item.id === id)?.name;
        return result({scene: id, name, copiedFrom: row.name});
    }
    case 'delete': {
        const row = rowOf(table, args.scene);
        if (table.scenes.length <= 1) throw new FileError('E_SCENE_LAST', 'A project needs at least one scene; the last scene cannot be deleted', undefined, {scene: row.id});
        if (manager._switching) throw new FileError('E_SCENE_BUSY', 'A scene switch is in progress; try again in a moment');
        const impact = deleteImpact(vm, row, table);
        // VM 删入口场景时会把入口交给「第一个剩余场景」，不管它加没加载；入口必须是已加载的场景，所以在这里先挑好
        const successor = row.isEntry ? loadedSuccessor(table, row) : null;
        if (row.isEntry && !successor) throw new FileError('E_SCENE_ENTRY_STATE', `Scene "${row.name}" is the entry scene and no other scene is loaded to become the entry scene: load one first (scene_runtime load with runner:"host-stage", confirmHostStage:true)`,
            undefined, {scene: row.id});
        if (row.isForeground && impact.fallbackState && impact.fallbackState !== 'live' && impact.fallbackState !== 'dormant')
            throw new FileError('E_SCENE_UNLOADED', `The scene to fall back to ("${impact.foregroundMovesTo}") is not loaded: load it before deleting the running scene`,
                undefined, {fallback: impact.foregroundMovesTo});
        const unloaded = row.state === 'unloaded' || row.state === 'loading';
        const namedSprites = row.sprites.filter(item => !item.shared);
        // 事先能判断的：卸载的场景导不出角色；没有回收站的调用方一个都收不了
        const unrecyclableUpFront = !hooks.recycleSprite ? 'no recycle bin is available here' :
            unloaded ? 'the scene is unloaded, so the sprite cannot be exported' : null;
        if (args.confirm !== true) {
            return {action, ok: true, dryRun: true, deleted: false, willDelete: impact,
                ...(unrecyclableUpFront && namedSprites.length ? {warning: `${namedSprites.length} sprite(s) will NOT be put in the recycle bin (${unrecyclableUpFront}): ` +
                    `${namedSprites.map(item => JSON.stringify(item.name)).join(', ')}. Only the restore point saved before the delete can bring them back.`,
                notRecycled: namedSprites.map(item => ({name: item.name, reason: unrecyclableUpFront}))} : {}),
                requires: 'Call scene_edit again with confirm:true to delete this scene. Deleting stops the running project first and cannot be undone step by step (restore the restore point to go back).'};
        }
        await begin();
        const scene = manager.get(row.id);
        const recyclable: Any[] = scene ? manager.targetsOfScene(scene).filter((target: Any) => !target.isStage && !manager.isSharedTarget(target)) : [];
        const recycled: string[] = [];
        const notRecycled: Array<{name: string; reason: string}> = [];
        if (unrecyclableUpFront) {
            for (const item of namedSprites) notRecycled.push({name: item.name, reason: unrecyclableUpFront});
        } else {
            for (const target of recyclable) {
                const name = String(target.getName());
                try {
                    if (await hooks.recycleSprite!(target.id) !== false) recycled.push(name);
                    else notRecycled.push({name, reason: 'the recycle bin could not export or store it'});
                } catch (error) {
                    notRecycled.push({name, reason: `recycling failed: ${String((error as Error)?.message ?? error)}`});
                }
                hooks.check?.();
            }
        }
        if (successor) viaVm(() => vm.setEntryScene(successor.id));
        let removed: unknown;
        try { removed = viaVm(() => vm.deleteScene(row.id)); } catch (error) {
            if (successor) { try { vm.setEntryScene(row.id); } catch { /* the entry scene is still loaded; nothing more to do */ } }
            throw error;
        }
        if (!removed) {
            if (successor) { try { vm.setEntryScene(row.id); } catch { /* as above */ } }
            throw new FileError('E_UNKNOWN_SCENE', `Scene "${row.name}" no longer exists (it was deleted by someone else)`, undefined, {scene: row.id});
        }
        hooks.check?.();
        return result({changed: true, deleted: true, scene: row.id, name: row.name, willDelete: impact, recycledSprites: recycled,
            ...(notRecycled.length ? {notRecycled, warning: `${notRecycled.length} sprite(s) were NOT put in the recycle bin: ` +
                `${notRecycled.map(item => `${JSON.stringify(item.name)} (${item.reason})`).join('; ')}. Only the restore point saved before this operation can bring them back.`} : {}),
            ...(successor ? {entrySceneMovedTo: successor.name} : {}),
            note: 'The scene was deleted. It cannot be undone step by step: use the restore point saved before this operation.'});
    }
    case 'reorder': {
        const row = rowOf(table, args.scene);
        if (!Number.isInteger(args.index) || (args.index as number) < 0)
            throw new FileError('E_ARGS', 'index must be a whole number from 0', undefined, {key: 'index'});
        const index = Math.min(args.index as number, table.scenes.length - 1);
        if (index === row.order) return result({changed: false, scene: row.id, index});
        await begin();
        viaVm(() => vm.reorderScene(row.id, index));
        hooks.check?.();
        return result({changed: true, scene: row.id, index, from: row.order});
    }
    case 'set_entry': {
        const row = rowOf(table, args.scene);
        if (row.isEntry) return result({changed: false, scene: row.id});
        if (row.state !== 'live' && row.state !== 'dormant')
            throw new FileError('E_SCENE_ENTRY_STATE', `Scene "${row.name}" is ${row.state}: only a loaded scene can be the entry scene; load it first`,
                undefined, {scene: row.id, state: row.state});
        await begin();
        viaVm(() => vm.setEntryScene(row.id));
        hooks.check?.();
        return result({changed: true, scene: row.id, previousEntry: table.entryScene?.id ?? null});
    }
    case 'edit': {
        const row = rowOf(table, args.scene);
        needLoaded(row, 'editing it');
        const changed = viaVm(() => vm.setEditingScene(row.id));
        hooks.check?.();
        return {...result({changed: !!changed, scene: row.id}), warning: 'This switched the scene the user is editing (their editor view moved). ' +
            'Prefer paths: every file and every write works in any loaded scene without switching.'};
    }
    case 'move_sprite': case 'copy_sprite': {
        const sprite = resolveSprite(vm, args.sprite, table);
        const dest = rowOf(table, args.scene);
        needLoaded(dest, action === 'move_sprite' ? 'moving a sprite into it' : 'copying a sprite into it');
        if (action === 'move_sprite' && !sprite.shared && sprite.scene?.id === dest.id)
            return result({changed: false, sprite: sprite.id, scene: dest.id});
        await begin();
        if (action === 'move_sprite') {
            const nameBefore = sprite.target.getName();
            viaVm(() => vm.moveSpriteToScene(sprite.id, dest.id));
            hooks.check?.();
            const nameAfter = settleSpriteName(vm, sprite.target, dest.id);
            return result({changed: true, sprite: sprite.id, from: sprite.shared ? 'shared' : sprite.scene?.name, scene: dest.id,
                ...(nameAfter !== nameBefore ? {renamedTo: nameAfter, renamed: {from: nameBefore, to: nameAfter},
                    note: `A sprite named "${nameBefore}" already exists in "${dest.name}" (cross-scene sprites count), so it was renamed to "${nameAfter}".`} : {}),
                ...(sprite.shared ? {note: 'The sprite was cross-scene before; it now belongs to this scene only.'} : {})});
        }
        const sourceName = sprite.target.getName();
        const copyId: string = await viaVmAsync(() => vm.copySpriteToScene(sprite.id, dest.id));
        hooks.check?.();
        const copy = manager.getTargetInAnyScene(copyId);
        const copyName = copy ? settleSpriteName(vm, copy, dest.id) : undefined;
        return result({changed: true, sprite: sprite.id, copy: copyId, copyName, scene: dest.id,
            ...(copyName && copyName !== sourceName ? {renamed: {from: sourceName, to: copyName},
                note: `"${dest.name}" already has a sprite named "${sourceName}" (cross-scene sprites count), so the copy is named "${copyName}".`} : {})});
    }
    case 'set_sprite_scenes': {
        const sprite = resolveSprite(vm, args.sprite, table);
        if (sprite.target.isModule) throw new FileError('E_SPRITE_MODULE', 'A module sprite is always available in every scene; its scene list cannot be changed');
        let spec: '*' | string[] | null;
        if (args.scenes === '*') spec = '*';
        else if (args.scenes === null) spec = null;
        else if (Array.isArray(args.scenes)) {
            if (!args.scenes.length) throw new FileError('E_ARGS', 'scenes must list at least one scene (use null to make the sprite belong to one scene again)', undefined, {key: 'scenes'});
            spec = resolveSceneRefs(sceneItems(table), args.scenes).map(item => item.id);
        } else throw new FileError('E_ARGS', 'scenes must be "*", an array of scene references, or null', undefined, {key: 'scenes'});
        await begin();
        const changed = viaVm(() => vm.setSpriteScenes(sprite.id, spec));
        hooks.check?.();
        const now = vm.getSpriteScenes(sprite.id);
        return result({changed: !!changed, sprite: sprite.id, spriteScenes: now,
            ...(spec === null ? {note: 'null returns the sprite to the scene that is running in the foreground right now.'} : {}),
            ...(spec !== null && Array.isArray(spec) ? {spriteSceneNames: spec.map(id => sceneTable(vm).scenes.find(row => row.id === id)?.name ?? id)} : {})});
    }
    case 'set_variable_scope': {
        const ref = argString(args, 'variable');
        const scope = args.scope;
        if (scope !== 'scene' && scope !== 'global' && scope !== 'local')
            throw new FileError('E_ARGS', 'scope must be "scene" (only the scene given by `scene`), "global" (shared by every scene) or "local" (only one sprite: pass `sprite`)', undefined, {key: 'scope'});
        // 变量：id 或名字；名字可能同时是几个角色的局部变量
        const found: Array<{id: string; name: string; owner: Any}> = [];
        for (const owner of manager.allOriginalTargets()) {
            for (const id of Object.keys(owner.variables ?? {})) {
                const variable = owner.variables[id];
                if (!variable || variable.type === 'broadcast_msg') continue;
                if (id === ref || variable.name === ref) found.push({id, name: variable.name, owner});
            }
        }
        const unique = new Map(found.map(item => [item.id, item]));
        if (!unique.size) throw new FileError('E_UNKNOWN_VARIABLE', `No variable or list matches ${JSON.stringify(ref)}`);
        if (unique.size > 1) throw new FileError('E_AMBIGUOUS_VARIABLE', `Variable name ${JSON.stringify(ref)} matches ${unique.size} variables; pass the variable id`,
            undefined, {candidates: [...unique.values()].map(item => ({id: item.id, name: item.name, owner: item.owner.getName?.()}))});
        const [{id: variableId, name}] = [...unique.values()];
        const home = args.scene === undefined ? null : rowOf(table, args.scene);
        if (home) needLoaded(home, 'changing a variable scope in it');
        let options: Record<string, unknown> | undefined;
        if (scope === 'local') {
            const sprite = resolveSprite(vm, args.sprite, table);
            options = {targetId: sprite.id};
        }
        const current = vm.getVariableScope(variableId);
        if (current === scope && scope !== 'local') return result({changed: false, variable: variableId, name, scope});
        // 在存还原点之前挡掉「这个变量不是你说的那个场景 / 角色的」：否则 VM 静默什么都不做，还原点却已经存了、undo_turn 被锁
        const holder = manager.variableOwner(variableId);
        if (current === 'scene' && scope === 'global' && holder?.isStage) {
            const holderScene = manager.scenes.find((item: Any) => manager.stageOfScene(item) === holder);
            const wanted = home?.id ?? manager.editingId;
            if (holderScene && holderScene.id !== wanted) throw new FileError('E_VARIABLE_SCOPE',
                `Variable "${name}" is a scene variable of scene "${holderScene.name}", not of "${table.scenes.find(row => row.id === wanted)?.name ?? wanted}": ` +
                `pass scene:${JSON.stringify(holderScene.name)} to change it`, undefined,
            {variable: variableId, belongsToScene: holderScene.name, scene: holderScene.name});
        }
        if (scope === 'local' && holder && !holder.isStage) {
            const same = options?.targetId === holder.id;
            if (same) return result({changed: false, variable: variableId, name, scope, note: 'The variable already belongs to that sprite only.'});
            throw new FileError('E_VARIABLE_SCOPE', `Variable "${name}" already belongs to sprite "${holder.getName?.()}" only; ` +
                'make it "scene" or "global" first, then "local" for another sprite', undefined, {variable: variableId, belongsToSprite: holder.getName?.()});
        }
        // 「仅本场景」说的是编辑场景（VM 的约定）；给了 scene 就在那一次同步调用里借用它，调用前后编辑场景不变
        const withHome = <T>(work: () => T): T => {
            if (!home || home.id === manager.editingId) return work();
            const previous = manager.editingId;
            manager.editingId = home.id;
            try { return work(); } finally { manager.editingId = previous; }
        };
        const impact = withHome(() => vm.getVariableScopeImpact(variableId, scope, options));
        if (!impact?.ok || impact.blocked) throw new FileError('E_VARIABLE_SCOPE', impact?.blocked ??
            'This variable cannot change scope (cloud variables and broadcasts are always global)', undefined, {variable: variableId, impact});
        const significant = impact.scenes.length || impact.losesValues.length || impact.sprites.length;
        if (significant && args.confirm !== true) {
            return {action, ok: true, dryRun: true, changed: false, variable: variableId, name, from: current, to: scope, impact,
                appliesTo: home?.name ?? table.editingScene?.name ?? null,
                requires: 'Call scene_edit again with confirm:true to apply. "scene" keeps the variable in the scene given by `scene` ' +
                    '(default: the scene being edited) and removes it from the others; "global" keeps that scene\'s value for every scene.'};
        }
        await begin();
        const changed = withHome(() => vm.setVariableScope(variableId, scope, options));
        hooks.check?.();
        return result({changed: !!changed, variable: variableId, name, from: current, to: vm.getVariableScope(variableId), impact,
            appliesTo: home?.name ?? table.editingScene?.name ?? null});
    }
    default: throw new FileError('E_ARGS', `Unknown action ${String(action)}`);
    }
};


/** tools.tsx 注入的、与本轮撤销记录和还原点有关的依赖。 */
export interface SceneEditDeps extends Omit<SceneEditHooks, 'beforeEdit'> {
    turns: Pick<TurnLog, 'noteSceneOperation' | 'noteRestorePoint' | 'hasSceneOperation' | 'forgetSceneOperation'>;
    /**
     * 存一个整份作品的版本，返回它的 id（编辑器的 saveRestorePoint）。传的是动作名，版本的说明由调用方翻译成人话
     * （这个文件不能引 @/i18n：场景的无头测试用 esbuild 打包，跑不了 Vite 的 import.meta.glob）。
     */
    saveRestorePoint: (action: string) => Promise<{id: string} | null | undefined>;
}

/** 作品里场景相关的状态摘要：场景表（含角色、入口、顺序）、场景变量名单、每个角色的名字和变量。失败后用它判断作品有没有被动过。 */
const projectFingerprint = (vm: Any): string => {
    const manager = vm.runtime.scenes;
    const table = sceneTable(vm);
    // 线程数、暂停、状态这类运行时的数字不算作品改动
    const shape = table.scenes.map(row => [row.id, row.name, row.order, row.isEntry, row.stage.id,
        row.sprites.map(item => `${item.id}/${item.name}/${item.shared}`)]);
    return JSON.stringify([shape, table.sharedSprites, manager?.sceneVarIds ? [...manager.sceneVarIds].sort() : null,
        (manager?.allOriginalTargets?.() ?? []).map((target: Any) => [target.id, target.getName?.(),
            Object.keys(target.variables ?? {}).sort()])]);
};

/**
 * scene_edit 的完整流程：本轮第一次真正改作品之前存一个还原点，存成功了才登记「含场景操作」（dry-run 与 edit 视野切换不算）。
 * - 还原点存不下来：操作不执行，E_RESTORE_POINT_FAILED（不能没有还原点却承诺有），也不登记。
 * - 登记之后操作失败、而作品确实没被动过：撤销登记，undo_turn 不会被一个没发生的操作锁死。
 * undo_turn 遇到登记过的轮会指向 restore（见 turns.ts）。
 */
export const runSceneEdit = async (vm: Any, args: Record<string, unknown>, deps: SceneEditDeps): Promise<Record<string, unknown>> => {
    let registered = false;
    let fingerprint = '';
    try {
        return await sceneEdit(vm, args, {blankStage: deps.blankStage, recycleSprite: deps.recycleSprite, check: deps.check,
            beforeEdit: async action => {
                if (action === 'edit') return; // 只换视野，不改作品
                if (!deps.turns.hasSceneOperation()) {
                    let point: {id: string} | null | undefined;
                    try { point = await deps.saveRestorePoint(action); } catch (error) {
                        if ((error as {code?: string})?.code === 'E_CANCELLED') throw error;
                        throw new FileError('E_RESTORE_POINT_FAILED', `The restore point could not be saved (${String((error as Error)?.message ?? error)}), ` +
                            `so scene_edit ${action} was NOT run and nothing changed. Fix the cause (storage full? browser storage blocked?) and retry.`,
                        undefined, {action, cause: String((error as Error)?.message ?? error)});
                    }
                    deps.turns.noteSceneOperation(action);
                    deps.turns.noteRestorePoint(point?.id);
                } else deps.turns.noteSceneOperation(action);
                registered = true;
                fingerprint = projectFingerprint(vm);
            }});
    } catch (error) {
        if (registered && projectFingerprint(vm) === fingerprint) deps.turns.forgetSceneOperation();
        throw error;
    }
};
