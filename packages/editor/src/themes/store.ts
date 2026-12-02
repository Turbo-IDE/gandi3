/**
 * 主题都在这儿：内置的几套 + 自己存的几套 + 当前用的是哪套。
 *
 * 照 dock/layouts.ts 的做法：整份存 localStorage（`gandi3.themes`），带版本号和
 * 当前指针。内置主题不落盘，改内置的会先复制一份出来再改。
 *
 * 撤销在这里而不是在编辑器里：改主题的入口不止一个（编辑器、快捷键、以后的插件），
 * 历史跟着数据走才不会漏。
 */

import {useSyncExternalStore} from 'react';
import {applyTheme, ApplyOptions} from './apply';
import {cloneTheme, newThemeId, normalizeTheme, slimOverrides, ThemeBase, ThemeDoc} from './model';
import {BUILTIN_THEMES, builtinTheme, DARK} from './presets';
import {t as i18nT} from '@/i18n';

const KEY = 'gandi3.themes';
/** 2.0 式的两个名字，老版本存的；迁移时读一次，之后一直写着让别的东西看。 */
const LEGACY_KEY = 'gandi3.theme';
const VERSION = 1;
export const MAX_THEMES = 30;

interface Stored {
    version: number;
    themes: ThemeDoc[];
    current: string;
    /** 用户拖出来的顺序；不在里面的主题排在后面。 */
    order?: string[];
}

interface State {
    user: ThemeDoc[];
    current: string;
    order: string[];
}

const stringList = (value: unknown): string[] =>
    (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : []);

const read = (): State => {
    try {
        const raw = window.localStorage.getItem(KEY);
        if (raw) {
            const parsed = JSON.parse(raw) as Partial<Stored>;
            if (parsed.version === VERSION && Array.isArray(parsed.themes)) {
                const user = parsed.themes
                    .map(t => normalizeTheme(t, DARK))
                    .filter((t): t is ThemeDoc => !!t && !builtinTheme(t.id))
                    .map(t => ({...t, builtin: undefined}));
                return {user, current: typeof parsed.current === 'string' ? parsed.current : 'dark', order: stringList(parsed.order)};
            }
        }
        const legacy = window.localStorage.getItem(LEGACY_KEY);
        return {user: [], current: legacy === 'light' ? 'light' : 'dark', order: []};
    } catch {
        return {user: [], current: 'dark', order: []};
    }
};

let state: State = read();
const listeners = new Set<() => void>();
let writeTimer = 0;

const write = (): void => {
    window.clearTimeout(writeTimer);
    try {
        const payload: Stored = {version: VERSION, themes: state.user, current: state.current, order: state.order};
        window.localStorage.setItem(KEY, JSON.stringify(payload));
        window.localStorage.setItem(LEGACY_KEY, currentTheme().base);
    } catch {
        // 记不住也不该让主题换不了。
    }
};

/* 拖滑块一秒几十次，落盘攒一攒。 */
const writeSoon = (): void => {
    window.clearTimeout(writeTimer);
    writeTimer = window.setTimeout(write, 200);
};

const announce = (): void => {
    snapshot = null;
    for (const fn of [...listeners]) {
        fn();
    }
};

export const subscribeThemes = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const listThemes = (): ThemeDoc[] => {
    const all = [...BUILTIN_THEMES, ...state.user];
    if (!state.order.length) {
        return all;
    }
    const rank = new Map(state.order.map((id, i) => [id, i]));
    const at = (doc: ThemeDoc): number => rank.get(doc.id) ?? state.order.length;
    // sort 是稳定的：没排过的主题之间保持原来的先后。
    return all.sort((a, b) => at(a) - at(b));
};

/** 把一个主题挪到另一个的位置上（拖动主题卡片）。 */
export const moveTheme = (id: string, onto: string): void => {
    const ids = listThemes().map(doc => doc.id);
    const from = ids.indexOf(id);
    const to = ids.indexOf(onto);
    if (from < 0 || to < 0 || from === to) {
        return;
    }
    ids.splice(to, 0, ...ids.splice(from, 1));
    state = {...state, order: ids};
    write();
    announce();
};
export const userThemes = (): ThemeDoc[] => state.user;
export const findTheme = (id: string): ThemeDoc | undefined =>
    builtinTheme(id) ?? state.user.find(t => t.id === id);
