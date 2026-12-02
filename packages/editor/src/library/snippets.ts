import {useSyncExternalStore} from 'react';
import {engine} from '@/vm/engine';
import {canEdit as canEditCollab} from '@/collab/session';
import {toast} from '@/ui/toast';
import {drawBlock} from '@/blocks/blockThumbs';
import {blocklyColours} from '@/blocks/colours';
import {loadBlockly} from '@/blocks/loadBlockly';
import {forEachWorkspace} from '@/blocks/dragBridge';
import {notifySourcesChanged} from '@/blocks/dynamicCategories';
import {refreshLibrary, type EntryView} from './useLibrary';
import {setSelectedId} from './session';
import {
    procedureName, rebindSnippetProcedures, shareSnippetGlobals, snippetProcedures,
    type ProcedureRename
} from './snippetProcedures';
import {t} from '@/i18n';

/**
 * 代码片段：把一段积木存进资源库，以后拖出来接着用。
 *
 * **存在哪** —— 存成 Gandi 的作品级 JSON 资源（`runtime.gandi.assets`），文件名一律带
 * `snippets/` 前缀。这么放是为了零 VM 改动：它跟着作品一起保存、一起进 sb3，老编辑器
 * 打开也只是多几个看不懂的 JSON 文件，不会丢也不会炸。
 *
 * 前缀里那个斜杠是故意的：文件面板的 `checkName` 不许名字里出现 `/`，所以用户自己建的
 * JSON 永远撞不进这个命名空间；反过来，资源面板把带前缀的 JSON 从「文件」那一类里摘
 * 出来改叫「代码」，两边就不会互相看见。
 *
 * **存什么** —— `{version, name, xml, blocks, label, extensions}`。真相是 `xml`
 * （`Blockly.Xml.blockToDom` 的原文，已经去掉 id 和坐标），其余几项是为了不开 Blockly
 * 也能写出瓦片副标题而顺手记下来的。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 片段文件名的前缀；名字里的 `/` 用户打不出来，所以这一片命名空间是我们独占的。 */
export const SNIPPET_PREFIX = 'snippets/';

/** 片段存成哪种 Gandi 资源。 */
const SNIPPET_FORMAT = 'json';

const VERSION = 1;

export interface Snippet {
    version: number;
    name: string;
    /** 一段积木的 XML，外面没有 `<xml>` 壳。 */
    xml: string;
    /** 积木数（不含影子块），瓦片副标题用。 */
    blocks: number;
    /** 首块的人话，起名和缩略图都画不出来时的兜底。 */
    label: string;
    /** 用到的扩展 id，拖出来之前先把它们装上。 */
    extensions: string[];
}

/* ---- 名字 ------------------------------------------------------------------ */

/** 这个 Gandi 资源是不是一个片段。 */
export const isSnippetName = (name: string, dataFormat: string): boolean =>
    dataFormat === SNIPPET_FORMAT && name.startsWith(SNIPPET_PREFIX);

/** 去掉前缀之后给人看的名字。 */
export const snippetDisplayName = (name: string): string =>
    (name.startsWith(SNIPPET_PREFIX) ? name.slice(SNIPPET_PREFIX.length) : name);

const vm = (): Any => engine.vm;

/** 已经占掉的显示名。 */
const takenNames = (): Set<string> => {
    const out = new Set<string>();
    try {
        for (const file of (vm().runtime?.gandi?.assets ?? []) as Any[]) {
            if (isSnippetName(String(file?.name ?? ''), String(file?.dataFormat ?? ''))) {
                out.add(snippetDisplayName(String(file.name)));
            }
        }
    } catch {
        // 作品还没装好，那就一个都没占。
    }
    return out;
};

