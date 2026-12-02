import {useSyncExternalStore} from 'react';
import {listPlugins} from '@/plugins/loader';
import type {
    Anchor, Any, GandiObject, Item, LocalRect, Point, RigPageDef, RigToolContext,
    AssetKindDef, BlockCategoryDef, ContributionDef, CostumeLayerDef, DebugRowDef, EditorDef,
    PanelOptions, RigToolDef, SectionDef, SlotName, StageLayerDef
} from './types';
import {t as i18nT} from '@/i18n';
import {versionOf} from './objects';
import * as objects from './objects';

/**
 * 引擎层注册进来的东西都在这儿。
 *
 * 和 plugins/registry 一个路数：模块级单例，不是 React state —— 扩展是 VM 的脚本
 * 加载器装进来的，时机跟渲染没关系。谁关心哪一份就订阅哪一份；改了就 announce，
 * 订阅方用 useEngine 重画。
 *
 * 每一条都记着是哪个扩展注册的，卸载时按扩展名一把撤掉；同时它也是「装上了什么」
 * 那张卡的数据来源 —— 卡上的清单不是扩展写的，是从这儿数出来的。
 */

interface Owned {
    pluginId: string;
}

export type ObjectSection = SectionDef & Owned;
export type SceneSection = SectionDef & Owned;
export type RigTool = RigToolDef & Owned;
export type StageLayer = StageLayerDef & Owned;
export type CostumeLayer = CostumeLayerDef & Owned;
export type BlockCategory = BlockCategoryDef & Owned;
export type AssetKind = AssetKindDef & Owned;
export type Editor = EditorDef & Owned;
export type DebugRow = DebugRowDef & Owned;
export type Contribution = ContributionDef & Owned & {slot: SlotName; seq: number};
export type PanelExtra = PanelOptions & Owned & {panelId: string; title: string};

const objectSections = new Map<string, ObjectSection>();
const sceneSections = new Map<string, SceneSection>();
const rigTools = new Map<string, RigTool>();
const stageLayers = new Map<string, StageLayer>();
const costumeLayers = new Map<string, CostumeLayer>();
const blockCategories = new Map<string, BlockCategory>();
const assetKinds = new Map<string, AssetKind>();
const editors = new Map<string, Editor>();
const debugRows = new Map<string, DebugRow>();
const contributions: Contribution[] = [];
const panelExtras = new Map<string, PanelExtra>();
const rigPages = new Map<string, RigPageDef & Owned>();

let version = 0;
const listeners = new Set<() => void>();
const announce = (): void => {
    version++;
    for (const fn of [...listeners]) {
        fn();
    }
};

export const onEngineChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/** 订阅整个注册表：任何一项变了都重画。返回的数只用来触发重渲染。 */
export const useEngine = (): number => useSyncExternalStore(onEngineChanged, () => version, () => version);

const byOrder = <T extends {order?: number}>(a: T, b: T): number => (a.order ?? 0) - (b.order ?? 0);

/* ---------- 查 ---------- */

export const listObjectSections = (): ObjectSection[] => [...objectSections.values()].sort(byOrder);
export const listSceneSections = (): SceneSection[] => [...sceneSections.values()].sort(byOrder);
export const listRigTools = (): RigTool[] => [...rigTools.values()];
export const listStageLayers = (): StageLayer[] => [...stageLayers.values()];
export const listCostumeLayers = (): CostumeLayer[] => [...costumeLayers.values()];
export const listBlockCategories = (): BlockCategory[] => [...blockCategories.values()];
export const listAssetKinds = (): AssetKind[] => [...assetKinds.values()];
export const listEditors = (): Editor[] => [...editors.values()];
export const listDebugRows = (): DebugRow[] => [...debugRows.values()];
/** 装配编辑器有没有东西可装：没有扩展注册工具或分节时，「装配」入口整个不出现。 */
/**
 * 有没有引擎扩展装着（装配台里有没有可配的东西）。
 *
 * **不要拿它决定入口显不显示** —— 装配台是内置的，顶栏和角色右键里那颗一直在；
 * 一个扩展都没装时装配台自己会画引导（见 RigEditor）。这个判断留给「要不要自动
 * 加那个页签」这类跟着内容走的事。
 */
