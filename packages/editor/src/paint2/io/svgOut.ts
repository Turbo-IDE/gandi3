import {
    ColourStop, Doc, Effect, Fill, SceneNode, Stroke, docBounds, drawnAs, isGradient,
    localBounds, strokeShows, textLayout
} from '../model/doc';
import {bakeGradient, expandStops} from '../render/gradient';
import {blurRadius} from '../render/paint';
import {textFamily} from '../model/fonts';
import {faceRule} from './fontEmbed';
import {
    IDENTITY, Mat, Rect, Vec, applyVector, compose, invert, rectGrow, rectTransform, rectUnion, scaleOf, scaling, vec
} from '../model/geom';
import {writePath} from './svgPath';
import {cornerMetadata} from './cornerMetadata';
import {pathBounds} from '../model/path';
import {mediaDataURI} from '../media/dataUri';

/**
 * Writing a document back out as a costume's SVG.
 *
 * Two things have to be true of what comes out. It has to render the same in
 * scratch-svg-renderer as it does here -- so no feature is used that Scratch
 * does not draw -- and the costume's rotation centre has to still mean what it
 * meant, which takes some care because the centre is measured from the corner
 * of the viewBox and the viewBox is fitted to the artwork.
 *
 * Gradients and effects go out as `<defs>` entries, which is how SVG expresses
 * them and what the browser -- which is what actually rasterises a costume --
 * understands natively.
 */

const num = (n: number): string => {
    const rounded = Math.abs(n) < 1e-12 ? 0 : Number(n.toFixed(8));
    return String(rounded);
};

/** 包围盒的一边；扁成零的那一边按 1 算，和 svgIn 读渐变时的折算一致。 */
const span = (n: number): number => (Math.abs(n) > 1e-9 ? n : 1);

const isIdentity = (m: Mat): boolean =>
    m.a === 1 && m.b === 0 && m.c === 0 && m.d === 1 && m.e === 0 && m.f === 0;

const transformAttr = (m: Mat): string => (isIdentity(m)
    ? ''
    : ` transform="matrix(${num(m.a)} ${num(m.b)} ${num(m.c)} ${num(m.d)} ${
        num(m.e)} ${num(m.f)})"`);

const escape = (s: string): string => s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/**
 * Split a colour into a paint and an opacity.
 *
 * scratch-svg-renderer honours `fill-opacity`, and `rgba()` in a fill is not
 * universally handled -- so an alpha carried in the colour is written as the
 * separate attribute SVG expects.
 */
const splitColour = (colour: string): {hex: string; alpha: number} => {
    const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i
        .exec(colour);
    if (rgba) {
        const hex = (n: string): string =>
            Math.max(0, Math.min(255, Math.round(Number(n)))).toString(16).padStart(2, '0');
        return {
            hex: `#${hex(rgba[1])}${hex(rgba[2])}${hex(rgba[3])}`,
            alpha: rgba[4] === undefined ? 1 : Number(rgba[4])
        };
    }
    const eight = /^#([0-9a-f]{6})([0-9a-f]{2})$/i.exec(colour);
    if (eight) {
        return {hex: `#${eight[1]}`, alpha: parseInt(eight[2], 16) / 255};
    }
    return {hex: colour, alpha: 1};
};

/** Collects the gradients and filters a document needs. */
class Defs {
    private items: string[] = [];
    private count = 0;
    /** 正在往 `<clipPath>` 里写（剪切蒙版）时大于 0：那里的元素只出形状，混合、背景模糊都不起作用。 */
    clipping = 0;
    /** 写出去的元素里有没有非 normal 的混合模式；见 writeSVG 根上的 data-p2-composite。 */
    blend = false;
    /** 同上，开着的背景模糊。 */
    backdrop = false;

    id(prefix: string): string {
        this.count += 1;
        return `${prefix}${this.count}`;
    }

    add(markup: string): void {
        this.items.push(markup);
    }

    get markup(): string {
        return this.items.length ? `<defs>${this.items.join('')}</defs>` : '';
    }
}

/**
 * A paint attribute pair for a fill.
 *
 * Gradients need an entry in `<defs>` and a `url(#id)` reference, so this both
 * returns the attributes and, as a side effect, records the definition.
 * `objectBoundingBox` units mean the gradient's stored 0..1 coordinates go
 * straight out, and the gradient follows the shape when it is scaled.
 * @param bare 渐变换算成绝对坐标用的框：路径是不算描边的包围盒，文字是文字盒；见下面
 *     渐变那一段。
 */
