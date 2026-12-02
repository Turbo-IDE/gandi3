/**
 * F3 调试信息的布局：页、行，以及它们存在哪。
 *
 * 一页是一份布局（概览 / 性能 / 关注，再加最多 6 页自定义）。一页里是一串行，每行在左栏或
 * 右栏；`title` 起一节（一块毛玻璃底），`gap` 断开一节，其余的行归最近的那一节。
 *
 * 存两份：
 * - **本机默认**（localStorage `gandi3.debug.f3.layout`）：所有作品通用，性能、系统这类项；
 * - **这个作品的**（`scope: 'project'` 的行，多半是变量）：默认按作品记在本机
 *   （`gandi3.debug.f3.project:<作品编号>`）；打开「随作品保存」时另写一份进作品
 *   （`gandi.configs.debugOverlay`），协作者打开也是同一套。打开作品时两份拼起来：作品的行记着
 *   它跟在哪一行后面（`after`），找不到那一行就排在那一栏末尾。
 */
import {engine} from '@/vm/engine';
import {tm} from '@/i18n';
import {ensureProjectKey, projectKey as historyKey} from '@/history/local';
import type {CloneMode, NumberFormat, Tone} from './sources';
import type {RowExpr} from './expr';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type Side = 'l' | 'r';
export type RowKind = 'line' | 'title' | 'gap' | 'note' | 'hero' | 'aim';

export interface Row {
    id: string;
    kind: RowKind;
    side: Side;
    /** 行模板：`生命 {生命} / {生命上限}    状态 {状态}`；标题行是标题，hero 行是大号读数的引用 */
    text: string;
    /** 标题右边那截（模板） */
    sub?: string;
    /** 模板里的名字 → 数据引用（按 id 记，变量改了名也跟得上） */
    refs?: Record<string, string>;
    fmt?: NumberFormat;
    /** 变色条件：`{生命} <= 1` */
    when?: string;
    tone?: Tone;
    clone?: CloneMode;
    /** 文字，还是画成底部右边那条曲线 */
    as?: 'text' | 'chart';
    scope?: 'local' | 'project';
    /** 标题前那个点的颜色 */
    dot?: string;
    /** 舞台小时先收起来的节（标在标题行上） */
    minor?: boolean;
    /** 「关注」那一节：从积木栏加进来的变量落在这里 */
    vars?: boolean;
    /**
     * 「编辑中的角色」那一节在自己的几行下面自动列出这个角色的私有变量（最多 6 个），
     * 切换编辑的角色就跟着换。标在标题行上；false 是关掉。
     */
    autoVars?: boolean;
    /** 表达式行：拖进来的那块报告积木（见 expr.ts） */
    expr?: RowExpr;
    /** 「扩展」那一节：自动列出引擎扩展（物理、光照、粒子）注册的调试项；没有装就整节不显示 */
    autoExt?: boolean;
}

export interface Page {
    id: string;
    name: string;
    rows: Row[];
    /** 底部左边的帧耗时柱状图 */
    frameChart: boolean;
    builtin?: boolean;
}

export interface LayoutDoc {
    v: 1;
    pages: Page[];
    current: string;
}

export const MAX_CUSTOM_PAGES = 6;

let seq = 0;
export const newId = (): string => `r${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 5)}`;

const line = (side: Side, text: string, extra: Partial<Row> = {}): Row => ({id: newId(), kind: 'line', side, text, ...extra});
/**
 * 拼一行模板：几项之间两个空格。标签用 tm 标出来，显示时再按当前语言翻（模板里的字照原文存，
 * 换语言不改用户的布局）。
 */
const kv = (...items: [string, string][]): string => items.map(([label, value]) => `${label} ${value}`).join('  ');
const title = (side: Side, text: string, extra: Partial<Row> = {}): Row => ({id: newId(), kind: 'title', side, text, ...extra});

/** 节标题前的点：每节一种，只是认节用的，不表示状态。 */
export const DOTS = {
    run: '#5ee0a8',
    sprite: '#4c97ff',
    vars: '#ff8c1a',
    system: '#b9a2ff',
    ext: '#ffd75e',
    perf: '#5b9cf5'
};