export const rigAvailable = (): boolean => rigTools.size > 0 || objectSections.size > 0;
export const getObjectSection = (id: string): ObjectSection | undefined => objectSections.get(id);
/** 宿主给工具上下文补的三样：造型包围盒、像素化、重画。装配编辑器注入，这里只传递。 */
export interface ToolHost {
    bounds: LocalRect | null;
    rasterize: () => Promise<ImageData>;
    refresh: () => void;
}

const NO_HOST: ToolHost = {
    bounds: null,
    // 不在装配编辑器里（舞台叠加层之类）就没有底图可像素化 // @i18n-ignore
    rasterize: () => Promise.reject(new Error('rasterize: no rig canvas')),
    refresh: () => undefined
};

/*
 * 整列上下文按 (工具, 物体) 缓存一份：同一版本、同一帧、同一选中态再要就给同一个数组。
 * 手柄层、预览、树、右栏一帧里各要一次，不缓存就是四遍 anchorOf + 四遍展开默认值。
 * 键里的版本号是这一节和挂点各自的（versionOf），别的节改了不作废。
 */
interface CtxCache {
    key: string;
    list: RigToolContext[];
    /** 上一轮挂点都在哪：挂点动了，每一件的「最近挂点」就得重算。 */
    anchorSig: string;
    /** 上一轮存档里那一列的原件，和给扩展的那份拷贝：原件没换就不用重拷。 */
    raw: readonly Item[];
    items: Item[];
    /** 上一轮每一件用的是哪个上下文，键是存档里那件的原件（引用变了才要重算）。 */
    byItem: Map<unknown, RigToolContext>;
}
const ctxCache = new WeakMap<GandiObject, Map<string, CtxCache>>();
const EMPTY_LIST: readonly Item[] = Object.freeze([]);

/**
 * 一把工具在一个物体上的全部上下文：一份的那种一个，一列的那种每件一个。
 * `selected(itemId)` 说哪一件算选中，`selKey` 是选中态的签名（给了才缓存）；`set` 写回对应那一件。
 */
