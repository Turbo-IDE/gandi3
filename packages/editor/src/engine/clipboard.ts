import type {GandiObject, Point} from './types';
import * as objects from './objects';
import type {ItemRefNs, RigPayload} from './objects';

/**
 * 装配编辑器的剪贴板：几件挂件（灯、发射器、碰撞体）和几个挂点。
 *
 *     copy(obj, {items: [{ns: 'light', id: 'l1'}], anchors: []});   // Ctrl+C
 *     await paste(obj);                                              // Ctrl+V：别的造型原位，同一张错开
 *     await paste(obj, {offset: {x: 0, y: 0}});                      // 原位粘贴
 *     await paste(obj, {at: pt});                                     // 右键「粘贴至此处」
 *     duplicate(obj, sel);                                            // Ctrl+D，不经剪贴板
 *
 * 主路径是内存里的一包（`RigPayload`）：无头、无权限、跨域 iframe 里系统剪贴板都可能不
 * 给用，内存那份永远在。系统剪贴板只是「尽力而为」：复制时把同一包写成 JSON 文本，粘贴
 * 时先看系统剪贴板里有没有我们的记号 —— 有就用它（能跨两个浏览器标签页搬灯），没有或
 * 读不到就用内存那份。
 *
 * 件的 id / name 不进包：贴出来的一律重新起 id、按同一个词根重新编号（灯 1 → 灯 2）；
 * 挂点按名字对应，对不上就解开并把挂点位置折进 dx/dy（见 objects.pasteItems）。
 */

/** 选中的东西（按节 id）。装配编辑器的选中态是按工具 id 的，接线时先换成节 id。 */
export interface ClipSel {
    items: ItemRefNs[];
    anchors: string[];
}

const MARK = 'gandi3.rig';

let memory: RigPayload | null = null;

/** 内存里现在有没有东西可贴（菜单项灰不灰用）。 */
export const hasClipboard = (): boolean => !!memory && (memory.items.length > 0 || memory.anchors.length > 0);

/** 内存里那包（探针和菜单看一眼用）。 */
export const peek = (): RigPayload | null => memory;

/**
 * 复制：打包进内存，顺手写一份到系统剪贴板。
 *
 * 什么都没选时不动剪贴板 —— 别把上一次复制的东西清掉。
 */
export const copy = (
    obj: GandiObject, sel: ClipSel, ownerOf?: (ns: string, id: string) => GandiObject | null
): RigPayload | null => {
    const payload = objects.payloadOf(obj, sel.items, sel.anchors, ownerOf);
    if (payload.items.length === 0 && payload.anchors.length === 0) {
        return null;
    }
    memory = payload;
    try {
        // 没权限 / 不安全上下文时 writeText 会拒绝或抛错，两种都吞掉
        void navigator.clipboard?.writeText?.(JSON.stringify(payload))?.catch?.(() => undefined);
    } catch {
        /* 内存那份已经存好了 */
    }
    return payload;
};

/** 把系统剪贴板文本认成我们的包；不是就 null。 */
export const parsePayload = (text: string | null | undefined): RigPayload | null => {
    if (!text || !text.includes(MARK)) {
        return null;
    }
    try {
        const v = JSON.parse(text) as Partial<RigPayload>;
        if (v && v.kind === MARK && Array.isArray(v.items)) {
            return {
                kind: MARK, spriteId: v.spriteId, objectId: v.objectId, costume: v.costume, stamp: v.stamp,
                items: v.items, anchors: Array.isArray(v.anchors) ? v.anchors : []
            };
        }
    } catch {
        /* 不是 JSON */
    }
    return null;
};

/** 先系统剪贴板、后内存：拿到要贴的那包。 */
export const read = async (): Promise<RigPayload | null> => {
    try {
        const text = await navigator.clipboard?.readText?.();
        const fromSystem = parsePayload(text);
        if (fromSystem) {
            return fromSystem;
        }
    } catch {
        /* 没权限：用内存那份 */
    }
    return memory;
};

export interface PasteOptions {
    /** 几件的中心落到这个本地坐标（鼠标在画布上时）。 */
    at?: Point;
    /** 没给 at 时每件加的偏移。都不给：贴回复制时那张造型错开 12，贴到别处原位（见 objects.pasteItems）。 */
    offset?: Point;
}

/** 粘贴：一个 batch，返回贴出来的件（按节 id），调用方拿去选中。 */
export const paste = async (obj: GandiObject, opts: PasteOptions = {}): Promise<ItemRefNs[]> => {
    const payload = await read();
    if (!payload) {
        return [];
    }
    return pasteNow(obj, payload, opts);
};

/**
 * 同一包连着贴进同一张造型（同一个物体）的次数。每多贴一次多错开 12，不叠成看不见的一摞；
 * 第一次贴：贴回复制时那张错开 12，贴到别的造型原位（和原版造型编辑器一样）。
 */
let repeat = {stamp: '', where: '', n: 0};

/** 同步版：只看内存（键盘处理器里要立刻有结果时用），或者贴一包给定的。 */
export const pasteNow = (obj: GandiObject, payload: RigPayload | null = memory, opts: PasteOptions = {}): ItemRefNs[] => {
    if (!payload) {
        return [];
    }
    if (opts.at || opts.offset) {
        return objects.pasteItems(obj, payload, opts.at ? {at: opts.at} : {offset: opts.offset});
    }
    const costume = objects.currentCostume(obj.spriteId) ?? '';
    const where = `${obj.spriteId}|${obj.id}|${costume}`;
    const home = payload.spriteId === obj.spriteId && payload.objectId === obj.id && (payload.costume ?? '') === costume;
    const n = payload.stamp && repeat.stamp === payload.stamp && repeat.where === where ? repeat.n + 1 : (home ? 1 : 0);
    repeat = {stamp: payload.stamp ?? '', where, n};
    return objects.pasteItems(obj, payload, {offset: {x: 12 * n, y: 12 * n}});
};

/** 复制一份：不经剪贴板，选中的每件原地 +12,+12 一份。 */
export const duplicate = (
    obj: GandiObject, sel: ClipSel, offset: Point = {x: 12, y: 12},
    ownerOf?: (ns: string, id: string) => GandiObject | null
): ItemRefNs[] => objects.duplicateItems(obj, sel.items, offset, ownerOf);

/** 清空内存那份（换作品时）。 */
export const clear = (): void => {
    memory = null;
};

objects.onChange({kinds: ['reset']}, clear);