const paintAttrs = (
    name: 'fill' | 'stroke', fill: Fill | undefined, defs: Defs, box?: Rect | null, bare?: Rect | null
): string => {
    if (!fill || fill.on === false) {
        return ` ${name}="none"`;
    }
    const layerAlpha = fill.opacity ?? 1;

    if (fill.kind === 'solid') {
        const {hex, alpha} = splitColour(fill.colour);
        const total = alpha * layerAlpha;
        return ` ${name}="${escape(hex)}"${
            total < 1 ? ` ${name}-opacity="${num(total)}"` : ''}`;
    }

    /*
     * 图片填充写成一个 pattern。
     *
     * pattern 的坐标也用 objectBoundingBox，图片本身用 preserveAspectRatio 摆
     * 位 —— 这两个属性合起来正好表达 cover/contain/stretch 三种摆法，不需要自
     * 己算变换。平铺是另一回事：那要按图片的原始大小重复，而 SVG 里得知道图形
     * 有多大才能换算成比例，所以退化成拉伸，比画错好。
     */
    if (fill.kind === 'image') {
        const href = fill.source?.dataURI ??
            toDataURI(fill.image, imageSize(fill.image).width, imageSize(fill.image).height);
        if (!href) {
            return ` ${name}="none"`;
        }
        const patternId = defs.id('img');
        const aspect = fill.mode === 'stretch' || fill.mode === 'tile'
            ? 'none'
            : fill.mode === 'contain' ? 'xMidYMid meet' : 'xMidYMid slice';
        defs.add(`<pattern id="${patternId}" patternContentUnits="objectBoundingBox" ` +
            'width="1" height="1">' +
            `<image href="${escape(href)}" xlink:href="${escape(href)}" ` +
            `width="1" height="1" preserveAspectRatio="${aspect}"/></pattern>`);
        return ` ${name}="url(#${patternId})"${
            layerAlpha < 1 ? ` ${name}-opacity="${num(layerAlpha)}"` : ''}`;
    }

    /*
     * 渐变。种类会变多（角度、菱形…），所以这里一种一个分支，末尾留一条兜底，
     * 新种类加进来最坏是退成第一个色标的纯色，不会整块消失、也不会被当成径向画错。
     */
    const gradient = fill as {stops?: ColourStop[]};
    /*
     * 「力度」（色标的 bias）在 SVG 里没有对应的东西，写出去之前先摊成一串算好的
     * 中间色标，给普通 SVG 查看器使用。同时保留原始色标供编辑器读回，不能把
     * 渲染用的中间采样当成用户加的色标，否则每次重开都会丢掉力度和编辑结构。
     */
    const authoredStops = ` data-p2-stops="${escape(JSON.stringify({
        version: 1, stops: gradient.stops ?? []
    }))}"`;
    const stops = expandStops(gradient.stops ?? []).map(stop => {
        const {hex, alpha} = splitColour(stop.colour);
        return `<stop offset="${num(stop.at)}" stop-color="${escape(hex)}"${
            alpha < 1 ? ` stop-opacity="${num(alpha)}"` : ''}/>`;
    }).join('');
    // 一个色标都没有的渐变按 SVG 的规矩就是不画。
    if (!stops) {
        return ` ${name}="none"`;
    }

    /*
     * 渐变坐标写成绝对坐标（userSpaceOnUse）还是包围盒比例（objectBoundingBox）。
     *
     * 模型里存的是包围盒的 0..1，画板把两端映射进包围盒之后在图形自己的坐标里画渐变
     * （render/gradient.ts 的 inBox），等色线垂直于那条轴线。objectBoundingBox 却是在
     * 「包围盒坐标」里垂直，包围盒不是正方形时两者不一样：扁长图形上斜拉的线性渐变，
     * 舞台上的方向和画板里差得很远。所以线性渐变一律换算成绝对坐标写出去。
     *
     * 径向渐变两种写法画出来一样（都是正椭圆），照旧按比例写，好让它跟着图形缩放；
     * 只有包围盒扁成一条线（横线、竖线）时 objectBoundingBox 按规定整个不画 —— 旧造型
     * 里用渐变描边的直线（速度线、光束）改一笔就没了 —— 这时也换成绝对坐标。
     *
     * 换算用不算描边的包围盒，和 svgIn 读进来时同一个框、扁的那一边同样按 1 折算
     * （见 svgIn 的 span），读回来还是原来那几个数。文字用 textLayout 那套度量的文字盒，
     * svgIn 读文字时折算的也是它。
     */
    const flat = bare && (Math.abs(bare.width) < 1e-9 || Math.abs(bare.height) < 1e-9) ? bare : null;
    const absolute = (on: Rect | null | undefined): {at: (p: Vec) => Vec; sw: number; sh: number; units: string} => {
        const sw = on ? span(on.width) : 1;
        const sh = on ? span(on.height) : 1;
        return {
            at: (p: Vec): Vec => (on ? vec(on.x + (p.x * sw), on.y + (p.y * sh)) : p),
            sw,
            sh,
            units: on ? ' gradientUnits="userSpaceOnUse"' : ''
        };
    };

    if (fill.kind === 'linear') {
        const id = defs.id('lg');
        const {at, units} = absolute(bare);
        const from = at(fill.from);
        const to = at(fill.to);
        // 与径向渐变同理，记录模型原始 0..1 端点，避免经 userSpaceOnUse 舍入后再读回产生微小浮点偏差（反馈 #736）。
        const authored = bare
            ? ` data-p2-linear="${[fill.from.x, fill.from.y, fill.to.x, fill.to.y].map(num).join(' ')}"`
            : '';
        defs.add(`<linearGradient id="${id}" x1="${num(from.x)}" y1="${
            num(from.y)}" x2="${num(to.x)}" y2="${num(to.y)}"${units}${authored}${authoredStops}>${
            stops}</linearGradient>`);
        return ` ${name}="url(#${id})"${
            layerAlpha < 1 ? ` ${name}-opacity="${num(layerAlpha)}"` : ''}`;
    }

    if (fill.kind === 'radial') {
        const id = defs.id('rg');
        /*
         * An elliptical radial gradient is a circular one with a transform.
         * SVG's radialGradient takes a single r, so the squash goes into
         * gradientTransform, which is also how every design tool exports it.
         */
        /*
         * 扁成一条线的图形、和转过角度的渐变，照画板量的那个盒子写。
         *
         * 画板里径向渐变的两个半径是在「算上描边的包围盒」里量的（render 用的 localBounds），
         * 一条直线的盒子就是描边那么高；按不算描边的盒子写，竖向半径只剩 1，舞台上渐变缩成
         * 线中间一根发丝。角度也只有绝对坐标里才转得对（包围盒坐标里转出来是歪的）。
         * 这两种情况下文件里的数就不再是模型里那几个了，所以原样另记一份（data-p2-radial），
         * svgIn 认它；别的工具照 gradientTransform 画，样子一样。
         */
        const angle = fill.angle ?? 0;
        const exact = (flat || Math.abs(angle) > 1e-9) && box ? box : null;
        const {at, sw, sh, units} = absolute(exact ?? flat);
        const centre = at(fill.centre);
        const rx = Math.abs(fill.radius.x) * sw;
        const ry = Math.abs(fill.radius.y) * sh;
        const r = Math.max(rx, ry, 1e-6);
        const sx = rx / r;
        const sy = ry / r;
        const squashed = Math.abs(sx - 1) > 1e-6 || Math.abs(sy - 1) > 1e-6;
        // 正圆转多少度都是它自己，不写变换。
        const turn = exact && squashed && Math.abs(angle) > 1e-9
            ? ` rotate(${num(angle * 180 / Math.PI)})`
            : '';
        const spin = squashed
            ? ` gradientTransform="translate(${num(centre.x)} ${
                num(centre.y)})${turn} scale(${num(sx)} ${num(sy)}) translate(${
                num(-centre.x)} ${num(-centre.y)})"`
            : '';
        const authored = exact
            ? ` data-p2-radial="${[fill.centre.x, fill.centre.y, fill.radius.x, fill.radius.y, angle]
                .map(num).join(' ')}"`
            : '';
        defs.add(`<radialGradient id="${id}" cx="${num(centre.x)}" cy="${
            num(centre.y)}" r="${num(r)}"${units}${spin}${authored}${authoredStops}>${
            stops}</radialGradient>`);
        return ` ${name}="url(#${id})"${
            layerAlpha < 1 ? ` ${name}-opacity="${num(layerAlpha)}"` : ''}`;
    }

    /*
     * 角度渐变和菱形渐变：SVG 1.1 两样都没有。
     *
     * 写成一张**栅格图案**（pattern + 内嵌 PNG），按形状的包围盒铺满 —— 别人用
     * 浏览器、用 scratch-svg-renderer 打开都能看到本来的样子，因为那张图就是这
     * 个编辑器自己画出来的那一张。代价写在 docs/features/paint2.md 里：放得非常
     * 大时边缘会糊（图烘到 512），而且它不再是「可编辑的渐变」。
     *
     * 所以同时把这一层填充的参数原样塞进 data-p2-fill：自己的文件读回来还是渐变，
     * 色标、力度、角度一个不少；别人的文件没有这个属性，就当一张图片填充收下。
     */
    if (fill.kind === 'angular' || fill.kind === 'diamond') {
        const raster = box ? bakeGradient(fill, box, layerAlpha, 512) : null;
        const href = raster ? raster.toDataURL('image/png') : null;
        if (href) {
            const patternId = defs.id('grad');
            const encoded = escape(JSON.stringify({
                kind: fill.kind,
                centre: fill.centre,
                radius: fill.radius,
                angle: fill.angle ?? 0,
                stops: fill.stops,
                ...(layerAlpha < 1 ? {opacity: layerAlpha} : {})
            }));
            defs.add(`<pattern id="${patternId}" patternContentUnits="objectBoundingBox" ` +
                `width="1" height="1" data-p2-fill="${encoded}">` +
                `<image href="${escape(href)}" xlink:href="${escape(href)}" ` +
                'width="1" height="1" preserveAspectRatio="none"/></pattern>');
            // 透明度已经烘进那张图里了，再写一次 fill-opacity 就是乘两遍。
            return ` ${name}="url(#${patternId})"`;
        }
    }

    // 还不认识的渐变种类：拿第一个色标当纯色，至少形状还在、颜色还对得上一半。
    const firstStop = gradient.stops?.[0];
    if (!firstStop) {
        return ` ${name}="none"`;
    }
    const {hex, alpha} = splitColour(firstStop.colour);
    const total = alpha * layerAlpha;
    return ` ${name}="${escape(hex)}"${
        total < 1 ? ` ${name}-opacity="${num(total)}"` : ''}`;
};

