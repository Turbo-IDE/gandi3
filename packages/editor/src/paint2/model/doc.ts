import {IDENTITY, Mat, Rect, Vec, rectTransform, rectUnion} from './geom';
import {PathData, drawnPath, pathBounds} from './path';
import {outlineStroke, taperOutline} from './pathFx';
import {onFontsChanged, textFamily} from './fonts';
import {t} from '@/i18n';
import {type StarSpec, starMatchesPath} from './starShape';

/**
 * What a costume is, as far as this editor is concerned.
 *
 * A tree of nodes in one unbounded coordinate space. There is no artboard, no
 * frame and no clipping rectangle, because a Scratch vector costume has none:
 * its SVG carries a viewBox computed from whatever is in it, so a shape drawn
 * a thousand units off to the left is simply part of the costume. Only a
 * *bitmap* has a fixed extent, and that extent belongs to the bitmap rather
 * than to the costume -- see RasterNode.
 *
 * The tree is immutable. Every edit returns a new document sharing the parts
 * that did not change, which is what makes undo a stack of references rather
 * than a stack of copies, and lets the renderer skip subtrees by identity.
 */

export type NodeId = string;

/**
 * How a layer combines with what is under it.
 *
 * The names are canvas' `globalCompositeOperation` values, which are also
 * SVG's `mix-blend-mode` values, so neither the renderer nor the exporter has
 * to translate.
 */
export type BlendMode =
    | 'normal' | 'multiply' | 'screen' | 'overlay' | 'darken' | 'lighten'
    | 'color-dodge' | 'color-burn' | 'hard-light' | 'soft-light'
    | 'difference' | 'exclusion' | 'hue' | 'saturation' | 'color' | 'luminosity';

export interface ColourStop {
    /** 0 at the start of the gradient, 1 at the end. */
    at: number;
    colour: string;
    /**
     * 这一段混色的「力度」：50% 的混色落在离本色标多远的地方（0..1，默认 0.5）。
     *
     * 存成「每个色标管到下一个色标那一段」而不是单独一张中点表，是因为色标一增
     * 一删、一排序，中点跟着它前面那个色标走才不会错位 —— 单独一张表得自己维护
     * 下标对应关系，删一个色标就全错一格。最后一个色标的 bias 没有意义。
     */
    bias?: number;
}

/**
 * One layer of paint.
 *
 * A list of these rather than a single colour, because that is what makes a
 * gradient over a solid, or a tint over an image, possible without grouping
 * duplicated shapes -- and it is how every modern editor models fill. Each
 * carries its own opacity and its own on/off, so a fill can be tried and put
 * aside without being deleted.
 *
 * Gradient coordinates are in the shape's own bounding box, 0..1 on each axis.
 * Absolute coordinates would look right until the shape was scaled, at which
 * point the gradient would stay behind.
 */
export type Fill =
    | {kind: 'solid'; colour: string; opacity?: number; on?: boolean}
    | {
        kind: 'linear';
        from: Vec;
        to: Vec;
        stops: ColourStop[];
        opacity?: number;
        on?: boolean;
    }
    | {
        kind: 'radial';
        centre: Vec;
        /** Radii as a fraction of the box, so an ellipse gradient is possible. */
        radius: Vec;
        /** 椭圆转了多少（弧度）。不转的时候不写，老文档读进来就是 0。 */
        angle?: number;
        stops: ColourStop[];
        opacity?: number;
        on?: boolean;
    }
    /**
     * 角度渐变（也叫旋转渐变 / 圆锥渐变）：颜色沿着绕中心的一圈转过去。
     *
     * angle 是 0 号色标所在的方向，radius 只决定把手画多远、以及非正圆时
     * 那一圈被拉扁成什么样 —— 角度渐变本身铺满整个形状，没有边界。
     */
    | {
        kind: 'angular';
        centre: Vec;
        radius: Vec;
        angle?: number;
        stops: ColourStop[];
        opacity?: number;
        on?: boolean;
    }
    /**
     * 菱形渐变：等色线是一圈一圈的菱形（切比雪夫/曼哈顿意义上的「圆」）。
     *
     * 和径向共用一套参数，差别只在距离怎么量 —— 于是两种之间来回切换，中心和
     * 半径都原样留着。
     */
    | {
        kind: 'diamond';
        centre: Vec;
        radius: Vec;
        angle?: number;
        stops: ColourStop[];
        opacity?: number;
        on?: boolean;
    }
    /**
     * 一张图片当填充。
     *
     * 图片是按图形的包围盒摆的，跟渐变一样 —— 于是缩放图形的时候填充跟着走，
     * 而不是留在原地被裁掉。
     */
    | {
        kind: 'image';
        image: ImageBitmap | HTMLCanvasElement | HTMLImageElement;
        /**
         * 怎么摆。
         *
         * cover 铺满并裁掉多余（Figma 的默认，照片放进一个框里通常要的就是
         * 这个）；contain 整张放进去，边上留空；stretch 拉变形；tile 按原始
         * 大小平铺。
         */
        mode?: 'cover' | 'contain' | 'stretch' | 'tile';
        /** 存回 SVG 用的原始字节，动过就作废。 */
        source?: {dataURI: string};
        opacity?: number;
        on?: boolean;
    };

