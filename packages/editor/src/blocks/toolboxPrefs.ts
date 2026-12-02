/**
 * The palette, as this person wants it.
 *
 * Scratch's palette is the same for everybody and always has been: nine
 * categories in one order, every block in one order, all of them shown.  For
 * someone who has been using it for years that is a lot of scrolling past
 * blocks they will never touch to reach the four they use constantly.
 *
 * So the palette is made editable -- which categories appear and in what order,
 * which blocks appear inside them and in what order, and a category of their
 * own for the ones worth keeping to hand.
 *
 * It is done by rewriting the toolbox XML rather than by teaching Blockly about
 * preferences.  The palette is already built from a document that says what it
 * should contain (see makeToolboxXml, and buildToolboxXml around it), so a
 * transform on that document is the whole feature: nothing downstream has to
 * know, and a preference that turns out to name a block this sprite does not
 * have -- the stage has no motion blocks -- simply matches nothing.
 *
 * What a preference names has to survive a reload, so it cannot be the id in
 * the XML (some are generated per sprite, `${targetId}_xposition`).  A block is
 * named by its opcode and, when a category lists the same opcode more than
 * once, by which of them it is: `control_stop`, `control_stop#1`.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** The category of blocks the user has kept to hand.  Not a real category. */
export const PINNED_ID = '__pinned__';

export interface ToolboxPrefs {
    /** Category ids, most preferred first.  Anything unlisted keeps its place. */
    order: string[];
    hiddenCategories: string[];
    /** `categoryId::blockKey` for each block that should not be offered. */
    hiddenBlocks: string[];
    /** Per category, the block keys in the order they should appear. */
    blockOrder: Record<string, string[]>;
    /** `categoryId::blockKey`, in the order they appear in 常用. */
    pinned: string[];
}

const EMPTY: ToolboxPrefs = {
    order: [],
    hiddenCategories: [],
    hiddenBlocks: [],
    blockOrder: {},
    pinned: []
};

const KEY = 'gandi3.toolboxPrefs';

const read = (): ToolboxPrefs => {
    try {
        const raw = window.localStorage.getItem(KEY);
        if (!raw) {
            return {...EMPTY};
        }
        const saved = JSON.parse(raw) as Partial<ToolboxPrefs>;
        return {
            order: saved.order ?? [],
            hiddenCategories: saved.hiddenCategories ?? [],
            hiddenBlocks: saved.hiddenBlocks ?? [],
            blockOrder: saved.blockOrder ?? {},
            pinned: saved.pinned ?? []
        };
    } catch {
        return {...EMPTY};
    }
};

let prefs = read();

const listeners = new Set<() => void>();

export const onToolboxPrefsChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const getToolboxPrefs = (): ToolboxPrefs => prefs;

/** Whether anything has been changed from the palette Scratch ships. */
export const toolboxPrefsAreDefault = (): boolean =>
    prefs.order.length === 0 && prefs.hiddenCategories.length === 0 &&
    prefs.hiddenBlocks.length === 0 && prefs.pinned.length === 0 &&
    Object.keys(prefs.blockOrder).length === 0;

export const setToolboxPrefs = (next: ToolboxPrefs): void => {
    prefs = next;
    try {
        window.localStorage.setItem(KEY, JSON.stringify(next));
    } catch {
        // Out of quota, or private browsing: the palette still follows the
        // preference for this session.
    }
    for (const fn of listeners) {
        fn();
    }
};

export const updateToolboxPrefs = (
    change: (current: ToolboxPrefs) => ToolboxPrefs
): void => setToolboxPrefs(change(prefs));

export const resetToolboxPrefs = (): void => setToolboxPrefs({...EMPTY, blockOrder: {}});

/* --------------------------------------------------------------------------
 * Naming blocks
 * ------------------------------------------------------------------------ */

/** `categoryId::blockKey`, which is how a block is named across categories. */
export const blockRef = (categoryId: string, key: string): string =>
    `${categoryId}::${key}`;

/**
 * Walk a category's blocks, handing each one the name it is known by.
 *
 * Shadow blocks inside a block are the block's own business -- they are its
 * default arguments -- so only the category's direct children count.
 */
export const eachBlock = (
    category: Element,
    visit: (block: Element, key: string, index: number) => void
): void => {
    const seen = new Map<string, number>();
    let index = 0;
    for (const child of [...category.children]) {
        if (child.tagName !== 'block') {
            continue;
        }
        const type = child.getAttribute('type') ?? 'block';
        const n = seen.get(type) ?? 0;
        seen.set(type, n + 1);
        visit(child, n === 0 ? type : `${type}#${n}`, index);
        index += 1;
    }
};

