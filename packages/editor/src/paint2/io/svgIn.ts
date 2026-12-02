import {
    BlendMode, ColourStop, Doc, Effect, Fill, GroupNode, PathNode, RasterNode, SceneNode,
    Stroke, TextNode, newId, solid, textLayout
} from '../model/doc';
import {
    IDENTITY, Mat, Rect, Vec, apply, applyVector, compose, mat, rotation, scaling,
    translation, vec
} from '../model/geom';
import {PathData, ellipsePath, linePath, pathBounds, rectanglePath} from '../model/path';
import {fontBytes, parseFamily} from '../model/fonts';
import {parsePath} from './svgPath';
import {restoreCorners} from './cornerMetadata';
import {mediaFromDataURI} from '../media/dataUri';

/**
 * Reading a costume's SVG into a document.
 *
 * The subset that matters is whatever Scratch itself can render, because that
 * is what costumes contain: scratch-svg-renderer draws them, and anything it
 * ignores is invisible on the stage whatever this editor does with it. So this
 * reads the shapes, the groups, the images and the text, and quietly drops the
 * rest rather than pretending to support it.
 *
 * What it must not do is lose anything it *can* see. A costume that comes in
 * and goes back out should still be the same costume.
 */

const NS = 'http://www.w3.org/2000/svg';

/* Transforms -------------------------------------------------------------- */

const parseTransform = (value: string | null): Mat => {
    if (!value) {
        return IDENTITY;
    }
    let m = IDENTITY;
    const each = /(matrix|translate|scale|rotate|skewX|skewY)\s*\(([^)]*)\)/g;
    let found: RegExpExecArray | null;
    while ((found = each.exec(value))) {
        const args = (found[2].match(/[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/g) ?? [])
            .map(Number);
        let step = IDENTITY;
        switch (found[1]) {
        case 'matrix':
            step = mat(args[0], args[1], args[2], args[3], args[4], args[5]);
            break;
        case 'translate':
            step = translation(args[0] || 0, args[1] || 0);
            break;
        case 'scale':
            step = scaling(args[0] ?? 1, args[1] ?? args[0] ?? 1);
            break;
        case 'rotate': {
            const radians = ((args[0] || 0) * Math.PI) / 180;
            step = args.length >= 3
                ? rotation(radians, vec(args[1], args[2]))
                : rotation(radians);
            break;
        }
        case 'skewX':
            step = mat(1, 0, Math.tan(((args[0] || 0) * Math.PI) / 180), 1, 0, 0);
            break;
        case 'skewY':
            step = mat(1, Math.tan(((args[0] || 0) * Math.PI) / 180), 0, 1, 0, 0);
            break;
        default:
            break;
        }
        // SVG applies the leftmost transform last.
        m = compose(m, step);
    }
    return m;
};

/* Paint ------------------------------------------------------------------- */

/**
 * A paint value, with `none` and missing told apart from black.
 *
 * SVG's default fill is black and its default stroke is none, so an element
 * that says nothing is not the same as one that says `none` -- and getting
 * that backwards turns every unfilled outline into a solid blob.
 */
const readPaint = (
    el: Element, name: string, fallback: string | null, doc: Document, box?: Rect | null
): Fill | null => {
    // fill / stroke 是继承属性，常写在父级 <g> 上；见 inherited。
    const raw = inherited(el, name) ?? '';
    const opacityText = inherited(el, `${name}-opacity`);
    const opacity = opacityText === null ? 1 : Number(opacityText);
    const alpha = Number.isFinite(opacity) ? opacity : 1;

    if (!raw) {
        return fallback ? solid(fallback, alpha < 1 ? alpha : undefined) : null;
    }
    if (raw === 'none' || raw === 'transparent') {
        return null;
    }
    /*
     * `url(#a)`、`url('#a')`、`url("#a")`，后面还可以跟一个后备色：
     * `url(#a) #2a2` —— 引用找不到时就用它（`none` 也算）。样式表烘进来的值是浏览器
     * 序列化过的，一律带双引号，所以引号这一步不能省。
     */
    const reference = /^url\(\s*['"]?#([^'")]+)['"]?\s*\)\s*(.*)$/.exec(raw);
    if (reference) {
        const backup = reference[2].trim();
        const orBackup = (): Fill | null => (backup && backup !== 'none'
            ? solid(resolveCurrentColor(el, backup), alpha < 1 ? alpha : undefined)
            : null);
        if (!doc.getElementById(reference[1])) {
            // 规范：引用无效又没有后备色，就是不画
            return orBackup();
        }
        const picture = readPattern(doc, reference[1], alpha);
        if (picture) {
            return picture;
        }
        const gradient = readGradient(doc, reference[1], alpha, box ?? null);
        // 渐变认出来了但一个色标都没有：SVG 规定这就是不画（等同 fill="none"），
        // 不是「有个颜色只是读不出来」。
        if (gradient === 'none') {
            return null;
        }
        // 引用指向的东西不认识（图案、滤镜）就退成后备色，没有后备色就是中灰 ——
        // 「这儿有颜色」比凭空编一个颜色诚实。
        return gradient ?? orBackup() ?? solid('#888888', alpha < 1 ? alpha : undefined);
    }
    return solid(resolveCurrentColor(el, raw), alpha < 1 ? alpha : undefined);
};

/**
 * 读一个图案填充。
 *
 * 只认「里面就一张图」这一种 pattern —— 也就是这个编辑器自己写出去的那种，以
 * 及设计工具导出图片填充时用的那种。真正一般的 pattern 可以装任意图形并按任
 * 意间隔重复，那更接近一个小文档，不是一层填充。
 *
 * 图片本身是异步解码的，而这里是同步的：先给一个空的 Image 并把 src 设上，浏
 * 览器解码完自己就会显示 —— 画布每一帧都在重画，不需要等它。
 */
const readPattern = (doc: Document, id: string, alpha: number): Fill | null => {
    const el = doc.getElementById(id);
    if (!el || el.tagName.toLowerCase() !== 'pattern') {
        return null;
    }
    /*
     * 这个编辑器自己写出去的角度 / 菱形渐变。
     *
     * 图案里那张 PNG 是给别人看的，参数在 data-p2-fill 里 —— 认出来就把渐变原样
     * 还回去，色标、力度、角度一个不少，接着还能拖。
     */
    const encoded = el.getAttribute('data-p2-fill');
    if (encoded) {
        const restored = readEncodedGradient(encoded, alpha);
        if (restored) {
            return restored;
        }
    }
    const picture = el.querySelector('image');
    const href = picture?.getAttribute('href') ??
        picture?.getAttribute('xlink:href') ?? null;
    if (!href) {
        return null;
    }
    const aspect = (picture?.getAttribute('preserveAspectRatio') ?? '').trim();
    const image = new Image();
    image.src = href;
    return {
        kind: 'image',
        image,
        mode: aspect === 'none' ? 'stretch'
            : aspect.endsWith('meet') ? 'contain' : 'cover',
        source: {dataURI: href},
        ...(alpha < 1 ? {opacity: alpha} : {})
    };
};

/**
 * 把 data-p2-fill 里那串 JSON 读回成一层填充。
 *
 * 外面来的文件里这个属性可能是任何东西，所以每个字段都验一遍；验不过就当没有，
 * 退回去按普通图片填充读那张 PNG。
 */
const readEncodedGradient = (encoded: string, alpha: number): Fill | null => {
    try {
        const raw = JSON.parse(encoded) as Record<string, unknown>;
        if (raw.kind !== 'angular' && raw.kind !== 'diamond') {
            return null;
        }
        const point = (value: unknown): Vec | null => {
            const v = value as {x?: unknown; y?: unknown} | null;
            return v && Number.isFinite(v.x) && Number.isFinite(v.y)
                ? vec(Number(v.x), Number(v.y))
                : null;
        };
        const centre = point(raw.centre);
        const radius = point(raw.radius);
        if (!centre || !radius || !Array.isArray(raw.stops) || raw.stops.length === 0) {
            return null;
        }
        const stops: ColourStop[] = [];
        for (const item of raw.stops as Record<string, unknown>[]) {
            if (!item || !Number.isFinite(item.at) || typeof item.colour !== 'string') {
                return null;
            }
            stops.push({
                at: Number(item.at),
                colour: item.colour,
                ...(Number.isFinite(item.bias) ? {bias: Number(item.bias)} : {})
            });
        }
        const opacity = Number.isFinite(raw.opacity) ? Number(raw.opacity) : 1;
        const total = opacity * alpha;
        return {
            kind: raw.kind,
            centre,
            radius,
            angle: Number.isFinite(raw.angle) ? Number(raw.angle) : 0,
            stops,
            ...(total < 1 ? {opacity: total} : {})
        };
    } catch {
        return null;
    }
};