export interface Stroke {
    fill: Fill;
    width: number;
    /**
     * Where the width sits relative to the outline.
     *
     * Canvas only strokes centred, so inside and outside are done by clipping;
     * see the renderer. Figma defaults to centre for a line and inside for a
     * closed shape, which is the more useful default and the one used here.
     */
    align?: 'center' | 'inside' | 'outside';
    /** 端点和拐角，缺省都是圆的；写出去时照实写，见 svgOut 的 strokeAttrs。 */
    cap?: 'butt' | 'round' | 'square';
    join?: 'miter' | 'round' | 'bevel';
    /**
     * 尖角最长能伸出去几倍线宽，超过就削成斜角。只对 `join: 'miter'` 起作用。
     *
     * 缺省 10：canvas 的默认值，也是 Scratch 旧编辑器和 Illustrator 写的值。SVG 自己的
     * 默认却是 4 —— 读外来文件时没写这个属性就按 4 收下（见 svgIn 的 readStroke），
     * 不然画板里伸出来的尖角到了舞台上就被削掉了。
     */
    miterLimit?: number;
    /** Dash lengths, alternating on and off. */
    dash?: number[];
    on?: boolean;
}

/**
 * What a shadow calls itself.
 *
 * A glow *is* a shadow -- zero offset, spread, a light colour -- and drawing it
 * is the same work, so it is not a kind of its own.  But someone who asked for
 * a glow and got a row labelled "drop shadow" has every reason to think the
 * button did nothing, so the name they picked is kept and shown.
 */
export type ShadowStyle = 'glow';

export type Effect =
    | {
        kind: 'dropShadow';
        offset: Vec;
        blur: number;
        /** Grows the shadow before blurring, as Figma's spread does. */
        spread?: number;
        colour: string;
        on?: boolean;
        /** Shown instead of the kind's own name; see ShadowStyle. */
        style?: ShadowStyle;
    }
    | {
        kind: 'innerShadow';
        offset: Vec;
        blur: number;
        spread?: number;
        colour: string;
        on?: boolean;
        style?: ShadowStyle;
    }
    | {kind: 'layerBlur'; blur: number; on?: boolean}
    | {
        /**
         * Blurs what is *behind* the layer, seen through it.
         *
         * Needs the layers below to have been drawn already, so the renderer
         * does it by taking what is on the canvas, blurring it, and painting
         * it back through the shape.
         */
        kind: 'backgroundBlur';
        blur: number;
        on?: boolean;
    };

interface NodeBase {
    id: NodeId;
    /** Shown in the layers list; empty means "call it by its kind". */
    name?: string;
    /**
     * How this node sits inside its parent. Position, rotation, scale and
     * skew all live here rather than as separate fields: one matrix composes,
     * four fields argue about order.
     */
    transform: Mat;
    hidden?: boolean;
    locked?: boolean;
    /** 0..1; absent means fully opaque. */
    opacity?: number;
    blend?: BlendMode;
    effects?: Effect[];
}

