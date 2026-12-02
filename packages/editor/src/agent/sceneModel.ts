/**
 * 场景的只读全貌：list_scenes、get_overview / project_outline 的场景表、每个场景的 scene.json 都从这里取数。
 *
 * 数据源是 VM 的 getScenes() + getSceneStates() + getSharedSprites()，不碰 runtime 内部。
 * 本文件不依赖 vmProject.ts（vmProject 要反过来用它生成 scene.json），路径约定在 scenePaths.ts。
 */
import {FileError} from './virtualFiles';
import {SHARED_DIRECTORY, SHARED_SCENE_KEY, SHARED_SCENE_NAME, sceneDirectory, targetDirectory} from './scenePaths';
import {assertionSceneRef, resolveSceneRef, type SceneListItem} from './sceneRef';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface SceneSpriteRef {name: string; id: string; path: string; shared: boolean}
export interface SceneRow {
    id: string; name: string;
    /** 直接写进断言 / setup 的场景限定：名字唯一就是名字，否则是带引号的 id 前缀。 */
    ref: string;
    path: string; order: number; isEntry: boolean; isForeground: boolean; isEditing: boolean;
    state: string; paused: boolean; receivesInput: boolean; threadCount?: number; cloneCount?: number;
    sprites: SceneSpriteRef[]; stage: {path: string; id?: string};
}
export interface SharedSpriteRow {name: string; id: string; path: string; scenes: '*' | string[]; sceneNames: string[] | '*'}
export interface SceneTable {
    scenes: SceneRow[]; sharedSprites: SharedSpriteRow[];
    entryScene: {id: string; name: string; path: string} | null;
    editingScene: {id: string; name: string; path: string} | null;
    foregroundScene: {id: string; name: string; path: string} | null;
}

export const supportsScenes = (vm: Any): boolean => typeof vm?.getScenes === 'function' && !!vm?.runtime?.scenes;

/** VM 的场景表（getScenes 的原始形状）；不支持场景的 VM 返回 []。 */
export const rawScenes = (vm: Any): Any[] => supportsScenes(vm) ? (vm.getScenes() ?? []) : [];

/** 跨场景角色名单（getSharedSprites），每项补上 sceneSet 统一成 '*' | string[]。 */
const sharedRows = (vm: Any): Array<{id: string; name: string; scenes: '*' | string[]}> =>
    (typeof vm.getSharedSprites === 'function' ? vm.getSharedSprites() : []).map((item: Any) => ({id: String(item.id),
        name: String(item.name), scenes: item.sceneSet === '*' || !item.sceneSet ? '*' : Array.from(item.sceneSet) as string[]}));

const pseudoTarget = (info: {id: string; name: string; isStage?: boolean}): Any =>
    ({id: info.id, isStage: !!info.isStage, getName: () => info.name});

/** 场景表全貌。 */
export const sceneTable = (vm: Any): SceneTable => {
    const list = rawScenes(vm);
    const states = new Map<string, Any>((supportsScenes(vm) && typeof vm.getSceneStates === 'function' ?
        vm.getSceneStates() ?? [] : []).map((item: Any) => [item.id, item]));
    const shared = sharedRows(vm);
    const rows: SceneRow[] = list.map((scene: Any, order: number) => {
        const state = states.get(scene.id) ?? {};
        const own: SceneSpriteRef[] = (scene.targets ?? []).filter((info: Any) => !info.isStage).map((info: Any) => ({
            name: info.name, id: info.id, path: targetDirectory(scene, pseudoTarget(info)), shared: false}));
        const present: SceneSpriteRef[] = shared.filter(item => item.scenes === '*' || item.scenes.includes(scene.id))
            .map(item => ({name: item.name, id: item.id, path: targetDirectory({id: SHARED_SCENE_KEY, name: SHARED_SCENE_NAME},
                pseudoTarget(item)), shared: true}));
        const stageInfo = (scene.targets ?? []).find((info: Any) => info.isStage);
        return {id: scene.id, name: scene.name, ref: '', path: sceneDirectory(scene), order, isEntry: !!scene.isEntry,
            isForeground: state.foreground ?? !!scene.isCurrent, isEditing: state.editing ?? !!scene.isEditing,
            state: String(state.state ?? (scene.loaded === false ? 'unloaded' : 'dormant')), paused: !!state.paused,
            receivesInput: state.receivesInput ?? !!scene.isCurrent,
            ...(state.threadCount === undefined ? {} : {threadCount: state.threadCount}),
            ...(state.cloneCount === undefined ? {} : {cloneCount: state.cloneCount}),
            sprites: [...own, ...present],
            stage: {path: `${sceneDirectory(scene)}/stage`, ...(stageInfo ? {id: stageInfo.id} : {})}};
    });
    for (const row of rows) row.ref = assertionSceneRef(row, rows);
    const brief = (row: SceneRow | undefined) => row ? {id: row.id, name: row.name, path: row.path} : null;
    const sharedSprites: SharedSpriteRow[] = shared.map(item => ({name: item.name, id: item.id,
        path: targetDirectory({id: SHARED_SCENE_KEY, name: SHARED_SCENE_NAME}, pseudoTarget(item)), scenes: item.scenes,
        sceneNames: item.scenes === '*' ? '*' : item.scenes.map(id => rows.find(row => row.id === id)?.name ?? id)}));
    return {scenes: rows, sharedSprites,
        entryScene: brief(rows.find(row => row.isEntry)), editingScene: brief(rows.find(row => row.isEditing)),
        foregroundScene: brief(rows.find(row => row.isForeground))};
};