export const toolContexts = (
    tool: RigTool, obj: GandiObject, costume: string, selected: (itemId: string) => boolean,
    host: ToolHost = NO_HOST, selKey?: string
): RigToolContext[] => {
    const def = objectSections.get(tool.section);
    const ver = versionOf({spriteId: obj.spriteId, objectId: obj.id, ns: tool.section});
    // 这一列是两层相加的：造型那一层单独一个地址，它的版本号也得进键，不然在造型上
    // 加一件时物体那一节的版本号没动，缓存照命中，界面上就少一件
    const cver = costume ? versionOf({spriteId: obj.spriteId, objectId: objects.costumeScope(costume), ns: tool.section}) : 0;
    const aver = versionOf({spriteId: obj.spriteId, objectId: obj.id, ns: 'anchors'});
    const key = selKey === undefined ? null : `${ver}|${cver}|${aver}|${costume}|${selKey}|${host.bounds ? `${host.bounds.x0},${host.bounds.y0},${host.bounds.x1},${host.bounds.y1}` : '-'}`;
    let perObj = ctxCache.get(obj);
    const prev = perObj?.get(tool.id);
    if (key !== null && prev && prev.key === key) {
        return prev.list;
    }
    // 整列作废时也别把每一件都扔了：没改过的那些件可以直接接着用
    const prevByItem = prev?.byItem;
    let byItem = new Map<unknown, RigToolContext>();
    // 挂点位置一次算一张表，每件按名字查
    const anchorPos = new Map<string, Point>();
    for (const a of obj.anchors) {
        const p = obj.anchor(a.id, costume);
        if (p) {
            anchorPos.set(a.id, p);
        }
    }
    const anchorOf = (data: Any): Point => anchorPos.get(String(data.anchor ?? '')) ?? {x: 0, y: 0};
    let anchorSig = '';
    for (const a of obj.anchors) {
        const p = anchorPos.get(a.id);
        anchorSig += p ? `${a.id}@${p.x},${p.y};` : `${a.id};`;
    }
    /** 离这一件最近的挂点：算一次就记住，多数调用方根本不看。 */
    const nearestTo = (target: RigToolContext, data: Any): void => {
        let memo: Anchor | null | undefined;
        Object.defineProperty(target, 'nearestAnchor', {
            enumerable: true,
            configurable: true,
            get: (): Anchor | null => {
                if (memo === undefined) {
                    const base = anchorOf(data);
                    const px = base.x + Number(data.dx || 0);
                    const py = base.y + Number(data.dy || 0);
                    let best: Anchor | null = null;
                    let bestD = Infinity;
                    for (const a of obj.anchors) {
                        const p = anchorPos.get(a.id);
                        const d = p ? Math.hypot(p.x - px, p.y - py) : Infinity;
                        if (d < bestD) {
                            bestD = d;
                            best = a;
                        }
                    }
                    memo = best;
                }
                return memo;
            },
            set: (v: Anchor | null) => {
                memo = v;
            }
        });
    };
    /*
     * 给扩展的那一份是拷贝（它们会往 data 上写），但拷贝一列几百件很贵，而拖动时
     * 只有一件在变。存档里那一列没换新数组就直接复用上一次拷好的。
     */
    // 一列的那些是两层相加的（物体那份 ＋ 这一张造型自己加的），画和列都按相加后的来
    const rawItems = def?.many ? objects.peekResolved(obj.spriteId, obj.id, tool.section, costume) : EMPTY_LIST;
    const items = def?.many
        ? (prev && prev.raw === rawItems ? prev.items : rawItems.map(it => ({...it})))
        : [];
    const create = (patch?: Record<string, unknown>): Item => obj.addItem(tool.section, patch, def?.itemName ?? tool.label);
    let list: RigToolContext[];
    if (!def?.many) {
        const data = {...(def?.defaults ?? {}), ...obj.data(tool.section)};
        const c: RigToolContext = {
            object: obj, costume, data, set: patch => obj.set(tool.section, patch),
            item: null, items: [], create,
            anchor: anchorOf(data), selected: selected(''), nearestAnchor: null,
            bounds: host.bounds, rasterize: host.rasterize, refresh: host.refresh
        };
        nearestTo(c, data);
        list = [c];
    } else {
        /*
         * 按件复用。
         *
         * 一个物体上几百个碰撞体时，拖动一件会让这一节的版本号每帧都变 —— 整列重建就是
         * 每帧几百次展开默认值加 defineProperty，装配编辑器直接掉到 37 帧。存档里没改过
         * 的那些件引用不变（每次写只换动过的那一件），拿原件当键就只重算那一件。
         */
        const raw = rawItems;
        const nextByItem = new Map<unknown, RigToolContext>();
        list = items.map((it, i) => {
            const key0 = raw[i] && raw[i].id === it.id ? raw[i] : it.id;
            const was = prevByItem?.get(key0);
            // 这一件本身没换新对象、选没选中没变、挂点也没动，就接着用上一次那份上下文；
            // 整列每帧都是新数组（拖一件会把这一列整体换掉），所以不能拿它当复用条件。
            if (was && was.selected === selected(it.id) && prev?.anchorSig === anchorSig) {
                (was as Any).item = it;
                (was as Any).items = items;
                nextByItem.set(key0, was);
                return was;
            }
            const data = {...(def.defaults ?? {}), ...it};
            const c: RigToolContext = {
                // 写回这一件所在的那一层：列表是两层合起来的，只属于这张造型的件不在 obj 上
                object: obj, costume, data,
                set: patch => objects.ownerOfItem(obj.spriteId, tool.section, it.id, costume, obj).setItem(tool.section, it.id, patch),
                item: it, items, create,
                anchor: anchorOf(data), selected: selected(it.id), nearestAnchor: null,
                bounds: host.bounds, rasterize: host.rasterize, refresh: host.refresh
            };
            nearestTo(c, data);
            nextByItem.set(key0, c);
            return c;
        });
        byItem = nextByItem;
    }
    if (key !== null) {
        if (!perObj) {
            perObj = new Map();
            ctxCache.set(obj, perObj);
        }
        perObj.set(tool.id, {key, list, byItem, raw: rawItems, items, anchorSig});
    }
    return list;
};

