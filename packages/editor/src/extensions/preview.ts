import {engine} from '@/vm/engine';
import {createPreviewVm} from '@/vm/previewVm';
import {loadBlockly} from '@/blocks/loadBlockly';
import {installExtensionBlocks, withTemporaryCategory} from '@/blocks/extensions';
import makeToolboxXML from '@/blocks/makeToolboxXml.js';
import {t} from '@/i18n';
import {ENGINE_EXTENSIONS, type ExtensionEntry} from './catalogue';

/**
 * 扩展库详情里的「这个扩展有哪些积木」。
 *
 * 已经装进作品的，问作品的 VM 就行。没装的得把扩展实例化一遍才知道（`getInfo()` 是实例
 * 方法），而那一步绝不能发生在作品的 VM 里：积木栏会多一类、作品会变脏、存档会多一条依赖。
 * 所以没装的去问 vm/previewVm 里另起的一次性 VM —— 作品的 VM 一个字节都不碰。
 *
 * 但另起的 VM 不是沙箱，扩展代码照样在本页里跑。所以按**代码是谁写的**分：
 *
 *   installed      已经装了：作品的真积木。
 *   interpolation  插值不是扩展，是引擎自带的一类积木：直接取积木栏的清单。
 *   builtin        VM 内置的（原版 11 个、场景、地图）：跟编辑器一起发，直接预览。
 *   engine         引擎三件套：同上，是编辑器自己带的包。
 *   official       Gandi 官方扩展服务里归在「Gandi 扩展」的：那份脚本编辑器本来就加载了，
 *                  只是把其中一个实例化；它们的作者是我们。
 *   locked         其余的 —— 社区、实验性、开发中、自己填网址的：别人写的代码，**打开详情
 *                  不能替人运行**。写「安装后可预览」，装了就是真积木。不提供「点一下
 *                  先加载」的口子：没有真正的隔离（沙箱 iframe）就不该跑，见下面的取舍。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type PreviewPlan =
    'installed' | 'interpolation' | 'builtin' | 'engine' | 'official' | 'locked';

export type PreviewItem =
    | {kind: 'block'; xml: Element}
    | {kind: 'label'; text: string}
    | {kind: 'button'; text: string};

export interface PreviewData {
    items: PreviewItem[];
    /** 积木的块数（不含标题和按钮）。 */
    blocks: number;
    /**
     * 画积木期间让它们有定义，出来时还原。同步调用；installed / interpolation 本来就有定义，
     * 直接执行。
     */
    withDefinitions: <T>(fn: () => T) => T;
    /** 用完交还：销毁预览 VM。多调几次没关系。 */
    dispose: () => void;
}

/** 谁的代码可以不经点击就跑；见文件头。 */
const AUTO_TAGS = new Set(['gandi', 'scratch']);

export const previewPlan = (entry: ExtensionEntry, installed: boolean): PreviewPlan => {
    if (entry.id === 'interpolation') {
        return 'interpolation';
    }
    if (!entry.id || entry.promptForUrl) {
        return 'locked';
    }
    if (installed) {
        return 'installed';
    }
    const manager = engine.vm.extensionManager;
    if (manager.isBuiltinExtension?.(entry.id)) {
        return 'builtin';
    }
    if (ENGINE_EXTENSIONS.some(e => e.id === entry.id && e.extensionURL)) {
        return 'engine';
    }
    if (manager._officialExtensionInfo?.[entry.id] && !manager._customExtensionInfo?.[entry.id] &&
        AUTO_TAGS.has(entry.tag)) {
        return 'official';
    }
    return 'locked';
};

/** `%{BKY_xxx}` 这种消息引用换成当前语言的字。 */
const readable = (blockly: Any, text: string): string => {
    try {
        return blockly.utils.replaceMessageReferences(text);
    } catch {
        return text.replace(/%\{BKY_([A-Za-z0-9_]+)\}/g, (all, key: string) => blockly.Msg?.[key] ?? all);
    }
};

