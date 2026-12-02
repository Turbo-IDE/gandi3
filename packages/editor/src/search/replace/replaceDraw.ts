import {targetById} from '@/vm/engine';
import {blocklyColours} from '@/blocks/colours';
import {drawBlock} from '@/blocks/blockThumbs';
import type {ValueHit} from './valueMatch';
import {t} from '@/i18n';

/**
 * 一条命中的「现在」和「改完」各画成一块真积木。
 *
 * 预览是这个功能的安全带：光说「把 10 换成 15」，谁也不知道会不会连
 * 「等待 (10) 秒」一起改了。所以每一条都画两块积木，左边是现在，右边是改完 —— 用
 * 的是积木缩略图那套（`blocks/blockThumbs.ts`），画出来的就是工作区里那个样子。
 *
 * 两块积木的来源是同一段 XML：从 VM 现导一遍，右边那份把要改的那个字段的文字换掉。
 * 不从工作区拿，是因为绝大多数角色的工作区根本没开。
 */

/**
 * XML 里去掉往下接的和肚子里的：预览要的是「这是哪块」，不是整段脚本。
 *
 * VM 导出来的 XML 把**所有**输入都写成 `<value>`，C 形积木的肚子也是（名字叫
 * SUBSTACK），所以光删 `<statement>` 是删不掉的 —— 一个装着二十块积木的循环会被整
 * 段画进那一行里，缩成一团看不清的马赛克。
 * @param root 积木的 XML 根节点。
 */
const trim = (root: Element): void => {
    root.querySelectorAll('next, statement, comment').forEach(el => el.remove());
    root.querySelectorAll('value').forEach(el => {
        if ((el.getAttribute('name') ?? '').startsWith('SUBSTACK')) {
            el.remove();
        }
    });
};

/**
 * 积木 id 一概摘掉。
 *
 * 缩略图都画在同一个共享的离屏工作区里，同一条命中的「现在」和「改完」是两块内容
 * 一样的积木，id 也一样；积木库碰上重号会自己另发一个，但那时错的是**后画的那一
 * 块**认不出自己的 id，不如一开始就别带。字段上的 id（变量、广播）要留着，那是另
 * 一回事，画出来的名字靠它。
 * @param root 积木的 XML 根节点。
 */
const dropIds = (root: Element): void => {
    root.removeAttribute('id');
    root.querySelectorAll('block, shadow').forEach(el => el.removeAttribute('id'));
};

/**
 * 一段积木 XML → 预览里画的那一块。
 *
 * 摘掉下半截、肚子和 id：预览要的是「这是哪块」，不是整段脚本。积木替换那边两头都走
 * 这一条（「现在」从 VM 现导、「改完」是造出来的那一块），画出来才是同一个尺度。
 * @param xml 一段积木 XML。
 * @return 画得出来的那个节点，坏的给 null。
 */
export const previewDom = (xml: string): Element | null => {
    if (!xml) {
        return null;
    }
    const doc = new DOMParser().parseFromString(`<xml>${xml}</xml>`, 'text/xml');
    const root = doc.documentElement?.firstElementChild;
    if (!root || root.tagName === 'parsererror') {
        return null;
    }
    trim(root);
    dropIds(root);
    return root;
};

/**
 * 这条命中要画的那块积木的 XML。
 * @param hit 一条命中。
 * @param side 画哪一头。
 * @return 积木的 XML 节点；这块积木已经没了就是 null。
 */