/** 某一节在这个物体上的数据，默认值已经合进去 —— 工具的 draw / onDrag 拿到的就是它。 */
export const sectionDataOf = (obj: GandiObject, id: string): Any =>
    ({...(objectSections.get(id)?.defaults ?? {}), ...obj.data(id)});
export const getEditor = (id: string): Editor | undefined => editors.get(id);
export const getPanelExtra = (panelId: string): PanelExtra | undefined => panelExtras.get(panelId);
export const listPanelExtras = (): PanelExtra[] => [...panelExtras.values()];
export const blockCategoryOf = (id: string): BlockCategory | undefined => blockCategories.get(id);

export const contributionsFor = (slot: SlotName): Contribution[] =>
    contributions.filter(c => c.slot === slot).sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.seq - b.seq);

export const listSlots = (): SlotName[] => [
    'sprite.inspector', 'sprite.inspector.name', 'sprite.inspector.fields', 'sprite.row.badges',
    'stage.toolbar', 'costume.tools', 'costume.layers', 'toolbox.header',
    'menu.sprite', 'menu.block', 'menu.costume',
    ...[...editors.keys()].flatMap(id => [`editor.${id}.left`, `editor.${id}.right`, `editor.${id}.strip`] as SlotName[])
];

/**
 * 装配编辑器的分页：**一个引擎扩展一页**。
 *
 * 碰撞、光照、粒子各自是一套完全不同的活 —— 画碰撞箱时不想看见灯的手柄，调灯时
 * 不想被碰撞体的顶点挡着。按扩展分而不是在宿主里写死三页，是因为宿主不该知道
 * 「hull」「light」这些名字：以后谁再装一个引擎扩展，它自己就多出一页。
 *
 * 页的名字用扩展自己的名字（插件注册时给的 name），扩展没装就没有那一页。
 */
export interface RigPage {
    id: string;
    /** 这一页属于哪几个扩展（几个扩展合用一个宿主页时不止一个）。 */
    plugins: string[];
    label: string;
    order: number;
    /** 这一页要不要挂点工具（碰撞体不挂在挂点上）。 */
    anchors: boolean;
    tint?: string;
    /** 页头右边那句状态，由扩展自己算（见 RigPageDef.status）。 */
    status?: RigPageDef['status'];
    /** 这一页要外壳的哪几块、自己画哪几块（见 RigPageDef）。 */
    chrome?: RigPageDef['chrome'];
    left?: RigPageDef['left'];
    right?: RigPageDef['right'];
    render?: RigPageDef['render'];
    /** 刚粘贴出来的几件交给页放到它的那一层（见 RigPageDef.pasted）。 */
    pasted?: RigPageDef['pasted'];
    /** 自己画的那几块关进 shadow root（见 RigPageDef.isolated）。 */
    isolated?: boolean;
    /** 选着舞台时这一页也能用（见 HostRigPage.stage）。 */
    stage?: boolean;
    /** 这一页不画页头那组「舞台显示」（见 HostRigPage.guides）。 */
    guides?: false;
    tools: RigTool[];
    sections: ObjectSection[];
}

export const addRigPage = (pluginId: string, def: RigPageDef): (() => void) =>
    put(rigPages, pluginId, {...def, pluginId}, i18nT('装配分页'));

/**
 * 宿主内置的整页（RigPageDef.host 按名字找）：扩展说「这一页用宿主的 particles」，
 * 外壳和两栏就从这里拿。宿主启动时装好，不跟着扩展走。
 */
