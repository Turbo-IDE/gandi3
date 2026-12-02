/**
 * 一页积木还在一批批放进来的时候，屏幕上该是什么样。
 *
 * 两件事用同一份数据：每串脚本最终占多大一块（工作区坐标）。
 *
 *  - **内容范围一开始就定下来。** 以前放一批积木就重算一次包围盒，滚动条的长度、位置跟着变
 *    几十次；加载中滚滚轮，Blockly 拿上一刻量的范围换算这一刻的滚动量，视口会被斜着拽走。
 *    装页时按 VM 里每串脚本的坐标 + 尺寸一次算出整页范围，填充期间工作区只认这个范围
 *    （`holdContentBox`），放完再按真积木校正一次。
 *  - **还没建好的脚本先放骨架。** 在它最终的位置画一块圆角矩形占位（`Skeleton`），真积木建好时
 *    就地拿掉，取代原来左下角的「正在加载积木 x / y」和画布中间的「长脚本待放置」卡片。
 *
 * 尺寸先查缓存（这串脚本上次真建出来时量过的大小），没有就按 VM 里的积木结构估。估不准没关系：
 * 只影响骨架的大小和滚动条在最后那一次校正里动多少，放完时一律以真积木为准，并且把真尺寸记进
 * 缓存，下一次就准了。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface ScriptBox {
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
    /** 顶块的类别（`--g-cat-<key>`），骨架按它上色。 */
    cat: string;
}

/** 量过的真尺寸，按「角色 + 顶块 id」记。只是尺寸，脚本改了大小也就是下一次校正时差一点。 */
const measured = new Map<string, {w: number; h: number}>();
const keyOf = (targetId: string, rootId: string): string => `${targetId}\n${rootId}`;

/*
 * 估算用的几个数（工作区单位）：从 gandi-blocks 纵向渲染器的常量起步（一行 48、帽子多 16、
 * C 形积木空口 24 / 下臂 24、参数里每套一层报告积木多 8），再拿真作品校过：PVZ_BN 四个大角色
 * 446 串，原始常量下真 / 估的中位数高 1.08、宽 1.16，按它放大。宽度没有字可量，按输入口和字段的
 * 个数粗估。
 */
const ROW = 52;
const HAT_EXTRA = 18;
const MOUTH_MIN = 26;
const ARM = 26;
const NEST = 8;
const BASE_W = 126;
const PER_SLOT_W = 60;
const INDENT = 16;

const isHat = (opcode: string): boolean =>
    /^event_when|^control_start_as_clone|^procedures_definition|_when/i.test(opcode) ||
    opcode.startsWith('event_');

/** 一个输入口里接的是不是一串语句（C 形积木的肚子），而不是参数。 */
const isStatement = (name: string, child: Any): boolean =>
    /^SUBSTACK/i.test(name) || !!child?.next;

export const categoryOf = (opcode: string): string => {
    const prefix = opcode.split('_')[0];
    switch (prefix) {
    case 'motion': return 'motion';
    case 'looks': return 'looks';
    case 'sound': return 'sounds';
    case 'control': return 'control';
    case 'event': return 'event';
    case 'sensing': return 'sensing';
    case 'operator': return 'operators';
    case 'pen': return 'pen';
    case 'data': return opcode.includes('list') ? 'data_lists' : 'data';
    case 'procedures': case 'argument': return 'more';
    default: return 'extension';
    }
};

/**
 * 按 VM 里的积木结构估一串脚本的宽高。循环沿 next 走（几千块一条链递归会爆栈），
 * 只在 C 形积木的肚子、参数里的报告积木处递归，那个深度是几十层的量级。
 */
