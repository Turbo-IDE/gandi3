import {engine, targetById} from '@/vm/engine';
import {pushUndoBarrier} from '@/blocks/undoBarrier';
import {toast} from '@/ui/toast';
import {listAssetFolders} from '@/files/assets';
import {costumeKey, enginePath} from '@/vm/tree';
import type {Addr, Anchor, Any, Change, ChangeFilter, GandiObject, Item, Point, SetOptions, UndoResult} from './types';
import {t as i18nT} from '@/i18n';
import {stats} from './stats';

/**
 * 物体：一个被标记的造型文件夹。
 *
 * 引擎层的配置（碰撞体、光源、发射器、挂点）都挂在这一层，而不是角色或造型上：
 * 挂在角色上，克隆体全是一个样；挂在造型上，走路八帧要配八遍、碰撞体逐帧换会抖。
 * 一组造型共用一份配置，克隆体穿哪套造型就是哪个物体 —— 两个问题一起解掉。
 *
 * 存在 `target.extensionStorage['gandi3.engine']` 里：sb3 会把它随角色存档、随
 * 场景复制（键名带 `gandi3.` 前缀才不会被按扩展 id 过滤掉，见 scratch-vm sb3.js）。
 * 克隆体不拷这份数据 —— 一律回到本体（`sprite.clones[0]`）去读，所以改本体一处，
 * 所有克隆体立刻跟着变。
 *
 *   {
 *     v: 1,                                     // 存档格式版本
 *     marks: ['篝火', '演员//史莱姆'],          // 哪些文件夹是物体
 *     objects: {
 *       '篝火': {anchors: [...], data: {material: {...}, physics: {...}}, items: {light: [...]}},
 *       '':     {...}                           // 默认物体：没被标记盖住的造型
 *     },
 *     scene: {lighting: {...}}                  // 只有舞台那份有
 *   }
 *
 * 物体 id 就是文件夹路径（分隔符 `//`）；空串是默认物体。造型属于「盖住它的最长的那个标记」。
 *
 * 这个文件是唯一的写路径：所有改动都经这里记撤销、记版本、发通知。
 */

export const STORE_KEY = 'gandi3.engine';
const SCHEMA_VERSION = 1;

interface ObjectStore {
    anchors: Anchor[];
    data: Record<string, Record<string, unknown>>;
    /** 一列的那种节：{[ns]: [{id, name, …}]} */
    items?: Record<string, Item[]>;
}
interface SpriteStore {
    v?: number;
    marks: string[];
    objects: Record<string, ObjectStore>;
    /**
     * 单个造型自己的那一套（现在只用 items）。
     *
     * 键是**造型全名**（含文件夹，`演员//走//03`），和挂点按帧记位置用的是同一个身份。
     * 解析规则是**造型盖住组**：这一造型有 `items[ns]` 就用它、完全不看组那一份，
     * 没有才回落到组。空数组是有意义的 —— 「这一个造型明确不要这类挂件」，只有覆盖式
     * 表达得了，叠加式做不到。
     */
    costumes?: Record<string, ObjectStore>;
    /** 只有舞台那份有：场景级的设置（物理世界、环境光……），一个扩展一个命名空间。 */
    scene?: Record<string, Record<string, unknown>>;
}

/** 撤销栈里的快照和存档之间不能共享引用，进出都拷一份。 */
const clone = <T>(v: T): T => {
    if (v === undefined || v === null || typeof v !== 'object') {
        return v;
    }
    const sc = (globalThis as Any).structuredClone as (<U>(x: U) => U) | undefined;
    return sc ? sc(v) : (JSON.parse(JSON.stringify(v)) as T);
};

/* ---------- 版本号 ---------- */

/*
 * 每个地址（角色 | 物体 | 节）一个版本号，改一次加一；另有角色级和全局的。
 * 订阅者拿版本号当缓存键，比比数字就知道要不要重算，不用 JSON.stringify 整份数据。
 */
let globalVersion = 0;
const versions = new Map<string, number>();
const spriteVersions = new Map<string, number>();

/** 角色 id 的字符集里有 '|'（scratch 的 soup），键的分隔符用 \0。 */
const SEPK = '\u0000';
const vkey = (a: Pick<Addr, 'spriteId' | 'objectId' | 'ns'>): string => `${a.spriteId}${SEPK}${a.objectId}${SEPK}${a.ns}`;

const bump = (addr: Addr): number => {
    globalVersion++;
    versions.set(vkey(addr), globalVersion);
    spriteVersions.set(addr.spriteId, globalVersion);
    return globalVersion;
};

/** 整个角色的数据被外面换掉了（探针、存档载入）：这个角色名下的版本全部推到最新。 */
const bumpSprite = (spriteId: string): void => {
    globalVersion++;
    spriteVersions.set(spriteId, globalVersion);
    const prefix = `${spriteId}${SEPK}`;
    for (const k of versions.keys()) {
        if (k.startsWith(prefix)) {
            versions.set(k, globalVersion);
        }
    }
};

export const versionOf = (addr: Pick<Addr, 'spriteId' | 'objectId' | 'ns'>): number => versions.get(vkey(addr)) ?? 0;
export const storeVersion = (spriteId: string): number => spriteVersions.get(spriteId) ?? 0;
export const version = (): number => globalVersion;

/* ---------- 通知 ---------- */

type LegacyFn = (obj: GandiObject | null, ns?: string, ev?: 'select' | 'change', change?: Change) => void;
interface Sub {
    filter: ChangeFilter;
    fn: (c: Change) => void;
}

const legacyListeners = new Set<LegacyFn>();
const subs = new Set<Sub>();

const matches = (filter: ChangeFilter, c: Change): boolean => {
    if (!filter) {
        return true;
    }
    if (typeof filter === 'function') {
        return filter(c);
    }
    if (filter.kinds && !filter.kinds.includes(c.kind)) {
        return false;
    }
    if (c.kind !== 'change') {
        // 非数据变更只按 kinds 过滤；给了 spriteId 的，targets / select 也按角色过滤
        if (filter.spriteId !== undefined && 'spriteId' in c && c.spriteId !== null && c.spriteId !== filter.spriteId) {
            return false;
        }
        return true;
    }
    const a = c.addr;
    return (filter.spriteId === undefined || filter.spriteId === a.spriteId) &&
        (filter.objectId === undefined || filter.objectId === a.objectId) &&
        (filter.ns === undefined || filter.ns === a.ns) &&
        (filter.kind === undefined || filter.kind === a.kind) &&
        (filter.itemId === undefined || a.itemId === undefined || filter.itemId === a.itemId);
};

/** 老签名要的三个参数：物体（marks / 场景 / targets 时是 null）、节、事件种类。 */
const legacyArgs = (c: Change): [GandiObject | null, string | undefined, 'select' | 'change'] => {
    if (c.kind === 'change') {
        const a = c.addr;
        if (a.kind === 'marks' || a.kind === 'scene') {
            return [null, a.kind === 'scene' ? a.ns : undefined, 'change'];
        }
        return [objectById(a.spriteId, a.objectId), a.ns, 'change'];
    }
    if (c.kind === 'select') {
        return [objectById(c.spriteId, c.objectId), undefined, 'select'];
    }
    return [null, undefined, 'change'];
};

const dispatch = (c: Change): void => {
    stats.announces++;
    const args = legacyArgs(c);
    for (const fn of [...legacyListeners]) {
        fn(args[0], args[1], args[2], c);
    }
    for (const s of [...subs]) {
        if (matches(s.filter, c)) {
            s.fn(c);
        }
    }
};

/*
 * 批（一次拖动）打开期间的数据变更不立刻发：同一地址合并，攒到下一帧一起派发；
 * 收批、放弃批时同步 flush。这是事件触发的一帧合并，不是循环。
 */
const pending = new Map<string, Change>();
let pendingFrame = 0;

const flushAnnounces = (): void => {
    if (pendingFrame) {
        cancelAnimationFrame(pendingFrame);
        pendingFrame = 0;
    }
    if (pending.size === 0) {
        return;
    }
    const list = [...pending.values()];
    pending.clear();
    for (const c of list) {
        dispatch(c);
    }
};

const announce = (c: Change): void => {
    if (c.kind === 'change' && batch) {
        const a = c.addr;
        pending.set(`${vkey(a)}${SEPK}${a.kind}${SEPK}${a.itemId ?? ''}`, c);
        if (!pendingFrame) {
            pendingFrame = requestAnimationFrame(() => {
                pendingFrame = 0;
                flushAnnounces();
            });
        }
        return;
    }
    dispatch(c);
};

/** 老式订阅：什么都收，回调拿到 (物体, 节, 事件, 完整变更)。 */
export const onObjects = (fn: LegacyFn): (() => void) => {
    legacyListeners.add(fn);
    return () => {
        legacyListeners.delete(fn);
    };
};

/** 按地址订阅：只有匹配的变更才叫你。 */
export const onChange = (filter: ChangeFilter, fn: (c: Change) => void): (() => void) => {
    const s = {filter, fn};
    subs.add(s);
    return () => {
        subs.delete(s);
    };
};

/* ---------- 存取 ---------- */

const originalOf = (target: Any): Any => {
    if (!target) {
        return null;
    }
    if (target.isOriginal !== false) {
        return target;
    }
    return target.sprite?.clones?.[0] ?? target;
};

/** 在场的和休眠场景里的都找得到（编辑器改的可能是休眠场景的角色）。 */
const targetOf = (spriteId: string): Any => targetById(spriteId);

