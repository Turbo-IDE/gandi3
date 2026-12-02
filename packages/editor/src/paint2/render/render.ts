import {themeRevision} from '@/themes/apply';
import {compositeOver, withAlpha} from '@/themes/colour';
import {
    Doc, Effect, Fill, SceneNode, Stroke, TextNode, drawnAs, effectReach, isGradient, localBounds,
    outlinedStroke, paintShows, strokeShows, textFont, textLayout
} from '../model/doc';
import {Rect, Vec, rectGrow, rectOverlaps, rectTransform, scaleOf} from '../model/geom';
import {tracePath} from '../model/path';
import {gridStep} from '../model/snap';
import {offsetPath} from '../model/pathFx';
import {blurRadius, effectsOf, radialSquash, strokeSettings, styleOf} from './paint';
import {squashedStrokeStyle} from './gradient';
import {Viewport, visibleDocument, zoomOf} from './viewport';
import {liveFrame} from '../media/live';

/**
 * Drawing the document onto a 2D canvas.
 *
 * Canvas rather than SVG on purpose. An SVG document with a few thousand nodes
 * is a few thousand elements the browser lays out, hit tests and re-rasters --
 * which is exactly the wall the block editor spent this project's last two
 * weeks climbing over. A canvas costs one element however much is drawn on it,
 * hit testing is ours to do (and can be done properly, in document space), and
 * an unbounded canvas is a matrix rather than a scroll container.
 *
 * The cost is that nothing is drawn unless we draw it, which is the point of
 * this file.
 */

export interface Theme {
    background: string;
    grid: string;
    gridStrong: string;
    selection: string;
    handle: string;
    handleEdge: string;
    origin: string;
    /** 位图放大后每个像素的格线。 */
    pixelGrid: string;
    /** 舞台边框的主线。 */
    stageEdge: string;
    /** 贴着主线的第二条线，用来在同色图形上把边界衬出来。 */
    stageEdgeSoft: string;
    /** 舞台外那一圈压暗，画在背景上、图形之下。 */
    stageVeil: string;
}

export const DARK: Theme = {
    background: '#1b1f27',
    grid: 'rgba(255,255,255,0.035)',
    gridStrong: 'rgba(255,255,255,0.07)',
    selection: '#2d8cff',
    handle: '#ffffff',
    handleEdge: '#2d8cff',
    origin: 'rgba(255,255,255,0.35)',
    pixelGrid: 'rgba(255,255,255,0.22)',
    stageEdge: 'rgba(255,255,255,0.34)',
    stageEdgeSoft: 'rgba(0,0,0,0.4)',
    stageVeil: 'rgba(0,0,0,0.22)'
};

export const LIGHT: Theme = {
    background: '#f4f5f7',
    grid: 'rgba(0,0,0,0.04)',
    gridStrong: 'rgba(0,0,0,0.08)',
    selection: '#2d8cff',
    handle: '#ffffff',
    handleEdge: '#2d8cff',
    origin: 'rgba(0,0,0,0.3)',
    pixelGrid: 'rgba(0,0,0,0.22)',
    stageEdge: 'rgba(0,0,0,0.32)',
    stageEdgeSoft: 'rgba(255,255,255,0.55)',
    stageVeil: 'rgba(0,0,0,0.07)'
};

/* 按主题版本缓存：主题一变，版本号变，整张重算。 */
const themeCache = new Map<string, Theme>();
let themeCacheRevision = -1;

/**
 * 画布用的主题，跟着编辑器的主题令牌走。
 *
 * `variant` 是画布自己的明暗（canvasPrefs 里那个开关），和应用主题不一定一致：
 * 深色编辑器里可以开浅色画布来画深色图形。跟应用同明暗时底色、网格、文字都从
 * 令牌取，自定义主题整套跟过来；不一致时用上面写死的那张表，只把选区色换成
 * 主题的强调色 —— 画布底色跟界面不同才是它存在的意义。
 */
export const paintTheme = (variant: 'light' | 'dark'): Theme => {
    const rev = themeRevision();
    if (rev !== themeCacheRevision) {
        themeCache.clear();
        themeCacheRevision = rev;
    }
    const hit = themeCache.get(variant);
    if (hit) {
        return hit;
    }
    const base = variant === 'light' ? LIGHT : DARK;
    const style = getComputedStyle(document.documentElement);
    const v = (name: string, fallback: string): string => style.getPropertyValue(name).trim() || fallback;
    const accent = v('--g-accent', base.selection);
    let out: Theme;
    if ((document.documentElement.dataset.theme ?? 'dark') === variant) {
        const light = variant === 'light';
        const ink = v('--g-text', light ? '#000000' : '#ffffff');
        out = {
            ...base,
            background: compositeOver(v('--g-page', base.background), v('--g-bg-solid', base.background)),
            selection: accent,
            handleEdge: accent,
            grid: withAlpha(ink, light ? 0.04 : 0.035),
            gridStrong: withAlpha(ink, light ? 0.08 : 0.07),
            origin: withAlpha(ink, light ? 0.3 : 0.35),
            pixelGrid: withAlpha(ink, 0.22),
            stageEdge: withAlpha(ink, light ? 0.32 : 0.34)
        };
    } else {
        out = {...base, selection: accent, handleEdge: accent};
    }
    themeCache.set(variant, out);
    return out;
};

const drawGrid = (
    ctx: CanvasRenderingContext2D, view: Viewport, screen: Rect, theme: Theme, origin: Vec
): void => {
    const zoom = zoomOf(view);
    const step = gridStep(zoom);
    const box = visibleDocument(view, screen);
    const stepPx = step * zoom;
    if (stepPx < 4) {
        return;
    }

    /*
     * 网格属于造型坐标系，零线必须穿过造型原点（旋转中心），而不是每份 SVG 自己那个
     * 会随 viewBox 改变的文档 (0, 0)。切换造型时相机会保持旋转中心在屏幕上不动，因此以
     * rotationCentre 为基准后，所有帧的网格也会稳定在同一位置。
     */
    const firstX = Math.floor((box.x - origin.x) / step);
    const lastX = Math.ceil((box.x + box.width - origin.x) / step);
    const firstY = Math.floor((box.y - origin.y) / step);
    const lastY = Math.ceil((box.y + box.height - origin.y) / step);

    ctx.save();
    ctx.lineWidth = 1;
    for (const strong of [false, true]) {
        ctx.beginPath();
        ctx.strokeStyle = strong ? theme.gridStrong : theme.grid;
        for (let i = firstX; i <= lastX; i++) {
            const x = origin.x + (i * step);
            const isFifth = Math.abs(i % 5) === 0;
            if (isFifth !== strong) {
                continue;
            }
            // Half-pixel so a one-pixel line lands on a pixel rather than
            // between two, which is what makes a grid look grubby.
            const sx = Math.round((x * view.matrix.a) + view.matrix.e) + 0.5;
            ctx.moveTo(sx, screen.y);
            ctx.lineTo(sx, screen.y + screen.height);
        }
        for (let i = firstY; i <= lastY; i++) {
            const y = origin.y + (i * step);
            const isFifth = Math.abs(i % 5) === 0;
            if (isFifth !== strong) {
                continue;
            }
            const sy = Math.round((y * view.matrix.d) + view.matrix.f) + 0.5;
            ctx.moveTo(screen.x, sy);
            ctx.lineTo(screen.x + screen.width, sy);
        }
        ctx.stroke();
    }
    ctx.restore();
};

/**
 * 舞台框外面那一圈压暗。
 *
 * 画在背景和网格之上、图形之下 —— 盖在图形上会更"像裁切框",但取色器读的是画
 * 布上的最终颜色,一层半透明黑会让每个吸出来的颜色都偏暗。压暗只作用于底,框线
 * 本身由覆盖层画在最上面,所以图形挡不住它。
 */
const drawStageVeil = (
    ctx: CanvasRenderingContext2D, view: Viewport, screen: Rect, stage: Rect, theme: Theme
): void => {
    const box = rectTransform(view.matrix, stage);
    ctx.save();
    ctx.fillStyle = theme.stageVeil;
    ctx.beginPath();
    ctx.rect(screen.x, screen.y, screen.width, screen.height);
    // 反方向再画一圈舞台矩形，用非零环绕规则把中间掏空。
    ctx.moveTo(box.x, box.y);
    ctx.lineTo(box.x, box.y + box.height);
    ctx.lineTo(box.x + box.width, box.y + box.height);
    ctx.lineTo(box.x + box.width, box.y);
    ctx.closePath();
    ctx.fill();
    ctx.restore();
};

