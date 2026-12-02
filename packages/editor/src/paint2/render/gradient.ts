import {ColourStop, GradientFill} from '../model/doc';
import {Rect, Vec} from '../model/geom';

/**
 * 四种渐变怎么变成 canvas 认识的东西。
 *
 * 线性和径向 canvas 原生就有；角度（圆锥）在 Chrome 里有 createConicGradient，
 * 菱形谁都没有。这一层把四种统一成「一个 fillStyle」，于是填充、描边、文字、
 * 混合模式那几处调用方一个分支都不用加 —— 凡是能用纯色的地方都能用渐变。
 *
 * 色标的「力度」（ColourStop.bias）也在这里摊开：canvas 的色标只会线性插值，
 * 所以把一段拆成十几个算好的中间色标喂进去，画出来就是偏过的混色。
 */

/* 颜色 -------------------------------------------------------------------- */

interface RGBA {r: number; g: number; b: number; a: number}

const clamp01 = (n: number): number => Math.min(1, Math.max(0, n));

const parseRGBA = (colour: string): RGBA => {
    const hex = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(colour.trim());
    if (hex) {
        const h = hex[1];
        const wide = h.length <= 4 ? h.split('').map(c => c + c).join('') : h;
        return {
            r: parseInt(wide.slice(0, 2), 16),
            g: parseInt(wide.slice(2, 4), 16),
            b: parseInt(wide.slice(4, 6), 16),
            a: wide.length === 8 ? parseInt(wide.slice(6, 8), 16) / 255 : 1
        };
    }
    const rgb = /^rgba?\(([^)]+)\)$/i.exec(colour.trim());
    if (rgb) {
        const parts = rgb[1].split(',').map(s => Number(s.trim()));
        return {
            r: parts[0] || 0,
            g: parts[1] || 0,
            b: parts[2] || 0,
            a: parts.length > 3 && Number.isFinite(parts[3]) ? parts[3] : 1
        };
    }
    // 认不出来的（具名颜色之类）当不透明黑，至少不会把整块画没。
    return {r: 0, g: 0, b: 0, a: 1};
};

/** Fold an opacity into a colour string. */
export const withAlpha = (colour: string, alpha: number): string => {
    if (alpha >= 1) {
        return colour;
    }
    if (alpha <= 0) {
        return 'rgba(0,0,0,0)';
    }
    const c = parseRGBA(colour);
    return `rgba(${Math.round(c.r)},${Math.round(c.g)},${Math.round(c.b)},${c.a * alpha})`;
};

/*
 * 两色之间按 sRGB 直接插值。
 *
 * 和 canvas 自己在两个色标之间做的事一模一样 —— 换成线性光或者 Lab 插值会更
 * 好看，但那样「力度」拆出来的中间色标和它左右两段的原生插值就对不上，接缝处
 * 会出现一道色差。
 */
const mixColour = (a: string, b: string, t: number): string => {
    const x = parseRGBA(a);
    const y = parseRGBA(b);
    const at = (p: number, q: number): number => p + ((q - p) * t);
    return `rgba(${Math.round(at(x.r, y.r))},${Math.round(at(x.g, y.g))},${
        Math.round(at(x.b, y.b))},${Number(at(x.a, y.a).toFixed(4))})`;
};

/* 色标 -------------------------------------------------------------------- */

/** 一段被力度偏过的混色拆成几个中间色标。多了没用，少了看得出折线。 */
const SPAN_SAMPLES = 12;

/** 力度离 0.5 不到这么多就当没偏，省掉一段的中间色标。 */
const BIAS_SLACK = 0.005;

/**
 * 把带力度的色标表摊成 canvas 能直接吃的普通色标表。
 *
 * 力度 b 的意思是「50% 的混色落在这一段的 b 处」，也就是要一条过 (b, 0.5) 的
 * 曲线；取 u^k、k = ln0.5 / ln b 是 Photoshop / Figma / SVG 的中点都在用的那条，
 * 单调、两端固定、b = 0.5 时正好退化成线性。
 */