/**
 * 老存档或外面直接写进来的数据可能缺结构：第一次读到时补齐，之后各处放心直接取。
 * 只补结构不改语义；字段级的迁移（collidesWith 字符串 → 数组）由用到的那节自己做。
 */
const normalized = new WeakSet<object>();
const normalize = (s: SpriteStore): SpriteStore => {
    if (normalized.has(s)) {
        return s;
    }
    if (!Array.isArray(s.marks)) {
        s.marks = [];
    }
    if (!s.objects || typeof s.objects !== 'object') {
        s.objects = {};
    }
    for (const id of Object.keys(s.objects)) {
        const o = s.objects[id] as Partial<ObjectStore> | null;
        if (!o || typeof o !== 'object') {
            s.objects[id] = {anchors: [], data: {}, items: {}};
            continue;
        }
        if (!Array.isArray(o.anchors)) {
            o.anchors = [];
        }
        if (!o.data || typeof o.data !== 'object') {
            o.data = {};
        }
        if (!o.items || typeof o.items !== 'object') {
            o.items = {};
        }
    }
    if (s.scene !== undefined && (!s.scene || typeof s.scene !== 'object')) {
        delete s.scene;
    }
    if (s.v === undefined) {
        s.v = SCHEMA_VERSION;
    }
    normalized.add(s);
    return s;
};

/** 读路径不给 target 写任何东西；只有 create 才建。 */
const storeOf = (target: Any, create: boolean): SpriteStore | null => {
    const t = originalOf(target);
    if (!t) {
        return null;
    }
    const s = t.extensionStorage?.[STORE_KEY] as SpriteStore | undefined;
    if (s) {
        return normalize(s);
    }
    if (!create) {
        return null;
    }
    if (!t.extensionStorage) {
        t.extensionStorage = {};
    }
    const fresh: SpriteStore = {v: SCHEMA_VERSION, marks: [], objects: {}};
    t.extensionStorage[STORE_KEY] = fresh;
    return normalize(fresh);
};

/*
 * 「给单个造型配」和「给一组（物体）配」共用同一套写路径。
 *
 * 办法是把作用域编进 objectId：普通的 id 就是文件夹名，造型那一层前面加一个 NUL
 * 前缀。这样撤销、版本号、按地址订阅、缓存一行都不用改 —— 它们只认 objectId 是个
 * 字符串。前缀只活在内存里的地址上，写进存档的是 `costumes[造型全名]`，文件里看
 * 不到它；NUL 也不可能出现在用户起的名字里。
 */
const COSTUME_SCOPE = '\u0000costume:';

/** 「这个造型自己那一套」的作用域 id。 */
export const costumeScope = (costumeName: string): string => COSTUME_SCOPE + costumeName;
export const isCostumeScope = (objectId: string): boolean => objectId.startsWith(COSTUME_SCOPE);
/** 作用域 id → 造型全名；不是造型作用域就返回 null。 */
export const costumeOfScope = (objectId: string): string | null =>
    (objectId.startsWith(COSTUME_SCOPE) ? objectId.slice(COSTUME_SCOPE.length) : null);

const rowOf = (s: SpriteStore, id: string): ObjectStore => {
    const costume = costumeOfScope(id);
    if (costume !== null) {
        if (!s.costumes) {
            s.costumes = {};
        }
        if (!s.costumes[costume]) {
            s.costumes[costume] = {anchors: [], data: {}, items: {}};
        }
        const row = s.costumes[costume];
        if (!row.items) {
            row.items = {};
        }
        // 老存档里造型那一行只有 items：「一份」的那种节现在也能按造型单独改，补上
        if (!row.data) {
            row.data = {};
        }
        return row;
    }
    if (!s.objects[id]) {
        s.objects[id] = {anchors: [], data: {}, items: {}};
    }
    const o = s.objects[id];
    if (!o.items) {
        o.items = {};
    }
    return o;
};

/** 只读地看一行，没有就返回 null（不像 rowOf 那样顺手建出来）。 */
const peekRow = (s: SpriteStore | null, id: string): ObjectStore | null => {
    if (!s) {
        return null;
    }
    const costume = costumeOfScope(id);
    return (costume !== null ? s.costumes?.[costume] : s.objects[id]) ?? null;
};

/** 造型文件夹的分隔符和资源库一致：`a//b//名字` 里的文件夹是 `a//b`。 */
const SEP = '//';
const costumeFolder = (name: string): string => {
    const at = name.lastIndexOf(SEP);
    return at > 0 ? name.slice(0, at) : '';
};

/**
 * 这张造型的**上级链**，从外往里：`'' → 'a' → 'a//b'`。
 *
 * 一列的那些（碰撞体、光源、发射器）沿这条链一路相加：根目录配一次身体框，子文件夹里
 * 再补几件，两边都算数。以前只认「最近的那个物体文件夹」，一把子文件夹设为物体，里面的
 * 造型就突然什么都没有了 —— 那不是作者的意思。
 */
const folderChain = (costumeName: string): string[] => {
    const folder = costumeFolder(costumeName);
    const out = [''];
    if (!folder) {
        return out;
    }
    const parts = folder.split(SEP);
    let at = '';
    for (const part of parts) {
        at = at ? `${at}${SEP}${part}` : part;
        out.push(at);
    }
    return out;
};

/** 造型归哪个物体：盖住它的最长标记；没有就是默认物体 ''。一份的那种节（刚体、材质）按它归属。 */
const objectIdOfCostume = (marks: readonly string[], costumeName: string): string => {
    const folder = costumeFolder(costumeName);
    let best = '';
    for (const m of marks) {
        if ((folder === m || folder.startsWith(`${m}${SEP}`)) && m.length > best.length) {
            best = m;
        }
    }
    return best;
};

/** 没存档时的空标记：用同一个常量，缓存键才比得上。 */
const NO_MARKS: string[] = [];

/*
 * 引擎存档里造型的键是「全名」（文件夹各级用 // 连上名字）。VM 里 name 是纯名字、文件夹在 folder 字段，
 * 这里现算出同一个串，存档格式不用改。
 */
const costumesOf = (target: Any): string[] =>
    ((target?.sprite?.costumes ?? []) as Array<{name: string; folder?: string}>).map(costumeKey);

/*
 * 「代」：造型名单、正在编辑的角色这些 VM 那边的事变了就加一。
 * 造型改名不换数组引用，光比引用看不出来；靠 targetsUpdate 的签名比较来推这个数。
 */
let gen = 0;

/* ---------- 撤销 ---------- */

/**
 * 引擎层自己的一条撤销栈。
 *
 * 编辑器里没有跨面板的撤销（场景那些走的是 undoBarrier：不进栈、只挡住积木的
 * 撤销别跨过去）。这里照办：每次写记一条能撤回去的，再往积木那边压一道屏障；
 * 装配编辑器和检查器聚焦时 Ctrl+Z 走这条。
 *
 * 一条记录是纯数据：地址 + 改前改后的快照，不持有 target 或闭包。执行时按 spriteId
 * 现取角色，角色没了就跳过 —— 删角色、换作品都不会让栈里留着活引用。
 */
interface Edit {
    label: string;
    addr: Addr;
    /** 改前 / 改后的快照；undefined 表示「没有这一项」。 */
    before: unknown;
    after: unknown;
    /**
     * 同一个键的连续几步合成一条：拖一盏灯六十步是一次「挪灯」，不是六十次。
     * 合并时留最早的 before、换成最后的 after。
     */
    key?: string;
}
interface Entry {
    label: string;
    at: number;
    edits: Edit[];
    key?: string;
    /** 开批时记下的选中态，撤销后编辑器据此恢复。 */
    sel?: Any;
}
const past: Entry[] = [];
const future: Entry[] = [];
const LIMIT = 200;
/** 没在拖的时候，同一个键 300ms 内的连续改动也合成一条（滑块、数字框按住不放）。 */
const MERGE_MS = 300;

/** 把一个地址写成某个值（快照进来先拷一份）。角色不在了返回 false。 */
const writeAddr = (addr: Addr, value: unknown): boolean => {
    const target = targetOf(addr.spriteId);
    if (!target) {
        return false;
    }
    const s = storeOf(target, true) as SpriteStore;
    const v = clone(value);
    switch (addr.kind) {
    case 'marks':
        s.marks = (v as string[] | undefined) ?? [];
        break;
    case 'scene':
        if (!s.scene) {
            s.scene = {};
        }
        if (v === undefined) {
            delete s.scene[addr.ns];
        } else {
            s.scene[addr.ns] = v as Record<string, unknown>;
        }
        break;
    case 'data': {
        const row = rowOf(s, addr.objectId);
        if (v === undefined) {
            delete row.data[addr.ns];
        } else {
            row.data[addr.ns] = v as Record<string, unknown>;
        }
        break;
    }
    case 'anchors':
        rowOf(s, addr.objectId).anchors = (v as Anchor[] | undefined) ?? [];
        break;
    case 'items': {
        const row = rowOf(s, addr.objectId);
        const items = row.items as Record<string, Item[]>;
        if (addr.itemId === undefined) {
            // undefined 不是空数组：空数组是「这个造型明确不要」，undefined 是「这一层没有，跟着组走」
            if (v === undefined) {
                delete items[addr.ns];
            } else {
                items[addr.ns] = v as Item[];
            }
            break;
        }
        const list = items[addr.ns] ?? [];
        const i = list.findIndex(it => it.id === addr.itemId);
        const next = [...list];
        if (v === undefined) {
            if (i >= 0) {
                next.splice(i, 1);
            }
        } else if (i >= 0) {
            next[i] = v as Item;
        } else {
            next.push(v as Item);
        }
        items[addr.ns] = next;
        break;
    }
    default:
        return false;
    }
    return true;
};

