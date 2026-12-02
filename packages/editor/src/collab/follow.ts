/**
 * 跳转与跟随（REQ-PRE-2 / PRE-3）。
 *
 * 跳转：去某个协作者现在的位置 —— 换到他在编辑的角色、积木页、造型 / 声音，把他看着的那一处
 * 挪到我的画面中间（缩放也跟他一样）。**不动我的布局**：他看的东西我的布局里没有对应的面板时，
 * 只打开那一个面板。
 *
 * 跟随：先记下我自己的布局，换成他的，之后他换位置、滚动、换布局，我都跟着；布局锁住不能改
 * （dock/layoutLock），面板里的内容照常能编辑。取消跟随（或他离开）时还原我的布局。
 *
 * 他那边只有在有人跟随他时才把布局放进 awareness（`layout`），平时不发。
 */
import type {DockApi} from '@/dock/DockContext';
import type {DockLayout} from '@/dock/model';
import {panelsIn} from '@/dock/model';
import {setLayoutLock} from '@/dock/layoutLock';
import {applyToolboxState, looksLikeToolboxState, readToolboxState, type ToolboxState} from '@/dock/toolboxState';
import {engine} from '@/vm/engine';
import {setCurrentFile} from '@/files/currentFile';
import {setCurrentAsset} from '@/files/currentAsset';
import {getFile} from '@/files/codeFiles';
import {getFileById} from '@/files/gandiFiles';
import {openMediaInEditor} from '@/files/mediaOpen';
import {filePanelId} from '@/files/filePanelId';
import {keepFollowView, openFileInFollower, setFollowView} from '@/files/followView';
import {panelId} from '@/panels/registry';
import {allSurfaces, type Surface} from './surfaces';
import {applyEditorPages, endFollowBorrowing, type Where} from './where';
import {applyScrolls, type ScrollState} from './scrolls';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

let dock: DockApi | null = null;

/** 顶栏那颗按钮挂载时把 dock 递过来（跳转 / 跟随都要开面板、换布局）。 */
export const bindFollowDock = (api: DockApi | null): void => {
    dock = api;
};

/** 探针用：拿到停靠区接口（开浮窗、摆位置）。 */
export const dockForTest = (): DockApi | null => dock;

/* ---- 把位置落到本地 ---------------------------------------------------- */

const indexOfId = (list: Any[] | undefined, id: string | null): number =>
    (id ? (list ?? []).findIndex((x: Any) => String(x.id) === id) : -1);

/** 焦点画面是什么种类，对应哪个面板 */
const panelForFocus = (focus: string | null): 'blocks' | 'costumes' | 'sounds' | 'rig' | null => {
    if (!focus) {
        return null;
    }
    if (focus.startsWith('blocks:')) {
        return 'blocks';
    }
    if (focus.startsWith('paint:')) {
        return 'costumes';
    }
    if (focus.startsWith('roll:') || focus.startsWith('arrange:') || focus.startsWith('wave:')) {
        return 'sounds';
    }
    if (focus.startsWith('rig:')) {
        return 'rig';
    }
    return null;
};

/** 让某个画面的中心落在文档坐标 (x, y) 上，缩放尽量跟对方一样（画面自己支持的话）。 */
const centreSurface = (s: Surface, where: Where): void => {
    if (s.setViewState && where.viewState !== undefined) {
        s.setViewState(where.viewState);
    } else if (where.view) {
        s.panTo?.(where.view.x, where.view.y, where.view.scale);
    }
};

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

/**
 * 把本地编辑器挪到 `where`。`openPanels`：面板不在布局里时要不要打开（跳转要，跟随时布局
 * 已经是对方的，不用）。
 */
/** 每次 goTo 都换一个序号：后来的一次开始后，前一次还在等画面登记的就作废（跟随时位置一秒变好几次）。 */
let goSeq = 0;

