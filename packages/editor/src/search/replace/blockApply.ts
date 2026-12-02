import {engine, targetById} from '@/vm/engine';
import {applyAcross} from '@/blocks/crossTargetEdit';
import {blockMeta} from './blockMeta';
import type {BlockHit} from './blockMatch';
import {t} from '@/i18n';

/**
 * 积木替换的「改」那一半：把确认过的那些积木换掉，整次算一步撤销。
 *
 * ## 为什么整段脚本重建，而不是就地挪指针
 *
 * 一次替换要做的事其实不少：新积木接在旧积木的位置上、旧积木的下半截和肚子接回新积木
 * 身上、被「引用①」搬走的那棵子树跟着过去、剩下的连根拔掉。在 VM 的 `_blocks` 表上挨个
 * 改 `parent` / `next` / `inputs` 是能做，但那是四五处互相牵扯的指针，改漏一处就是一段
 * 认不出主人的孤儿积木 —— 而这个项目在「片段多段丢失」上已经栽过一次。
 *
 * 所以走**整段脚本的 XML**：导出来、在 DOM 上把那一块换掉（接回去只是挪几个节点）、
 * 整段删掉重建。一次替换的两头因此各是一段完整的 XML，撤销就是把另一头再铺一遍 ——
 * 同一份代码，不用写一套反向操作。
 *
 * **新积木沿用被换掉那块的 id**。这不只是省事：工作区那边是靠「这个 id 的积木属于哪
 * 一串脚本」找到要重画哪一段的（`panels/BlocksPanel` 的 `update` 那条路），id 一换，
 * 屏幕上那段旧积木就没人来收了。
 *
 * ## 屏幕上那些工作区
 *
 * 这一半和值替换不一样：值替换能就地 `setFieldValue`，换整块积木没有对应的做法。所以
 * 一律改 VM，改完广播 `TARGET_BLOCKS_CHANGED` 的 `update`，让开着的工作区自己把那几串
 * 脚本重画一遍（它本来就有这条路，滚动位置也保得住）。停在一边的工作区照旧被标成过期，
 * 切回去时重建。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const blockly = (): Any => (window as Any).Blockly;

export type ApplyMode = 'replace' | 'delete';

export interface BlockApplyReport {
    changed: number;
    /** 删除时实际删掉了多少块（含塞在槽里的子积木）；替换时是 0。 */
    removed: number;
    targets: number;
    failed: number;
    failures: Array<{hit: BlockHit; why: string}>;
}

/* --- XML 小工具 ------------------------------------------------------------ */

/**
 * 一段积木 XML → 一个 **HTML 文档里的**节点，专门递给 VM 的 adapter。
 *
 * VM 的 adapter 拿的是 `e.xml.outerHTML`，再用 htmlparser2 的 **HTML 模式**读一遍。而
 * 一个 XML 文档里的空元素，`outerHTML` 一律写成自闭合的 `<block .../>` —— HTML 里没有
 * 自闭合这回事，那就是一个没关的开标签，**后面的兄弟节点全被塞进它肚子里**。
 *
 * 这不是理论问题：`移动 ((x坐标)) 步` 导出来是 `<value><block x坐标/><shadow 0/></value>`，
 * 走一趟 XML DOM 再交给 adapter，被盖住的那颗影子就没了 —— 撤销回来的积木少一个槽。
 * 带 mutation 又带输入的积木（扩展里不少）会整段塌掉。
 *
 * 所以递给 adapter 的节点从 **HTML 解析**里拿：HTML 的序列化只给 `<br>` 那几个真正的
 * 空元素写自闭合，`<block>` 一律补上 `</block>`。积木 XML 的标签名和属性名本来就全是
 * 小写，HTML 解析器的小写化改不到任何东西。
 * @param xml 一段积木 XML。
 * @return 那个节点；读不出来给 null。
 */