const applyEdit = (edit: Edit, dir: 'undo' | 'redo'): void => {
    if (!writeAddr(edit.addr, dir === 'undo' ? edit.before : edit.after)) {
        toast.warn(i18nT('角色已不存在，跳过该步骤'));
        return;
    }
    const v = bump(edit.addr);
    announce({kind: 'change', addr: edit.addr, version: v});
};

/**
 * 一次拖动 = 一条撤销。
 *
 * 画布上按下时开一批，抬起时收批：中间每一步照常写数据，通知合并到下一帧，不各自
 * 进撤销栈、不发 projectChanged；收批时把这一批按键合并后压成一条。批里什么都没
 * 改就什么都不压。放弃（pointercancel）就按 before 倒着还原，不进栈。
 */
let batch: {label: string; edits: Edit[]; sel?: Any} | null = null;

export const beginBatch = (label: string, opts?: {sel?: Any}): void => {
    if (batch) {
        endBatch();
    }
    batch = {label, edits: [], sel: opts?.sel};
};

export const endBatch = (): void => {
    const b = batch;
    batch = null;
    flushAnnounces();
    if (!b || b.edits.length === 0) {
        return;
    }
    const label = b.edits.length === 1 ? b.edits[0].label : b.label;
    stats.batches++;
    commit({label, at: Date.now(), edits: b.edits, sel: b.sel});
};

/** 放弃这一批：改过的按 before 倒着还原，不进栈。 */
export const cancelBatch = (): void => {
    const b = batch;
    if (!b) {
        return;
    }
    // 还原时批还开着：每一步的通知照样按地址合并，最后只 flush 一轮
    for (let i = b.edits.length - 1; i >= 0; i--) {
        applyEdit(b.edits[i], 'undo');
    }
    batch = null;
    flushAnnounces();
};

/** 把一段代码里的全部改动合成一条撤销。 */
export const transaction = (label: string, fn: () => void): void => {
    beginBatch(label);
    try {
        fn();
    } finally {
        endBatch();
    }
};

export const undoLabel = (): string | null => past[past.length - 1]?.label ?? null;
export const redoLabel = (): string | null => future[future.length - 1]?.label ?? null;
export const undoDepth = (): number => past.length;
export const redoDepth = (): number => future.length;
/** 给探针看栈里有什么（只读快照）。 */
export const history = (): Array<{label: string; key?: string; at: number; edits: number}> =>
    past.map(e => ({label: e.label, key: e.key, at: e.at, edits: e.edits.length}));

const afterUndoRedo = (e: Entry, by: 'undo' | 'redo'): UndoResult => {
    engine.vm?.runtime?.emitProjectChanged?.();
    const addr = e.edits[0]?.addr ?? null;
    // 标记 / 场景的记录没有「选中哪一件」可言，不发 select
    if (addr && addr.kind !== 'marks' && addr.kind !== 'scene') {
        announce({kind: 'select', spriteId: addr.spriteId, objectId: addr.objectId, costume: null, sel: e.sel, label: e.label, by});
    }
    return {label: e.label, addr, sel: e.sel};
};

export const undoEngine = (): UndoResult | null => {
    if (batch) {
        endBatch();
    }
    const e = past.pop();
    if (!e) {
        return null;
    }
    for (let i = e.edits.length - 1; i >= 0; i--) {
        applyEdit(e.edits[i], 'undo');
    }
    future.push(e);
    return afterUndoRedo(e, 'undo');
};

export const redoEngine = (): UndoResult | null => {
    if (batch) {
        endBatch();
    }
    const e = future.pop();
    if (!e) {
        return null;
    }
    for (const edit of e.edits) {
        applyEdit(edit, 'redo');
    }
    past.push(e);
    return afterUndoRedo(e, 'redo');
};

const commit = (entry: Entry): void => {
    past.push(entry);
    if (past.length > LIMIT) {
        past.shift();
    }
    future.length = 0;
    stats.records++;
    pushUndoBarrier(entry.label);
    engine.vm?.runtime?.emitProjectChanged?.();
};

const sameList = (a: Addr, b: Addr): boolean =>
    a.spriteId === b.spriteId && a.objectId === b.objectId && a.kind === b.kind && a.ns === b.ns;

/** 一次写完之后记一条：在批里就攒着，不在批里看能不能并进栈顶，否则压一条新的。 */
const record = (edit: Edit): void => {
    stats.writes++;
    const now = Date.now();
    if (batch) {
        const i = edit.key ? batch.edits.findIndex(e => e.key === edit.key) : -1;
        if (i >= 0) {
            // 中间若有对同一列的整列改动（加 / 删一件），顺序不能换，这一步只能另记
            const blocked = edit.addr.kind === 'items' &&
                batch.edits.slice(i + 1).some(e => sameList(e.addr, edit.addr) && e.addr.itemId === undefined);
            if (!blocked) {
                batch.edits[i].after = edit.after;
                batch.edits[i].label = edit.label;
                return;
            }
        }
        batch.edits.push(edit);
        return;
    }
    const top = past[past.length - 1];
    if (edit.key && top && top.key === edit.key && top.edits.length === 1 && future.length === 0 && now - top.at <= MERGE_MS) {
        top.edits[0].after = edit.after;
        top.edits[0].label = edit.label;
        top.label = edit.label;
        top.at = now;
        engine.vm?.runtime?.emitProjectChanged?.();
        return;
    }
    commit({label: edit.label, at: now, edits: [edit], key: edit.key});
};

/** 写路径共用的一段：先写、再记、再通知。before / after 进栈前各拷一份。 */
const write = (addr: Addr, before: unknown, after: unknown, label: string, key?: string): void => {
    writeAddr(addr, after);
    record({label, addr, before: clone(before), after: clone(after), key});
    const v = bump(addr);
    announce({kind: 'change', addr, version: v});
};

/* ---------- 物体对象 ---------- */

/*
 * 同一个 (角色, 物体) 永远是同一个对象：React 的 memo 才有意义，订阅者比引用就够。
 * costumes 按 (造型数组引用, 长度, 标记数组引用, 代) 缓存，输入不变返回同一个数组。
 *
 * 对象里不捏死 target：场景卸载再装回来，同一个 id 是一个新的 target 对象，旧的那份
 * extensionStorage 已经过期。每次拿着活的 target 命中缓存就把引用换成新的。
 */
const objCache = new Map<string, {obj: GandiObject; ref: {t: Any}}>();
const okey = (spriteId: string, id: string): string => `${spriteId}\0${id}`;

const makeObject = (target: Any, id: string): GandiObject => {
    const t = originalOf(target);
    const spriteId = t.id as string;
    const k = okey(spriteId, id);
    const hit = objCache.get(k);
    if (hit) {
        hit.ref.t = t;
        return hit.obj;
    }
    const ref = {t};
    const own = costumeOfScope(id);
    const name = own !== null
        ? (own.split(SEP).pop() as string)
        : (id === '' ? i18nT('默认') : (id.split(SEP).pop() as string));
    let cc: {ref: unknown; len: number; marks: unknown; gen: number; list: string[]} | null = null;
    /*
     * 造型自己那一套只盖住「一列」的那些（灯、发射器、碰撞体）。
     *
     * 一份的那种节（材质、刚体）和挂点仍然是整个物体的：一张造型自己有一套碰撞体，
     * 不代表它的质量和摩擦也要另算，挂点更是整套动作共用的。所以这两样读写都落回
     * 这张造型所属的那个物体。
     */
    const baseId = (): string => {
        if (own === null) {
            return id;
        }
        const s = storeOf(ref.t, false);
        return objectIdOfCostume(s?.marks ?? NO_MARKS, own);
    };
    const self: GandiObject = {
        id,
        name,
        spriteId,
        get costumes() {
            // 绑在单张造型上时，「这个物体的造型」就是它自己那一张
            if (own !== null) {
                return [own];
            }
            const s = storeOf(ref.t, false);
            const marks = s?.marks ?? NO_MARKS;
            const arr = ref.t?.sprite?.costumes ?? null;
            const len = arr?.length ?? 0;
            if (cc && cc.ref === arr && cc.len === len && cc.marks === marks && cc.gen === gen) {
                return cc.list;
            }
            const list = costumesOf(ref.t).filter(c => objectIdOfCostume(marks, c) === id);
            cc = {ref: arr, len, marks, gen, list};
            return list;
        },
        get anchors() {
            return peekRow(storeOf(ref.t, false), baseId())?.anchors ?? [];
        },
        data: <T = Any>(ns: string): T => {
            const raw = peekRow(storeOf(ref.t, false), baseId())?.data?.[ns];
            return {...(raw ?? {})} as T;
        },
        set: (ns, patch, opts) => setData(ref.t, baseId(), ns, patch, opts),
        items: ns => (peekRow(storeOf(ref.t, false), id)?.items?.[ns] ?? []).map(it => ({...it})),
        addItem: (ns, patch, base) => addItem(ref.t, id, ns, patch ?? {}, base),
        setItem: (ns, itemId, patch, opts) => setItem(ref.t, id, ns, itemId, patch, opts),
        removeItem: (ns, itemId) => removeItem(ref.t, id, ns, itemId),
        anchor: (aid, costume) => anchorAt(self, aid, costume ?? currentCostumeName(ref.t))
    };
    objCache.set(k, {obj: self, ref});
    return self;
};