/** 一条描边要裁到形状里侧 / 外侧时，这条轮廓和它的包围盒。 */
interface StrokeShape {
    d: string;
    box: Rect;
    rule: 'nonzero' | 'evenodd';
}

/**
 * 内描边 / 外描边写成「双倍宽 + 裁剪」。
 *
 * SVG 没有描边对齐这回事，画布也没有 —— 渲染器（render.ts 的 paintStrokes）就是
 * 按双倍宽描一遍再裁到形状里 / 形状外画出来的，这里原样照搬，所以舞台上和画板里
 * 是同一条描边。外侧那一份靠「形状 + 一个大矩形，按 even-odd」取反。
 *
 * 以前这里只写宽度、把对齐当成「写不出去的东西」丢掉：舞台上永远是居中描边，改
 * 成内 / 外在舞台上一点反应都没有；而且关掉造型再打开时读回来也没有对齐，用户调
 * 的那一下就白调了。多出来的几行 `<defs>` 比这个划算。
 * @param defs 收集 clipPath 的地方。
 * @param align 内侧还是外侧。
 * @param shape 这条描边跟着的轮廓。
 */
const alignClip = (defs: Defs, align: 'inside' | 'outside', shape: StrokeShape): string => {
    const id = defs.id('sa');
    if (align === 'inside') {
        defs.add(`<clipPath id="${id}" clipPathUnits="userSpaceOnUse"><path d="${
            shape.d}" clip-rule="${shape.rule}"/></clipPath>`);
        return ` clip-path="url(#${id})"`;
    }
    const grow = Math.max(shape.box.width, shape.box.height) * 4 + 1000;
    const outer = rectGrow(shape.box, grow);
    const ring = `M ${num(outer.x)} ${num(outer.y)} H ${num(outer.x + outer.width)} V ${
        num(outer.y + outer.height)} H ${num(outer.x)} Z`;
    defs.add(`<clipPath id="${id}" clipPathUnits="userSpaceOnUse"><path d="${
        shape.d} ${ring}" clip-rule="evenodd"/></clipPath>`);
    return ` clip-path="url(#${id})"`;
};

const strokeAttrs = (
    stroke: Stroke, defs: Defs, box?: Rect | null, shape?: StrokeShape | null, bare?: Rect | null
): string => {
    const paint = paintAttrs('stroke', stroke.fill, defs, box, bare);
    const align = stroke.align ?? 'center';
    const clip = align !== 'center' && shape ? alignClip(defs, align, shape) : '';
    // 裁的那一份要按双倍宽描，只有一半留在裁剪里。
    const width = clip ? stroke.width * 2 : stroke.width;
    /*
     * 对齐和用户填的那个宽度另外记一份。
     *
     * 画出来的是双倍宽，直接读回来用户会看到「我填的 8 变成了 16」；别的工具不认
     * 识 data-* 一律忽略，看到的还是同一条描边。文字的描边没有可裁的轮廓，只记对
     * 齐不改宽度 —— 所以宽度单独记，不靠「除以二」去猜。
     */
    const note = `${align !== 'center' ? ` data-p2-align="${align}"` : ''}${
        width !== stroke.width ? ` data-p2-width="${num(stroke.width)}"` : ''}`;
    /*
     * 端点、拐角、尖角上限一律照画板里的样子写明。
     *
     * 画板里没指定时画的是圆头圆角、尖角上限 10（见 render/paint.ts 的 strokeSettings），
     * SVG 没写却是平头、尖角、上限 4 —— 以前没指定就不写，钢笔画的线在画板里是圆头、
     * 到舞台上成了平头；旧造型里的尖角改一笔就被削掉。
     */
    const join = stroke.join ?? 'round';
    return `${paint} stroke-width="${num(width)}" stroke-linecap="${stroke.cap ?? 'round'}" ` +
        `stroke-linejoin="${join}"${
            join === 'miter' ? ` stroke-miterlimit="${num(stroke.miterLimit ?? 10)}"` : ''}${
            stroke.dash?.length ? ` stroke-dasharray="${stroke.dash.map(num).join(' ')}"` : ''}${
            clip}${note}`;
};