/**
 * 元素之间那些空白要抹掉。
 *
 * VM 的 adapter 拿到的是这棵树的 `outerHTML`，它用 htmlparser2 重新解析一遍，再按
 * `children` 一层层往下走 —— 文本节点身上没有 `children`，走到就是一句
 * `Cannot read properties of undefined`，整串脚本一块都写不进去。积木栏那份 XML 是
 * 排过版的，从建议条和造句进来的积木都带着缩进，所以这一步不能省。
 *
 * `field` 和 `comment` 里的文本不动：那是值本身，不是排版。
 * @param el 要清的那棵树。
 */
const stripSpace = (el: Element): void => {
    const own = el.tagName.toLowerCase();
    for (const node of [...el.childNodes]) {
        if (node.nodeType === Node.TEXT_NODE) {
            if (own !== 'field' && own !== 'comment' && !(node.nodeValue ?? '').trim()) {
                node.remove();
            }
        } else if (node.nodeType === Node.ELEMENT_NODE) {
            stripSpace(node as Element);
        }
    }
};

const adapterDom = (xml: string): Element | null => {
    try {
        /*
         * XMLSerializer 把没有子节点的元素写成 `<mutation .../>` 这种自闭合。HTML 解析器不认自闭合，
         * 当成没关的开标签，后面的兄弟节点全被吞进它肚子里：带 mutation 的积木（自制积木的定义 / 调用）、
         * 空字段、空的 `<block/>` 只要有一个没被换掉，整串脚本就读歪，VM 的 adapter 在 mutation 的
         * 文本孩子上抛错，替换按钮点下去什么都不发生。所以先展开成成对标签。
         * （XMLSerializer 会转义文本和属性里的 `<` `>`，这条正则碰不到值本身。）
         */
        const paired = xml.replace(/<([A-Za-z][\w:-]*)((?:\s+[^\s<>=/]+="[^"<]*")*)\s*\/>/g, '<$1$2></$1>');
        const root = new DOMParser().parseFromString(paired, 'text/html').body?.firstElementChild;
        if (!root) {
            return null;
        }
        stripSpace(root);
        return root;
    } catch {
        return null;
    }
};

const parseScript = (xml: string): Element | null => {
    try {
        const doc = new DOMParser().parseFromString(`<xml>${xml}</xml>`, 'text/xml');
        if (doc.getElementsByTagName('parsererror').length) {
            return null;
        }
        return doc.documentElement.firstElementChild;
    } catch {
        return null;
    }
};

const serialize = (el: Element): string =>
    new XMLSerializer().serializeToString(el).replace(/ xmlns="[^"]*"/g, '');

const kids = (el: Element, tag: string): Element[] =>
    [...el.children].filter(c => c.tagName.toLowerCase() === tag);

/** 一块积木上名叫 NAME 的那一格（VM 导出来的 XML 把肚子也写成 `<value>`）。 */
const inputEl = (el: Element, name: string): Element | null =>
    [...el.children].find(c => {
        const tag = c.tagName.toLowerCase();
        return (tag === 'value' || tag === 'statement') && c.getAttribute('name') === name;
    }) ?? null;

/* --- 一次替换的计划 --------------------------------------------------------- */

/** 一串脚本的两头。 */
interface ScriptEdit {
    targetId: string;
    /** 这串脚本头一块的 id —— 删和重建都按它，两头都一样。 */
    topId: string;
    /** 这一串里换掉了几块 —— 写不进去时要按块数记账，不是按脚本数。 */
    count: number;
    /** 删除：这一串里一共删掉几块。 */
    removed: number;
    /** 改完之后这一串头一块的 id；删掉了头一块时和 `topId` 不同，整串没了是空串。 */
    newTopId: string;
    before: string;
    after: string;
}

/** 这块积木埋在多深（顶层是 0）—— 深的先换，外面那块才接得到已经换好的里面那块。 */
const depthOf = (blocks: Record<string, Any>, blockId: string): number => {
    let depth = 0;
    let id: string = blockId;
    while (blocks[id]?.parent && depth < 10000) {
        id = String(blocks[id].parent);
        depth += 1;
    }
    return depth;
};

/** 这块积木属于哪一串脚本。 */
const topOf = (blocks: Record<string, Any>, blockId: string): string => {
    let id = blockId;
    let guard = 0;
    while (blocks[id]?.parent && guard < 10000) {
        id = String(blocks[id].parent);
        guard += 1;
    }
    return id;
};

/**
 * 把一块积木在脚本 XML 里换掉，并且该接回去的接回去。
 * @param script 整串脚本的 DOM（会就地改）。
 * @param hit 这一条命中。
 * @return 没换成时的原因，换成了是 null。
 */
const spliceOne = (script: Element, hit: BlockHit): string | null => {
    const doc = script.ownerDocument;
    const old = script.getAttribute('id') === hit.blockId ?
        script :
        script.querySelector(`[id="${CSS.escape(hit.blockId)}"]`);
    if (!old) {
        return t('该积木已不存在');
    }
    const fresh = parseScript(hit.afterXml);
    if (!fresh) {
        return t('无法读取「换成」中的积木');
    }
    const made = doc.importNode(fresh, true) as Element;
    // id 沿用旧的那块：屏幕上那段脚本靠它认出自己要重画（见文件头）。
    made.setAttribute('id', hit.blockId);
    for (const attr of ['x', 'y']) {
        const value = old.getAttribute(attr);
        if (value !== null) {
            made.setAttribute(attr, value);
        }
    }
    // 挂在这块积木上的注释跟着走 —— 它记的是「这块积木旁边的那张便条」。
    const note = kids(old, 'comment')[0];
    if (note) {
        made.insertBefore(note, made.firstChild);
    }
    const oldMeta = blockMeta(String(old.getAttribute('type') ?? ''), new XMLSerializer().serializeToString(old));
    const newMeta = blockMeta(String(made.getAttribute('type') ?? ''), hit.afterXml);
    // 肚子：新积木也有同名的那一格才接得回去，没有就跟着丢（预览里已经写明了）。
    for (const name of oldMeta?.statementInputs ?? []) {
        const body = inputEl(old, name);
        if (body && newMeta?.statementInputs.includes(name)) {
            inputEl(made, name)?.remove();
            made.appendChild(body);
        }
    }
    // 下半截：新积木下面接得了东西才接，终止块接不了（预览里也已经写明）。
    const after = kids(old, 'next')[0];
    if (after && newMeta?.hasNext) {
        made.appendChild(after);
    }
    if (old === script) {
        script.replaceWith(made);
        return null;
    }
    old.replaceWith(made);
    return null;
};

/** 一块积木的子树里有几块真积木（影子不算）。 */
const blocksUnder = (el: Element): number => el.querySelectorAll('block').length;

/** 一块积木删掉时要丢的块数：自己加上塞在槽里的；肚子和下半截会留下，不算。 */
const lostWith = (old: Element, shape: string): number =>
    1 + (shape === 'reporter' || shape === 'boolean' ?
        blocksUnder(old) :
        kids(old, 'value').reduce((sum, slot) => sum + blocksUnder(slot), 0));

/** 一段积木串的最后一块。 */
const tailOf = (head: Element): Element => {
    let tail = head;
    for (let next = kids(tail, 'next')[0]; next && kids(next, 'block')[0]; next = kids(tail, 'next')[0]) {
        tail = kids(next, 'block')[0];
    }
    return tail;
};

/**
 * 把一块积木从脚本 XML 里删掉，该接回去的接回去。
 *
 * - 堆叠块：它下面的积木顶上来；
 * - C 形积木：肚子里的积木留下，按先后顶到它原来的位置，再接上它的下半截；
 * - 报告块：槽里留回默认的影子（没有影子的条件槽就空着）。
 *
 * 帽子块不删：删了下面那串就没有主人，成了一段谁也不会运行的零散积木。
 * @param script 整串脚本的 DOM（会就地改）。
 * @param hit 这一条命中。
 * @return 没删成时的原因，删成了是 null；同时给出丢了几块。
 */
const deleteOne = (script: Element, hit: BlockHit): {why: string | null; lost: number} => {
    const doc = script.ownerDocument;
    const old = script.getAttribute('id') === hit.blockId ?
        script :
        script.querySelector(`[id="${CSS.escape(hit.blockId)}"]`);
    if (!old) {
        return {why: t('该积木已不存在'), lost: 0};
    }
    const meta = blockMeta(String(old.getAttribute('type') ?? ''));
    if (!meta) {
        return {why: t('该积木当前无法显示（所用扩展可能未安装），无法安全删除'), lost: 0};
    }
    if (meta.shape === 'hat') {
        return {why: t('帽子块不参与删除'), lost: 0};
    }
    const lost = lostWith(old, meta.shape);
    const holder = old.parentElement;
    if (meta.shape === 'reporter' || meta.shape === 'boolean') {
        if (old === script || !holder) {
            // 单独放在外面的报告块：整串脚本就是它。
            old.remove();
            return {why: null, lost};
        }
        old.remove();
        if (!kids(holder, 'shadow').length) {
            holder.remove();
        }
        return {why: null, lost};
    }
    // 要顶上去的那几段：各个肚子里的第一块，然后是下半截。
    const chain: Element[] = [];
    for (const name of meta.statementInputs) {
        const body = inputEl(old, name);
        const first = body ? kids(body, 'block')[0] : null;
        if (first) {
            chain.push(first);
        }
    }
    const after = kids(old, 'next')[0];
    const rest = after ? kids(after, 'block')[0] : null;
    if (rest) {
        chain.push(rest);
    }
    // 一段的尾巴接下一段；尾巴是终止块就接不上，这一处不删。
    for (let i = 0; i + 1 < chain.length; i++) {
        if (blockMeta(String(tailOf(chain[i]).getAttribute('type') ?? ''))?.hasNext === false) {
            return {why: t('里面的积木以终止块结尾，后面的积木接不上'), lost: 0};
        }
    }
    for (let i = 0; i + 1 < chain.length; i++) {
        const link = doc.createElement('next');
        link.appendChild(chain[i + 1]);
        tailOf(chain[i]).appendChild(link);
    }
    const head = chain[0];
    if (old === script) {
        if (head) {
            for (const attr of ['x', 'y']) {
                const value = old.getAttribute(attr);
                if (value !== null) {
                    head.setAttribute(attr, value);
                }
            }
            old.replaceWith(head);
        } else {
            old.remove();
        }
        return {why: null, lost};
    }
    if (head) {
        old.replaceWith(head);
    } else {
        // 它是别人的 next / 肚子里唯一的一块：连那个空壳一起拿掉。
        (holder && ['next', 'statement'].includes(holder.tagName.toLowerCase()) ? holder : old).remove();
    }
    return {why: null, lost};
};

/**
 * 这次替换要改哪几串脚本，各自的两头长什么样。
 * @param hits 确认过要换的那些。
 * @return 每串脚本一条；写不成的那几条在 failures 里。
 */
const planEdits = (
    hits: BlockHit[], mode: ApplyMode
): {edits: ScriptEdit[]; failures: Array<{hit: BlockHit; why: string}>} => {
    const failures: Array<{hit: BlockHit; why: string}> = [];
    const byScript = new Map<string, {targetId: string; topId: string; hits: BlockHit[]}>();
    for (const hit of hits) {
        const target = targetById(hit.targetId);
        const blocks: Record<string, Any> = target?.blocks?._blocks ?? {};
        if (!blocks[hit.blockId]) {
            failures.push({hit, why: t('该积木已不存在')});
            continue;
        }
        const topId = topOf(blocks, hit.blockId);
        const key = `${hit.targetId}|${topId}`;
        const got = byScript.get(key) ?? {targetId: hit.targetId, topId, hits: []};
        got.hits.push(hit);
        byScript.set(key, got);
    }

    const edits: ScriptEdit[] = [];
    for (const group of byScript.values()) {
        const target = targetById(group.targetId);
        const container = target?.blocks;
        const blocks: Record<string, Any> = container?._blocks ?? {};
        let before = '';
        try {
            before = String(container?.blockToXML?.(group.topId, target?.comments) ?? '');
        } catch {
            before = '';
        }
        const script = before ? parseScript(before) : null;
        if (!script) {
            /*
             * 几千块接成一串的脚本导出来是几千层嵌套，浏览器的 XML 解析器到大约五千层
             * 就不干了。换不了就说换不了，不许悄悄跳过。
             */
            for (const hit of group.hits) {
                failures.push({hit, why: t('脚本过长，暂时无法替换')});
            }
            continue;
        }
        /*
         * 深的先换。
         *
         * 一串 `重复 10 次 { 重复 10 次 {…} }` 里外两层都命中时，先把里面那层换好，外面
         * 那层再连着肚子一起搬过去 —— 反过来的话里面那层早就跟着旧积木离开这棵树了。
         */
        const ordered = [...group.hits].sort(
            (a, b) => depthOf(blocks, b.blockId) - depthOf(blocks, a.blockId)
        );
        let root: Element | null = script;
        let changed = 0;
        let removed = 0;
        for (const hit of ordered) {
            if (!root) {
                failures.push({hit, why: t('该积木已不存在')});
                continue;
            }
            const wasRoot = root.getAttribute('id') === hit.blockId;
            let why: string | null;
            if (mode === 'delete') {
                const got = deleteOne(root, hit);
                why = got.why;
                removed += got.lost;
            } else {
                why = spliceOne(root, hit);
            }
            if (why) {
                failures.push({hit, why});
                continue;
            }
            changed += 1;
            if (wasRoot) {
                // 顶上那块被换掉了，`replaceWith` 之后手里这个 root 已经离开了文档。
                const doc = script.ownerDocument;
                root = doc.documentElement.firstElementChild;
            }
        }
        if (!changed) {
            continue;
        }
        edits.push({
            targetId: group.targetId,
            topId: group.topId,
            count: changed,
            removed,
            newTopId: root ? String(root.getAttribute('id') ?? '') : '',
            before,
            // 整串脚本都没了就是空串：写的时候只删不建。
            after: root ? serialize(root) : ''
        });
    }
    return {edits, failures};
};

/* --- 写下去 --------------------------------------------------------------- */

/** 整串脚本删掉重建。 */
const rewrite = (edit: ScriptEdit, xml: string): boolean => {
    const machine = engine.vm as Any;
    const target = targetById(edit.targetId);
    const container = target?.blocks;
    if (!container) {
        return false;
    }
    /*
     * 现在场上的可能是改完的那串（头是 newTopId），也可能是改前的（头是 topId），两个都清：
     * 删掉头一块之后撤销，只清 topId 的话新头那串会留下，和还原出来的旧串各占一份。
     */
    const clearScript = (): void => {
        container.deleteBlock(edit.topId);
        if (edit.newTopId && edit.newTopId !== edit.topId) {
            container.deleteBlock(edit.newTopId);
        }
    };
    if (!xml) {
        clearScript();
        return true;
    }
    const dom = adapterDom(xml);
    if (!dom) {
        return false;
    }
    /*
     * adapter 读不动就记成这一串没写进去：异常一路冒到点击处理里，前面几串已经换了、后面的没换、
     * 工作区不重画、也没有通知 —— 用户看到的就是「点了替换，有的换了有的没换」。
     * 这一步在删旧积木之前，失败时这一串原样不动。
     */
    let made: Any[] = [];
    try {
        made = machine?.xmlAdapter?.(dom) ?? [];
    } catch (err) {
        console.warn('[替换] adapter 读不动这一串：', err);
        return false;
    }
    if (!made.length) {
        return false;
    }
    /*
     * 先删后建：`createBlock` 撞上已经在表里的 id 会直接放弃（它本来是给「影子块重复
     * 收到一次」用的），那样新积木一块都进不去。删的时候不给 source —— 这一步的广播由
     * 收尾统一发一条，不然屏幕上那段脚本会先被拆掉一次再重画一次。
     */
    clearScript();
    for (const block of made) {
        container.createBlock(block);
    }
    return true;
};

/**
 * 把这些处换掉。
 * @param hits 确认过要换的那些（调用方已经把 skip 的挑掉了）。
 * @param host 撤销点塞在哪个工作区上。
 * @return 换了多少、跨了几个角色、哪几处没写进去。
 */
export const applyBlockEdits = (hits: BlockHit[], host: Any, mode: ApplyMode = 'replace'): BlockApplyReport => {
    const report: BlockApplyReport = {changed: 0, removed: 0, targets: 0, failed: 0, failures: []};
    const lib = blockly();
    if (!lib || !hits.length) {
        return report;
    }
    const {edits, failures} = planEdits(hits, mode);
    report.failures.push(...failures);
    report.failed = failures.length;
    if (!edits.length) {
        return report;
    }
    const touched = new Set(edits.map(edit => edit.targetId));
    /*
     * 记账只认第一次正向那一遍。
     *
     * 那条撤销票据会拿同一段代码反复跑（撤销一次、重做一次），跟着记的话数字会越加越大，
     * 而通知早就发出去了。
     */
    let counting = true;
    const okTargets = new Set<string>();

    const runtime = (engine.vm as Any)?.runtime;
    const group = String(lib.utils?.genUid?.() ?? lib.genUid?.() ?? `replace-${Date.now()}`);
    try {
        applyAcross<'before' | 'after'>({
            undoType: mode === 'delete' ? 'gandi_block_delete' : 'gandi_block_replace',
            from: 'before',
            to: 'after',
            vmBlocks: (_from, side): void => {
                for (const edit of edits) {
                    const ok = rewrite(edit, side === 'after' ? edit.after : edit.before);
                    if (!counting) {
                        continue;
                    }
                    if (ok) {
                        report.changed += edit.count;
                        report.removed += edit.removed;
                        okTargets.add(edit.targetId);
                    } else {
                        report.failed += edit.count;
                        for (const hit of hits) {
                            if (hit.targetId === edit.targetId) {
                                report.failures.push({hit, why: t('无法写回该脚本')});
                                break;
                            }
                        }
                    }
                }
                counting = false;
            },
            done: (): void => {
                for (const targetId of touched) {
                    // 换掉的积木是 VM 好几张表的键，改完不清一遍那些表还指着旧的。
                    targetById(targetId)?.blocks?.resetCache?.();
                }
                /*
                 * 让开着的工作区把这几串脚本重画一遍。
                 *
                 * 广播里点名的是脚本头一块的 id：工作区照着它找到自己画着的那一串，拆掉
                 * 再照 VM 重建 —— 这条路 `BlocksPanel` 本来就有（`update`），滚动位置和
                 * 别的脚本都不动。
                 */
                for (const edit of edits) {
                    runtime?.emitTargetBlocksChanged?.(edit.targetId, ['update', {[edit.topId]: {}}]);
                    /*
                     * 头一块被删掉时，这串脚本换了新的头。工作区按旧的 id 只会把旧的那串拆掉，
                     * 新头它没见过：再报一次，让它做一遍整页比对把新的那串补上。
                     */
                    if (edit.newTopId && edit.newTopId !== edit.topId) {
                        runtime?.emitTargetBlocksChanged?.(edit.targetId, ['update', {[edit.newTopId]: {}}]);
                    }
                }
                runtime?.emitProjectChanged?.();
            }
        }, {blockly: lib, workspace: host, group});
    } finally {
        counting = false;
    }
    report.targets = okTargets.size;
    return report;
};