/* ---------- 一列挂件 ---------- */

const listOf = (target: Any, id: string, ns: string): Item[] =>
    peekRow(storeOf(target, false), id)?.items?.[ns] ?? [];

/**
 * 这一帧实际生效的那一列：**上级各层的 ＋ 这一张自己加的**，一路相加。
 *
 * 从根目录起，沿造型所在的文件夹链每一级各取一份，最后加上这张造型自己加的几件 ——
 * 根目录配身体框、子文件夹补武器、攻击那一帧再加个拳头，三样都算数，谁也不顶掉谁。
 * 顺序从外往里、组在前造型在后，也就是画的先后。运行期（fx-core / scratch-vm）按同一条
 * 规则读，两边必须一致。
 */
export const resolveItems = (target: Any, ns: string, costumeName?: string): {
    items: readonly Item[];
    /** 来自物体那一层的（整套造型共用）。 */
    fromObject: readonly Item[];
    /** 这一张造型自己加的。 */
    fromCostume: readonly Item[];
} => {
    const t = originalOf(target);
    const s = storeOf(t, false);
    const name = costumeName ?? currentCostumeName(t);
    const fromObject: Item[] = [];
    for (const folder of folderChain(name)) {
        for (const it of s?.objects[folder]?.items?.[ns] ?? []) {
            fromObject.push({...it});
        }
    }
    const own = s?.costumes?.[name]?.items?.[ns];
    const fromCostume = Array.isArray(own) ? own.map(it => ({...it})) : [];
    return {items: [...fromObject, ...fromCostume], fromObject, fromCostume};
};

/** 这一张造型自己加了几件。 */
export const ownCount = (target: Any, ns: string, costumeName?: string): number => {
    const t = originalOf(target);
    const name = costumeName ?? currentCostumeName(t);
    const own = storeOf(t, false)?.costumes?.[name]?.items?.[ns];
    return Array.isArray(own) ? own.length : 0;
};

/**
 * 这一件存在哪一行：文件夹路径（`''` 是根目录）或造型作用域 id。找不到给 null。
 *
 * 沿链相加之后「共用」不止一层，写回去必须知道**具体是哪一级**，不能只知道「不是造型层」。
 */
export const rowOfItem = (target: Any, ns: string, itemId: string, costumeName?: string): string | null => {
    const t = originalOf(target);
    const s = storeOf(t, false);
    const name = costumeName ?? currentCostumeName(t);
    const own = s?.costumes?.[name]?.items?.[ns];
    if (Array.isArray(own) && own.some(it => it.id === itemId)) {
        return costumeScope(name);
    }
    // 从里往外找：同一个 id 只会在一处，先找近的省几次扫
    for (const folder of [...folderChain(name)].reverse()) {
        if ((s?.objects[folder]?.items?.[ns] ?? []).some(it => it.id === itemId)) {
            return folder;
        }
    }
    return null;
};

/** 这一件在哪一层：'costume' 是这一张自己加的，'object' 是上级某一级共用的。找不到给 null。 */
export const layerOfItem = (target: Any, ns: string, itemId: string, costumeName?: string):
'costume' | 'object' | null => {
    const row = rowOfItem(target, ns, itemId, costumeName);
    return row === null ? null : (isCostumeScope(row) ? 'costume' : 'object');
};

/**
 * 一件实际所在的那个对象（某一级文件夹，或这张造型自己那一层），找不到就给 `fallback`。
 *
 * 两层合起来列出来的件，写回时要写到这里。以前一律写物体那一层：只属于这张造型的
 * 碰撞体，在画布上拖、按方向键挪，都写了个空，看上去就是「拖不动」。
 */
export const ownerOfItem = (
    spriteId: string, ns: string, itemId: string, costumeName: string, fallback: GandiObject
): GandiObject => {
    const target = targetOf(spriteId);
    const row = target ? rowOfItem(target, ns, itemId, costumeName || undefined) : null;
    return row === null || row === fallback.id ? fallback : (objectById(spriteId, row) ?? fallback);
};

/**
 * 存档里那一列的**原件**，不拷贝。
 *
 * 给缓存当身份用：每次写都是整件换新对象（`setItem` 出来的是 `{...before, ...patch}`），
 * 所以没改过的那些件引用不变，拿它当键就能只重算动过的那一件。**拿到的不要改**，
 * 要改走 `setItem`。
 */
export const peekItems = (target: Any | string, objectId: string, ns: string): readonly Item[] =>
    peekRow(storeOf(targetOrId(target), false), objectId)?.items?.[ns] ?? EMPTY_ITEMS;

const EMPTY_ITEMS: readonly Item[] = Object.freeze([]);

/*
 * 几层拼在一起的那份，按每一段的引用记一下。
 *
 * 每次都 flat() 会得到一个新数组，上下文缓存就永远不命中 —— 拼接结果也要引用稳定。
 */
const joined = new WeakMap<object, {parts: Array<readonly Item[]>; out: readonly Item[]}>();

/**
 * 这一张造型上**实际生效**的那一列（组的 ＋ 这一张自己加的），不拷贝。
 *
 * 和 `peekItems` 一样是给缓存当身份用的：没改过的那几件引用不变。**拿到的不要改**。
 */
export const peekResolved = (
    target: Any | string, objectId: string, ns: string, costumeName?: string
): readonly Item[] => {
    const s = storeOf(targetOrId(target), false);
    const name = costumeName ?? '';
    // 上级各层 + 这一张自己加的，顺序从外往里
    const parts: Array<readonly Item[]> = [];
    if (name) {
        for (const folder of folderChain(name)) {
            const list = s?.objects[folder]?.items?.[ns];
            if (list && list.length) {
                parts.push(list);
            }
        }
        const own = s?.costumes?.[name]?.items?.[ns];
        if (Array.isArray(own) && own.length) {
            parts.push(own);
        }
    } else {
        const list = peekRow(s, objectId)?.items?.[ns];
        if (list && list.length) {
            parts.push(list);
        }
    }
    if (parts.length === 0) {
        return EMPTY_ITEMS;
    }
    if (parts.length === 1) {
        return parts[0];
    }
    // 拼接结果也要引用稳定（上下文缓存拿它当身份），按第一段记一下
    const key = parts[0];
    const had = joined.get(key);
    if (had && had.parts.length === parts.length && had.parts.every((x, i) => x === parts[i])) {
        return had.out;
    }
    const out = Object.freeze(parts.flat());
    joined.set(key, {parts, out});
    return out;
};

/** 清掉这一张造型自己加的那几件（组那份不动）。 */
export const clearOwnItems = (target: Any, ns: string, costumeName?: string): void => {
    const t = originalOf(target);
    const name = costumeName ?? currentCostumeName(t);
    const had = storeOf(t, false)?.costumes?.[name]?.items?.[ns];
    if (!Array.isArray(had) || had.length === 0) {
        return;
    }
    const spriteId = originalOf(t).id as string;
    write(itemsAddr(spriteId, costumeScope(name), ns), had, undefined, i18nT('清除当前造型新增的内容'));
};

/**
 * 把一件挪到另一层：整套共用 ⇄ 只属于这一张造型。
 *
 * 位置、大小这些一起搬过去，id 不变（选中、撤销都跟着它走）。
 */
export const moveItemToLayer = (
    target: Any, ns: string, itemId: string, to: 'object' | 'costume', costumeName?: string
): void => {
    const t = originalOf(target);
    const s = storeOf(t, false);
    const name = costumeName ?? currentCostumeName(t);
    const fromId = rowOfItem(t, ns, itemId, name);
    if (!s || fromId === null) {
        return;
    }
    const at = isCostumeScope(fromId) ? 'costume' : 'object';
    if (at === to) {
        return;
    }
    // 搬去「共用」时落在这张造型所属的那个物体那一级（作者眼里的「这一组」）
    const toId = to === 'costume' ? costumeScope(name) : objectIdOfCostume(s.marks ?? [], name);
    const fromList = listOf(t, fromId, ns);
    const it = fromList.find(x => x.id === itemId);
    if (!it) {
        return;
    }
    const toList = listOf(t, toId, ns);
    const label = to === 'costume' ? i18nT('设为仅属于当前造型') : i18nT('设为整套造型共用');
    transaction(label, () => {
        write(itemsAddr(originalOf(t).id as string, fromId, ns), fromList, fromList.filter(x => x.id !== itemId), label);
        write(itemsAddr(originalOf(t).id as string, toId, ns), toList, [...toList, {...it}], label);
    });
};

/**
 * 这个角色名下已经用掉的件 id（两层都算）。
 *
 * 一列的那些分两层（物体 ＋ 单张造型），显示时相加，所以「这一件属于哪一层」只能靠 id 问 ——
 * 两层撞了 id，`layerOfItem` / `ownerOf` 的答案就不唯一，改一件会写到另一件头上。
 * 随机撞的概率可以忽略，但复制粘贴、导入、将来的新路径都可能把同一个 id 带到两层，
 * 所以发号的时候就把整份存档扫一遍。
 */
const takenIds = (s: SpriteStore | null): Set<string> => {
    const out = new Set<string>();
    if (!s) {
        return out;
    }
    const eat = (row?: ObjectStore): void => {
        for (const list of Object.values(row?.items ?? {})) {
            for (const it of list) {
                out.add(it.id);
            }
        }
        for (const a of row?.anchors ?? []) {
            out.add(a.id);
        }
    };
    for (const row of Object.values(s.objects ?? {})) {
        eat(row);
    }
    for (const row of Object.values(s.costumes ?? {})) {
        eat(row);
    }
    return out;
};

