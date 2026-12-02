import {useEffect, useState} from 'react';
import type {PanelKind} from '@/panels/registry';
import {BAR_ITEMS} from './barEntries';
import {clientBridge} from '@/client/mode';

/**
 * 顶栏里放哪些入口、怎么排。
 *
 * 三层，越往下越不常用：
 *
 * - **置顶**：直接摆在顶栏那一排上，不用展开就能点。
 * - **抽屉**：只在展开的弹层里；想用的时候鼠标碰一下顶栏就出来。
 * - **收起**：弹层里也不画，要用得先去设置里加回来。
 *
 * 为什么要第三层：可注册的面板有十几个，其中云背包、成就、排行榜这些眼下还是「未
 * 完成」的壳。全铺在弹层里，人每次展开都要从一堆用不到的东西里找那两三个常用的。
 * 给一层「我不想看见它」，弹层才是自己的工具台而不是清单。
 */

/** 一个入口在哪一层。 */
export type BarTier = 'pinned' | 'drawer' | 'hidden';

/** 顶栏认得的入口。面板归面板，另外两个是特例，见下。 */
export type BarEntry = PanelKind | 'extensions';

const KEY = 'gandi3.barPrefs';

/**
 * 名册里全部的入口，顺序就是 barEntries 里写的顺序。
 *
 * 从那边取而不是在这儿再抄一份：两份名单迟早会对不上，而对不上的表现是「设置里有、
 * 抽屉里没有」这种很难查的毛病。barEntries 只从这里 import 类型（编译后就没了），
 * 所以不构成运行时的循环依赖。
 */
const ALL_ENTRIES: BarEntry[] = BAR_ITEMS.map(x => x.entry);

/*
 * 三个名单，每个都有序。
 *
 * 抽屉那一层原本是推导出来的（不在另两个名单里就算抽屉），那样它没有自己的顺序，
 * 只能按名册的固定次序画。可用户在抽屉里一样想把常用的挪到前面 —— 所以给它一份
 * 自己的名单。
 *
 * 代价是三个名单要一起维护：一个条目只能待在一个名单里。所有写操作都走 place()，
 * 别在别处直接改数组。
 */
interface Prefs {
    /** 顶栏那一排。 */
    pinned: BarEntry[];
    /** 抽屉里能看到的。 */
    drawer: BarEntry[];
    /** 收起来的。 */
    hidden: BarEntry[];
}

/**
 * 出厂就摆在顶栏上的那几个。
 *
 * 挑的是「编辑器自己的几个区」—— 舞台、角色、脚本、积木栏、造型、声音。它们是一
 * 个作品从头做到尾一定会用到的，其余的（终端、数据管理、排行榜）都是偶尔进去一次。
 *
 * 扩展库排在最后：它是「往作品里加东西」的入口，比那六个区低一档，但比云背包那些
 * 高得多。
 */
const DEFAULT_PINNED: BarEntry[] = [
    'stage', 'sprites', 'blocks', 'toolbox', 'costumes', 'sounds', 'library', 'rig', 'extensions'
];

/**
 * 存档版本。改了默认名单要让已经存过的人也拿到时，在 read 里按版本迁移一次。
 * 2：「资源」默认在顶栏（以前在抽屉里）。
 * 3：「装配」默认在顶栏，排在「资源」右边（以前要装了引擎扩展才出现，而且只在抽屉里）。
 * 4：「粒子」默认在顶栏，排在「装配」右边（以前粒子编辑器只能从资源库、装配台进）。
 * 5：「评论与聊天」默认在顶栏（已被 6 收回）。
 * 6：「评论与聊天」默认收进抽屉（二级）：不在协作里时用不到，常驻顶栏太占地方。
 * 7：「粒子」默认收进抽屉，排在「评论与聊天」后面：不是每个作品都用，常驻顶栏太占地方。
 * 8：「评论与聊天」「布局切换器」不再是面板，从三个名单里拿掉（评论、聊天、提醒在顶栏右上角，
 *    换布局在「布局」菜单里）。
 * 9：宿主给了云背包 / 作品服务时，这两格从「收起」挪进抽屉（以前它们一律因为没做完收着）。
 */
const PREFS_VERSION = 9;