export interface PathNode extends NodeBase {
    kind: 'path';
    path: PathData;
    /** Back to front: fills[0] is painted first. */
    fills: Fill[];
    strokes: Stroke[];
    /**
     * How the overlapping parts of one path are filled.
     *
     * SVG's default is nonzero, and it matters: Scratch's own cat has ears
     * that overlap its head within a single path, and filling that with
     * evenodd punches holes where they cross. Only stored when it is not the
     * default, so a path that never said anything keeps saying nothing.
     */
    fillRule?: 'nonzero' | 'evenodd';
    /**
     * Corner rounding, applied when drawing rather than baked into the path.
     *
     * Non-destructive, as in Figma: the corners can be rounded, unrounded and
     * rounded differently without the original points ever being lost. A
     * single number rounds every sharp corner; the per-corner form is for
     * rectangles, in the order the anchors appear.
     */
    cornerRadius?: number | number[];
    /**
     * 圆角的平滑度（0–1，Figma 的 corner smoothing）：不为 0 时圆弧两头换成曲率连续的过渡，
     * 见 model/path 的 smoothAnchors。和 cornerRadius 一样只在画的时候算，不写就是 0，
     * 老造型和以前一模一样。
     */
    cornerSmoothing?: number;
    /**
     * Draw the stroke as a filled shape instead of stroking it.
     *
     * Non-destructive, for the same reason cornerRadius is: the line keeps its
     * own points and its own stroke, and this only says how to *draw* them. So
     * the three styles can be switched between freely, and switching back to
     * none gives the plain stroked line again.
     *
     * Baking it in instead -- replacing the path with its outline and dropping
     * the stroke -- means the second press outlines the outline, and since each
     * pass resamples and offsets along the normals, the point count doubles
     * every time and the shape creeps outwards. A few presses of that turns a
     * drawn line into a spray of spikes. See flattenOutlineCmd for making it
     * permanent on purpose.
     */
    outline?: OutlineStyle;
    /** Retained authoring parameters; only valid while they regenerate this path. */
    star?: StarSpec;
}

/**
 * How a stroke is turned into a filled shape; see PathNode.outline.
 *
 * 'stroke' is the plain even-width outline, 'taper' runs from the full width
 * down to a point, and 'leaf' swells in the middle and closes at both ends.
 */
export type OutlineStyle = 'stroke' | 'taper' | 'leaf';

/**
 * A bitmap sitting in the vector document.
 *
 * The mixed model: bitmaps are placed, moved, scaled and rotated like any
 * other node, and painting *on* one happens in a mode of its own reached by
 * double-clicking it. So this node has two sizes that must not be confused --
 * `width`/`height` are how many pixels the image has, and the transform is how
 * big it is drawn. Painting works in pixels; everything else works in document
 * units.
 */
export interface RasterNode extends NodeBase {
    kind: 'raster';
    /** The pixels. Owned by the node; edits replace it. */
    image: ImageBitmap | HTMLCanvasElement | HTMLImageElement;
    width: number;
    height: number;
    /**
     * Where this came from, kept so an untouched bitmap can be written back
     * out byte for byte rather than re-encoded.
     */
    source?: {dataURI: string};
    /** Rounded corners clip the image, as they do in Figma. */
    cornerRadius?: number;
    /**
     * 这是一段会动的画面（GIF 动图、视频），不是一张静止的位图。
     *
     * `image` 是它的第一帧：画不出活画面时的替身，命中测试、导出静态图也用它。真正的内容是
     * `media.bytes`，原样带着，存回去一个字节都不重编。画布上由 media/live 按时间取当前帧来画。
     * 像素一改（withPixels）它就退化成普通位图 —— 改帧走的是 GIF 的帧编辑，不是在这上面画。
     */
    media?: RasterMedia;
}

export interface RasterMedia {
    kind: 'gif' | 'video';
    /** gif / mp4 / webm，也是造型的 dataFormat。 */
    format: string;
    /** 文件原样的字节。不可变：换内容就是换一个新数组，播放器按这个对象认身份。 */
    bytes: Uint8Array;
}

export interface GroupNode extends NodeBase {
    kind: 'group';
    children: SceneNode[];
    /** Children are clipped to the first child's outline, as a mask. */
    clip?: boolean;
}