/** 名字被占了就往后编号；`/` 换成 `-`，否则它会在前缀底下再开一层。 */
const freeName = (wanted: string): string => {
    const stem = wanted.replace(/\//g, '-').trim() || t('代码片段');
    const taken = takenNames();
    if (!taken.has(stem)) {
        return stem;
    }
    for (let n = 2; ; n++) {
        const next = `${stem}${n}`;
        if (!taken.has(next)) {
            return next;
        }
    }
};

/* ---- XML ------------------------------------------------------------------- */

/*
 * 核心积木的 opcode 前缀，照 sb3.js 的 CORE_EXTENSIONS 抄。
 * 不在这张表里的前缀就是扩展 id —— 片段落地之前要先把它装上。
 */
const CORE_PREFIXES = new Set([
    'argument', 'colour', 'control', 'data', 'event', 'looks', 'math',
    'motion', 'operator', 'procedures', 'sensing', 'sound', 'ccw'
]);

const parseXml = (xml: string): Element | null => {
    try {
        const doc = new DOMParser().parseFromString(`<xml>${xml}</xml>`, 'text/xml');
        if (doc.getElementsByTagName('parsererror').length) {
            return null;
        }
        return doc.documentElement;
    } catch {
        return null;
    }
};

/**
 * 存进去之前把 XML 收拾干净：清掉 id 和坐标，摘掉注释。
 *
 * 只清 `block` / `shadow` 上的 —— `<field>` 的 id 是变量 id，清了这段积木就找不到它
 * 引用的变量了（跟 `blocks/comments/content.ts` 的 `tidyXml` 同一条规矩）。坐标落地时
 * 按落点重算，id 交给 Blockly 现生成，留着反而会跟工作区里的原块撞号。
 */
const tidy = (root: Element): void => {
    for (const el of Array.from(root.querySelectorAll('block, shadow'))) {
        el.removeAttribute('id');
        el.removeAttribute('x');
        el.removeAttribute('y');
    }
    for (const c of Array.from(root.querySelectorAll('comment'))) {
        c.remove();
    }
};

/** 积木数与用到的扩展。 */
const surveyXml = (root: Element): {blocks: number; extensions: string[]} => {
    const blocks = root.querySelectorAll('block').length;
    const extensions = new Set<string>();
    for (const el of Array.from(root.querySelectorAll('block, shadow'))) {
        const type = el.getAttribute('type') ?? '';
        const at = type.indexOf('_');
        if (at <= 0) {
            continue;
        }
        const prefix = type.slice(0, at).replace(/[^\w\-.]/g, '-');
        if (!CORE_PREFIXES.has(prefix)) {
            extensions.add(prefix);
        }
    }
    return {blocks, extensions: [...extensions]};
};

/** 这段 XML 里有哪些积木类型，Blockly 认不认得。 */
const typesOf = (root: Element): string[] => {
    const out = new Set<string>();
    for (const el of Array.from(root.querySelectorAll('block, shadow'))) {
        const type = el.getAttribute('type');
        if (type) {
            out.add(type);
        }
    }
    return [...out];
};

const serialize = (el: Element): string => new XMLSerializer().serializeToString(el);

/* ---- 读 -------------------------------------------------------------------- */

/*
 * 按 assetId 缓存解析结果。
 *
 * assetId 是内容的 md5，内容一改就换一个 key，所以缓存不会过期；一屏几十张瓦片，每次
 * 重画都 JSON.parse 一遍不值得。
 */
const CACHE_MAX = 400;
const parsed = new Map<string, Snippet | null>();

const remember = <T>(cache: Map<string, T>, key: string, value: T): T => {
    if (cache.size >= CACHE_MAX) {
        // Map 是插入序的，删最早那个就是最朴素的 LRU 近似。
        const oldest = cache.keys().next().value;
        if (typeof oldest === 'string') {
            cache.delete(oldest);
        }
    }
    cache.set(key, value);
    return value;
};

const normalise = (raw: Any, fallbackName: string): Snippet | null => {
    if (!raw || typeof raw !== 'object' || typeof raw.xml !== 'string' || !raw.xml.trim()) {
        return null;
    }
    const survey = parseXml(raw.xml);
    const counted = survey ? surveyXml(survey) : {blocks: 0, extensions: [] as string[]};
    return {
        version: Number(raw.version) || VERSION,
        name: String(raw.name ?? fallbackName),
        xml: raw.xml,
        blocks: Number(raw.blocks) || counted.blocks,
        label: String(raw.label ?? ''),
        extensions: Array.isArray(raw.extensions) ?
            raw.extensions.map(String) : counted.extensions
    };
};

/** 一个片段的内容；不是片段、读不出来、内容坏了都返回 null。 */
export const readSnippet = (entryId: string): Snippet | null => {
    let file: Any = null;
    try {
        file = vm().runtime?.getGandiAssetById?.(entryId) ?? null;
    } catch {
        file = null;
    }
    if (!file) {
        return null;
    }
    const key = String(file.assetId ?? '');
    if (key && parsed.has(key)) {
        return parsed.get(key) ?? null;
    }
    let got: Snippet | null = null;
    try {
        const text = String(file.asset?.decodeText?.() ?? '');
        got = normalise(JSON.parse(text), snippetDisplayName(String(file.name ?? '')));
    } catch {
        // 不是我们写的 JSON，或者字节还没到。
        got = null;
    }
    if (key) {
        remember(parsed, key, got);
    }
    return got;
};

/**
 * 一条 file 投影改写成「代码」条目。
 *
 * 只改类型、名字和 meta —— id / assetId / 字节还是那个 Gandi 资源的，所以改名和删除照旧
 * 走 `renameGandiAssetById` / `deleteGandiAssetById` 那条路。
 */
export const asScriptEntry = (view: EntryView): EntryView => {
    const snippet = readSnippet(view.id);
    return {
        ...view,
        type: 'script',
        name: snippetDisplayName(view.name),
        folder: '',
        uses: null,
        meta: {
            size: view.meta?.size ?? view.size,
            blocks: snippet?.blocks ?? 0,
            label: snippet?.label ?? ''
        },
        // 读不出内容的片段是坏的：拖出来只会得到一段空白。
        broken: view.broken || !snippet
    };
};

/* ---- 写 -------------------------------------------------------------------- */

const write = (name: string, snippet: Snippet): string | null => {
    const fileName = `${SNIPPET_PREFIX}${name}`;
    const assetType = engine.storage.AssetType.Json;
    if (!assetType) {
        toast.error('这个版本的引擎没有 JSON 资源类型');
        return null;
    }
    try {
        vm().createGandiAssetFile(fileName, assetType, JSON.stringify(snippet));
    } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        return null;
    }
    // createGandiAssetFile 不返回建好的东西，只能按文件名再问一次。
    const made = vm().runtime?.getGandiAssetFile?.(`${fileName}.${SNIPPET_FORMAT}`);
    refreshLibrary();
    return made?.id ? String(made.id) : null;
};

