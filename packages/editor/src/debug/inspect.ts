/**
 * 直接从 VM / 渲染器里读的现场：渲染压力、内存占用、变量与列表。
 *
 * 都是同步的一次快照，面板每秒左右刷一次。读的是私有字段（`_allDrawables`、
 * `_customState` 这类），换渲染器版本时这里最先坏，坏了也只是页面空着。
 */
import {engine} from '@/vm/engine';
import {t as i18nT, tm} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const rt = (): Any => engine.vm.runtime;

export const fmtBytes = (n: number): string => {
    if (n >= 1024 * 1024) {
        return `${(n / 1024 / 1024).toFixed(1)} MB`;
    }
    if (n >= 1024) {
        return `${(n / 1024).toFixed(0)} KB`;
    }
    return `${n} B`;
};

const assetBytes = (asset: Any): number => {
    const d = asset && asset.data;
    if (!d) {
        return 0;
    }
    return d.byteLength || d.length || 0;
};

/* ---- 渲染 -------------------------------------------------------------- */

export interface CostumeInfo {
    targetId: string;
    targetName: string;
    costumeIndex: number;
    name: string;
    w: number;
    h: number;
    resolution: number;
    format: string;
    bytes: number;
    /** 按 100% 显示时占舞台面积的倍数 */
    stageRatio: number;
}

export interface RenderStats {
    stageW: number;
    stageH: number;
    drawables: number;
    skins: number;
    sprites: number;
    visible: number;
    clones: number;
    penUsed: boolean;
    effects: {targetId: string; targetName: string; clone: boolean; effects: string[]}[];
    costumes: CostumeInfo[];
    oversized: CostumeInfo[];
    costumeBytes: number;
}

export const EFFECT_TEXT: Record<string, string> = {
    color: tm('颜色'), fisheye: tm('鱼眼'), whirl: tm('漩涡'), pixelate: tm('像素化'), mosaic: tm('马赛克'), brightness: tm('亮度'), ghost: tm('虚像')
};

export const renderStats = (): RenderStats => {
    const r = rt();
    const renderer = r.renderer;
    const stageW = r.stageWidth || 480;
    const stageH = r.stageHeight || 360;
    const drawables = renderer && renderer._allDrawables ? renderer._allDrawables.filter(Boolean).length : 0;
    const skins = renderer && renderer._allSkins ? renderer._allSkins.filter(Boolean).length : 0;
    let sprites = 0;
    let visible = 0;
    let clones = 0;
    const effects: RenderStats['effects'] = [];
    const costumes: CostumeInfo[] = [];
    const seen = new Set<string>();
    let costumeBytes = 0;
    for (const t of r.targets) {
        if (!t.isStage) {
            if (t.isOriginal) {
                sprites++;
            } else {
                clones++;
            }
            if (t.visible) {
                visible++;
            }
        }
        const used = Object.keys(t.effects || {}).filter(k => t.effects[k]);
        if (used.length) {
            effects.push({targetId: t.id, targetName: t.getName(), clone: !t.isOriginal, effects: used});
        }
        if (!t.isOriginal) {
            continue;
        }
        const list: Any[] = t.sprite ? t.sprite.costumes : [];
        list.forEach((c, i) => {
            const size = c.size || [0, 0];
            const res = c.bitmapResolution || 1;
            const bytes = assetBytes(c.asset);
            const key = c.md5 || c.assetId;
            if (key && !seen.has(key)) {
                seen.add(key);
                costumeBytes += bytes;
            }
            costumes.push({
                targetId: t.id, targetName: t.getName(), costumeIndex: i, name: c.name,
                w: size[0], h: size[1], resolution: res, format: c.dataFormat || '', bytes,
                stageRatio: ((size[0] / res) * (size[1] / res)) / (stageW * stageH)
            });
        });
    }
    costumes.sort((a, b) => (b.w * b.h) - (a.w * a.h));
    const oversized = costumes.filter(c => c.format !== 'svg' && c.stageRatio > 1.5);
    const penUsed = !!(r.ext_pen && r.ext_pen._penSkinId >= 0);
    return {stageW, stageH, drawables, skins, sprites, visible, clones, penUsed, effects, costumes, oversized, costumeBytes};
};

/* ---- 内存 -------------------------------------------------------------- */

export interface BigList {
    ownerId: string;
    owner: string;
    clone: boolean;
    id: string;
    name: string;
    length: number;
    /** 估的字符数（超过 5 万项按抽样推） */
    chars: number;
}

export interface MemoryStats {
    heapUsed: number | null;
    heapTotal: number | null;
    heapLimit: number | null;
    targets: number;
    sprites: number;
    clones: number;
    threads: number;
    blocks: number;
    variables: number;
    lists: number;
    listItems: number;
    biggestLists: BigList[];
    costumeBytes: number;
    costumes: number;
    soundBytes: number;
    sounds: number;
}

const charsOf = (list: Any[]): number => {
    const n = list.length;
    if (n <= 50000) {
        let c = 0;
        for (let i = 0; i < n; i++) {
            c += String(list[i]).length;
        }
        return c;
    }
    let c = 0;
    const step = Math.floor(n / 5000);
    let k = 0;
    for (let i = 0; i < n; i += step) {
        c += String(list[i]).length;
        k++;
    }
    return Math.round((c / k) * n);
};