export const expandStops = (stops: ColourStop[]): ColourStop[] => {
    const sorted = [...stops]
        .map(s => ({...s, at: clamp01(s.at)}))
        .sort((a, b) => a.at - b.at);
    const out: ColourStop[] = [];
    for (let i = 0; i < sorted.length; i++) {
        const here = sorted[i];
        out.push({at: here.at, colour: here.colour});
        const next = sorted[i + 1];
        const bias = here.bias;
        if (!next || bias === undefined || Math.abs(bias - 0.5) <= BIAS_SLACK) {
            continue;
        }
        const span = next.at - here.at;
        if (span <= 1e-6) {
            continue;
        }
        const b = Math.min(0.98, Math.max(0.02, bias));
        const k = Math.log(0.5) / Math.log(b);
        for (let j = 1; j < SPAN_SAMPLES; j++) {
            const u = j / SPAN_SAMPLES;
            out.push({
                at: here.at + (span * u),
                colour: mixColour(here.colour, next.colour, Math.pow(u, k))
            });
        }
    }
    return out;
};

/** 某个位置上的颜色，色标表已经摊开过。 */
export const stopColourAt = (stops: ColourStop[], t: number): string => {
    if (stops.length === 0) {
        return 'rgba(0,0,0,0)';
    }
    if (t <= stops[0].at) {
        return stops[0].colour;
    }
    const last = stops[stops.length - 1];
    if (t >= last.at) {
        return last.colour;
    }
    for (let i = 0; i < stops.length - 1; i++) {
        const a = stops[i];
        const b = stops[i + 1];
        if (t >= a.at && t <= b.at) {
            const span = b.at - a.at;
            return span <= 1e-9 ? b.colour : mixColour(a.colour, b.colour, (t - a.at) / span);
        }
    }
    return last.colour;
};

/* 烘成一张位图 ------------------------------------------------------------- */

/** 烘出来的那张图最长边不超过这么多像素。 */
const BAKE_MAX = 1024;

/** 盒子小的时候也别烘得太糙，但放大倍数封顶，免得一个 2 单位的形状烘出 1024 见方。 */
const BAKE_MAX_SCALE = 16;

interface Baked {key: string; canvas: HTMLCanvasElement}

/*
 * 烘好的图按「这一层填充对象」缓存。
 *
 * 文档是不可变的：没动过的填充每一帧都是同一个对象，于是缓存命中率接近 100%，
 * 而改过的那一层会连同它的节点一起换成新对象，旧的自然被回收 —— 不需要任何失
 * 效逻辑。
 */
const bakeCache = new WeakMap<GradientFill, Baked>();

const rotate = (v: Vec, angle: number): Vec => ({
    x: (v.x * Math.cos(angle)) - (v.y * Math.sin(angle)),
    y: (v.x * Math.sin(angle)) + (v.y * Math.cos(angle))
});

/**
 * 菱形渐变，画成四个带线性渐变的扇区。
 *
 * 等色线是 |x/rx| + |y/ry| = t 的一圈菱形。关键是这个式子**在每个象限里都是
 * 线性的**，于是一个象限就是一条线性渐变，四个象限拼起来就是精确解 —— 没有分
 * 层，没有色带，跟缩放多少无关。
 *
 * 另外两条路都试过：一圈一圈画同心菱形要几百次填充才看不出色带，而且放大之后
 * 边界是阶梯；逐像素写 ImageData 在一个一千见方的造型上是每次重画一百万次 JS
 * 循环（实测几十毫秒，拖把手时直接掉到十几帧）。这一条是三者里唯一又快又准的。
 */
