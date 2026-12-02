import {Mat, Vec, vec} from './geom';
import {Anchor, PathData, SubPath} from './path';
import {Doc, Fill, PathNode, SceneNode, Stroke, localBounds} from './doc';
import {matchNodes, SIMILAR_ENOUGH} from './match';

/**
 * 两帧之间的补间:给起始帧 a、结束帧 b 和一个 0..1 的 t,算出中间那张文档。
 *
 * 帧就是造型(见 PaintPanel 那边的说明)。补间在这里只做「一张造型 → 另一张
 * 造型」的纯插值:变换、透明度、纯色填充,以及结构一样(子路径数、锚点数都对得
 * 上)的路径的锚点。对不上的就按 t 就近取一边 —— 典型用法是复制一帧再挪/改,结
 * 构本来就一样。
 *
 * 变换用分解-插值-重组:平移/旋转/缩放/切变各自插,旋转走最短弧,省得线性混矩阵
 * 在大角度时中途缩水。
 */

const clamp01 = (t: number): number => (t < 0 ? 0 : t > 1 ? 1 : t);
const lerp = (a: number, b: number, t: number): number => a + ((b - a) * t);
const lerpVec = (a: Vec, b: Vec, t: number): Vec =>
    (a.x === b.x && a.y === b.y ? a : vec(lerp(a.x, b.x, t), lerp(a.y, b.y, t)));

const sameMat = (a: Mat, b: Mat): boolean =>
    a.a === b.a && a.b === b.b && a.c === b.c && a.d === b.d &&
    a.e === b.e && a.f === b.f;

/* ---- 矩阵分解 / 重组 --------------------------------------------------- */

interface Decomp {
    tx: number;
    ty: number;
    rot: number;
    sx: number;
    sy: number;
    shear: number;
}

/** 2D 仿射分解:平移 + 旋转 + 缩放 + 切变(CSS transform 那套算法)。 */
export const decompose = (m: Mat): Decomp => {
    let {a, b, c, d} = m;
    let sx = Math.hypot(a, b);
    if (sx === 0) {
        return {tx: m.e, ty: m.f, rot: 0, sx: 0, sy: 0, shear: 0};
    }
    a /= sx;
    b /= sx;
    let shear = (a * c) + (b * d);
    c -= a * shear;
    d -= b * shear;
    const sy = Math.hypot(c, d);
    if (sy !== 0) {
        c /= sy;
        d /= sy;
        shear /= sy;
    }
    // 行列式为负 = 有翻转,把它塞进 sx 里。
    if ((a * d) - (b * c) < 0) {
        a = -a;
        sx = -sx;
        shear = -shear;
    }
    return {tx: m.e, ty: m.f, rot: Math.atan2(b, a), sx, sy, shear};
};

/** 分解的逆:M = 平移 · 旋转 · 切变 · 缩放。 */
export const recompose = (d: Decomp): Mat => {
    const cos = Math.cos(d.rot);
    const sin = Math.sin(d.rot);
    return {
        a: d.sx * cos,
        b: d.sx * sin,
        c: d.sy * ((d.shear * cos) - sin),
        d: d.sy * ((d.shear * sin) + cos),
        e: d.tx,
        f: d.ty
    };
};

const det = (m: Mat): number => (m.a * m.d) - (m.b * m.c);

/**
 * 变换插值,旋转走最短弧。
 *
 * `pivot` 是图形自己的一个代表点（局部坐标，通常取包围盒中心）。给了它，插值就
 * 保证**这一点走直线**；不给则退回按矩阵的平移列插值。
 *
 * 为什么必须给：分解出来的 tx/ty 是矩阵第三列，不是「图形在哪」。绕一个远离原点
 * 的支点旋转时，那一列是「旋转 + 配套的大平移」，两者是一组的 —— 各自线性插值就
 * 对不上了。手臂绕肩膀转 77 度，起点 (221,155) 终点 (227,165) 几乎没动，中间帧
 * 却飞到 (283,156)，偏出六十多个单位。这就是「手臂直接飞了」。
 *
 * 给了 pivot 之后：先只插线性部分（旋转/缩放/切变），再解出平移，使得 pivot 恰好
 * 落在它起止位置的连线上。
 */