const estimate = (all: Record<string, Any>, rootId: string): {w: number; h: number} => {
    const reporter = (id: string | null, depth: number): {w: number; d: number} => {
        const b = id ? all[id] : null;
        if (!b || depth > 40) {
            return {w: 0, d: 0};
        }
        if (b.shadow && Object.keys(b.inputs ?? {}).length === 0) {
            return {w: 40, d: 0};
        }
        let w = 50;
        let d = 0;
        for (const name of Object.keys(b.inputs ?? {})) {
            const inner = reporter(b.inputs[name].block ?? b.inputs[name].shadow ?? null, depth + 1);
            w += inner.w + 8;
            d = Math.max(d, inner.d + 1);
        }
        w += Object.keys(b.fields ?? {}).length * 40;
        return {w, d};
    };
    const chain = (startId: string | null, depth: number): {w: number; h: number} => {
        let w = 0;
        let h = 0;
        const seen = new Set<string>();
        for (let id = startId; id && !seen.has(id) && all[id]; id = all[id].next) {
            seen.add(id);
            const b = all[id];
            let rowW = BASE_W + (Object.keys(b.fields ?? {}).length * PER_SLOT_W);
            let rowH = ROW + (isHat(b.opcode) && id === startId && depth === 0 ? HAT_EXTRA : 0);
            let nest = 0;
            for (const name of Object.keys(b.inputs ?? {})) {
                const input = b.inputs[name];
                const child = input.block ? all[input.block] : null;
                if (child && !child.shadow && isStatement(name, child) && depth < 40) {
                    const body = chain(input.block, depth + 1);
                    rowH += Math.max(MOUTH_MIN, body.h) + ARM;
                    w = Math.max(w, INDENT + body.w);
                } else {
                    const inner = reporter(input.block ?? input.shadow ?? null, 0);
                    rowW += Math.max(PER_SLOT_W, inner.w);
                    nest = Math.max(nest, inner.d);
                }
            }
            rowH += Math.max(0, nest - 1) * NEST;
            w = Math.max(w, rowW);
            h += rowH;
        }
        return {w, h};
    };
    return chain(rootId, 0);
};

/** 只估、不查缓存（校准估算用）。 */
export const estimateScriptSize = estimate;

/** 一串脚本的大小：量过就用量过的，没量过就估。 */
export const sizeOfScript = (targetId: string, all: Record<string, Any>, rootId: string): {w: number; h: number} =>
    measured.get(keyOf(targetId, rootId)) ?? estimate(all, rootId);

/** 填完一页后把真尺寸记下来，下次装这一页（被挤出池子、整页重建）时骨架和范围就是准的。 */
export const rememberSizes = (targetId: string, ws: Any): void => {
    for (const block of (ws?.getTopBlocks?.(false) ?? []) as Any[]) {
        const size = block.getHeightWidth?.();
        if (size && size.width > 0 && size.height > 0) {
            measured.set(keyOf(targetId, block.id), {w: size.width, h: size.height});
        }
    }
};

/**
 * 填充期间工作区的内容范围就是这一个框。
 *
 * 实例上盖掉 `getBlocksBoundingBox`（`getContentDimensionsExact_` 只问它），返回预先算好的整页
 * 范围：放一批积木不再改滚动条，滚轮也不会被「上一刻的范围」换算歪。拖着积木的时候和真积木
 * 取并集 —— 拖到范围外要能把范围撑开，跟平时一样。返回的函数撤掉覆盖。
 */
export const holdContentBox = (
    ws: Any, box: {x: number; y: number; width: number; height: number}, dragging: () => boolean
): (() => void) => {
    const proto = Object.getPrototypeOf(ws);
    const own = Object.prototype.hasOwnProperty.call(ws, 'getBlocksBoundingBox');
    const previous = ws.getBlocksBoundingBox;
    ws.getBlocksBoundingBox = function (): Any {
        if (!dragging()) {
            return {...box};
        }
        const real = proto.getBlocksBoundingBox.call(this);
        if (!real || !(real.width > 0 || real.height > 0)) {
            return {...box};
        }
        const x = Math.min(box.x, real.x);
        const y = Math.min(box.y, real.y);
        return {
            x, y,
            width: Math.max(box.x + box.width, real.x + real.width) - x,
            height: Math.max(box.y + box.height, real.y + real.height) - y
        };
    };
    return () => {
        if (own) {
            ws.getBlocksBoundingBox = previous;
        } else {
            delete ws.getBlocksBoundingBox;
        }
    };
};