/** 渐变坐标最终要落进的空间：形状包围盒的 0..1。 */
const UNIT_BOX: Rect = {x: 0, y: 0, width: 1, height: 1};

/** 除以包围盒边长时别让 0 进来 —— 一条水平线的包围盒高度就是 0。 */
const span = (n: number): number => (Math.abs(n) > 1e-9 ? n : 1);

/** 向量的长度。 */
const magnitude = (v: Vec): number => Math.hypot(v.x, v.y);

/**
 * 一个渐变连同它沿 href 继承的那一串。
 *
 * SVG 的渐变可以用 href / xlink:href 继承别的渐变的**色标和属性**，这在设计工具
 * 导出的文件里很常见 —— 一串只改坐标的渐变共用一组颜色。不跟这条链就会读出没有
 * 颜色的渐变，画出来是全透明。
 */
const gradientChain = (doc: Document, el: Element): Element[] => {
    const chain: Element[] = [];
    const seen = new Set<string>();
    let node: Element | null = el;
    while (node) {
        chain.push(node);
        const href = node.getAttribute('href') ??
            node.getAttributeNS('http://www.w3.org/1999/xlink', 'href');
        const id = href?.startsWith('#') ? href.slice(1) : null;
        // 自己引自己、或者绕回来的链会死循环，见过导出工具写出这种。
        if (!id || seen.has(id)) {
            break;
        }
        seen.add(id);
        node = doc.getElementById(id);
    }
    return chain;
};

/**
 * 读一个渐变定义，坐标换算成形状包围盒的 0..1。
 *
 * 模型里渐变的坐标永远是包围盒的 0..1（缩放形状时渐变跟着走），而文件里可以是
 * 两种尺度：`objectBoundingBox`（默认）本来就是这个尺度，照收；
 * `userSpaceOnUse` 是绝对坐标，必须按**引用它的那个形状**的包围盒折算 —— 以前
 * 这里把 131.7 这样的绝对坐标当成 0..1 收下，渐变整个退化，画出来是第一个色标的
 * 纯色，这就是「导入带渐变的 SVG 变成一块纯色」的来由。
 *
 * 绝对坐标用的是**引用元素自己的用户空间**，也就是它自身 transform 之后、祖先
 * transform 之前的那一套 —— 和它的路径点是同一套数。所以这里拿的包围盒是没经过
 * 任何变换的原始路径包围盒，两边的 transform 都不要再套一遍。
 *
 * 返回 `'none'` 表示「这是个渐变，但一个色标都没有」：SVG 规定那就是不画，和
 * 「引用指向了一个不认识的东西」是两回事。
 */
const readGradient = (
    doc: Document, id: string, alpha: number, box: Rect | null
): Fill | 'none' | null => {
    const el = doc.getElementById(id);
    if (!el) {
        return null;
    }
    const tag = el.tagName.toLowerCase();
    if (tag !== 'lineargradient' && tag !== 'radialgradient') {
        return null;
    }
    const chain = gradientChain(doc, el);

    /** 属性沿 href 链找：自己没写的用被继承的那一份。 */
    const attr = (name: string): string | null => {
        for (const node of chain) {
            const raw = node.getAttribute(name);
            if (raw !== null && raw.trim() !== '') {
                return raw.trim();
            }
        }
        return null;
    };

    const stops: ColourStop[] = [];
    for (const source of chain) {
        // 只读取实际提供色标的那一层元数据，避免 href 覆盖了色标却继承旧编辑数据。
        const saved = source.getAttribute('data-p2-stops');
        if (saved && saved.length <= 1000000) {
            try {
                const raw = JSON.parse(saved);
                if (raw?.version === 1 && Array.isArray(raw.stops) &&
                    raw.stops.length > 0 && raw.stops.length <= 10000 &&
                    raw.stops.every((s: ColourStop) => s &&
                        typeof s.at === 'number' && Number.isFinite(s.at) && s.at >= 0 && s.at <= 1 &&
                        typeof s.colour === 'string' && s.colour.length > 0 && s.colour.length <= 256 &&
                        (s.bias === undefined || (typeof s.bias === 'number' &&
                            Number.isFinite(s.bias) && s.bias >= 0 && s.bias <= 1)))) {
                    for (const s of raw.stops as ColourStop[]) {
                        stops.push({at: s.at, colour: s.colour,
                            ...(s.bias === undefined ? {} : {bias: s.bias})});
                    }
                    break;
                }
            } catch {
                // 外部 SVG 或受损元数据仍按标准 stop 元素读，不阻止打开造型。
            }
        }
        for (const stop of Array.from(source.children)) {
            if (stop.tagName.toLowerCase() !== 'stop') {
                continue;
            }
            const offsetText = stop.getAttribute('offset') ??
                styleOf(stop, 'stop-offset') ?? '0';
            const offset = offsetText.endsWith('%')
                ? Number(offsetText.slice(0, -1)) / 100
                : Number(offsetText);
            // currentColor 在色标上指色标自己继承到的 color，不是用它的那个形状
            const colour = resolveCurrentColor(stop, prop(stop, 'stop-color') ?? '#000000');
            const stopAlpha = Number(prop(stop, 'stop-opacity') ?? 1);
            stops.push({
                at: Number.isFinite(offset) ? offset : 0,
                colour: Number.isFinite(stopAlpha) && stopAlpha < 1
                    ? withAlpha(colour, stopAlpha)
                    : colour
            });
        }
        // 色标按第一个有色标的那一环算，后面的链只是被它挡住了。
        if (stops.length > 0) {
            break;
        }
    }
    if (stops.length === 0) {
        return 'none';
    }
    // 只有一个色标就是一块纯色，SVG 也是这么规定的；做成渐变反而会退化。
    if (stops.length === 1) {
        return solid(stops[0].colour, alpha < 1 ? alpha : undefined);
    }

    /*
     * 两种尺度用同一段代码：把「渐变坐标所在的那个矩形」算出来，最后统一除掉。
     * objectBoundingBox 下这个矩形就是 0..1 的单位方块，折算等于什么都没做 ——
     * 默认那一路的结果和以前逐字一致。
     */
    const user = attr('gradientUnits') === 'userSpaceOnUse';
    const space = user ? (box ?? UNIT_BOX) : UNIT_BOX;

    /*
     * spreadMethod：pad 是默认，也是 canvas 唯一原生会做的那种。reflect / repeat
     * 要把色标表按周期镜像 / 复制着铺满整个形状，模型里没有这一档，于是按 pad 画 ——
     * 渐变本身的方向和颜色都对，只是超出两端的部分是端点色而不是接着循环。
     */

    const gt = parseTransform(attr('gradientTransform'));

    /** 一个长度或坐标；百分比在 objectBoundingBox 下就是 0..1。 */
    const len = (name: string, fallback: number, extent: number): number => {
        const raw = attr(name);
        if (raw === null) {
            return fallback;
        }
        const pct = raw.endsWith('%');
        const value = pct ? Number(raw.slice(0, -1)) / 100 : Number(raw);
        if (!Number.isFinite(value)) {
            return fallback;
        }
        // userSpaceOnUse 下百分比本该相对视口，这里按包围盒折算：造型文件里几乎
        // 不会这么写，真写了也只是这一种偏差。
        return pct && user ? value * extent : value;
    };

    /** 绝对坐标 -> 包围盒的 0..1。 */
    const norm = (p: Vec): Vec => vec(
        (p.x - space.x) / span(space.width),
        (p.y - space.y) / span(space.height)
    );

    if (tag === 'lineargradient') {
        const authoredLinear = (attr('data-p2-linear') ?? '').split(/\s+/).map(Number);
        if (authoredLinear.length === 4 && authoredLinear.every(Number.isFinite)) {
            return {
                kind: 'linear',
                from: vec(authoredLinear[0], authoredLinear[1]),
                to: vec(authoredLinear[2], authoredLinear[3]),
                stops,
                ...(alpha < 1 ? {opacity: alpha} : {})
            };
        }
        // 线性渐变把两个端点搬过去就是精确的，gradientTransform 是什么都不影响。
        const from = norm(apply(gt, vec(
            len('x1', space.x, space.width),
            len('y1', space.y, space.height)
        )));
        const to = norm(apply(gt, vec(
            len('x2', space.x + space.width, space.width),
            len('y2', space.y, space.height)
        )));
        return {
            kind: 'linear',
            from,
            to,
            stops,
            ...(alpha < 1 ? {opacity: alpha} : {})
        };
    }

    /*
     * 径向渐变按「圆心 + 两个半径」表示，所以 gradientTransform 只能吃下平移和
     * 缩放 —— 那两样是精确的（把圆心和两个半径向量各变换一次就够）。带旋转或错切
     * 的矩阵会把圆变成斜着的椭圆，模型画不出「斜」，这里取两个半径向量的长度当作
     * 正椭圆，大小对、朝向丢。fx / fy 的偏心焦点同理，模型里没有，忽略。
     */
    /*
     * 这个编辑器自己记的那一份（圆心、两个半径、角度，都是模型里的数）。
     *
     * 扁成一条线的图形和转过角度的渐变，svgOut 是照画板量的盒子写的绝对坐标，从
     * cx / cy / r 折算不回原来的数；见 svgOut 径向那一段。
     */
    const authored = (attr('data-p2-radial') ?? '').split(/\s+/).map(Number);
    if (authored.length === 5 && authored.every(Number.isFinite)) {
        return {
            kind: 'radial',
            centre: vec(authored[0], authored[1]),
            radius: vec(authored[2], authored[3]),
            ...(authored[4] ? {angle: authored[4]} : {}),
            stops,
            ...(alpha < 1 ? {opacity: alpha} : {})
        };
    }
    const diagonal = Math.hypot(space.width, space.height) / Math.SQRT2;
    const r = len('r', diagonal / 2, diagonal);
    const centre = norm(apply(gt, vec(
        len('cx', space.x + (space.width / 2), space.width),
        len('cy', space.y + (space.height / 2), space.height)
    )));
    const rx = magnitude(applyVector(gt, vec(r, 0)));
    const ry = magnitude(applyVector(gt, vec(0, r)));
    return {
        kind: 'radial',
        centre,
        radius: vec(rx / span(space.width), ry / span(space.height)),
        stops,
        ...(alpha < 1 ? {opacity: alpha} : {})
    };
};