export const lerpMat = (a: Mat, b: Mat, t: number, pivot?: Vec): Mat => {
    // 没变的矩阵必须原样留下。分解再重组即使数学等价，也会带进浮点误差。
    if (sameMat(a, b)) {
        return a;
    }
    /** 线性部分（去掉平移）的插值。 */
    const linear = (): Mat => {
        // 有镜像(负行列式)时分解会歧义:退回分量线性混合,端点仍精确。
        if (det(a) < 0 || det(b) < 0) {
            return {
                a: lerp(a.a, b.a, t), b: lerp(a.b, b.b, t), c: lerp(a.c, b.c, t),
                d: lerp(a.d, b.d, t), e: 0, f: 0
            };
        }
        const da = decompose(a);
        const db = decompose(b);
        let rot = db.rot;
        while (rot - da.rot > Math.PI) {
            rot -= 2 * Math.PI;
        }
        while (rot - da.rot < -Math.PI) {
            rot += 2 * Math.PI;
        }
        return recompose({
            tx: 0,
            ty: 0,
            rot: lerp(da.rot, rot, t),
            sx: lerp(da.sx, db.sx, t),
            sy: lerp(da.sy, db.sy, t),
            shear: lerp(da.shear, db.shear, t)
        });
    };

    const m = linear();
    if (!pivot) {
        // 没有代表点可依，只能按平移列插 —— 老行为。
        const e = lerp(a.e, b.e, t);
        const f = lerp(a.f, b.f, t);
        return {...m, e, f};
    }
    // pivot 在两端各自的落点，中间走直线。
    const pa = vec((a.a * pivot.x) + (a.c * pivot.y) + a.e,
        (a.b * pivot.x) + (a.d * pivot.y) + a.f);
    const pb = vec((b.a * pivot.x) + (b.c * pivot.y) + b.e,
        (b.b * pivot.x) + (b.d * pivot.y) + b.f);
    const want = lerpVec(pa, pb, t);
    // 解平移：m 作用在 pivot 上之后，补一个位移让它落到 want。
    return {
        ...m,
        e: want.x - ((m.a * pivot.x) + (m.c * pivot.y)),
        f: want.y - ((m.b * pivot.x) + (m.d * pivot.y))
    };
};

/* ---- 颜色 --------------------------------------------------------------- */

interface RGBA {
    r: number;
    g: number;
    b: number;
    a: number;
}

const parseColour = (s: string): RGBA | null => {
    const str = s.trim();
    const hex = str.match(/^#([0-9a-f]{3,8})$/i);
    if (hex) {
        let h = hex[1];
        if (h.length === 3 || h.length === 4) {
            h = h.split('').map(ch => ch + ch).join('');
        }
        const r = parseInt(h.slice(0, 2), 16);
        const g = parseInt(h.slice(2, 4), 16);
        const b = parseInt(h.slice(4, 6), 16);
        const a = h.length >= 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
        return {r, g, b, a};
    }
    const rgb = str.match(/^rgba?\(([^)]+)\)$/i);
    if (rgb) {
        const parts = rgb[1].split(',').map(p => parseFloat(p));
        if (parts.length >= 3) {
            return {r: parts[0], g: parts[1], b: parts[2], a: parts.length >= 4 ? parts[3] : 1};
        }
    }
    return null;
};

const formatColour = (c: RGBA): string =>
    `rgba(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)}, ${Number(c.a.toFixed(3))})`;

/** 颜色插值;解析不了(比如 'none'/命名色)就按 t 就近取。 */
export const lerpColour = (a: string, b: string, t: number): string => {
    if (a === b) {
        return a;
    }
    const ca = parseColour(a);
    const cb = parseColour(b);
    if (!ca || !cb) {
        return t < 0.5 ? a : b;
    }
    return formatColour({
        r: lerp(ca.r, cb.r, t),
        g: lerp(ca.g, cb.g, t),
        b: lerp(ca.b, cb.b, t),
        a: lerp(ca.a, cb.a, t)
    });
};

/* ---- 填充 / 描边 -------------------------------------------------------- */

const lerpFill = (a: Fill, b: Fill, t: number, colours: boolean): Fill => {
    if (sameJson(a, b)) {
        return a;
    }
    if (!colours) {
        return a;
    }
    if (a.kind === 'solid' && b.kind === 'solid') {
        return {
            ...a,
            colour: lerpColour(a.colour, b.colour, t),
            opacity: lerp(a.opacity ?? 1, b.opacity ?? 1, t)
        };
    }
    return t < 0.5 ? a : b;
};