export const hitXml = (hit: ValueHit, side: 'before' | 'after'): Element | null => {
    const drawId = hit.drawId ?? hit.blockId;
    if (!drawId) {
        return null;
    }
    const target = targetById(hit.targetId);
    let xml = '';
    try {
        xml = String(target?.blocks?.blockToXML?.(drawId) ?? '');
    } catch {
        return null;
    }
    if (!xml) {
        return null;
    }
    const doc = new DOMParser().parseFromString(`<xml>${xml}</xml>`, 'text/xml');
    const root = doc.documentElement?.firstElementChild;
    if (!root || root.tagName === 'parsererror') {
        return null;
    }
    trim(root);
    if (side === 'after' && hit.blockId && hit.fieldName) {
        // 要改的那个字段挂在哪一块上：可能就是根节点，也可能是它里面的数字槽。
        const owner = root.getAttribute('id') === hit.blockId ?
            root :
            root.querySelector(`[id="${CSS.escape(hit.blockId)}"]`);
        const field = [...(owner?.children ?? [])].find(
            el => el.tagName === 'field' && el.getAttribute('name') === hit.fieldName
        );
        if (!field) {
            return null;
        }
        field.textContent = hit.after;
    }
    dropIds(root);
    return root;
};

/* --- 下拉的合法选项 -------------------------------------------------------- */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 一个 opcode 的一个字段问过一次就记下来：造一块积木不便宜，而一趟要问几百条命中。 */
const optionCache = new Map<string, string[] | null>();

/**
 * 这个下拉里有哪些合法值。
 *
 * 下拉和输入框不一样：它的合法值是个有限集合，写一个不在集合里的值进去，积木会显
 * 示成空的或者干脆退回默认值 —— 悄悄地。而这些选项只有积木库知道（好些还是当场按
 * 作品内容算出来的，比如造型列表），VM 里的积木上只有一个字符串。所以造一块这种积
 * 木出来问它。
 *
 * 借的是缩略图那个离屏工作区，画完就撤掉。
 * @param opcode 积木类型。
 * @param fieldName 字段名。
 * @return 合法值；这个字段不是下拉、或者问不出来就是 null（那就不校验）。
 */
export const fieldOptions = (opcode: string, fieldName: string): string[] | null => {
    const key = `${opcode}|${fieldName}`;
    const got = optionCache.get(key);
    if (got !== undefined) {
        return got;
    }
    let out: string[] | null = null;
    const Blockly = (window as Any).Blockly;
    if (Blockly && opcode) {
        const doc = new DOMParser().parseFromString(`<xml><block type="${opcode}"></block></xml>`, 'text/xml');
        const root = doc.documentElement?.firstElementChild;
        const thumb = root ? drawBlock(Blockly, blocklyColours(), root) : null;
        if (thumb) {
            try {
                const field = thumb.block?.getField?.(fieldName);
                const options = field?.getOptions?.();
                if (Array.isArray(options)) {
                    out = options
                        .map((pair: Any) => (Array.isArray(pair) ? String(pair[1]) : ''))
                        .filter(Boolean);
                }
            } catch {
                out = null;
            }
            thumb.dispose();
        }
    }
    optionCache.set(key, out && out.length ? out : null);
    return optionCache.get(key) ?? null;
};

/**
 * 一条下拉命中改完的值合不合法。
 * @param hit 一条命中。
 * @return 不合法时的原因，合法（或者问不出选项）是 null。
 */
export const illegalDropdown = (hit: ValueHit): string | null => {
    if (hit.kind !== 'dropdown' || hit.rename || !hit.opcode || !hit.fieldName) {
        return null;
    }
    const options = fieldOptions(hit.opcode, hit.fieldName);
    if (!options || options.includes(hit.after)) {
        return null;
    }
    return t('「{after}」不是这个下拉里的选项', {after: hit.after});
};

/** 这些命中共用的那一个下拉的选项；不是同一个下拉就是 null。 */
export const sharedOptions = (hits: ValueHit[]): string[] | null => {
    let key = '';
    for (const hit of hits) {
        if (hit.kind !== 'dropdown' || hit.rename) {
            return null;
        }
        const mine = `${hit.opcode}|${hit.fieldName}`;
        if (key && key !== mine) {
            return null;
        }
        key = mine;
    }
    if (!key) {
        return null;
    }
    const [opcode, fieldName] = key.split('|');
    return fieldOptions(opcode, fieldName);
};