const styleOf = (el: Element, name: string): string | null => {
    const style = el.getAttribute('style');
    if (!style) {
        return null;
    }
    const found = new RegExp(`(?:^|;)\\s*${name}\\s*:\\s*([^;]+)`).exec(style);
    // `!important` 在这里没有意义（样式表已经按优先级烘进 style 了，见 bakeStylesheets）
    return found ? found[1].replace(/!\s*important\s*$/i, '').trim() : null;
};

/**
 * 元素**自己**写的一个样式属性。
 *
 * `style="fill:blue"` 压过 `fill="red"`：前者是 CSS，后者只是「呈现属性」，优先级最低。
 * 设计工具导出时两样都写的并不少见（Inkscape 会在属性和 style 里各写一份）。
 */
const prop = (el: Element, name: string): string | null => {
    const raw = styleOf(el, name) ?? el.getAttribute(name);
    return raw === null ? null : raw.trim();
};

/**
 * 一个绘制属性的值，**沿祖先链继承**。
 *
 * `fill`、`stroke`、`stroke-width` 这些在 SVG 里都是继承属性：写在 `<g>` 上，里面
 * 每一个图形都算数。设计工具导出的文件几乎总是这么写 —— 一整组共用的描边只写一次，
 * 子元素上什么都没有。
 *
 * 以前只读元素自己，于是这些图形一律被当成「没有描边」，画板里整个角色的黑边全部
 * 消失，而舞台是浏览器渲染的、继承照常生效 —— 同一张造型两边长得不一样，就是这么
 * 来的。
 *
 * `inherit` 显式要求继续往上找；其余情况第一个有值的祖先说了算。
 *
 * 一直找到根 `<svg>` 为止，**包括**它：图标库（Lucide、Feather、Tabler……）把
 * `fill="none" stroke="currentColor"` 就写在根上，里面的路径什么都不写。
 */
const inherited = (el: Element, name: string): string | null => {
    let node: Element | null = el;
    while (node) {
        const raw = prop(node, name);
        if (raw !== null && raw !== '' && raw !== 'inherit') {
            return raw;
        }
        const parent: ParentNode | null = node.parentNode;
        node = parent && parent.nodeType === 1 ? parent as Element : null;
    }
    return null;
};

/**
 * `currentColor` 换成真正的颜色：它指的是继承下来的 `color`，没写就是黑。
 * 画布的 fillStyle 不认这个词，留着它画出来就是上一次用过的颜色。
 */
const resolveCurrentColor = (el: Element, raw: string): string => {
    if (raw.toLowerCase() !== 'currentcolor') {
        return raw;
    }
    const colour = inherited(el, 'color');
    return colour && colour.toLowerCase() !== 'currentcolor' ? colour : '#000000';
};

/* Lengths ----------------------------------------------------------------- */

/**
 * 眼下这一层的视口大小，给百分比长度用。
 *
 * 读是同步走一遍树（见 readSVG），嵌套的 `<svg>` 进出时换掉再换回，所以一个模块级的
 * 变量就够了。
 */
let viewport = {width: 100, height: 100};

/** 每种绝对单位合多少用户单位（CSS 的 96 dpi）。 */
const UNITS: Record<string, number> = {
    px: 1, pt: 96 / 72, pc: 16, mm: 96 / 25.4, cm: 96 / 2.54, in: 96, q: 96 / 101.6
};

/**
 * 一个带单位的长度折成用户单位：`10px`、`5mm`、`12pt`、`1.5em`、`50%`、裸数字。
 *
 * 以前一律 `Number(…)`，于是 `width="40px"` 读成 NaN 再退成 0 —— 整个图形消失；
 * `stroke-width="3px"` 退成默认的 1。
 * @param raw 属性原文。
 * @param axis 百分比相对视口的哪一边：宽、高，或者规范说的「对角线 / √2」。
 * @param em 1em 是多少，默认 16。
 */
const toUser = (
    raw: string | null, axis: 'x' | 'y' | 'd', fallback: number, em = 16
): number => {
    if (raw === null) {
        return fallback;
    }
    const found = /^\s*([+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?)\s*([a-zA-Z%]*)\s*$/.exec(raw);
    if (!found) {
        return fallback;
    }
    const n = Number(found[1]);
    const unit = found[2].toLowerCase();
    if (!unit) {
        return n;
    }
    if (unit === '%') {
        const extent = axis === 'x' ? viewport.width
            : axis === 'y' ? viewport.height
                : Math.hypot(viewport.width, viewport.height) / Math.SQRT2;
        return (n / 100) * extent;
    }
    if (unit === 'em') {
        return n * em;
    }
    if (unit === 'ex') {
        return n * em * 0.5;
    }
    return unit in UNITS ? n * UNITS[unit] : fallback;
};

/** 一个几何属性（x、width、r……），带单位也认。 */
const length = (el: Element, name: string, axis: 'x' | 'y' | 'd', fallback = 0): number =>
    toUser(el.getAttribute(name), axis, fallback);

/** 字号，沿祖先继承，em / % 相对父级的字号。 */
const fontSizeOf = (el: Element): number => {
    const raw = prop(el, 'font-size');
    const parent = el.parentNode && el.parentNode.nodeType === 1 ? el.parentNode as Element : null;
    if (raw === null || raw === 'inherit') {
        return parent ? fontSizeOf(parent) : 16;
    }
    const base = parent ? fontSizeOf(parent) : 16;
    if (raw.endsWith('%')) {
        const pct = parseFloat(raw);
        return Number.isFinite(pct) ? (pct / 100) * base : base;
    }
    const size = toUser(raw, 'd', base, base);
    return Number.isFinite(size) && size > 0 ? size : base;
};

/** Fold an opacity into a colour, so the model needs only one field. */
const withAlpha = (colour: string, alpha: number): string => {
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(colour);
    if (hex) {
        const h = hex[1].length === 3
            ? hex[1].split('').map(c => c + c).join('')
            : hex[1];
        const r = parseInt(h.slice(0, 2), 16);
        const g = parseInt(h.slice(2, 4), 16);
        const b = parseInt(h.slice(4, 6), 16);
        return `rgba(${r},${g},${b},${alpha})`;
    }
    const rgb = /^rgba?\(([^)]+)\)$/i.exec(colour);
    if (rgb) {
        const parts = rgb[1].split(',').map(s => s.trim());
        return `rgba(${parts[0]},${parts[1]},${parts[2]},${alpha})`;
    }
    return colour;
};

