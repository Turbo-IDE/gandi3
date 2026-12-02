/**
 * 「制作新的积木」里那块正在被编辑的积木，用**真实的渲染器**画。
 *
 * 之前它是一堆 CSS 拼出来的仿制品：一层 clip-path 当轮廓、几个伪元素当凹口凸起。仿到
 * 七八分就到头了 —— C 形积木尤其明显，一个 clip-path 描不出带口的形状，只能拿几条
 * 色带摞出来，怎么调都像裂开的。
 *
 * 现在改成在对话框里注入一个小工作区，放一块真的 `procedures_declaration`。它就是
 * Scratch 自己那张「制作新的积木」用的东西：形状、C 口、凹槽、字体全由渲染器画，和它
 * 将来在工作区里的样子一个像素都不差。
 *
 * **字就在积木里改。** Blockly 默认是在积木上方浮一个 HTML 输入框，位置只能一遍遍重算
 * 去追 SVG —— 面板还在做入场动画时它就按旧坐标摆好了（叠出两份字），面板关了它还要自己
 * 淡出（飘在关到一半的面板上）。所以这个工作区开了 `inlineFieldEditor`：输入框装在字段
 * 自己的 <foreignObject> 里，它就是积木的一部分，积木怎么动它就怎么动。点积木上的哪一格
 * 就在哪一格里打字，同时下面的抽屉切到那一格的设置。
 */

import {BLOCKS_MEDIA} from './loadBlockly';
import {blocklyColours} from './colours';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

/**
 * 积木上的一格。固定文字、参数，按它们在积木上的先后。
 *
 * 开头那段字（积木的名字）也只是一格固定文字：能清空、能删、能拖到参数后面，积木照样能
 * 从参数开始。以前它单独算「名字」、不进「内容」那一行，用户就找不到它。
 */
export interface Part {
    /** 稳定的 key：参数用参数 id，文字用它那个输入槽的名字。 */
    key: string;
    kind: 'label' | 'arg';
    /** 这一格上写的字。 */
    text: string;
    /** 只有参数有。 */
    id?: string;
    /** 's' 数字或文本、'b' 布尔、'c' 积木堆、'p' 积木堆参数（归它后面最近的那个积木堆）。只有参数有。 */
    type?: 's' | 'b' | 'c' | 'p';
}

/** 内部用：一格加上它画在屏幕上哪块地方，用来做点击命中。 */
interface Cell extends Part {
    node: Any;
}

export interface Declaration {
    dispose: () => void;
    /** 把当前这块积木的样子写成 mutation。 */
    toMutation: () => Any;
    /**
     * 加一格，返回新那一格的 key。
     *
     * 给了 after 就插在那一格后面，没给就接在末尾。
     */
    addText: (after?: string | null) => string | null;
    addString: (after?: string | null) => string | null;
    addBoolean: (after?: string | null) => string | null;
    addBranch: (after?: string | null) => string | null;
    addBranchArgument: (after?: string | null) => string | null;
    /** 换某个参数的类型。 */
    setArgType: (key: string, type: 's' | 'b') => void;
    /**
     * 按这个顺序重排所有格子。
     *
     * @returns 重排之后的 key 表。固定文字那几格的 key 每次重建都会换，调用方要靠位置
     *     而不是靠 key 认人。
     */
    reorder: (keys: string[]) => string[];
    /** 把某一格从积木上摘掉。 */
    remove: (key: string) => void;
    /** 换形状：普通 / 返回值 / 布尔。 */
    setShape: (shape: 'stack' | 'reporter' | 'boolean') => void;
    /** 换颜色。空串是跟着主题的自制积木色。 */
    setColour: (colour: string, shades: {primary: string; secondary: string; tertiary: string}) => void;
    /** 当前的 procCode，给重名检查用。 */
    getProcCode: () => string;
    /** 把光标放进积木第一格。 */
    focusName: () => void;
    /** 积木比框宽时，把这一格挪到眼前。 */
    reveal: (key: string) => void;
}