const paintDiamond = (
    ctx: CanvasRenderingContext2D, centre: Vec, rx: number, ry: number,
    angle: number, stops: ColourStop[], reach: number
): void => {
    /*
     * 相邻两个扇区各自往外多铺一点点。
     *
     * 两块填充共一条边的话，抗锯齿会在边上留一条半透明的发丝线。边上两边算出
     * 来的颜色本来就一样，多铺的那一点看不出来。
     */
    const pad = 0.02;
    for (const sx of [1, -1]) {
        for (const sy of [1, -1]) {
            const g = rotate({x: sx / rx, y: sy / ry}, angle);
            const len2 = (g.x * g.x) + (g.y * g.y);
            if (len2 <= 0) {
                continue;
            }
            // t(p) = g·(p - c)，而线性渐变的参数是 ((p-A)·(B-A))/|B-A|²；
            // 取 A = c、B - A = g/|g|² 两者就恒等。
            const bx = centre.x + (g.x / len2);
            const by = centre.y + (g.y / len2);
            const grad = ctx.createLinearGradient(centre.x, centre.y, bx, by);
            for (const stop of stops) {
                grad.addColorStop(clamp01(stop.at), stop.colour);
            }
            const d1 = rotate({x: sx, y: 0}, angle - (sx * sy * pad));
            const d2 = rotate({x: 0, y: sy}, angle + (sx * sy * pad));
            ctx.fillStyle = grad;
            ctx.beginPath();
            ctx.moveTo(centre.x, centre.y);
            ctx.lineTo(centre.x + (d1.x * reach), centre.y + (d1.y * reach));
            ctx.lineTo(
                centre.x + ((d1.x + d2.x) * reach),
                centre.y + ((d1.y + d2.y) * reach)
            );
            ctx.lineTo(centre.x + (d2.x * reach), centre.y + (d2.y * reach));
            ctx.closePath();
            ctx.fill();
        }
    }
};

/** 没有 createConicGradient 时的角度渐变：一圈薄扇形。 */
const FAN_WEDGES = 720;

const paintFan = (
    ctx: CanvasRenderingContext2D, centre: Vec, stops: ColourStop[], reach: number
): void => {
    const step = (Math.PI * 2) / FAN_WEDGES;
    for (let i = 0; i < FAN_WEDGES; i++) {
        const from = i * step;
        ctx.fillStyle = stopColourAt(stops, (i + 0.5) / FAN_WEDGES);
        ctx.beginPath();
        ctx.moveTo(centre.x, centre.y);
        // 多画半格，扇形之间就不会留下抗锯齿的缝。
        ctx.arc(centre.x, centre.y, reach, from, from + (step * 1.5));
        ctx.closePath();
        ctx.fill();
    }
};

/**
 * 把一层角度 / 菱形渐变烘成一张覆盖整个包围盒的位图。
 *
 * 烘成位图而不是当场画，是为了让它和别的填充一样只是一个 fillStyle：描边用渐变、
 * 文字用渐变、混合模式、多层填充全都不用再分一次叉。分辨率封在 1024，一条渐变
 * 本来就是平滑的，放大上去看不出来。
 *
 * 导出 SVG 时也用这张图（SVG 1.1 没有这两种渐变），所以它是公开的。
 */