/**
 * 把一段积木存成片段，返回新条目的 id。
 *
 * `name` 不给就按 `label`（首块的人话）起，重名自动编号 —— 从工作区拖进资源库那一路不该
 * 为了一个名字再弹一次框。
 */
export const saveSnippetFromXml = (xml: string, name?: string, label?: string): string | null => {
    const root = parseXml(xml);
    if (!root || !root.firstElementChild) {
        toast.error('这段积木读不出来');
        return null;
    }
    /*
     * 自制积木的定义照存 —— 连着它的原型块（proccode / 参数 / warp / isglobal 都在那上
     * 面），以及选区里一并带到的调用块。重名不在这儿拦：存的时候还不知道这段积木以后会
     * 落到哪个角色身上，而那才是「同名」有没有意义的地方。落地那一刻再算，见
     * `snippetProcedures.ts`。
     */
    tidy(root);
    const {blocks, extensions} = surveyXml(root);
    // `<xml>` 壳不存：它只是解析时套上去的。
    const body = Array.from(root.children).map(serialize).join('');
    const title = freeName((name ?? label ?? '').trim() || t('代码片段'));
    const id = write(title, {
        version: VERSION,
        name: title,
        xml: body,
        blocks,
        label: (label ?? '').trim(),
        extensions
    });
    if (id) {
        // 刚进来的那一条选中：面板里一眼能看见它去了哪儿。
        setSelectedId(id);
        toast.success(t('已添加到资源库'));
    }
    return id;
};