/** 这个节点（组就是它底下所有的）最粗的一条描边画出来多宽。内 / 外描边写出去是双倍宽。 */
const widestStroke = (node: SceneNode): number => {
    if (node.kind === 'group') {
        return node.children.reduce((most, child) => Math.max(most, widestStroke(child)), 0);
    }
    if (node.kind === 'path' || node.kind === 'text') {
        return node.strokes.filter(strokeShows).reduce((most, s) =>
            Math.max(most, (s.align ?? 'center') === 'center' ? s.width : s.width * 2), 0);
    }
    return 0;
};

/**
 * A filter for a node's effects, as an SVG `<filter>`.
 *
 * Drop shadow and blur map onto standard primitives. An inner shadow is the
 * usual composite recipe: the shape's alpha inverted, offset, blurred, and
 * composited back inside the shape.
 * @param node 带效果的节点。
 * @param defs 收集 `<filter>` 的地方。
 * @param parent 父级到 SVG 根坐标的矩阵（根上那层位图分辨率的缩放也算在内）。
 */
const filterFor = (node: SceneNode, defs: Defs, parent: Mat): string => {
    const effects = node.effects;
    const on = (effects ?? []).filter(e => e.on !== false);
    if (on.length === 0) {
        return '';
    }
    const id = defs.id('fx');
    const parts: string[] = [];
    let source = 'SourceGraphic';
    let step = 0;

    /*
     * 阴影的偏移按画布的方向走：图形转了 90°，阴影照样往右下落，大小跟着缩放（render.ts
     * 的 paintShadowedLayer；Figma 也是这样）。滤镜却是在元素自己的坐标里算的，偏移原样
     * 写出去，转过的图形在舞台和缩略图上阴影也跟着转。所以先把「画板里的偏移 × 总缩放」
     * 用元素到根坐标的线性部分的逆换回元素自己的坐标。没转没缩的节点换完还是原数。
     */
    const world = compose(parent, node.transform);
    const back = invert({...world, e: 0, f: 0});
    const scale = scaleOf(parent) * scaleOf(node.transform);
    const offsetOf = (o: Vec): Vec => (back ? applyVector(back, vec(o.x * scale, o.y * scale)) : o);
    /** 写出去的这些效果伸出图形多远，跟 effectReach 一个算法，只是偏移用换算过的。 */
    let reach = 0;

    for (const effect of on) {
        step += 1;
        const out = `s${step}`;
        if (effect.kind === 'layerBlur') {
            parts.push(`<feGaussianBlur in="${source}" stdDeviation="${
                num(effect.blur / 2)}" result="${out}"/>`);
            reach = Math.max(reach, effect.blur * 2);
            source = out;
        } else if (effect.kind === 'dropShadow') {
            const {hex, alpha} = splitColour(effect.colour);
            const spread = effect.spread ?? 0;
            const offset = offsetOf(effect.offset);
            reach = Math.max(reach, Math.max(Math.abs(offset.x), Math.abs(offset.y)) +
                (effect.blur * 1.5) + Math.max(0, spread));
            if (spread === 0) {
                parts.push(`<feDropShadow in="${source}" dx="${num(offset.x)}" dy="${
                    num(offset.y)}" stdDeviation="${num(effect.blur / 2)}" ` +
                    `flood-color="${escape(hex)}" flood-opacity="${num(alpha)}" result="${out}"/>`);
            } else {
                /*
                 * 扩展：feDropShadow 没有这一项，拆开写 —— 剪影先膨胀（负的就收缩）一圈，
                 * 再模糊、错开、染色，垫在原图底下。编辑器里的阴影一直带着扩展，这里不写
                 * 的话舞台和缩略图上的发光比编辑器里小一圈。
                 */
                parts.push(
                    `<feMorphology in="${source}" operator="${spread > 0 ? 'dilate' : 'erode'}" ` +
                    `radius="${num(Math.abs(spread))}" result="${out}m"/>` +
                    `<feGaussianBlur in="${out}m" stdDeviation="${num(effect.blur / 2)}" result="${out}b"/>` +
                    `<feOffset in="${out}b" dx="${num(offset.x)}" dy="${
                        num(offset.y)}" result="${out}o"/>` +
                    `<feFlood flood-color="${escape(hex)}" flood-opacity="${num(alpha)}" result="${out}f"/>` +
                    `<feComposite in="${out}f" in2="${out}o" operator="in" result="${out}s"/>` +
                    `<feMerge result="${out}"><feMergeNode in="${out}s"/><feMergeNode in="${source}"/></feMerge>`
                );
            }
            source = out;
        } else if (effect.kind === 'innerShadow') {
            const {hex, alpha} = splitColour(effect.colour);
            const offset = offsetOf(effect.offset);
            parts.push(
                `<feComponentTransfer in="SourceAlpha" result="${out}a">` +
                '<feFuncA type="table" tableValues="1 0"/></feComponentTransfer>' +
                `<feOffset in="${out}a" dx="${num(offset.x)}" dy="${
                    num(offset.y)}" result="${out}b"/>` +
                `<feGaussianBlur in="${out}b" stdDeviation="${
                    num(effect.blur / 2)}" result="${out}c"/>` +
                `<feFlood flood-color="${escape(hex)}" flood-opacity="${
                    num(alpha)}" result="${out}d"/>` +
                `<feComposite in="${out}d" in2="${out}c" operator="in" result="${out}e"/>` +
                `<feComposite in="${out}e" in2="SourceAlpha" operator="in" result="${out}f"/>` +
                `<feMerge result="${out}"><feMergeNode in="${source}"/>` +
                `<feMergeNode in="${out}f"/></feMerge>`
            );
            source = out;
        }
        // backgroundBlur has no SVG filter: there is nothing behind the element
        // inside the file to blur.  The stage composites it against what is
        // really behind the sprite, from data-p2-backdrop; see lookAttrs.
    }

    if (parts.length === 0) {
        return '';
    }
    /*
     * 滤镜的作用范围得比图形大出整圈阴影，不然阴影在范围边上被一刀切掉。
     *
     * 给绝对的范围（userSpaceOnUse），不用相对包围盒的百分比：-50% / 200% 对大模糊不够，
     * 对扁的图形（一条横线高度是 0）一点余量都没有 —— 舞台上的外发光就是这么被截成方框的。
     *
     * 绝对范围是按**引用它的那个元素的坐标**读的，而这个坐标不是每个播放器都一样：浏览器
     * 和 Gandi 的舞台照文件原样画，是节点自己的坐标；原版 Scratch、TurboWarp 画之前先过
     * 一遍 scratch-svg-renderer 的 transformStrokeWidths，路径的变换烘进坐标、组的变换推到
     * 叶子上，同一串数就成了 SVG 根上的坐标。只按前一种写的话，拖动过的图形在后一种里
     * 整个落在范围外面，连图形带效果一起不见了。所以两种都算出来取并集：多出来的那块
     * 本来就是空的，不画任何东西。文字、位图不受那一步影响（变换留在元素上），只算前一种。
     */
    const box = localBounds(node);
    if (!box || box.width + box.height <= 0) {
        defs.add(`<filter id="${id}" x="-50%" y="-50%" width="200%" height="200%" ` +
            `filterUnits="objectBoundingBox">${parts.join('')}</filter>`);
        return ` filter="url(#${id})"`;
    }
    let region = rectGrow(box, reach + 2);
    if (node.kind === 'path' || node.kind === 'group') {
        // 烘过之后描边宽按缩放的均方根重算，比按框算出来的宽，多留一整条描边的余量。
        const baked = rectGrow(rectTransform(world, box), reach + 2 + (scaleOf(world) * widestStroke(node)));
        region = rectUnion(region, baked) ?? region;
    }
    defs.add(`<filter id="${id}" x="${num(region.x)}" y="${num(region.y)}" width="${
        num(region.width)}" height="${num(region.height)}" filterUnits="userSpaceOnUse">${
        parts.join('')}</filter>`);
    return ` filter="url(#${id})"`;
};