const lerpFills = (a: Fill[], b: Fill[], t: number, colours: boolean): Fill[] =>
    a.map((fill, i) => (b[i] ? lerpFill(fill, b[i], t, colours) : fill));

const lerpStroke = (a: Stroke, b: Stroke, t: number, opts: TweenOptions): Stroke => ({
    ...a,
    fill: lerpFill(a.fill, b.fill, t, opts.colours),
    width: opts.strokeWidth ? lerp(a.width, b.width, t) : a.width
});

const lerpStrokes = (a: Stroke[], b: Stroke[], t: number, opts: TweenOptions): Stroke[] =>
    a.map((stroke, i) => (b[i] ? lerpStroke(stroke, b[i], t, opts) : stroke));

/* ---- 路径几何 ----------------------------------------------------------- */

/**
 * 结构对得上才好逐锚点插值。
 *
 * 开着 alignAnchors 时只要子路径数一样就行 —— 锚点数不等的那条会先细分补齐
 * （见 alignSubPath）。关掉则要求锚点数也完全一样，对不上就整条不插值。
 */
const samePathStructure = (a: PathData, b: PathData, align: boolean): boolean =>
    a.subPaths.length === b.subPaths.length &&
    (align || a.subPaths.every((sub, i) =>
        sub.anchors.length === b.subPaths[i].anchors.length));

const lerpAnchor = (a: Anchor, b: Anchor, t: number): Anchor => ({
    at: lerpVec(a.at, b.at, t),
    in: lerpVec(a.in, b.in, t),
    out: lerpVec(a.out, b.out, t),
    join: a.join
});

/**
 * 在一条子路径里插一个点，不改变它的形状。
 *
 * 在第 `seg` 段的中点用 de Casteljau 切开：切出来的两段接起来和原来那一段完全重合，
 * 所以看上去什么都没变，只是多了一个可以参与插值的锚点。
 */
const splitAnchorAt = (anchors: Anchor[], seg: number): Anchor[] => {
    // 用 % n 回绕，闭合路径的最后一段（末点回到首点）自然也能切。
    const n = anchors.length;
    const from = anchors[seg];
    const to = anchors[(seg + 1) % n];
    const p0 = from.at;
    const c0 = vec(from.at.x + from.out.x, from.at.y + from.out.y);
    const c1 = vec(to.at.x + to.in.x, to.at.y + to.in.y);
    const p1 = to.at;
    const mid = (u: Vec, v: Vec): Vec => vec((u.x + v.x) / 2, (u.y + v.y) / 2);
    const a0 = mid(p0, c0);
    const a1 = mid(c0, c1);
    const a2 = mid(c1, p1);
    const b0 = mid(a0, a1);
    const b1 = mid(a1, a2);
    const at = mid(b0, b1);
    const out = anchors.slice();
    // 两端的手柄要跟着缩短，才保持原来的曲线。
    out[seg] = {...from, out: vec(a0.x - p0.x, a0.y - p0.y)};
    const next = (seg + 1) % n;
    out[next] = {...to, in: vec(a2.x - p1.x, a2.y - p1.y)};
    const made: Anchor = {
        at,
        in: vec(b0.x - at.x, b0.y - at.y),
        out: vec(b1.x - at.x, b1.y - at.y),
        join: 'smooth'
    };
    out.splice(seg + 1, 0, made);
    return out;
};

/**
 * 把锚点少的那条子路径补到和另一条一样多。
 *
 * 改形状最常见的做法就是加一个节点（钢笔工具双击就插一个），可两条路径的锚点数
 * 一旦不同，以前就整条不插值了 —— 形状一路保持起始帧，到最后一帧啪地跳过去。
 *
 * 补齐的办法是在**最长的那一段**上细分：切在中点，切完两段拼起来和原来那段完全
 * 重合，所以形状一点没变，只是多了个能参与插值的点。每次都挑当前最长的段，补出来
 * 的点分布才均匀，插值过程中不会某一段拧成一团。
 */
