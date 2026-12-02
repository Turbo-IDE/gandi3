/**
 * 往坑里填积木的两条「不是打字」的路：从工作区**吸**一块，和从积木栏**拖**一块进来。
 *
 * 另外两条（打字走 quickadd、选片段走资源库）不用在这里另起炉灶，坑自己调现成的就行。
 */
import {forEachWorkspace} from '@/blocks/dragBridge';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const blockly = (): Any => (window as Any).Blockly;

/** 一块积木 → 一段 XML。切掉它下面接着的那一串：吸的是「这一块」，不是这一整摞。 */
const soloXml = (block: Any): string | null => {
    const Blockly = blockly();
    try {
        const dom = Blockly.Xml.blockToDom(block, false) as Element;
        for (const next of [...dom.children].filter(c => c.tagName.toLowerCase() === 'next')) {
            dom.removeChild(next);
        }
        // 顶层的 id 是工作区里那一块的，坑里这一份不是它，留着只会让人误会。
        dom.removeAttribute('id');
        dom.removeAttribute('x');
        dom.removeAttribute('y');
        return Blockly.Xml.domToText(dom) as string;
    } catch {
        return null;
    }
};

/**
 * 指针底下是哪一块积木。
 *
 * 从事件的目标往上爬，对照**每一个画出来的工作区**（含积木栏的 flyout）里所有积木的
 * SVG 根节点。不按 class 认（`blocklyDraggable` 在影子块上没有），也不按 `data-id` 认
 * （积木库根本没写这个属性）。
 *
 * 取的是最里面那块**非影子**：点在 `移动 (10) 步` 的 10 上，要的是「移动 10 步」整块，
 * 而不是一个光秃秃的 `(10)`；点在槽里塞着的报告块上，要的才是那块报告块。
 */
const blockUnder = (target: EventTarget | null): Any => {
    const Blockly = blockly();
    const node = target as Element | null;
    if (!Blockly || !node) {
        return null;
    }
    const map = new Map<Element, Any>();
    const db = Blockly.Workspace?.WorkspaceDB_ ?? {};
    for (const key of Object.keys(db)) {
        const ws = db[key];
        if (!ws?.rendered) {
            continue;
        }
        let all: Any[] = [];
        try {
            all = ws.getAllBlocks?.() ?? [];
        } catch {
            all = [];
        }
        for (const block of all) {
            const root = block?.getSvgRoot?.();
            if (root) {
                map.set(root, block);
            }
        }
    }
    let el: Element | null = node;
    let shadow: Any = null;
    while (el && el.nodeType === 1) {
        const block = map.get(el);
        if (block) {
            if (!block.isShadow?.()) {
                return block;
            }
            shadow = shadow ?? block;
        }
        el = el.parentNode as Element | null;
    }
    // 一整块都是影子（积木栏里单摆的影子块）：那就给影子。
    return shadow;
};

/**
 * 吸管：光标变成十字，下一次点在积木上就把那块积木的 XML 交出来。
 *
 * Esc、右键、点到空处都算取消（给 null）。用捕获阶段听 —— 工作区会把 mousedown 拦下来
 * 起它自己的拖动手势，等冒泡就晚了。
 */
export const pickBlockFromWorkspace = (): Promise<string | null> => new Promise(resolve => {
    let done = false;
    const finish = (xml: string | null): void => {
        if (done) {
            return;
        }
        done = true;
        document.body.classList.remove('bw-picking');
        document.removeEventListener('mousedown', onDown, true);
        document.removeEventListener('keydown', onKey, true);
        document.removeEventListener('contextmenu', onMenu, true);
        resolve(xml);
    };
    function onDown(e: MouseEvent): void {
        if (e.button !== 0) {
            finish(null);
            return;
        }
        // 这一下是「吸」，不是「拖」：不许它起 Blockly 的手势，也不许它关掉别的浮层。
        e.preventDefault();
        e.stopPropagation();
        finish(soloXml(blockUnder(e.target)) ?? null);
    }
    function onKey(e: KeyboardEvent): void {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finish(null);
        }
    }
    function onMenu(e: MouseEvent): void {
        e.preventDefault();
        finish(null);
    }
    document.body.classList.add('bw-picking');
    document.addEventListener('mousedown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('contextmenu', onMenu, true);
});

/* ---- 拖进来 ------------------------------------------------------------------ */