export interface TextNode extends NodeBase {
    kind: 'text';
    text: string;
    font: string;
    /**
     * 读进来的那份文件里原样的 font-family，带着后面那串备选字体。
     *
     * `font` 只记第一个（字体下拉、转轮廓、随作品嵌字形都认它），可文件里常写一长串：
     * 第一个本机没有，就往后找。只留第一个的话，回退就从那一长串变成了 sans-serif，
     * 改一笔、存一次，字形就换了。所以原样带着，只要 `font` 还是它的第一个就照用；
     * 换过字体它就作废。见 fonts.ts 的 textFamily。
     */
    fontStack?: string;
    size: number;
    weight?: number;
    italic?: boolean;
    align?: 'left' | 'center' | 'right';
    /** Multiplier on the font size; 1.2 when absent. */
    lineHeight?: number;
    letterSpacing?: number;
    fills: Fill[];
    strokes: Stroke[];
}

export type SceneNode = PathNode | RasterNode | GroupNode | TextNode;

export interface Doc {
    /** Top level, back to front: children[0] is drawn first. */
    children: SceneNode[];
    /**
     * The costume's rotation centre, in document units.
     *
     * A point, not a frame. Scratch keeps it beside the SVG rather than in it,
     * and it is what the stage rotates and positions the costume about, so the
     * editor shows it as a draggable cross and nothing else depends on it.
     */
    rotationCentre: Vec;
    /**
     * 造型的位图分辨率，缺省 1。
     *
     * Scratch 的位图造型通常以 2 存，也就是造型坐标里的一个单位只有舞台上的半
     * 个单位。舞台在造型坐标里有多大要乘上它，否则高清位图上画出来的舞台框只有
     * 实际的一半。矢量造型没有这回事，所以缺省就是 1。
     */
    bitmapResolution?: number;
}

export const emptyDoc = (): Doc => ({children: [], rotationCentre: {x: 0, y: 0}});

/* Paint helpers ----------------------------------------------------------- */

export const solid = (colour: string, opacity?: number): Fill =>
    ({kind: 'solid', colour, ...(opacity === undefined ? {} : {opacity})});

/** 带色标的那几种填充：四种渐变。 */
export type GradientFill = Extract<Fill, {stops: ColourStop[]}>;

/** 渐变的种类，按填充编辑器里那一排图标的顺序。 */
export const GRADIENT_KINDS: GradientFill['kind'][] =
    ['linear', 'radial', 'angular', 'diamond'];

export const isGradient = (fill: Fill | undefined): fill is GradientFill =>
    !!fill && (fill.kind === 'linear' || fill.kind === 'radial' ||
        fill.kind === 'angular' || fill.kind === 'diamond');

/** Whether a paint layer is switched on and would show. */
export const paintShows = (fill: Fill | undefined): boolean =>
    !!fill && fill.on !== false && (fill.opacity ?? 1) > 0;

export const hasFill = (node: SceneNode): boolean =>
    (node.kind === 'path' || node.kind === 'text') &&
    node.fills.some(paintShows);

export const strokeShows = (stroke: Stroke): boolean =>
    stroke.on !== false && stroke.width > 0 && paintShows(stroke.fill);

/** The stroke an outline style works from: the first live one. */
export const outlinedStroke = (node: PathNode): Stroke | null => {
    const stroke = node.strokes.find(s => s.on !== false && s.width > 0) ?? node.strokes[0];
    return stroke && stroke.width > 0 ? stroke : null;
};

/**
 * A path node as it is actually drawn.
 *
 * `outline` says to draw the stroke as a filled shape rather than to stroke
 * it, so the shape, the fills and the strokes all differ from what is stored.
 * Working it out here, once, keeps drawing, hit-testing and bounds agreeing --
 * and keeps the stored node untouched, so the style can be switched again or
 * turned off and the line comes back exactly as it was drawn.
 */
export const drawnAs = (node: PathNode): {
    path: PathData;
    fills: Fill[];
    strokes: Stroke[];
    fillRule: 'nonzero' | 'evenodd';
} => {
    const shape = drawnPath(node.path, node.cornerRadius, node.cornerSmoothing);
    const stroke = node.outline ? outlinedStroke(node) : null;
    if (!node.outline || !stroke) {
        return {
            path: shape,
            fills: node.fills,
            strokes: node.strokes,
            fillRule: node.fillRule ?? 'nonzero'
        };
    }
    const w = stroke.width;
    const path = node.outline === 'stroke'
        ? outlineStroke(shape, w, stroke.cap)
        : taperOutline(shape, w, node.outline === 'leaf' ? w : 0.5, node.outline === 'leaf');
    return {
        path,
        // The stroke becomes the shape, so it is what paints it -- and the
        // node's own fills stay underneath, as they were.
        fills: [...node.fills, stroke.fill],
        strokes: [],
        fillRule: 'evenodd'
    };
};