const alignSubPath = (short: SubPath, want: number): SubPath => {
    let anchors = short.anchors;
    if (anchors.length < 2) {
        return short;
    }
    const segCount = (): number =>
        (short.closed ? anchors.length : anchors.length - 1);
    let guard = 0;
    while (anchors.length < want && guard++ < 200) {
        // 找最长的一段（按弦长估就够，只是为了分布均匀）。
        let best = 0;
        let longest = -1;
        for (let i = 0; i < segCount(); i++) {
            const p = anchors[i].at;
            const q = anchors[(i + 1) % anchors.length].at;
            const d = Math.hypot(q.x - p.x, q.y - p.y);
            if (d > longest) {
                longest = d;
                best = i;
            }
        }
        anchors = splitAnchorAt(anchors, best);
    }
    return {...short, anchors};
};

const lerpPathData = (
    a: PathData, b: PathData, t: number, align: boolean
): PathData => {
    if (sameJson(a, b)) {
        return a;
    }
    return {
        subPaths: a.subPaths.map((sub, i) => {
            const other = b.subPaths[i];
            // 锚点数不等就把少的那边细分补齐 —— 形状不变，只是多几个插值用的点。
            const want = align
                ? Math.max(sub.anchors.length, other.anchors.length)
                : Math.min(sub.anchors.length, other.anchors.length);
            const from = align && sub.anchors.length < want
                ? alignSubPath(sub, want) : sub;
            const to = align && other.anchors.length < want
                ? alignSubPath(other, want) : other;
            return {
                anchors: from.anchors.map((anchor, j) =>
                    lerpAnchor(anchor, to.anchors[j] ?? anchor, t)),
                closed: sub.closed
            };
        })
    };
};

/* ---- 节点 / 文档 -------------------------------------------------------- */

/**
 * 只在一边有的东西怎么办。
 *
 * `cut` 是原来的行为：多出来那个从头到尾原样在那儿，换帧时“啡”地一下出现或消失。
 * 逐帧动画本来就这么画，所以得留着。
 *
 * `fade` 把它们当作透明度也在变：新来的从 0 淡入，要走的淡出到 0。
 */
export type Appear = 'cut' | 'fade';

/**
 * 淡入淡出时，两帧里都在的图层怎么办。
 *
 * `dissolve` 是整帧交叉溶解：**没有任何元素移动**，前一帧原样淡出、后一帧原样淡入。
 * 这是「淡入淡出」四个字最直白的意思，也是默认值。
 *
 * `motion` 只让配不上对的元素淡入淡出，配上对的照常做位移补间 —— 想要「一边走一边
 * 有东西出现」时用它。
 */
export type FadeStyle = 'dissolve' | 'motion';

/** 补间的全部可调项；见 paint/tweenPrefs 里面向用户的那一层。 */
export interface TweenOptions {
    appear: Appear;
    fade: FadeStyle;
    /** 配对相似度门槛，越高越保守（越倾向于「这是两个不同的东西」）。 */
    threshold: number;
    /** 前三轮都配不上时，是否按剩下的顺序硬配。误配的重灾区。 */
    indexFallback: boolean;
    /** 插值填充和描边的颜色。关掉则整段保持前一帧的颜色。 */
    colours: boolean;
    /** 插值描边宽度。 */
    strokeWidth: boolean;
    /**
     * 两帧的锚点数不一样时，把少的那边细分补齐再插值。
     *
     * 改形状最常见的做法就是加一个节点，而锚点数一旦不同就没法逐点配对。补齐的
     * 做法是在最长的那段上切中点（形状不变，只是多个能插值的点），于是形状能连续
     * 变过去，而不是一路保持起始帧、到最后一帧啪地跳过去。
     *
     * 关掉就退回老行为：锚点数不等的路径整段不插值。补出来的点毕竟是猜的 ——
     * 两个形状的节点在语义上并不对应时（比如一个是「手」一个是「脚」），逐点插值
     * 会拧成一团，那时宁可让它跳变。
     */
    alignAnchors: boolean;
}