/** 以前有、现在不再是入口的。老存档里还记着它们，读的时候丢掉。 */
const RETIRED: string[] = ['comments', 'layouts'];

/**
 * 出厂就收起来的。
 *
 * 这四个没有宿主时是「正常界面 + 未完成罩」（见 apps/DisabledOverlay），点进去除了那层
 * 毛玻璃什么也没有。留在设置里能加回来，但不该占着弹层里的位置。
 * 宿主把面板画进来了（GandiClientBridge.hostPanels）的那几个是真能用的，放回抽屉。
 */
const UNFINISHED: BarEntry[] = [
    'backpack', 'achievements', 'leaderboard', 'data'
];
const defaultHidden = (): BarEntry[] => {
    const host = clientBridge();
    const fromHost = host?.hostPanels ?? {};
    return UNFINISHED.filter(x => !(x === 'backpack'
        ? host?.cloudBackpack
        : Object.prototype.hasOwnProperty.call(fromHost, x)));
};

/** 抽屉里排在最前面的几格：地图、粒子。不是每个作品都用，不占顶栏。 */
const DRAWER_FIRST: BarEntry[] = ['tilemap', 'particles'];

/** 剩下的那些就是抽屉层，按名册顺序，DRAWER_FIRST 那几格提到最前。 */
const defaultDrawer = (): BarEntry[] => {
    const hidden = defaultHidden();
    const rest = ALL_ENTRIES.filter(x => !DEFAULT_PINNED.includes(x) && !hidden.includes(x));
    const first = DRAWER_FIRST.filter(x => rest.includes(x));
    return [...first, ...rest.filter(x => !first.includes(x))];
};

const defaults = (): Prefs => ({
    pinned: [...DEFAULT_PINNED],
    drawer: defaultDrawer(),
    hidden: defaultHidden()
});

/**
 * 读存档，并且跟当前的名册对齐。
 *
 * 两件事必须在这儿做完，否则界面上会少东西或者多出幽灵：
 *
 * - **新增的入口**（这一版加了个面板）在旧存档里哪个名单都没有，得补进抽屉层，
 *   不然它就彻底消失了，用户连「把它拖回来」的机会都没有。
 * - **删掉的入口**（某个面板不做了）还留在旧存档里，得滤掉。
 *
 * 旧版本的存档没有 drawer 这个字段，走的正是「新增」那条路 —— 不在 pinned 也不在
 * hidden 的自动落进抽屉，跟原来推导出来的结果一样。
 */
const read = (): Prefs => {
    try {
        const raw = window.localStorage.getItem(KEY);
        if (!raw) {
            return defaults();
        }
        const parsed = JSON.parse(raw) as Partial<Prefs> & {v?: number};
        // v8 之前的存档里还有 RETIRED 那几个：名册里已经没有，这里先明着丢掉。
        const list = (v: unknown): BarEntry[] =>
            ((Array.isArray(v) ? v.filter(x => typeof x === 'string' && !RETIRED.includes(x)) : []) as BarEntry[])
                .filter(x => ALL_ENTRIES.includes(x));
        const pinned = list(parsed.pinned);
        const hidden = list(parsed.hidden).filter(x => !pinned.includes(x));
        const drawer = list(parsed.drawer)
            .filter(x => !pinned.includes(x) && !hidden.includes(x));
        const placed = new Set([...pinned, ...drawer, ...hidden]);
        const prefs: Prefs = {
            pinned,
            drawer: [...drawer, ...ALL_ENTRIES.filter(x => !placed.has(x))],
            hidden
        };
        // v2：资源挪到顶栏（放在扩展库前面）。用户自己收起的不动。
        if ((parsed.v ?? 1) < 2 && prefs.drawer.includes('library')) {
            prefs.drawer = prefs.drawer.filter(x => x !== 'library');
            const ext = prefs.pinned.indexOf('extensions');
            prefs.pinned.splice(ext >= 0 ? ext : prefs.pinned.length, 0, 'library');
        }
        // v3：装配挪到顶栏，排在「资源」右边。它以前要装了引擎扩展才出现，只能在抽屉里找。
        if ((parsed.v ?? 1) < 3 && prefs.drawer.includes('rig')) {
            prefs.drawer = prefs.drawer.filter(x => x !== 'rig');
            const after = prefs.pinned.indexOf('library');
            prefs.pinned.splice(after >= 0 ? after + 1 : prefs.pinned.length, 0, 'rig');
        }
        // v4：粒子编辑器挪到顶栏，排在「装配」右边。
        if ((parsed.v ?? 1) < 4 && prefs.drawer.includes('particles')) {
            prefs.drawer = prefs.drawer.filter(x => x !== 'particles');
            const after = prefs.pinned.indexOf('rig');
            prefs.pinned.splice(after >= 0 ? after + 1 : prefs.pinned.length, 0, 'particles');
        }
        // v6 把「评论与聊天」收回抽屉；v8 连那一格都没有了（上面 list 已经丢掉），不用再做。
        // v7：粒子收回抽屉，排在抽屉最前面（原来跟在评论与聊天后面）。只动还没到 v7 的存档。
        if ((parsed.v ?? 1) < 7 && prefs.pinned.includes('particles')) {
            prefs.pinned = prefs.pinned.filter(x => x !== 'particles');
            prefs.drawer = ['particles', ...prefs.drawer.filter(x => x !== 'particles')];
        }
        // v9：以前收着是因为没做完；宿主给了的现在能用，放回抽屉一次（之后用户再收起就按用户的）。
        if ((parsed.v ?? 1) < 9) {
            const usable = UNFINISHED.filter(x => prefs.hidden.includes(x) && !defaultHidden().includes(x));
            prefs.hidden = prefs.hidden.filter(x => !usable.includes(x));
            prefs.drawer = [...prefs.drawer, ...usable];
        }
        return prefs;
    } catch {
        return defaults();
    }
};