const newItemId = (target?: Any): string => {
    const taken = target ? takenIds(storeOf(originalOf(target), false)) : null;
    for (let i = 0; i < 50; i++) {
        const id = Math.random().toString(36).slice(2, 9);
        if (!taken || !taken.has(id)) {
            return id;
        }
    }
    // 五十次都撞（几乎不可能）：退到一个一定不重的
    return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
};

/** 同一个角色里有没有重复的件 id（两层一起算）。给探针和自检用。 */
export const duplicateIds = (target: Any): string[] => {
    const s = storeOf(originalOf(target), false);
    const seen = new Set<string>();
    const dup = new Set<string>();
    const eat = (row?: ObjectStore): void => {
        for (const list of Object.values(row?.items ?? {})) {
            for (const it of list) {
                if (seen.has(it.id)) {
                    dup.add(it.id);
                }
                seen.add(it.id);
            }
        }
    };
    for (const row of Object.values(s?.objects ?? {})) {
        eat(row);
    }
    for (const row of Object.values(s?.costumes ?? {})) {
        eat(row);
    }
    return [...dup];
};

/** 起个不重的名字：灯 1、灯 2…… */
const freshName = (list: readonly Item[], base: string): string => {
    let n = list.length + 1;
    while (list.some(it => it.name === `${base} ${n}`)) {
        n++;
    }
    return `${base} ${n}`;
};

const itemsAddr = (spriteId: string, objectId: string, ns: string, itemId?: string): Addr =>
    (itemId === undefined ? {spriteId, objectId, ns, kind: 'items'} : {spriteId, objectId, ns, kind: 'items', itemId});

const addItem = (target: Any, id: string, ns: string, patch: Record<string, unknown>, base?: string): Item => {
    const spriteId = originalOf(target).id as string;
    const before = listOf(target, id, ns);
    const item: Item = {...patch, id: newItemId(target), name: String(patch.name || freshName(before, base ?? i18nT('挂件')))};
    const after = [...before, item];
    write(itemsAddr(spriteId, id, ns), before, after, i18nT('安装「{name}」', {name: item.name}));
    return {...item};
};

const setItem = (target: Any, id: string, ns: string, itemId: string, patch: Record<string, unknown>, opts?: SetOptions): void => {
    const spriteId = originalOf(target).id as string;
    const before = listOf(target, id, ns).find(it => it.id === itemId);
    if (!before) {
        return;
    }
    const after: Item = {...before, ...patch, id: itemId};
    write(
        itemsAddr(spriteId, id, ns, itemId),
        before,
        after,
        opts?.label ?? i18nT('修改「{name}」', {name: String(after.name ?? '')}),
        opts?.key ?? `item:${spriteId}:${id}:${ns}:${itemId}`
    );
};

const removeItem = (target: Any, id: string, ns: string, itemId: string): void => {
    const spriteId = originalOf(target).id as string;
    const before = listOf(target, id, ns);
    const gone = before.find(it => it.id === itemId);
    if (!gone) {
        return;
    }
    const after = before.filter(it => it.id !== itemId);
    write(itemsAddr(spriteId, id, ns), before, after, i18nT('删除「{name}」', {name: gone.name}));
};

const currentCostumeName = (target: Any): string => {
    const t = originalOf(target);
    const list = costumesOf(t);
    return list[t?.currentCostume ?? 0] ?? list[0] ?? '';
};

/** 挂点在某一帧的位置。逐帧模式下没存过的帧继承前一帧；都没有就 (0,0)。 */
export const anchorAt = (obj: GandiObject, anchorId: string, costume: string): Point | null => {
    const a = obj.anchors.find(x => x.id === anchorId);
    if (!a) {
        return null;
    }
    if (a.mode === 'center') {
        return {x: 0, y: 0};
    }
    if (a.mode === 'fixed') {
        return a.at ? {...a.at} : {x: 0, y: 0};
    }
    const frames = a.frames ?? {};
    if (frames[costume]) {
        return {...frames[costume]};
    }
    const order = obj.costumes;
    const i = order.indexOf(costume);
    for (let k = i - 1; k >= 0; k--) {
        if (frames[order[k]]) {
            return {...frames[order[k]]};
        }
    }
    const first = Object.values(frames)[0];
    return first ? {...first} : (a.at ? {...a.at} : {x: 0, y: 0});
};

const setData = (target: Any, id: string, ns: string, patch: Record<string, unknown>, opts?: SetOptions): void => {
    const spriteId = originalOf(target).id as string;
    const before = storeOf(target, false)?.objects[id]?.data[ns];
    const after = {...(before ?? {}), ...patch};
    const obj = makeObject(target, id);
    write(
        {spriteId, objectId: id, ns, kind: 'data'},
        before,
        after,
        opts?.label ?? i18nT('修改「{name}」的{ns}', {name: obj.name, ns}),
        opts?.key ?? `data:${spriteId}:${id}:${ns}`
    );
};

/* ---------- 一份的那种节：逐层覆盖 ---------- */

/** 盖住这个文件夹的最长标记（它所属的物体）；没有就是默认物体 ''。 */
const objectIdOfFolder = (marks: readonly string[], folder: string): string => {
    let best = '';
    for (const m of marks) {
        if ((folder === m || folder.startsWith(`${m}${SEP}`)) && m.length > best.length) {
            best = m;
        }
    }
    return best;
};

/**
 * 「一份」的那种节（刚体）沿哪几层叠，从外往里：**所属物体 → 它底下各级文件夹 → 这张造型**。
 *
 * 里面一层只写它改过的那几项，没写的跟着外面一层 —— 冰面那张造型只改摩擦，别的照旧跟着
 * 整个角色。物体是一个独立的单位，叠到它为止、不再往上（标成物体的文件夹不跟着根目录走，
 * 这和它一直以来的读法一样）。
 *
 * `scopeId` 是文件夹路径（`''` 是根目录）或造型作用域 id（`costumeScope(全名)`）。运行期
 * （fx-core 的 objectDataOf）按同一条规则读，两边必须一致。
 */
export const dataLayers = (target: Any, scopeId: string): string[] => {
    const s = storeOf(originalOf(target), false);
    const own = costumeOfScope(scopeId);
    const folder = own === null ? scopeId : costumeFolder(own);
    const base = objectIdOfFolder(s?.marks ?? NO_MARKS, folder);
    const out: string[] = [];
    let at = '';
    if (base === '') {
        out.push('');
    }
    for (const part of folder ? folder.split(SEP) : []) {
        at = at ? `${at}${SEP}${part}` : part;
        if (at === base || (out.length > 0)) {
            out.push(at);
        }
    }
    if (own !== null) {
        out.push(scopeId);
    }
    return out;
};

/** 某一层自己写了什么（不含默认值、不含别的层）。 */
export const layerData = (target: Any, layerId: string, ns: string): Record<string, unknown> =>
    ({...(peekRow(storeOf(originalOf(target), false), layerId)?.data?.[ns] ?? {})});

/**
 * 叠出来的那一份（不含默认值），以及每一项是哪一层给的。
 * `from[key]` 不在就是没有任何一层写过它，用的是默认值。
 */
export const resolveData = (target: Any, ns: string, scopeId: string): {
    data: Record<string, unknown>;
    from: Record<string, string>;
    layers: string[];
} => {
    const s = storeOf(originalOf(target), false);
    const layers = dataLayers(target, scopeId);
    const data: Record<string, unknown> = {};
    const from: Record<string, string> = {};
    for (const id of layers) {
        const one = peekRow(s, id)?.data?.[ns];
        if (!one) {
            continue;
        }
        for (const key of Object.keys(one)) {
            data[key] = one[key];
            from[key] = id;
        }
    }
    return {data, from, layers};
};

/** 往某一层写几项。 */
export const setLayerData = (
    target: Any, layerId: string, ns: string, patch: Record<string, unknown>, opts?: SetOptions
): void => {
    const t = originalOf(target);
    const spriteId = t.id as string;
    const before = peekRow(storeOf(t, false), layerId)?.data?.[ns];
    write(
        {spriteId, objectId: layerId, ns, kind: 'data'},
        before,
        {...(before ?? {}), ...patch},
        opts?.label ?? i18nT('修改「{name}」的{ns}', {name: makeObject(t, layerId).name, ns}),
        opts?.key ?? `data:${spriteId}:${layerId}:${ns}`
    );
};

/** 把某一层的几项拿掉：这几项改回跟着外面一层。一项都不剩就连这一节一起拿掉。 */
export const clearLayerData = (
    target: Any, layerId: string, ns: string, keys: readonly string[], opts?: SetOptions
): void => {
    const t = originalOf(target);
    const spriteId = t.id as string;
    const before = peekRow(storeOf(t, false), layerId)?.data?.[ns];
    if (!before || !keys.some(k => k in before)) {
        return;
    }
    const after: Record<string, unknown> = {...before};
    for (const k of keys) {
        delete after[k];
    }
    write(
        {spriteId, objectId: layerId, ns, kind: 'data'},
        before,
        Object.keys(after).length ? after : undefined,
        opts?.label ?? i18nT('修改「{name}」的{ns}', {name: makeObject(t, layerId).name, ns})
    );
};

/* ---------- 挂点 ---------- */

