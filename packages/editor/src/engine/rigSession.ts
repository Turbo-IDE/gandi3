import type {Any} from './types';
import * as objects from './objects';

/**
 * 装配面板的会话：每个角色一份「上次看到什么样」。
 *
 *     const s = getSession(spriteId);            // 挂载时读；没有就 undefined
 *     setSession(spriteId, {view: {zoom, x, y}}); // 变化时写（浅合并）
 *     clearSession(spriteId);                     // 删角色时
 *
 * 面板切走再切回来（keepMounted 关掉、或者面板被关了再开），视口 / 选中 / 工具 / 帧 /
 * 预览 / 哪几节展开着都原样。存在模块里而不是组件里，组件卸了也还在；换作品
 * （objects 的 reset）整张表清空 —— 那些 spriteId 已经不是同一批角色了。
 *
 * 同一个角色开两个面板：各自读同一份起点，之后谁改谁写，最后写的赢；撤销栈是全局的，
 * 不归会话管。
 */

export interface RigSession {
    /** 视口：形状由 RigEditor 定（paint2 的 Viewport），这里只存不解释。 */
    view?: Any;
    /** 选中态（RigEditor 的 Sel）。 */
    sel?: Any;
    /** 手上的工具 id。 */
    tool?: string;
    /** 看的是哪一帧（造型名）。 */
    frame?: string;
    /** 预览开关（洋葱皮 / 暗场 / 效果）。 */
    preview?: Record<string, boolean>;
    /** 左右栏里哪些卡 / 节是展开的。 */
    panelsOpen?: Record<string, boolean>;
}

const sessions = new Map<string, RigSession>();

export const getSession = (spriteId: string): RigSession | undefined => sessions.get(spriteId);

/** 浅合并进去，返回合并后的整份。 */
export const setSession = (spriteId: string, patch: Partial<RigSession>): RigSession => {
    const next = {...(sessions.get(spriteId) ?? {}), ...patch};
    sessions.set(spriteId, next);
    return next;
};

/** 不给 spriteId 就全清。 */
export const clearSession = (spriteId?: string): void => {
    if (spriteId === undefined) {
        sessions.clear();
    } else {
        sessions.delete(spriteId);
    }
};

/** 现在记着几个角色（探针看）。 */
export const sessionCount = (): number => sessions.size;

// 换作品：objects 会先清栈和缓存再广播 reset，这里跟着清
objects.onChange({kinds: ['reset']}, () => clearSession());

/* ---------- 点名要看某一页 ---------- */

/** 装配里的「粒子效果」页（粒子编辑器，见 particles/rigPage.tsx）。放在这里：打开它的地方不用引编辑器本身。 */
export const EFFECTS_PAGE = 'host:effects';

/** 别处要装配编辑器翻到某个扩展那一页时发的事件（detail 是扩展 id）。 */
export const RIG_PAGE_EVENT = 'gandi3:rig-page';

let wantedPage: string | null = null;

/**
 * 打开装配编辑器并翻到这个扩展那一页。面板还没开的话，开出来的时候再翻（见 takeWantedRigPage）。
 * @param pluginId 扩展 id
 */
export const openRigPage = (pluginId: string): void => {
    wantedPage = pluginId;
    const w = window as unknown as {__gandi3OpenBeside?: (panel: string, beside: string, opts?: {activate?: boolean}) => void};
    w.__gandi3OpenBeside?.('rig', 'blocks', {activate: true});
    window.dispatchEvent(new CustomEvent(RIG_PAGE_EVENT, {detail: pluginId}));
};

/** 面板开出来时取一次「有人点名要哪一页」，取完就清。 */
export const takeWantedRigPage = (): string | null => {
    const want = wantedPage;
    wantedPage = null;
    return want;
};

/* ---------- 上次看的是哪一页 ---------- */

const LAST_PAGE_KEY = 'gandi3.rig.page';
let lastPage: string | null = null;

/** 上次看的那一页（页 id）；没有就空串，装配编辑器落在第一页。 */
export const lastRigPage = (): string => {
    if (lastPage === null) {
        try {
            lastPage = localStorage.getItem(LAST_PAGE_KEY) ?? '';
        } catch {
            lastPage = '';
        }
    }
    return lastPage;
};

export const rememberRigPage = (id: string): void => {
    lastPage = id;
    try {
        localStorage.setItem(LAST_PAGE_KEY, id);
    } catch {
        // 存不了就只记在这一次
    }
};