/*
 * 从积木栏（或者工作区）拖一块积木进坑，收不到 HTML5 的 drop —— Blockly 全程走指针
 * 事件。照 `library/snippets.ts` 那条现成的路：听工作区自己发的 `dragOutside` /
 * `endDrag`，落点靠松手那一刻的指针位置去问文档。
 *
 * `endDrag` 上的 `xml` 是 `Blockly.Events.EndBlockDrag` 在构造时就拍好的快照，所以事件
 * 攒到下一个 tick 才到也还是对的。
 *
 * 为什么「拖到浮在工作区上面的坑」也算 `isOutside`：积木库判「在不在编辑器里」看的是
 * 指针当前的 `e.target` 有没有被某个 `.injectionDiv` 装着（见 BlockDragger 里那段中文
 * 注释）。坑是盖在上面的 HTML，`e.target` 就是坑自己，所以哪怕坑正压在工作区上，这次
 * 拖动照样判在外面 —— 松手之后积木库自己 `ws.undo()` 把那块撤掉，坑这边只留下 XML。
 */

interface Zone {
    el: HTMLElement;
    accept: (xml: string) => void;
    hover: (over: boolean) => void;
}

const zones = new Set<Zone>();
const listened = new WeakSet<object>();
let carrying = false;
let pointerX = -1;
let pointerY = -1;
let hovered: Zone | null = null;

const zoneUnder = (x: number, y: number): Zone | null => {
    if (x < 0 && y < 0) {
        return null;
    }
    const el = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!el) {
        return null;
    }
    for (const zone of zones) {
        if (zone.el.contains(el)) {
            return zone;
        }
    }
    return null;
};

const setHover = (next: Zone | null): void => {
    if (next === hovered) {
        return;
    }
    hovered?.hover(false);
    hovered = next;
    hovered?.hover(true);
};

const trackPointer = (e: MouseEvent): void => {
    pointerX = e.clientX;
    pointerY = e.clientY;
    if (carrying) {
        setHover(zoneUnder(pointerX, pointerY));
    }
};

const onWorkspaceEvent = (e: Any): void => {
    if (!e || !zones.size) {
        return;
    }
    if (e.type === 'dragOutside') {
        carrying = !!e.isOutside;
        setHover(carrying ? zoneUnder(pointerX, pointerY) : null);
        return;
    }
    if (e.type !== 'endDrag') {
        return;
    }
    /*
     * 要不要收，只看 `isOutside` 和松手时指针在谁身上，**不看 carrying** ——
     * 后者要等 `dragOutside` 先到，而那个顺序保证不了（事件是攒到下一个 tick 才派发的，
     * 一路拖进来立刻松手时两条会一起到）。
     */
    const zone = e.isOutside ? zoneUnder(pointerX, pointerY) : null;
    carrying = false;
    setHover(null);
    if (!zone || !e.xml) {
        return;
    }
    const Blockly = blockly();
    const xml = typeof e.xml === 'string' ? e.xml : Blockly?.Xml?.domToText?.(e.xml);
    if (xml) {
        zone.accept(String(xml));
    }
};

/*
 * 每个画在屏幕上的工作区都要挂一次。挂的时机是**按下的那一刻**而不是装载的时候：积木
 * 栏和各个代码面板是陆续登记进 dragBridge 的，面板还能中途开关，一次性挂完会漏。
 * WeakSet 记着挂过谁，重复调用不会挂两遍。
 */
const attachAll = (): void => {
    forEachWorkspace(ws => {
        if (!ws || listened.has(ws)) {
            return;
        }
        listened.add(ws);
        try {
            ws.addChangeListener(onWorkspaceEvent);
        } catch {
            // 这个工作区已经拆了，下次还会有别的。
        }
    });
};

let installed = false;
const install = (): void => {
    if (installed) {
        return;
    }
    installed = true;
    // 捕获阶段：拖动是 Blockly 的指针手势，不会冒泡到 React 这边。
    const opts = {capture: true, passive: true} as const;
    for (const name of ['pointermove', 'mousemove', 'pointerup', 'mouseup']) {
        window.addEventListener(name, trackPointer as EventListener, opts);
    }
    window.addEventListener('pointerdown', attachAll, opts);
    window.addEventListener('mousedown', attachAll, opts);
    attachAll();
};

/**
 * 把一个元素登记成落点。
 *
 * @param el 落点元素（指针落在它或它的后代上就算）。
 * @param accept 收下拖进来的那段积木 XML。
 * @param hover 指针拖着积木进出落点时通知一声，界面据此把边框亮起来。
 * @returns 撤销登记。
 */
export const registerBlockDropZone = (
    el: HTMLElement,
    accept: (xml: string) => void,
    hover: (over: boolean) => void
): (() => void) => {
    install();
    const zone: Zone = {el, accept, hover};
    zones.add(zone);
    return () => {
        if (hovered === zone) {
            setHover(null);
        }
        zones.delete(zone);
    };
};