/** 场景引用（完整 id / 名字 / id 前缀）→ 场景行；找不到或有歧义抛 FileError。 */
export const findScene = (vm: Any, ref: unknown): SceneRow => {
    const table = sceneTable(vm);
    return resolveSceneRef(table.scenes as unknown as SceneListItem[], ref) as unknown as SceneRow;
};

/** 路径第 1 段（/场景~id6）对应的场景；/全局~shared 返回 'shared'；对不上返回 null。 */
export const sceneOfPath = (vm: Any, path: string): SceneRow | 'shared' | null => {
    const first = `/${path.split('/')[1] ?? ''}`;
    if (first === SHARED_DIRECTORY) return 'shared';
    return sceneTable(vm).scenes.find(row => row.path === first) ?? null;
};

/** 这个场景里（含跨场景角色）有没有叫 name 的角色。休眠、后台场景都按场景自己的名单查，不看 runtime.targets。 */
export const sceneHasSpriteName = (vm: Any, sceneId: string, name: string, exceptId?: string): boolean =>
    spriteNamesInScene(vm, sceneId, exceptId).includes(name);

/** 这个场景里（含跨场景角色）已经用掉的角色名。 */
export const spriteNamesInScene = (vm: Any, sceneId: string, exceptId?: string): string[] => {
    const scenes = vm.runtime.scenes;
    const scene = scenes?.get?.(sceneId);
    const inScene: Any[] = scene ? scenes.targetsOfScene(scene) : [];
    const shared: Any[] = scenes?.sharedTargets?.() ?? [];
    return [...inScene, ...shared].filter(target => !target.isStage && target.id !== exceptId)
        .map(target => String(target.getName?.() ?? target.sprite?.name));
};

/** 和 VM 的 StringUtil.unusedName 同一个规则：去掉末尾数字，从 2 起加数字后缀。 */
export const unusedSpriteName = (name: string, taken: string[]): string => {
    if (!taken.includes(name)) return name;
    const base = name.replace(/\d+$/, '');
    let at = 2;
    while (taken.includes(base + at)) at++;
    return base + at;
};

/** 所有场景里是否有叫 name 的角色（新建跨场景角色用）。 */
export const anySpriteHasName = (vm: Any, name: string): boolean =>
    (vm.runtime.scenes?.allOriginalTargets?.() ?? vm.runtime.targets).some((target: Any) =>
        !target.isStage && String(target.getName?.()) === name);

/** scene.json 的内容。名字 / isEntry / order 可写，其余是读到的信息。 */
export const sceneDocument = (vm: Any, sceneId: string): Record<string, unknown> => {
    const table = sceneTable(vm);
    const row = table.scenes.find(item => item.id === sceneId);
    if (!row) throw new FileError('E_UNKNOWN_SCENE', `Scene is gone: ${sceneId}`);
    return {id: row.id, name: row.name, order: row.order, isEntry: row.isEntry, state: row.state,
        isForeground: row.isForeground, isEditing: row.isEditing, paused: row.paused, receivesInput: row.receivesInput,
        sprites: row.sprites.filter(item => !item.shared).map(item => ({name: item.name, id: item.id})),
        sharedSprites: table.sharedSprites.filter(item => item.scenes === '*' || item.scenes.includes(row.id))
            .map(item => ({name: item.name, id: item.id, scenes: item.scenes})),
        writable: ['name', 'order', 'isEntry'],
        note: 'Only name, order and isEntry (true) can be written; everything else is read-only information. ' +
            (row.state === 'unloaded' ? 'This scene is unloaded: its sprites, blocks and assets are not in the file tree until it is loaded (scene_runtime load).' : '').trim()};
};