/** 改名：库里显示的是去掉前缀的名字，存回去要再加上。 */
export const renameSnippet = (entryId: string, name: string): boolean => {
    const next = name.replace(/\//g, '-').trim();
    if (!next) {
        return false;
    }
    const snippet = readSnippet(entryId);
    try {
        const file = vm().runtime?.getGandiAssetById?.(entryId);
        if (file && snippetDisplayName(String(file.name)) === next) {
            return true;
        }
        // VM 撞名时抛的是英文原文，先自己挡一道。
        if (takenNames().has(next)) {
            toast.error('已经有同名片段了');
            return false;
        }
        vm().renameGandiAssetById(entryId, `${SNIPPET_PREFIX}${next}`);
        // 内容里也记着名字，导出的 JSON 才是自解释的；改完 assetId 变了，缓存自然失效。
        if (snippet) {
            vm().updateGandiAssetData(
                `${SNIPPET_PREFIX}${next}.${SNIPPET_FORMAT}`,
                JSON.stringify({...snippet, name: next})
            );
        }
        refreshLibrary();
        return true;
    } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        return false;
    }
};

/* ---- 缩略图 ---------------------------------------------------------------- */

export interface SnippetThumb {
    /** 一份离屏画好的积木 SVG；用之前先 clone。 */
    node: SVGGElement;
    x: number;
    y: number;
    width: number;
    height: number;
}

/*
 * 同样按 assetId 缓存：建离屏工作区、造一串真积木、量一次 bbox，哪一样都不便宜，而滚过
 * 一遍网格会把每张瓦片问上好几遍。缓存里存 null 表示「画不出来」，免得反复重试。
 */
const thumbs = new Map<string, SnippetThumb | null>();
const building = new Set<string>();
let thumbVersion = 0;
const thumbListeners = new Set<() => void>();

const announceThumbs = (): void => {
    thumbVersion += 1;
    for (const fn of [...thumbListeners]) {
        fn();
    }
};

const buildThumb = (key: string, xml: string): void => {
    const Blockly = (window as Any).Blockly;
    if (!Blockly) {
        // 还没开过积木面板。装好了再来一遍，瓦片会自己重画。
        loadBlockly()
            .then(() => {
                building.delete(key);
                announceThumbs();
            })
            .catch(() => {
                building.delete(key);
                remember(thumbs, key, null);
            });
        return;
    }
    const root = parseXml(xml);
    const first = root?.firstElementChild ?? null;
    building.delete(key);
    if (!first) {
        remember(thumbs, key, null);
        announceThumbs();
        return;
    }
    let made: SnippetThumb | null = null;
    // 用到的扩展没装时 domToBlock 会抛，drawBlock 自己接住了，这里得到 null。
    const drawn = drawBlock(Blockly, blocklyColours(), first);
    if (drawn) {
        /*
         * 克隆再收。
         *
         * drawBlock 交出来的是共享离屏工作区里那块积木自己的节点；直接留着它再 dispose，
         * 手上剩的就是一个已经被摘掉的空壳。渐变和滤镜按 id 引用，同一个文档里到处都
         * 解析得到，所以克隆挂到别处照样画得对。
         */
        made = {
            node: drawn.node.cloneNode(true) as SVGGElement,
            x: drawn.x,
            y: drawn.y,
            width: drawn.width,
            height: drawn.height
        };
        drawn.dispose();
    }
    remember(thumbs, key, made);
    announceThumbs();
};

/**
 * 一个片段画成什么样；还没画好返回 null，画好了会通知重渲染。
 *
 * 画这件事推到下一个 tick：它要在离屏工作区里造一串真积木、量一次 bbox，摊在渲染途中会
 * 让一屏瓦片一起卡住。
 */
export const snippetThumb = (entry: EntryView): SnippetThumb | null => {
    const key = entry.assetId;
    if (!key) {
        return null;
    }
    if (thumbs.has(key)) {
        return thumbs.get(key) ?? null;
    }
    if (!building.has(key)) {
        const snippet = readSnippet(entry.id);
        if (!snippet) {
            remember(thumbs, key, null);
            return null;
        }
        building.add(key);
        window.setTimeout(() => buildThumb(key, snippet.xml), 0);
    }
    return null;
};