const systemRows = (): Row[] => [
    title('r', tm('系统'), {sub: '{browser} · {os}', dot: DOTS.system}),
    line('r', kv([tm('JS 堆'), '{heap}'], [tm('主线程'), '{main}'])),
    line('r', kv([tm('纹理'), '{texture}'], [tm('素材'), '{assets}'])),
    line('r', kv([tm('屏幕'), '{refresh}'], ['CPU', '{cpu}'])),
    {id: newId(), kind: 'note', side: 'r', text: '{gpu} · {webgl}'}
];

/** 原来性能仪表的 15 项在「性能」页上怎么写。 */
const PERF_LINES: Record<string, string> = {
    fps: kv([tm('帧率'), '{fps}']),
    frame: kv([tm('每步'), '{frame}']),
    breakdown: kv([tm('分段'), '{breakdown}']),
    frameMax: kv([tm('最长'), '{frameMax}']),
    slow: kv([tm('超预算'), '{slow}']),
    steps: kv([tm('逻辑步数'), '{steps}']),
    main: kv([tm('主线程'), '{main}']),
    cpu: kv(['CPU', '{cpu}']),
    threads: kv([tm('线程'), '{threads}']),
    clones: kv([tm('克隆体'), '{clones}']),
    targets: kv([tm('角色'), '{targets}']),
    passes: kv([tm('每步轮数'), '{passes}']),
    batches: kv([tm('合批'), '{batches}']),
    heap: kv([tm('内存'), '{heap}']),
    refresh: kv([tm('屏幕刷新'), '{refresh}'])
};

const ALL_PERF = ['frame', 'frameMax', 'slow', 'steps', 'main', 'passes', 'threads', 'clones', 'targets', 'batches', 'refresh', 'cpu'];

/** 两项拼一行，跟 Minecraft 的 F3 一样一行装多项。 */
const pairUp = (side: Side, keys: string[]): Row[] => {
    const rows: Row[] = [];
    for (let i = 0; i < keys.length; i += 2) {
        rows.push(line(side, keys.slice(i, i + 2).map(k => PERF_LINES[k]).join('  ')));
    }
    return rows;
};

const overviewPage = (): Page => ({
    id: 'overview',
    name: tm('概览'),
    builtin: true,
    frameChart: true,
    rows: [
        {id: newId(), kind: 'hero', side: 'l', text: 'fps'},
        title('l', tm('运行'), {sub: '{scene}', dot: DOTS.run}),
        line('l', kv([tm('克隆体'), '{clones} / {cloneLimit}'], [tm('线程'), `{threads} ${tm('等待')} {waiting}`])),
        line('l', kv([tm('角色'), '{sprites}'], [tm('合批'), '{batches}'])),
        line('l', kv([tm('鼠标'), '{mouse}'], [tm('舞台'), '{stageSize}'])),
        title('l', '{prop:@editing:name}', {sub: tm('编辑中的角色'), dot: DOTS.sprite, minor: true, autoVars: true}),
        line('l', kv([tm('位置'), '{prop:@editing:xy}'], [tm('方向'), '{prop:@editing:direction}'])),
        line('l', kv([tm('造型'), '{prop:@editing:costume}'], [tm('大小'), '{prop:@editing:size}'])),
        title('l', tm('关注'), {dot: DOTS.vars, vars: true}),
        ...systemRows().map(r => ({...r, minor: r.kind === 'title' ? true : r.minor})),
        title('r', tm('扩展'), {dot: DOTS.ext, minor: true, autoExt: true}),
        {id: newId(), kind: 'aim', side: 'r', text: ''},
        line('r', kv([tm('克隆体'), '{clones}'], [tm('线程'), '{threads}']), {as: 'chart'})
    ]
});

const perfPage = (keys: string[], charts: string[]): Page => ({
    id: 'perf',
    name: tm('性能'),
    builtin: true,
    frameChart: true,
    rows: [
        {id: newId(), kind: 'hero', side: 'l', text: 'fps'},
        title('l', tm('性能'), {dot: DOTS.perf}),
        ...pairUp('l', keys),
        line('l', kv([tm('调试信息'), '{self}'])),
        title('l', tm('扩展'), {dot: DOTS.ext, minor: true, autoExt: true}),
        ...systemRows(),
        ...charts.map(k => line('r', PERF_LINES[k], {as: 'chart'}))
    ]
});

