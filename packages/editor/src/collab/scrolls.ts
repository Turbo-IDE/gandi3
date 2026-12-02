/**
 * 跟随时所有滚动条的位置（积木栏、资源页、造型列表、角色列表、声音列表……）。
 *
 * 画面（collab/surfaces）管的是"内容视口"（工作区、画布、钢琴卷帘）；其余的滚动区是普通的
 * DOM 元素，数量多、各面板自己长，一个个去接不现实。这里统一按"哪个面板 + 面板里的哪个
 * 元素"认滚动区：
 *
 *  - 面板：停靠区给每个面板的外壳标了 `data-panel-id`（停靠格和浮窗都有）。跟随时布局和对方
 *    一样，同一个 panel id 就是同一个面板。
 *  - 元素：从面板外壳往下的一条子元素下标路径（`0/2/1`），加上元素的类名做校验。面板是同一
 *    份代码画出来的，内容一样时结构就一样；结构对不上（对方那边多了一行之类）就不滚那一个。
 *  - 位置：按比例（scrollTop / 可滚动高度），两边窗口大小不一样也落在同一段内容上。
 *
 * 积木栏（Blockly 的 flyout）不是 DOM 滚动：单独同步，而且按内容（分类 + 积木）对齐，见 FlyoutEntry。
 *
 * 只在"有人跟随我"时读、只在"我在跟随别人"时写，平时一点开销都没有。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface ScrollEntry {
    /** 面板 id */
    p: string;
    /** 从面板外壳往下的子元素下标路径 */
    path: string;
    /** 元素类名（校验用，截短） */
    cls: string;
    /** 纵向、横向的比例 0..1 */
    y: number;
    x: number;
    /** 纵向像素位置和可滚动高度（内容会边滚边长的列表：高度对得上就按像素，否则按比例） */
    top: number;
    h: number;
}

/**
 * 积木栏的滚动（按面板 id）。
 *
 * 两个人的积木栏内容常常不一样：有人隐藏了几块积木、折叠了一组、调了分类顺序、有自己的"常用"。同一个
 * 总滚动距离在两边落在不同的地方。所以按内容记位置：最上面露出的是哪个分类、分类里的哪一块积木（类型 +
 * 第几个同类型的），离它多远；落地时在自己的积木栏里找同一个分类、同一块积木。
 */
export interface FlyoutEntry {
    p: string;
    /** flyout 的滚动位置（工作区单位，和缩放无关）；按内容对不上时的兜底 */
    pos: number;
    /** 最上面露出的分类 id */
    cat?: string;
    /** 顶部那一块积木（`类型#同分类里第几个`）；空串 = 顶部是分类标题那一段 */
    key?: string;
    /** 视口顶边离那块积木（或分类标题）顶边的距离 */
    dy?: number;
    /** 那块积木后面的几块：那块在我这边被隐藏了，就找后面第一块我也有的 */
    next?: string[];
    /** 在分类里的比例（整个分类在我这边对不上时用） */
    frac?: number;
}

/**
 * 文件编辑器（Monaco）的滚动。
 *
 * Monaco 自己管视口，不用元素的 scrollTop，上面的 DOM 扫描读不到它；它也不属于任何一块「画面」
 * （没有文档坐标）。所以文件编辑器自己登记一对「读 / 写」，这里按文件 id 收发。
 *
 * 位置按**行**记，不按像素：两边窗口宽度不同、字号不同、自动换行不同，同一个像素位置落在不同的行上。
 * line 是视口最上面那一行，dy 是那一行被切掉的像素（0..1 行高的比例，让滚动平滑而不是一行一跳）。
 * left 是横向位置（像素；长行才会用到）。
 */
export interface FileScroll {
    /** Gandi 文件 id；对方开的和我开的不是同一个文件时不落 */
    file: string;
    line: number;
    /** 最上面那一行被滚掉的比例 0..1 */
    frac: number;
    left: number;
}

export interface ScrollState {
    dom: ScrollEntry[];
    flyouts: FlyoutEntry[];
    /** 文件编辑器的滚动；没开文件编辑器或没打开文件时没有 */
    file?: FileScroll | null;
}

/** 文件编辑器登记的读 / 写。同一时间只有一个文件编辑器。 */
let fileScroller: {read: () => FileScroll | null; write: (s: FileScroll) => void} | null = null;

/** 文件编辑器挂上时登记，卸载时调返回的函数注销。 */
export const registerFileScroll = (
    read: () => FileScroll | null, write: (s: FileScroll) => void
): (() => void) => {
    const mine = {read, write};
    fileScroller = mine;
    return () => {
        if (fileScroller === mine) {
            fileScroller = null;
        }
    };
};