export const setAnchors =(obj: GandiObject, next: Anchor[], label = i18nT('修改挂点')): void => {
    const target = targetOf(obj.spriteId);
    if (!target) {
        return;
    }
    const before = storeOf(target, false)?.objects[obj.id]?.anchors ?? [];
    write({spriteId: obj.spriteId, objectId: obj.id, ns: 'anchors', kind: 'anchors'}, before, next, label, `anchors:${obj.spriteId}:${obj.id}`);
};

export const moveAnchor = (obj: GandiObject, anchorId: string, costume: string, pt: Point): void => {
    const next = obj.anchors.map(a => {
        if (a.id !== anchorId) {
            return a;
        }
        if (a.mode === 'perFrame') {
            return {...a, frames: {...(a.frames ?? {}), [costume]: {x: Math.round(pt.x), y: Math.round(pt.y)}}};
        }
        return {...a, mode: 'fixed' as const, at: {x: Math.round(pt.x), y: Math.round(pt.y)}};
    });
    setAnchors(obj, next, i18nT('移动挂点「{p}」', {p: obj.anchors.find(a => a.id === anchorId)?.name ?? anchorId}));
};

/* ---------- 标记 ---------- */

export const markFolder = (spriteId: string, folder: string, on: boolean): void => {
    const target = targetOf(spriteId);
    if (!target) {
        return;
    }
    const before = storeOf(target, false)?.marks ?? [];
    const after = on ? [...new Set([...before, folder])] : before.filter(m => m !== folder);
    write(
        {spriteId, objectId: '', ns: '', kind: 'marks'},
        before,
        after,
        on ? i18nT('把「{folder}」设为物体', {folder}) : i18nT('取消物体「{folder}」', {folder})
    );
};

export const marksOf = (spriteId: string): string[] => storeOf(targetOf(spriteId), false)?.marks ?? [];

/** 这个角色的全部造型文件夹（含空的），写成引擎存档里的 // 路径（物体标记也是这个写法）。 */
export const foldersOf = (spriteId: string): string[] => {
    try {
        return listAssetFolders(spriteId, 'costume').map(enginePath);
    } catch {
        return [];
    }
};

/* ---------- 查 ---------- */

/** listObjects 的输入（标记、造型名单、代）没变就返回同一个数组。 */
const listCache = new Map<string, {marks: unknown; ref: unknown; len: number; gen: number; list: GandiObject[]}>();

export const listObjects = (spriteId: string): GandiObject[] => {
    const target = targetOf(spriteId);
    if (!target || target.isStage) {
        return [];
    }
    const marks = storeOf(target, false)?.marks ?? NO_MARKS;
    const ref = target.sprite?.costumes ?? null;
    const len = ref?.length ?? 0;
    const hit = listCache.get(spriteId);
    if (hit && hit.marks === marks && hit.ref === ref && hit.len === len && hit.gen === gen) {
        return hit.list;
    }
    const ids = [...marks];
    const costumes = costumesOf(target);
    // 有造型没被任何标记盖住，就有默认物体
    if (costumes.some(c => objectIdOfCostume(marks, c) === '') || marks.length === 0) {
        ids.push('');
    }
    const list = ids.map(id => makeObject(target, id));
    listCache.set(spriteId, {marks, ref, len, gen, list});
    return list;
};

export const objectOfTarget = (target: Any): GandiObject | null => {
    const t = originalOf(target);
    if (!t || t.isStage) {
        return null;
    }
    return makeObject(t, runtimeObjectId(target));
};

export const objectById = (spriteId: string, id: string): GandiObject | null => {
    const target = targetOf(spriteId);
    return target ? makeObject(target, id) : null;
};

/* ---------- 当前选中 ---------- */

/*
 * 「当前物体」有两个来源：正在编辑的角色当前穿的造型算出来的，和装配编辑器里
 * 明确点选的。点选的优先；切了角色在 targets 事件里清掉，读的时候不带副作用。
 */
let picked: {spriteId: string; id: string; costume: string | null} | null = null;

export const pickObject = (spriteId: string, id: string, costume: string | null = null): void => {
    picked = {spriteId, id, costume};
    announce({kind: 'select', spriteId, objectId: id, costume, by: 'pick'});
};

export const pickCostume = (costume: string | null): void => {
    if (picked) {
        picked = {...picked, costume};
        announce({kind: 'select', spriteId: picked.spriteId, objectId: picked.id, costume, by: 'pick'});
    }
};

export const currentObject = (spriteId?: string): GandiObject | null => {
    const sid = spriteId ?? (engine.vm?.editingTarget?.id as string | undefined);
    if (!sid) {
        return null;
    }
    if (picked && picked.spriteId === sid) {
        return objectById(sid, picked.id);
    }
    return objectOfTarget(targetOf(sid));
};

export const currentCostume = (spriteId?: string): string | null => {
    const sid = spriteId ?? (engine.vm?.editingTarget?.id as string | undefined);
    if (!sid) {
        return null;
    }
    if (picked && picked.spriteId === sid && picked.costume) {
        return picked.costume;
    }
    const target = targetOf(sid);
    return target ? currentCostumeName(target) : null;
};

/* ---------- 运行时 ---------- */

/*
 * 克隆体的临时覆盖：积木改的是这一只，不写回物体。换到别的物体时清掉。
 * 用 WeakMap 挂在 target 上，克隆体被删就跟着没了。
 */
const overrides = new WeakMap<object, {objectId: string; data: Record<string, Record<string, unknown>>}>();

/*
 * 运行时每帧对每一只都要问「你是哪个物体、有哪些挂件」。这里按版本号缓存，
 * 没改过就返回上次那个冻结的对象：每帧只做几次引用比较，不分配。
 * 冻结是浅的，引擎那边读完就拷（host.js 的 objectItemsOf 会展开每一件），没人改它。
 */
const idCache = new WeakMap<object, {ci: number; marks: unknown; ref: unknown; len: number; gen: number; id: string}>();
const itemsCache = new Map<string, {v: number; sv: number; list: readonly Item[]}>();
const dataCache = new Map<string, {v: number; sv: number; data: Record<string, unknown>}>();
const anchorCache = new Map<string, {v: number; sv: number; gen: number; pt: Point | null}>();

export const runtimeObjectId = (target: Any): string => {
    if (!target) {
        return '';
    }
    const t = originalOf(target);
    const marks = storeOf(t, false)?.marks ?? null;
    const ref = t?.sprite?.costumes ?? null;
    const ci = (target.currentCostume ?? 0) as number;
    // 加删造型不换 costumes 数组的引用，长度也要比
    const len = (ref?.length ?? 0) as number;
    const hit = idCache.get(target);
    if (hit && hit.ci === ci && hit.marks === marks && hit.ref === ref && hit.len === len && hit.gen === gen) {
        return hit.id;
    }
    const id = objectIdOfCostume(marks ?? [], costumesOf(t)[ci] ?? '');
    idCache.set(target, {ci, marks, ref, len, gen, id});
    return id;
};

/** 运行时那边：这一只此刻的一列挂件（本体那份，不含默认值、不含覆盖）。数据没变就是同一个冻结数组。 */
export const runtimeObjectItems = (target: Any, ns: string): readonly Item[] => {
    const t = originalOf(target);
    if (!t) {
        return EMPTY_ITEMS;
    }
    const id = runtimeObjectId(target);
    const spriteId = t.id as string;
    const key = vkey({spriteId, objectId: id, ns});
    const v = versions.get(key) ?? 0;
    const sv = spriteVersions.get(spriteId) ?? 0;
    const hit = itemsCache.get(key);
    if (hit && hit.v === v && hit.sv === sv) {
        return hit.list;
    }
    const raw = storeOf(t, false)?.objects[id]?.items?.[ns] ?? [];
    const list = Object.freeze(raw.map(it => Object.freeze({...it})));
    itemsCache.set(key, {v, sv, list});
    return list;
};

export const runtimeObjectData = <T = Any>(target: Any, ns: string): T => {
    const t = originalOf(target);
    if (!t) {
        return {} as T;
    }
    const id = runtimeObjectId(target);
    const spriteId = t.id as string;
    /*
     * 沿「物体 → 各级文件夹 → 这张造型」叠出来的那一份（见 dataLayers），所以造型也在键里；
     * 哪一层改了都要重算，版本只看整个角色的那个。
     */
    const costume = costumesOf(t)[(target.currentCostume ?? 0) as number] ?? '';
    const key = `${vkey({spriteId, objectId: id, ns})}${SEPK}${costume}`;
    const v = 0;
    const sv = spriteVersions.get(spriteId) ?? 0;
    let hit = dataCache.get(key);
    if (!hit || hit.sv !== sv) {
        hit = {v, sv, data: Object.freeze(resolveData(t, ns, costumeScope(costume)).data)};
        dataCache.set(key, hit);
    }
    const o = overrides.get(target);
    if (o && o.objectId === id && o.data[ns]) {
        return {...hit.data, ...o.data[ns]} as T;
    }
    return hit.data as T;
};

export const runtimeOverride = (target: Any, ns: string, patch: Record<string, unknown> | null): void => {
    const id = runtimeObjectId(target);
    let o = overrides.get(target);
    if (!o || o.objectId !== id) {
        o = {objectId: id, data: {}};
        overrides.set(target, o);
    }
    if (patch === null) {
        delete o.data[ns];
    } else {
        o.data[ns] = {...(o.data[ns] ?? {}), ...patch};
    }
};