const varsPage = (): Page => ({
    id: 'vars',
    name: tm('关注'),
    builtin: true,
    frameChart: false,
    rows: [title('l', tm('关注'), {dot: DOTS.vars, vars: true})]
});

/**
 * 原来性能仪表开着的项（localStorage `gandi3.debug.hud.config`）搬成「性能」页的内容；画成曲线的
 * 那几项改成底部右边的曲线。没配过就是全套。
 */
const migrateHud = (): {keys: string[]; charts: string[]} | null => {
    try {
        const raw = JSON.parse(localStorage.getItem('gandi3.debug.hud.config') || 'null');
        if (!raw || !Array.isArray(raw.items)) return null;
        const keys: string[] = [];
        const charts: string[] = [];
        for (const item of raw.items) {
            const k = item && String(item.key);
            if (!PERF_LINES[k] || k === 'fps') continue;
            keys.push(k);
            if (item.view === 'graph' && k !== 'breakdown' && k !== 'frame') charts.push(k);
        }
        return keys.length ? {keys, charts: charts.slice(0, 3)} : null;
    } catch {
        return null;
    }
};

export const defaultPages = (): Page[] => {
    const old = migrateHud();
    return [overviewPage(), perfPage(old ? old.keys : ALL_PERF, old ? old.charts : []), varsPage()];
};

/* ---- 存取 ----------------------------------------------------------------- */

const LOCAL_KEY = 'gandi3.debug.f3.layout';
const PROJECT_PREFIX = 'gandi3.debug.f3.project:';
const CONFIG_KEY = 'debugOverlay';

const KINDS: RowKind[] = ['line', 'title', 'gap', 'note', 'hero', 'aim'];

const cleanRow = (r: Any): Row | null => {
    if (!r || typeof r !== 'object' || !KINDS.includes(r.kind)) return null;
    const row: Row = {
        id: typeof r.id === 'string' && r.id ? r.id : newId(),
        kind: r.kind,
        side: r.side === 'r' ? 'r' : 'l',
        text: typeof r.text === 'string' ? r.text.slice(0, 400) : ''
    };
    if (typeof r.sub === 'string') row.sub = r.sub.slice(0, 200);
    if (r.refs && typeof r.refs === 'object') {
        row.refs = {};
        for (const [k, v] of Object.entries(r.refs)) {
            if (typeof v === 'string') row.refs[k] = v;
        }
    }
    if (['raw', 'int', 'fixed2', 'group'].includes(r.fmt)) row.fmt = r.fmt;
    if (typeof r.when === 'string' && r.when) row.when = r.when.slice(0, 200);
    if (['ok', 'warn', 'bad'].includes(r.tone)) row.tone = r.tone;
    if (['original', 'stats', 'pointed'].includes(r.clone)) row.clone = r.clone;
    if (r.as === 'chart') row.as = 'chart';
    if (r.scope === 'project') row.scope = 'project';
    if (typeof r.dot === 'string') row.dot = r.dot;
    if (r.minor) row.minor = true;
    if (r.vars) row.vars = true;
    if (typeof r.autoVars === 'boolean') row.autoVars = r.autoVars;
    if (r.autoExt) row.autoExt = true;
    const e = r.expr;
    if (e && typeof e === 'object' && typeof e.id === 'string' && typeof e.top === 'string' && Array.isArray(e.blocks) && e.blocks.length <= 2000) {
        row.expr = {
            id: e.id, top: e.top, blocks: e.blocks, label: String(e.label ?? '').slice(0, 200),
            target: typeof e.target === 'string' ? e.target : '@editing',
            bool: !!e.bool, rate: [1, 2, 4].includes(e.rate) ? e.rate : 4, pausedOnly: !!e.pausedOnly, effect: !!e.effect
        };
    }
    return row;
};

const cleanPage = (p: Any): Page | null => {
    if (!p || typeof p !== 'object' || typeof p.id !== 'string') return null;
    return {
        id: p.id,
        name: typeof p.name === 'string' ? p.name.slice(0, 40) : '',
        rows: Array.isArray(p.rows) ? p.rows.map(cleanRow).filter(Boolean) as Row[] : [],
        frameChart: p.frameChart !== false,
        builtin: !!p.builtin
    };
};