const subscribeThumbs = (fn: () => void): (() => void) => {
    thumbListeners.add(fn);
    return () => {
        thumbListeners.delete(fn);
    };
};

/** 瓦片用：画好之前给 null，画好了自己重渲染一次。 */
export const useSnippetThumb = (entry: EntryView): SnippetThumb | null => {
    useSyncExternalStore(subscribeThumbs, () => thumbVersion);
    return snippetThumb(entry);
};

/* ---- 拖出去：落进工作区 -------------------------------------------------------- */

/** 屏幕点 → 工作区坐标（照 `blocks/comments/snippetDom.ts`）。 */
const toWorkspace = (ws: Any, clientX: number, clientY: number): {x: number; y: number} | null => {
    const ctm = ws?.getCanvas?.()?.getScreenCTM?.();
    if (!ctm) {
        return null;
    }
    const det = ((ctm.a * ctm.d) - (ctm.b * ctm.c)) || 1;
    const dx = clientX - ctm.e;
    const dy = clientY - ctm.f;
    return {
        x: ((dx * ctm.d) - (dy * ctm.c)) / det,
        y: ((dy * ctm.a) - (dx * ctm.b)) / det
    };
};

/** 缺哪些扩展；已经装上的不算。 */
const missingExtensions = (ids: string[]): string[] => {
    const manager = vm().extensionManager;
    if (!manager?.isExtensionLoaded) {
        return [];
    }
    return ids.filter(id => {
        try {
            return !manager.isExtensionLoaded(id);
        } catch {
            return false;
        }
    });
};

/** 一个工作区画的是哪个角色；积木栏和不认识的工作区都是空。 */
const targetOfWorkspace = (ws: Any): string => {
    let found = '';
    forEachWorkspace((workspace: Any, targetId: string | null) => {
        if (!found && workspace === ws && targetId) {
            found = targetId;
        }
    });
    return found;
};

/** 自动改名要说一声：用户挑的名字没了，得知道现在叫什么。 */
const tellRenames = (renames: ProcedureRename[]): void => {
    for (const {to} of renames) {
        toast.info(`已改名为「${procedureName(to)}」，避免和已有的自制积木重名`);
    }
};

/**
 * 把一个片段放进工作区。
 *
 * 走 Blockly 而不是 `vm.shareBlocksToTarget`：只有前者认 XML 里的 x / y，而「落在你松手
 * 的地方」正是拖这一下的全部意义；而且积木在工作区里生出来，创建事件会经过面板自己的
 * 监听器 —— 归到当前积木页、转发给 VM、镜像到同一页的另一个面板，一样都不会漏。
 *
 * `at` 是松手时的屏幕坐标，不给（双击打开）就落在视口左上角往里一点。
 */
export const insertSnippet = async (
    entryId: string, ws: Any, at?: {clientX: number; clientY: number}
): Promise<boolean> => {
    const snippet = readSnippet(entryId);
    if (!snippet) {
        toast.error('这个片段读不出来');
        return false;
    }
    return insertBlocksXml(snippet.xml, ws, at, snippet.extensions);
};

/**
 * 把一段积木 XML 放进工作区，落在指定的那一点。
 *
 * 资源库的片段走这里，拖一个 SVG 文件进来（见 blocks/exportBlock）也走这里 —— 两边
 * 要办的事一模一样：缺的扩展先装、撞名的自制积木改名、新变量补一条事件、整段算一次
 * 撤销。
 *
 * @param xml 一段或几段积木的 XML（`<xml>` 根）。
 * @param ws 落到哪个工作区。
 * @param at 松手时的屏幕坐标；不给就落在视口左上角往里一点。
 * @param extensions 这段积木用到的扩展 id，缺的会先装上。
 * @returns 放进去了没有。
 */