type HostRigPage = Pick<RigPageDef, 'chrome' | 'left' | 'right' | 'render' | 'status' | 'anchors' | 'isolated'> & {
    /**
     * 几个扩展合用这一页时页签上的字（比如光照和粒子合成一页「光与粒子」）。同一份定义登记在
     * 几个名字下，用到它的扩展就并成一个页签；只有一个扩展用时还是那个扩展自己的标题。
     */
    label?: string;
    order?: number;
    /**
     * 选着舞台时这一页也能用。舞台没有物体，装配的造型、挂点、工具都不存在，所以只有整页自己画
     * （`render`）的页能开这个：页拿到的 `api.target` 是舞台，`object` 是 null、`costumes` 是空的。
     * 「光与粒子」开着：选着舞台调的是整个场景的光、场景里摆的灯和发射器。
     */
    stage?: boolean;
    /** 这一页不画页头那组「舞台显示」（这一页自己就是舞台，没有「在舞台上画不画」这回事）。 */
    guides?: false;
};
const hostRigPages = new Map<string, HostRigPage>();
export const addHostRigPage = (names: string | readonly string[], def: HostRigPage): (() => void) => {
    const list = typeof names === 'string' ? [names] : names;
    for (const name of list) {
        hostRigPages.set(name, def);
    }
    announce();
    return () => {
        let changed = false;
        for (const name of list) {
            if (hostRigPages.get(name) === def) {
                hostRigPages.delete(name);
                changed = true;
            }
        }
        if (changed) {
            announce();
        }
    };
};

/** 宿主自己的「挂点」页（不属于哪个扩展）。2026-10 撤掉了，id 留着：别处点名要它时不报错。 */
export const ANCHORS_PAGE = 'host:anchors';

/**
 * 宿主自己再加的一整页，跟着某个扩展出现（`requires`：那个扩展装了才有）。和扩展合用的宿主页不同，
 * 它自己占一个页签、自己的标题：粒子扩展装上后，装配里除了「光与粒子」还多一页「粒子效果」。
 */
export type HostExtraPage = HostRigPage & {id: string; label: string; order: number; requires: string};
const hostExtraPages = new Map<string, HostExtraPage>();
export const addHostExtraPage = (def: HostExtraPage): (() => void) => {
    hostExtraPages.set(def.id, def);
    announce();
    return () => {
        if (hostExtraPages.get(def.id) === def) {
            hostExtraPages.delete(def.id);
            announce();
        }
    };
};

export const listRigPages = (): RigPage[] => {
    const names = new Map(listPlugins().map(p => [p.id, p.name]));
    const order: string[] = [];
    const byPlugin = new Map<string, RigPage>();
    // 几个扩展合用的宿主页：同一份定义只出一个页签（见 HostRigPage.label）
    const byHost = new Map<HostRigPage, RigPage>();
    const take = (pluginId: string): RigPage => {
        let page = byPlugin.get(pluginId);
        if (!page) {
            const own = rigPages.get(pluginId);
            // 扩展要用宿主内置的整页：外壳和几栏从宿主那份拿，标题、顺序、色点还是扩展的
            const host = own?.host ? hostRigPages.get(own.host) : undefined;
            const shared = host ? byHost.get(host) : undefined;
            if (shared) {
                shared.label = host?.label ?? shared.label;
                shared.order = host?.order ?? Math.min(shared.order, own?.order ?? 0);
                byPlugin.set(pluginId, shared);
                shared.plugins.push(pluginId);
                return shared;
            }
            page = {
                id: pluginId,
                plugins: [pluginId],
                label: own?.label ?? names.get(pluginId) ?? pluginId,
                order: own?.order ?? 0,
                // 挂点不再能新建、编辑（2026-10 撤掉了「挂点」页），存档里已有的照样读：所有页都不开挂点工具
                anchors: false,
                tint: own?.tint,
                status: own?.status ?? host?.status,
                chrome: host?.chrome ?? own?.chrome,
                left: host?.left ?? own?.left,
                right: host?.right ?? own?.right,
                render: host?.render ?? own?.render,
                pasted: own?.pasted,
                isolated: host?.isolated ?? own?.isolated,
                stage: host?.stage,
                guides: host?.guides,
                tools: [],
                sections: []
            };
            byPlugin.set(pluginId, page);
            if (host) {
                byHost.set(host, page);
            }
            order.push(pluginId);
        }
        return page;
    };
    for (const t of listRigTools()) {
        take(t.pluginId).tools.push(t);
    }
    for (const s of listObjectSections()) {
        take(s.pluginId).sections.push(s);
    }
    // 一件工具都没有的扩展（只加了几行参数）不单独占一页，并进第一页
    for (const p of rigPages.keys()) {
        // 整页自己画的扩展不靠工具也占一页
        if (hostRigPages.has(rigPages.get(p)?.host ?? '')) {
            take(p);
        }
    }
    const pages = order.map(id => byPlugin.get(id) as RigPage);
    const withTools = pages.filter(p => p.tools.length > 0 || p.render);
    const rest = pages.filter(p => p.tools.length === 0);
    if (withTools.length === 0) {
        return pages;
    }
    for (const p of rest) {
        withTools[0].sections.push(...p.sections);
    }
    for (const x of hostExtraPages.values()) {
        if (rigPages.has(x.requires)) {
            withTools.push({
                id: x.id, plugins: [x.id], label: x.label, order: x.order, anchors: false, status: x.status, chrome: x.chrome,
                left: x.left, right: x.right, render: x.render, isolated: x.isolated, stage: x.stage, guides: x.guides, tools: [], sections: []
            });
        }
    }
    const sorted = withTools.sort((a, b) => a.order - b.order);
    return sorted;
};