export const bakeGradient = (
    fill: GradientFill, box: Rect, alpha: number, max = BAKE_MAX
): HTMLCanvasElement | null => {
    if (fill.kind !== 'angular' && fill.kind !== 'diamond') {
        return null;
    }
    const w = Math.max(Math.abs(box.width), 1e-6);
    const h = Math.max(Math.abs(box.height), 1e-6);
    const scale = Math.min(max / Math.max(w, h), BAKE_MAX_SCALE);
    const W = Math.min(max, Math.max(2, Math.round(w * scale)));
    const H = Math.min(max, Math.max(2, Math.round(h * scale)));
    const key = `${fill.kind}|${W}x${H}|${alpha}`;
    const cached = bakeCache.get(fill);
    if (cached && cached.key === key) {
        return cached.canvas;
    }

    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return null;
    }
    const stops = expandStops(fill.stops)
        .map(s => ({...s, colour: withAlpha(s.colour, alpha)}));
    if (stops.length === 0) {
        return null;
    }

    // 烘图里的坐标 = 包围盒的 0..1 乘以画布边长，于是圆心半径都是直接乘。
    const centre = {x: fill.centre.x * W, y: fill.centre.y * H};
    const rx = Math.max(Math.abs(fill.radius.x) * W, 1e-3);
    const ry = Math.max(Math.abs(fill.radius.y) * H, 1e-3);
    const angle = fill.angle ?? 0;
    // 四个角都要盖住，不然形状边上会露出没画过的透明。
    const reach = (Math.hypot(W, H) + Math.hypot(centre.x, centre.y)) * 2;

    if (fill.kind === 'diamond') {
        paintDiamond(ctx, centre, rx, ry, angle, stops, reach);
        const baked = {key, canvas};
        bakeCache.set(fill, baked);
        return canvas;
    }

    ctx.save();
    ctx.translate(centre.x, centre.y);
    ctx.rotate(angle);
    // 两个半径不一样时，那一圈色被拉成椭圆 —— 和 Figma 的角度渐变一致。
    ctx.scale(1, ry / rx);
    const conic = (ctx as CanvasRenderingContext2D & {
        createConicGradient?: (start: number, x: number, y: number) => CanvasGradient;
    }).createConicGradient;
    if (typeof conic === 'function') {
        const grad = conic.call(ctx, 0, 0, 0);
        for (const stop of stops) {
            grad.addColorStop(clamp01(stop.at), stop.colour);
        }
        ctx.fillStyle = grad;
        ctx.fillRect(-reach, -reach, reach * 2, reach * 2);
    } else {
        // 老浏览器没有圆锥渐变：拿一圈薄扇形拼，半度一片看不出边。
        paintFan(ctx, {x: 0, y: 0}, stops, reach);
    }
    ctx.restore();

    const baked = {key, canvas};
    bakeCache.set(fill, baked);
    return canvas;
};

/* 对外：一层渐变的 fillStyle ------------------------------------------------ */

/**
 * 一层渐变在 `box` 里的 canvas 样式。
 *
 * 径向的椭圆和旋转不在这里 —— canvas 的径向渐变只有一个半径，椭圆是「画一个正圆
 * 再套一个变换」，那个变换由 gradientSquash 交给调用方（它得连着裁剪一起套）。
 */
export const gradientStyle = (
    ctx: CanvasRenderingContext2D, fill: GradientFill, box: Rect, alpha: number
): CanvasGradient | CanvasPattern | null => {
    const stops = expandStops(fill.stops);
    if (stops.length === 0) {
        return null;
    }

    if (fill.kind === 'angular' || fill.kind === 'diamond') {
        const baked = bakeGradient(fill, box, alpha);
        if (!baked) {
            return null;
        }
        const pattern = ctx.createPattern(baked, 'no-repeat');
        if (!pattern) {
            return null;
        }
        pattern.setTransform(new DOMMatrix([
            box.width / baked.width, 0, 0, box.height / baked.height, box.x, box.y
        ]));
        return pattern;
    }

    const inBox = (p: Vec): Vec => ({
        x: box.x + (p.x * box.width),
        y: box.y + (p.y * box.height)
    });

    if (fill.kind === 'linear') {
        const from = inBox(fill.from);
        const to = inBox(fill.to);
        const gradient = ctx.createLinearGradient(from.x, from.y, to.x, to.y);
        for (const stop of stops) {
            gradient.addColorStop(clamp01(stop.at), withAlpha(stop.colour, alpha));
        }
        return gradient;
    }

    const centre = inBox(fill.centre);
    const rx = Math.abs(fill.radius.x * box.width);
    const ry = Math.abs(fill.radius.y * box.height);
    const radius = Math.max(rx, ry, 1e-6);
    const gradient = ctx.createRadialGradient(
        centre.x, centre.y, 0, centre.x, centre.y, radius
    );
    for (const stop of stops) {
        gradient.addColorStop(clamp01(stop.at), withAlpha(stop.colour, alpha));
    }
    return gradient;
};

const strokeBakeCache = new WeakMap<GradientFill, Baked>();

/**
 * 描边用的椭圆径向渐变：烘成一张图案。
 *
 * 填充的椭圆是「裁到形状里，再套一个压扁的变换铺一个大矩形」；描边没有这条路 ——
 * canvas 里变换会连线宽一起压扁，而渐变对象自己不能带变换（只有图案能）。所以这里
 * 把压扁好的渐变烘成位图当 strokeStyle。直线上的径向渐变一定走这里：直线的包围盒
 * 只有描边那么高，两个半径差得很远。
 *
 * `reach` 是描边可能伸出包围盒多远：图案 no-repeat，盖不到的地方是透明的。
 */