export const insertBlocksXml = async (
    xml: string, ws: Any, at?: {clientX: number; clientY: number}, extensions?: string[]
): Promise<boolean> => {
    if (!canEditCollab('edit.blocks')) return false;
    const snippet = {xml, extensions: extensions ?? []};
    const Blockly = (window as Any).Blockly;
    if (!Blockly || !ws) {
        toast.error('积木还没准备好');
        return false;
    }
    // 缺的扩展先装上，不然 domToBlock 会在半路抛，工作区里留下半段积木。
    const missing = missingExtensions(snippet.extensions);
    if (missing.length) {
        const id = toast.loading(t('正在准备所需扩展…'));
        try {
            await Promise.all(missing.map(ext => vm().extensionManager.loadExtensionURL(ext)));
            toast.dismiss(id);
        } catch {
            toast.error('这段积木用到的扩展装不上', {id});
            return false;
        }
    }
    const dom = parseXml(snippet.xml);
    const root = dom?.firstElementChild as Element | null;
    if (!dom || !root) {
        toast.error('这个片段读不出来');
        return false;
    }
    const unknown = typesOf(dom).filter(type => !Blockly.Blocks[type]);
    if (unknown.length) {
        toast.error(`这个作品里没有「${unknown[0]}」这种积木`);
        return false;
    }
    // 没有落点（双击打开）就放在视口左上角往里一点，同一套换算，不另算一遍。
    const box = ws.getParentSvg?.()?.getBoundingClientRect?.();
    const spot = (at ? toWorkspace(ws, at.clientX, at.clientY) : null) ??
        (box ? toWorkspace(ws, box.left + 60, box.top + 60) : null) ??
        {x: 0, y: 0};
    // 一段一段地摆：一个片段可以有好几段（定义多半连着它的调用块一起存），后面的往下
    // 错开，不然它们全落在同一个点上、叠成一摞。
    Array.from(dom.children).forEach((stack, index) => {
        stack.setAttribute('x', String(Math.round(spot.x)));
        stack.setAttribute('y', String(Math.round(spot.y) + (index * 320)));
    });
    /*
     * 片段里的自制积木定义撞上落点角色已有的，就地改名。
     *
     * 改的是还没落地的 DOM，所以工作区里从头到尾只出现过改好的那一份 —— 先放进去再改
     * 的话，中间那一瞬是两个同名定义，Blockly 和 VM 都会按 proccode 认错人。
     */
    const renames = rebindSnippetProcedures(dom, targetOfWorkspace(ws));
    /*
     * 落地之前记下工作区已有哪些变量。
     *
     * `domToBlock` 是关着事件建积木的（建完只补一条 create），而片段里引用了一个这个作品
     * 没有的变量时，正是在那段静默里 `getOrCreateVariablePackage` 顺手把变量建了出来 ——
     * Blockly 这边有了，VM 那边一无所知，积木就指着一个不存在的变量 id。补一条 var_create
     * 事件，面板的变量监听器会把它转给 VM。
     */
    const before = new Set<string>(
        (ws.getAllVariables?.() ?? []).map((v: Any) => String(v.getId?.() ?? ''))
    );
    if (!canEditCollab('edit.blocks')) return false;
    try {
        // 一组事件：撤销一次就把整段收回去，而不是一块一块往回退。
        Blockly.Events.setGroup(true);
        try {
            Blockly.Xml.domToWorkspace(dom, ws);
            for (const v of (ws.getAllVariables?.() ?? []) as Any[]) {
                if (!before.has(String(v.getId?.() ?? ''))) {
                    Blockly.Events.fire(new Blockly.Events.VarCreate(v));
                }
            }
            // 全局定义要让别的角色的积木栏也列出来；这一条也在组里，撤销一起回去。
            shareSnippetGlobals(dom, ws);
        } finally {
            Blockly.Events.setGroup(false);
        }
    } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        return false;
    }
    if (snippetProcedures(dom).length) {
        // 积木栏的「我的积木」那一类是照工作区现算的，得让它重画一次。
        notifySourcesChanged();
    }
    tellRenames(renames);
    return true;
};

/**
 * 把一个片段放进某个角色（详情栏的「用到角色…」走这条）。
 *
 * 和 `insertSnippet` 分开：那条要的是「落在你松手的地方」，所以必须有一个活的工作区；
 * 这条选的是角色，工作区可能根本没开着（选的是别的角色，甚至是舞台）。所以走 VM 的
 * `shareBlocksToTarget` —— 它认的是 VM 的积木对象，不需要 Blockly 在场，落点由 VM 自己
 * 找一块空地。
 *
 * XML 要先经 `vm.xmlAdapter` 转成 VM 的形状（跟工作区把积木拖到别的角色上是同一条路，
 * 见 blocks/shareToSprite.ts）。
 */