let current: Prefs = read();
const listeners = new Set<() => void>();

const save = (): void => {
    try {
        window.localStorage.setItem(KEY, JSON.stringify({...current, v: PREFS_VERSION}));
    } catch {
        // 记不住而已，这一次还是能用。
    }
    for (const fn of [...listeners]) {
        fn();
    }
};

export const onBarPrefsChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const pinnedEntries = (): BarEntry[] => current.pinned;

/** 某一层里的入口，按用户排的顺序。 */
export const entriesIn = (tier: BarTier): BarEntry[] => current[tier];

/** 这个入口在哪一层。 */
export const tierOf = (entry: BarEntry): BarTier => {
    if (current.pinned.includes(entry)) {
        return 'pinned';
    }
    return current.hidden.includes(entry) ? 'hidden' : 'drawer';
};

/**
 * 把一个入口放到某一层的第几个位置。
 *
 * **所有的增删改都走这一个函数。** 三个名单互斥，先从三边都摘掉再插进去 —— 分成
 * 「换层」和「排序」两次调用的话，中间会多一次通知（界面按半路的状态画一帧），而且
 * 第二次是基于第一次的结果算的，顺序一反就互相覆盖。这个坑踩过一次。
 *
 * `to` 不给就放到末尾。
 */
const place = (entry: BarEntry, tier: BarTier, to?: number): void => {
    const next: Prefs = {
        pinned: current.pinned.filter(x => x !== entry),
        drawer: current.drawer.filter(x => x !== entry),
        hidden: current.hidden.filter(x => x !== entry)
    };
    const list = next[tier];
    const at = to === undefined
        ? list.length
        : Math.max(0, Math.min(list.length, to));
    list.splice(at, 0, entry);
    current = next;
    save();
};

/** 把一个入口挪到某一层的末尾。 */
export const setTier = (entry: BarEntry, tier: BarTier): void => {
    place(entry, tier);
};

/** 放进某一层的第几个位置 —— 换层和排序是一次操作，见 place。 */
export const moveTo = (entry: BarEntry, tier: BarTier, to: number): void => {
    place(entry, tier, to);
};

/** 放进置顶那一排的第几个位置。 */
export const movePinned = (entry: BarEntry, to: number): void => {
    place(entry, 'pinned', to);
};

export const resetBarPrefs = (): void => {
    current = defaults();
    save();
};

export const useBarPrefs = (): Prefs => {
    const [snap, setSnap] = useState(current);
    useEffect(() => onBarPrefsChanged(() => setSnap(current)), []);
    return snap;
};