/** The widest switched-on stroke, which is what bounds have to allow for. */
export const widestStroke = (node: SceneNode): number => {
    if (node.kind !== 'path' && node.kind !== 'text') {
        return 0;
    }
    // Outlined, the stroke is the shape rather than something drawn around it,
    // so it no longer reaches past the outline that is already being measured.
    if (node.kind === 'path' && node.outline && outlinedStroke(node)) {
        return 0;
    }
    let widest = 0;
    for (const stroke of node.strokes) {
        if (!strokeShows(stroke)) {
            continue;
        }
        // An outside stroke reaches a full width beyond the outline; a centred
        // one reaches half; an inside one reaches nothing.
        const reach = stroke.align === 'outside'
            ? stroke.width * 2
            : stroke.align === 'inside' ? 0 : stroke.width;
        widest = Math.max(widest, reach);
    }
    return widest;
};

/**
 * How far the effects on a node spill past its shape, in its own units.
 *
 * 模糊按 1.5 倍算：画布和 SVG 里的模糊都是 σ = blur / 2 的高斯，看得见的尾巴拖到三个
 * σ 左右。以前只留了一倍 blur，存出去的 viewBox 从发光中间切过，舞台上的外发光被截
 * 成一个方框（编辑器里画布不裁，看着是好的）。
 */
export const effectReach = (node: SceneNode): number => {
    let reach = 0;
    for (const effect of node.effects ?? []) {
        if (effect.on === false) {
            continue;
        }
        if (effect.kind === 'dropShadow') {
            reach = Math.max(reach,
                Math.max(Math.abs(effect.offset.x), Math.abs(effect.offset.y)) +
                (effect.blur * 1.5) + Math.max(0, effect.spread ?? 0));
        } else if (effect.kind === 'layerBlur') {
            reach = Math.max(reach, effect.blur * 2);
        }
    }
    return reach;
};

/* Walking ---------------------------------------------------------------- */

export const isParent = (node: SceneNode): node is GroupNode => node.kind === 'group';

export const childrenOf = (node: SceneNode): SceneNode[] =>
    (isParent(node) ? node.children : []);

/** Every node, parents before their children. */
export function* walk(nodes: SceneNode[]): Generator<SceneNode> {
    for (const node of nodes) {
        yield node;
        if (isParent(node)) {
            yield* walk(node.children);
        }
    }
}

export const findNode = (doc: Doc, id: NodeId): SceneNode | null => {
    for (const node of walk(doc.children)) {
        if (node.id === id) {
            return node;
        }
    }
    return null;
};

/**
 * The chain from the top down to `id`, the node itself last.
 *
 * Needed for anything that works in a node's own coordinates: the matrix to
 * get there is the chain composed, and entering a group for editing needs to
 * know what it is inside.
 */
export const pathTo = (nodes: SceneNode[], id: NodeId): SceneNode[] | null => {
    for (const node of nodes) {
        if (node.id === id) {
            return [node];
        }
        if (isParent(node)) {
            const below = pathTo(node.children, id);
            if (below) {
                return [node, ...below];
            }
        }
    }
    return null;
};

/** The id of whatever contains `id`, or null when it is at the top. */
export const parentOf = (doc: Doc, id: NodeId): NodeId | null => {
    const chain = pathTo(doc.children, id);
    return chain && chain.length >= 2 ? chain[chain.length - 2].id : null;
};

/* Editing ---------------------------------------------------------------- */

/**
 * Replace one node, keeping everything else by identity.
 *
 * `edit` returning the node it was given means nothing changed, and the whole
 * tree comes back unchanged -- which the renderer and React both notice.
 * Returning null removes the node.
 */