export const insertSnippetIntoTarget = async (
    entryId: string, targetId: string
): Promise<boolean> => {
    if (!canEditCollab('edit.blocks')) return false;
    const snippet = readSnippet(entryId);
    if (!snippet) {
        toast.error('这个片段读不出来');
        return false;
    }
    const machine = vm();
    const target = machine.runtime.getTargetById(targetId) ||
        machine.runtime.scenes?.getTargetInAnyScene?.(targetId);
    if (!target) {
        toast.error('角色不在当前场景');
        return false;
    }
    // 缺的扩展先装，不然积木落进去是一堆认不出来的 opcode。
    const missing = missingExtensions(snippet.extensions);
    if (missing.length) {
        const id = toast.loading(t('正在准备所需扩展…'));
        try {
            await Promise.all(missing.map(ext => machine.extensionManager.loadExtensionURL(ext)));
            toast.dismiss(id);
        } catch {
            toast.error('这段积木用到的扩展装不上', {id});
            return false;
        }
    }
    const dom = parseXml(snippet.xml);
    const root = dom?.firstElementChild as Element | null;
    if (!dom || !root) {
        toast.error('这个片段读不出来');
        return false;
    }
    /*
     * 落在空地上。
     *
     * VM 的 shareBlocksToTarget 会照抄 x / y，不给的话所有片段都堆在原点上、叠成一摞。
     * 现有积木的右边空一段，够看出来是新来的一段。
     */
    let right = 0;
    let top = Infinity;
    for (const block of Object.values(target.blocks._blocks ?? {}) as Any[]) {
        if (block && block.topLevel) {
            right = Math.max(right, Number(block.x) || 0);
            top = Math.min(top, Number(block.y) || 0);
        }
    }
    const spotX = Math.round(right + 320);
    const spotY = Math.round(Number.isFinite(top) ? top : 40);
    // 跟拖进工作区那条一样：撞名的定义先改好，再落地。
    const renames = rebindSnippetProcedures(dom, targetId);
    try {
        /*
         * 递进去的是那块**积木**，不是外面的 `<xml>` 壳。
         *
         * VM 的 adapter 把 `e.xml.outerHTML` 重新解析一遍，然后只认最外层名字叫
         * block / shadow / custom-frame 的节点；把壳递进去，它看到的是一个叫 xml 的
         * 节点，一块积木都认不出来，静默返回空数组。
         *
         * 一段一段地递：一个片段可以有好几段（定义存下来时多半连着它的调用块一起），
         * 只递第一段的话剩下的悄悄没了。往下错开一点，免得叠在一起。
         */
        const blocks: Any[] = [];
        Array.from(dom.children).forEach((stack, index) => {
            stack.setAttribute('x', String(spotX));
            stack.setAttribute('y', String(spotY + (index * 320)));
            const got = machine.xmlAdapter(stack);
            if (got) {
                blocks.push(...got);
            }
        });
        if (!blocks.length) {
            toast.error('这个片段读不出来');
            return false;
        }
        if (!canEditCollab('edit.blocks')) return false;
        await machine.shareBlocksToTarget(blocks, targetId);
        if (snippetProcedures(dom).length) {
            // proccode 是 VM 每一层缓存的键，多了一个定义不清一遍，调用还是找不到它。
            target.blocks?.resetCache?.();
            // 落点角色多半没打开，没有工作区替它登记全局积木，所以这条不给工作区。
            shareSnippetGlobals(dom, null);
            notifySourcesChanged();
        }
        machine.refreshWorkspace?.();
        tellRenames(renames);
        return true;
    } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        return false;
    }
};

/* ---- 拖进来：从工作区拖到资源库 -------------------------------------------------- */