export const runtimeAnchor = (target: Any, anchorId: string): Point | null => {
    const t = originalOf(target);
    if (!t || t.isStage) {
        return null;
    }
    const id = runtimeObjectId(target);
    const spriteId = t.id as string;
    const costume = costumesOf(t)[target?.currentCostume ?? 0] ?? '';
    const akey = vkey({spriteId, objectId: id, ns: 'anchors'});
    const key = `${akey}${SEPK}${anchorId}${SEPK}${costume}`;
    const v = versions.get(akey) ?? 0;
    const sv = spriteVersions.get(spriteId) ?? 0;
    const hit = anchorCache.get(key);
    if (hit && hit.v === v && hit.sv === sv && hit.gen === gen) {
        return hit.pt;
    }
    const raw = anchorAt(makeObject(t, id), anchorId, costume);
    const pt = raw ? Object.freeze(raw) : null;
    anchorCache.set(key, {v, sv, gen, pt});
    return pt;
};

/* ---------- 生命周期 ---------- */

const dropSpriteCaches = (spriteId: string): void => {
    listCache.delete(spriteId);
    const prefix = `${spriteId}${SEPK}`;
    for (const k of itemsCache.keys()) {
        if (k.startsWith(prefix)) {
            itemsCache.delete(k);
        }
    }
    for (const k of dataCache.keys()) {
        if (k.startsWith(prefix)) {
            dataCache.delete(k);
        }
    }
    for (const k of anchorCache.keys()) {
        if (k.startsWith(prefix)) {
            anchorCache.delete(k);
        }
    }
    const op = `${spriteId}\0`;
    for (const k of objCache.keys()) {
        if (k.startsWith(op)) {
            objCache.delete(k);
        }
    }
};

/** 换了作品：栈、缓存、点选全清。版本号只往上走，订阅者比数字就知道要重读。 */
export const reset = (): void => {
    batch = null;
    pending.clear();
    if (pendingFrame) {
        cancelAnimationFrame(pendingFrame);
        pendingFrame = 0;
    }
    past.length = 0;
    future.length = 0;
    picked = null;
    objCache.clear();
    listCache.clear();
    itemsCache.clear();
    dataCache.clear();
    anchorCache.clear();
    gen++;
    globalVersion++;
    for (const k of versions.keys()) {
        versions.set(k, globalVersion);
    }
    for (const k of spriteVersions.keys()) {
        spriteVersions.set(k, globalVersion);
    }
    lastSig = '';
    lastEditing = '';
    lastStore = null;
    announce({kind: 'reset'});
};

/** 一个角色没了：它的记录从栈里滤掉，缓存清掉。 */
const forgetSprite = (spriteId: string): void => {
    const strip = (list: Entry[]): void => {
        for (let i = list.length - 1; i >= 0; i--) {
            const e = list[i];
            e.edits = e.edits.filter(x => x.addr.spriteId !== spriteId);
            if (e.edits.length === 0) {
                list.splice(i, 1);
            }
        }
    };
    strip(past);
    strip(future);
    if (batch) {
        batch.edits = batch.edits.filter(x => x.addr.spriteId !== spriteId);
    }
    if (picked?.spriteId === spriteId) {
        picked = null;
    }
    dropSpriteCaches(spriteId);
};

/**
 * 外面绕过写路径直接改了存档（探针、导入）：把这个角色当作整个换掉了，
 * 版本推到最新、缓存扔掉、发一条 targets。
 */
export const notifyExternal = (spriteId?: string): void => {
    const sid = spriteId ?? (engine.vm?.editingTarget?.id as string | undefined);
    if (!sid) {
        return;
    }
    gen++;
    bumpSprite(sid);
    dropSpriteCaches(sid);
    // 签名清掉再比一次：这样只发一条 targets，下一次真正的 targetsUpdate 不会再发
    lastSig = '';
    checkTargets();
};

/* ---------- VM 那边有动静 ---------- */

/*
 * VM 的 targetsUpdate 运行时每帧都发（角色动一下就发）。编辑器只关心几件事：
 * 换了正在编辑的角色、造型名单变了、角色数量变了、当前造型跨到了别的物体、
 * 存档对象被整个换掉。把这些拼成一个签名，签名没变就什么都不发。
 */
let lastSig = '';
let lastEditing = '';
let lastStore: unknown = null;

const checkTargets = (): void => {
    const vm = engine.vm;
    const rt = vm?.runtime;
    if (!rt) {
        return;
    }
    const editing = vm.editingTarget;
    let originals = 0;
    for (const t of (rt.targets ?? []) as Array<{isOriginal?: boolean}>) {
        if (t.isOriginal !== false) {
            originals++;
        }
    }
    const store = (editing?.extensionStorage?.[STORE_KEY] ?? null) as unknown;
    const marks = (store as SpriteStore | null)?.marks ?? [];
    const names = editing ? costumesOf(editing) : [];
    const objectId = editing ? objectIdOfCostume(marks, names[editing.currentCostume ?? 0] ?? '') : '';
    const sig = `${editing?.id ?? ''}${SEPK}${originals}${SEPK}${objectId}${SEPK}${names.join('\n')}`;
    const sameSprite = lastEditing === (editing?.id ?? '');
    if (sig === lastSig && store === lastStore) {
        return;
    }
    const replaced = sameSprite && store !== lastStore;
    lastSig = sig;
    lastEditing = (editing?.id as string | undefined) ?? '';
    lastStore = store;
    gen++;
    if (editing) {
        if (replaced) {
            bumpSprite(editing.id);
            dropSpriteCaches(editing.id);
        } else {
            globalVersion++;
            spriteVersions.set(editing.id, globalVersion);
        }
    }
    if (picked && picked.spriteId !== editing?.id) {
        picked = null;
    }
    announce({kind: 'targets', spriteId: (editing?.id as string | undefined) ?? null});
};

const hookedRuntimes = new WeakSet<object>();
export const hookRuntime = (): void => {
    const vm = engine.vm;
    const rt = vm?.runtime;
    if (!rt || hookedRuntimes.has(rt)) {
        return;
    }
    hookedRuntimes.add(rt);
    // 真正的 targetsUpdate 由 vm 发；runtime 上那条是探针和老代码手动发的，一并接住
    vm.on?.('targetsUpdate', checkTargets);
    rt.on('targetsUpdate', checkTargets);
    rt.on('PROJECT_LOADED', () => {
        reset();
        checkTargets();
    });
    rt.on('targetWasRemoved', (t: Any) => {
        if (t && t.isOriginal !== false && t.id) {
            forgetSprite(t.id);
        }
    });
    rt.on('PROJECT_CHANGED', () => {
        stats.projectChanged++;
    });
    checkTargets();
};

/* ---------- 场景数据 ---------- */

/**
 * 场景级的设置存在舞台上。舞台一个场景一份，切场景自然跟着换；随 sb3 存档
 * （sb3 序列化留着 gandi3.* 的 extensionStorage）。
 */
const stageTarget = (): Any => engine.vm?.runtime?.getTargetForStage?.() ?? null;

export const sceneData = <T = Any>(ns: string, target?: Any): T =>
    ({...(storeOf(target ?? stageTarget(), false)?.scene?.[ns] ?? {})}) as T;

/** 文件编辑可以指定休眠场景的舞台，不需要改变前台或编辑场景。 */
export const setSceneData = (ns: string, patch: Record<string, unknown>, opts?: SetOptions, target?: Any): void => {
    const stage = target ?? stageTarget();
    if (!stage) {
        return;
    }
    const before = storeOf(stage, false)?.scene?.[ns];
    const after = {...(before ?? {}), ...patch};
    write(
        {spriteId: stage.id as string, objectId: '', ns, kind: 'scene'},
        before,
        after,
        opts?.label ?? i18nT('修改场景的{ns}', {ns}),
        opts?.key ?? `scene:${ns}`
    );
};

/* ---------- 大纲、剪贴板、舞台点选用的几条写路径 ---------- */

/** 一件的地址（按节 id，不按工具 id）：大纲和剪贴板都用这个。 */
export interface ItemRefNs {
    ns: string;
    id: string;
}

/** 给 spriteId 或 target 都行。 */
const targetOrId = (target: Any | string): Any => (typeof target === 'string' ? targetOf(target) : target);

/**
 * 把一列里的一件挪到第 toIndex 位：整列替换，一条记录「调整顺序」。
 *
 * 顺序是画的先后（后画的盖前面的），也是大纲里的先后；置前 / 置后走这里。
 */
export const moveItem = (target: Any | string, objectId: string, ns: string, itemId: string, toIndex: number): void => {
    const tg = targetOrId(target);
    if (!tg) {
        return;
    }
    const before = listOf(tg, objectId, ns);
    const from = before.findIndex(it => it.id === itemId);
    if (from < 0) {
        return;
    }
    const to = Math.max(0, Math.min(before.length - 1, Math.round(toIndex)));
    if (to === from) {
        return;
    }
    const after = [...before];
    const [moved] = after.splice(from, 1);
    after.splice(to, 0, moved);
    const spriteId = originalOf(tg).id as string;
    write(itemsAddr(spriteId, objectId, ns), before, after, i18nT('调整顺序'));
};

/**
 * 按给定的 id 顺序重排一列（大纲里拖完一次给一份完整顺序）；名单里没提到的排在最后。
 * 顺序没变就什么都不写。
 */