const readStroke = (el: Element, doc: Document, box?: Rect | null): Stroke | null => {
    const fill = readPaint(el, 'stroke', null, doc, box);
    if (!fill) {
        return null;
    }
    // 这些跟 stroke 一样是继承属性。
    const width = toUser(inherited(el, 'stroke-width'), 'd', 1);
    const dashText = inherited(el, 'stroke-dasharray');
    const dash = dashText && dashText !== 'none'
        ? dashText.split(/[\s,]+/).filter(Boolean).map(part => toUser(part, 'd', NaN))
            .filter(n => Number.isFinite(n))
        : undefined;
    /*
     * 描边对齐：我们自己写出去的那份备注（见 svgOut 的 alignClip）。
     *
     * 文件里画的是「双倍宽 + 裁剪」，那才是别的工具能看懂的说法；用户填的宽度和
     * 「内 / 外」这件事只在 data-p2-* 里。别人的文件没有这两个属性，照旧当居中的
     * 普通描边收下。**不沿祖先找**：这是写在元素自己身上的备注，不是继承属性，往
     * 上找会让一个组里的所有图形共用同一条描边的对齐。
     */
    const noted = el.getAttribute('data-p2-align');
    const align = noted === 'inside' || noted === 'outside' || noted === 'center'
        ? noted as Stroke['align']
        : undefined;
    const kept = Number(el.getAttribute('data-p2-width'));
    /*
     * 没写端点、拐角、尖角上限的，按 SVG 的缺省收下：平头、尖角、上限 4。
     *
     * 画板里自己的缺省是圆头圆角、上限 10（见 Stroke），直接留空的话，同一份文件画板里
     * 画的和舞台上画的就不是一个样子。上限只有尖角才用得上，别的拐角不记。
     */
    const join = (inherited(el, 'stroke-linejoin') as Stroke['join']) ?? 'miter';
    const limit = Number(inherited(el, 'stroke-miterlimit'));
    return {
        fill,
        width: Number.isFinite(kept) && kept > 0
            ? kept
            : (Number.isFinite(width) ? width : 1),
        ...(align ? {align} : {}),
        cap: (inherited(el, 'stroke-linecap') as Stroke['cap']) ?? 'butt',
        join,
        ...(join === 'miter' ? {miterLimit: Number.isFinite(limit) && limit >= 1 ? limit : 4} : {}),
        ...(dash?.length ? {dash} : {})
    };
};

/* Shapes ------------------------------------------------------------------ */

/** 几何属性按它量的是哪个方向折百分比：x / width 按宽，y / height 按高，其余按对角线。 */
const AXIS: Record<string, 'x' | 'y' | 'd'> = {
    x: 'x', x1: 'x', x2: 'x', cx: 'x', width: 'x', rx: 'x', dx: 'x',
    y: 'y', y1: 'y', y2: 'y', cy: 'y', height: 'y', ry: 'y', dy: 'y'
};

const number = (el: Element, name: string, fallback = 0): number =>
    length(el, name, AXIS[name] ?? 'd', fallback);