/* ---------- 加 ---------- */

/**
 * 装上第一个引擎扩展时把「装配」标签加到工作区那一组。
 *
 * 只加不切：用户正在装扩展，视线在扩展库上；标签在那儿，想用的时候点一下就行。
 * 之后再装别的引擎扩展不再动布局。
 */
let rigTabAdded = false;
const addRigTab = (): void => {
    if (rigTabAdded || !rigAvailable()) {
        return;
    }
    rigTabAdded = true;
    queueMicrotask(() => {
        const w = window as unknown as {__gandi3OpenBeside?: (panel: string, beside: string, opts?: {activate?: boolean}) => void};
        w.__gandi3OpenBeside?.('rig', 'blocks', {activate: false});
    });
};

const put = <T extends Owned>(store: Map<string, T>, key: string, row: T, what: string): (() => void) => {
    const had = store.get(key);
    if (had && had.pluginId !== row.pluginId) {
        // 两个扩展抢同一个 id：后来的被拒，控制台点名两个，不静默盖掉。
        console.warn(`[engine] ${what}「${key}」已被 ${had.pluginId} 注册，${row.pluginId} 的这条被拒`);
        return () => undefined;
    }
    store.set(key, row);
    announce();
    return () => {
        if (store.get(key) === row) {
            store.delete(key);
            announce();
        }
    };
};

export const addObjectSection = (pluginId: string, def: SectionDef): (() => void) => {
    const off = put(objectSections, def.id, {...def, pluginId}, i18nT('物体分节'));
    addRigTab();
    return off;
};
export const addSceneSection = (pluginId: string, def: SectionDef): (() => void) =>
    put(sceneSections, def.id, {...def, pluginId}, i18nT('场景分节'));
export const addRigTool = (pluginId: string, def: RigToolDef): (() => void) => {
    const off = put(rigTools, def.id, {...def, pluginId}, i18nT('装配工具'));
    addRigTab();
    return off;
};
export const addStageLayer = (pluginId: string, def: StageLayerDef): (() => void) =>
    put(stageLayers, def.id, {...def, pluginId}, i18nT('舞台叠加层'));
export const addCostumeLayer = (pluginId: string, def: CostumeLayerDef): (() => void) =>
    put(costumeLayers, def.id, {...def, pluginId}, i18nT('造型图层'));
export const addBlockCategory = (pluginId: string, def: BlockCategoryDef): (() => void) =>
    put(blockCategories, def.id, {...def, pluginId}, i18nT('积木分类'));
export const addAssetKind = (pluginId: string, def: AssetKindDef): (() => void) =>
    put(assetKinds, def.id, {...def, pluginId}, i18nT('资源类型'));
export const addEditor = (pluginId: string, def: EditorDef): (() => void) =>
    put(editors, def.id, {...def, pluginId}, i18nT('编辑器'));
export const addDebugRow = (pluginId: string, def: DebugRowDef): (() => void) =>
    put(debugRows, def.id, {...def, pluginId}, i18nT('调试栏'));
export const addPanelExtra = (pluginId: string, panelId: string, title: string, options: PanelOptions): (() => void) =>
    put(panelExtras, panelId, {...options, pluginId, panelId, title}, i18nT('面板选项'));