export const setItemsOrder = (target: Any | string, objectId: string, ns: string, ids: readonly string[]): void => {
    const tg = targetOrId(target);
    if (!tg) {
        return;
    }
    const before = listOf(tg, objectId, ns);
    const byId = new Map(before.map(it => [it.id, it]));
    const after: Item[] = [];
    for (const id of ids) {
        const it = byId.get(id);
        if (it && !after.includes(it)) {
            after.push(it);
        }
    }
    for (const it of before) {
        if (!after.includes(it)) {
            after.push(it);
        }
    }
    if (after.every((it, i) => it === before[i])) {
        return;
    }
    const spriteId = originalOf(tg).id as string;
    write(itemsAddr(spriteId, objectId, ns), before, after, i18nT('调整顺序'));
};

/** 「灯 3」→「灯」：复制出来的那件按同一个词根重新编号。 */
const nameBase = (name: string): string => name.replace(/\s*\d+$/, '').trim() || name;

/** 位置字段：件相对挂点的偏移。 */
const shifted = (data: Record<string, unknown>, dx: number, dy: number): Record<string, unknown> => ({
    ...data,
    dx: Math.round(Number(data.dx ?? 0) + dx),
    dy: Math.round(Number(data.dy ?? 0) + dy)
});

/** 剪贴板里的一件：不带 id / name；带着它挂在哪个挂点（按名字）和那个挂点当时的位置，跨角色粘贴时对得上就接上、对不上就解开。 */
export interface RigPayloadItem {
    ns: string;
    data: Record<string, unknown>;
    anchorName?: string;
    anchorAt?: Point;
}

/** 复制出来的一包：件和挂点。`kind` 是认系统剪贴板文本用的记号。 */
export interface RigPayload {
    kind: 'gandi3.rig';
    spriteId?: string;
    objectId?: string;
    /** 复制时编辑器里看的是哪张造型：贴回同一张才错开，贴到别的造型是原位（见 pasteInto）。 */
    costume?: string;
    /** 每复制一次一个新的：认「同一包连着贴」用（见 clipboard.pasteNow），系统剪贴板里也带着。 */
    stamp?: string;
    items: RigPayloadItem[];
    anchors: Anchor[];
}

/**
 * 把一件塞进物体：名字重新编号，挂点按名字对应。
 *
 * 跨角色（或同角色不同物体）时 `anchor` 存的 id 对不上：先按名字在目标物体里找同名挂点；
 * 找不到就解开（anchor 置空）并把原挂点的位置加进 dx/dy，件在画面上还在原来那个地方。
 */
const placeCopy = (obj: GandiObject, src: RigPayloadItem, sameObject: boolean, dx: number, dy: number): Item => {
    const data: Record<string, unknown> = {...src.data};
    delete data.id;
    delete data.name;
    const aid = typeof data.anchor === 'string' ? data.anchor : '';
    let shiftX = dx;
    let shiftY = dy;
    if (aid && !(sameObject && obj.anchors.some(a => a.id === aid))) {
        const byName = src.anchorName ? obj.anchors.find(a => a.name === src.anchorName) : null;
        if (byName) {
            data.anchor = byName.id;
        } else {
            data.anchor = '';
            shiftX += src.anchorAt?.x ?? 0;
            shiftY += src.anchorAt?.y ?? 0;
        }
    }
    const list = obj.items(src.ns);
    const base = nameBase(String(src.data.name ?? '')) || i18nT('挂件');
    return obj.addItem(src.ns, {...shifted(data, shiftX, shiftY), name: freshName(list, base)}, base);
};

/**
 * 把物体上的几件打成一包（复制 / 复制一份共用）。
 * @param ownerOf 一件实际在哪个对象上：只属于某张造型的那几件不在物体那一层，
 *     不给它就只在 `obj` 上找 —— 以前复制「这张」的碰撞体就这样什么都没复制上。
 */
export const payloadOf = (
    obj: GandiObject, refs: readonly ItemRefNs[], anchorIds: readonly string[] = [],
    ownerOf?: (ns: string, id: string) => GandiObject | null
): RigPayload => {
    const costume = currentCostume(obj.spriteId) ?? '';
    const items: RigPayloadItem[] = [];
    for (const ref of refs) {
        const owner = ownerOf?.(ref.ns, ref.id) ?? obj;
        const it = owner.items(ref.ns).find(x => x.id === ref.id) ?? obj.items(ref.ns).find(x => x.id === ref.id);
        if (!it) {
            continue;
        }
        const aid = typeof it.anchor === 'string' ? it.anchor : '';
        const anchor = aid ? obj.anchors.find(a => a.id === aid) : null;
        items.push({
            ns: ref.ns,
            data: clone(it),
            anchorName: anchor?.name,
            anchorAt: anchor ? (obj.anchor(anchor.id, costume) ?? undefined) : undefined
        });
    }
    const anchors = obj.anchors.filter(a => anchorIds.includes(a.id)).map(a => clone(a));
    const stamp = Math.random().toString(36).slice(2, 10);
    return {kind: 'gandi3.rig', spriteId: obj.spriteId, objectId: obj.id, costume, stamp, items, anchors};
};

/**
 * 把一包贴到物体上：一个 batch「粘贴」。
 *
 * `{at}`：几件的中心落到这个本地坐标；`{offset}`：每件在原位置上加这个偏移。都不给就看
 * 贴到哪儿：贴回复制时的那个物体、那张造型，原件就在原地，错开 12 才看得出贴出来了一份；
 * 贴到别的造型、别的物体是**原位**，和原版造型编辑器一样。
 * 返回贴出来的那些件的地址（按节），调用方拿去选中。
 */
/** 外面已经开着批（Alt 拖的「复制并挪」）就直接并进去；批不能嵌套，再开一个会把外面那个提前收掉。 */
const inBatch = (label: string, fn: () => void): void => {
    if (batch) {
        fn();
    } else {
        transaction(label, fn);
    }
};

const pasteInto = (
    obj: GandiObject, payload: RigPayload, where: {at: Point} | {offset?: Point}, label: string
): ItemRefNs[] => {
    if (!payload || payload.kind !== 'gandi3.rig' || (!payload.items?.length && !payload.anchors?.length)) {
        return [];
    }
    const sameObject = payload.spriteId === obj.spriteId && payload.objectId === obj.id;
    const sameSpot = sameObject && (payload.costume ?? '') === (currentCostume(obj.spriteId) ?? '');
    let dx = sameSpot ? 12 : 0;
    let dy = sameSpot ? 12 : 0;
    if ('at' in where && where.at) {
        // 几件一起贴：保持相互位置，整体中心落到指针处
        const pts = payload.items.map(i => {
            const a = i.anchorAt ?? {x: 0, y: 0};
            return {x: a.x + Number(i.data.dx ?? 0), y: a.y + Number(i.data.dy ?? 0)};
        });
        const c = pts.length
            ? {x: pts.reduce((s, p) => s + p.x, 0) / pts.length, y: pts.reduce((s, p) => s + p.y, 0) / pts.length}
            : {x: 0, y: 0};
        dx = where.at.x - c.x;
        dy = where.at.y - c.y;
    } else if ('offset' in where && where.offset) {
        dx = where.offset.x;
        dy = where.offset.y;
    }
    const out: ItemRefNs[] = [];
    inBatch(label, () => {
        if (payload.anchors?.length) {
            const have = obj.anchors;
            const next: Anchor[] = [...have];
            for (const a of payload.anchors) {
                const taken = next.map(x => ({id: x.id, name: x.name}));
                const name = taken.some(x => x.name === a.name) ? freshName(taken, nameBase(a.name)) : a.name;
                const moved: Anchor = {...clone(a), id: newItemId(obj.spriteId), name};
                if (moved.at) {
                    moved.at = {x: Math.round(moved.at.x + dx), y: Math.round(moved.at.y + dy)};
                }
                if (moved.frames) {
                    for (const k of Object.keys(moved.frames)) {
                        moved.frames[k] = {x: Math.round(moved.frames[k].x + dx), y: Math.round(moved.frames[k].y + dy)};
                    }
                }
                next.push(moved);
            }
            setAnchors(obj, next, i18nT('粘贴挂点'));
        }
        for (const src of payload.items) {
            const it = placeCopy(obj, src, sameObject, dx, dy);
            out.push({ns: src.ns, id: it.id});
        }
    });
    return out;
};

export const pasteItems = (
    obj: GandiObject, payload: RigPayload, where: {at: Point} | {offset?: Point} = {}
): ItemRefNs[] => pasteInto(obj, payload, where, i18nT('粘贴'));

/** 复制一份：就地打包再贴回同一个物体，一条撤销「复制一份」。`ownerOf` 见 payloadOf。 */
export const duplicateItems = (
    obj: GandiObject, refs: readonly ItemRefNs[], offset: Point = {x: 12, y: 12},
    ownerOf?: (ns: string, id: string) => GandiObject | null
): ItemRefNs[] => pasteInto(obj, payloadOf(obj, refs, [], ownerOf), {offset}, i18nT('复制'));

/**
 * 在舞台或大纲上点中了某一件：物体成为当前点选，并广播一条 select，`sel` 里带着那件
 * （`{kind: 'item', ns, id}`，装配编辑器按 ns 找到对应工具再换成自己的选中态）。
 */
export const pickItem = (spriteId: string, objectId: string, ns: string, itemId: string): void => {
    const costume = picked?.spriteId === spriteId ? picked.costume : null;
    picked = {spriteId, id: objectId, costume};
    announce({kind: 'select', spriteId, objectId, costume, sel: {kind: 'item', ns, id: itemId}, by: 'pick'});
};