const canScroll = (el: Element): boolean => {
    const h = el as HTMLElement;
    if (h.scrollHeight - h.clientHeight < 2 && h.scrollWidth - h.clientWidth < 2) {
        return false;
    }
    const s = getComputedStyle(h);
    return /(auto|scroll|overlay)/.test(s.overflowY + s.overflowX);
};

const pathOf = (root: Element, el: Element): string => {
    const out: number[] = [];
    let cur: Element | null = el;
    while (cur && cur !== root) {
        const parent: Element | null = cur.parentElement;
        if (!parent) {
            return '';
        }
        out.unshift(Array.prototype.indexOf.call(parent.children, cur));
        cur = parent;
    }
    return out.join('/');
};

const byPath = (root: Element, path: string): Element | null => {
    let cur: Element | null = root;
    for (const part of path ? path.split('/') : []) {
        cur = cur?.children[Number(part)] ?? null;
        if (!cur) {
            return null;
        }
    }
    return cur;
};

const clsOf = (el: Element): string => String((el as HTMLElement).className || '').slice(0, 60);

/** 画面自己管视口的元素（Blockly 的 svg、画布）不算：那些由 surfaces 同步。 */
const skip = (el: Element): boolean =>
    !!el.closest('.injectionDiv, .blocklySvg, .p2-canvas, .s2-canvas, .collab-cursor-layer');

const panels = (): {id: string; el: Element}[] =>
    // 只认面板外壳（停靠格 / 浮窗的 body）；标签页上也有 data-panel-id，不是它
    [...document.querySelectorAll('.dock-body[data-panel-id], .dock-float-body[data-panel-id]')]
        .filter(el => (el as HTMLElement).offsetParent !== null)
        .map(el => ({id: el.getAttribute('data-panel-id') ?? '', el}))
        .filter(x => x.id);

/**
 * 哪些元素能滚：扫一遍要遍历面板里所有元素、读计算样式，每帧做太贵。半秒扫一次，
 * 其余帧只读缓存里那几个元素的 scrollTop。
 */
let cache: {at: number; list: {id: string; root: Element; el: Element}[]} = {at: -1e9, list: []};
const scrollables = (): {id: string; root: Element; el: Element}[] => {
    const now = performance.now();
    if (now - cache.at < 500 && cache.list.every(x => x.el.isConnected)) {
        return cache.list;
    }
    const list: {id: string; root: Element; el: Element}[] = [];
    for (const {id, el} of panels()) {
        // 面板外壳本身也可能滚动
        for (const node of [el, ...el.querySelectorAll('*')]) {
            if (!skip(node) && canScroll(node)) {
                list.push({id, root: el, el: node});
            }
        }
    }
    cache = {at: now, list};
    return list;
};

interface PaletteIndex {
    /** 分类：id、标题的位置、结束位置 */
    cats: {id: string; start: number; end: number}[];
    /** 每个分类里的积木，按位置排好：键、顶边、高度 */
    blocks: Map<string, {key: string; y: number; h: number}[]>;
}

/*
 * 积木栏的"内容地图"：每个分类从哪到哪、里面依次是哪些积木。积木栏每次重建（换角色、改偏好）都会换一份
 * categoryScrollPositions，按它缓存；有人跟随我时每帧都要读，两千块积木每帧重算一次太贵。
 */
const paletteIndexCache = new WeakMap<object, {signature: string; at: number; index: PaletteIndex}>();
const paletteIndex = (fly: Any): PaletteIndex | null => {
    const cats = fly.categoryScrollPositions as {categoryId?: string; position: number}[] | undefined;
    const ws = fly.workspace_;
    if (!cats?.length || !ws) {
        return null;
    }
    const signature = cats.map(c => `${c.categoryId}:${c.position}`).join('|');
    const hit = paletteIndexCache.get(fly);
    if (hit && hit.signature === signature && performance.now() - hit.at < 1500) {
        return hit.index;
    }
    const tops = ws.getTopBlocks(false) as Any[];
    const index: PaletteIndex = {cats: [], blocks: new Map()};
    cats.forEach((c, i) => {
        if (c.categoryId) {
            index.cats.push({id: c.categoryId, start: c.position, end: i + 1 < cats.length ? cats[i + 1].position : Infinity});
        }
    });
    const placed = tops.map(b => ({b, y: b.getRelativeToSurfaceXY().y as number, h: b.getHeightWidth().height as number}))
        .sort((x, y) => x.y - y.y);
    for (const c of index.cats) {
        index.blocks.set(c.id, []);
    }
    const seen = new Map<string, number>();
    let category = 0;
    for (const x of placed) {
        while (category < index.cats.length && x.y >= index.cats[category].end) {
            category++;
            seen.clear();
        }
        const cat = index.cats[category];
        if (!cat || x.y < cat.start) {
            continue;
        }
        const n = seen.get(x.b.type) ?? 0;
        seen.set(x.b.type, n + 1);
        index.blocks.get(cat.id)!.push({key: `${x.b.type}#${n}`, y: x.y, h: x.h});
    }
    paletteIndexCache.set(fly, {signature, at: performance.now(), index});
    return index;
};

