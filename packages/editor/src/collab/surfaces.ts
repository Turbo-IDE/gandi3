/**
 * 能显示协作者指针的"画面"（REQ-PRE-1）：积木工作区、造型编辑器、声音编辑器、装配编辑器。
 *
 * 每个画面把自己登记在这里，说清三件事：
 *  - 它在看什么（`key`）：同一个 key 的两个画面才互相画对方的指针 —— 同一个角色的工作区、
 *    同一张造型、同一条声音的同一个片段；
 *  - 屏幕坐标 ⇄ 它自己的文档坐标怎么换：指针以文档坐标发出去，对方按自己的缩放、滚动换回
 *    屏幕，所以两边缩放不同、滚动不同，指针仍然指着同一处内容；
 *  - 指针层挂在哪个元素上（`host`）。
 *
 * 编辑器模块只 import 这个文件和 `livePeers`，不碰 awareness。
 */

export interface Point {
    x: number;
    y: number;
}

export interface Surface {
    /** 看的是什么；两边 key 相同才互相显示 */
    key: string;
    /** 指针层挂在这里（绝对定位铺满它） */
    host: HTMLElement;
    /** 屏幕（client）坐标 → 文档坐标；落在画面外返回 null */
    toDoc: (clientX: number, clientY: number) => Point | null;
    /** 文档坐标 → 屏幕（client）坐标 */
    toClient: (p: Point) => Point | null;
    /**
     * 跳转 / 跟随：把文档坐标 (x, y) 挪到画面中心，缩放（屏幕像素 / 文档单位）尽量跟上。
     * 不给就只切换到这个画面，不挪视口。
     */
    panTo?: (x: number, y: number, scale: number) => void;
    /**
     * 视口不是"中心 + 缩放"能说清的画面（钢琴卷帘：横向一段拍 + 纵向一段音高；编曲台：一段拍 +
     * 纵向滚动）：直接把视口状态原样交出去、原样落回来。给了这一对，跟随 / 跳转就用它，不用 panTo。
     */
    getViewState?: () => unknown;
    setViewState?: (state: unknown) => void;
}

const surfaces = new Set<Surface>();
const listeners = new Set<() => void>();

const notify = (): void => listeners.forEach(fn => fn());

/** 登记一个画面，返回注销函数。画面的视口变了（缩放、滚动）调 `surfaceMoved()`。 */
export const registerSurface = (s: Surface): (() => void) => {
    surfaces.add(s);
    notify();
    return () => {
        surfaces.delete(s);
        notify();
    };
};

/** 某个画面的视口变了：别人的指针要跟着重画。 */
export const surfaceMoved = (): void => notify();

export const onSurfacesChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => listeners.delete(fn);
};

export const allSurfaces = (): Surface[] => [...surfaces];

/**
 * 积木库挂在 body 上的浮层：改字的输入框和长文本面板（WidgetDiv）、下拉和参数旁的候选
 * （DropDownDiv）、提示（TooltipDiv）。它们画在工作区上面，却不在任何画面的 host 里。
 */
const BLOCKLY_OVERLAY = '.blocklyWidgetDiv, .blocklyDropDownDiv, .blocklyTooltipDiv';

const innermostOwner = (el: Element): Surface | null => {
    let best: Surface | null = null;
    for (const s of surfaces) {
        if (s.host.contains(el) && (!best || best.host.contains(s.host))) {
            best = s;
        }
    }
    return best;
};

/** 指针下面是哪个画面。叠在一起时取 DOM 里最里层的那个（浮窗盖在停靠区上面）。 */
export const surfaceAt = (clientX: number, clientY: number): Surface | null => {
    const el = document.elementFromPoint(clientX, clientY);
    if (!el) {
        return null;
    }
    const owner = innermostOwner(el);
    if (owner || !el.closest(BLOCKLY_OVERLAY)) {
        return owner;
    }
    /*
     * 指针压在积木库的浮层上（正在改积木里的字、开着下拉）：按浮层底下那个画面算。
     * 只按 DOM 归属判的话，一移进输入框就「不在任何画面上」，对方那边的指针当场消失（#532）。
     * 只穿透这几种浮层：别的浮窗（舞台、对话框）盖住的地方本来就不该显示指针。
     */
    for (const under of document.elementsFromPoint(clientX, clientY)) {
        if (under.closest(BLOCKLY_OVERLAY)) {
            continue;
        }
        return innermostOwner(under);
    }
    return null;
};

/* ---- 画面里的实时拖动（别人正拖着的东西） ------------------------------ */

/**
 * 一次拖动的实时状态：谁在拖、在哪个画面、拖的是哪些东西、拖到了哪。
 * `data` 由各编辑器自己定义（积木：顶块 id 和抓取点偏移；画板：节点和位移；乐谱：音符和
 * 拍 / 音高的偏移），只在 key 相同的画面之间有意义。
 */
export interface LiveDrag {
    key: string;
    kind: string;
    data: unknown;
}

