/**
 * Finding a block by what it says.
 *
 * Scratch has never had this.  You are expected to know which of the nine
 * categories a block lives in, and for the blocks you use every day you do --
 * but "which category is 「当前时间」in" is a question the palette answers only
 * by being scrolled through, and once a project has brought thirty extensions
 * with it there is no answering it at all.
 *
 * The search rewrites the toolbox document, the same way the arrangement
 * preferences do (see toolboxPrefs): the matches are collected into a single
 * category and that is the palette.  Nothing downstream has to know a search is
 * happening -- the flyout is a flyout, the blocks in it are real blocks, and
 * they drag out exactly as they always did.
 *
 * ## What a block "says"
 *
 * The toolbox document only carries opcodes, and 「移动 10 步」is not written
 * down anywhere in it.  The words come from the block definitions, and the only
 * honest way to read them is to ask Blockly: a block made on a workspace with
 * no SVG of its own knows its own text and costs nothing to draw, because it is
 * never drawn.  Seven hundred of them takes a couple of hundred milliseconds,
 * once, the first time anybody searches.
 */

import {matchQuery, tokenize} from '@/search/match';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** Block text by opcode.  Built once; block text does not change. */
let index: Map<string, string> | null = null;

/** The language the index was built in, so switching rebuilds it. */
let indexLocale = '';

const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

/**
 * Read the words off a block type, without drawing anything.
 *
 * `Blockly.Workspace` -- not `WorkspaceSvg` -- has no rendering attached to it,
 * so the blocks made on it are data.  Some extension blocks assume more than
 * that and throw while initialising; those fall back to their opcode, which is
 * still searchable, rather than taking the whole index down with them.
 */
const readBlockText = (workspace: Any, type: string): string => {
    try {
        const block = workspace.newBlock(type);
        // toString gives the whole block including its default arguments:
        // 「在 1 秒内滑行到 x: 0 y: 0」rather than 「在 %1 秒内滑行到…」.
        const text = String(block.toString?.() ?? '');
        block.dispose(false);
        return text;
    } catch {
        return '';
    }
};

/** Every opcode a toolbox document mentions, blocks inside blocks included. */
const opcodesIn = (root: Element): Set<string> => {
    const types = new Set<string>();
    for (const el of [...root.querySelectorAll('block, shadow')]) {
        const type = el.getAttribute('type');
        if (type) {
            types.add(type);
        }
    }
    return types;
};

/**
 * Build, or bring up to date, the map from opcode to words.
 *
 * Only opcodes it has not seen: a project that loads another extension adds a
 * few dozen blocks to a map that already has seven hundred, and rebuilding the
 * lot for those would be the same mistake the palette rebuild used to make.
 */
export const indexToolbox = (xml: string, locale: string): void => {
    const Blockly = blockly();
    if (!Blockly?.Workspace) {
        return;
    }
    if (indexLocale !== locale) {
        index = null;
        indexLocale = locale;
    }
    if (!index) {
        index = new Map();
    }
    let root: Element;
    try {
        root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
    } catch {
        return;
    }
    const wanted = [...opcodesIn(root)].filter(type => !index?.has(type));
    if (wanted.length === 0) {
        return;
    }
    const workspace = new Blockly.Workspace();
    try {
        for (const type of wanted) {
            index.set(type, readBlockText(workspace, type));
        }
    } finally {
        workspace.dispose();
    }
};

/**
 * Everything about a block that a search should look at.
 *
 * The opcode as well as the words, and with the underscores opened out:
 * `motion_movesteps` is how somebody who reads project files would look for it,
 * and it is the only thing to go on when a block's own text could not be read.
 * The fields carry the dropdown a block was written into the palette with,
 * which is the difference between 「停止 这个脚本」and 「停止 全部脚本」.
 */
const haystack = (type: string, element: Element): {text: string; opcode: string} => {
    const parts = [index?.get(type) ?? ''];
    for (const field of [...element.querySelectorAll('field')]) {
        parts.push(field.textContent ?? '');
    }
    // 主文字是积木上的字（拼音也认），opcode 另算一档。
    return {text: parts.join(' '), opcode: `${type} ${type.replace(/_/g, ' ')}`};
};

/** A star, so the results category looks like a category. */
const FIND_ICON = (ink: string): string =>
    'data:image/svg+xml;charset=utf8,' + encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24">` +
        `<path fill="none" stroke="${ink}" stroke-width="2.2" ` +
        `d="M10.5 4a6.5 6.5 0 100 13 6.5 6.5 0 000-13zM15.4 15.4L21 21"/></svg>`
    );

export interface SearchResult {
    /** The toolbox to show: one category of matches. */
    xml: string;
    count: number;
}

/**
 * The toolbox, reduced to what matches.
 *
 * Every word in the query has to appear somewhere in the block, in any order --
 * so 「滑行 秒」finds 「在 1 秒内滑行到…」 whichever way round it is typed, and
 * a second word narrows rather than widens.  汉字也认拼音和首字母（「huaxing」
 * 「hx」都找得到「滑行」），算法和全局搜索共用一份，见 search/match.ts。
 *
 * Blocks keep the order they had in the palette, and the categories keep their
 * order too, so the results read as the palette with the rest taken away rather
 * than as a list in some ranking of its own.
 */
export const searchToolbox = (
    xml: string, query: string, ink: string
): SearchResult | null => {
    const words = tokenize(query);
    if (words.length === 0) {
        return null;
    }
    let root: Element;
    try {
        root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
    } catch {
        return null;
    }
    const doc = root.ownerDocument;
    const found = doc.createElement('category');
    found.setAttribute('name', `搜索：${query.trim()}`);
    found.setAttribute('id', '__search__');
    found.setAttribute('colour', '#4C97FF');
    found.setAttribute('secondaryColour', '#3373CC');
    found.setAttribute('iconURI', FIND_ICON(ink));

    let count = 0;
    for (const category of [...root.children]) {
        if (category.tagName !== 'category') {
            continue;
        }
        for (const child of [...category.children]) {
            if (child.tagName !== 'block') {
                continue;
            }
            const type = child.getAttribute('type') ?? '';
            const hay = haystack(type, child);
            // 和全局搜索同一套算法：原文 > 全拼 > 首字母 > 顺序模糊，opcode 另算。
            if (!matchQuery(words, hay.text, [{text: hay.opcode, score: 30}])) {
                continue;
            }
            /*
             * A copy, without the ids it came with.
             *
             * Two blocks in one toolbox cannot share an id -- the flyout keys
             * its checkboxes and its drag handling by it -- and the original
             * stays where it is so that clearing the search leaves the palette
             * as it was.  Its shadows carry ids of their own and clash just as
             * loudly.
             */
            const copy = child.cloneNode(true) as Element;
            copy.removeAttribute('id');
            for (const inside of [...copy.querySelectorAll('[id]')]) {
                inside.removeAttribute('id');
            }
            found.appendChild(copy);
            count += 1;
        }
    }

    /*
     * Nothing found is still a toolbox.
     *
     * A palette with no categories at all is one Blockly throws while
     * building, taking the panel with it, so the empty result is an empty
     * category -- which is also the honest thing to show: the search ran, and
     * this is what it found.
     */
    for (const child of [...root.children]) {
        root.removeChild(child);
    }
    root.appendChild(found);
    return {xml: new XMLSerializer().serializeToString(root), count};
};