export const mergeBoxes = (
    a: {x: number; y: number; width: number; height: number},
    b: {x: number; y: number; width: number; height: number}
): {x: number; y: number; width: number; height: number} => {
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return {
        x, y,
        width: Math.max(a.x + a.width, b.x + b.width) - x,
        height: Math.max(a.y + a.height, b.y + b.height) - y
    };
};

export const unionOf = (boxes: ScriptBox[]): {x: number; y: number; width: number; height: number} | null => {
    if (boxes.length === 0) {
        return null;
    }
    let l = Infinity;
    let t = Infinity;
    let r = -Infinity;
    let b = -Infinity;
    for (const box of boxes) {
        l = Math.min(l, box.x);
        t = Math.min(t, box.y);
        r = Math.max(r, box.x + box.w);
        b = Math.max(b, box.y + box.h);
    }
    return {x: l, y: t, width: r - l, height: b - t};
};

const SVG = 'http://www.w3.org/2000/svg';
let shineSeq = 0;

/**
 * 还没建好的脚本的骨架。
 *
 * 一个 `<g>` 挂在积木画布的最底层（跟着平移、缩放走，真积木画在它上面），每块骨架两个 `<rect>`：
 * 一块类别色的低透明度底，一块共用渐变的微光。只给视口附近的骨架建元素，视口动了再补 / 收，
 * 几百串脚本在排队时文档里也只有屏幕上那几十块。微光是一个 SMIL 渐变动画，所有骨架共用；
 * 系统要求减少动态效果时不动。整层 `pointer-events: none`：拖画布、滚轮、右键都穿过去。
 */
export class Skeleton {
    private ws: Any;
    private layer: SVGGElement | null = null;
    private boxes = new Map<string, ScriptBox>();
    private shown = new Map<string, SVGGElement>();
    private frame = 0;
    private lastView = '';
    private shineId = '';

    constructor(ws: Any) {
        this.ws = ws;
    }

    /** 换一批要占位的脚本（整页重填时）；`keep` 为真时并进现有的（只补几串时）。 */
    show(boxes: ScriptBox[], keep = false): void {
        if (!keep) {
            this.boxes.clear();
            for (const el of this.shown.values()) {
                el.remove();
            }
            this.shown.clear();
        }
        for (const box of boxes) {
            this.boxes.set(box.id, box);
        }
        this.lastView = '';
        this.sync();
        this.loop();
    }

    /** 这串的真积木到了：拿掉它的骨架。和建积木在同一个任务里，中间不出帧，不会闪。 */
    remove(id: string): void {
        this.boxes.delete(id);
        const el = this.shown.get(id);
        if (el) {
            el.remove();
            this.shown.delete(id);
        }
        if (this.boxes.size === 0) {
            this.stop();
        }
    }

    clear(): void {
        this.boxes.clear();
        for (const el of this.shown.values()) {
            el.remove();
        }
        this.shown.clear();
        this.stop();
    }

    get size(): number {
        return this.boxes.size;
    }

    private stop(): void {
        window.cancelAnimationFrame(this.frame);
        this.frame = 0;
        this.layer?.remove();
        this.layer = null;
    }

    /** 视口一动就补 / 收骨架；没有骨架时不转。 */
    private loop(): void {
        if (this.frame || this.boxes.size === 0) {
            return;
        }
        const tick = (): void => {
            this.frame = 0;
            if (this.boxes.size === 0) {
                return;
            }
            this.sync();
            this.frame = window.requestAnimationFrame(tick);
        };
        this.frame = window.requestAnimationFrame(tick);
    }