/* --------------------------------------------------------------------------
 * The transform
 * ------------------------------------------------------------------------ */

/**
 * Put a list in the preferred order.
 *
 * Anything the preference does not mention keeps its own place relative to the
 * things around it, rather than being swept to the end: a preference that only
 * says "put 控制 first" should move 控制 and nothing else.
 */
export const inPreferredOrder = <T>(
    items: T[],
    keyOf: (item: T) => string,
    wanted: string[]
): T[] => {
    if (wanted.length === 0) {
        return items;
    }
    const rank = new Map(wanted.map((key, i) => [key, i]));
    // A stable sort, with unmentioned items anchored to where they already are.
    return items
        .map((item, i) => ({item, i, at: rank.get(keyOf(item))}))
        .sort((a, b) => {
            if (a.at === undefined && b.at === undefined) {
                return a.i - b.i;
            }
            if (a.at === undefined) {
                return 1;
            }
            if (b.at === undefined) {
                return -1;
            }
            return a.at - b.at;
        })
        .map(entry => entry.item);
};

/** A star, for the category of kept blocks. */
const PIN_ICON = (ink: string): string =>
    'data:image/svg+xml;charset=utf8,' + encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 24 24">` +
        `<path fill="${ink}" d="M12 3.6l2.5 5.1 5.6.8-4 3.9 1 5.6-5.1-2.7-5 2.7 1-5.6-4.1-3.9 5.6-.8z"/>` +
        `</svg>`
    );

/**
 * 从一个分类里原地拿掉被隐藏的积木，排列照旧。
 *
 * 拿掉之后顺手收拾两种「空出来」的东西，否则看着像排版坏了：
 * - 一节的积木全被隐藏了，那条小节标题就指着空气 —— 一起拿掉。只拿**原来管着积木**
 *   的标题：舞台的「动作」分类里那条「选中了舞台：没有动作积木」本来下面就是空的。
 * - 两条分隔挨在一起（中间那块被拿掉了）会叠成双倍的空白 —— 只留一条；原来不在
 *   开头的分隔被顶到开头了也拿掉。
 * @param category 分类元素，原地修改。
 * @param gone 要拿掉的积木。
 */
const hideInPlace = (category: Element, gone: Set<Element>): void => {
    if (gone.size === 0) {
        return;
    }
    const children = [...category.children];
    const firstWasSep = children[0]?.tagName === 'sep';
    // 一节管到下一条标题或分隔为止（见 makeToolboxXml 的 section / foldGroups）。
    for (let i = 0; i < children.length; i++) {
        if (children[i].tagName !== 'label') {
            continue;
        }
        let had = false;
        let left = false;
        for (let j = i + 1; j < children.length; j++) {
            const tag = children[j].tagName;
            if (tag === 'label' || tag === 'sep') {
                break;
            }
            if (tag === 'block' || tag === 'button') {
                had = true;
                if (!gone.has(children[j])) {
                    left = true;
                    break;
                }
            }
        }
        if (had && !left) {
            gone.add(children[i]);
        }
    }
    for (const child of gone) {
        category.removeChild(child);
    }
    let previous: Element | null = null;
    for (const child of [...category.children]) {
        if (child.tagName === 'sep' && (previous ? previous.tagName === 'sep' : !firstWasSep)) {
            if (previous) {
                // 两条间隔合成一条，取宽的那条。
                const gap = Math.max(Number(previous.getAttribute('gap')) || 0, Number(child.getAttribute('gap')) || 0);
                if (gap > 0) {
                    previous.setAttribute('gap', String(gap));
                }
            }
            category.removeChild(child);
            continue;
        }
        previous = child;
    }
};

/**
 * Rewrite a toolbox document to match the preferences.
 *
 * @param xml The toolbox as built for this sprite.
 * @param ink The colour category icons are drawn in, for 常用's own star.
 */