export const DEFAULT_TWEEN: TweenOptions = {
    appear: 'cut',
    fade: 'dissolve',
    threshold: SIMILAR_ENOUGH,
    indexFallback: true,
    colours: true,
    strokeWidth: true,
    alignAnchors: true
};

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** 两端视觉数据逐项相同；id 不参与，因为旧造型每次读入都会得到一个新 id。 */
const sameNode = (a: SceneNode, b: SceneNode): boolean => {
    if (a.kind !== b.kind || !sameMat(a.transform, b.transform) ||
        (a.opacity ?? 1) !== (b.opacity ?? 1) || a.blend !== b.blend ||
        !sameJson(a.effects, b.effects)) {
        return false;
    }
    if (a.kind === 'path' && b.kind === 'path') {
        return sameJson(a.path, b.path) && sameJson(a.fills, b.fills) &&
            sameJson(a.strokes, b.strokes) && a.fillRule === b.fillRule &&
            sameJson(a.cornerRadius, b.cornerRadius) && (a.cornerSmoothing ?? 0) === (b.cornerSmoothing ?? 0) &&
            a.outline === b.outline;
    }
    if (a.kind === 'group' && b.kind === 'group') {
        return a.clip === b.clip && a.children.length === b.children.length &&
            a.children.every((child, i) => sameNode(child, b.children[i]));
    }
    if (a.kind === 'text' && b.kind === 'text') {
        return a.text === b.text && a.font === b.font && a.size === b.size &&
            a.weight === b.weight && a.italic === b.italic && a.align === b.align &&
            a.lineHeight === b.lineHeight && a.letterSpacing === b.letterSpacing &&
            sameJson(a.fills, b.fills) && sameJson(a.strokes, b.strokes);
    }
    if (a.kind === 'raster' && b.kind === 'raster') {
        return a.width === b.width && a.height === b.height &&
            a.cornerRadius === b.cornerRadius && sameJson(a.source, b.source);
    }
    return false;
};

/**
 * 图形自己的代表点（局部坐标），插值时让它走直线；见 lerpMat 的 pivot。
 *
 * 取局部包围盒的中心：它跟着图形，不受变换影响，而「中心走直线」正是人对
 * 「这个东西从这儿移到那儿」的预期。量不出来（空图形）就返回 undefined，
 * lerpMat 会退回老行为。
 */
const pivotOf = (node: SceneNode): Vec | undefined => {
    const box = localBounds(node);
    return box
        ? vec(box.x + (box.width / 2), box.y + (box.height / 2))
        : undefined;
};

const lerpCommon = <T extends SceneNode>(a: T, b: SceneNode, t: number): T => ({
    ...a,
    transform: lerpMat(a.transform, b.transform, t, pivotOf(a)),
    opacity: (a.opacity ?? 1) === (b.opacity ?? 1)
        ? a.opacity
        : lerp(a.opacity ?? 1, b.opacity ?? 1, t)
});

/** 插值一个节点。类型/结构对不上就只插变换和透明度,几何保持 a。 */
export const tweenNode = (
    a: SceneNode, b: SceneNode, t: number, opts: TweenOptions = DEFAULT_TWEEN
): SceneNode => {
    // 没动过的图层是硬边界：直接复用原节点，不经过矩阵分解、颜色格式化或锚点运算。
    if (sameNode(a, b)) {
        return a;
    }
    if (a.kind === 'path' && b.kind === 'path') {
        const node = lerpCommon(a as PathNode, b, t);
        return {
            ...node,
            fills: lerpFills(a.fills, b.fills, t, opts.colours),
            strokes: lerpStrokes(a.strokes, b.strokes, t, opts),
            path: samePathStructure(a.path, b.path, opts.alignAnchors)
                ? lerpPathData(a.path, b.path, t, opts.alignAnchors)
                : a.path
        };
    }
    if (a.kind === 'group' && b.kind === 'group') {
        const node = lerpCommon(a, b, t);
        // 组里多出来/少掉的孩子跟顶层一个待遇；见 tweenDocs。
        return {...node, children: tweenList(a.children, b.children, t, opts)};
    }
    if (a.kind === b.kind) {
        return lerpCommon(a, b, t);
    }
    // 类型都不同:没法混,就近取一边。
    return t < 0.5 ? a : b;
};

/** 一个节点按 visible（0..1）淡到多透明；null = 这一帧里它彻底不在。 */
const fadeTo = (node: SceneNode, visible: number): SceneNode | null => {
    if (visible <= 0) {
        return null;
    }
    // 乘而不是赋值：它自己本来就半透明的话，淡入不该把它推到全不透明。
    return {...node, opacity: (node.opacity ?? 1) * visible};
};