export const memoryStats = (): MemoryStats => {
    const r = rt();
    const mem = (performance as Any).memory;
    let sprites = 0;
    let clones = 0;
    let blocks = 0;
    let variables = 0;
    let lists = 0;
    let listItems = 0;
    const big: BigList[] = [];
    const seenAssets = new Set<string>();
    let costumeBytes = 0;
    let costumes = 0;
    let soundBytes = 0;
    let sounds = 0;
    for (const t of r.targets) {
        if (!t.isStage) {
            if (t.isOriginal) {
                sprites++;
            } else {
                clones++;
            }
        }
        if (t.isOriginal) {
            blocks += t.blocks && t.blocks._blocks ? Object.keys(t.blocks._blocks).length : 0;
            const sp = t.sprite;
            if (sp) {
                for (const c of sp.costumes || []) {
                    const key = c.md5 || c.assetId;
                    if (key && !seenAssets.has(key)) {
                        seenAssets.add(key);
                        costumeBytes += assetBytes(c.asset);
                        costumes++;
                    }
                }
                for (const s of sp.sounds || []) {
                    const key = s.md5 || s.assetId;
                    if (key && !seenAssets.has(key)) {
                        seenAssets.add(key);
                        soundBytes += assetBytes(s.asset);
                        sounds++;
                    }
                }
            }
        }
        for (const id in t.variables) {
            if (!Object.prototype.hasOwnProperty.call(t.variables, id)) {
                continue;
            }
            const v = t.variables[id];
            if (v.type === 'broadcast_msg') {
                continue;
            }
            if (Array.isArray(v.value)) {
                lists++;
                listItems += v.value.length;
                if (v.value.length >= 100) {
                    big.push({ownerId: t.id, owner: t.getName(), clone: !t.isOriginal, id, name: v.name, length: v.value.length, chars: 0});
                }
            } else {
                variables++;
            }
        }
    }
    big.sort((a, b) => b.length - a.length);
    const biggestLists = big.slice(0, 8);
    for (const b of biggestLists) {
        const t = r.getTargetById(b.ownerId);
        const v = t && t.variables[b.id];
        b.chars = v ? charsOf(v.value) : 0;
    }
    return {
        heapUsed: mem ? mem.usedJSHeapSize : null,
        heapTotal: mem ? mem.totalJSHeapSize : null,
        heapLimit: mem ? mem.jsHeapSizeLimit : null,
        targets: r.targets.length, sprites, clones, threads: r.threads.length,
        blocks, variables, lists, listItems, biggestLists,
        costumeBytes, costumes, soundBytes, sounds
    };
};

/* ---- 变量 / 列表 -------------------------------------------------------- */

export interface VarRow {
    key: string;
    id: string;
    name: string;
    ownerId: string;
    ownerName: string;
    global: boolean;
    list: boolean;
    value: Any;
}

/**
 * 某个角色能看到的变量：自己的加舞台的（全局）。
 * @param targetId 角色；null 就只有舞台
 */
export const variablesOf = (targetId: string | null): VarRow[] => {
    const r = rt();
    const stage = r.getTargetForStage();
    const target = targetId ? r.getTargetById(targetId) : null;
    const out: VarRow[] = [];
    for (const owner of [target, target === stage ? null : stage]) {
        if (!owner) {
            continue;
        }
        for (const id in owner.variables) {
            if (!Object.prototype.hasOwnProperty.call(owner.variables, id)) {
                continue;
            }
            const v = owner.variables[id];
            if (v.type === 'broadcast_msg') {
                continue;
            }
            out.push({
                key: `${owner.id}:${id}`, id, name: v.name, ownerId: owner.id, ownerName: owner.getName(),
                global: owner === stage && target !== stage && !!target, list: Array.isArray(v.value), value: v.value
            });
        }
    }
    out.sort((a, b) => Number(a.global) - Number(b.global) || Number(a.list) - Number(b.list) || a.name.localeCompare(b.name, 'zh'));
    return out;
};

/**
 * 变量值给界面看的那份。
 *
 * 作品里的变量常有几 MB 的字符串（存档码、关卡数据、base64 图）。把它整个塞进 input
 * 的 value 和 title，Chrome 排版一条几百万字的单行文本会直接把渲染进程搞崩
 * （STATUS_BREAKPOINT）。超过 LONG_TEXT 的只给前面一截和总长度，不给改。
 */
export const LONG_TEXT = 2000;
export const PREVIEW_CHARS = 160;

export const previewOf = (v: Any): {text: string; long: boolean; length: number} => {
    let s: string;
    if (typeof v === 'string') {
        s = v;
    } else if (typeof v === 'number' || typeof v === 'boolean' || v === null || v === undefined) {
        s = String(v);
    } else {
        try {
            s = JSON.stringify(v);
        } catch {
            s = String(v);
        }
        if (s === undefined) {
            s = String(v);
        }
    }
    if (s.length > LONG_TEXT) {
        return {text: `${s.slice(0, PREVIEW_CHARS)}…`, long: true, length: s.length};
    }
    return {text: s, long: false, length: s.length};
};

export const fmtChars = (n: number): string => (n >= 10000 ? i18nT('{p} 万字', {p: (n / 10000).toFixed(1)}) : i18nT('{n} 字', {n}));

/** 输入框里的文字 → 变量值：像数字就当数字。 */
export const parseValue = (raw: string): Any => {
    const t = raw.trim();
    if (t !== '' && t === raw && !Number.isNaN(Number(t)) && !/^0\d/.test(t)) {
        return Number(t);
    }
    return raw;
};

export const setVariable = (ownerId: string, id: string, value: Any): void => {
    const t = rt().getTargetById(ownerId);
    const v = t && t.variables[id];
    if (v) {
        v.value = value;
        v._monitorUpToDate = false;
    }
};

export const setListItem = (ownerId: string, id: string, index: number, value: Any): void => {
    const t = rt().getTargetById(ownerId);
    const v = t && t.variables[id];
    if (v && Array.isArray(v.value) && index >= 0 && index < v.value.length) {
        v.value[index] = value;
        v._monitorUpToDate = false;
    }
};