/*
 * 节点自己的身份，写进 data- 属性里带出去。
 *
 * SVG 里本来没有地方存「这个形状是谁」：NodeId 是打开造型时现生成的，写不出去也读不回来，
 * 于是每次打开都是全新的身份。补间要在两张造型之间找对应关系，没有身份就只能按下标猜 ——
 * 而下标一经编辑（调层序、删了又加、编组）就错位，「披风」会去和「刀」插值。见 tween.ts。
 *
 * 用 data-* 而不是 id：id 在一份文档里必须唯一，而这些造型会被复制、会被别的工具合并；
 * data-p2-id 撞了也只是配对退回按下标，不会让 SVG 本身出问题。渲染器一律忽略未知的
 * data- 属性，所以对 Scratch 运行时完全透明。
 */
/*
 * 效果原样再写一份，给读回来的时候用。
 *
 * 上面那个 `filterFor` 写的是 SVG 滤镜 —— 画面对了，但读回来只剩一堆 `fe*` 原语：
 * 「外发光，模糊 12，扩展 4」这件事没了，一个滤镜也可能是好几种效果叠出来的，反解
 * 既不可靠又会把用户调的参数猜歪。所以身份怎么带出去（data-p2-id），效果就怎么带：
 * 原封不动一份 JSON，读回来直接还原，用户切到代码区再切回来参数还是他填的那些。
 *
 * 别的工具打开这个文件时靠的还是滤镜本身，它一直都在；这个属性只是我们自己的备注，
 * 渲染器一律忽略未知的 data-*。
 */
const fxAttr = (effects: Effect[] | undefined): string =>
    (effects && effects.length
        ? ` data-p2-fx="${escape(JSON.stringify(effects))}"` : '');

/**
 * 背景模糊的高斯 σ，换算到 SVG 根的坐标；没有开着的背景模糊就是 0。
 *
 * 编辑器里背景模糊的半径是 blurRadius（blur / 2，开着的几条相加），按节点自己的单位算，跟着
 * 节点和它外面每一层的缩放一起变（render.ts 的 paintBackdrop）。舞台拿到的是一整张 SVG，要
 * 自己解开 data-p2-fx、再把一路的变换复合起来才知道这个数 —— 所以这里算好，写成一个扁平的
 * 属性。乘的是元素到根的缩放，跟 filterFor 换算阴影偏移用的是同一个。
 * @param node 节点。
 * @param parent 父级到 SVG 根坐标的矩阵（根上那层位图分辨率的缩放也算在内）。
 */
const backdropSigma = (node: SceneNode, parent: Mat): number => {
    let total = 0;
    for (const effect of node.effects ?? []) {
        if (effect.kind === 'backgroundBlur' && effect.on !== false) {
            total += effect.blur;
        }
    }
    const sigma = blurRadius(total) * scaleOf(parent) * scaleOf(node.transform);
    return Number.isFinite(sigma) && sigma > 0 ? sigma : 0;
};

const idAttr = (node: SceneNode): string =>
    (node.id ? ` data-p2-id="${escape(node.id)}"` : '');

/**
 * 节点作为一个整体的外观：不透明度、混合模式、效果（备注和滤镜）、背景模糊的 σ。
 *
 * SVG 里这几样都作用在整个元素上：先把元素自己的填充、描边叠好，再整体过滤镜、整体降透明
 * 度、整体和下面混合。拆成几个元素写的图层（见 writeNode 的路径）把它们写在外面那层
 * `<g data-p2-wrap>` 上，意思才是「这一层整个半透明」，跟画板里一样。
 *
 * 剪切蒙版里（`defs.clipping`）不写 σ：那里的元素不画出来，舞台也不该去找它。
 *
 * 带背景模糊的 `<g>`（组、包裹层）另外写 `isolation:isolate`。舞台把造型拆开时，不隔离的组
 * 是往里走的，组本身不算一个单元 —— 写在它上面的 σ 就没人看了；隔离之后它整个是一个单元，
 * 背景模糊按它的覆盖范围做。这也是 CSS 的规矩：带背景滤镜的元素自成一个层叠上下文，里面的
 * 混合模式只和它里面的东西混。编辑器照同样的规矩画（render.ts 的 isolates）。
 * @param group 这是不是一个 `<g>`。
 */