export const replaceNode = (
    nodes: SceneNode[],
    id: NodeId,
    edit: (node: SceneNode) => SceneNode | null
): SceneNode[] => {
    let changed = false;
    const out: SceneNode[] = [];
    for (const node of nodes) {
        if (node.id === id) {
            const next = edit(node);
            // 改完还是同一个对象就当没改：上层靠引用相等判断「这一步有没有动文档」，
            // 平白造一个新数组会让撤销栈多出一步空白。
            if (next !== node) {
                changed = true;
            }
            if (next) {
                out.push(next);
            }
            continue;
        }
        if (isParent(node)) {
            const kids = replaceNode(node.children, id, edit);
            if (kids !== node.children) {
                changed = true;
                out.push({...node, children: kids});
                continue;
            }
        }
        out.push(node);
    }
    return changed ? out : nodes;
};

export const updateNode = (
    doc: Doc, id: NodeId, edit: (node: SceneNode) => SceneNode | null
): Doc => {
    const children = replaceNode(doc.children, id, node => {
        const next = edit(node);
        if (next?.kind === 'path' && next.star && node.kind === 'path' && next.path !== node.path &&
            !starMatchesPath(next.star, next.path)) {
            const cleared = {...next};
            delete cleared.star;
            return cleared;
        }
        return next;
    });
    return children === doc.children ? doc : {...doc, children};
};

/** Insert nodes at a position among a parent's children. */
export const insertNodes = (
    doc: Doc, parent: NodeId | null, at: number, nodes: SceneNode[]
): Doc => {
    if (parent === null) {
        const children = [...doc.children];
        children.splice(Math.max(0, Math.min(at, children.length)), 0, ...nodes);
        return {...doc, children};
    }
    return updateNode(doc, parent, node => {
        if (node.kind !== 'group') {
            return node;
        }
        const children = [...node.children];
        children.splice(Math.max(0, Math.min(at, children.length)), 0, ...nodes);
        return {...node, children};
    });
};

export const removeNodes = (doc: Doc, ids: NodeId[]): Doc => {
    const gone = new Set(ids);
    const strip = (nodes: SceneNode[]): SceneNode[] => {
        let changed = false;
        const out: SceneNode[] = [];
        for (const node of nodes) {
            if (gone.has(node.id)) {
                changed = true;
                continue;
            }
            if (isParent(node)) {
                const kids = strip(node.children);
                if (kids !== node.children) {
                    changed = true;
                    out.push({...node, children: kids});
                    continue;
                }
            }
            out.push(node);
        }
        return changed ? out : nodes;
    };
    const children = strip(doc.children);
    return children === doc.children ? doc : {...doc, children};
};

/* Measuring -------------------------------------------------------------- */

/*
 * 路径的包围盒按节点对象记住。
 *
 * 节点不可变（改一下就换一个新对象），可拖动时一帧要问好几遍：画的时候按它裁剪、选框、
 * 标尺、吸附各问一次，没动的那些路径每次都从曲线重算一遍。文字不记：字体到位之后同一个
 * 节点量出来的尺寸会变。返回的框是共用的，调用方不要改它。
 */
const pathBoxes = new WeakMap<PathNode, Rect | null>();

/** A node's bounds in its own coordinates, before its own transform. */
export const localBounds = (node: SceneNode): Rect | null => {
    switch (node.kind) {
    case 'path': {
        if (pathBoxes.has(node)) {
            return pathBoxes.get(node) ?? null;
        }
        // The shape as drawn: an outlined stroke is a ribbon wider than the
        // line it was made from, and widestStroke reports nothing for it
        // because the stroke has become the shape.  See drawnAs.
        const box = pathBounds(drawnAs(node).path, widestStroke(node));
        pathBoxes.set(node, box);
        return box;
    }
    case 'raster':
        return {x: 0, y: 0, width: node.width, height: node.height};
    case 'text':
        return textBounds(node);
    case 'group': {
        let box: Rect | null = null;
        for (const child of node.children) {
            box = rectUnion(box, boundsIn(child));
        }
        return box;
    }
    default:
        return null;
    }
};

/** 一个文字节点排好版之后的样子，画布、SVG 导出、文字转路径共用这一份。 */
export interface TextLayout {
    /** 最宽一行的推进宽度。 */
    width: number;
    /** 包围盒的高度：首行升部的顶到末行降部的底。 */
    height: number;
    /** 包围盒的顶，相对首行行盒的顶；半行距为负时会翘上去一点。 */
    top: number;
    /** 行高，像素。 */
    lineHeight: number;
    /** 每一行的基线，相对首行行盒的顶。 */
    baselines: number[];
}