const readLocal = (): LayoutDoc => {
    try {
        const raw = JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null');
        if (raw && raw.v === 1 && Array.isArray(raw.pages)) {
            const pages = raw.pages.map(cleanPage).filter(Boolean) as Page[];
            if (pages.length) {
                return {v: 1, pages, current: pages.some(p => p.id === raw.current) ? raw.current : pages[0].id};
            }
        }
    } catch {
        // 坏了就用默认
    }
    const pages = defaultPages();
    return {v: 1, pages, current: pages[0].id};
};

/** 作品的那份：每页一串行，各记着跟在哪一行后面。 */
export interface ProjectPart {
    v: 1;
    rows: Record<string, {row: Row; after: string | null}[]>;
    /** 随作品保存 */
    embed: boolean;
}

const gandi = (): {getConfig?: (k: string) => unknown; setConfig?: (k: string, v: unknown) => void} | undefined =>
    (engine.vm?.runtime as Any)?.gandi;

/**
 * 作品编号：版本历史给作品发的那个（gandi.configs.historyId，随作品存盘）。
 * 还没有编号的作品（新建的、别处来的）没有存过作品的行；第一次往里加行时才发一个 —— 不能按作品名记，
 * 「未命名作品」全都叫一个名字，加给一个就串到了所有没存过的作品上。
 */
const projectKey = (create: boolean): string | null => (create ? ensureProjectKey() : historyKey());

const cleanPart = (raw: Any): ProjectPart => {
    const out: ProjectPart = {v: 1, rows: {}, embed: !!raw?.embed};
    if (raw && raw.rows && typeof raw.rows === 'object') {
        for (const [pageId, list] of Object.entries(raw.rows)) {
            if (!Array.isArray(list)) continue;
            out.rows[pageId] = (list as Any[])
                .map(x => ({row: cleanRow(x?.row), after: typeof x?.after === 'string' ? x.after : null}))
                .filter(x => x.row)
                .map(x => ({row: {...(x.row as Row), scope: 'project' as const}, after: x.after}));
        }
    }
    return out;
};

const readProject = (): ProjectPart => {
    // 作品里带着的优先：协作者打开看到的是同一套
    const embedded = gandi()?.getConfig?.(CONFIG_KEY);
    if (embedded && typeof embedded === 'object') {
        return {...cleanPart(embedded), embed: true};
    }
    const key = projectKey(false);
    if (!key) return {v: 1, rows: {}, embed: false};
    try {
        return cleanPart(JSON.parse(localStorage.getItem(PROJECT_PREFIX + key) || 'null'));
    } catch {
        return {v: 1, rows: {}, embed: false};
    }
};

/* ---- 运行中的那一份 ------------------------------------------------------- */

let doc: LayoutDoc = readLocal();
let embed = false;
let version = 0;
const listeners = new Set<() => void>();

export const layoutVersion = (): number => version;
export const onLayout = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};
const announce = (): void => {
    version++;
    for (const fn of [...listeners]) fn();
};

/** 把作品的那份拼进来（打开作品时）。 */
const merge = (part: ProjectPart): void => {
    embed = part.embed;
    for (const page of doc.pages) {
        page.rows = page.rows.filter(r => r.scope !== 'project');
        const extra = part.rows[page.id] || [];
        for (const {row, after} of extra) {
            const at = after ? page.rows.findIndex(r => r.id === after) : -1;
            if (at >= 0) {
                page.rows.splice(at + 1, 0, row);
            } else {
                // 跟着的那行没了：排在「关注」那节末尾，没有那节就排在那一栏末尾
                const varsAt = page.rows.findIndex(r => r.vars && r.side === row.side);
                if (varsAt >= 0) {
                    let end = varsAt + 1;
                    while (end < page.rows.length && page.rows[end].side === row.side &&
                        !['title', 'gap', 'aim', 'hero'].includes(page.rows[end].kind)) end++;
                    page.rows.splice(end, 0, row);
                } else {
                    page.rows.push(row);
                }
            }
        }
    }
};