export const goTo = async (where: Where, opts: {openPanels: boolean}): Promise<void> => {
    const seq = ++goSeq;
    // File media is independent of the currently selected role asset. The opener
    // preserves dirty-document guards and validates bytes before changing sources.
    if (where.mediaEditor && where.file) {
        if (getFileById(where.file)) await openMediaInEditor(where.file, where.mediaEditor,
            {audioMode: where.audioMode === 'preview' ? 'preview' : 'edit'});
        return;
    }
    const vm = engine.vm;
    const scenes = vm.runtime.scenes;
    const scene = where.scene ? scenes?.get(where.scene) : null;
    if (scene && vm.getEditingSceneId?.() !== scene.id) {
        if (scene.state === 'unloaded' || scene.state === 'loading') {
            try {
                if (!await vm.loadScene(scene.id) || seq !== goSeq) return;
            } catch {
                return;
            }
        }
        vm.setEditingScene(scene.id);
    }
    if (where.target && vm.editingTarget?.id !== where.target &&
        (scenes?.getTargetInAnyScene(where.target) || vm.runtime.getTargetById(where.target))) {
        engine.setEditingTarget(where.target);
    }
    const t = where.target ? (scenes?.getTargetInAnyScene(where.target) || vm.runtime.getTargetById(where.target)) : null;
    if (t) {
        if (where.page && getFile(t.id, where.page)) {
            // 选积木页会把我的跟随窗口切回积木；下面马上按对方的来，这里别先切一下
            keepFollowView(() => setCurrentFile(t.id, where.page as string));
        }
        const ci = indexOfId(t.getCostumes?.(), where.costume);
        if (ci >= 0) {
            setCurrentAsset(t.id, 'costume', ci);
        }
        const si = indexOfId(t.getSounds?.(), where.sound);
        if (si >= 0) {
            setCurrentAsset(t.id, 'sound', si);
        }
    }
    /*
     * 对方窗口里开着哪个代码文件。文件按 id 认（两边一样），我这边没有这个文件（还在同步、或者他刚建
     * 就删了）就什么都不动，别把我现在开着的换成「没有文件」。
     *
     * 跟随：布局已经是对方的，他钉住的文件标签我这边也在；他的跟随窗口在预览文件（`follower`），
     * 我的跟随窗口也换成那个，他回到积木我也回到积木。
     * 跳转：不动我的布局 —— 他看的文件在我这边已经开成标签就激活它，否则让我的跟随窗口预览它。
     */
    if (!opts.openPanels) {
        const want = where.follower && getFileById(where.follower) ? where.follower : null;
        if (want) {
            setFollowView({kind: 'file', fileId: want});
        } else if (!where.follower) {
            setFollowView({kind: 'blocks'});
        }
    } else if (where.file && getFileById(where.file)) {
        if (dock && panelsIn(dock.layout).includes(filePanelId(where.file))) {
            dock.activate(filePanelId(where.file));
        } else {
            openFileInFollower(where.file);
        }
    }
    // 编辑器内部的页（声音编辑器进没进编辑器、开着哪个片段）：面板挂着才翻得动，先翻一次，
    // 面板刚打开的话等下面找到画面后再翻一次
    applyEditorPages(where.pages);
    const kind = panelForFocus(where.focus);
    if (kind && dock) {
        const ids = panelsIn(dock.layout);
        const shared = kind;
        const pinned = where.target ? panelId(kind, where.target) : null;
        if (ids.includes(shared)) {
            dock.activate(shared);
        } else if (pinned && ids.includes(pinned)) {
            dock.activate(pinned);
        } else if (opts.openPanels) {
            dock.open(shared);
            dock.activate(shared);
        }
    }
    if (!where.focus || (!where.view && where.viewState === undefined)) {
        return;
    }
    // 面板刚露出来 / 换了页，画面要等一会儿才登记好
    for (let i = 0; i < 20; i++) {
        if (seq !== goSeq) {
            return;
        }
        const s = allSurfaces().find(x => x.key === where.focus && x.host.isConnected);
        if (s) {
            applyEditorPages(where.pages);
            centreSurface(s, where);
            return;
        }
        await sleep(100);
    }
};

/* ---- 跟随 -------------------------------------------------------------- */

export interface FollowTarget {
    clientId: number;
    name: string;
}

let following: FollowTarget | null = null;
let savedLayout: DockLayout | null = null;
let savedToolbox: ToolboxState | null = null;
let lastApplied = '';
let lastToolbox = '';
let lastWhere = '';
let wantScrolls: ScrollState | null = null;
let scrollsUntil = 0;
let scrollsFrame = 0;
const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach(fn => fn());

export const currentFollow = (): FollowTarget | null => following;

export const onFollowChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
};

/** 跟随中我自己的窗口大小变了：上一份布局按新的停靠区大小重新换算一次。 */
const onResize = (): void => {
    if (following && lastApplied && dock) {
        dock.applyLayout(fromRelative(JSON.parse(lastApplied)));
    }
};

/**
 * 对方此刻在跟随谁（presence 递进来），和我自己的 clientId。用来拦"互相跟随"：
 * A 跟着 B、B 又跟着 A，两边的布局、视口互相推，谁也点不动界面，还会来回弹。
 */