/** 一个只在一边存在的节点，在 t 处长什么样；null = 这一帧里它不在。 */
const lone = (
    node: SceneNode, visible: number, appear: Appear
): SceneNode | null => {
    if (appear === 'cut') {
        // 在就是完全在，不在就是完全不在。
        return visible >= 0.5 ? node : null;
    }
    return fadeTo(node, visible);
};

/**
 * 整帧交叉溶解：前一帧原样淡出，后一帧原样淡入，谁都不动。
 *
 * 配对在这里完全不参与 —— 「淡入淡出」要的就是「只有透明度在变」，任何一个元素只要
 * 挪了位置，这个承诺就破了。这也正是原来那个 bug：本该只淡出的图层被配上了对，于是
 * 顺带被拖着走了一段。
 *
 * 两边的图层各按自己那一帧里的层序摆放，前一帧的整体压在后一帧下面：后一帧是要留下
 * 的那个，让它盖在上面，最后一张补间帧才能平顺地接上真正的尾帧。
 */
const dissolve = (a: SceneNode[], b: SceneNode[], t: number): SceneNode[] => {
    const out: SceneNode[] = [];
    for (const node of a) {
        const item = fadeTo(node, 1 - t);
        if (item) {
            out.push(item);
        }
    }
    for (const node of b) {
        const item = fadeTo(node, t);
        if (item) {
            out.push(item);
        }
    }
    return out;
};

/**
 * 配对两串节点并逐对插值；只在一边有的交给 appear 处置。
 *
 * 配对不再是按下标（那个一遇到图层顺序变动就整串错位，「披风」会去和「刀」插值），
 * 而是先认身份、再认长相、最后才按下标兜底 —— 见 matchNodes。
 */
const tweenList = (
    a: SceneNode[], b: SceneNode[], t: number, opts: TweenOptions
): SceneNode[] => {
    if (opts.appear === 'fade' && opts.fade === 'dissolve') {
        return dissolve(a, b, t);
    }
    const {pairs, gone, born} = matchNodes(
        a, b,
        opts.appear === 'fade' ? 'identity' : 'motion',
        {threshold: opts.threshold, indexFallback: opts.indexFallback}
    );
    const rankA = new Map(a.map((node, i) => [node, i / Math.max(1, a.length - 1)]));
    const rankB = new Map(b.map((node, i) => [node, i / Math.max(1, b.length - 1)]));
    const entries: {node: SceneNode; rank: number; serial: number}[] = [];
    let serial = 0;

    /*
     * 每个图层带着自己在前后两帧中的相对层序位置，配对图层在两者之间插值。只在一边有的
     * 图层保持它原来的层序位置，只改变透明度；绝不能统一追加到最上层，否则淡出的刀鞘会
     * 突然盖住刀身。rank 相交时层序才切换，除此之外不会抖动。
     */
    for (const pair of pairs) {
        const from = rankA.get(pair.from) ?? 0;
        const to = rankB.get(pair.to) ?? from;
        entries.push({
            node: tweenNode(pair.from, pair.to, t, opts),
            rank: lerp(from, to, t),
            serial: serial++
        });
    }
    for (const node of gone) {
        const item = lone(node, 1 - t, opts.appear);
        if (item) {
            entries.push({node: item, rank: rankA.get(node) ?? 0, serial: serial++});
        }
    }
    for (const node of born) {
        const item = lone(node, t, opts.appear);
        if (item) {
            entries.push({node: item, rank: rankB.get(node) ?? 0, serial: serial++});
        }
    }
    entries.sort((x, y) => (x.rank - y.rank) || (x.serial - y.serial));
    return entries.map(entry => entry.node);
};

/** 在两帧之间取一张中间文档(t=0 是 a,t=1 是 b)。 */
export const tweenDocs = (a: Doc, b: Doc, t: number, opts: TweenOptions = DEFAULT_TWEEN): Doc => {
    const k = clamp01(t);
    return {
        // 交叉溶解时没有任何东西移动，旋转中心跟着插值就等于让整张图漂一段。
        rotationCentre: opts.appear === 'fade' && opts.fade === 'dissolve'
            ? a.rotationCentre
            : lerpVec(a.rotationCentre, b.rotationCentre, k),
        bitmapResolution: a.bitmapResolution,
        children: tweenList(a.children, b.children, k, opts)
    };
};