const pointsPath = (raw: string, closed: boolean): PathData => {
    const nums = (raw.match(/[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/g) ?? []).map(Number);
    const anchors = [];
    for (let i = 0; i + 1 < nums.length; i += 2) {
        anchors.push({at: vec(nums[i], nums[i + 1]), in: vec(0, 0), out: vec(0, 0),
            join: 'sharp' as const});
    }
    return {subPaths: anchors.length ? [{anchors, closed}] : []};
};

const shapeOf = (el: Element): PathData | null => {
    switch (el.tagName.toLowerCase()) {
    case 'path':
        return parsePath(el.getAttribute('d') ?? '');
    case 'rect': {
        // Rounded corners are not modelled yet; the corners come out sharp
        // rather than the rectangle coming out missing.
        return rectanglePath(
            number(el, 'x'), number(el, 'y'),
            number(el, 'width'), number(el, 'height')
        );
    }
    case 'circle':
        return ellipsePath(number(el, 'cx'), number(el, 'cy'),
            number(el, 'r'), number(el, 'r'));
    case 'ellipse':
        return ellipsePath(number(el, 'cx'), number(el, 'cy'),
            number(el, 'rx'), number(el, 'ry'));
    case 'line':
        return linePath(vec(number(el, 'x1'), number(el, 'y1')),
            vec(number(el, 'x2'), number(el, 'y2')));
    case 'polyline':
        return pointsPath(el.getAttribute('points') ?? '', false);
    case 'polygon':
        return pointsPath(el.getAttribute('points') ?? '', true);
    default:
        return null;
    }
};

/* Walking ----------------------------------------------------------------- */

interface Loading {
    /** Images decode asynchronously; the caller waits for these. */
    pending: Promise<void>[];
    /**
     * 等着解码的位图。
     *
     * 收着不动，等整棵树读完再一批批解 —— 见 decodeAll。
     */
    images: Array<{node: RasterNode; image: HTMLImageElement; href: string}>;
}

/**
 * 这个元素上带没带我们自己写的身份；没有就现给一个。
 *
 * 外面导入的 SVG、或者被别的工具处理过的造型都不会有，那就退回新身份 —— 补间那边会
 * 按外观去认，见 tween.ts。
 */
const idOf = (el: Element): string => {
    const own = el.getAttribute('data-p2-id');
    if (own) {
        return own;
    }
    const id = newId();
    minted.add(id);
    return id;
};

/**
 * 读的时候现起的那些 id（元素上没带 data-p2-id）。
 *
 * mergeTwins 要认「这一层没有自己的身份」：写出去的时候，一个形状的几层里只有第一个
 * 带 data-p2-id，后面几层读回来拿的都是这里现起的。以前那里看的是 `!node.id`，可每个
 * 节点读回来都有 id，于是一次也没合过 —— 两层以上描边（或填充）的形状，存一次再打开
 * 就拆成了好几个空心图形，编辑形状时描边也不跟着走。每次读一份文件前清空。
 */
const minted = new Set<string>();

/** 模型认得的混合模式，用来挡住文件里写的野值。 */
const BLENDS = new Set<string>([
    'normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten',
    'color-dodge', 'color-burn', 'hard-light', 'soft-light',
    'difference', 'exclusion', 'hue', 'saturation', 'color', 'luminosity'
]);

/** 同上，效果的种类。 */
const EFFECTS = new Set<string>([
    'dropShadow', 'innerShadow', 'layerBlur', 'backgroundBlur'
]);

/**
 * 这个元素的「外观」—— 混合模式和效果。
 *
 * 混合模式从 `mix-blend-mode` 读，别的工具导出的文件也认。效果读我们自己写的
 * `data-p2-fx`（见 svgOut 的 fxAttr）：滤镜反解不回参数，而这里要的正是参数。
 * 外面来的 SVG 没有这个属性，那就是没有效果 —— 它的滤镜照样在文件里，只是编辑器
 * 的效果面板上不显示，不会凭空多出几条用户没加过的效果。
 *
 * 属性坏了就当没有：这是别人可以随便改的一串文本，不该让整张造型打不开。
 */
const lookOf = (el: Element): {blend?: BlendMode; effects?: Effect[]} => {
    const out: {blend?: BlendMode; effects?: Effect[]} = {};

    const blend = styleOf(el, 'mix-blend-mode');
    if (blend && blend !== 'normal' && BLENDS.has(blend)) {
        out.blend = blend as BlendMode;
    }

    const raw = el.getAttribute('data-p2-fx');
    if (raw) {
        try {
            const list = JSON.parse(raw);
            const kept = Array.isArray(list)
                ? list.filter(e => e && typeof e === 'object' && EFFECTS.has(e.kind))
                : [];
            if (kept.length) {
                out.effects = kept as Effect[];
            }
        } catch {
            // 写坏了就算了，这张造型的别的部分还好好的。
        }
    }
    return out;
};

const readImage = (el: Element, load: Loading): RasterNode | null => {
    const href = el.getAttribute('href') ?? el.getAttributeNS(
        'http://www.w3.org/1999/xlink', 'href'
    );
    if (!href) {
        return null;
    }
    const width = number(el, 'width');
    const height = number(el, 'height');
    const image = new Image();
    const node: RasterNode = {
        id: idOf(el),
        kind: 'raster',
        transform: compose(
            parseTransform(el.getAttribute('transform')),
            translation(number(el, 'x'), number(el, 'y'))
        ),
        image,
        width,
        height,
        ...lookOf(el),
        source: {dataURI: href}
    };
    // 嵌进来的动图 / 视频（见 svgOut 的 raster）：字节在 data-p2-media-src 里，GIF 就是 href 自己
    const mediaFormat = el.getAttribute('data-p2-media');
    if (mediaFormat) {
        const media = mediaFromDataURI(mediaFormat, el.getAttribute('data-p2-media-src') ?? href);
        if (media) {
            node.media = media;
        }
    }
    /*
     * 收进队列，不在这儿就把 src 设上。
     *
     * 设 src 那一刻浏览器就开始解码，而这是在一个同步的 for 循环里跑的 —— 一份带
     * 十几张大图的 SVG（见过一个 89 MB 的，19 张位图解码后 282 MB）会把它们全部同时
     * 塞进解码队列，主线程连着几十秒动不了，整台机器都跟着卡。
     *
     * 交给下面的 decodeAll 一批一批来，每批之间让出一帧。
     */
    load.images.push({node, image, href});
    return node;
};

/** 一次同时解几张。 */
const DECODE_BATCH = 3;

/**
 * 分批解码，每批之间把主线程还回去。
 *
 * 不是为了更快 —— 总时间只会更长一点 —— 而是为了别让界面整个冻住：一批解完就有一帧
 * 的空隙，浏览器能处理点击、能画进度，用户知道它在动而不是死了。
 */
const decodeAll = async (load: Loading): Promise<void> => {
    for (let i = 0; i < load.images.length; i += DECODE_BATCH) {
        const batch = load.images.slice(i, i + DECODE_BATCH);
        await Promise.all(batch.map(({node, image, href}) => new Promise<void>(done => {
            image.onload = () => {
                // An <image> without width and height is its own size.
                if (!node.width) {
                    node.width = image.naturalWidth;
                }
                if (!node.height) {
                    node.height = image.naturalHeight;
                }
                done();
            };
            image.onerror = () => done();
            image.src = href;
        })));
        // 让出一帧。requestAnimationFrame 比 setTimeout(0) 准：它跟浏览器的绘制
        // 对齐，正好是「画完这批再来下一批」。
        await new Promise<void>(next => requestAnimationFrame(() => next()));
    }
};

/** SVG 里的长度：`46.2px`、`1.2em`、裸数字。 */
const lengthOf = (value: string | null, em: number): number => {
    if (!value) {
        return 0;
    }
    const n = parseFloat(value);
    if (!Number.isFinite(n)) {
        return 0;
    }
    return value.trim().endsWith('em') ? n * em : n;
};

/**
 * `<text>` 拆成行。
 *
 * SVG 的文字原点是**第一行的基线**，换行靠一个个 `<tspan>` 的 `y`（绝对）或
 * `dy`（相对上一行）—— Scratch 画板导出的就是 `<tspan x="0" dy="46.2px">` 这种。
 * 模型里文字节点的原点是文字盒的**左上角**、行距是字号的倍数，所以这里要算出：
 * 第一行基线在哪（`x0, y0`）、行与行隔多远（`dy`）、每行是什么字。
 *
 * 没有 `y` 也没有 `dy` 的 tspan 接在上一行后面（那是同一行里换个颜色 / 字重的写法，
 * 样式这里不认，字先留下来）。
 */
const textLines = (el: Element, size: number): {lines: string[]; x0: number; y0: number; dy: number} => {
    let x0 = number(el, 'x');
    let y0 = number(el, 'y');
    const lines: string[] = [];
    let current = '';
    let started = false;
    let prevY = y0;
    let dy = 0;
    for (const child of Array.from(el.childNodes)) {
        if (child.nodeType === Node.TEXT_NODE) {
            current += child.textContent ?? '';
            started = true;
            continue;
        }
        if (!(child instanceof Element) || child.tagName.toLowerCase() !== 'tspan') {
            continue;
        }
        const hasY = child.hasAttribute('y');
        const rel = lengthOf(child.getAttribute('dy'), size);
        if (!started) {
            if (child.hasAttribute('x')) {
                x0 = Number(child.getAttribute('x')) || 0;
            }
            y0 = hasY ? Number(child.getAttribute('y')) || 0 : y0 + rel;
            prevY = y0;
        } else if (hasY || rel !== 0) {
            lines.push(current);
            current = '';
            const y = hasY ? Number(child.getAttribute('y')) || 0 : prevY + rel;
            if (dy === 0 && y > prevY) {
                dy = y - prevY;
            }
            prevY = y;
        }
        current += child.textContent ?? '';
        started = true;
    }
    lines.push(current);
    /*
     * 空白按 SVG 的规矩处理，读出来的才是屏幕上那几个字。
     *
     * 没说要保留（xml:space / white-space）的：换行删掉、制表符当空格、连续空格并成
     * 一个、行首行尾的去掉 —— 排版过的文件里 `<text>` 中间那些缩进和换行不是字。
     * 说了保留的（旧编辑器写的都是）：换行和制表符变空格，其余一个不动，「第   大关」
     * 中间给数字留的空白就在这里。写回去一律带 xml:space="preserve"（见 svgOut）。
     */
    let preserve = false;
    for (let at: Element | null = el; at; at = at.parentElement) {
        const space = at.getAttribute('xml:space');
        if (space) {
            preserve = space === 'preserve';
            break;
        }
    }
    const white = (inherited(el, 'white-space') ?? '').trim();
    if (white.startsWith('pre') || white === 'break-spaces') {
        preserve = true;
    }
    const clean = preserve
        ? lines.map(line => line.replace(/[\r\n\t]/g, ' '))
        : lines.map(line => line.replace(/[\r\n]/g, '').replace(/\t/g, ' ').replace(/ {2,}/g, ' ').trim());
    return {lines: clean, x0, y0, dy};
};

/** `bold` / `normal` 这些关键字也要认，不然粗体读成 NaN 就丢了。 */
const fontWeightOf = (raw: string | null): number | undefined => {
    if (!raw) {
        return undefined;
    }
    const keyword: Record<string, number> = {normal: 400, bold: 700, bolder: 700, lighter: 300};
    const n = keyword[raw.toLowerCase()] ?? Number(raw);
    return Number.isFinite(n) && n > 0 ? n : undefined;
};

const readText = (el: Element, doc: Document): TextNode => {
    // 字号、字体、粗细、对齐这些都是继承属性，常写在外面那层 <g> 上
    const fontSize = fontSizeOf(el);
    const {lines, x0, y0, dy} = textLines(el, fontSize);
    const style = (inherited(el, 'font-style') ?? '').toLowerCase();
    // 一串备选字体原样带着（见 TextNode 的 fontStack），font 只取第一个。
    const family = (inherited(el, 'font-family') ?? '').trim();
    const node: TextNode = {
        id: idOf(el),
        kind: 'text',
        transform: IDENTITY,
        text: lines.join('\n'),
        font: parseFamily(family) || 'sans-serif',
        ...(family.includes(',') ? {fontStack: family} : {}),
        size: fontSize,
        lineHeight: dy > 0 ? dy / fontSize : undefined,
        weight: fontWeightOf(inherited(el, 'font-weight')),
        italic: style === 'italic' || style === 'oblique' || undefined,
        align: ({start: 'left', middle: 'center', end: 'right'} as const)[
            (inherited(el, 'text-anchor') ?? 'start') as 'start' | 'middle' | 'end'
        ],
        letterSpacing: toUser(inherited(el, 'letter-spacing'), 'd', 0, fontSize) || undefined,
        ...lookOf(el),
        fills: [],
        strokes: []
    };
    /*
     * 文字的包围盒，给 userSpaceOnUse 的渐变折算用（见 readGradient）。
     * 用的是文字自己那套坐标：首行行盒左上角在 (x0, y0 - first)，盒子的大小和
     * 对齐方式造成的偏移都从 textLayout 来，和画的时候是同一套度量。
     */
    const measured = textLayout(node);
    const first = measured.baselines[0] ?? fontSize * 0.8;
    const originY = y0 - first;
    const alignShift = node.align === 'center' ? -measured.width / 2
        : node.align === 'right' ? -measured.width : 0;
    const box: Rect = {
        x: x0 + alignShift,
        y: originY + measured.top,
        width: measured.width,
        height: measured.height
    };
    node.fills = keep(readPaint(el, 'fill', '#000000', doc, box));
    node.strokes = keepStroke(readStroke(el, doc, box));
    // 原点从「第一行基线」换成「文字盒左上角」：画布上第一行的基线在 baselines[0]，
    // 把它抬回 y0 就对上了。用的是同一套度量（textLayout），字体没到位时两边一起错、
    // 到位了一起对。
    node.transform = compose(
        parseTransform(el.getAttribute('transform')),
        translation(x0, originY)
    );
    return node;
};

/** 一层填充，没有就是空数组 —— 模型里填充是个列表。 */
const keep = (fill: Fill | null): Fill[] => (fill ? [fill] : []);
const keepStroke = (stroke: Stroke | null): Stroke[] => (stroke ? [stroke] : []);

/**
 * 同一条轮廓上叠着的几个元素，合回一个节点。
 *
 * 一个 SVG 元素只能有一层填充和一层描边，所以写出去的时候「三层填充加两层描边」
 * 是五个 `<path>` 叠在同一条轮廓上（见 svgOut）；外描边也得这么拆，因为它的裁剪
 * 会把填充一起裁掉。不合回来的话，画了一个形状、存一次再打开就变成好几个节点：
 * 选中它只动其中一层，描边留在原地。
 *
 * 判据是「几何完全相同、后面那些没有自己的身份和效果」—— 以前写出去的时候只有第一个
 * 带 data-p2-id 和滤镜。现在拆开的几层包在 `<g data-p2-wrap>` 里（见 readWrapped），
 * 这里管的是之前存的造型。别人的文件里真有两条一模一样的路径叠着，合了也是同一张画，
 * 而且在画板里本来就该当一个形状对待。
 *
 * 还得**不改变画的顺序**。一个节点画的时候是先把所有填充画完、再画所有描边；而文件里
 * 每个元素是「自己的填充、自己的描边」一个接一个画。所以只有前面那个还没有描边、或者
 * 后面这个没有填充时才合 —— 我们自己写出去的正是「先几层填充、再几层描边」，照合不误。
 * 旧编辑器画光晕的办法是同一个圆叠几层、每层都带填充和半透明描边，后一层的填充压住
 * 前一层描边的内半圈；不看顺序合成一个节点，描边全浮到填充上面，圆外多出一圈光环。
 * 填充规则不同的也不合：合完只剩前一个的规则。
 * @param nodes 同一层的兄弟节点，按画的顺序。
 */
const mergeTwins = (nodes: SceneNode[]): SceneNode[] => {
    const out: SceneNode[] = [];
    for (const node of nodes) {
        const last = out[out.length - 1];
        const twin = last && last.kind === 'path' && node.kind === 'path' &&
            (!node.id || minted.has(node.id)) && !node.effects && node.opacity === undefined && !node.blend &&
            !node.hidden && !node.name &&
            (last.strokes.length === 0 || node.fills.length === 0) &&
            (last.fillRule ?? 'nonzero') === (node.fillRule ?? 'nonzero') &&
            JSON.stringify(last.transform) === JSON.stringify(node.transform) &&
            JSON.stringify(last.path) === JSON.stringify(node.path);
        if (twin && last.kind === 'path' && node.kind === 'path') {
            out[out.length - 1] = {
                ...last,
                fills: [...last.fills, ...node.fills],
                strokes: [...last.strokes, ...node.strokes]
            };
            continue;
        }
        out.push(node);
    }
    return out;
};

/**
 * 本身不画、只是被引用的东西。它们出现在 `<defs>` 外面也一样不画：没被 `<use>` 的
 * `<symbol>`、渐变、裁剪、蒙版、标记、滤镜、样式表……
 */
const NOT_RENDERED = new Set([
    'defs', 'title', 'desc', 'metadata', 'symbol', 'clippath', 'mask', 'marker',
    'pattern', 'lineargradient', 'radialgradient', 'filter', 'style', 'script',
    'foreignobject', 'view', 'cursor'
]);

/** 自己不画、里面的东西照画的容器，当成组读。 */
const CONTAINERS = new Set(['g', 'a']);

/** `opacity` 不继承，只看元素自己；0..1 之外的截掉，不透明就不记。 */
const opacityOf = (el: Element): {opacity?: number} => {
    const raw = prop(el, 'opacity');
    if (raw === null) {
        return {};
    }
    const n = raw.endsWith('%') ? parseFloat(raw) / 100 : Number(raw);
    return Number.isFinite(n) && n < 1 ? {opacity: Math.max(0, n)} : {};
};

/**
 * 嵌套 `<svg>`（以及 `<use>` 展开出来的 `<symbol>`）自己的坐标系：先挪到 (x, y)，
 * 再按 viewBox 缩放进 width × height 那个框。
 *
 * preserveAspectRatio 按默认的 xMidYMid meet 算（等比、居中），`none` 就各自拉伸。
 * 视口外面的部分本该被裁掉，这里不裁 —— 模型的裁剪要一个真实的图形当蒙版，会在图层里
 * 多出一层用户没画过的东西。
 */
const viewportTransform = (el: Element): {transform: Mat; size: {width: number; height: number}} => {
    const x = number(el, 'x');
    const y = number(el, 'y');
    const width = length(el, 'width', 'x', viewport.width);
    const height = length(el, 'height', 'y', viewport.height);
    const box = (el.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
    let transform = translation(x, y);
    let size = {width, height};
    if (box.length === 4 && box.every(n => Number.isFinite(n)) && box[2] > 0 && box[3] > 0) {
        const [bx, by, bw, bh] = box;
        const aspect = (el.getAttribute('preserveAspectRatio') ?? '').trim();
        let sx = width / bw;
        let sy = height / bh;
        let tx = 0;
        let ty = 0;
        if (aspect !== 'none') {
            const s = aspect.includes('slice') ? Math.max(sx, sy) : Math.min(sx, sy);
            const align = aspect.split(/\s+/)[0] || 'xMidYMid';
            const factor = (which: 'x' | 'y'): number => {
                const key = which === 'x' ? align.slice(0, 4) : align.slice(4, 8);
                return /Min/.test(key) ? 0 : /Max/.test(key) ? 1 : 0.5;
            };
            tx = (width - (bw * s)) * factor('x');
            ty = (height - (bh * s)) * factor('y');
            sx = s;
            sy = s;
        }
        transform = compose(transform, compose(
            translation(tx, ty),
            compose(scaling(sx, sy), translation(-bx, -by))
        ));
        size = {width: bw, height: bh};
    }
    return {transform, size};
};

/**
 * 读的时候记下的「光秃秃的包裹层」：别人文件里的 `<g>`，自己没有身份（不是画板写的）、没有不透明度、
 * 混合、效果，也没挂剪切 / 蒙版 / 滤镜 —— 除了一个变换什么都不带。见 unwrap。每读一份文件前清空。
 */
const bare = new Set<string>();

/** 这些挂在 `<g>` 上就不是光秃秃的包裹层：模型里不认它们，但也不能当它们不存在去拆组。 */
const WRAPPER_KEEPS = ['clip-path', 'mask', 'filter'];

/**
 * 拆掉只包着一样东西的包裹层，变换乘给里面那一个。
 *
 * 外面来的 SVG 几乎都套着这种壳：scratch-paint 写的是 `<g transform><g data-paper-data>…`，
 * Inkscape / Illustrator 是「图层」套「编组」。读成组的话，导入的素材一打开就是「组 > 组」，
 * 要改里面的东西得先拆两回（反馈 #138）。只有一个孩子的组分不出任何东西来，拆了画面一个像素
 * 都不变：变换是矩阵相乘，不烘进几何，描边粗细、渐变坐标都还在原来那套数里。
 *
 * 不拆的：画板自己写的组（带 data-p2-id，是用户编的）、有两个以上孩子的组（真的在分组）、带
 * 不透明度 / 混合 / 效果 / 剪切 / 蒙版 / 滤镜的组（拆了画面会变）。在 mergeTwins 之后做，
 * 拆出来的图形不会跟原来隔着一层组的邻居合成一个。
 * @param nodes 同一层的兄弟节点。
 */
const unwrap = (nodes: SceneNode[]): SceneNode[] => nodes.map(node => {
    if (node.kind !== 'group') {
        return node;
    }
    let current: SceneNode = {...node, children: unwrap(node.children)};
    while (current.kind === 'group' && bare.has(current.id) && !current.clip &&
        current.children.length === 1) {
        const only: SceneNode = current.children[0];
        current = {...only, transform: compose(current.transform, only.transform)} as SceneNode;
    }
    return current;
});

/** 一个容器里的孩子，读成一个组；空的就不要。 */
const readGroup = (
    el: Element, load: Loading, doc: Document, transform: Mat, kids: Element[]
): GroupNode | null => {
    const children: SceneNode[] = [];
    for (const child of kids) {
        const node = readNode(child, load, doc);
        if (node) {
            children.push(node);
        }
    }
    if (children.length === 0) {
        return null;
    }
    const group: GroupNode = {
        id: idOf(el),
        kind: 'group',
        transform,
        ...lookOf(el),
        ...opacityOf(el),
        children: mergeTwins(children)
    };
    if (el.tagName.toLowerCase() === 'g' && minted.has(group.id) &&
        group.opacity === undefined && !group.blend && !group.effects &&
        !Array.from(el.attributes).some(attr => attr.name.startsWith('data-p2-')) &&
        !WRAPPER_KEEPS.some(name => {
            const value = prop(el, name);
            return value !== null && value.trim() !== '' && value.trim() !== 'none';
        })) {
        bare.add(group.id);
    }
    return group;
};

/**
 * 拆成几个元素写出去的一个图层，读回一个路径节点。
 *
 * 一个 SVG 元素只能有一层填充、一层描边，所以多层填充 / 描边（还有带外描边的填充）写出去
 * 是几个叠在同一条轮廓上的 `<path>`，外面包一层 `<g data-p2-wrap>`（见 svgOut 的 writeNode）：
 * 身份、变换、不透明度、混合、效果都在包裹层上，里面只有形状和颜料。这里原样合回去 ——
 * 层的先后就是元素的先后（先几层填充，再几层描边）。
 *
 * 里面的东西对不上（不全是路径、轮廓不一样、自己又带了外观 —— 被别的工具改过）就返回
 * null，由调用方当普通的组读，东西一样不丢。
 * @param el 带 data-p2-wrap 的 `<g>`。
 */
const readWrapped = (el: Element, load: Loading, doc: Document): PathNode | null => {
    const kids = Array.from(el.children).filter(child => !NOT_RENDERED.has(child.tagName.toLowerCase()));
    // 先看标签再读：读位图、文字有副作用（排队解码），读完发现不对再按组读一遍就是两份。
    if (kids.length === 0 || kids.some(child => child.tagName.toLowerCase() !== 'path')) {
        return null;
    }
    const layers: PathNode[] = [];
    for (const child of kids) {
        const node = readNode(child, load, doc);
        if (node) {
            if (node.kind !== 'path') {
                return null;
            }
            layers.push(node);
        }
    }
    const first = layers[0];
    if (!first) {
        return null;
    }
    const shape = JSON.stringify(first.path);
    const place = JSON.stringify(first.transform);
    const plain = layers.every(layer => !layer.effects && !layer.blend && layer.opacity === undefined &&
        JSON.stringify(layer.transform) === place && JSON.stringify(layer.path) === shape);
    if (!plain) {
        return null;
    }
    return restoreCorners({
        id: idOf(el),
        kind: 'path',
        transform: compose(parseTransform(el.getAttribute('transform')), first.transform),
        path: first.path,
        fills: layers.flatMap(layer => layer.fills),
        strokes: layers.flatMap(layer => layer.strokes),
        ...(layers.some(layer => layer.fillRule === 'evenodd') ? {fillRule: 'evenodd' as const} : {}),
        ...lookOf(el),
        ...opacityOf(el)
    }, el.getAttribute('data-p2-corners'));
};

const readNode = (el: Element, load: Loading, doc: Document): SceneNode | null => {
    const tag = el.tagName.toLowerCase();

    if (NOT_RENDERED.has(tag)) {
        return null;
    }
    // display 不继承，但 none 连着整棵子树都不画；visibility 继承，见下面的图形
    if (prop(el, 'display') === 'none') {
        return null;
    }

    if (CONTAINERS.has(tag)) {
        // 我们自己把一个图层拆成几个元素时包的那层，拆开还原成一个节点；见 readWrapped。
        const layer = tag === 'g' && el.hasAttribute('data-p2-wrap') ? readWrapped(el, load, doc) : null;
        return layer ?? readGroup(el, load, doc, parseTransform(el.getAttribute('transform')),
            Array.from(el.children));
    }
    // <switch> 只画第一个能画的孩子（语言、特性条件这里一律当满足）
    if (tag === 'switch') {
        const first = Array.from(el.children).find(child => !NOT_RENDERED.has(child.tagName.toLowerCase()));
        return first
            ? readGroup(el, load, doc, parseTransform(el.getAttribute('transform')), [first])
            : null;
    }
    if (tag === 'svg') {
        const {transform, size} = viewportTransform(el);
        const outer = viewport;
        viewport = size;
        try {
            return readGroup(el, load, doc, transform, Array.from(el.children));
        } finally {
            viewport = outer;
        }
    }

    const hidden = (inherited(el, 'visibility') ?? '').toLowerCase();
    if (hidden === 'hidden' || hidden === 'collapse') {
        return null;
    }

    if (tag === 'image') {
        const image = readImage(el, load);
        return image ? {...image, ...opacityOf(el)} : null;
    }
    if (tag === 'text') {
        return {...readText(el, doc), ...opacityOf(el)};
    }
    // 剩下的只有图形；不认识的元素 shapeOf 给 null。
    const path = shapeOf(el);
    if (!path || path.subPaths.length === 0) {
        return null;
    }
    const opacity = opacityOf(el).opacity ?? 1;
    const rounded = el.hasAttribute('rx') ? number(el, 'rx') : number(el, 'ry');
    /*
     * 形状自己那套坐标里的包围盒，交给 readPaint —— userSpaceOnUse 的渐变要按它
     * 折算。这里**不套** el 的 transform：SVG 里元素的 transform 同时作用在它的
     * 几何和它引用的渐变上，路径点和渐变坐标本来就在同一套数里，再套一遍就是把
     * 变换算了两次。描边宽度也不算进去（包围盒按规范不含描边）。
     */
    const box = pathBounds(path);
    return restoreCorners({
        id: idOf(el),
        kind: 'path',
        transform: parseTransform(el.getAttribute('transform')),
        path,
        fills: keep(readPaint(el, 'fill', '#000000', doc, box)),
        strokes: keepStroke(readStroke(el, doc, box)),
        fillRule: inherited(el, 'fill-rule') === 'evenodd'
            ? 'evenodd'
            : undefined,
        ...lookOf(el),
        ...(Number.isFinite(opacity) && opacity < 1 ? {opacity} : {}),
        // <rect rx> 是圆角矩形；模型里圆角是非破坏性的，所以照原样收下。
        ...(tag === 'rect' && Number.isFinite(rounded) && rounded > 0
            ? {cornerRadius: rounded} : {})
    }, el.getAttribute('data-p2-corners'));
};

/**
 * Parse a costume's SVG.
 *
 * `rotationCentre` comes from the costume record rather than from the SVG --
 * Scratch keeps it outside -- so it is passed in. It is in the SVG's own
 * coordinates, the same ones the paths are drawn in, so it goes into the
 * document as it is; see writeSVG for the convention and why it matters.
 */
/**
 * 这份文档用到的字体，先把字节备上。
 *
 * 写造型的时候要拿它打字形子集嵌进 SVG，那一步是同步的、来不及现取。打开作品这一下
 * 备好，第一次保存就带得上。见 io/fontEmbed。
 * @param nodes 这一层的节点。
 */
const primeFonts = (nodes: readonly SceneNode[]): void => {
    for (const node of nodes) {
        if (node.kind === 'group') {
            primeFonts(node.children);
        } else if (node.kind === 'text' && node.font) {
            void fontBytes(node.font);
        }
    }
};

/* Before walking ---------------------------------------------------------- */

/** 一个选择器的优先级 [id, 类 / 属性 / 伪类, 标签]，比大小用。 */
const specificity = (selector: string): [number, number, number] => {
    const bare = selector.replace(/"[^"]*"|'[^']*'/g, '');
    const ids = (bare.match(/#[\w-]+/g) ?? []).length;
    const classes = (bare.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g) ?? []).length;
    const tags = (bare.replace(/\[[^\]]*\]/g, '').match(/(?:^|[\s>+~(])[a-zA-Z][\w-]*|::[\w-]+/g) ?? []).length;
    return [ids, classes, tags];
};

/** 按逗号拆选择器列表，括号里的逗号（`:is(a, b)`）不拆。 */
const splitSelectors = (text: string): string[] => {
    const out: string[] = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '(') {
            depth++;
        } else if (ch === ')') {
            depth--;
        } else if (ch === ',' && depth === 0) {
            out.push(text.slice(start, i).trim());
            start = i + 1;
        }
    }
    out.push(text.slice(start).trim());
    return out.filter(Boolean);
};

/**
 * 把 `<style>` 里的规则烘进每个元素的 style 属性。
 *
 * Illustrator 导出的是 `.st0{fill:#FFCC00}`，Figma、Inkscape、各种图标站也常这样写 ——
 * 以前这里根本不读样式表，于是整张图退成默认的黑色填充。
 *
 * 规则用浏览器自己的 CSS 解析器读（CSSStyleSheet），匹配用 querySelectorAll，所以
 * 选择器写得多复杂都认。优先级照 CSS：呈现属性 < 样式表（按优先级、再按先后）<
 * 元素自己的 style < `!important`。烘完以后样式表就用不着了，后面照读 style 属性。
 * `@media` 里的规则不算：造型在舞台上是当图片画的，没有「屏幕」可言。
 */
const bakeStylesheets = (doc: Document): void => {
    const css = Array.from(doc.getElementsByTagNameNS(NS, 'style'))
        .map(el => el.textContent ?? '')
        .join('\n');
    if (!css.trim() || typeof CSSStyleSheet === 'undefined') {
        return;
    }
    let rules: CSSRuleList;
    try {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        rules = sheet.cssRules;
    } catch {
        return;
    }
    interface Hit {spec: [number, number, number]; order: number; decls: [string, string, boolean][]}
    const hits = new Map<Element, Hit[]>();
    let order = 0;
    for (const rule of Array.from(rules)) {
        if (!(rule instanceof CSSStyleRule)) {
            continue;
        }
        const decls: [string, string, boolean][] = [];
        for (let i = 0; i < rule.style.length; i++) {
            const name = rule.style[i];
            decls.push([name, rule.style.getPropertyValue(name),
                rule.style.getPropertyPriority(name) === 'important']);
        }
        for (const selector of splitSelectors(rule.selectorText)) {
            let matched: Element[] = [];
            try {
                matched = Array.from(doc.querySelectorAll(selector));
            } catch {
                // 浏览器不认的选择器，这一条算了
            }
            const spec = specificity(selector);
            for (const el of matched) {
                const list = hits.get(el) ?? [];
                list.push({spec, order: order++, decls});
                hits.set(el, list);
            }
        }
    }
    const before = (a: Hit, b: Hit): number =>
        (a.spec[0] - b.spec[0]) || (a.spec[1] - b.spec[1]) || (a.spec[2] - b.spec[2]) || (a.order - b.order);
    for (const [el, list] of hits) {
        list.sort(before);
        const values = new Map<string, string>();
        for (const hit of list) {
            for (const [name, value, important] of hit.decls) {
                if (!important) {
                    values.set(name, value);
                }
            }
        }
        // 元素自己的 style 压过样式表
        for (const part of (el.getAttribute('style') ?? '').split(';')) {
            const at = part.indexOf(':');
            if (at > 0) {
                values.set(part.slice(0, at).trim().toLowerCase(), part.slice(at + 1).trim());
            }
        }
        for (const hit of list) {
            for (const [name, value, important] of hit.decls) {
                if (important) {
                    values.set(name, value);
                }
            }
        }
        el.setAttribute('style', Array.from(values, ([name, value]) => `${name}:${value}`).join(';'));
    }
};

const XLINK = 'http://www.w3.org/1999/xlink';

/** `<use>` 上这几个是它自己的，不往展开出来的内容上传。 */
const USE_OWN = new Set(['x', 'y', 'width', 'height', 'href', 'xlink:href', 'transform', 'id']);

/**
 * 把 `<use>` 换成它引用的那份内容。
 *
 * 图标库、Inkscape 的克隆、Illustrator 的「符号」都靠它：一个 `<symbol>` 或 `<path>`
 * 定义一次，到处引用。以前这里不认，引用出来的图形全部消失。
 *
 * 展开成真的元素而不是在读的时候跳过去找：`<use>` 上的 fill / stroke 要**继承给**
 * 引用的内容（它在 defs 里的原位置反而不算），挂到 `<use>` 底下，下面的 inherited
 * 就自然走对了。`<symbol>` 换成嵌套的 `<svg>`，它的 viewBox 跟 `<use>` 的宽高
 * 由 readNode 那边一起处理。引用套引用的一层层展开，自己引自己的直接丢掉。
 */
const expandUses = (doc: Document): void => {
    for (let pass = 0; pass < 16; pass++) {
        const uses = Array.from(doc.getElementsByTagNameNS(NS, 'use'));
        if (uses.length === 0) {
            return;
        }
        for (const use of uses) {
            const href = use.getAttribute('href') ?? use.getAttributeNS(XLINK, 'href') ?? '';
            const target: Element | null = href.startsWith('#') ? doc.getElementById(href.slice(1)) : null;
            if (!target || target === (use as Element) || target.contains(use)) {
                use.remove();
                continue;
            }
            const group = doc.createElementNS(NS, 'g');
            for (const attr of Array.from(use.attributes)) {
                if (!USE_OWN.has(attr.name)) {
                    group.setAttribute(attr.name, attr.value);
                }
            }
            const x = use.getAttribute('x') ?? '0';
            const y = use.getAttribute('y') ?? '0';
            group.setAttribute('transform',
                `${use.getAttribute('transform') ?? ''} translate(${toUser(x, 'x', 0)} ${toUser(y, 'y', 0)})`.trim());
            const tag = target.tagName.toLowerCase();
            let content: Element;
            if (tag === 'symbol' || tag === 'svg') {
                content = doc.createElementNS(NS, 'svg');
                for (const attr of Array.from(target.attributes)) {
                    if (attr.name !== 'id' && attr.name !== 'x' && attr.name !== 'y') {
                        content.setAttribute(attr.name, attr.value);
                    }
                }
                for (const child of Array.from(target.childNodes)) {
                    content.appendChild(child.cloneNode(true));
                }
                for (const side of ['width', 'height']) {
                    const given = use.getAttribute(side);
                    if (given !== null) {
                        content.setAttribute(side, given);
                    } else if (!content.hasAttribute(side)) {
                        content.setAttribute(side, '100%');
                    }
                }
            } else {
                content = target.cloneNode(true) as Element;
                content.removeAttribute('id');
            }
            group.appendChild(content);
            use.replaceWith(group);
        }
    }
    // 到这里还剩的是绕回自己的引用
    for (const use of Array.from(doc.getElementsByTagNameNS(NS, 'use'))) {
        use.remove();
    }
};

export const readSVG = async (
    svgText: string, centre?: Vec
): Promise<Doc> => {
    /*
     * 按文件原样读，不做任何改写。
     *
     * 试过让画板先过一遍 scratch-svg-renderer 的规范化（那是舞台栅格化之前跑的一串
     * 改写，会把 <g> 上的 transform 烘进每条路径、按缩放重算 stroke-width），想让两边
     * 的几何完全一致。结论是不划算：
     *
     * - 它按路径条数线性变慢，而且是同步的。一份 2729 条路径的文件光这一步就跑了几分
     *   钟，期间主线程一步都让不出来 —— 整台机器卡死。
     * - 更要紧的是，它改的是**用户的文件**。画板是编辑器，打开谁就该是谁：所见即所得
     *   意味着屏幕上那条描边就是文件里写的那个 stroke-width，用户量它、改它、存回去，
     *   前后是同一个数。为了跟舞台的栅格化结果对齐而在导入时悄悄改写几何，等于每打开
     *   一次就把文件动一次。
     *
     * 舞台那边描边看着细一点，是它自己栅格化流程的产物，那是舞台的事。画板这边保持
     * 原样。
     */
    const parsed = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    const root = parsed?.documentElement;
    if (!root || root.namespaceURI !== NS) {
        return {children: [], rotationCentre: centre ?? vec(0, 0)};
    }

    /*
     * 两处改写，都只改**读进来的这份 DOM**，不碰几何：样式表烘成每个元素的 style，
     * `<use>` 换成它引用的内容。上面那段说的「不改写」指的是几何和数值，这两步只是
     * 把浏览器画的时候会做的解析提前做了，读出来的就是屏幕上那张图。
     */
    bakeStylesheets(parsed);
    expandUses(parsed);

    // 百分比长度相对根视口：有 viewBox 用它，没有就用宽高
    const rootBox = (root.getAttribute('viewBox') ?? '').split(/[\s,]+/).map(Number);
    viewport = {width: 100, height: 100};
    viewport = rootBox.length === 4 && rootBox.every(n => Number.isFinite(n)) && rootBox[2] > 0
        ? {width: rootBox[2], height: rootBox[3]}
        : {width: length(root, 'width', 'x', 100), height: length(root, 'height', 'y', 100)};

    const load: Loading = {pending: [], images: []};
    const top: SceneNode[] = [];
    // 上一份文件现起的 id 不留着（见 minted）；读和合都在下面这段同步代码里做完
    minted.clear();
    bare.clear();
    for (const child of Array.from(root.children)) {
        const node = readNode(child, load, parsed);
        if (node) {
            top.push(node);
        }
    }
    // 叠在同一条轮廓上的几个元素是一个形状的几层填充 / 描边，见 mergeTwins；然后拆掉多余的包裹层。
    let children = unwrap(mergeTwins(top));
    // 外部 SVG（特别是 Scratch / Paper.js 的 `<g transform><g data-paper-data='{"isPaintingLayer":true}'>`）
    // 顶层常有一层光秃秃的坐标/图层包裹 `<g>` 把整张造型的所有图形包成一个组；拆掉它，把变换乘给每个孩子。
    // 画板自己编的组带 data-p2-id，不在 bare 里，不受影响（反馈 #768）。
    while (children.length === 1 && children[0].kind === 'group' &&
        bare.has(children[0].id) && !children[0].clip) {
        const rootGroup = children[0];
        children = unwrap(rootGroup.children.map(child => ({
            ...child,
            transform: compose(rootGroup.transform, child.transform)
        }) as SceneNode));
    }
    await Promise.all(load.pending);
    // 位图分批解，别让一份图多的文件把主线程占满；见 decodeAll。
    await decodeAll(load);

    /*
     * 旋转中心是用户坐标，照收，不加 viewBox 的原点。
     *
     * 渲染器和 scratch-paint 都把记录里的中心当成 SVG 自己坐标系里的一个点（画路径用的
     * 那套数），只在把它换算到纹理里时才减 viewBox 原点。以前这里把它当成「相对 viewBox
     * 左上角」再加一次原点，和 writeSVG 那头减一次正好抵消 —— 画板自己前后一致，却和舞台
     * 差着一个 viewBox 原点，见 writeSVG。没有记录（老文件、组件）就取 viewBox 的中心。
     */
    const viewBox = (root.getAttribute('viewBox') ?? '')
        .split(/[\s,]+/).map(Number).filter(n => Number.isFinite(n));
    const middle = viewBox.length === 4
        ? vec(viewBox[0] + (viewBox[2] / 2), viewBox[1] + (viewBox[3] / 2))
        : vec(0, 0);

    // 用到的字体先备上字节，写回去的时候才带得上（见 primeFonts）。
    primeFonts(children);

    return {
        children,
        rotationCentre: centre ? vec(centre.x, centre.y) : middle
    };
};