/** 一个 `<category>` 摊成一串：积木、分节标题、按钮；分隔线不要。 */
const itemsOf = (blockly: Any, categoryXml: string): PreviewItem[] => {
    const doc = new DOMParser().parseFromString(categoryXml, 'text/xml');
    if (doc.querySelector('parsererror') || !doc.documentElement) {
        throw new Error(t('无法读取积木清单'));
    }
    const items: PreviewItem[] = [];
    for (const node of Array.from(doc.documentElement.children)) {
        const tag = node.tagName.toLowerCase();
        if (tag === 'block') {
            items.push({kind: 'block', xml: node});
        } else if (tag === 'label' || tag === 'button') {
            // 标题后缀 `|fold` / `|fold-closed` 是积木栏折叠用的声明（blocks/foldGroups），不是字
            const text = readable(blockly, node.getAttribute('text') ?? '')
                .replace(/\|fold(-closed)?\s*$/, '').trim();
            if (text) {
                items.push({kind: tag as 'label' | 'button', text});
            }
        }
    }
    return items;
};

const finish = (blockly: Any, categoryXml: string, rest: Omit<PreviewData, 'items' | 'blocks'>): PreviewData => {
    const items = itemsOf(blockly, categoryXml);
    // 开头或连着的标题后面一块积木都没有（积木全被藏了）就不留空标题
    const kept = items.filter((item, i) => item.kind !== 'label' || items[i + 1]?.kind === 'block');
    const blocks = kept.filter(item => item.kind === 'block').length;
    if (blocks === 0) {
        throw new Error(t('此扩展没有可预览的积木'));
    }
    return {items: kept, blocks, ...rest};
};

const nothing = (): void => undefined;
const direct = <T>(fn: () => T): T => fn();

const fromProject = async (entry: ExtensionEntry): Promise<PreviewData> => {
    const blockly = await loadBlockly() as Any;
    const runtime = engine.vm.runtime;
    const find = (): Any => (runtime.getBlocksXML?.() ?? []).find((c: Any) => c.id === entry.id);
    /*
     * 刚装上的那一刻，「已装」的名单先于积木清单更新（走异步注册的扩展：先记下已装、
     * 再取元数据）。等一小会儿而不是马上报错。
     */
    let category = find();
    for (let wait = 0; !category && wait < 12; wait++) {
        await new Promise(resolve => window.setTimeout(resolve, 150));
        category = find();
    }
    if (!category) {
        throw new Error(t('积木尚未加载完成'));
    }
    const info = runtime._blockInfo.find((c: Any) => c.id === entry.id);
    const first = info?.blocks?.find((b: Any) => b?.json?.type)?.json?.type;
    if (first && !blockly.Blocks[first]) {
        // 积木面板还没打开过，扩展的积木定义还没交给积木库
        installExtensionBlocks(blockly, engine.vm);
    }
    return finish(blockly, category.xml, {withDefinitions: direct, dispose: nothing});
};

const fromToolbox = async (): Promise<PreviewData> => {
    const blockly = await loadBlockly() as Any;
    const root = new DOMParser().parseFromString(
        makeToolboxXML(false, false, null, [], '', '', ''), 'text/xml').documentElement;
    const category = root.querySelector('category[id="interpolation"]');
    if (!category) {
        throw new Error(t('积木尚未加载完成'));
    }
    return finish(blockly, new XMLSerializer().serializeToString(category),
        {withDefinitions: direct, dispose: nothing});
};

/**
 * 引擎三件套的脚本一加载就会把编辑器那一半（面板、检查器分节）装进编辑器，并往全局放几个
 * 句柄；它们跟着扩展走，不该因为看一眼介绍就留下。进去前记一份，出来时：新增的删掉、被
 * 改过的放回去。只认这几个前缀，别的全局不碰。
 */
const OWN_GLOBALS = /^__(gandi|engine|GANDI)/;

const snapshotGlobals = (): Map<string, unknown> => {
    const win = window as unknown as Record<string, unknown>;
    const seen = new Map<string, unknown>();
    for (const key of Object.getOwnPropertyNames(window)) {
        if (OWN_GLOBALS.test(key)) {
            seen.set(key, win[key]);
        }
    }
    return seen;
};