export interface LivePeer {
    clientId: number;
    name: string;
    colour: string;
    pointer: ({key: string} & Point) | null;
    drag: LiveDrag | null;
    /** 整窗位置（停靠区比例），不在任何画面上时用 */
    screen?: Point | null;
    /** 他在跟随谁 */
    following?: number | null;
    /** 他正拿着哪些东西（某个画面上选中 / 正在改的元素 id），别人不能同时改 */
    holding?: Holding | null;
    /** 他在 Ctrl+M 输入框里正打着的字 */
    typing?: string | null;
    /** 他正在编辑哪个自制积木的定义 */
    procEdit?: ProcEdit | null;
}

/** 我在某个画面（key）上拿着这些元素（选中着、正在改字……），别人不能同时改它们。 */
export interface Holding {
    key: string;
    ids: string[];
    /** Optional ordered lease; legacy surfaces remain conservative. */
    at?: number;
}

let localHolding: Holding | null = null;
const holdingListeners = new Set<() => void>();

/** 编辑器报告"我拿着这些"（null 或空 = 放下了）。发送端节流。 */
export const reportHolding = (h: Holding | null): void => {
    const next = h && h.ids.length ? {key: h.key, ids: [...h.ids].sort(),
        ...(h.at !== undefined ? {at: h.at} : {})} : null;
    if (JSON.stringify(next) === JSON.stringify(localHolding)) {
        return;
    }
    localHolding = next;
    holdingListeners.forEach(fn => fn());
};

export const currentHolding = (): Holding | null => localHolding;

export const onLocalHolding = (fn: () => void): (() => void) => {
    holdingListeners.add(fn);
    return () => holdingListeners.delete(fn);
};

/**
 * 我正在编辑哪个自制积木的定义（「编辑积木」对话框开着）。签名是跨很多积木的整体，同一时间只让一个人改，
 * 见 collab/procLock 和 docs/collaboration/block-legality-design.md §3.3。
 * `at` 是开始编辑的时刻，两人几乎同时打开时按 (at, clientId) 定先后。
 */
export interface ProcEdit {
    key: string;
    at: number;
}

let localProcEdit: ProcEdit | null = null;
const procEditListeners = new Set<() => void>();

export const reportProcEdit = (p: ProcEdit | null): void => {
    if (JSON.stringify(p) === JSON.stringify(localProcEdit)) {
        return;
    }
    localProcEdit = p;
    procEditListeners.forEach(fn => fn());
};

export const currentProcEdit = (): ProcEdit | null => localProcEdit;

export const onLocalProcEdit = (fn: () => void): (() => void) => {
    procEditListeners.add(fn);
    return () => procEditListeners.delete(fn);
};

/** 我在这个房间里的 clientId（在线状态装好时填），定先后时和别人比。 */
let selfClientId = 0;
export const setSelfClientId = (id: number): void => {
    selfClientId = id;
};
export const selfClient = (): number => selfClientId;

/** 别人在这个画面上拿着的元素 id，和拿着的人（给提示用） */
export const heldByOthers = (key: string): Map<string, string> => {
    const out = new Map<string, string>();
    for (const p of peers) {
        if (p.holding && p.holding.key === key) {
            for (const id of p.holding.ids) {
                out.set(id, p.name);
            }
        }
    }
    return out;
};

let peers: LivePeer[] = [];
const peerListeners = new Set<() => void>();

/** 协作会话把 awareness 里的别人喂进来。 */
export const setLivePeers = (next: LivePeer[]): void => {
    peers = next;
    peerListeners.forEach(fn => fn());
};

export const livePeers = (): LivePeer[] => peers;

export const onLivePeers = (fn: () => void): (() => void) => {
    peerListeners.add(fn);
    return () => peerListeners.delete(fn);
};

/** 别人正在某个画面上的拖动（按种类）。 */
export const dragsOn = <T = unknown>(key: string, kind: string): {peer: LivePeer; data: T}[] =>
    peers.filter(p => p.drag?.key === key && p.drag.kind === kind)
        .map(p => ({peer: p, data: p.drag!.data as T}));

/* ---- 本地这边正在拖的东西：编辑器报上来，会话发出去 --------------------- */

let localDrag: LiveDrag | null = null;
const localListeners = new Set<() => void>();

/** 编辑器报告"我正在拖这个"（null = 松手 / 取消）。高频调用没关系，发送端会节流。 */
export const reportDrag = (drag: LiveDrag | null): void => {
    localDrag = drag;
    localListeners.forEach(fn => fn());
};

export const currentLocalDrag = (): LiveDrag | null => localDrag;

export const onLocalDrag = (fn: () => void): (() => void) => {
    localListeners.add(fn);
    return () => localListeners.delete(fn);
};

/** 在协作里吗：编辑器据此决定要不要登记画面、报告拖动（不在协作时一律不做）。 */
let active = false;
const activeListeners = new Set<() => void>();
export const setCollabActive = (on: boolean): void => {
    if (active !== on) {
        active = on;
        activeListeners.forEach(fn => fn());
    }
};
export const collabActive = (): boolean => active;
export const onCollabActive = (fn: () => void): (() => void) => {
    activeListeners.add(fn);
    return () => activeListeners.delete(fn);
};
