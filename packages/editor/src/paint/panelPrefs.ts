/**
 * 造型编辑器三块侧栏的展开状态。
 *
 * 左边的图层抽屉、右边的属性栏、下面的序列帧 —— 三块**默认都收起**：一打开画板
 * 就该是一整块画布，三边只留把手，要用哪块点开哪块。桌面上这样最清爽，手机上更是
 * 必须如此，否则一屏里画布只剩中间巴掌大一块。
 *
 * 用户点过把手之后就记住他的选择，跨会话、跨作品都留着 —— 这是「这个人习惯怎么
 * 用」，不是作品的内容，所以存 localStorage，不进 VM（写进作品会把它标成已修改，
 * 还会让别人打开时看到你的布局）。
 */

const KEY = 'paint2.sidePanels';

export interface SidePanels {
    /** 左边的图层 / 组件抽屉。 */
    layers: boolean;
    /** 右边的属性栏。 */
    props: boolean;
    /** 底下的序列帧。 */
    frames: boolean;
}

const DEFAULTS: SidePanels = {layers: false, props: false, frames: false};

const read = (): SidePanels => {
    try {
        const raw = window.localStorage.getItem(KEY);
        if (raw === null) {
            return {...DEFAULTS};
        }
        const got = JSON.parse(raw) as Partial<SidePanels>;
        // 逐项兜底：存档里缺哪项就用默认值，将来加第四块也不会读出 undefined。
        return {...DEFAULTS, ...got};
    } catch {
        // 隐私模式 / 存储被禁 / 坏 JSON：记不住而已，不该把画板炸掉。
        return {...DEFAULTS};
    }
};

/*
 * 缓存一份快照给 useSyncExternalStore。
 *
 * 它要求同样的状态必须返回**同一个对象**，每次现读现 parse 会返回新对象，
 * React 认为状态一直在变，于是无限重渲染。
 */
let snapshot: SidePanels = read();
const listeners = new Set<() => void>();

export const sidePanels = (): SidePanels => snapshot;

export const onSidePanelsChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const setSidePanel = (which: keyof SidePanels, open: boolean): void => {
    if (snapshot[which] === open) {
        return;
    }
    snapshot = {...snapshot, [which]: open};
    try {
        window.localStorage.setItem(KEY, JSON.stringify(snapshot));
    } catch {
        // 写不进去就只在这次会话里生效。
    }
    listeners.forEach(fn => fn());
};

/* 属性栏：用户自己按过把手没有 ---------------------------------------------- */

/*
 * 属性栏会跟着「选中了没有」自动开合（见 CostumeEditor），但人手动定过的事不该被
 * 自动逻辑推翻：
 *
 * - true  他按开了 —— 从此一直开着，取消选中也不收。
 * - false 他按关了 —— 这一轮别再自动弹开，选空之后翻篇。
 * - null  还没管过 —— 跟着选中走。
 *
 * 放在这儿而不是组件里：按把手的是 PaintPanel（把手连带管序列帧的宽度，所以在外面
 * 那一层），判断要不要自动开合的是 CostumeEditor，两个组件得看同一份状态。
 *
 * 不写 localStorage：这是「这一轮编辑里的临时意图」，不是长期偏好 —— 下次打开画板
 * 该重新按自动来。
 */
let propsByHand: boolean | null = null;

export const propsPinned = (): boolean | null => propsByHand;

export const setPropsPinned = (v: boolean | null): void => {
    propsByHand = v;
};

/*
 * 画布上现在有没有选中东西。
 *
 * 按把手的是 PaintPanel，可它看不见画布里的选中 —— 而「按关」要不要记下来正好取决
 * 于这个（没选中时按关只是收起一个空面板，记了反而会让下次选中不再自动展开）。
 * 由知情的那一方（CostumeEditor）写进来。
 */
let anySelected = false;

export const hasSelection = (): boolean => anySelected;

export const setHasSelection = (v: boolean): void => {
    anySelected = v;
};