const lookAttrs = (node: SceneNode, defs: Defs, parent: Mat, group = false): string => {
    const sigma = defs.clipping ? 0 : backdropSigma(node, parent);
    const style = [
        node.blend && node.blend !== 'normal' ? `mix-blend-mode:${node.blend}` : '',
        group && sigma > 0 ? 'isolation:isolate' : ''
    ].filter(Boolean).join(';');
    return `${node.opacity !== undefined && node.opacity < 1
        ? ` opacity="${num(node.opacity)}"` : ''}${
        style ? ` style="${style}"` : ''}${
        fxAttr(node.effects)}${
        sigma > 0 ? ` data-p2-backdrop="${num(sigma)}"` : ''}${
        filterFor(node, defs, parent)}`;
};

const commonAttrs = (node: SceneNode, defs: Defs, parent: Mat, group = false): string =>
    `${idAttr(node)}${transformAttr(node.transform)}${lookAttrs(node, defs, parent, group)}`;

/**
 * 这个节点真的写进文件了：记下根上的 data-p2-composite 要写哪几样。
 *
 * 藏起来的、什么都没画出来的不算（它们没有元素）；剪切蒙版里的也不算 —— 那里的元素只贡献
 * 形状，混合和背景模糊都不会发生。
 */
const noteComposite = (node: SceneNode, defs: Defs, parent: Mat): void => {
    if (defs.clipping) {
        return;
    }
    if (node.blend && node.blend !== 'normal') {
        defs.blend = true;
    }
    if (backdropSigma(node, parent) > 0) {
        defs.backdrop = true;
    }
};