const splitProject = (): ProjectPart => {
    const part: ProjectPart = {v: 1, rows: {}, embed};
    for (const page of doc.pages) {
        const list: {row: Row; after: string | null}[] = [];
        let prevLocal: string | null = null;
        let prevAny: string | null = null;
        for (const r of page.rows) {
            if (r.scope === 'project') {
                // 前面紧挨着的是作品的行就跟着它，拼回来时顺序不乱
                list.push({row: r, after: prevAny ?? prevLocal});
            } else {
                prevLocal = r.id;
            }
            prevAny = r.id;
        }
        if (list.length) part.rows[page.id] = list;
    }
    return part;
};

let saveTimer = 0;

const saveNow = (): void => {
    saveTimer = 0;
    const local: LayoutDoc = {
        v: 1,
        current: doc.current,
        pages: doc.pages.map(p => ({...p, rows: p.rows.filter(r => r.scope !== 'project')}))
    };
    try {
        localStorage.setItem(LOCAL_KEY, JSON.stringify(local));
    } catch {
        // 记不住而已
    }
    const part = splitProject();
    try {
        const has = Object.keys(part.rows).length > 0 || part.embed;
        const id = projectKey(has);
        if (id) {
            if (has) localStorage.setItem(PROJECT_PREFIX + id, JSON.stringify(part));
            else localStorage.removeItem(PROJECT_PREFIX + id);
        }
    } catch {
        // 记不住而已
    }
    const g = gandi();
    if (g?.setConfig) {
        const had = g.getConfig?.(CONFIG_KEY);
        if (part.embed) {
            g.setConfig(CONFIG_KEY, {v: 1, rows: part.rows, embed: true});
        } else if (had) {
            g.setConfig(CONFIG_KEY, undefined);
        }
    }
};

/* ---- 撤销：编辑模式那一次里的布局改动 -------------------------------------- */

let recording = false;
let lastSnap = '';
let past: string[] = [];
let future: string[] = [];
const HISTORY_MAX = 100;

const snapshot = (): string => JSON.stringify({pages: doc.pages, current: doc.current});

/** 进编辑模式：从这一刻起的改动能撤销。 */
export const beginEditSession = (): void => {
    recording = true;
    past = [];
    future = [];
    lastSnap = snapshot();
};

/** 出编辑模式：撤销记录作废（改动照旧留着）。 */
export const endEditSession = (): void => {
    recording = false;
    past = [];
    future = [];
};

export const canUndo = (): boolean => past.length > 0;
export const canRedo = (): boolean => future.length > 0;

const restore = (snap: string): void => {
    const raw = JSON.parse(snap);
    doc.pages = (raw.pages as Any[]).map(cleanPage).filter(Boolean) as Page[];
    doc.current = doc.pages.some(p => p.id === raw.current) ? raw.current : doc.pages[0].id;
    lastSnap = snapshot();
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveNow, 300);
    announce();
};

export const undoLayout = (): boolean => {
    const snap = past.pop();
    if (!snap) return false;
    future.push(snapshot());
    restore(snap);
    return true;
};

export const redoLayout = (): boolean => {
    const snap = future.pop();
    if (!snap) return false;
    past.push(snapshot());
    restore(snap);
    return true;
};

/** 改了布局：记一步撤销（record 为假的是切页这类不算改动的），存盘，通知。 */
const changed = (record = true): void => {
    if (recording && record) {
        past.push(lastSnap);
        if (past.length > HISTORY_MAX) past.shift();
        future = [];
    }
    if (recording) lastSnap = snapshot();
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(saveNow, 300);
    announce();
};

/** 作品要换了：还没写下去的改动先按旧作品写掉，不然会记到新作品名下。 */
export const flushLayout = (): void => {
    if (saveTimer) {
        window.clearTimeout(saveTimer);
        saveNow();
    }
};

/** 作品换了：重新拼作品的那份。 */
export const reloadProjectPart = (): void => {
    window.clearTimeout(saveTimer);
    saveTimer = 0;
    merge(readProject());
    announce();
};

export const layoutDoc = (): LayoutDoc => doc;
export const currentPage = (): Page => doc.pages.find(p => p.id === doc.current) ?? doc.pages[0];
export const embedInProject = (): boolean => embed;

export const setEmbedInProject = (on: boolean): void => {
    embed = on;
    changed();
};

export const setPage = (id: string): void => {
    if (doc.pages.some(p => p.id === id) && doc.current !== id) {
        doc.current = id;
        changed(false);
    }
};