/** The costume's rotation centre: a cross, not a frame. */
const drawOrigin = (
    ctx: CanvasRenderingContext2D, view: Viewport, doc: Doc, theme: Theme
): void => {
    const {matrix} = view;
    const x = (matrix.a * doc.rotationCentre.x) + (matrix.c * doc.rotationCentre.y) + matrix.e;
    const y = (matrix.b * doc.rotationCentre.x) + (matrix.d * doc.rotationCentre.y) + matrix.f;
    const arm = 7;
    ctx.save();
    ctx.strokeStyle = theme.origin;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(Math.round(x) + 0.5, Math.round(y - arm) + 0.5);
    ctx.lineTo(Math.round(x) + 0.5, Math.round(y + arm) + 0.5);
    ctx.moveTo(Math.round(x - arm) + 0.5, Math.round(y) + 0.5);
    ctx.lineTo(Math.round(x + arm) + 0.5, Math.round(y) + 0.5);
    ctx.stroke();
    ctx.beginPath();
    // 圆心和十字、网格零线一样落在像素中心，否则会比十字的交点偏出去半个到一个像素（反馈 #314）
    ctx.arc(Math.round(x) + 0.5, Math.round(y) + 0.5, 3.5, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
};

/* Shapes ------------------------------------------------------------------ */

/*
 * 每个形状的轮廓存成一个 Path2D，按节点缓存。
 *
 * 以前每帧都拿 ctx.beginPath() + 逐段 bezierCurveTo 把轮廓重铺一遍 —— 一条路径几十
 * 个锚点，一份设计稿两三千条，光是发这些调用就够把一帧吃满，何况填充和描边还要各铺
 * 一次。Path2D 是浏览器那边存好的几何，交上去直接用，省掉的正是这段重复描述。
 *
 * 场景图是不可变的（改一个节点会换一个新对象），所以 WeakMap 按节点存就够 —— 节点没
 * 变，路径就没变；节点被替换掉，旧的连同它的 Path2D 一起回收，不必手动失效。
 *
 * 位图和文字不进这里：位图是个矩形，本来就便宜；文字每次都要重新排版，缓存了也不对。
 */
const outlines = new WeakMap<object, Path2D>();

const outlineOf = (node: SceneNode): Path2D | null => {
    if (node.kind !== 'path') {
        return null;
    }
    const had = outlines.get(node);
    if (had) {
        return had;
    }
    const made = new Path2D();
    // drawnAs, not the stored path: an outlined stroke is drawn as the
    // shape the stroke makes.  See PathNode.outline.
    tracePath(drawnAs(node).path, made);
    outlines.set(node, made);
    return made;
};

/**
 * Lay a node's outline into the context, ready to fill, stroke or clip.
 *
 * 路径类的走缓存（见 outlineOf），拿到的 Path2D 由调用方交给 fill/stroke/clip；
 * 其余的仍旧现铺进 ctx。所以两条路都得留着，见 fillWith 那几个包装。
 */
const traceNode = (ctx: CanvasRenderingContext2D, node: SceneNode): void => {
    if (node.kind === 'path') {
        ctx.beginPath();
        tracePath(drawnAs(node).path, ctx);
        return;
    }
    if (node.kind === 'raster') {
        ctx.beginPath();
        const r = Math.min(node.cornerRadius ?? 0, node.width / 2, node.height / 2);
        if (r > 0 && ctx.roundRect) {
            ctx.roundRect(0, 0, node.width, node.height, r);
        } else {
            ctx.rect(0, 0, node.width, node.height);
        }
    }
};

/*
 * 「铺好的那条路径」。
 *
 * lay() 要么把轮廓铺进 ctx（位图、遮罩那些现算的），要么给出一个缓存好的 Path2D。
 * 后者得让 fill/stroke/clip 知道，否则它们仍旧作用在 ctx 的当前路径上 —— 那条是空的，
 * 画出来什么都没有。用一个模块级的「刚刚铺的是谁」传，比给这一串函数各加一个参数干净。
 *
 * 单线程、同步画完，不存在两处交错的可能。
 */
let laid: Path2D | null = null;

const fillLaid = (ctx: CanvasRenderingContext2D, rule: CanvasFillRule): void => {
    if (laid) {
        ctx.fill(laid, rule);
    } else {
        ctx.fill(rule);
    }
};

const strokeLaid = (ctx: CanvasRenderingContext2D): void => {
    if (laid) {
        ctx.stroke(laid);
    } else {
        ctx.stroke();
    }
};

const clipLaid = (ctx: CanvasRenderingContext2D, rule?: CanvasFillRule): void => {
    if (laid) {
        ctx.clip(laid, rule);
    } else {
        ctx.clip(rule);
    }
};

const paintFills = (
    ctx: CanvasRenderingContext2D, fills: Fill[], box: Rect,
    rule: CanvasFillRule, lay: () => void
): void => {
    for (const fill of fills) {
        const style = styleOf(ctx, fill, box);
        if (!style) {
            continue;
        }
        const squash = radialSquash(fill, box);
        ctx.save();
        if (squash) {
            // An elliptical radial gradient is a circular one drawn through a
            // scale about its own centre -- and a turned one squashes along
            // its own axes, so the scale is sandwiched between the rotation
            // and its inverse.
            lay();
            clipLaid(ctx, rule);
            ctx.translate(squash.centre.x, squash.centre.y);
            ctx.rotate(squash.angle);
            ctx.scale(squash.scaleX, squash.scaleY);
            ctx.rotate(-squash.angle);
            ctx.translate(-squash.centre.x, -squash.centre.y);
            ctx.fillStyle = style;
            const big = rectGrow(box, Math.max(box.width, box.height) * 4);
            ctx.fillRect(big.x, big.y, big.width, big.height);
        } else {
            lay();
            ctx.fillStyle = style;
            fillLaid(ctx, rule);
        }
        ctx.restore();
    }
};

/**
 * Strokes, including the inside and outside alignments canvas has no notion
 * of.
 *
 * Canvas strokes centred on the outline. An inside stroke is therefore a
 * double-width centred stroke clipped to the shape, and an outside one is the
 * same clipped to everything *but* the shape -- which is what the even-odd
 * trick with the surrounding rectangle does.
 */
const paintStrokes = (
    ctx: CanvasRenderingContext2D, strokes: Stroke[], box: Rect, lay: () => void
): void => {
    for (const stroke of strokes) {
        if (!strokeShows(stroke)) {
            continue;
        }
        const round = styleOf(ctx, stroke.fill, box);
        if (!round) {
            continue;
        }
        const align = stroke.align ?? 'center';
        // 椭圆的径向渐变：描边没法像填充那样套变换（线宽会跟着扁），换成烘好的图案。
        // 伸出包围盒的量按最尖的拐角留。
        const style = (isGradient(stroke.fill)
            ? squashedStrokeStyle(ctx, stroke.fill, box, stroke.fill.opacity ?? 1,
                stroke.width * (stroke.join === 'miter' ? Math.max(2, stroke.miterLimit ?? 10) : 2))
            : null) ?? round;

        ctx.save();
        ctx.strokeStyle = style;
        strokeSettings(ctx, stroke);

        if (align === 'center') {
            lay();
            strokeLaid(ctx);
            ctx.restore();
            continue;
        }

        ctx.lineWidth = stroke.width * 2;
        lay();
        if (align === 'inside') {
            clipLaid(ctx);
        } else {
            /*
             * Everything except the shape: the shape plus a huge rectangle,
             * filled even-odd, is the outside.
             *
             * 这一条得把两者合成一条路径再裁，所以 Path2D 那边也要把矩形加进去 ——
             * 只裁缓存的那条轮廓，裁出来的正好是反的。
             */
            const outer = rectGrow(box, Math.max(box.width, box.height) * 4 + 1000);
            if (laid) {
                const both = new Path2D();
                both.addPath(laid);
                both.rect(outer.x, outer.y, outer.width, outer.height);
                ctx.clip(both, 'evenodd');
            } else {
                ctx.rect(outer.x, outer.y, outer.width, outer.height);
                ctx.clip('evenodd');
            }
        }
        lay();
        strokeLaid(ctx);
        ctx.restore();
    }
};

const paintText = (ctx: CanvasRenderingContext2D, node: TextNode, box: Rect): void => {
    const lines = node.text.split('\n');
    const {baselines} = textLayout(node);
    ctx.save();
    ctx.font = textFont(node);
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = node.align === 'center' ? 'center'
        : node.align === 'right' ? 'right' : 'left';
    if (node.letterSpacing) {
        (ctx as unknown as {letterSpacing: string}).letterSpacing =
            `${node.letterSpacing}px`;
    }

    lines.forEach((line, i) => {
        // 基线是量出来的（见 doc.ts 的 textLayout），不是按字号猜的 —— 猜出
        // 来的基线会让字画到包围盒外面去，中文尤其明显。
        const y = baselines[i] ?? 0;
        for (const fill of node.fills) {
            const style = styleOf(ctx, fill, box);
            if (!style) {
                continue;
            }
            ctx.fillStyle = style;
            ctx.fillText(line, 0, y);
        }
        for (const stroke of node.strokes) {
            if (!strokeShows(stroke)) {
                continue;
            }
            const style = styleOf(ctx, stroke.fill, box);
            if (!style) {
                continue;
            }
            ctx.strokeStyle = style;
            strokeSettings(ctx, stroke);
            ctx.strokeText(line, 0, y);
        }
    });
    ctx.restore();
};

/* Effects ----------------------------------------------------------------- */

/**
 * 外阴影 / 外发光：形状的一份副本，模糊后垫在它后面。
 *
 * 用 canvas 自带的 shadow，模糊交给浏览器。但开着 shadow 直接填形状会把形状本身也
 * 染上阴影色，所以把副本挪到老远的地方去画，再用 shadowOffset 只把阴影拉回视野里。
 *
 * 关键在于 **shadowOffset 和 shadowBlur 不受当前变换矩阵影响**，它们永远是设备像素。早先这里
 * 用 ctx.translate(-AWAY, 0) 把形状挪走，那是用户坐标 —— 两边只有 100% 缩放时才恰好抵消，
 * 别的缩放下形状被扔出去 AWAY×(1−缩放) 个像素就再也拉不回来，阴影看上去就是“没生效”。
 * 所以挪走这一下直接改设备空间的 e（而不是 ctx.translate）：形状旋转了也不会歪到别的
 * 方向去。偏移和模糊半径则乘上缩放换算成设备像素，不乘的话放大看时阴影会越来越硬。
 */
const paintDropShadows = (
    ctx: CanvasRenderingContext2D, node: SceneNode, shadows: Extract<Effect,
        {kind: 'dropShadow'}>[], box: Rect, rule: CanvasFillRule, lay: () => void
): void => {
    if (shadows.length === 0) {
        return;
    }
    // 从节点自己的单位到设备像素的总缩放：设备像素比 × 镜头 × 一路下来每一层的缩放。
    const m = ctx.getTransform();
    const s = scaleOf(m);
    const AWAY = 1e5;
    for (const shadow of shadows) {
        ctx.save();
        ctx.shadowColor = shadow.colour;
        ctx.shadowBlur = blurRadius(shadow.blur) * 2 * s;
        ctx.shadowOffsetX = (shadow.offset.x * s) + AWAY;
        ctx.shadowOffsetY = shadow.offset.y * s;
        ctx.fillStyle = '#000';
        ctx.setTransform(m.a, m.b, m.c, m.d, m.e - AWAY, m.f);
        /*
         * 扩展：让阴影比形状大一圈。
         *
         * 要均匀地大 —— 沿着轮廓到处多出同样的一截。按包围盒缩放只对矩形成立：三角
         * 形的尖角会跑得比边远得多。跟内阴影一样用 offsetPath 沿法线偏移；位图和文字
         * 没有路径可偏，只能退回包围盒缩放。
         */
        const spread = shadow.spread ?? 0;
        if (spread !== 0 && node.kind === 'path') {
            // 偏移过的轮廓是这一次现算的，不是节点本身那条，所以铺进 ctx。
            laid = null;
            ctx.beginPath();
            tracePath(offsetPath(drawnAs(node).path, spread), ctx);
        } else {
            if (spread !== 0 && box.width > 0 && box.height > 0) {
                const cx = box.x + (box.width / 2);
                const cy = box.y + (box.height / 2);
                ctx.translate(cx, cy);
                ctx.scale(
                    (box.width + (spread * 2)) / box.width,
                    (box.height + (spread * 2)) / box.height
                );
                ctx.translate(-cx, -cy);
            }
            lay();
        }
        fillLaid(ctx, rule);
        ctx.restore();
    }
};

/**
 * An inner shadow: darkness that leaks in from the edge, not a copy of the
 * shape laid on top of itself.
 *
 * Drawn as the shape's *complement* -- a huge rectangle with the shape punched
 * out of it -- blurred, and clipped to the shape.  What survives the clip is
 * the blur bleeding inwards from the outline, which is exactly what an inner
 * shadow is.
 */
const paintInnerShadows = (
    ctx: CanvasRenderingContext2D, node: SceneNode, box: Rect, lay: () => void,
    rule: CanvasFillRule
): void => {
    // filter 的半径是设备像素，不跟变换矩阵走；不乘缩放的话放大看时阴影会越来越硬。
    const s = scaleOf(ctx.getTransform());
    for (const shadow of effectsOf(node.effects, 'innerShadow')) {
        ctx.save();
        lay();
        clipLaid(ctx, rule);

        ctx.filter = shadow.blur > 0 ? `blur(${blurRadius(shadow.blur) * s}px)` : 'none';
        ctx.fillStyle = shadow.colour;
        ctx.translate(shadow.offset.x, shadow.offset.y);

        /*
         * The hole, widened by the spread.
         *
         * It has to widen *evenly* -- the shadow hugs the edge all the way
         * round.  Scaling the shape about its middle, which is what this used
         * to do, only does that for a rectangle: on a triangle the corners
         * travel much further than the edges.  offsetPath moves every point
         * along its own normal, which is the same distance everywhere.
         */
        const spread = shadow.spread ?? 0;
        const hole = node.kind === 'path'
            ? (spread !== 0
                ? offsetPath(drawnAs(node).path, spread)
                : drawnAs(node).path)
            : null;

        /*
         * The rectangle and the hole go into one path, and `lay` is not used
         * for the hole: it begins a path of its own, which would throw the
         * rectangle away -- leaving evenodd to fill the shape itself rather
         * than its complement.  That is what made the shadow come out as a
         * blurred copy of the shape sitting on top of it.
         */
        const outer = rectGrow(box, Math.max(box.width, box.height) * 2 + 200);
        ctx.beginPath();
        ctx.rect(outer.x, outer.y, outer.width, outer.height);
        if (hole) {
            tracePath(hole, ctx);
        } else if (node.kind === 'raster') {
            const r = Math.min(node.cornerRadius ?? 0, node.width / 2, node.height / 2);
            if (r > 0 && ctx.roundRect) {
                ctx.roundRect(0, 0, node.width, node.height, r);
            } else {
                ctx.rect(0, 0, node.width, node.height);
            }
        }
        ctx.fill('evenodd');
        ctx.restore();
    }
};

/* Painting a node --------------------------------------------------------- */

/**
 * 一个节点在设备像素里占的方框：包围盒放大特效外溢，再往外留 `pad`，最后夹到
 * 画布里。离屏图层和背景模糊都按这个开图。
 */
const devicePatch = (
    ctx: CanvasRenderingContext2D, node: SceneNode, inParent: Rect, pad: number
): {x: number; y: number; width: number; height: number} | null => {
    const reach = effectReach(node);
    // effectReach 是节点自己的单位，inParent 已经是父空间的了。
    const ink = reach > 0
        ? rectGrow(inParent, Math.max(reach, reach * scaleOf(node.transform)))
        : inParent;
    const box = rectTransform(ctx.getTransform(), ink);
    const x = Math.max(0, Math.floor(box.x - pad));
    const y = Math.max(0, Math.floor(box.y - pad));
    const width = Math.min(ctx.canvas.width, Math.ceil(box.x + box.width + pad)) - x;
    const height = Math.min(ctx.canvas.height, Math.ceil(box.y + box.height + pad)) - y;
    return width > 0 && height > 0 ? {x, y, width, height} : null;
};

/*
 * 离屏图层，按嵌套深度一层一张。
 *
 * 一个带图层模糊的组里再套一个带图层模糊的图形时，两张图会同时在用，所以不能
 * 只留一张。尺寸只增不减、按 64 取整，理由和下面那张暂存图一样。
 */
const layers: HTMLCanvasElement[] = [];
let layerDepth = 0;
/**
 * 这一层的离屏图；`above` 给同一层里还要多用几张的（见 paintShadowedLayer），
 * 取的是再往下几层的那张 —— 它们此刻都空着。
 */
const layerCanvas = (width: number, height: number, above = 0): HTMLCanvasElement => {
    const depth = layerDepth + above;
    if (!layers[depth]) {
        layers[depth] = document.createElement('canvas');
    }
    const canvas = layers[depth];
    const round = (n: number): number => Math.ceil(n / 64) * 64;
    if (canvas.width < width || canvas.height < height) {
        canvas.width = Math.max(canvas.width, round(width));
        canvas.height = Math.max(canvas.height, round(height));
    }
    return canvas;
};

/**
 * 图层模糊：整个节点先画到一张离屏图上，糊一次，再贴回来。
 *
 * 这是这个文件里最值钱的一段。canvas 的 `filter` 是**逐个绘制调用**生效的：浏
 * 览器给每一次 fill / stroke 单独开一张离屏图层、模糊、再合回来，而那张图层的
 * 大小取的是**当前裁剪区**，不裁就是整张画布。所以以前只要把 filter 挂在上下
 * 文上，一个图形的两层外阴影 + 填充 + 内阴影 + 描边就是五六张全屏位图的分配和
 * 模糊 —— 实测 36 个这样的图形画一帧要 17 秒。
 *
 * 改成先画到一张只有这个节点那么大的图上、只糊一次，代价就回到「画一遍图形 +
 * 糊一张小位图」。顺带把画面改对了：图层模糊的定义(以及导出 SVG 时用的
 * feGaussianBlur)是糊**这一层合成后的结果**，不是分别糊每一笔再叠起来。
 *
 * 混合模式要留到贴回去的时候和真正的画布做，跟一张空白离屏图混合是没有意义
 * 的；不透明度也在贴回去时乘 —— SVG 里是先过滤镜、再整体降透明度，多层填充、
 * 组叠出来的颜色这样才对。背景模糊在调用这里之前已经画到主画布上了，进去再画
 * 一次会取到空白的背景。
 */
const paintBlurred = (
    ctx: CanvasRenderingContext2D, node: SceneNode, inParent: Rect,
    visible: Rect, zoom: number, radius: number
): boolean => {
    if (layerDepth >= 8) {
        // 嵌套深到这个份上，模糊已经看不出层次了，别再往下开图。
        return false;
    }
    const patch = devicePatch(ctx, node, inParent, Math.ceil(radius * 3) + 2);
    if (!patch) {
        return false;
    }
    const layer = layerCanvas(patch.width, patch.height);
    const into = layer.getContext('2d');
    if (!into) {
        return false;
    }
    const {x, y, width, height} = patch;
    into.setTransform(1, 0, 0, 1, 0, 0);
    // 整张擦干净，不只是这次要用的那一块：图层是复用的，里面套着的背景模糊会按
    // 这张图的尺寸去取样，留着上一帧的残留就会被取到。
    into.clearRect(0, 0, layer.width, layer.height);
    const m = ctx.getTransform();
    into.setTransform(m.a, m.b, m.c, m.d, m.e - x, m.f - y);

    layerDepth += 1;
    try {
        paintNode(into, soloOf(node), visible, zoom);
    } finally {
        layerDepth -= 1;
    }

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = node.opacity ?? 1;
    if (node.blend && node.blend !== 'normal') {
        ctx.globalCompositeOperation = node.blend as GlobalCompositeOperation;
    }
    ctx.filter = `blur(${radius}px)`;
    ctx.drawImage(layer, 0, 0, width, height, x, y, width, height);
    ctx.restore();
    return true;
};

/*
 * 画进离屏图的「只剩本体的自己」：不透明度、混合、背景模糊、图层模糊都剥掉，按节点存。
 *
 * 这几样都在贴回去那一下做（背景模糊在那之前已经画到下面了），画进去的只是节点本身连同
 * 它的阴影。按节点存的理由和下面的 bareOf 一样：每帧新拷一份的话，按节点缓存的轮廓
 * （outlineOf）一次都命中不了。
 */
const solos = new WeakMap<SceneNode, SceneNode>();
/**
 * 已经画在离屏图里的那几份（soloOf、bareOf 给的）：它们所在的那张图本身就是隔离的，
 * 不必再开一层（剪切蒙版组剥掉混合之后仍然满足 isolates 的条件，不挡住会一层层开到底）。
 */
const layered = new WeakSet<SceneNode>();
const soloOf = (node: SceneNode): SceneNode => {
    let solo = solos.get(node);
    if (!solo) {
        const kept = (node.effects ?? []).filter(e => e.on !== false &&
            e.kind !== 'backgroundBlur' && e.kind !== 'layerBlur');
        solo = {
            ...node, opacity: undefined, blend: undefined, effects: kept.length ? kept : undefined
        } as SceneNode;
        solos.set(node, solo);
        layered.add(solo);
    }
    return solo;
};

const blended = (node: SceneNode): boolean => !!node.blend && node.blend !== 'normal';

/* 组里有没有带混合模式的东西（藏起来的不算），按节点存。 */
const blendsInside = new WeakMap<SceneNode, boolean>();
const hasBlendInside = (node: SceneNode): boolean => {
    if (node.kind !== 'group') {
        return false;
    }
    const had = blendsInside.get(node);
    if (had !== undefined) {
        return had;
    }
    const found = node.children.some(child => !child.hidden && (blended(child) || hasBlendInside(child)));
    blendsInside.set(node, found);
    return found;
};

/*
 * 节点画出来会伸出包围盒多远，节点自己的单位；按节点存。
 *
 * 包围盒（localBounds）只按描边宽度的一半往外放：尖角能伸出去 miterLimit 倍的半个线宽，方头
 * 端点斜着能伸出去 √2 倍，文字的字形常常越过字体的上下边界。直接画在画布上时这些不要紧；
 * 画进一张按包围盒开的离屏图就会被切掉，所以开图时按这里多留一圈。宁多勿少：多了只是图大
 * 一点。
 */
const reaches = new WeakMap<SceneNode, number>();
const inkReach = (node: SceneNode): number => {
    const had = reaches.get(node);
    if (had !== undefined) {
        return had;
    }
    let reach = 0;
    if (node.kind === 'path' || node.kind === 'text') {
        for (const stroke of node.strokes) {
            if (!strokeShows(stroke) || stroke.align === 'inside') {
                continue;
            }
            // 外描边是双倍宽裁出来的，伸出轮廓一整个线宽；居中的伸出半个。
            const half = stroke.align === 'outside' ? stroke.width : stroke.width / 2;
            const tip = (stroke.join ?? 'round') === 'miter' ? Math.max(1.5, stroke.miterLimit ?? 10) : 1.5;
            reach = Math.max(reach, half * tip);
        }
        if (node.kind === 'text') {
            reach += node.size * 0.5;
        }
    } else if (node.kind === 'group') {
        for (const child of node.children) {
            reach = Math.max(reach, inkReach(child) * scaleOf(child.transform));
        }
    }
    reaches.set(node, reach);
    return reach;
};

/**
 * 这个节点的不透明度和混合模式要不要整体做（先画进离屏图，见 paintIsolated）。
 *
 * 组要：孩子们先合成好，才整体半透明、整体混合。路径和文字画出来不止一笔（几层填充、填充
 * 加描边）时也要。只有一笔的 —— 一层填充的路径、一张位图 —— 直接用画布的 globalAlpha 和
 * 混合模式画出来就是对的，不开图。
 *
 * 剪切蒙版组、开着背景模糊的组在浏览器和舞台上也是隔离的（后者导出时写着
 * isolation:isolate，见 svgOut 的 lookAttrs）：里面带混合模式的图形只和组里的东西混。所以
 * 它们里面有混合模式时也整组先画；没有的话隔不隔离画出来一样，不开图。
 */
const isolates = (node: SceneNode): boolean => {
    if (layered.has(node)) {
        return false;
    }
    const faded = (node.opacity ?? 1) < 1;
    if (node.kind === 'group') {
        if (faded || blended(node)) {
            return true;
        }
        const glassy = effectsOf(node.effects, 'backgroundBlur').some(e => e.blur > 0);
        const inner = node.clip ? node.children.slice(1) : glassy ? node.children : [];
        return inner.some(child => !child.hidden && (blended(child) || hasBlendInside(child)));
    }
    if (!faded && !blended(node)) {
        return false;
    }
    if (node.kind !== 'path' && node.kind !== 'text') {
        return false;
    }
    // 描边画成形状（outline）的路径：那条描边成了一层填充，见 drawnAs。
    const outlined = node.kind === 'path' && node.outline ? outlinedStroke(node) : null;
    const strokes = outlined
        ? (paintShows(outlined.fill) ? 1 : 0)
        : node.strokes.filter(strokeShows).length;
    return node.fills.filter(paintShows).length + strokes > 1;
};

/**
 * 先把整个节点画到一张离屏图上，再整体降透明度、整体混合着贴回来。
 *
 * SVG 里 opacity 和 mix-blend-mode 作用在**整个元素**上：组是孩子们先合成好的样子，路径是它
 * 几层填充、描边先叠好的样子（导出时拆成几个元素的也包在一个 `<g>` 里，见 svgOut），然后才
 * 整体半透明、整体和下面混合。舞台、缩略图都是这么画的，Figma 的组也是。画布的 globalAlpha
 * 和 globalCompositeOperation 却是逐笔生效的：
 *
 * - 组的不透明度往下传不下去（孩子自己那句 `globalAlpha = …` 是赋值不是相乘）；就算传得
 *   下去，组里重叠的零件也会彼此透出来，看到的是一堆各自半透明的零件。
 * - 组的混合模式会被孩子们继承：每个孩子各自和下面混，组里上一层盖住下一层这件事没了。
 * - 多层填充、带描边的路径和文字，每一层各自半透明、各自混合，叠出来的颜色不对。
 *
 * 所以按正常混合、不透明地画进离屏图，贴回来的时候才乘上自己的 alpha、用自己的混合模式。
 * 不透明、正常混合的组不走这里：它的孩子照旧直接画在下面的东西上，各自的混合模式和组外面
 * 的东西混（组对混合是透明的，舞台上也一样）。
 *
 * 贴不出去（尺寸为零、嵌套太深）就返回 false，让调用方退回直接画 —— 透明度和混合会不准，
 * 但总比整个节点不见了强。
 */
const paintIsolated = (
    ctx: CanvasRenderingContext2D, node: SceneNode, inParent: Rect, visible: Rect, zoom: number
): boolean => {
    if (layerDepth >= 8) {
        return false;
    }
    const m = ctx.getTransform();
    const s = scaleOf(m) * scaleOf(node.transform);
    const patch = devicePatch(ctx, node, inParent, 2 + Math.ceil(inkReach(node) * s));
    if (!patch) {
        return false;
    }
    const layer = layerCanvas(patch.width, patch.height);
    const into = layer.getContext('2d');
    if (!into) {
        return false;
    }
    const {x, y, width, height} = patch;
    into.setTransform(1, 0, 0, 1, 0, 0);
    // 整张擦干净而不只是要用的那块：图层是复用的，残留会被里面的背景模糊取到。
    into.clearRect(0, 0, layer.width, layer.height);
    into.setTransform(m.a, m.b, m.c, m.d, m.e - x, m.f - y);
    layerDepth += 1;
    try {
        paintNode(into, soloOf(node), visible, zoom);
    } finally {
        layerDepth -= 1;
    }

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = node.opacity ?? 1;
    ctx.globalCompositeOperation = node.blend && node.blend !== 'normal'
        ? node.blend as GlobalCompositeOperation
        : 'source-over';
    ctx.drawImage(layer, 0, 0, width, height, x, y, width, height);
    ctx.restore();
    return true;
};

/**
 * 剪影按扩展膨胀（负的就收缩）一圈，结果画进 `dst`。
 *
 * 跟导出的 feMorphology 一样用方形核，所以能拆成两个一维的：先横着把图左右错开盖一排章，
 * 再把结果上下错开盖一排。收缩是同一件事反过来：每盖一次只留下两边都有的（destination-in）。
 * 半径大了就隔几个像素盖一次，一排最多二十几下；随后要模糊，这点粗糙看不出来。
 */
const morph = (
    src: HTMLCanvasElement, width: number, height: number, radius: number,
    tmp: HTMLCanvasElement, dst: HTMLCanvasElement
): boolean => {
    const t = tmp.getContext('2d');
    const d = dst.getContext('2d');
    if (!t || !d) {
        return false;
    }
    const r = Math.abs(radius);
    const step = Math.max(1, r / 12);
    const pass = (into: CanvasRenderingContext2D, from: HTMLCanvasElement, across: boolean): void => {
        into.setTransform(1, 0, 0, 1, 0, 0);
        into.globalCompositeOperation = 'source-over';
        into.clearRect(0, 0, width, height);
        into.drawImage(from, 0, 0, width, height, 0, 0, width, height);
        if (r >= 0.5) {
            into.globalCompositeOperation = radius > 0 ? 'source-over' : 'destination-in';
            for (let o = -r; o <= r + 1e-6; o += step) {
                if (Math.abs(o) > 1e-6) {
                    into.drawImage(from, 0, 0, width, height,
                        across ? o : 0, across ? 0 : o, width, height);
                }
            }
            into.globalCompositeOperation = 'source-over';
        }
    };
    pass(t, src, true);
    pass(d, tmp, false);
    return true;
};

/*
 * 画进离屏图的那份「不带效果的自己」，按节点存。
 *
 * 场景图是不可变的，节点不变这份也不变；每帧新拷一份的话，按节点缓存的轮廓（outlineOf）
 * 一次都命中不了，带阴影的路径每帧都要重描一遍。
 */
const bares = new WeakMap<SceneNode, SceneNode>();
const bareOf = (node: SceneNode): SceneNode => {
    let bare = bares.get(node);
    if (!bare) {
        bare = {...node, opacity: undefined, blend: undefined, effects: undefined} as SceneNode;
        bares.set(node, bare);
        layered.add(bare);
    }
    return bare;
};

/**
 * 外阴影 / 内阴影：按画出来的样子投。
 *
 * 导出的 SVG 滤镜（舞台、缩略图看到的就是它）作用在元素**画出来的 alpha** 上：路径是填充
 * 连同描边，组是孩子们合出来的样子，位图是图里不透明的那部分。编辑器以前照轮廓画 ——
 * 组干脆不画，位图投出一整块方的，路径不算描边外侧那半圈 —— 于是「缩略图上有、编辑器里
 * 看不见」，或者两边大小对不上。现在两边是同一个算法。
 *
 * 做法：节点先不带效果画进一张离屏图；外阴影拿它的 alpha 按扩展膨胀、染色、模糊、错开，
 * 垫在最底下；再贴图本身；内阴影是它的补集染色、模糊、错开，用 source-atop 只合在画出来
 * 的地方。这些先在另一张图上合好，再整体按不透明度和混合模式贴回来 —— SVG 里 opacity 也是
 * 作用在滤镜结果上的。偏移、模糊、扩展都乘上到设备像素的总缩放（父级 × 节点自己），跟导出
 * 在节点自己的坐标里算是一回事。
 *
 * 开不出离屏图（尺寸为零、嵌套太深）就返回 false，调用方退回照轮廓画。
 */
const paintShadowedLayer = (
    ctx: CanvasRenderingContext2D, node: SceneNode, inParent: Rect,
    visible: Rect, zoom: number
): boolean => {
    // 同一层要用四张：本体、合成、中间稿、剪影。
    if (layerDepth >= 4) {
        return false;
    }
    const m = ctx.getTransform();
    const s = scaleOf(m) * scaleOf(node.transform);
    const drops = effectsOf(node.effects, 'dropShadow');
    const inners = effectsOf(node.effects, 'innerShadow');
    // effectReach 只算到模糊值（两个标准差），高斯的尾巴要到三个，再多留一个。
    const tail = Math.max(0, ...drops.map(e => blurRadius(e.blur)));
    const patch = devicePatch(ctx, node, inParent, 2 + Math.ceil(tail * s));
    if (!patch) {
        return false;
    }
    const {x, y, width, height} = patch;
    const layer = layerCanvas(width, height);
    const comp = layerCanvas(width, height, 1);
    const scratch = layerCanvas(width, height, 2);
    const into = layer.getContext('2d');
    const out = comp.getContext('2d');
    if (!into || !out) {
        return false;
    }
    into.setTransform(1, 0, 0, 1, 0, 0);
    into.clearRect(0, 0, layer.width, layer.height);
    into.setTransform(m.a, m.b, m.c, m.d, m.e - x, m.f - y);
    // 不透明度、混合、效果都留到后面做，画进去的是「不透明、正常混合、不带效果」的自己。
    layerDepth += 1;
    try {
        paintNode(into, bareOf(node), visible, zoom);
    } finally {
        layerDepth -= 1;
    }

    out.setTransform(1, 0, 0, 1, 0, 0);
    out.globalCompositeOperation = 'source-over';
    out.clearRect(0, 0, width, height);

    for (const shadow of drops) {
        const sil = layerCanvas(width, height, 3);
        const g = sil.getContext('2d');
        if (!g || !morph(layer, width, height, (shadow.spread ?? 0) * s, scratch, sil)) {
            continue;
        }
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.globalCompositeOperation = 'source-in';
        g.fillStyle = shadow.colour;
        g.fillRect(0, 0, width, height);
        g.globalCompositeOperation = 'source-over';
        out.save();
        out.filter = shadow.blur > 0 ? `blur(${blurRadius(shadow.blur) * s}px)` : 'none';
        out.drawImage(sil, 0, 0, width, height,
            shadow.offset.x * s, shadow.offset.y * s, width, height);
        out.restore();
    }

    if (inners.length === 0) {
        out.drawImage(layer, 0, 0, width, height, 0, 0, width, height);
    } else {
        // 本体抄一份，内阴影合在它上面（只落在画出来的地方），再叠到外阴影上。
        const b = scratch.getContext('2d');
        if (b) {
            b.setTransform(1, 0, 0, 1, 0, 0);
            b.globalCompositeOperation = 'source-over';
            b.clearRect(0, 0, width, height);
            b.drawImage(layer, 0, 0, width, height, 0, 0, width, height);
            for (const shadow of inners) {
                // 补集：整张涂上阴影色，再把本体挖掉。四周多留一截，模糊到边上也不会淡下去。
                const blur = blurRadius(shadow.blur) * s;
                const margin = Math.ceil((blur * 3) +
                    (Math.max(Math.abs(shadow.offset.x), Math.abs(shadow.offset.y)) * s)) + 2;
                const w = width + (margin * 2);
                const h = height + (margin * 2);
                const hole = layerCanvas(w, h, 3);
                const k = hole.getContext('2d');
                if (!k) {
                    continue;
                }
                k.setTransform(1, 0, 0, 1, 0, 0);
                k.globalCompositeOperation = 'source-over';
                k.clearRect(0, 0, w, h);
                k.fillStyle = shadow.colour;
                k.fillRect(0, 0, w, h);
                k.globalCompositeOperation = 'destination-out';
                k.drawImage(layer, 0, 0, width, height, margin, margin, width, height);
                k.globalCompositeOperation = 'source-over';
                b.save();
                b.globalCompositeOperation = 'source-atop';
                b.filter = blur > 0 ? `blur(${blur}px)` : 'none';
                b.drawImage(hole, 0, 0, w, h,
                    (shadow.offset.x * s) - margin, (shadow.offset.y * s) - margin, w, h);
                b.restore();
            }
            out.drawImage(scratch, 0, 0, width, height, 0, 0, width, height);
        } else {
            out.drawImage(layer, 0, 0, width, height, 0, 0, width, height);
        }
    }

    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = node.opacity ?? 1;
    if (node.blend && node.blend !== 'normal') {
        ctx.globalCompositeOperation = node.blend as GlobalCompositeOperation;
    }
    ctx.drawImage(comp, 0, 0, width, height, x, y, width, height);
    ctx.restore();
    return true;
};

/*
 * 抄画布用的那张暂存图，全局一张。
 *
 * 每次背景模糊都新建一张 canvas 的话，一个滚动的画面里每秒会造出几十张位图，
 * 垃圾回收的停顿比模糊本身还贵。尺寸只增不减，并且按 64 取整：拖动的时候要抄
 * 的那块大小几乎不变，但只要差一个像素就重设 width 的话，每帧都在重新分配。
 */
let backdrop: HTMLCanvasElement | null = null;
const backdropCanvas = (width: number, height: number): HTMLCanvasElement | null => {
    if (width < 1 || height < 1) {
        return null;
    }
    if (!backdrop) {
        backdrop = document.createElement('canvas');
    }
    const round = (n: number): number => Math.ceil(n / 64) * 64;
    if (backdrop.width < width || backdrop.height < height) {
        backdrop.width = Math.max(backdrop.width, round(width));
        backdrop.height = Math.max(backdrop.height, round(height));
    }
    return backdrop;
};

/* 背景模糊的遮罩：节点盖住的范围，也是全局一张、只增不减。 */
let cover: HTMLCanvasElement | null = null;
const coverCanvas = (width: number, height: number): HTMLCanvasElement | null => {
    if (width < 1 || height < 1) {
        return null;
    }
    if (!cover) {
        cover = document.createElement('canvas');
    }
    const round = (n: number): number => Math.ceil(n / 64) * 64;
    if (cover.width < width || cover.height < height) {
        cover.width = Math.max(cover.width, round(width));
        cover.height = Math.max(cover.height, round(height));
    }
    return cover;
};

const OPAQUE: Fill = {kind: 'solid', colour: '#000000'};

/*
 * 节点「盖住的范围」长什么样：涂成不透明的自己，按节点存。
 *
 * 路径和文字的每层填充、每条描边都涂成不透明的黑 —— 填充的不透明度多少都算盖住，20% 的白色
 * 玻璃底下照样整片模糊；位图按图里不透明的部分；组是里面所有东西。不透明度、混合、效果一律
 * 剥掉。舞台上的遮罩是同一个算法（见 docs/stage-compositing-design.md），两边糊的范围一样。
 */
const covers = new WeakMap<SceneNode, SceneNode>();
const coverageOf = (node: SceneNode): SceneNode => {
    const had = covers.get(node);
    if (had) {
        return had;
    }
    const plain = {opacity: undefined, blend: undefined, effects: undefined};
    let made: SceneNode;
    if (node.kind === 'path' || node.kind === 'text') {
        made = {
            ...node,
            ...plain,
            // 关掉的那层不算（写出去也没有它）；开着的哪怕透明度是 0 也算。
            fills: node.fills.some(f => f.on !== false) ? [OPAQUE] : [],
            strokes: node.strokes.filter(strokeShows).map(s => ({...s, fill: OPAQUE}))
        } as SceneNode;
    } else if (node.kind === 'group') {
        made = {...node, ...plain, children: node.children.map(coverageOf)};
    } else {
        made = {...node, ...plain} as SceneNode;
    }
    covers.set(node, made);
    return made;
};

/**
 * 背景模糊：把身后已经画好的东西糊一遍，按自己盖住的范围盖回去。
 *
 * 只能在这一刻做 —— 画布上此时的内容正好就是「这个图形背后的一切」，再往后画就混进它自己
 * 了。做法是把身后那块抄一份、加模糊、只留下节点盖住的那部分（见 coverageOf）再画回来，然后
 * 照常画图形本身。以前是按轮廓裁：组和文字没有轮廓可裁，裁到的是上一个图形留下的路径；
 * 路径的描边也不在轮廓里。
 *
 * 抄的只是这个图形盖住的那一小块，不是整张画布：模糊要看邻居，所以往外多抄三个标准差（高斯
 * 核到 3σ 已经衰减到看不见），这样形状范围内每个像素的结果和「整张画布糊一遍再裁出来」逐
 * 像素相同，省下的是每帧、每个带背景模糊的图形一次全屏位图的分配、拷贝和模糊。
 *
 * 半径是设备像素：blurRadius 乘上到设备像素的总缩放（设备像素比 × 镜头 × 一路下来每一层 ×
 * 节点自己）。导出的 data-p2-backdrop 是同一个 σ 换到造型根坐标，舞台再乘角色大小和舞台缩放，
 * 两边看到的一样大。
 * @param total 开着的几条背景模糊的 blur 加起来。
 */
const paintBackdrop = (
    ctx: CanvasRenderingContext2D, node: SceneNode, inParent: Rect,
    visible: Rect, zoom: number, total: number
): void => {
    const m = ctx.getTransform();
    const s = scaleOf(m) * scaleOf(node.transform);
    const radius = blurRadius(total) * s;
    if (!(radius > 0)) {
        return;
    }
    const patch = devicePatch(ctx, node, inParent,
        Math.ceil(radius * 3) + 2 + Math.ceil(inkReach(node) * s));
    const copy = patch ? backdropCanvas(patch.width, patch.height) : null;
    const mask = patch ? coverCanvas(patch.width, patch.height) : null;
    const blurred = copy?.getContext('2d');
    const shape = mask?.getContext('2d');
    if (!patch || !copy || !mask || !blurred || !shape) {
        return;
    }
    const {x, y, width, height} = patch;

    // 遮罩：涂成不透明的节点，画在和画布同一套设备坐标里（挪掉这一块的原点）。它不带任何
    // 效果，画的时候不会再用到这两张暂存图。
    shape.setTransform(1, 0, 0, 1, 0, 0);
    shape.globalAlpha = 1;
    shape.globalCompositeOperation = 'source-over';
    shape.clearRect(0, 0, width, height);
    shape.setTransform(m.a, m.b, m.c, m.d, m.e - x, m.f - y);
    paintNode(shape, coverageOf(node), visible, zoom);
    shape.setTransform(1, 0, 0, 1, 0, 0);

    // 身后那块糊一遍，再只留下遮罩盖住的地方。
    blurred.setTransform(1, 0, 0, 1, 0, 0);
    blurred.globalAlpha = 1;
    blurred.globalCompositeOperation = 'source-over';
    blurred.clearRect(0, 0, width, height);
    blurred.filter = `blur(${radius}px)`;
    blurred.drawImage(ctx.canvas, x, y, width, height, 0, 0, width, height);
    blurred.filter = 'none';
    blurred.globalCompositeOperation = 'destination-in';
    blurred.drawImage(mask, 0, 0, width, height, 0, 0, width, height);
    blurred.globalCompositeOperation = 'source-over';

    // 抄回来的是设备像素，画之前把变换清干净。
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = 'source-over';
    ctx.drawImage(copy, 0, 0, width, height, x, y, width, height);
    ctx.restore();
};

/* 位图的降采样副本 -------------------------------------------------------- */

/**
 * 缩小显示时改画一张小的。
 *
 * 一张 1620×2880 的位图缩到屏幕上一百来像素宽，仍然按原尺寸 drawImage 的话，浏览器
 * 每帧都要把四百多万像素重采样一遍。这种图一多就直接卡死 —— 实测一个 89 MB 的 SVG
 * 里有 19 张这样的位图，解码后 7380 万像素、282 MB，每帧全画一遍。
 *
 * 所以按当前缩放挑一张够用的副本：只在「屏幕上要多少像素」的两倍以内，多的先缩掉。
 * 缩一次存起来，之后每帧都是画一张小图。
 *
 * 只降不升：放大看的时候仍然用原图，不然就成了把马赛克再拉大。
 */
const mips = new WeakMap<object, Map<number, HTMLCanvasElement>>();

/**
 * 这张图的像素被原地改了，缩略副本作废。
 *
 * 像素模式直接在同一张 canvas 上画，对象没换，WeakMap 认不出来 —— 缩小看的时候
 * 画的还是改之前缩好的那张，画了半天屏幕上没动静。
 */
export const forgetMips = (image: object): void => {
    mips.delete(image);
};

/** 挑一档缩放：2 的整数次幂，这样缩放来回变时命中的是同几张。 */
const mipLevel = (shown: number): number => {
    if (!(shown > 0) || shown >= 0.5) {
        // 屏幕上还有原图一半以上那么大，直接用原图 —— 缩了反而糊。
        return 1;
    }
    // 0.25 -> 1/4，0.1 -> 1/8，以此类推；最多缩到 1/16，再小意义不大。
    let level = 2;
    while (level < 16 && shown < 0.5 / level) {
        level *= 2;
    }
    return level;
};

const mipFor = (
    node: SceneNode & {image: unknown; width: number; height: number},
    shown: number
): CanvasImageSource => {
    const src = node.image as CanvasImageSource;
    const level = mipLevel(shown);
    if (level === 1) {
        return src;
    }
    const w = Math.max(1, Math.round(node.width / level));
    const h = Math.max(1, Math.round(node.height / level));
    // 缩出来还不如原图小得有限，那就别缩了 —— 白占一份内存。
    if (w * h * 4 > node.width * node.height) {
        return src;
    }
    let byLevel = mips.get(src as object);
    if (!byLevel) {
        byLevel = new Map();
        mips.set(src as object, byLevel);
    }
    const had = byLevel.get(level);
    if (had) {
        return had;
    }
    const small = document.createElement('canvas');
    small.width = w;
    small.height = h;
    const into = small.getContext('2d');
    if (!into) {
        return src;
    }
    into.imageSmoothingEnabled = true;
    into.imageSmoothingQuality = 'high';
    try {
        into.drawImage(src, 0, 0, w, h);
    } catch {
        // 图还没解码好之类；这一帧先用原图，下一帧再试。
        return src;
    }
    byLevel.set(level, small);
    return small;
};

const paintNode = (
    ctx: CanvasRenderingContext2D, node: SceneNode, visible: Rect, zoom: number
): void => {
    if (node.hidden) {
        return;
    }
    const behind = effectsOf(node.effects, 'backgroundBlur');
    // 完全透明的什么都不画 —— 背景模糊除外：它按图形盖住的范围糊，跟透明度无关（舞台上也是）。
    const gone = node.opacity !== undefined && node.opacity <= 0;
    if (gone && behind.length === 0) {
        return;
    }
    // Skip anything not on screen. Its bounds are in the parent's space, which
    // is the space `visible` has been converted into by the recursion.
    const box = localBounds(node);
    const inParent = box ? rectTransform(node.transform, box) : null;
    if (inParent && !rectOverlaps(rectGrow(inParent, effectReach(node)), visible)) {
        return;
    }

    const t = node.transform;
    const blurs = effectsOf(node.effects, 'layerBlur');
    const shadows = effectsOf(node.effects, 'dropShadow');

    // 背景模糊先画：它要的是这个图形背后的一切，见 paintBackdrop。
    if (behind.length > 0 && inParent) {
        paintBackdrop(ctx, node, inParent, visible, zoom, behind.reduce((sum, e) => sum + e.blur, 0));
    }
    if (gone) {
        return;
    }

    if (blurs.length > 0 && inParent) {
        /*
         * canvas 的 filter 按设备像素算，不跟变换矩阵走：半径乘上到设备像素的总缩放
         * （设备像素比 × 镜头 × 一路下来每一层 × 节点自己）。导出的 feGaussianBlur 是在节点
         * 自己的坐标里算的，这样两边一样大；以前只乘了镜头，画布至少按 2 倍画，画板里的
         * 模糊就只有舞台上的一半。
         */
        const total = blurs.reduce((a, b) => a + b.blur, 0);
        const radius = blurRadius(total) * scaleOf(ctx.getTransform()) * scaleOf(t);
        if (paintBlurred(ctx, node, inParent, visible, zoom, radius)) {
            return;
        }
        // 开不出离屏图(尺寸为零、嵌套太深)就照常画，糊不了总比不见了强。
    }

    /*
     * 外阴影 / 内阴影：按画出来的样子投，跟导出的滤镜同一个算法，见 paintShadowedLayer。
     * 开不出离屏图时才落到下面照轮廓画的那条老路（paintDropShadows / paintInnerShadows）。
     */
    if (inParent &&
        (shadows.length > 0 || effectsOf(node.effects, 'innerShadow').length > 0) &&
        paintShadowedLayer(ctx, node, inParent, visible, zoom)) {
        return;
    }

    /*
     * 半透明、带混合模式的组，里面有混合模式的剪切蒙版组，还有画出来不止一笔的半透明 / 带
     * 混合模式的路径、文字：先合成一张，再整体降透明度、整体混合。见 isolates、paintIsolated。
     *
     * 放在图层模糊和阴影后面：那两条路已经把整个节点画进离屏图、贴回来时一并乘了透明度、
     * 做了混合，不必再来一层。
     */
    if (inParent && isolates(node) && paintIsolated(ctx, node, inParent, visible, zoom)) {
        return;
    }

    ctx.save();
    ctx.globalAlpha = node.opacity ?? 1;
    if (node.blend && node.blend !== 'normal') {
        ctx.globalCompositeOperation = node.blend as GlobalCompositeOperation;
    }
    ctx.transform(t.a, t.b, t.c, t.d, t.e, t.f);

    const own = box ?? {x: 0, y: 0, width: 1, height: 1};
    /*
     * 铺路径：路径类的用缓存好的 Path2D，其余的照旧铺进 ctx。
     *
     * 两条路都要留：位图那个圆角矩形跟节点的宽高绑着、遮罩要合成新路径，都不适合按
     * 节点缓存。laid 告诉后面的 fill/stroke/clip 这次该用哪条，见上面那组包装。
     */
    const cached = outlineOf(node);
    const lay = (): void => {
        laid = cached;
        if (!cached) {
            traceNode(ctx, node);
        }
    };

    switch (node.kind) {
    case 'path':
    case 'raster': {
        // An outlined stroke paints as a shape rather than as a stroke, so the
        // fills, strokes and fill rule all come from drawnAs.
        const drawn = node.kind === 'path' ? drawnAs(node) : null;
        const rule: CanvasFillRule = drawn?.fillRule === 'evenodd' ?
            'evenodd' : 'nonzero';

        paintDropShadows(ctx, node, shadows, own, rule, lay);

        if (node.kind === 'path' && drawn) {
            paintFills(ctx, drawn.fills, own, rule, lay);
        } else if (node.kind === 'raster') {
            ctx.save();
            lay();
            ctx.clip();
            /*
             * Smoothing follows the zoom. Blown up past its own resolution a
             * bitmap should show its pixels -- that is what is actually there,
             * and a blurry enlargement hides the pixel being painted.
             */
            const shown = zoom * scaleOf(node.transform);
            ctx.imageSmoothingEnabled = shown < 2;
            // 从组件库 / 存档里读出来还没 hydrate 的位图没有 image，跳过 —— 拿
            // undefined 去做 WeakMap 的键会把整个画板炸掉。
            // 动图 / 视频画此刻这一帧；还没解出来就先画 image 那张替身。见 media/live。
            const live = node.media ? liveFrame(node.media) : null;
            if (live) {
                ctx.drawImage(live, 0, 0, node.width, node.height);
            } else if (node.image) {
                ctx.drawImage(
                    mipFor(node, shown), 0, 0, node.width, node.height
                );
            }
            ctx.restore();
        }

        paintInnerShadows(ctx, node, own, lay, rule);

        if (drawn) {
            paintStrokes(ctx, drawn.strokes, own, lay);
        }
        break;
    }
    case 'text': {
        // 文字没有路径可描，阴影就是“把字再画一遍”；坐标系的坎跟形状一样，见 paintDropShadows。
        const m = ctx.getTransform();
        const s = scaleOf(m);
        const AWAY = 1e5;
        for (const shadow of shadows) {
            ctx.save();
            ctx.shadowColor = shadow.colour;
            ctx.shadowBlur = blurRadius(shadow.blur) * 2 * s;
            ctx.shadowOffsetX = (shadow.offset.x * s) + AWAY;
            ctx.shadowOffsetY = shadow.offset.y * s;
            ctx.setTransform(m.a, m.b, m.c, m.d, m.e - AWAY, m.f);
            paintText(ctx, node, own);
            ctx.restore();
        }
        paintText(ctx, node, own);
        break;
    }
    case 'group': {
        const inverse = invertRect(node.transform, visible);
        if (node.clip && node.children.length > 0) {
            // The first child is the mask, as it is in Figma and Illustrator.
            const mask = node.children[0];
            ctx.save();
            ctx.transform(
                mask.transform.a, mask.transform.b, mask.transform.c,
                mask.transform.d, mask.transform.e, mask.transform.f
            );
            /*
             * 遮罩自己铺进 ctx，不走 Path2D 缓存 —— 它上面套着自己的 transform，
             * 而缓存的那条是节点本地坐标里的。laid 清掉，免得裁到上一个节点的轮廓。
             */
            laid = null;
            traceNode(ctx, mask);
            ctx.restore();
            ctx.clip();
            for (const child of node.children.slice(1)) {
                paintNode(ctx, child, inverse, zoom);
            }
        } else {
            for (const child of node.children) {
                paintNode(ctx, child, inverse, zoom);
            }
        }
        break;
    }
    default:
        break;
    }
    ctx.restore();
};

/** `visible` expressed in the space `transform` maps out of. */
const invertRect = (transform: {a: number; b: number; c: number; d: number;
    e: number; f: number}, visible: Rect): Rect => {
    const det = (transform.a * transform.d) - (transform.b * transform.c);
    if (!det) {
        return visible;
    }
    const inverse = {
        a: transform.d / det,
        b: -transform.b / det,
        c: -transform.c / det,
        d: transform.a / det,
        e: ((transform.c * transform.f) - (transform.d * transform.e)) / det,
        f: ((transform.b * transform.e) - (transform.a * transform.f)) / det
    };
    return rectTransform(inverse, visible);
};

export interface DrawOptions {
    doc: Doc;
    view: Viewport;
    theme: Theme;
    /** Device pixels, already multiplied by the device ratio. */
    width: number;
    height: number;
    ratio: number;
    showGrid?: boolean;
    showOrigin?: boolean;
    /** 舞台框(文档坐标)。给了就在框外压一层暗;不显示舞台边界时不给。 */
    stage?: Rect | null;
}

export const draw = (ctx: CanvasRenderingContext2D, o: DrawOptions): void =>
    drawSlice(ctx, o, 0, o.doc.children.length, {base: true, top: true});

/**
 * 只画顶层节点 `[from, to)` 这一段。
 *
 * `base` 是垫在所有节点下面的东西（底色、网格、舞台外的暗角），`top` 是压在所有节点上面的
 * （原点十字）。整张画就是 `[0, n)` 两头都带；画布拖动时把文档切成「底下 + 正在动的 + 上面」
 * 三段分开烤，见 Canvas 的 split。
 */
export const drawSlice = (
    ctx: CanvasRenderingContext2D, o: DrawOptions, from: number, to: number,
    parts: {base: boolean; top: boolean}
): void => {
    const screen = {x: 0, y: 0, width: o.width / o.ratio, height: o.height / o.ratio};

    ctx.save();
    ctx.setTransform(o.ratio, 0, 0, o.ratio, 0, 0);
    if (parts.base) {
        ctx.fillStyle = o.theme.background;
        ctx.fillRect(0, 0, screen.width, screen.height);

        if (o.showGrid !== false) {
            drawGrid(ctx, o.view, screen, o.theme, o.doc.rotationCentre);
        }

        if (o.stage) {
            drawStageVeil(ctx, o.view, screen, o.stage, o.theme);
        }
    }

    const visible = visibleDocument(o.view, screen);
    const zoom = zoomOf(o.view);
    ctx.save();
    const m = o.view.matrix;
    ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
    const {children} = o.doc;
    for (let i = Math.max(0, from); i < Math.min(to, children.length); i++) {
        paintNode(ctx, children[i], visible, zoom);
    }
    ctx.restore();

    if (parts.top && o.showOrigin !== false) {
        drawOrigin(ctx, o.view, o.doc, o.theme);
    }
    ctx.restore();
};

/**
 * 这个节点画上去时要不要读底下已经画好的像素：混合模式、背景模糊，往里找一层层的孩子。
 *
 * 不要的节点可以先单独画在一张透明图上、再整张盖上去，结果和按顺序直接画一样（普通叠加
 * 满足结合律）；要的就不行 —— 它混的是那张透明图，不是底下的画面。Canvas 拆层烤之前用它把关。
 */
export const readsBackdrop = (node: SceneNode): boolean => {
    if (node.hidden) {
        return false;
    }
    if (blended(node) || effectsOf(node.effects, 'backgroundBlur').some(e => e.blur > 0)) {
        return true;
    }
    return node.kind === 'group' && node.children.some(readsBackdrop);
};