/** 我这边积木栏最上面露出的内容（见 FlyoutEntry） */
const paletteTop = (fly: Any, pos: number): Omit<FlyoutEntry, 'p' | 'pos'> => {
    const index = paletteIndex(fly);
    if (!index) {
        return {};
    }
    let cat = null as PaletteIndex['cats'][number] | null;
    for (const c of index.cats) {
        if (pos + 0.5 >= c.start) {
            cat = c;
        }
    }
    if (!cat) {
        return {};
    }
    const list = index.blocks.get(cat.id) ?? [];
    const len = Number.isFinite(cat.end) ? cat.end - cat.start : 0;
    const frac = len > 0 ? Math.round((pos - cat.start) / len * 10000) / 10000 : 0;
    // 顶边压着的那一块（它的下沿在视口顶边下面）；顶边还在第一块积木上面 = 在分类标题那一段
    const at = list.findIndex(x => x.y + x.h > pos);
    if (at < 0 || pos < list[at].y && at === 0) {
        return {cat: cat.id, key: '', dy: Math.round((pos - cat.start) * 10) / 10, frac};
    }
    const anchor = list[at];
    return {
        cat: cat.id,
        key: anchor.key,
        dy: Math.round((pos - anchor.y) * 10) / 10,
        next: list.slice(at + 1, at + 13).map(x => x.key),
        frac
    };
};

/** 对方最上面露出的内容，在我这边的积木栏里是哪个滚动位置；分类都对不上就返回 null（用总位置兜底） */
const paletteTarget = (fly: Any, e: FlyoutEntry): number | null => {
    if (!e.cat) {
        return null;
    }
    const index = paletteIndex(fly);
    const cat = index?.cats.find(c => c.id === e.cat);
    if (!index || !cat) {
        return null;
    }
    const list = index.blocks.get(cat.id) ?? [];
    const inside = (y: number): number => Math.max(cat.start, Number.isFinite(cat.end) ? Math.min(y, cat.end - 1) : y);
    if (!e.key) {
        const first = list[0]?.y ?? cat.end;
        return inside(Math.min(cat.start + (e.dy ?? 0), Number.isFinite(first) ? first : cat.start + (e.dy ?? 0)));
    }
    const same = list.find(x => x.key === e.key);
    if (same) {
        return inside(same.y + (e.dy ?? 0));
    }
    // 那一块我这边隐藏了：后面第一块我也有的，放在顶上
    for (const k of e.next ?? []) {
        const later = list.find(x => x.key === k);
        if (later) {
            return inside(later.y);
        }
    }
    const len = Number.isFinite(cat.end) ? cat.end - cat.start : 0;
    return inside(cat.start + (e.frac ?? 0) * len);
};

/*
 * 积木栏看不见（面板刚建出来还没排版、收起来了、切走了）的时候先别滚：积木栏会把视口外的积木从文档里
 * 摘掉省开销（见 gandi-blocks 的 IntersectionObserver），视口高度是 0 时它把所有积木都当成在视口外 ——
 * 滚动位置落下去的那一刻全摘了。之后面板有了高度，没有任何东西再让它检查一遍，积木栏就一直是空白，直到
 * 自己再滚一下。所以：没尺寸就记着，等有尺寸了再落；落下去以后下一帧再让它检查一次（排版刚变过时补一刀）。
 */
const pendingFly = new Map<Any, number>();
let pendingFrame = 0;
const flushPendingFly = (): void => {
    pendingFrame = 0;
    for (const [fly, pos] of [...pendingFly]) {
        if (!fly.workspace_) {
            pendingFly.delete(fly);
            continue;
        }
        if (paletteHasSize(fly)) {
            pendingFly.delete(fly);
            setPalettePos(fly, pos);
        }
    }
    if (pendingFly.size) {
        pendingFrame = requestAnimationFrame(flushPendingFly);
    }
};
const paletteHasSize = (fly: Any): boolean => {
    const svg = fly.workspace_?.getParentSvg?.();
    const r = svg?.getBoundingClientRect?.();
    return !!r && r.height > 1 && r.width > 1;
};
const recull = (fly: Any): void => {
    const ws = fly.workspace_;
    ws?.intersectionObserver?.queueIntersectionCheck?.();
};
const setPalettePos = (fly: Any, pos: number): void => {
    if (!paletteHasSize(fly)) {
        pendingFly.set(fly, pos);
        if (!pendingFrame) {
            pendingFrame = requestAnimationFrame(flushPendingFly);
        }
        return;
    }
    pendingFly.delete(fly);
    if (Math.abs(fly.getScrollPos() - pos) > 0.5) {
        fly.setScrollPos(pos);
        requestAnimationFrame(() => recull(fly));
    }
};