/**
 * 节点的字体，写成 canvas / CSS 都认的那一串；`scale` 给屏幕坐标用。
 *
 * 字族名要走 `cssFamily` 加引号：名字里带括号的（中文字体的文件名十有八九长
 * 这样）不加引号就不是合法的 CSS 标识符，而 `ctx.font` 收到非法值时不报错，
 * 只是整句丢掉、继续用上一次的字体 —— 看起来就是「选了字体但没生效」。
 */
export const textFont = (node: TextNode, scale = 1): string =>
    `${node.italic ? 'italic ' : ''}${node.weight ?? 400} ${
        node.size * scale}px ${textFamily(node)}`;

/**
 * 文字的度量，用一张离屏 canvas 量出来。
 *
 * 文字节点的原点 (0,0) 是**首行行盒的左上角**，不是基线 —— 画之前得自己把基
 * 线算出来。这里以前按 `0.8em` 猜，猜出来的和真实升部差着好几个像素，中文更
 * 明显（CJK 的升部接近 1em，加上回退字体，跟西文根本不是一套度量），于是字画
 * 到包围盒外面去了。
 *
 * 现在按 CSS 摆行盒的那条规则算基线：`行高/2 + (升部 - 降部)/2`，也就是上下
 * 各分半个行距。用同一条规则，画布上的字才会和盖在上面那个 textarea 落在同一
 * 行上；SVG 导出和文字转路径也取这里的基线，四处一致。
 *
 * 升降部按行量：中文会落到回退字体上，一行一行量，中英混排的每一行才都对得
 * 上。量宽度时把字距也设上 —— 画的时候设了，量的时候不设，量出来的就不是画出
 * 来的宽度。
 *
 * 结果按字体和字串缓存：量一次不便宜，而文字很少变。
 */
let textCanvas: CanvasRenderingContext2D | null = null;
const textCache = new Map<string, TextLayout>();

/** 字体换了（用户传了新字体、内置字体刚下完）之前量的就不算数了。 */
export const clearTextCache = (): void => {
    textCache.clear();
};

const finiteOr = (value: number | undefined, fallback: number): number =>
    (typeof value === 'number' && Number.isFinite(value) ? value : fallback);

export const textLayout = (node: TextNode): TextLayout => {
    const key = `${node.font}|${node.size}|${node.weight ?? 400}|${
        node.italic ? 'i' : ''}|${node.letterSpacing ?? 0}|${
        node.lineHeight ?? 1.2}|${node.text}`;
    const had = textCache.get(key);
    if (had) {
        return had;
    }
    if (!textCanvas) {
        const canvas = document.createElement('canvas');
        textCanvas = canvas.getContext('2d');
        // 字体是异步到位的：没到位时量到的是回退字体的度量，到位了得重量一遍。
        onFontsChanged(clearTextCache);
        document.fonts.addEventListener('loadingdone', clearTextCache);
    }
    const lines = node.text.split('\n');
    const lineHeight = node.size * (node.lineHeight ?? 1.2);
    const ctx = textCanvas;
    const baselines: number[] = [];
    let width = 0;
    let top = 0;
    let bottom = 0;
    if (ctx) {
        ctx.font = textFont(node);
        (ctx as unknown as {letterSpacing: string}).letterSpacing =
            `${node.letterSpacing ?? 0}px`;
        lines.forEach((line, i) => {
            // 空行量空串：canvas 照样报字体本身的升降部，正好是 CSS 那根撑着
            // 空行的「支柱」。
            const m = ctx.measureText(line);
            const ascent = finiteOr(m.fontBoundingBoxAscent, node.size * 0.8);
            const descent = finiteOr(m.fontBoundingBoxDescent, node.size * 0.2);
            const baseline = (i * lineHeight) + (lineHeight / 2) + ((ascent - descent) / 2);
            width = Math.max(width, m.width);
            baselines.push(baseline);
            top = i === 0 ? baseline - ascent : Math.min(top, baseline - ascent);
            bottom = Math.max(bottom, baseline + descent);
        });
    } else {
        width = node.size * 0.6 * Math.max(...lines.map(l => l.length), 0);
        lines.forEach((_, i) => baselines.push((i * lineHeight) + (node.size * 0.8)));
        bottom = lineHeight * lines.length;
    }
    const layout: TextLayout = {
        width, top, height: Math.max(0, bottom - top), lineHeight, baselines
    };
    if (textCache.size > 5000) {
        textCache.clear();
    }
    textCache.set(key, layout);
    return layout;
};