export const currentThemeId = (): string => state.current;
export const currentTheme = (): ThemeDoc => findTheme(state.current) ?? DARK;

const apply = (doc: ThemeDoc, options?: ApplyOptions): void => {
    applyTheme(doc, options);
};

/** 换到某一套。找不到就当没说。 */
export const selectTheme = (id: string, options: ApplyOptions = {crossfade: true}): void => {
    const doc = findTheme(id);
    if (!doc) {
        return;
    }
    const changed = state.current !== id;
    state = {...state, current: id};
    write();
    apply(doc, changed ? options : {crossfade: false});
    announce();
};

/** 内置的深 / 浅那两套，老接口还在用。 */
export const selectBase = (base: ThemeBase): void => selectTheme(base);

/* --- 撤销 -------------------------------------------------------------- */

const HISTORY_MAX = 80;
/** 每套主题自己的一条历史：过去的快照，和撤销之后可以重做的那些。 */
const history = new Map<string, {past: ThemeDoc[]; future: ThemeDoc[]}>();
/** 连续的滑块拖动合并成一步：同一个 label 在这么久之内只记一次。 */
let lastLabel: string | null = null;
let lastLabelAt = 0;
const MERGE_MS = 900;
/** 最近一次因为改内置主题而分出来的副本，给 updateTheme 复用。 */
let lastFork: {from: string; to: string; at: number} | null = null;

const trail = (id: string): {past: ThemeDoc[]; future: ThemeDoc[]} => {
    let t = history.get(id);
    if (!t) {
        t = {past: [], future: []};
        history.set(id, t);
    }
    return t;
};

const remember = (before: ThemeDoc, label: string | undefined): void => {
    const t = trail(before.id);
    const now = Date.now();
    const merge = !!label && label === lastLabel && now - lastLabelAt < MERGE_MS && t.past.length > 0;
    if (!merge) {
        t.past.push(cloneTheme(before));
        if (t.past.length > HISTORY_MAX) {
            t.past.shift();
        }
        t.future = [];
    }
    lastLabel = label ?? null;
    lastLabelAt = now;
};

export const canUndo = (id: string): boolean => (history.get(id)?.past.length ?? 0) > 0;
export const canRedo = (id: string): boolean => (history.get(id)?.future.length ?? 0) > 0;

const replace = (doc: ThemeDoc): void => {
    state = {...state, user: state.user.map(t => (t.id === doc.id ? doc : t))};
    write();
    if (state.current === doc.id) {
        apply(doc, {crossfade: false});
    }
    announce();
};

export const undoTheme = (id: string): void => {
    const t = history.get(id);
    const now = findTheme(id);
    if (!t || !now || t.past.length === 0 || now.builtin) {
        return;
    }
    const prev = t.past.pop() as ThemeDoc;
    t.future.push(cloneTheme(now));
    lastLabel = null;
    replace(prev);
};

export const redoTheme = (id: string): void => {
    const t = history.get(id);
    const now = findTheme(id);
    if (!t || !now || t.future.length === 0 || now.builtin) {
        return;
    }
    const next = t.future.pop() as ThemeDoc;
    t.past.push(cloneTheme(now));
    lastLabel = null;
    replace(next);
};

/* --- 增删改 ------------------------------------------------------------ */

/** 一个还没人用的名字：X、X 2、X 3… */
export const freeName = (wanted: string): string => {
    const taken = new Set(listThemes().map(t => t.name));
    if (!taken.has(wanted)) {
        return wanted;
    }
    let n = 2;
    while (taken.has(`${wanted} ${n}`)) {
        n++;
    }
    return `${wanted} ${n}`;
};

/**
 * 从某一套复制出一套自己的。覆盖表先瘦身（跟公式推出来一样的项去掉），这样改
 * 核心色时别的能跟着走。返回新 id；满了返回 null。
 */
export const forkTheme = (fromId: string, name?: string, select = true): string | null => {
    const from = findTheme(fromId);
    if (!from || state.user.length >= MAX_THEMES) {
        return null;
    }
    const doc = cloneTheme(from);
    doc.id = newThemeId();
    doc.name = freeName(name ?? i18nT('{name} 副本', {name: from.name}));
    doc.builtin = undefined;
    doc.overrides = slimOverrides(doc);
    doc.updatedAt = Date.now();
    state = {...state, user: [...state.user, doc]};
    write();
    if (select) {
        selectTheme(doc.id, {crossfade: false});
    } else {
        announce();
    }
    return doc.id;
};