/*
 * 从工作区拖一段积木出来不是 HTML5 拖放 —— Blockly 全程用指针事件，落点收不到
 * dragover / drop。所以照 `blocks/shareToSprite.ts` 的老办法：拖出工作区时跟着指针记
 * 位置，松手时问文档「指针底下是谁」。
 *
 * `[data-snippet-drop]` 是给面板显式声明落点用的；`.lib`（资源面板的根）写在这里当兜底
 * —— 面板那几个文件这一版不归这边改，没有兜底的话「拖进来」就得等那边加上属性才活。
 */
const DROP_SELECTOR = '[data-snippet-drop], .lib';

let carrying = false;
let pointerX = -1;
let pointerY = -1;
let over = false;
const hoverListeners = new Set<(over: boolean) => void>();

const announceHover = (next: boolean): void => {
    if (next === over) {
        return;
    }
    over = next;
    for (const fn of [...hoverListeners]) {
        fn(over);
    }
};

/** 拖着一段积木、指针正落在资源面板上时为 true；面板据此把落点亮起来。 */
export const onSnippetDropHover = (fn: (over: boolean) => void): (() => void) => {
    hoverListeners.add(fn);
    fn(over);
    return () => {
        hoverListeners.delete(fn);
    };
};

const dropTargetUnder = (x: number, y: number): boolean => {
    if (x < 0 && y < 0) {
        return false;
    }
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    return !!el?.closest?.(DROP_SELECTOR);
};

/*
 * 指针位置一直记着，`elementFromPoint` 只在拖着东西的时候问。
 *
 * 位置不能等到 `dragOutside` 来了才开始记：Blockly 的事件是攒着到下一个 tick 才派发的，
 * 一路拖出来立刻松手的话，两条事件会在松手之后才一起到，那时候指针早就不动了 —— 记晚了
 * 就等于没记。而 `elementFromPoint` 每帧问一次不便宜，那个才要 gate。
 */
const trackPointer = (e: PointerEvent | MouseEvent): void => {
    pointerX = e.clientX;
    pointerY = e.clientY;
    if (carrying) {
        announceHover(dropTargetUnder(pointerX, pointerY));
    }
};

let tracking = false;
const startTracking = (): void => {
    if (tracking) {
        return;
    }
    tracking = true;
    // 捕获阶段：拖动是 Blockly 的指针手势，不冒泡到 React。
    window.addEventListener('pointermove', trackPointer, true);
    window.addEventListener('mousemove', trackPointer, true);
    window.addEventListener('pointerup', trackPointer, true);
    window.addEventListener('mouseup', trackPointer, true);
};

/**
 * 工作区里的一个 Blockly 事件；每个积木面板把自己的事件都递过来。
 *
 * `dragOutside` 说「这一下拖到编辑器外面了」（落点亮起来靠它），`endDrag` 带着这段积木
 * 的 XML —— `Blockly.Events.EndBlockDrag` 在构造时就把快照拍好了，所以晚一点收到也还是
 * 对的。要不要存，只看 `e.isOutside` 和松手时指针在谁身上，不看 `carrying`：后者依赖
 * `dragOutside` 先到，而那个顺序保证不了。
 */
export const noteWorkspaceEvent = (e: Any): void => {
    if (!e) {
        return;
    }
    startTracking();
    if (e.type === 'dragOutside') {
        carrying = !!e.isOutside;
        if (!carrying) {
            announceHover(false);
        }
        return;
    }
    if (e.type !== 'endDrag') {
        return;
    }
    const wasOver = !!e.isOutside && dropTargetUnder(pointerX, pointerY);
    carrying = false;
    announceHover(false);
    if (!wasOver || !e.xml) {
        return;
    }
    const Blockly = (window as Any).Blockly;
    let label = '';
    try {
        const ws = Blockly?.Workspace?.getById?.(e.workspaceId);
        label = String(ws?.getBlockById?.(e.blockId)?.toString?.(24) ?? '');
    } catch {
        label = '';
    }
    const xml = typeof e.xml === 'string' ? e.xml : Blockly?.Xml?.domToText?.(e.xml);
    if (xml) {
        saveSnippetFromXml(String(xml), undefined, label);
    }
};