/** 改当前页的行（编辑模式里的各种操作都走这里）。 */
export const editRows = (fn: (rows: Row[]) => Row[]): void => {
    const page = currentPage();
    page.rows = fn(page.rows.slice());
    changed();
};

export const updateRow = (id: string, patch: Partial<Row>): void => {
    editRows(rows => rows.map(r => (r.id === id ? {...r, ...patch} : r)));
};

export const removeRow = (id: string): void => {
    editRows(rows => rows.filter(r => r.id !== id));
};

/** 一次删几行（多选删除，算一步撤销）。 */
export const removeRows = (ids: string[]): void => {
    const set = new Set(ids);
    editRows(rows => rows.filter(r => !set.has(r.id)));
};

/**
 * 一次插几行：插在 beforeId 那一行前面，没有就插在 afterId 后面，再没有就插在 side 那一栏末尾。
 * 插进来的行都换到那一栏。算一步撤销。
 */
export const insertRows = (list: (Partial<Row> & {text: string})[], at: {beforeId?: string | null; afterId?: string | null; side: Side}): Row[] => {
    const page = currentPage();
    const rows = page.rows.slice();
    let index = at.beforeId ? rows.findIndex(r => r.id === at.beforeId) : -1;
    let side = at.side;
    if (index < 0 && at.afterId) {
        const a = rows.findIndex(r => r.id === at.afterId);
        if (a >= 0) {
            index = a + 1;
            side = rows[a].side;
        }
    } else if (index >= 0) {
        side = rows[index].side;
    }
    if (index < 0) {
        index = -1;
        rows.forEach((r, i) => {
            if (r.side === side) index = i;
        });
        index++;
    }
    const made = list.map(r => ({kind: 'line', ...r, id: newId(), side} as Row));
    rows.splice(index, 0, ...made);
    page.rows = rows;
    changed();
    return made;
};

/** 把几行一起挪到 beforeId 前面（没有就是那一栏末尾）。 */
export const moveRows = (ids: string[], beforeId: string | null, side: Side): void => {
    editRows(rows => {
        const set = new Set(ids);
        const moving = rows.filter(r => set.has(r.id)).map(r => ({...r, side}));
        if (!moving.length) return rows;
        const rest = rows.filter(r => !set.has(r.id));
        let at = beforeId ? rest.findIndex(r => r.id === beforeId) : -1;
        if (at < 0) {
            at = -1;
            rest.forEach((r, i) => {
                if (r.side === side) at = i;
            });
            at++;
        }
        rest.splice(at, 0, ...moving);
        return rest;
    });
};

/** 把一行挪到 index（同一栏里数的位置，按整页的下标算）前面，并换到 side 那一栏。 */
export const moveRow = (id: string, beforeId: string | null, side: Side): void => {
    editRows(rows => {
        const row = rows.find(r => r.id === id);
        if (!row) return rows;
        const rest = rows.filter(r => r.id !== id);
        const moved = {...row, side};
        if (beforeId) {
            const at = rest.findIndex(r => r.id === beforeId);
            if (at >= 0) {
                rest.splice(at, 0, moved);
                return rest;
            }
        }
        // 放到这一栏最后
        let last = -1;
        rest.forEach((r, i) => {
            if (r.side === side) last = i;
        });
        rest.splice(last + 1, 0, moved);
        return rest;
    });
};

/**
 * 加一行。afterId 给了就加在它后面；否则加进「关注」那一节末尾（加变量时），
 * 再不然加在那一栏末尾。
 */
export const addRow = (row: Partial<Row> & {text: string}, opts: {afterId?: string | null; side?: Side; pageId?: string} = {}): Row => {
    const page = opts.pageId ? doc.pages.find(p => p.id === opts.pageId) ?? currentPage() : currentPage();
    const full: Row = {id: newId(), kind: 'line', side: opts.side ?? 'l', ...row} as Row;
    const rows = page.rows.slice();
    let at = opts.afterId ? rows.findIndex(r => r.id === opts.afterId) : -1;
    if (at >= 0) {
        full.side = rows[at].side;
        rows.splice(at + 1, 0, full);
    } else {
        const varsAt = full.scope === 'project' ? rows.findIndex(r => r.vars) : -1;
        if (varsAt >= 0) {
            full.side = rows[varsAt].side;
            at = varsAt + 1;
            while (at < rows.length && rows[at].side === full.side &&
                !['title', 'gap', 'aim', 'hero'].includes(rows[at].kind)) at++;
            rows.splice(at, 0, full);
        } else {
            let last = -1;
            rows.forEach((r, i) => {
                if (r.side === full.side) last = i;
            });
            rows.splice(last + 1, 0, full);
        }
    }
    page.rows = rows;
    changed();
    return full;
};