export const applyToolboxPrefs = (xml: string, ink: string): string => {
    const current = prefs;
    if (toolboxPrefsAreDefault()) {
        return xml;
    }
    let root: Element;
    try {
        root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
    } catch {
        return xml;
    }
    if (!root || root.tagName === 'parsererror') {
        return xml;
    }

    const hiddenBlocks = new Set(current.hiddenBlocks);
    const hiddenCategories = new Set(current.hiddenCategories);
    /** Every block that could be pinned, by the name it is known by. */
    const byRef = new Map<string, Element>();

    const categories = [...root.children].filter(el => el.tagName === 'category');

    for (const category of categories) {
        const id = category.getAttribute('id') ?? '';
        const kept: Element[] = [];
        const before: Element[] = [];
        /*
         * The name each block goes by, worked out once.
         *
         * It has to be worked out over *all* of the category's blocks, hidden
         * ones included: `control_stop#1` means the second `control_stop` in
         * the category as written, and recomputing it over the blocks that
         * survived hiding would rename the survivor the moment its twin was
         * hidden -- which silently rearranges whatever the user had ordered.
         */
        const named = new Map<Element, string>();
        eachBlock(category, (block, key) => {
            named.set(block, key);
            byRef.set(blockRef(id, key), block);
            if (!hiddenBlocks.has(blockRef(id, key))) {
                kept.push(block);
            }
        });
        const order = current.blockOrder[id];
        const touched = (order && order.length > 0) ||
            [...hiddenBlocks].some(ref => ref.startsWith(`${id}::`));
        if (!touched) {
            continue;
        }
        /*
         * 只隐藏、没排过序：原地把那几块拿掉，别的一概不动。
         *
         * 分组标题和分隔说的是「这几块是一组」，只少了一块这句话照样成立；按下面
         * 「重建」那条路走，隐藏一块积木整个分类的小节和间隔就都没了，积木挤成一串。
         */
        if (!(order && order.length > 0)) {
            const keptSet = new Set(kept);
            hideInPlace(category, new Set([...named.keys()].filter(block => !keptSet.has(block))));
            continue;
        }
        /*
         * Rebuilt rather than edited in place.
         *
         * The separators between blocks say "these belong together", which is
         * a statement about an order that no longer holds once the order is
         * the user's.  Buttons and labels are a different matter -- "建立一个
         * 变量" is part of what the category *is* -- so those stay, at the
         * front, in the order they came in.
         *
         * 只留**第一块积木之前**的那些。夹在积木中间的分组标题（「内存」，以及
         * blocks/foldGroups 那种可折叠的）说的是「下面这几块是一组」，顺序被用户
         * 改掉之后这句话就不成立了；提到最前面更糟 —— 它会指着一堆不属于它的积木。
         */
        let seenBlock = false;
        for (const child of [...category.children]) {
            if (child.tagName === 'block') {
                seenBlock = true;
            } else if (!seenBlock &&
                (child.tagName === 'button' || child.tagName === 'label')) {
                before.push(child);
            }
            category.removeChild(child);
        }
        const sorted = inPreferredOrder(
            kept,
            block => named.get(block) ?? '',
            order ?? []
        );
        for (const child of before) {
            category.appendChild(child);
        }
        for (const block of sorted) {
            category.appendChild(block);
        }
    }

    // 常用, built from copies: a pinned block is still offered by the category
    // it came from.
    const pinnedBlocks = current.pinned
        .map(ref => byRef.get(ref))
        .filter((el): el is Element => !!el);
    let pinnedCategory: Element | null = null;
    if (pinnedBlocks.length > 0 && !hiddenCategories.has(PINNED_ID)) {
        pinnedCategory = root.ownerDocument.createElement('category');
        pinnedCategory.setAttribute('name', '常用');
        pinnedCategory.setAttribute('id', PINNED_ID);
        pinnedCategory.setAttribute('colour', '#FFBF00');
        pinnedCategory.setAttribute('secondaryColour', '#E0A800');
        pinnedCategory.setAttribute('iconURI', PIN_ICON(ink));
        for (const block of pinnedBlocks) {
            /*
             * Without the id it came with.
             *
             * Two blocks in one toolbox cannot share an id -- the flyout keys
             * its checkboxes and its drag handling by it -- and the copy is
             * the same block as the original in every other way.
             */
            const copy = block.cloneNode(true) as Element;
            copy.removeAttribute('id');
            // Its shadows carry ids of their own (`<shadow id="movex">`), and
            // those would clash with the originals just as loudly.
            for (const inside of [...copy.querySelectorAll('[id]')]) {
                inside.removeAttribute('id');
            }
            pinnedCategory.appendChild(copy);
        }
    }

    const shown = inPreferredOrder(
        categories.filter(category =>
            !hiddenCategories.has(category.getAttribute('id') ?? '')),
        category => category.getAttribute('id') ?? '',
        current.order
    );

    for (const child of [...root.children]) {
        root.removeChild(child);
    }
    const finalOrder = pinnedCategory
        ? inPreferredOrder(
            [pinnedCategory, ...shown],
            category => category.getAttribute('id') ?? '',
            current.order
        )
        : shown;
    for (const category of finalOrder) {
        root.appendChild(category);
    }
    /*
     * A palette with no categories is not a palette Blockly can build; it
     * throws while injecting and takes the panel with it.  Hiding everything
     * is a thing a person can do by accident, so it is answered rather than
     * left to crash.
     */
    if (finalOrder.length === 0) {
        return xml;
    }
    return new XMLSerializer().serializeToString(root);
};

