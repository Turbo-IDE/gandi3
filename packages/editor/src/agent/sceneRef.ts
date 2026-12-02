/**
 * 场景引用：所有带 `scene` 的参数都接受三种写法 —— 完整 id、场景名、id 前缀（至少 4 位，通常给前 6 位）。
 *
 * 纯函数，输入是 `vm.getScenes()`（或 `vm.getSceneStates()`）的列表，别处（list_scenes / scene_edit / 断言 / 状态读取）可直接复用。
 * 匹配按层，前一层有命中就不再看后一层：
 *   1. id 完全相同   2. 名字完全相同   3. 名字忽略大小写与首尾空白相同   4. id 前缀
 * 同一层命中不止一个 → E_SCENE_AMBIGUOUS，列出候选，绝不取第一个；一个都没有 → E_UNKNOWN_SCENE，列出所有场景名。
 */
import {FileError} from './virtualFiles';

export interface SceneListItem {
    id: string;
    name: string;
    isEntry?: boolean;
    isCurrent?: boolean;
    state?: string;
}

/** 最短的 id 前缀长度（再短就太容易撞上）。 */
export const MIN_SCENE_ID_PREFIX = 4;

/** 给人看的短 id（前 6 位）。 */
export const shortSceneId = (id: string): string => String(id).slice(0, 6);

/**
 * 可以直接写在断言 / setup 里当场景限定的引用（`<ref>:Hero.x == 1`）。
 * 名字唯一（忽略大小写和首尾空白）且不含空白、冒号、引号、比较运算符字符、contains 时就用名字；
 * 否则用带引号的 id 前缀（至少 6 位，撞了就加长到唯一）。id 里可以有 `: ; = !`，所以 id 前缀必须加引号。
 */
export const assertionSceneRef = (scene: SceneListItem, all: SceneListItem[]): string => {
    const key = (name: string) => String(name).trim().toLowerCase();
    const unique = all.filter(item => key(item.name) === key(scene.name)).length === 1;
    if (unique && /^[^\s:"'=!<>]+$/.test(scene.name) && !/contains/i.test(scene.name)) return scene.name;
    let length = 6;
    while (length < scene.id.length && all.some(item => item.id !== scene.id && item.id.startsWith(scene.id.slice(0, length)))) length++;
    return `"${scene.id.slice(0, length)}"`;
};

const brief = (scene: SceneListItem, all?: SceneListItem[]) => ({id: scene.id, shortId: shortSceneId(scene.id), name: scene.name,
    ...(all ? {ref: assertionSceneRef(scene, all)} : {}),
    ...(scene.state === undefined ? {} : {state: scene.state}), ...(scene.isEntry ? {isEntry: true} : {})});

/** 匹配（不抛错）：返回命中的层级与候选。给需要自己处理歧义的调用方用。 */
export const matchScenes = <T extends SceneListItem>(scenes: T[], ref: unknown): {tier: 'id' | 'name' | 'name-insensitive' | 'id-prefix' | null;
    matches: T[]} => {
    const key = typeof ref === 'string' ? ref : '';
    if (!key.trim()) return {tier: null, matches: []};
    const list = Array.isArray(scenes) ? scenes : [];
    let hits = list.filter(scene => scene.id === key);
    if (hits.length) return {tier: 'id', matches: hits};
    hits = list.filter(scene => scene.name === key);
    if (hits.length) return {tier: 'name', matches: hits};
    const lowered = key.trim().toLowerCase();
    hits = list.filter(scene => String(scene.name).trim().toLowerCase() === lowered);
    if (hits.length) return {tier: 'name-insensitive', matches: hits};
    if (key.length >= MIN_SCENE_ID_PREFIX) {
        hits = list.filter(scene => scene.id.startsWith(key));
        if (hits.length) return {tier: 'id-prefix', matches: hits};
    }
    return {tier: null, matches: []};
};

/** 解析一个场景引用；歧义 / 找不到都抛 FileError（E_SCENE_AMBIGUOUS / E_UNKNOWN_SCENE）。 */
export const resolveSceneRef = <T extends SceneListItem>(scenes: T[], ref: unknown): T => {
    const {matches} = matchScenes(scenes, ref);
    if (matches.length === 1) return matches[0];
    const list = Array.isArray(scenes) ? scenes : [];
    if (matches.length > 1) {
        throw new FileError('E_SCENE_AMBIGUOUS', `Scene reference ${JSON.stringify(ref)} matches ${matches.length} scenes; ` +
            'use the full scene id', undefined, {ref, candidates: matches.map(item => brief(item, list))});
    }
    throw new FileError('E_UNKNOWN_SCENE', `No scene matches ${JSON.stringify(ref)}. Scenes: ` +
        (list.length ? list.map(scene => JSON.stringify(scene.name)).join(', ') : '(none)'),
    undefined, {ref, scenes: list.map(item => brief(item, list))});
};

/** 解析一组引用；同一个场景重复出现只留一份。 */
export const resolveSceneRefs = <T extends SceneListItem>(scenes: T[], refs: unknown[]): T[] => {
    const out: T[] = [];
    for (const ref of refs) {
        const scene = resolveSceneRef(scenes, ref);
        if (!out.includes(scene)) out.push(scene);
    }
    return out;
};