let whoFollowsWhom: (clientId: number) => number | null = () => null;
let myClientId = -1;
export const bindFollowGraph = (graph: (clientId: number) => number | null, me: number): void => {
    whoFollowsWhom = graph;
    myClientId = me;
};

/** 这个人现在是不是在跟随我（跟随他会成环）。 */
export const followsMe = (clientId: number): boolean => whoFollowsWhom(clientId) === myClientId;

/** 开始跟随；对方正在跟随我时拒绝，返回 false。 */
export const startFollow = (who: FollowTarget): boolean => {
    if (!dock || followsMe(who.clientId)) {
        return false;
    }
    if (!following) {
        savedLayout = JSON.parse(JSON.stringify(dock.layout));
        savedToolbox = readToolboxState();
    }
    following = who;
    lastApplied = '';
    lastToolbox = '';
    window.addEventListener('resize', onResize);
    lastWhere = '';
    setLayoutLock({reason: who.name});
    notify();
    return true;
};

export const stopFollow = (): void => {
    if (!following) {
        return;
    }
    following = null;
    window.removeEventListener('resize', onResize);
    // 编辑器借来的界面状态（画板侧栏等）先还原，再换回自己的布局
    endFollowBorrowing();
    followPointer = {pointer: null, screen: null};
    pointerListeners.forEach(fn => fn());
    setLayoutLock(null);
    if (savedToolbox) {
        applyToolboxState(savedToolbox);
    }
    if (savedLayout && dock) {
        dock.applyLayout(savedLayout);
    }
    savedLayout = null;
    savedToolbox = null;
    notify();
};

/**
 * 被跟随的人的状态更新了（presence 调）。布局有变就换布局，位置有变就挪过去。
 * 他不在了（离线）就自动取消跟随。
 */
/**
 * 跟随中对方指针的位置（给整窗指针层用）：优先按他所在的画面换算（精确到内容），不在任何
 * 画面上时用他报的整窗比例。
 */
export interface FollowPointer {
    pointer: {key: string; x: number; y: number} | null;
    screen: {x: number; y: number} | null;
}

let followPointer: FollowPointer = {pointer: null, screen: null};
const pointerListeners = new Set<() => void>();

export const currentFollowPointer = (): FollowPointer => followPointer;

export const onFollowPointer = (fn: () => void): (() => void) => {
    pointerListeners.add(fn);
    return () => pointerListeners.delete(fn);
};

export const followUpdate = (state: {
    where?: Where | null; layout?: DockLayout | null;
    toolbox?: ToolboxState | null;
    pointer?: FollowPointer['pointer']; screen?: FollowPointer['screen'];
    scrolls?: ScrollState | null;
} | null): void => {
    if (!following) {
        return;
    }
    if (!state) {
        stopFollow();
        return;
    }
    /*
     * 两人几乎同时点了跟随对方：各自点的那一刻对方都还没在跟随，拦不住。收到对方"正在跟随我"时
     * 按 clientId 定一个人退出（两边算出来一样），另一个人照常跟随。
     */
    if (following && followsMe(following.clientId) && myClientId > following.clientId) {
        stopFollow();
        return;
    }
    const fp = {pointer: state.pointer ?? null, screen: state.screen ?? null};
    if (JSON.stringify(fp) !== JSON.stringify(followPointer)) {
        followPointer = fp;
        pointerListeners.forEach(fn => fn());
    }
    if (state.where?.mediaEditor) {
        // Do not borrow Monaco/list scroll positions for a media editor.
        wantScrolls = null;
    }
    if (state.scrolls && !state.where?.mediaEditor) {
        /*
         * 对方的滚动位置只在它变的时候才到，而我这边的面板可能正在长（分批挂载的列表、刚换的布局、
         * 刚切的页），一次落不准。之后 1.2 秒里每帧再落一次，长好了自然就对上了。
         */
        wantScrolls = state.scrolls;
        scrollsUntil = performance.now() + 1200;
        if (!scrollsFrame) {
            const tick = (): void => {
                scrollsFrame = 0;
                if (!following || !wantScrolls) {
                    return;
                }
                applyScrolls(wantScrolls);
                if (performance.now() < scrollsUntil) {
                    scrollsFrame = requestAnimationFrame(tick);
                }
            };
            scrollsFrame = requestAnimationFrame(tick);
        }
    }
    if (looksLikeToolboxState(state.toolbox)) {
        const sig = JSON.stringify(state.toolbox);
        if (sig !== lastToolbox) {
            lastToolbox = sig;
            applyToolboxState(state.toolbox);
        }
    }
    if (state.layout && dock) {
        const sig = JSON.stringify(state.layout);
        if (sig !== lastApplied) {
            lastApplied = sig;
            dock.applyLayout(fromRelative(JSON.parse(sig)));
        }
    }
    if (state.where) {
        const sig = JSON.stringify(state.where);
        if (sig !== lastWhere) {
            const prev = lastWhere ? JSON.parse(lastWhere) as Where : null;
            lastWhere = sig;
            const w = state.where;
            /*
             * 只是视口动了（同一个角色、同一页、同一个画面）：直接挪视口，不走整套 goTo。
             * 跟随时这是最频繁的一种（他在滚动 / 缩放），每次都切角色、切页、找面板会卡。
             */
            const sameSpot = prev && prev.scene === w.scene && prev.target === w.target && prev.page === w.page &&
                prev.costume === w.costume && prev.sound === w.sound && prev.file === w.file && prev.follower === w.follower && prev.focus === w.focus &&
                JSON.stringify(prev.pages ?? {}) === JSON.stringify(w.pages ?? {});
            const s = sameSpot && w.focus
                ? allSurfaces().find(x => x.key === w.focus && x.host.isConnected)
                : null;
            if (s) {
                centreSurface(s, w);
            } else {
                void goTo(w, {openPanels: false});
            }
        }
    }
};