/**
 * What the settings page shows: the categories and their blocks, as they
 * currently stand, including the ones being hidden.
 */
export interface CategoryView {
    id: string;
    name: string;
    colour: string;
    iconURI: string | null;
    hidden: boolean;
    /** A category whose contents the project decides (变量, 自制积木). */
    dynamic: boolean;
    blocks: BlockView[];
}

export interface BlockView {
    key: string;
    ref: string;
    type: string;
    hidden: boolean;
    pinned: boolean;
    /** The block's own XML, for drawing it. */
    xml: Element;
}

/**
 * Read a built toolbox into the shape the settings page wants.
 *
 * From the *unmodified* document: the preferences are applied on top of this
 * rather than read back out of an already-filtered one, or a hidden block would
 * have no way of ever being shown again.
 *
 * Deliberately free of the preferences themselves, so that its result depends
 * only on the XML and can be worked out once.  The blocks it hands back carry
 * the DOM elements the thumbnails are drawn from, and re-reading on every
 * click would hand back different elements each time -- which would redraw
 * every block in the list each time a single star was clicked.  See
 * `arrangeToolbox` for the part that does change.
 */
/**
 * What a category calls itself, in the language the editor is in.
 *
 * The toolbox document carries `%{BKY_CATEGORY_LOOKS}` rather than 「外观」:
 * the names are message references, and Blockly resolves them as it builds the
 * strip.  Anything else reading that document has to resolve them itself.
 */
const readable = (text: string): string => {
    const Blockly = (window as unknown as {Blockly?: Any}).Blockly;
    try {
        if (Blockly?.utils?.replaceMessageReferences) {
            return Blockly.utils.replaceMessageReferences(text);
        }
    } catch {
        // A reference to a message this build does not have; the raw text is
        // still better than nothing.
    }
    return text.replace(/%\{BKY_([A-Za-z0-9_]+)\}/g,
        (all, key: string) => Blockly?.Msg?.[key] ?? all);
};

export const readToolbox = (xml: string): CategoryView[] => {
    let root: Element;
    try {
        root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
    } catch {
        return [];
    }
    const views: CategoryView[] = [];
    for (const category of [...root.children]) {
        if (category.tagName !== 'category') {
            continue;
        }
        const id = category.getAttribute('id') ?? '';
        const blocks: BlockView[] = [];
        eachBlock(category, (block, key) => {
            blocks.push({
                key,
                ref: blockRef(id, key),
                type: block.getAttribute('type') ?? '',
                hidden: false,
                pinned: false,
                xml: block
            });
        });
        views.push({
            id,
            name: readable(category.getAttribute('name') ?? id),
            colour: category.getAttribute('colour') ?? '#888',
            iconURI: category.getAttribute('iconURI'),
            hidden: false,
            dynamic: !!category.getAttribute('custom'),
            blocks
        });
    }
    return views;
};

/**
 * The same categories, arranged and marked up as the preferences say.
 *
 * Separate from reading so that the expensive half (parsing, and the DOM
 * elements the drawings come from) is done once and this cheap half is redone
 * on every click.  The block views are new objects but carry the same `xml`
 * elements, which is what keeps the drawings from being rebuilt.
 */
export const arrangeToolbox = (views: CategoryView[]): CategoryView[] => {
    const current = prefs;
    const hiddenBlocks = new Set(current.hiddenBlocks);
    const hiddenCategories = new Set(current.hiddenCategories);
    const pinned = new Set(current.pinned);
    const arranged = views.map(view => ({
        ...view,
        hidden: hiddenCategories.has(view.id),
        blocks: inPreferredOrder(
            view.blocks.map(block => ({
                ...block,
                hidden: hiddenBlocks.has(block.ref),
                pinned: pinned.has(block.ref)
            })),
            block => block.key,
            current.blockOrder[view.id] ?? []
        )
    }));
    return inPreferredOrder(arranged, view => view.id, current.order);
};

/** The blocks kept to hand, in their own order, for the 常用 page. */
export const readPinned = (categories: CategoryView[]): BlockView[] => {
    const byRef = new Map<string, BlockView>();
    for (const category of categories) {
        for (const block of category.blocks) {
            byRef.set(block.ref, block);
        }
    }
    return prefs.pinned
        .map(ref => byRef.get(ref))
        .filter((block): block is BlockView => !!block);
};

export type {Any};
