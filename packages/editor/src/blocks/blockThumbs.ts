/**
 * Drawing a block outside a palette.
 *
 * The settings page is a list of blocks, and a list of blocks that reads
 * `motion_movesteps`, `motion_turnright` is a list nobody can arrange -- the
 * user knows these things by their shape and their words, which is the whole
 * design of Scratch.  So the real block is drawn.
 *
 * Blockly can only build a block inside a workspace, so there is one workspace
 * for this, kept off screen and shared: blocks are built in it, and their SVG
 * is *moved* into the list rather than serialised.  Moving it keeps everything
 * that makes a block look like a block -- the stylesheet Blockly injected, the
 * gradients and filters in its defs -- all of which are addressed by id within
 * this one document and would be dangling references in a copy.
 *
 * 但别真的把 SVG 搬走：积木库的文字层和可见性观察会顺着每块积木的 DOM 往上找画布
 * 算位置，搬走的积木往上走到 document 就抛 getAttribute is not a function。给 node
 * 一个 id，列表里放 <svg><use href="#id"/></svg> 引用它 —— 同一份文档，样式和 defs
 * 照常，积木原地不动。全局搜索和积木栏设置都是这么画的。
 *
 * Off screen rather than hidden: `display: none` would leave the workspace with
 * no size and Blockly measuring nothing.  (Field widths come from canvas
 * metrics rather than layout, so being out of view is otherwise harmless.)
 */

import {BLOCKS_MEDIA} from './loadBlockly';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

let stage: {div: HTMLDivElement; ws: Any} | null = null;

/**
 * 把这个工作区的「文字层」摘掉。
 *
 * 积木库为了性能，会把积木上的字改画到一块 canvas 上，同时**把 SVG 里的 <text> 设成
 * `display: none`**（core/text_layer.js 的 claim_）。我们的缩略图是拿 `<use>` 引到积木那一团
 * SVG，canvas 不在里面 —— 字就这么没了：变量积木成了一个空橙壳，「… 的 …」成了两个空
 * 下拉。什么时候没、什么时候还在，取决于它那一帧扫到哪儿，所以时灵时不灵。
 *
 * 不能用 `TextLayer.setEnabled(false)`：那是个全局开关，会把主工作区的性能优化一起关掉。
 * 属性名在压缩包里被改过，所以按类型找，别按名字找。
 */
const dropTextLayer = (Blockly: Any, ws: Any): void => {
    const Layer = Blockly.TextLayer;
    if (!Layer) {
        return;
    }
    for (const key of Object.keys(ws)) {
        if (ws[key] instanceof Layer) {
            /*
             * 先跟它说一声再撒手。
             *
             * 只把引用置空是不够的：排在下一帧的那次重画攥着的是**那个层对象**，
             * 到点照样跑、照样把 `<text>` 收走 —— 而建工作区和画头一块积木是同一次
             * 同步调用，所以「离屏工作区建起来之后画的第一块积木掉字」。dispose 会
             * 让那次排队的重画醒过来先看一眼自己还算不算数（见 core/text_layer.js）。
             */
            ws[key].dispose?.();
            ws[key] = null;
        }
    }
};

const makeStage = (Blockly: Any, colours: Any): {div: HTMLDivElement; ws: Any} => {
    const div = document.createElement('div');
    div.className = 'block-thumb-stage';
    div.style.cssText =
        'position:fixed;left:-4000px;top:0;width:900px;height:600px;' +
        'pointer-events:none;';
    document.body.appendChild(div);
    /*
     * Injecting makes this the main workspace, which it must not become: the
     * main workspace is what Blockly's own keyboard handling and its "close
     * whatever is open" both act on, and this one is not on screen.
     */
    const wasMain = Blockly.mainWorkspace;
    const ws = Blockly.inject(div, {
        toolbox: null,
        trashcan: false,
        scrollbars: false,
        readOnly: true,
        // 下拉箭头等图标按「主工作区」的素材路径取：不写的话默认是 blockly-demo.appspot.com（国内打不开），
        // 主工作区一旦落到这里，之后画出来的箭头全是裂图
        media: BLOCKS_MEDIA,
        colours,
        zoom: {controls: false, wheel: false, startScale: 1}
    });
    if (wasMain) {
        Blockly.mainWorkspace = wasMain;
    }
    dropTextLayer(Blockly, ws);
    return {div, ws};
};

export interface Thumb {
    /** The block's own SVG group, ready to be put into a list item. */
    node: SVGGElement;
    /** Its bounding box, which becomes the viewBox that frames it. */
    x: number;
    y: number;
    width: number;
    height: number;
    /**
     * 积木本身,给还需要问它别的的调用方。
     *
     * 别拿 getHeightWidth() 去修正上面那个 bbox:量过,两者只在帽子块上不一样,而
     * 那点差额正是凸在原点上面的帽檐,不是多算的。
     */
    block: Any;
    dispose: () => void;
}

/**
 * Build one block and hand back its drawing.
 *
 * The caller owns what comes back: it has to call dispose, which is what takes
 * the block out of the shared workspace again.
 */
export const drawBlock = (
    Blockly: Any,
    colours: Any,
    xml: Element
): Thumb | null => {
    if (!stage) {
        stage = makeStage(Blockly, colours);
    }
    const {ws} = stage;
    let block: Any = null;
    try {
        // Its own copy: the element belongs to the document the settings page
        // is reading, and domToBlock does not promise to leave it alone.
        const copy = xml.cloneNode(true) as Element;
        copy.removeAttribute('id');
        Blockly.Events.disable();
        try {
            block = Blockly.Xml.domToBlock(copy, ws);
        } finally {
            Blockly.Events.enable();
        }
    } catch (err) {
        console.warn('[toolbox] 这个积木画不出来', xml.getAttribute('type'), err);
        return null;
    }
    if (!block) {
        return null;
    }
    const node = block.getSvgRoot() as SVGGElement;
    let box: DOMRect;
    try {
        box = node.getBBox() as DOMRect;
    } catch {
        box = {x: 0, y: 0, width: 100, height: 32} as DOMRect;
    }
    // Whatever transform the workspace gave it: in the list it is placed by
    // the viewBox instead.
    node.removeAttribute('transform');
    return {
        node,
        x: box.x,
        y: box.y,
        width: Math.max(1, box.width),
        height: Math.max(1, box.height),
        block,
        dispose: () => {
            Blockly.Events.disable();
            try {
                block.dispose(false);
            } catch {
                // Already gone with the list that held it.
            } finally {
                Blockly.Events.enable();
            }
        }
    };
};

/** Let the off-screen workspace go; the next drawing makes another. */
export const releaseThumbStage = (): void => {
    if (!stage) {
        return;
    }
    try {
        stage.ws.dispose();
    } catch {
        // Nothing to be done about it, and nothing depends on it.
    }
    stage.div.remove();
    stage = null;
};