    private ensureLayer(): SVGGElement | null {
        const canvas: SVGGElement | null = this.ws?.getCanvas?.() ?? null;
        if (!canvas) {
            return null;
        }
        if (this.layer && this.layer.parentNode === canvas) {
            return this.layer;
        }
        this.layer?.remove();
        const layer = document.createElementNS(SVG, 'g');
        layer.setAttribute('class', 'blocks-skeleton');
        layer.setAttribute('pointer-events', 'none');
        layer.setAttribute('aria-hidden', 'true');
        shineSeq += 1;
        this.shineId = `blocks-skeleton-shine-${shineSeq}`;
        const defs = document.createElementNS(SVG, 'defs');
        const grad = document.createElementNS(SVG, 'linearGradient');
        grad.setAttribute('id', this.shineId);
        grad.setAttribute('x1', '0');
        grad.setAttribute('x2', '1');
        grad.setAttribute('y1', '0');
        grad.setAttribute('y2', '0');
        for (const [offset, opacity] of [['0', '0'], ['0.5', '1'], ['1', '0']]) {
            const stop = document.createElementNS(SVG, 'stop');
            stop.setAttribute('offset', offset);
            stop.setAttribute('class', 'blocks-skeleton-stop');
            stop.setAttribute('stop-opacity', opacity);
            grad.appendChild(stop);
        }
        const still = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
        if (!still) {
            const anim = document.createElementNS(SVG, 'animateTransform');
            anim.setAttribute('attributeName', 'gradientTransform');
            anim.setAttribute('type', 'translate');
            anim.setAttribute('from', '-1 0');
            anim.setAttribute('to', '1 0');
            anim.setAttribute('dur', '1.8s');
            anim.setAttribute('repeatCount', 'indefinite');
            grad.appendChild(anim);
        }
        defs.appendChild(grad);
        layer.appendChild(defs);
        canvas.insertBefore(layer, canvas.firstChild);
        this.layer = layer;
        return layer;
    }

    /** 只画视口（加半屏余量）里的那些。 */
    private sync(): void {
        const ws = this.ws;
        const layer = this.ensureLayer();
        const m = ws?.getMetrics?.();
        if (!layer || !m || !(m.viewWidth > 0)) {
            return;
        }
        const sc = ws.scale || 1;
        const view = `${Math.round(m.viewLeft)},${Math.round(m.viewTop)},${Math.round(m.viewWidth)},${Math.round(m.viewHeight)},${sc}`;
        if (view === this.lastView && this.shown.size > 0) {
            return;
        }
        this.lastView = view;
        const padX = m.viewWidth / sc / 2;
        const padY = m.viewHeight / sc / 2;
        const l = (m.viewLeft / sc) - padX;
        const t = (m.viewTop / sc) - padY;
        const r = ((m.viewLeft + m.viewWidth) / sc) + padX;
        const b = ((m.viewTop + m.viewHeight) / sc) + padY;
        for (const [id, el] of this.shown) {
            const box = this.boxes.get(id);
            if (!box || box.x > r || box.x + box.w < l || box.y > b || box.y + box.h < t) {
                el.remove();
                this.shown.delete(id);
            }
        }
        for (const box of this.boxes.values()) {
            if (this.shown.has(box.id) || box.x > r || box.x + box.w < l || box.y > b || box.y + box.h < t) {
                continue;
            }
            const g = document.createElementNS(SVG, 'g');
            g.setAttribute('transform', `translate(${box.x},${box.y})`);
            const base = document.createElementNS(SVG, 'rect');
            const shine = document.createElementNS(SVG, 'rect');
            for (const rect of [base, shine]) {
                rect.setAttribute('width', String(Math.max(40, box.w)));
                rect.setAttribute('height', String(Math.max(24, box.h)));
                rect.setAttribute('rx', '10');
                g.appendChild(rect);
            }
            base.setAttribute('class', 'blocks-skeleton-base');
            base.style.setProperty('--sk-cat', `var(--g-cat-${box.cat}, var(--g-text))`);
            shine.setAttribute('class', 'blocks-skeleton-shine');
            shine.setAttribute('fill', `url(#${this.shineId})`);
            layer.appendChild(g);
            this.shown.set(box.id, g);
        }
    }
}

/** 每个工作区一层骨架，跟着工作区走（停放、取回都还是它）。 */
export const skeletonOf = (ws: Any): Skeleton => {
    if (!ws.blocksSkeleton_) {
        ws.blocksSkeleton_ = new Skeleton(ws);
    }
    return ws.blocksSkeleton_ as Skeleton;
};