const writeNode = (node: SceneNode, out: string[], defs: Defs, parent: Mat): void => {
    if (node.hidden) {
        return;
    }
    switch (node.kind) {
    case 'path': {
        /*
         * The corner radius and the outline style are both baked in on the way
         * out: SVG has neither, and what matters in the file is what it looks
         * like.  The editor keeps the unrounded points and the plain stroke.
         */
        const drawn = drawnAs(node);
        const d = writePath(drawn.path);
        if (!d) {
            return;
        }
        /*
         * SVG allows one fill and one stroke per element, so a shape with
         * several of either is written as several elements over the same
         * outline -- which is exactly what the layers mean.
         */
        const fills = drawn.fills.filter(f => f.on !== false);
        const strokes = drawn.strokes.filter(strokeShows);
        // 渐变的坐标是「图形自己的包围盒的 0..1」，写出去要用到它；内 / 外描边要
        // 用它算那个「取反用的大矩形」。
        const aligned = strokes.some(s => (s.align ?? 'center') !== 'center');
        const ownBox = fills.some(isGradient) || strokes.some(s => isGradient(s.fill)) || aligned
            ? localBounds(node)
            : null;
        // 不算描边的包围盒：浏览器按它摆 objectBoundingBox 的渐变，扁成一条线时要改写（见 paintAttrs）。
        const bare = fills.some(isGradient) || strokes.some(s => isGradient(s.fill))
            ? pathBounds(drawn.path, 0)
            : null;
        const outline: StrokeShape | null = aligned && ownBox
            ? {d, box: ownBox, rule: drawn.fillRule}
            : null;
        const rule = drawn.fillRule === 'evenodd' ? ' fill-rule="evenodd"' : '';

        /*
         * 外描边裁的是「形状以外」，而填充正好在形状以内 —— 两样写在同一个元素上，
         * 那条 clip-path 会把填充整块裁没（舞台上只剩一圈描边，中间是空的）。所以
         * 有填充又有外描边时必须拆成两个元素，让裁剪只落在描边那一个上。
         * 内描边裁的是形状本身，填充本来就在里面，拆不拆都一样，那就不拆。
         */
        const splitForClip = fills.length > 0 &&
            strokes.some(s => (s.align ?? 'center') === 'outside');
        // 拆开写、外面包一层 <g data-p2-wrap> 的（剪切蒙版里不包，见下面）。
        const wrapped = (fills.length > 1 || strokes.length > 1 || splitForClip) && !defs.clipping;

        // 外观先算：滤镜进 <defs> 的先后和以前一样，普通的造型写出来逐字节不变。
        const look = lookAttrs(node, defs, parent, wrapped);
        const authoredCorners = cornerMetadata(node);
        const source = authoredCorners ? ` data-p2-corners="${escape(authoredCorners)}"` : '';
        const shared = `${idAttr(node)}${transformAttr(node.transform)}${look}${source}`;

        if (fills.length === 0 && strokes.length === 0) {
            return;
        }

        /*
         * The ordinary shape -- one fill, one stroke -- is one element.
         *
         * Splitting it in two would draw the same picture, but reading it back
         * gives two nodes where the user drew one thing: select the shape and
         * only its fill moves, and the outline is left behind.  An element
         * carries a fill *and* a stroke, so the common case should use that.
         * （拆开的那几个包在 data-p2-wrap 里，读回来也是一个节点，但能不拆还是不拆：
         * 元素少一半。）
         */
        if (fills.length <= 1 && strokes.length <= 1 && !splitForClip) {
            const fill = fills[0];
            out.push(`<path${shared} d="${d}"${
                fill ? paintAttrs('fill', fill, defs, ownBox, bare) : ' fill="none"'}${rule}${
                strokes[0] ? strokeAttrs(strokes[0], defs, ownBox, outline, bare) : ''}/>`);
            noteComposite(node, defs, parent);
            break;
        }

        /*
         * 剪切蒙版里照旧并排写，不包 <g>：<clipPath> 只收图形元素，里面放一个 <g> 整个
         * 蒙版就失效了。蒙版只用到形状，外观在这里本来就不起作用。
         */
        if (defs.clipping) {
            let first = true;
            for (const fill of fills) {
                out.push(`<path${first ? shared : transformAttr(node.transform)} d="${d}"${
                    paintAttrs('fill', fill, defs, ownBox, bare)}${rule}/>`);
                first = false;
            }
            for (const stroke of strokes) {
                out.push(`<path${first ? shared : transformAttr(node.transform)} d="${d}" ` +
                    `fill="none"${strokeAttrs(stroke, defs, ownBox, outline, bare)}/>`);
                first = false;
            }
            break;
        }

        /*
         * Several of either: one element per layer, over the same outline, all
         * inside one `<g data-p2-wrap>`.
         *
         * 一个图层对应一个元素：身份、变换、不透明度、混合、效果、背景模糊都写在外面那层
         * 包裹上，里面的几个 <path> 只有形状和颜料。以前这些只挂在第一个 <path> 上，于是
         * 舞台上混合、半透明都只作用在第一层，后面几层照常盖上去；包起来之后浏览器和舞台都
         * 把这一层当一个整体合成，跟画板里一样。读回来 svgIn 认 data-p2-wrap，拆开还原成
         * 一个路径节点。
         *
         * fill-rule 每个元素都写，描边那几个也写（它们 fill="none"，画出来不受影响）：只有
         * 描边的形状读回来也知道自己是 evenodd。
         */
        out.push(`<g${idAttr(node)} data-p2-wrap="1"${transformAttr(node.transform)}${look}${source}>`);
        for (const fill of fills) {
            out.push(`<path d="${d}"${paintAttrs('fill', fill, defs, ownBox, bare)}${rule}/>`);
        }
        for (const stroke of strokes) {
            out.push(`<path d="${d}" fill="none"${rule}${
                strokeAttrs(stroke, defs, ownBox, outline, bare)}/>`);
        }
        out.push('</g>');
        noteComposite(node, defs, parent);
        break;
    }
    case 'raster': {
        /*
         * Bitmaps go back as data URIs.
         *
         * A costume is one file, so there is nowhere else to put the pixels.
         * An untouched bitmap is written from the bytes it arrived as, rather
         * than being re-encoded -- re-encoding a PNG through a canvas loses
         * nothing visually but changes every byte, which would make every save
         * of an untouched costume look like an edit.
         */
        /*
         * 动图 / 视频原样嵌进去。href 永远是一张谁都画得出来的图：GIF 就是它自己（当静态图看是
         * 第一帧），视频是第一帧的替身，真正的字节另放在 data-p2-media-src 里。这样不认这两个
         * 属性的地方（原版 Scratch、缩略图）看到的是一张正常的静态图，而不是一个裂掉的图标。
         */
        let media = '';
        let href = node.source?.dataURI;
        if (node.media) {
            const uri = mediaDataURI(node.media);
            media = ` data-p2-media="${node.media.format}"`;
            if (node.media.kind === 'gif') {
                href = uri;
            } else {
                media += ` data-p2-media-src="${escape(uri)}"`;
                href = node.image instanceof HTMLImageElement && node.image.src.startsWith('data:') ?
                    node.image.src : undefined;
            }
        }
        href = href ?? toDataURI(node.image, node.width, node.height) ?? undefined;
        if (!href) {
            return;
        }
        out.push(`<image${commonAttrs(node, defs, parent)}${media} width="${num(node.width)}" ` +
            `height="${num(node.height)}" xlink:href="${escape(href)}" ` +
            'preserveAspectRatio="none"/>');
        noteComposite(node, defs, parent);
        break;
    }
    case 'text': {
        const lines = node.text.split('\n');
        // 基线跟画布上一套（doc.ts 的 textLayout），导出的 SVG 才和编辑器里看
        // 到的位置一样 —— tspan 的 y 就是基线，不写死 0.8em。
        const {baselines} = textLayout(node);
        const fill = node.fills.find(f => f.on !== false);
        /*
         * 文字也能有描边，以前这里没写出去 —— 画板里加了描边，舞台上没有，关掉
         * 再打开就没了。SVG 的 <text> 和 <path> 一样认 stroke。
         *
         * 只写第一条：几层描边要几个元素叠着画，而文字叠一遍就要把整段字再排一
         * 次版，字体没到位时两份还会错开。对齐也不裁（字形的轮廓不在手上），只
         * 记进 data-p2-align 让画板自己读回来。
         */
        const line = node.strokes.find(strokeShows);
        // 渐变换算成绝对坐标用的框：和 svgIn 读文字时折算的是同一个（textLayout 那套度量）。
        const box = localBounds(node);
        const anchor = node.align === 'center' ? 'middle'
            : node.align === 'right' ? 'end' : 'start';
        const spans = lines.map((line, i) =>
            `<tspan x="0" y="${num(baselines[i] ?? 0)}">${
                escape(line)}</tspan>`).join('');
        // font-family 的值按 CSS 解析，名字里有括号、逗号的必须带引号，不然
        // 整条声明作废，别人打开这份 SVG 看到的是回退字体。
        // xml:space 留住连续的空格：SVG 默认把它们并成一个，画板里「第   大关」中间
        // 留给数字的那几格空白，到舞台上就挤没了。旧编辑器写的文字都带着它。
        out.push(`<text${commonAttrs(node, defs, parent)} xml:space="preserve" font-family="${escape(textFamily(node))}" ` +
            `font-size="${num(node.size)}"${
                node.weight && node.weight !== 400 ? ` font-weight="${node.weight}"` : ''}${
                node.italic ? ' font-style="italic"' : ''}${
                node.letterSpacing ? ` letter-spacing="${num(node.letterSpacing)}"` : ''} ` +
            `text-anchor="${anchor}"${paintAttrs('fill', fill, defs, box, box)}${
                line ? strokeAttrs(line, defs, box, null, box) : ''}>${
                spans}</text>`);
        noteComposite(node, defs, parent);
        break;
    }
    case 'group': {
        if (node.children.length === 0) {
            return;
        }
        const own = compose(parent, node.transform);
        if (node.clip && node.children.length > 1) {
            const id = defs.id('clip');
            const mask: string[] = [];
            defs.clipping += 1;
            try {
                writeNode(node.children[0], mask, defs, own);
            } finally {
                defs.clipping -= 1;
            }
            defs.add(`<clipPath id="${id}">${mask.join('')}</clipPath>`);
            out.push(`<g${commonAttrs(node, defs, parent, true)} clip-path="url(#${id})">`);
            noteComposite(node, defs, parent);
            for (const child of node.children.slice(1)) {
                writeNode(child, out, defs, own);
            }
            out.push('</g>');
            break;
        }
        out.push(`<g${commonAttrs(node, defs, parent, true)}>`);
        noteComposite(node, defs, parent);
        for (const child of node.children) {
            writeNode(child, out, defs, own);
        }
        out.push('</g>');
        break;
    }
    default:
        break;
    }
};