/**
 * 改一套主题。内置的先复制再改，返回实际被改的那套的 id（可能是新复制出来的）。
 * `label` 相同的连续改动合成一步撤销（滑块）。
 */
export const updateTheme = (
    id: string, change: (doc: ThemeDoc) => ThemeDoc, label?: string
): string | null => {
    let target = findTheme(id);
    if (!target) {
        return null;
    }
    let targetId = id;
    if (target.builtin) {
        /*
         * 刚从这套内置分出来的副本还在：改动落到它上，别再分一份。
         *
         * 拖一下滑块一帧里能来好几次修改，而调用方手里那个「当前是哪套」可能还是
         * 上一次渲染的旧值 —— 没有这道保险，每一次都会另存一套「副本 2、3、4…」。
         */
        const reuse = lastFork && lastFork.from === id && Date.now() - lastFork.at < 5000 &&
            findTheme(lastFork.to);
        if (reuse) {
            targetId = lastFork!.to;
        } else {
            const forked = forkTheme(id, undefined, true);
            if (!forked) {
                return null;
            }
            lastFork = {from: id, to: forked, at: Date.now()};
            targetId = forked;
        }
        target = findTheme(targetId) as ThemeDoc;
    }
    const next = change(cloneTheme(target));
    next.id = targetId;
    next.builtin = undefined;
    next.updatedAt = Date.now();
    remember(target, label);
    state = {...state, user: state.user.map(t => (t.id === targetId ? next : t))};
    writeSoon();
    if (state.current === targetId) {
        apply(next, {crossfade: false});
    }
    announce();
    return targetId;
};

export const renameTheme = (id: string, name: string): void => {
    const clean = name.trim().slice(0, 40);
    if (!clean) {
        return;
    }
    updateTheme(id, doc => ({...doc, name: clean}));
};

export const deleteTheme = (id: string): void => {
    const doc = findTheme(id);
    if (!doc || doc.builtin) {
        return;
    }
    history.delete(id);
    state = {...state, user: state.user.filter(t => t.id !== id)};
    if (state.current === id) {
        state = {...state, current: doc.base};
        apply(currentTheme(), {crossfade: true});
    }
    write();
    announce();
};

/** 导入一套：id 跟现有的撞了就换新的；名字撞了加序号。返回新 id，满了 null。 */
export const importTheme = (doc: ThemeDoc, select = true): string | null => {
    if (state.user.length >= MAX_THEMES) {
        return null;
    }
    const copy = cloneTheme(doc);
    if (!copy.id || findTheme(copy.id)) {
        copy.id = newThemeId();
    }
    copy.builtin = undefined;
    copy.name = freeName(copy.name || i18nT('导入的主题'));
    copy.updatedAt = Date.now();
    state = {...state, user: [...state.user, copy]};
    write();
    if (select) {
        selectTheme(copy.id);
    } else {
        announce();
    }
    return copy.id;
};

/** 第一帧之前：把当前那套画上去。 */
export const initThemes = (): void => {
    apply(currentTheme(), {crossfade: false});
};

/** 所有主题引用着的本机文件：背景图和音效。给 assets 的垃圾回收用。 */
export const usedAssetRefs = (): Set<string> => {
    const out = new Set<string>();
    for (const t of state.user) {
        if (t.background?.image) {
            out.add(t.background.image);
        }
        for (const sound of Object.values(t.sounds ?? {})) {
            if (sound?.src) {
                out.add(sound.src);
            }
        }
    }
    return out;
};

/** 老名字。 */
export const usedImageRefs = usedAssetRefs;

/* --- React ------------------------------------------------------------- */

export interface ThemesSnapshot {
    themes: ThemeDoc[];
    user: ThemeDoc[];
    currentId: string;
    current: ThemeDoc;
}

let snapshot: ThemesSnapshot | null = null;

const getSnapshot = (): ThemesSnapshot => {
    if (!snapshot) {
        snapshot = {
            themes: listThemes(),
            user: state.user,
            currentId: state.current,
            current: currentTheme()
        };
    }
    return snapshot;
};

export const useThemes = (): ThemesSnapshot => useSyncExternalStore(subscribeThemes, getSnapshot, getSnapshot);