/** 我这边所有看得见的滚动区的位置。 */
export const readScrolls = (): ScrollState => {
    const dom: ScrollEntry[] = [];
    for (const {id, root: el, el: node} of scrollables()) {
        {
            const h = node as HTMLElement;
            const maxY = h.scrollHeight - h.clientHeight;
            const maxX = h.scrollWidth - h.clientWidth;
            dom.push({
                p: id,
                path: pathOf(el, node),
                cls: clsOf(node),
                y: maxY > 0 ? Math.round(h.scrollTop / maxY * 10000) / 10000 : 0,
                top: Math.round(h.scrollTop),
                h: h.scrollHeight,
                x: maxX > 0 ? Math.round(h.scrollLeft / maxX * 10000) / 10000 : 0
            });
        }
    }
    const flyouts: FlyoutEntry[] = [];
    const B = (window as unknown as {Blockly?: Any}).Blockly;
    for (const {id, el} of panels()) {
        for (const ws of Object.values(B?.Workspace?.WorkspaceDB_ ?? {}) as Any[]) {
            const fly = ws?.getFlyout?.();
            const div = ws?.getInjectionDiv?.();
            if (!fly || ws.isFlyout || !div || !el.contains(div) || typeof fly.getScrollPos !== 'function') {
                continue;
            }
            const pos = fly.getScrollPos();
            flyouts.push({p: id, pos: Math.round(pos * 10) / 10, ...paletteTop(fly, pos)});
        }
    }
    return {dom, flyouts, file: fileScroller?.read() ?? null};
};

/**
 * 我自己在滚的时候别被对方拉回去：用户刚滚过的元素 600ms 内不写。
 * （跟随时一般不会自己滚，但鼠标一碰滚轮就打架的话很烦。）
 */
const touched = new WeakMap<Element, number>();
let watching = false;
const watchLocal = (): void => {
    if (watching) {
        return;
    }
    watching = true;
    window.addEventListener('wheel', e => {
        let el = e.target as Element | null;
        while (el) {
            touched.set(el, performance.now());
            el = el.parentElement;
        }
    }, {passive: true, capture: true});
};

/** 把对方的滚动位置落到我这边。 */
export const applyScrolls = (want: ScrollState | undefined | null): void => {
    if (!want) {
        return;
    }
    watchLocal();
    const now = performance.now();
    const byId = new Map(panels().map(x => [x.id, x.el]));
    for (const e of want.dom ?? []) {
        const root = byId.get(e.p);
        const el = root ? byPath(root, e.path) : null;
        if (!el || clsOf(el) !== e.cls || now - (touched.get(el) ?? -1e9) < 600) {
            continue;
        }
        const h = el as HTMLElement;
        /*
         * 分批挂载的列表（资源面板、角色列表）滚到哪就长到哪：两边内容总高一样时按像素落，一个格子
         * 都不差；不一样（还没长到那儿、窗口宽度不同）就按比例，先落到大致位置，长出来以后下一帧
         * 再按像素对齐。
         */
        const top = h.scrollHeight === e.h ? e.top : Math.round(e.y * (h.scrollHeight - h.clientHeight));
        const left = Math.round(e.x * (h.scrollWidth - h.clientWidth));
        if (Math.abs(h.scrollTop - top) > 1) {
            h.scrollTop = top;
        }
        if (Math.abs(h.scrollLeft - left) > 1) {
            h.scrollLeft = left;
        }
    }
    // 文件编辑器：对方开着的文件和我开着的一样才落（不一样时 goTo 正在换文件，换完下一帧再落）
    if (want.file && fileScroller) {
        fileScroller.write(want.file);
    }
    const B = (window as unknown as {Blockly?: Any}).Blockly;
    for (const f of want.flyouts ?? []) {
        const root = byId.get(f.p);
        if (!root) {
            continue;
        }
        for (const ws of Object.values(B?.Workspace?.WorkspaceDB_ ?? {}) as Any[]) {
            const fly = ws?.getFlyout?.();
            const div = ws?.getInjectionDiv?.();
            if (!fly || ws.isFlyout || !div || !root.contains(div) || typeof fly.setScrollPos !== 'function') {
                continue;
            }
            if (now - (touched.get(div) ?? -1e9) < 600) {
                continue;
            }
            // 按内容对齐（同一个分类、同一块积木）；分类都对不上才用总位置
            setPalettePos(fly, paletteTarget(fly, f) ?? f.pos);
        }
    }
};