/** 图片的原始大小；三种来源的属性名不一样。 */
const imageSize = (image: CanvasImageSource): {width: number; height: number} => ({
    width: (image as HTMLImageElement).naturalWidth ??
        (image as HTMLCanvasElement).width ?? 0,
    height: (image as HTMLImageElement).naturalHeight ??
        (image as HTMLCanvasElement).height ?? 0
});

const toDataURI = (
    image: CanvasImageSource, width: number, height: number
): string | null => {
    if (image instanceof HTMLCanvasElement) {
        return image.toDataURL('image/png');
    }
    if (width < 1 || height < 1) {
        return null;
    }
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return null;
    }
    ctx.drawImage(image, 0, 0);
    return canvas.toDataURL('image/png');
};

export interface WrittenSVG {
    svg: string;
    /**
     * The rotation centre in the SVG's own coordinates -- the numbers the paths are drawn in,
     * which is what the costume record holds. Not relative to the viewBox: see writeSVG.
     */
    rotationCentre: Vec;
    width: number;
    height: number;
}

/**
 * Serialise the document.
 *
 * The viewBox is fitted to the artwork -- including whatever a shadow or a
 * blur spills past the shape, which `docBounds` already allows for.
 *
 * 旋转中心按**用户坐标**给，不减 viewBox 的原点。
 *
 * 渲染器（scratch-render 的 SVGSkin.setSVG）拿到造型时会自己重新量一遍内容的包围盒、
 * 把 viewBox 换成它，再用「记录里的旋转中心 − 新 viewBox 的原点」得到中心在纹理里的
 * 位置；scratch-paint 也是同一个约定（导入时 rotationPoint.subtract(viewBox 原点)）。
 * 以前这里先减了一次 box 的原点，渲染器再减一次 —— 内容不从原点开始画的造型（画出
 * 舞台框的背景、往左上挪过的图）在舞台上就整个偏掉，画板里明明铺满了舞台框、舞台右边
 * 却留着一条白。导入那头（readSVG）按同一个约定读，两边才对得上。
 *
 * An empty document still gets a viewBox: a costume with none renders as
 * nothing at all, and "I deleted everything" should leave an empty costume
 * rather than a broken one.
 */
/**
 * 这份文档里每个字体各用到了哪些字。
 *
 * 组是能套组的，所以要往下走到底。
 * @param nodes 这一层的节点。
 * @param out 字族名 → 用到的字符。
 */
const collectText = (nodes: readonly SceneNode[], out: Map<string, Set<string>>): void => {
    for (const node of nodes) {
        if (node.kind === 'group') {
            collectText(node.children, out);
        } else if (node.kind === 'text' && node.text) {
            let chars = out.get(node.font);
            if (!chars) {
                chars = new Set<string>();
                out.set(node.font, chars);
            }
            for (const ch of node.text) {
                if (ch !== '\n') {
                    chars.add(ch);
                }
            }
        }
    }
};

export const writeSVG = (doc: Doc): WrittenSVG => {
    /*
     * 高清位图造型的文档坐标是像素，一个像素只占舞台的 1/bitmapResolution 格。
     *
     * 存回去走的是 SVG（VM 那头会把 bitmapResolution 归 1），所以这里必须把整份内容
     * 缩到舞台单位，旋转中心和 viewBox 也一起缩 —— 不缩的话，高清导入的图一编辑就在
     * 舞台上放大一倍，看起来就像「移动和缩放都不对」。
     */
    const res = doc.bitmapResolution ?? 1;
    const k = res > 0 && res !== 1 ? 1 / res : 1;

    const defs = new Defs();
    const body: string[] = [];
    // 顶层节点的父级就是外面那层缩放（没有就是单位矩阵），滤镜换算坐标要用。
    const root = k === 1 ? IDENTITY : scaling(k);
    for (const node of doc.children) {
        writeNode(node, body, defs, root);
    }

    /*
     * 把用到的字体带上。
     *
     * 舞台上这张 SVG 是当图片解码的，用不到网页里注册的字体 —— 不带的话作者自己
     * 看到的舞台就已经是回退的字了。只带用到的那几个字形，见 io/fontEmbed。
     */
    const used = new Map<string, Set<string>>();
    collectText(doc.children, used);
    const faces: string[] = [];
    for (const [font, chars] of used) {
        const rule = faceRule(font, chars);
        if (rule) {
            faces.push(rule);
        }
    }
    if (faces.length) {
        defs.add(`<style>${faces.join('')}</style>`);
    }

    const content = docBounds(doc);
    const raw: Rect = content && content.width > 0 && content.height > 0
        ? content
        : {x: doc.rotationCentre.x - 1, y: doc.rotationCentre.y - 1, width: 2, height: 2};

    const box: Rect = k === 1 ? raw : {
        x: raw.x * k, y: raw.y * k, width: raw.width * k, height: raw.height * k
    };
    const inner = k === 1
        ? body.join('')
        : `<g transform="scale(${num(k)})">${body.join('')}</g>`;

    /*
     * 根上标一句这张造型用到了哪样要和舞台合成的东西：非 normal 的混合（blend）、开着的背景
     * 模糊（backdrop）。舞台看这一个属性就知道要不要把造型拆开和后面的东西合成，不用扫整棵
     * DOM；都没用到就不写，普通的造型和以前逐字节一样。读的时候不认它（见 svgIn），它只是
     * 从各个元素推出来的。
     */
    const composite = [defs.blend ? 'blend' : '', defs.backdrop ? 'backdrop' : '']
        .filter(Boolean).join(' ');
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" ' +
        'xmlns:xlink="http://www.w3.org/1999/xlink" version="1.1" ' +
        `width="${num(box.width)}" height="${num(box.height)}" ` +
        `viewBox="${num(box.x)} ${num(box.y)} ${num(box.width)} ${num(box.height)}"${
            composite ? ` data-p2-composite="${composite}"` : ''}>` +
        `${defs.markup}${inner}</svg>`;

    return {
        svg,
        rotationCentre: vec(doc.rotationCentre.x * k, doc.rotationCentre.y * k),
        width: box.width,
        height: box.height
    };
};