let seq = 0;
export const addContribution = (pluginId: string, slot: SlotName, def: ContributionDef): (() => void) => {
    if (def.where === 'replace' && def.target) {
        const clash = contributions.find(c => c.slot === slot && c.where === 'replace' && c.target === def.target);
        if (clash && clash.pluginId !== pluginId) {
            // replace 是独占的，先到先得。
            console.warn(`[engine] 槽位 ${slot} 的「${def.target}」已被 ${clash.pluginId} 替换，${pluginId} 的替换被拒`);
            return () => undefined;
        }
    }
    const row: Contribution = {...def, pluginId, slot, seq: ++seq};
    contributions.push(row);
    announce();
    return () => {
        const i = contributions.indexOf(row);
        if (i >= 0) {
            contributions.splice(i, 1);
            announce();
        }
    };
};

/* ---------- 撤 ---------- */

/** 一个扩展卸载了，把它注册的全部收走。 */
export const dropPlugin = (pluginId: string): void => {
    let changed = false;
    const sweep = (store: Map<string, Owned>): void => {
        for (const [k, v] of [...store]) {
            if (v.pluginId === pluginId) {
                store.delete(k);
                changed = true;
            }
        }
    };
    [objectSections, sceneSections, rigTools, stageLayers, costumeLayers, blockCategories, assetKinds, editors, debugRows, panelExtras, rigPages]
        .forEach(s => sweep(s as Map<string, Owned>));
    for (let i = contributions.length - 1; i >= 0; i--) {
        if (contributions[i].pluginId === pluginId) {
            contributions.splice(i, 1);
            changed = true;
        }
    }
    if (changed) {
        announce();
    }
};

/**
 * 一个扩展往编辑器里加了什么 —— 「装上了」那张卡就是这么列出来的。
 *
 * 清单从注册表里数，不是扩展自己写的。
 */
export const summarizePlugin = (pluginId: string): Array<{where: string; what: string}> => {
    const out: Array<{where: string; what: string}> = [];
    const mine = <T extends Owned>(m: Map<string, T>): T[] => [...m.values()].filter(v => v.pluginId === pluginId);
    const secs = mine(objectSections);
    if (secs.length) {
        out.push({where: i18nT('物体'), what: i18nT('已添加{p}{n}', {p: secs.map(s => `「${s.title}」`).join(''), n: secs.length > 1 ? i18nT('几节') : i18nT('一节')})});
    }
    const scene = mine(sceneSections);
    if (scene.length) {
        out.push({where: i18nT('场景'), what: i18nT('已添加{p}', {p: scene.map(s => `「${s.title}」`).join('')})});
    }
    const tools = mine(rigTools);
    if (tools.length) {
        out.push({where: i18nT('装配编辑器'), what: i18nT('已添加{p}工具', {p: tools.map(t => `「${t.label}」`).join('')})});
    }
    const layers = mine(costumeLayers);
    if (layers.length) {
        out.push({where: i18nT('造型编辑器'), what: i18nT('已添加{p}图层', {p: layers.map(t => `「${t.label}」`).join('')})});
    }
    const cats = mine(blockCategories);
    if (cats.length) {
        out.push({where: i18nT('积木栏'), what: i18nT('「引擎」组已添加{p}', {p: cats.map(c => c.label).join('、')})});
    }
    const kinds = mine(assetKinds);
    if (kinds.length) {
        out.push({where: i18nT('资源'), what: i18nT('多了{p}一类', {p: kinds.map(k => `「${k.label}」`).join('')})});
    }
    const eds = mine(editors);
    const panels = mine(panelExtras);
    if (eds.length || panels.length) {
        out.push({where: i18nT('窗口'), what: [...eds.map(e => (typeof e.title === 'string' ? e.title : e.id)), ...panels.map(p => p.title)].join('、')});
    }
    const dbg = mine(debugRows);
    if (dbg.length) {
        out.push({where: i18nT('调试'), what: i18nT('「引擎」页已添加{p}', {p: dbg.map(d => d.label).join('、')})});
    }
    const slots = contributions.filter(c => c.pluginId === pluginId);
    if (slots.length) {
        out.push({where: i18nT('已有界面'), what: i18nT('已修改 {length} 处', {length: slots.length})});
    }
    return out;
};