/* ---- 布局按比例收发 -------------------------------------------------------
 *
 * 分栏本来就是按比例存的（weights），两边屏幕不一样大也落在同样的比例上；只有浮窗的
 * 位置和大小是像素（相对停靠区左上角）。直接照抄像素，对方屏幕比我小的话窗口会跑出去、
 * 比我大的话窗口缩在左上角 —— 和按比例发的指针对不上。所以发之前把所有浮窗矩形换成
 * 停靠区宽高的比例，收到后按自己的停靠区换回像素。
 */

type Rect = {x: number; y: number; width: number; height: number};

const dockSize = (): {w: number; h: number} | null => {
    const r = document.querySelector('.dock-root')?.getBoundingClientRect();
    return r && r.width > 1 && r.height > 1 ? {w: r.width, h: r.height} : null;
};

/** 把一份布局里所有浮窗矩形按 f 换一遍（x/width 用宽，y/height 用高）。 */
const mapRects = (layout: DockLayout, f: (v: number, axis: 'w' | 'h') => number): DockLayout => {
    const rect = <T extends Partial<Rect>>(r: T | undefined): T | undefined => (r ? {
        ...r,
        ...(typeof r.x === 'number' ? {x: f(r.x, 'w')} : {}),
        ...(typeof r.y === 'number' ? {y: f(r.y, 'h')} : {}),
        ...(typeof r.width === 'number' ? {width: f(r.width, 'w')} : {}),
        ...(typeof r.height === 'number' ? {height: f(r.height, 'h')} : {})
    } : r);
    const ctx = (by: Any): Any => (by ? Object.fromEntries(Object.entries(by).map(([k, v]: [string, Any]) =>
        [k, v ? {...v, normal: rect(v.normal), mini: rect(v.mini)} : v])) : by);
    return {
        ...layout,
        floating: layout.floating.map(w => ({
            ...rect(w),
            restore: rect(w.restore),
            byContext: ctx(w.byContext)
        })) as DockLayout['floating'],
        places: layout.places ? Object.fromEntries(Object.entries(layout.places).map(([k, v]: [string, Any]) =>
            [k, v?.kind === 'float' ? {...rect(v), byContext: ctx(v.byContext)} : v])) as DockLayout['places'] : layout.places
    };
};

/** 我的布局（给跟随我的人），浮窗矩形是停靠区的比例。 */
export const myLayout = (): DockLayout | null => {
    const layout = dock?.layout;
    const size = dockSize();
    if (!layout || !size) {
        return layout ?? null;
    }
    return {...mapRects(layout, (v, axis) => Math.round(v / (axis === 'w' ? size.w : size.h) * 100000) / 100000),
        relative: true} as DockLayout;
};

/** 收到的布局：比例换回我这边的像素。 */
const fromRelative = (layout: DockLayout): DockLayout => {
    const size = dockSize();
    if (!(layout as Any).relative || !size) {
        return layout;
    }
    const {relative: _r, ...rest} = layout as Any;
    void _r;
    return mapRects(rest as DockLayout, (v, axis) => Math.round(v * (axis === 'w' ? size.w : size.h)));
};