export const addPage = (name: string): Page | null => {
    const custom = doc.pages.filter(p => !p.builtin).length;
    if (custom >= MAX_CUSTOM_PAGES) return null;
    const page: Page = {id: newId(), name, rows: [{id: newId(), kind: 'title', side: 'l', text: name, dot: DOTS.vars}], frameChart: true};
    doc.pages.push(page);
    doc.current = page.id;
    changed();
    return page;
};

export const renamePage = (id: string, name: string): void => {
    const page = doc.pages.find(p => p.id === id);
    if (page) {
        // 新建页时顶上那个小标题就是页名：还没改过的话跟着一起改
        const head = page.rows.find(r => r.kind === 'title');
        if (head && head.text === page.name) head.text = name.slice(0, 40);
        page.name = name.slice(0, 40);
        changed();
    }
};

/** 删一页（默认三页删不掉）。返回删掉的页和它原来排第几，撤销时原样放回。 */
export const removePage = (id: string): {page: Page; index: number} | null => {
    const index = doc.pages.findIndex(p => p.id === id);
    const page = doc.pages[index];
    if (!page || page.builtin) return null;
    doc.pages = doc.pages.filter(p => p.id !== id);
    if (doc.current === id) doc.current = doc.pages[Math.max(0, index - 1)].id;
    changed();
    return {page, index};
};

/** 把删掉的页放回原处（删页提示上的「撤销」）。 */
export const restorePage = (page: Page, index: number): void => {
    if (doc.pages.some(p => p.id === page.id)) return;
    doc.pages.splice(Math.min(index, doc.pages.length), 0, page);
    doc.current = page.id;
    changed();
};

/** 复制一页：行全部换新 id，作品的行照样是作品的。 */
export const duplicatePage = (id: string, name: string): Page | null => {
    const src = doc.pages.find(p => p.id === id);
    if (!src || doc.pages.filter(p => !p.builtin).length >= MAX_CUSTOM_PAGES) return null;
    const page: Page = {id: newId(), name, frameChart: src.frameChart, rows: src.rows.map(r => ({...r, id: newId()}))};
    doc.pages.splice(doc.pages.indexOf(src) + 1, 0, page);
    doc.current = page.id;
    changed();
    return page;
};

/** 页签拖动排序：把这一页挪到第 index 个。 */
export const movePage = (id: string, index: number): void => {
    const from = doc.pages.findIndex(p => p.id === id);
    if (from < 0) return;
    const [page] = doc.pages.splice(from, 1);
    doc.pages.splice(Math.max(0, Math.min(index, doc.pages.length)), 0, page);
    changed();
};

export const canAddPage = (): boolean => doc.pages.filter(p => !p.builtin).length < MAX_CUSTOM_PAGES;

export const setFrameChart = (on: boolean): void => {
    currentPage().frameChart = on;
    changed();
};

/** 一页（默认当前页）恢复成默认的样子（作品的行留着）。只对默认三页有效。 */
export const resetPage = (id?: string): void => {
    const page = (id && doc.pages.find(p => p.id === id)) || currentPage();
    const fresh = defaultPages().find(p => p.id === page.id);
    const projectRows = page.rows.filter(r => r.scope === 'project');
    if (fresh) {
        page.rows = fresh.rows;
        page.frameChart = fresh.frameChart;
        const part: ProjectPart = {v: 1, embed, rows: {[page.id]: projectRows.map(row => ({row, after: null}))}};
        const others = doc.pages.filter(p => p.id !== page.id);
        const saved = others.map(p => p.rows);
        merge(part);
        others.forEach((p, i) => {
            p.rows = saved[i];
        });
        changed();
    }
};