export const measureText = (node: TextNode): {width: number; height: number} => {
    const {width, height} = textLayout(node);
    return {width, height};
};

const textBounds = (node: TextNode): Rect => {
    const {width, height, top} = textLayout(node);
    const x = node.align === 'center' ? -width / 2 : node.align === 'right' ? -width : 0;
    return {x, y: top, width, height};
};

/** A node's bounds in its parent's coordinates. */
export const boundsIn = (node: SceneNode): Rect | null => {
    const local = localBounds(node);
    if (!local) {
        return null;
    }
    /*
     * 文字的包围盒是字排出来的那一块，不含描边 —— 那个盒子同时是渐变的坐标系，
     * 不能动。描边往外铺的那半个宽度在这里补上，否则给文字加了描边、存出去的
     * viewBox 正好从字边上切过，舞台上那圈描边缺一半。
     */
    const reach = effectReach(node) +
        (node.kind === 'text' ? widestStroke(node) / 2 : 0);
    const grown = reach > 0
        ? {
            x: local.x - reach, y: local.y - reach,
            width: local.width + (reach * 2), height: local.height + (reach * 2)
        }
        : local;
    return rectTransform(node.transform, grown);
};

/**
 * Bounds ignoring effects, which is what the selection box and the layout
 * numbers should show -- a shadow is not part of the shape's size.
 */
export const tightBoundsIn = (node: SceneNode): Rect | null => {
    const local = localBounds(node);
    return local ? rectTransform(node.transform, local) : null;
};

export const docBounds = (doc: Doc): Rect | null => {
    let box: Rect | null = null;
    for (const node of doc.children) {
        box = rectUnion(box, boundsIn(node));
    }
    return box;
};

/** The matrix taking `id`'s local coordinates out to document coordinates. */
export const matrixTo = (doc: Doc, id: NodeId): Mat => {
    const chain = pathTo(doc.children, id);
    if (!chain) {
        return IDENTITY;
    }
    let m = IDENTITY;
    for (const node of chain) {
        m = {
            a: (m.a * node.transform.a) + (m.c * node.transform.b),
            b: (m.b * node.transform.a) + (m.d * node.transform.b),
            c: (m.a * node.transform.c) + (m.c * node.transform.d),
            d: (m.b * node.transform.c) + (m.d * node.transform.d),
            e: (m.a * node.transform.e) + (m.c * node.transform.f) + m.e,
            f: (m.b * node.transform.e) + (m.d * node.transform.f) + m.f
        };
    }
    return m;
};

/* Making ----------------------------------------------------------------- */

let counter = 0;
/*
 * 随机段取 10 位：协作里好几个人同时往同一张造型里画，各自的计数器都从 1 数起，
 * 靠 4 位随机数分开的话撞 id 的机会是真实存在的（撞了就是两个图形争同一条记录）。
 */
export const newId = (): NodeId => `n${(counter += 1).toString(36)}${
    Math.random().toString(36).slice(2, 7)}${Math.random().toString(36).slice(2, 7)}`;

export const pathNode = (
    path: PathData, fills: Fill[] = [], strokes: Stroke[] = []
): PathNode => ({
    id: newId(), kind: 'path', transform: IDENTITY, path, fills, strokes
});

export const groupNode = (children: SceneNode[]): GroupNode => ({
    id: newId(), kind: 'group', transform: IDENTITY, children
});

/** What the layers list calls a node that has not been named. */
export const nodeLabel = (node: SceneNode): string => {
    if (node.name) {
        return node.name;
    }
    switch (node.kind) {
    case 'path':
        return node.path.subPaths.length > 1 ? t('复合路径') : t('路径');
    case 'raster':
        return t('图片');
    case 'text':
        return node.text.slice(0, 18) || t('文字');
    case 'group':
        return node.clip ? t('蒙版组') : t('组');
    default:
        return t('图形');
    }
};