export const squashedStrokeStyle = (
    ctx: CanvasRenderingContext2D, fill: GradientFill, box: Rect, alpha: number, reach: number
): CanvasPattern | null => {
    const squash = gradientSquash(fill, box);
    if (!squash || fill.kind !== 'radial') {
        return null;
    }
    const area = {
        x: box.x - reach, y: box.y - reach,
        width: box.width + (reach * 2), height: box.height + (reach * 2)
    };
    const scale = Math.min(BAKE_MAX / Math.max(area.width, area.height), BAKE_MAX_SCALE);
    const W = Math.min(BAKE_MAX, Math.max(2, Math.round(area.width * scale)));
    const H = Math.min(BAKE_MAX, Math.max(2, Math.round(area.height * scale)));
    const key = [W, H, alpha, box.x, box.y, box.width, box.height, reach].join('|');
    let baked = strokeBakeCache.get(fill);
    if (!baked || baked.key !== key) {
        const canvas = document.createElement('canvas');
        canvas.width = W;
        canvas.height = H;
        const off = canvas.getContext('2d');
        const stops = expandStops(fill.stops);
        if (!off || stops.length === 0) {
            return null;
        }
        // 烘图里直接用文档局部坐标画，和 render.ts 的 paintFills 是同一串变换。
        off.scale(W / area.width, H / area.height);
        off.translate(-area.x, -area.y);
        off.translate(squash.centre.x, squash.centre.y);
        off.rotate(squash.angle);
        off.scale(squash.scaleX, squash.scaleY);
        off.rotate(-squash.angle);
        off.translate(-squash.centre.x, -squash.centre.y);
        const radius = Math.max(
            Math.abs(fill.radius.x * box.width), Math.abs(fill.radius.y * box.height), 1e-6
        );
        const gradient = off.createRadialGradient(
            squash.centre.x, squash.centre.y, 0, squash.centre.x, squash.centre.y, radius
        );
        for (const stop of stops) {
            gradient.addColorStop(clamp01(stop.at), withAlpha(stop.colour, alpha));
        }
        off.fillStyle = gradient;
        // 压扁之后要盖住整张图，矩形得按最扁的那个方向放大回去。
        const far = (Math.hypot(area.width, area.height) * 2) /
            Math.max(Math.min(squash.scaleX, squash.scaleY), 1e-3);
        off.fillRect(squash.centre.x - far, squash.centre.y - far, far * 2, far * 2);
        baked = {key, canvas};
        strokeBakeCache.set(fill, baked);
    }
    const pattern = ctx.createPattern(baked.canvas, 'no-repeat');
    if (!pattern) {
        return null;
    }
    pattern.setTransform(new DOMMatrix([
        area.width / W, 0, 0, area.height / H, area.x, area.y
    ]));
    return pattern;
};

/**
 * 让径向渐变变成椭圆、并转起来的那个变换，已经是正圆又没转就是 null。
 *
 * 只对径向有意义：角度和菱形已经把这些烘进图里了。
 */
export const gradientSquash = (
    fill: GradientFill, box: Rect
): {centre: Vec; scaleX: number; scaleY: number; angle: number} | null => {
    if (fill.kind !== 'radial') {
        return null;
    }
    const rx = Math.abs(fill.radius.x * box.width);
    const ry = Math.abs(fill.radius.y * box.height);
    if (rx <= 0 || ry <= 0) {
        return null;
    }
    const round = Math.abs(rx - ry) < 1e-6;
    const angle = fill.angle ?? 0;
    // 正圆转多少都是它自己，别为了转一个圆多套一层变换。
    if (round) {
        return null;
    }
    const radius = Math.max(rx, ry);
    return {
        centre: {
            x: box.x + (fill.centre.x * box.width),
            y: box.y + (fill.centre.y * box.height)
        },
        scaleX: rx / radius,
        scaleY: ry / radius,
        angle
    };
};