/**
 * 在一个容器里放一块自制积木声明，只读。
 *
 * @param host 放它的那个 div。
 * @param mutation 打开时那块积木的样子。
 * @param hooks onChange 是积木变了之后最新的格子表；onPick 是用户在积木上点了哪一格。
 * @returns 操作这块积木的几个口子。
 */
export const createDeclaration = (
    host: HTMLElement,
    mutation: Any,
    hooks: {onChange: (parts: Part[]) => void; onPick: (key: string) => void}
): Declaration | null => {
    const Blockly = blockly();
    if (!Blockly) {
        return null;
    }

    /*
     * 注入时把默认积木栏摘掉。
     *
     * `Blockly.inject` 在没给 toolbox 时会去拿 `Blockly.Blocks.defaultToolbox`，那是一
     * 整份积木栏文档 —— 这里一块都不需要。2.0 也是这么绕的。
     */
    const savedToolbox = Blockly.Blocks.defaultToolbox;
    Blockly.Blocks.defaultToolbox = null;
    let ws: Any;
    try {
        ws = Blockly.inject(host, {
            toolbox: null,
            trashcan: false,
            media: BLOCKS_MEDIA,
            colours: blocklyColours(),
            zoom: {controls: false, wheel: false, startScale: 0.9},
            frames: false,
            comments: false,
            collapse: false,
            // 积木永远被 centre() 摆在正中间，滚动条只剩噪音。
            scrollbars: false
        });
    } finally {
        Blockly.Blocks.defaultToolbox = savedToolbox;
    }

    /*
     * 这个工作区的字段就在积木里改（见 field_textinput.js 的 showInlineEditor_）。
     *
     * gandiFormWorkspace_ 是给内置插件看的：dropdown-searchable 会横扫每一个非积木栏
     * 工作区打开「插报告积木」的下拉，这里不要。
     */
    ws.gandiFormWorkspace_ = true;
    ws.config = ws.config ?? {};
    ws.config.useInputDropdown = false;
    ws.config.inlineFieldEditor = true;

    /*
     * 文字图层是给大作品省重绘用的：它把满屏的 <text> 收进一张 canvas，再把原来的
     * 元素设成 display:none。这里只有一块积木，省不到什么，却会和「就在字段里改」
     * 打架 —— 那条路要把这一格的 <text> 藏起来给输入框让位。
     */
    ws.textLayer?.dispose?.();
    ws.textLayer = null;

    const root = ws.newBlock('procedures_declaration');
    root.setMovable(false);
    root.setDeletable(false);
    root.contextMenu = false;

    const BRANCH_PREFIX: string = Blockly.PROCEDURES_BRANCH_INPUT_PREFIX ?? 'SUBSTACK';
    const BRANCH_ARGUMENT_EDITOR: string = Blockly.PROCEDURES_BRANCH_ARGUMENT_EDITOR_BLOCK_TYPE ??
        'argument_editor_branch';
    let gone = false;

    /** 积木现在有哪几格，按它们在积木上的先后。 */
    const cells = (): Cell[] => {
        const out: Cell[] = [];
        (root.inputList as Any[]).forEach((input: Any) => {
            if (input.type === Blockly.DUMMY_INPUT) {
                const field = input.fieldRow?.[0];
                if (!field) {
                    return;
                }
                out.push({
                    key: `label:${input.name}`,
                    kind: 'label',
                    text: String(field.getValue() ?? ''),
                    node: field
                });
            } else if (input.type === Blockly.INPUT_VALUE) {
                const held = input.connection?.targetBlock?.();
                out.push({
                    key: input.name,
                    kind: 'arg',
                    id: input.name,
                    type: held?.type === 'argument_editor_boolean' ? 'b' :
                        (held?.type === BRANCH_ARGUMENT_EDITOR ? 'p' : 's'),
                    text: String(held?.getFieldValue?.('TEXT') ?? ''),
                    node: held
                });
            } else if (input.type === Blockly.NEXT_STATEMENT) {
                const held = input.connection?.targetBlock?.();
                const id = String(input.name).substring(BRANCH_PREFIX.length);
                out.push({
                    key: id,
                    kind: 'arg',
                    id,
                    type: 'c',
                    text: String(held?.getFieldValue?.('VALUE') ?? ''),
                    node: held
                });
            }
        });
        return out;
    };

    const readParts = (): Part[] =>
        cells().map(({key, kind, text, id, type}) => ({key, kind, text, id, type}));

    /**
     * 把积木摆在小工作区正中间，并让这块地方跟着它长。
     *
     * 一个口的积木和三个口的积木高度差一倍多，固定高度要么把大的裁掉、要么给小的留一
     * 片空地。所以先按积木的高矮定容器，再居中。
     */
    /** 上一次给这块地方定的高。存着是为了不用每次去问 clientHeight（那要同步算布局）。 */
    let stageHeight = 0;

    const centre = (): void => {
        if (gone) {
            return;
        }
        const scale = ws.scale || 1;
        // 窗口矮的时候别让这块吃掉整个对话框：上限跟着视口走，放不下的积木靠拖动 / 滚轮看。
        const cap = Math.min(340, Math.max(150, Math.round(window.innerHeight * 0.4)));
        const wanted = Math.min(cap, Math.max(150, Math.round((root.height * scale) + 56)));
        if (Math.abs(stageHeight - wanted) > 2) {
            stageHeight = wanted;
            host.style.height = `${wanted}px`;
            Blockly.svgResize(ws);
        }
        const metrics = ws.getMetrics();
        if (!metrics) {
            return;
        }
        // 积木的尺寸和坐标是工作区单位，getMetrics 给的视野是像素。缩放不是 1 的时候
        // 这两个数直接相减会差出一截，积木就偏上。先把视野换算回工作区单位。
        const viewWidth = metrics.viewWidth / scale;
        const viewHeight = metrics.viewHeight / scale;
        const {x, y} = root.getRelativeToSurfaceXY();
        let dy = (viewHeight / 2) - (root.height / 2) - y;
        let dx = (viewWidth / 2) - (root.width / 2) - x;
        /*
         * 比视野还宽时默认靠右对齐，改到的那一头留在眼前；pan 是用户往右拖过去的那一截
         * （拖动 / 滚轮，见 onDown / onWheel），被挡在左边的格子靠它拉回来点。
         */
        const overflow = Math.max(0, root.width + (2 * PAN_MARGIN) - viewWidth);
        pan = Math.min(Math.max(pan, 0), overflow);
        host.classList.toggle('is-wide', overflow > 0);
        if (overflow > 0) {
            dx = viewWidth - PAN_MARGIN - root.width - x + pan;
        }
        /*
         * 比视野还高（多个 C 口）时贴着上沿放，名字那一行先在眼前；panY 是往下滚过去的那一截。
         */
        const overflowY = Math.max(0, root.height + (2 * PAN_MARGIN) - viewHeight);
        panY = Math.min(Math.max(panY, 0), overflowY);
        host.classList.toggle('is-tall', overflowY > 0);
        if (overflowY > 0) {
            dy = PAN_MARGIN - y - panY;
        }
        root.moveBy(dx, dy);
    };

    /** 积木比视野宽时两头各留的空（工作区单位），拖到头时边上的格子不贴着框。 */
    const PAN_MARGIN = 12;
    /** 用户把积木往右拖了多少（工作区单位）；0 = 靠右对齐。centre 里夹在能拖的范围内。 */
    let pan = 0;
    /** 用户把积木往上滚了多少（工作区单位）；0 = 贴着上沿。 */
    let panY = 0;
    const movable = (): boolean => host.classList.contains('is-wide') || host.classList.contains('is-tall');

    /** 让某一格整个露在视野里：被挡在左边或右边时把积木挪过去。 */
    const reveal = (el: Element | null): void => {
        if (!el || !movable()) {
            return;
        }
        const scale = ws.scale || 1;
        const metrics = ws.getMetrics();
        if (!metrics) {
            return;
        }
        /*
         * 按积木要停到的位置算，不按屏幕上此刻的位置：积木挪动有过渡，刚加完一格时
         * 屏幕上看到的还是半路上的样子。格子相对积木的偏移是不随过渡变的，量那个。
         */
        const box = el.getBoundingClientRect();
        const rootBox = root.getSvgRoot().getBoundingClientRect();
        const left = root.getRelativeToSurfaceXY().x + ((box.left - rootBox.left) / scale);
        const right = left + (box.width / scale);
        const viewWidth = metrics.viewWidth / scale;
        let moved = false;
        if (host.classList.contains('is-wide')) {
            if (left < PAN_MARGIN) {
                pan += PAN_MARGIN - left;
                moved = true;
            } else if (right > viewWidth - PAN_MARGIN) {
                pan -= right - (viewWidth - PAN_MARGIN);
                moved = true;
            }
        }
        if (host.classList.contains('is-tall')) {
            // 上下同理：用格子相对积木的偏移算出它停下之后的位置，再把它夹进视野。
            const top = root.getRelativeToSurfaceXY().y + ((box.top - rootBox.top) / scale);
            const bottom = top + (box.height / scale);
            const viewHeight = metrics.viewHeight / scale;
            if (top < PAN_MARGIN) {
                panY -= PAN_MARGIN - top;
                moved = true;
            } else if (bottom > viewHeight - PAN_MARGIN) {
                panY += bottom - (viewHeight - PAN_MARGIN);
                moved = true;
            }
        }
        if (moved) {
            centre();
        }
    };

    /*
     * 积木换个样子时做一次交叉溶解。
     *
     * 真积木的形状是渲染器一次画出来的路径，没有中间态可以补 —— 换形状、加一格、
     * 删一格都是「上一帧还是旧的，下一帧已经是新的」。所以在改之前把旧的那份 SVG
     * 原样复制一层压在底下，改完让它淡出、新的淡入；位置的变化交给 CSS 的 transform
     * 过渡（见 custom-block.css 里 .cbd-stage.is-live）。
     *
     * 改字不走这条：每敲一个字闪一下比不动还难受。
     */
    /**
     * 让声明块里每一块跟色的积木重新取一次颜色。
     *
     * C 口里那块「执行 (…)」的颜色跟着整条定义走（gandi-blocks 的
     * `followStackColour_` 读根积木的 `stackColour_`），参数那几格是影子块、描边取
     * 的是父积木的三级色。两样都是**造出来那一刻**定死的，所以每次积木结构变了都要
     * 补一次：改完颜色再加一个 C 口，新那块还穿着「自制积木」的红。
     */
    const paintKids = (): void => {
        for (const block of root.getDescendants(false) as Any[]) {
            if (block === root) {
                continue;
            }
            block.refreshStackColour_?.();
            block.updateColour?.();
        }
    };

    /**
     * 表单选的颜色。
     *
     * 颜色不在这块积木的 mutation 里（交回去时才由表单写上），而 rebuild 走的是
     * domToMutation：积木库照 mutation 重新上色，没写颜色就退回「自制积木」的粉。
     * 所以记在这里，每次结构变了之后再穿一次 —— 拖着换顺序、换参数类型都是这样变回粉的。
     */
    let paint: {colour: string; shades: {primary: string; secondary: string; tertiary: string}} | null = null;

    const applyPaint = (): void => {
        if (paint) {
            root.setColour(paint.shades.primary, paint.shades.secondary, paint.shades.tertiary);
            // C 口里那块「执行 (…)」跟着整条定义的颜色走（gandi-blocks 的
            // followStackColour_ 读根积木的 stackColour_）。这里的根就是声明块本身。
            root.stackColour_ = paint.colour;
        }
        paintKids();
    };

    const morph = (change: () => void): void => {
        const svg = root.getSvgRoot() as SVGGElement | null;
        let ghost: SVGGElement | null = null;
        if (svg && svg.parentNode && typeof svg.animate === 'function') {
            ghost = svg.cloneNode(true) as SVGGElement;
            ghost.style.pointerEvents = 'none';
            svg.parentNode.insertBefore(ghost, svg);
        }
        change();
        // 结构变了就补一次颜色，见 paint / paintKids
        applyPaint();
        if (!ghost || !svg) {
            return;
        }
        const leaving = ghost;
        leaving.animate([{opacity: 1}, {opacity: 0}],
            {duration: 170, easing: 'cubic-bezier(0.4, 0, 1, 1)'})
            .onfinish = () => leaving.remove();
        svg.animate([{opacity: 0.1}, {opacity: 1}],
            {duration: 230, easing: 'cubic-bezier(0, 0, 0.2, 1)'});
    };

    /*
     * 一帧只摆一次。
     *
     * 一次改动往往连着来好几个变更事件（加一格是删旧输入 + 建新输入 + 接上），每个都
     * 去量一遍视野、挪一次积木，就是一帧里好几次同步布局。攒到这一帧末尾做一次。
     */
    let centreQueued = false;
    const scheduleCentre = (): void => {
        if (centreQueued || gone) {
            return;
        }
        centreQueued = true;
        requestAnimationFrame(() => {
            centreQueued = false;
            centre();
        });
    };

    ws.addChangeListener(() => {
        if (gone) {
            return;
        }
        root.onChangeFn();
        scheduleCentre();
        hooks.onChange(readParts());
    });

    root.domToMutation(mutation);
    root.initSvg();
    root.render();
    centre();
    // 头一帧先老老实实摆好；位移过渡从下一帧起才生效，不然积木会从角落里飞进来。
    requestAnimationFrame(() => host.classList.add('is-live'));

    /*
     * 点哪一格，下面的抽屉就切到哪一格。
     *
     * 只是听一下，不拦 —— 这一下同时还要交给积木库去把光标放进那一格里。命中靠各格子
     * 的屏幕矩形，比按事件目标往上找父节点稳（字段的 <text> 常常不吃指针事件）。
     */
    const hit = (x: number, y: number): Cell | null => {
        let best: Cell | null = null;
        let bestArea = Infinity;
        for (const cell of cells()) {
            const el = cell.node?.fieldGroup_ ?? cell.node?.getSvgRoot?.();
            if (!el) {
                continue;
            }
            const box = el.getBoundingClientRect();
            if (x < box.left || x > box.right || y < box.top || y > box.bottom) {
                continue;
            }
            // 积木堆那一格是整个 C 口，套着别的格子；取最小的那个才选得准。
            const area = box.width * box.height;
            if (area < bestArea) {
                bestArea = area;
                best = cell;
            }
        }
        return best;
    };

    /** 某一格上写字的那个字段。 */
    const fieldOf = (cell: Cell | null): Any => {
        if (!cell?.node) {
            return null;
        }
        return cell.kind === 'arg' ?
            (cell.node.getField?.('TEXT') ?? cell.node.getField?.('VALUE')) :
            cell.node;
    };

    const onDown = (event: MouseEvent): void => {
        const cell = hit(event.clientX, event.clientY);
        if (!cell) {
            /*
             * 点到空处就收笔。
             *
             * 积木库那边为了不让「点这一格」的同一下把光标顶出去，手势开始时不再抢焦点
             * （setBrowserFocus）；代价是点画布空白也不会收。这块地方是我们自己的，
             * 在这儿补上。
             */
            Blockly.FieldTextInput?.hideInline?.();
            startPan(event);
            return;
        }
        hooks.onPick(cell.key);
        reveal(cell.node?.fieldGroup_ ?? cell.node?.getSvgRoot?.() ?? null);
        /*
         * 光标落进这一格 —— 自己开，不等积木库那套手势。
         *
         * 上一格的编辑器正因为失焦在收起，那一下会把这次手势吃掉，点第二格就只换了
         * 抽屉、没进编辑。排到下一轮任务里开，等收起走完。
         */
        const field = fieldOf(cell);
        if (field?.showEditor_) {
            window.setTimeout(() => {
                if (!gone) {
                    field.showEditor_();
                }
            }, 0);
        }
    };
    host.addEventListener('mousedown', onDown, true);

    /*
     * 积木比这块地方宽时，按住空处（积木上不是格子的地方也算）左右拖，或者滚轮，
     * 把被挡住的那一截拉进来。格子上按下去是选中、改字，不拖。
     */
    let stopPan: (() => void) | null = null;
    const startPan = (event: MouseEvent): void => {
        if (event.button !== 0 || !movable()) {
            return;
        }
        const scale = ws.scale || 1;
        const startX = event.clientX;
        const startY = event.clientY;
        const from = pan;
        const fromY = panY;
        const onMove = (move: MouseEvent): void => {
            if (!host.classList.contains('is-panning') &&
                Math.abs(move.clientX - startX) < 3 && Math.abs(move.clientY - startY) < 3) {
                return;
            }
            host.classList.add('is-panning');
            pan = from + ((move.clientX - startX) / scale);
            panY = fromY - ((move.clientY - startY) / scale);
            centre();
        };
        const onUp = (): void => {
            stopPan?.();
        };
        stopPan = () => {
            window.removeEventListener('mousemove', onMove, true);
            window.removeEventListener('mouseup', onUp, true);
            host.classList.remove('is-panning');
            stopPan = null;
        };
        window.addEventListener('mousemove', onMove, true);
        window.addEventListener('mouseup', onUp, true);
    };

    const onWheel = (event: WheelEvent): void => {
        const wide = host.classList.contains('is-wide');
        const tall = host.classList.contains('is-tall');
        if (!wide && !tall) {
            return;
        }
        const scale = ws.scale || 1;
        const sideways = Math.abs(event.deltaX) > Math.abs(event.deltaY);
        const delta = sideways ? event.deltaX : event.deltaY;
        if (!delta) {
            return;
        }
        // 竖滚轮：只有高放不下就竖着滚；只有宽放不下就当横着滚（按住 Shift 也横着）。
        if (tall && !sideways && !event.shiftKey) {
            event.preventDefault();
            panY += delta / scale;
        } else if (wide) {
            event.preventDefault();
            pan -= delta / scale;
        } else {
            return;
        }
        centre();
    };
    host.addEventListener('wheel', onWheel, {passive: false});
    // 高度上限跟视口走，窗口变了要重新定。
    const onResize = (): void => centre();
    window.addEventListener('resize', onResize);

    /**
     * 按一份新的格子表重画这块积木。
     *
     * proccode 就是这张表连起来：文字原样写进去，参数写成 %s / %b / %c / %p。加一格、删一格、
     * 挪位置、换类型全走这一条，所以顺序和内容永远和表单里看到的一致。
     *
     * @param list 新的格子表。
     */
    const rebuild = (list: Part[]): void => {
        const args = list.filter(part => part.kind === 'arg');
        let code = '';
        for (const part of list) {
            if (part.kind === 'arg') {
                code += ` %${part.type}`;
            } else if (part.text.trim()) {
                // 积木库按 %n/%b/%s/%c/%p 切 proccode，文字里的 % 要转义，不然会被当成参数。
                code += ` ${part.text.trim().replace(/%/g, '\\%')}`;
            }
        }
        const next = root.mutationToDom(true);
        next.setAttribute('proccode', code.replace(/\s+/g, ' ').trim());
        next.setAttribute('argumentids', JSON.stringify(args.map(a => a.id)));
        next.setAttribute('argumentnames', JSON.stringify(args.map(a => a.text)));
        next.setAttribute('argumentdefaults', JSON.stringify(args.map(a =>
            (a.type === 'b' ? 'false' : ''))));
        root.domToMutation(next);
        centre();
        hooks.onChange(readParts());
    };

    /**
     * 加一格。
     *
     * 积木库只会往末尾接，所以想插在中间就先接上再挪过去 —— 一次 rebuild，用户看到的
     * 只有一次变化。
     * @param make 叫积木库加那一格。
     * @param after 插在哪一格后面；不给就留在末尾。
     * @returns 新那一格的 key。
     */
    const addPart = (make: () => void, after?: string | null): string | null => {
        let key: string | null = null;
        morph(() => {
            // 先按 key 找到位置再让积木库加：固定文字那几格的 key 在积木重建之后就换了，加完再找
            // 就找不到（插到末尾去了）。已有的格子加完之后位置不变，按位置认就行。
            const at = after ? readParts().findIndex(part => part.key === after) : -1;
            make();
            const list = readParts();
            const last = list.length - 1;
            if (at >= 0 && at < last - 1) {
                list.splice(at + 1, 0, ...list.splice(last, 1));
                rebuild(list);
                key = readParts()[at + 1]?.key ?? null;
            } else {
                key = list[last]?.key ?? null;
            }
        });
        /*
         * 当场把新格子表交出去，不等变更事件。
         *
         * 积木库的事件攒到下一轮才发，表单却当场就把选中项切到新那一格：中间那一次
         * 渲染里格子表还是旧的、找不到新那一格，抽屉就收起一帧再打开 —— 整个对话框
         * 跟着矮一截又弹回来，就是「加内容时闪一下」。和选中项一起交，React 并成一次渲染。
         */
        hooks.onChange(readParts());
        // 积木变高（加了 C 口）时上面这块地方也当场跟着长，不晚一帧。
        centre();
        return key;
    };

    return {
        dispose: () => {
            gone = true;
            host.removeEventListener('mousedown', onDown, true);
            host.removeEventListener('wheel', onWheel);
            window.removeEventListener('resize', onResize);
            stopPan?.();
            try {
                ws.dispose();
            } catch {
                // 已经跟着面板一起没了。
            }
        },
        toMutation: () => root.mutationToDom(true),
        addText: after => addPart(() => root.addLabelExternal(), after),
        addString: after => addPart(() => root.addStringNumberExternal(), after),
        addBoolean: after => addPart(() => root.addBooleanExternal(), after),
        addBranch: after => addPart(() => root.addBranchExternal(), after),
        addBranchArgument: after => addPart(() => root.addBranchArgumentExternal(), after),
        setArgType: (key, type) => {
            morph(() => rebuild(readParts().map(part =>
                (part.key === key ? {...part, type} : part))));
        },
        reorder: keys => {
            const list = readParts();
            const next = keys
                .map(key => list.find(part => part.key === key))
                .filter((part): part is Part => !!part);
            if (next.length === list.length) {
                morph(() => rebuild(next));
            }
            return readParts().map(part => part.key);
        },
        remove: key => {
            morph(() => {
                const left = readParts().filter(part => part.key !== key);
                // 最后一个积木堆没了，积木堆参数就没有口可归，一起摘掉
                const hasBranch = left.some(part => part.type === 'c');
                rebuild(hasBranch ? left : left.filter(part => part.type !== 'p'));
            });
        },
        setShape: shape => morph(() => {
            root.setIsReporter(shape !== 'stack',
                shape === 'boolean' ? 'boolean' : 'string');
            root.updateDisplay_();
            centre();
        }),
        setColour: (colour, shades) => {
            paint = {colour, shades};
            applyPaint();
        },
        getProcCode: () => root.procCode_ ?? '',
        focusName: () => cells()[0]?.node?.showEditor_?.(),
        reveal: key => {
            const cell = cells().find(c => c.key === key);
            reveal(cell?.node?.fieldGroup_ ?? cell?.node?.getSvgRoot?.() ?? null);
        }
    };
};