const restoreGlobals = (before: Map<string, unknown>): void => {
    const win = window as unknown as Record<string, unknown>;
    for (const key of Object.getOwnPropertyNames(window)) {
        if (OWN_GLOBALS.test(key) && !before.has(key)) {
            try {
                delete win[key];
            } catch {
                // 删不掉（不可配置）就算了
            }
        }
    }
    for (const [key, value] of before) {
        if (win[key] !== value) {
            win[key] = value;
        }
    }
};

/** @param target 内置扩展的 id，或引擎包的地址。 */
/** 扩展构造时去摸渲染器而预览 VM 没给（读 runtime.renderer 的某个字段抛的 TypeError）。 */
const neededRenderer = (err: unknown): boolean =>
    // Chrome「Cannot read properties of undefined」、Firefox「x is undefined」、Safari「undefined is not an object」
    err instanceof TypeError && /of (undefined|null)|is (undefined|null)|(undefined|null) is not an object/.test(err.message);

const fromPreviewVm = async (
    entry: ExtensionEntry, target: string, plan: PreviewPlan, aborted: () => boolean
): Promise<PreviewData> => {
    try {
        return await fromPreviewVmOnce(entry, target, plan, aborted, false);
    } catch (err) {
        // 先不给渲染器（大多数扩展用不着，省一个 WebGL 上下文）；是因为它才装不上的，给一个再来
        if (!neededRenderer(err) || aborted()) {
            throw err;
        }
        return fromPreviewVmOnce(entry, target, plan, aborted, true);
    }
};

const fromPreviewVmOnce = async (
    entry: ExtensionEntry, target: string, plan: PreviewPlan, aborted: () => boolean, renderer: boolean
): Promise<PreviewData> => {
    const blockly = await loadBlockly() as Any;
    const preview = createPreviewVm({renderer});
    const globals = snapshotGlobals();
    try {
        // 「原版增强」那几块跟着主 VM 的开关走，不然预览和积木栏对不上
        preview.vm.runtime.enhancedBlocks = engine.vm.runtime.enhancedBlocks;
        await preview.vm.extensionManager.loadExtensionURL(target);
        if (aborted()) {
            throw new Error('aborted');
        }
        const categories: Any[] = preview.vm.runtime._blockInfo ?? [];
        const info = categories.find(c => c.id === entry.id) ?? categories[0];
        if (!info) {
            throw new Error(t('无法获取积木'));
        }
        const category = preview.vm.runtime.getBlocksXML().find((c: Any) => c.id === info.id);
        if (!category) {
            throw new Error(t('无法获取积木'));
        }
        return finish(blockly, category.xml, {
            withDefinitions: fn => withTemporaryCategory(blockly, info, preview.vm.runtime, fn),
            dispose: preview.dispose
        });
    } catch (err) {
        preview.dispose();
        throw err;
    } finally {
        restoreGlobals(globals);
        /*
         * 编辑器那一半：作品里没有这个扩展才撤。作品里有（预览期间刚装上）就是真的在用，
         * 撤了会把它的面板拆掉。
         */
        if (plan === 'engine' && !engine.vm.extensionManager.isExtensionLoaded(entry.id)) {
            (window as unknown as {__gandi3Engine?: {uninstall?: (id: string) => void}})
                .__gandi3Engine?.uninstall?.(entry.id);
        }
    }
};

/**
 * 取一个扩展的积木清单。失败时 reject 一句话（给人看的），不会抛出别的。
 * @param entry 扩展库条目。
 * @param plan `previewPlan` 给的；`locked` 不该走到这里。
 * @param aborted 详情已经关了、或又换了一个扩展：结果没人要，别再往下做。
 */
export const loadPreview = async (
    entry: ExtensionEntry, plan: PreviewPlan, aborted: () => boolean = () => false
): Promise<PreviewData> => {
    switch (plan) {
    case 'installed':
        return fromProject(entry);
    case 'interpolation':
        return fromToolbox();
    case 'builtin':
        return fromPreviewVm(entry, entry.id, plan, aborted);
    case 'engine': {
        const url = ENGINE_EXTENSIONS.find(e => e.id === entry.id)?.extensionURL;
        return fromPreviewVm(entry, url ?? entry.id, plan, aborted);
    }
    case 'official':
        return fromPreviewVm(entry, entry.id, plan, aborted);
    default:
        throw new Error(t('安装后可预览'));
    }
};
