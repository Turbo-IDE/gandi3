import * as opentype from 'opentype.js';
import {Anchor, SubPath} from './path';
import {Vec, vec} from './geom';
import {TextNode, textFont} from './doc';
import {alphaOutline} from './blob';
import {
    PickedFace, ensureFont, fontSpec, inRange, isWebFont, localCovers, localFace, localFontList, textFamily,
    webFontFiles
} from './fonts';

/**
 * 文字的字形轮廓：**屏幕上画出来的是哪个字形，取回来的就是哪个**。
 *
 * 「转为轮廓」和「文字绕路径」以前只拿节点的主字体解析一份文件，一个字一个字去取。
 * 屏幕上的字却是浏览器排出来的，两边对不上的地方有三类：
 *
 *  1. **缺字回退**。主字体里没有的字（默认字体 Noto Sans 里没有中文），浏览器沿着
 *     font-family 那一串往后找，最后落到系统的中文字体上；而 opentype.js 只认一份
 *     文件，缺的字取到第 0 个字形 `.notdef` —— 一排方框。
 *  2. **挑错了那一份**。一个字族装着几个字重时，浏览器按字重挑；以前一律用排第一的
 *     那份（本机 MiSans 排第一的是 Bold），字重 400 的字转出来是粗体。可变字体还得
 *     把轴设到浏览器用的那个值上。
 *  3. **合成粗体 / 斜体**。要粗体可字体只有常规体时，浏览器（Skia）把字形往外描一圈
 *     假装粗体；要斜体没有斜体时把字形斜切 1/4。转出来的轮廓也得照做。
 *
 * 所以这里按字（字素簇）逐个决定它的来源，顺序和浏览器挑字一样：
 *
 *  - font-family 那一串里的网页字体（内置、上传的）—— 按 unicode-range 和 cmap 看
 *    它有没有这个字；
 *  - 串里写着的本机字体、以及串尾的通用字族 / 系统回退 —— 要本机字体的字节，只有
 *    用户授权过「读取本机字体」才拿得到（`localFontList`）。通用字族落到哪个系统字体
 *    浏览器不告诉我们，就拿 canvas 把这个字分别用整串字体和候选字体各画一遍，逐像素
 *    一样的那个就是；
 *  - 都不行（没授权、Firefox / Safari 没有这个接口、WOFF2 解不开、彩色 emoji）：
 *    **描字形** —— 让 canvas 用整串字体把这个字画到一张大图上，沿 50% 透明度的等值
 *    线取回轮廓（和矢量画笔同一套，见 blob.ts）。画质不如字体自带的曲线，但画的
 *    就是屏幕上的那个字，不会是方框；
 *  - 屏幕上本来就是方框（哪个字体都没有这个字）的，取不了，交给调用方拦下来。
 *
 * 每个字的横向位置也是浏览器量的（含字距、字偶距），不是 opentype 自己排的。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Cmd = any;

/** opentype 的 M/L/C/Q/Z 命令流 → paint2 的锚点子路径(字形轮廓,按闭合收)。 */
export const commandsToSubPaths = (commands: Cmd[]): SubPath[] => {
    const subs: SubPath[] = [];
    let cur: Anchor[] = [];
    let prev = vec(0, 0);
    // 字形轮廓一律是闭合的 —— opentype 的命令流不一定发 'Z',每段 contour 由下一
    // 个 'M'(或命令结束)收尾,统一按闭合收。
    const flush = (): void => {
        if (cur.length > 0) {
            subs.push({anchors: cur, closed: true});
        }
        cur = [];
    };
    for (const c of commands) {
        if (c.type === 'M') {
            flush();
            prev = vec(c.x, c.y);
            cur = [{at: prev, in: vec(0, 0), out: vec(0, 0), join: 'sharp'}];
        } else if (c.type === 'L') {
            prev = vec(c.x, c.y);
            cur.push({at: prev, in: vec(0, 0), out: vec(0, 0), join: 'sharp'});
        } else if (c.type === 'C') {
            const last = cur[cur.length - 1];
            if (last) {
                last.out = vec(c.x1 - prev.x, c.y1 - prev.y);
            }
            cur.push({at: vec(c.x, c.y), in: vec(c.x2 - c.x, c.y2 - c.y), out: vec(0, 0), join: 'smooth'});
            prev = vec(c.x, c.y);
        } else if (c.type === 'Q') {
            // 二次贝塞尔 → 三次:两个控制点各取 prev/end 到二次控制点的 2/3 处。
            const last = cur[cur.length - 1];
            const c1 = vec(prev.x + (2 / 3) * (c.x1 - prev.x), prev.y + (2 / 3) * (c.y1 - prev.y));
            const c2 = vec(c.x + (2 / 3) * (c.x1 - c.x), c.y + (2 / 3) * (c.y1 - c.y));
            if (last) {
                last.out = vec(c1.x - prev.x, c1.y - prev.y);
            }
            cur.push({at: vec(c.x, c.y), in: vec(c2.x - c.x, c2.y - c.y), out: vec(0, 0), join: 'smooth'});
            prev = vec(c.x, c.y);
        } else if (c.type === 'Z') {
            flush();
        }
    }
    flush();
    // 首尾重合的收尾点（opentype 闭合时常再发一次起点）去掉，不然那里多一个零长的段。
    for (const sub of subs) {
        const a = sub.anchors;
        if (a.length > 2) {
            const first = a[0];
            const last = a[a.length - 1];
            if (Math.abs(first.at.x - last.at.x) < 1e-9 && Math.abs(first.at.y - last.at.y) < 1e-9) {
                first.in = last.in;
                a.pop();
            }
        }
    }
    return subs;
};

/* 字体字串 ------------------------------------------------------------------ */

const GENERIC = new Set([
    'serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'emoji', 'math', 'fangsong',
    'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', '-apple-system', 'blinkmacsystemfont'
]);

/** CSS 的 font-family 值拆成一个个字族名（去引号、去转义）。 */
export const splitFamilies = (css: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let quote = '';
    let escaped = false;
    for (const ch of css) {
        if (escaped) {
            cur += ch;
            escaped = false;
        } else if (ch === '\\') {
            escaped = true;
        } else if (quote) {
            if (ch === quote) {
                quote = '';
            } else {
                cur += ch;
            }
        } else if (ch === '"' || ch === '\'') {
            quote = ch;
        } else if (ch === ',') {
            out.push(cur.trim().replace(/\s+/g, ' '));
            cur = '';
        } else {
            cur += ch;
        }
    }
    out.push(cur.trim().replace(/\s+/g, ' '));
    return out.filter(Boolean);
};

/** 字素簇：「一个字」在用户眼里的单位（emoji 的 ZWJ 序列、带变体选择符的字都是一个）。 */
const clustersOf = (line: string): Array<{text: string; start: number}> => {
    const Seg = (Intl as unknown as {Segmenter?: new (l?: string, o?: {granularity: string}) => {
        segment: (s: string) => Iterable<{segment: string; index: number}>;
    }}).Segmenter;
    if (Seg) {
        return [...new Seg(undefined, {granularity: 'grapheme'}).segment(line)]
            .map(s => ({text: s.segment, start: s.index}));
    }
    const out: Array<{text: string; start: number}> = [];
    let at = 0;
    for (const ch of line) {
        out.push({text: ch, start: at});
        at += ch.length;
    }
    return out;
};

/* 解析与选字 ---------------------------------------------------------------- */

const parsedFonts = new Map<string, opentype.Font | null>();

const parseFont = (key: string, buf: ArrayBuffer): opentype.Font | null => {
    if (parsedFonts.has(key)) {
        return parsedFonts.get(key) ?? null;
    }
    let font: opentype.Font | null = null;
    try {
        // lowMemory：字形用到才解，几十兆的中文字体也只是读个目录。
        font = opentype.parse(buf, {lowMemory: true});
    } catch {
        // WOFF2、坏文件：当解析不了，那几个字去描字形。
        font = null;
    }
    parsedFonts.set(key, font);
    return font;
};

/** 一个字最终从哪来。 */
interface Face {
    font: opentype.Font;
    /** 可变字体的轴，整套写全；null 用默认。 */
    coords: Record<string, number> | null;
    /** 浏览器要不要给它合成粗体、斜体。 */
    bold: boolean;
    italic: boolean;
}

type Source = {kind: 'font'; face: Face; glyph: opentype.Glyph} | {kind: 'trace'};

interface FvarAxisLike {
    tag: string;
    minValue: number;
    defaultValue: number;
    maxValue: number;
}

const axesOf = (font: opentype.Font): FvarAxisLike[] =>
    ((font.tables as unknown as {fvar?: {axes: FvarAxisLike[]}}).fvar?.axes ?? []);

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** 整套轴：默认值打底，再盖上要设的那几个（夹在轴的范围里）。 */
const fullCoords = (font: opentype.Font, set: Record<string, number>): Record<string, number> | null => {
    const axes = axesOf(font);
    if (axes.length === 0) {
        return null;
    }
    const out: Record<string, number> = {};
    for (const axis of axes) {
        const want = set[axis.tag];
        out[axis.tag] = want === undefined ? axis.defaultValue : clamp(want, axis.minValue, axis.maxValue);
    }
    return out;
};

/** 彩色字形（COLR / 位图 / SVG emoji）：屏幕上画的是彩色那层，字体里的单色轮廓不是它。 */
const isColourFont = (font: opentype.Font): boolean => {
    const t = font.tables as unknown as Record<string, unknown>;
    return Boolean(t.colr || t.CBDT || t.cbdt || t.sbix || t.svg);
};

/** 去掉变体选择符之后只剩一个码位的簇，取它在这份字体里的字形；没有就是 null。 */
const glyphIn = (font: opentype.Font, cluster: string): opentype.Glyph | null => {
    const codes = [...cluster].filter(ch => !/[︀-️]/.test(ch));
    if (codes.length !== 1) {
        return null;
    }
    try {
        const index = font.charToGlyphIndex(codes[0]);
        if (!index) {
            return null;
        }
        return font.glyphs.get(index);
    } catch {
        return null;
    }
};

/** 这个簇浏览器能不能用字体轮廓复现：多码位的（ZWJ 序列、组合附加符）一律描字形。 */
const singleCode = (cluster: string): number | null => {
    const codes = [...cluster].filter(ch => !/[︀-️]/.test(ch));
    return codes.length === 1 ? codes[0].codePointAt(0) ?? null : null;
};

/* 认出系统回退到了哪个字体 ----------------------------------------------------- */

/**
 * 常见的回退字体，先试它们：通用字族和系统回退十有八九落在这几个上，逐个试遍本机
 * 几百个字族太慢。
 */
const LIKELY = [
    'Microsoft YaHei', 'Microsoft YaHei UI', 'DengXian', 'SimSun', 'NSimSun', 'SimHei',
    'Microsoft JhengHei', 'Microsoft JhengHei UI', 'MingLiU', 'PMingLiU', 'Yu Gothic', 'Yu Gothic UI',
    'Meiryo', 'Meiryo UI', 'MS Gothic', 'MS PGothic', 'Malgun Gothic', 'Segoe UI Emoji',
    'Segoe UI Symbol', 'Segoe UI', 'Segoe UI Historic', 'Arial', 'Times New Roman', 'Nirmala UI',
    'Leelawadee UI', 'Ebrima', 'Gadugi', 'Cambria Math', 'PingFang SC', 'PingFang TC', 'Hiragino Sans GB',
    'Hiragino Sans', 'Hiragino Kaku Gothic ProN', 'Apple SD Gothic Neo', 'Apple Color Emoji',
    'Helvetica', 'Helvetica Neue', 'Noto Sans CJK SC', 'Noto Sans CJK JP', 'Noto Sans SC',
    'Source Han Sans SC', 'WenQuanYi Micro Hei', 'Noto Color Emoji', 'DejaVu Sans', 'Noto Sans'
];

const DETECT_PX = 48;

let probeCtx: CanvasRenderingContext2D | null = null;

const probe = (): CanvasRenderingContext2D | null => {
    if (!probeCtx) {
        const canvas = document.createElement('canvas');
        canvas.width = DETECT_PX * 4;
        canvas.height = DETECT_PX * 2;
        probeCtx = canvas.getContext('2d', {willReadFrequently: true});
    }
    return probeCtx;
};

/** 用这句 font 画这个簇，拿回像素（比对用）。 */
const pixelsOf = (font: string, text: string): Uint8ClampedArray | null => {
    const ctx = probe();
    if (!ctx) {
        return null;
    }
    const {width, height} = ctx.canvas;
    ctx.clearRect(0, 0, width, height);
    ctx.font = font;
    ctx.fillStyle = '#000';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillText(text, DETECT_PX / 2, DETECT_PX * 1.4);
    return ctx.getImageData(0, 0, width, height).data;
};

const same = (a: Uint8ClampedArray | null, b: Uint8ClampedArray | null): boolean => {
    if (!a || !b || a.length !== b.length) {
        return false;
    }
    for (let i = 0; i < a.length; i++) {
        if (a[i] !== b[i]) {
            return false;
        }
    }
    return true;
};

const quoteFamily = (name: string): string => `"${name.replace(/[\\"]/g, '\\$&')}"`;

/* 一个节点的选字器 -------------------------------------------------------------- */

interface Style {
    weight: number;
    italic: boolean;
    size: number;
    /** 整串 font-family（和画布上一模一样）。 */
    stack: string;
    families: string[];
}

/** 浏览器给网页字体合成粗体的门槛：要 600 以上、字体自己（注册时没写字重 = 400）不到 600。 */
const BOLD_THRESHOLD = 600;

/**
 * 为一个文字节点逐字决定来源。同一个字只问一次。
 */
class Resolver {
    private readonly style: Style;

    private readonly cache = new Map<string, Promise<Source | null>>();

    /** 上一个认出来的系统回退字族：同一段里的中文多半都落在同一个上，先试它。 */
    private lastFallback = '';

    constructor (style: Style) {
        this.style = style;
    }

    resolve (cluster: string): Promise<Source | null> {
        const had = this.cache.get(cluster);
        if (had) {
            return had;
        }
        const job = this.find(cluster).then((src): Source | null => {
            if (!src || src.kind !== 'font') {
                return src;
            }
            const check = fontSubPaths(src.face, src.glyph, CHECK_PX);
            return check && looksRight(cluster, check, this.style) ? src : {kind: 'trace'};
        });
        this.cache.set(cluster, job);
        return job;
    }

    private webFace (font: opentype.Font): Face {
        const {weight, italic, size} = this.style;
        return {
            font,
            // 注册时没写字重：浏览器把可变字体的字重轴夹在 400；光学尺寸跟字号走。
            coords: fullCoords(font, {wght: 400, opsz: size, wdth: 100}),
            bold: weight >= BOLD_THRESHOLD,
            italic
        };
    }

    /**
     * 本机字体要不要合成：要的字重比挑到的那份重 200 及以上（实测宋体 600 就加粗了、
     * 500 不加），或者要斜体而它不是斜体。
     *
     * 本机字体合成粗体不一定走 Skia：宋体走的是 DirectWrite 的模拟（只往右、往上胖，
     * 字宽也变），SimSun-ExtG 走的却是 Skia 那套（两边各胖 1/64 em）。猜不准哪种，
     * 这种情况一律描字形 —— 描出来的就是屏幕上那个。
     */
    private localNeedsSynthesis (picked: PickedFace): boolean {
        const {weight, italic} = this.style;
        return weight - picked.weight >= 200 || (italic && !picked.italic);
    }

    private localFaceOf (picked: PickedFace, font: opentype.Font): Face {
        return {
            font,
            coords: picked.coords ? fullCoords(font, picked.coords) : null,
            bold: false,
            italic: false
        };
    }

    private async fromLocal (family: string, cluster: string): Promise<Source | null | 'absent'> {
        const picked = await localFace(family, this.style.weight, this.style.italic);
        if (!picked) {
            return 'absent';
        }
        const font = parseFont(picked.key, picked.buf);
        if (!font) {
            return {kind: 'trace'};
        }
        const glyph = glyphIn(font, cluster);
        if (!glyph) {
            return null;
        }
        if (isColourFont(font) || this.localNeedsSynthesis(picked)) {
            return {kind: 'trace'};
        }
        return {kind: 'font', face: this.localFaceOf(picked, font), glyph};
    }

    private async find (cluster: string): Promise<Source | null> {
        const code = singleCode(cluster);
        if (code === null) {
            return {kind: 'trace'};
        }
        const list = await localFontList();
        const localNames = list ? new Set(list.map(f => f.family.toLowerCase())) : null;
        for (const family of this.style.families) {
            if (GENERIC.has(family.toLowerCase())) {
                break;
            }
            if (isWebFont(family)) {
                // eslint-disable-next-line no-await-in-loop
                const files = await webFontFiles(family);
                if (!files) {
                    return {kind: 'trace'};
                }
                for (const file of files) {
                    if (!inRange(file.range, code)) {
                        continue;
                    }
                    const font = parseFont(file.key, file.buf);
                    if (!font) {
                        // 浏览器用得了、我们解不开（WOFF2）：它有没有这个字都不知道，只能描。
                        return {kind: 'trace'};
                    }
                    const glyph = glyphIn(font, cluster);
                    if (glyph) {
                        return isColourFont(font) ? {kind: 'trace'} : {kind: 'font', face: this.webFace(font), glyph};
                    }
                }
                continue;
            }
            // 写着名字的本机字体。不知道本机有没有（没授权）就只能描。
            if (!localNames) {
                return {kind: 'trace'};
            }
            if (!localNames.has(family.toLowerCase())) {
                continue;
            }
            // eslint-disable-next-line no-await-in-loop
            const hit = await this.fromLocal(family, cluster);
            if (hit === 'absent') {
                continue;
            }
            if (hit) {
                return hit;
            }
        }
        // 通用字族 / 系统回退。
        if (!list) {
            return {kind: 'trace'};
        }
        return this.detect(cluster, list.map(f => f.family));
    }

    /** 逐像素比对，认出浏览器回退到了哪个本机字族，再从那份字体取轮廓。 */
    private async detect (cluster: string, allFamilies: string[]): Promise<Source | null> {
        const {weight, italic, stack} = this.style;
        const head = `${italic ? 'italic ' : ''}${weight} ${DETECT_PX}px `;
        const want = pixelsOf(head + stack, cluster);
        const installed = new Set(allFamilies.map(f => f.toLowerCase()));
        const seen = new Set<string>();
        const order: string[] = [];
        const add = (name: string): void => {
            const low = name.toLowerCase();
            if (installed.has(low) && !seen.has(low)) {
                seen.add(low);
                order.push(name);
            }
        };
        if (this.lastFallback) {
            add(this.lastFallback);
        }
        this.style.families.filter(f => !GENERIC.has(f.toLowerCase())).forEach(add);
        LIKELY.forEach(add);
        allFamilies.forEach(add);
        const code = singleCode(cluster) ?? 0;
        for (const family of order) {
            if (!same(want, pixelsOf(head + quoteFamily(family), cluster))) {
                continue;
            }
            /*
             * 像素一样也可能是「这个字族也没有、同样回退过去了」—— 缺这个字的字族画出来
             * 全都一样（实测「你」能和本机一百五十多个西文字族逐像素相同）。先只读 cmap
             * 问它有没有这个字，有才整份读来解析。
             */
            // eslint-disable-next-line no-await-in-loop
            if (!await localCovers(family, weight, italic, code)) {
                continue;
            }
            // eslint-disable-next-line no-await-in-loop
            const hit = await this.fromLocal(family, cluster);
            if (hit && hit !== 'absent') {
                this.lastFallback = family;
                return hit;
            }
        }
        return {kind: 'trace'};
    }
}

/* 描字形 -------------------------------------------------------------------- */

/** 描字形时一个 em 画多大：够大，等值线取出来的曲线才顺。 */
const TRACE_EM = 256;

let traceCtx: CanvasRenderingContext2D | null = null;

/** 环绕数：点 p 在折线圈 loop 里绕了几圈（非零规则）。 */
const windingOf = (loop: Vec[], p: Vec): number => {
    let wn = 0;
    for (let i = 0; i < loop.length; i++) {
        const a = loop[i];
        const b = loop[(i + 1) % loop.length];
        const cross = ((b.x - a.x) * (p.y - a.y)) - ((p.x - a.x) * (b.y - a.y));
        if (a.y <= p.y) {
            if (b.y > p.y && cross > 0) {
                wn++;
            }
        } else if (b.y <= p.y && cross < 0) {
            wn--;
        }
    }
    return wn;
};

const signedArea = (pts: Vec[]): number => {
    let sum = 0;
    for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        sum += (a.x * b.y) - (b.x * a.y);
    }
    return sum / 2;
};

const reversed = (sub: SubPath): SubPath => ({
    closed: sub.closed,
    anchors: [...sub.anchors].reverse().map(a => ({...a, in: a.out, out: a.in}))
});

/**
 * 等值线给的圈绕向不定，而文字转出来的路径按非零规则填：洞得和套着它的那圈反着绕。
 * 按嵌套层数定方向 —— 偶数层（外圈）一个方向，奇数层（洞）反过来。
 */
const orientForNonzero = (subs: SubPath[]): SubPath[] => {
    const polys = subs.map(s => s.anchors.map(a => a.at));
    return subs.map((sub, i) => {
        const probePoint = polys[i][0];
        let depth = 0;
        polys.forEach((other, k) => {
            if (k !== i && windingOf(other, probePoint) !== 0) {
                depth++;
            }
        });
        const wantPositive = depth % 2 === 0;
        return (signedArea(polys[i]) > 0) === wantPositive ? sub : reversed(sub);
    });
};

interface Traced {
    subPaths: SubPath[];
    /** 屏幕上就是方框。 */
    tofu: boolean;
}

/**
 * 让 canvas 用整串字体把这个簇画大，沿等值线取回轮廓。原点在基线左端，单位是文档单位。
 */
const traceCluster = (cluster: string, style: Style): Traced => {
    if (!traceCtx) {
        traceCtx = document.createElement('canvas').getContext('2d', {willReadFrequently: true});
    }
    const ctx = traceCtx;
    if (!ctx) {
        return {subPaths: [], tofu: false};
    }
    const head = `${style.italic ? 'italic ' : ''}${style.weight} `;
    // 屏幕上是不是方框：和一个谁都没有的码位（第 16 平面私用区最后一个）画出来一样就是。
    const tofuRef = pixelsOf(`${head}${DETECT_PX}px ${style.stack}`, '\u{10FFFD}');
    if (same(pixelsOf(`${head}${DETECT_PX}px ${style.stack}`, cluster), tofuRef)) {
        return {subPaths: [], tofu: true};
    }
    const k = TRACE_EM / style.size;
    ctx.font = `${head}${TRACE_EM}px ${style.stack}`;
    const m = ctx.measureText(cluster);
    const pad = Math.ceil(TRACE_EM / 16) + 2;
    const left = Math.ceil(Math.max(0, m.actualBoundingBoxLeft));
    const up = Math.ceil(Math.max(0, m.actualBoundingBoxAscent));
    const w = Math.ceil(left + Math.max(m.actualBoundingBoxRight, m.width)) + (pad * 2);
    const h = Math.ceil(up + Math.max(0, m.actualBoundingBoxDescent)) + (pad * 2);
    if (!(w > 0 && h > 0) || w * h > 4096 * 4096) {
        return {subPaths: [], tofu: false};
    }
    ctx.canvas.width = w;
    ctx.canvas.height = h;
    ctx.font = `${head}${TRACE_EM}px ${style.stack}`;
    ctx.fillStyle = '#000';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    const ox = pad + left;
    const oy = pad + up;
    ctx.fillText(cluster, ox, oy);
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const alpha = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
        alpha[i] = rgba[(i * 4) + 3] / 255;
    }
    const toDoc = (p: Vec): Vec => vec((p.x - ox) / k, (p.y - oy) / k);
    return {subPaths: orientForNonzero(alphaOutline(alpha, w, h, toDoc, 0.5 / k)), tofu: false};
};

/* 合成粗体 / 斜体 ------------------------------------------------------------- */

/**
 * Skia 合成粗体加的那圈描边有多粗：字号 9 以下是 1/24 em，36 以上 1/32 em，中间线性。
 * （SkScalerContext 的 kStdFakeBoldInterpKeys / Values；实测 200px 的 Noto Sans 每边
 * 胖 3–4 像素，对得上 200/32/2。）
 */
const fakeBoldWidth = (size: number): number => {
    const t = clamp((size - 9) / (36 - 9), 0, 1);
    return size * ((1 / 24) + (t * ((1 / 32) - (1 / 24))));
};

const len = (v: Vec): number => Math.hypot(v.x, v.y);
const unit = (v: Vec): Vec => {
    const l = len(v);
    return l > 1e-12 ? vec(v.x / l, v.y / l) : vec(0, 0);
};

/**
 * 把一个字形往外胖 half：每个锚点沿外法线挪（拐角按尖角接，太尖的按斜角切，和 Skia
 * 的描边一样上限 4），手柄跟着平移。偏移量只有 1/64 em 上下，平移手柄的误差看不出来。
 */
const embolden = (subs: SubPath[], half: number): SubPath[] => {
    if (subs.length === 0 || !(half > 0)) {
        return subs;
    }
    // 哪边是实心：面积最大的那圈是外圈，照它的绕向定外法线；洞的绕向相反，自然往洞里胖。
    let biggest = 0;
    let sign = 1;
    for (const sub of subs) {
        const a = signedArea(sub.anchors.map(p => p.at));
        if (Math.abs(a) > biggest) {
            biggest = Math.abs(a);
            sign = a > 0 ? 1 : -1;
        }
    }
    const outward = (t: Vec): Vec => (sign > 0 ? vec(t.y, -t.x) : vec(-t.y, t.x));
    const nonzero = (v: Vec): boolean => len(v) > 1e-9;
    return subs.map(sub => {
        const a = sub.anchors;
        const n = a.length;
        const out: Anchor[] = [];
        a.forEach((cur, i) => {
            const prev = a[(i - 1 + n) % n];
            const next = a[(i + 1) % n];
            let tIn = nonzero(cur.in) ? vec(-cur.in.x, -cur.in.y)
                : vec(cur.at.x - (prev.at.x + prev.out.x), cur.at.y - (prev.at.y + prev.out.y));
            let tOut = nonzero(cur.out) ? cur.out
                : vec((next.at.x + next.in.x) - cur.at.x, (next.at.y + next.in.y) - cur.at.y);
            tIn = unit(tIn);
            tOut = unit(tOut);
            if (!nonzero(tIn)) {
                tIn = tOut;
            }
            if (!nonzero(tOut)) {
                tOut = tIn;
            }
            const n1 = outward(tIn);
            const n2 = outward(tOut);
            const sum = vec(n1.x + n2.x, n1.y + n2.y);
            const m = len(sum);
            const convex = (((tIn.x * tOut.y) - (tIn.y * tOut.x)) * sign) > 0;
            const ratio = m > 1e-9 ? 2 / m : Infinity;
            if (convex && ratio > 4) {
                // 斜角：拆成两个点。
                out.push({at: vec(cur.at.x + (n1.x * half), cur.at.y + (n1.y * half)), in: cur.in, out: vec(0, 0), join: 'sharp'});
                out.push({at: vec(cur.at.x + (n2.x * half), cur.at.y + (n2.y * half)), in: vec(0, 0), out: cur.out, join: 'sharp'});
                return;
            }
            const d = unit(sum);
            const reach = half * Math.min(ratio, 4);
            out.push({...cur, at: vec(cur.at.x + (d.x * reach), cur.at.y + (d.y * reach))});
        });
        return {anchors: out, closed: sub.closed};
    });
};

/** Skia 的合成斜体：按基线往右斜切 1/4（x' = x − y/4，y 向下）。 */
const oblique = (subs: SubPath[]): SubPath[] => {
    const skew = (v: Vec): Vec => vec(v.x - (v.y / 4), v.y);
    return subs.map(sub => ({
        closed: sub.closed,
        anchors: sub.anchors.map(a => ({...a, at: skew(a.at), in: skew(a.in), out: skew(a.out)}))
    }));
};

/** 一个字形在这个字号下的轮廓（原点在基线左端），合成的粗体斜体照做。取不出来是 null。 */
const fontSubPaths = (face: Face, glyph: opentype.Glyph, size: number): SubPath[] | null => {
    let subPaths: SubPath[];
    try {
        const options = face.coords ? {variation: face.coords} : {};
        const path = glyph.getPath(0, 0, size, options as opentype.RenderOptions, face.font);
        subPaths = commandsToSubPaths(path.commands as Cmd[]);
    } catch {
        return null;
    }
    if (face.bold) {
        subPaths = embolden(subPaths, fakeBoldWidth(size) / 2);
    }
    if (face.italic) {
        subPaths = oblique(subPaths);
    }
    return subPaths;
};

/** 核对用的字号：够大，屏幕渲染的微调（hinting）占比就小。 */
const CHECK_PX = 160;

let checkCtx: CanvasRenderingContext2D | null = null;

const toPath2D = (subPaths: SubPath[]): Path2D => {
    const p = new Path2D();
    for (const sub of subPaths) {
        const a = sub.anchors;
        if (a.length === 0) {
            continue;
        }
        p.moveTo(a[0].at.x, a[0].at.y);
        for (let i = 1; i <= a.length; i++) {
            if (i === a.length && !sub.closed) {
                break;
            }
            const prev = a[i - 1];
            const cur = a[i % a.length];
            p.bezierCurveTo(prev.at.x + prev.out.x, prev.at.y + prev.out.y,
                cur.at.x + cur.in.x, cur.at.y + cur.in.y, cur.at.x, cur.at.y);
        }
        p.closePath();
    }
    return p;
};

/**
 * 字体取出来的字形和浏览器画的是不是一回事：两边各画一遍比重合度。
 *
 * 防的是 opentype.js 自己算错 —— 实测 Bahnschrift（可变字体）细体的「F」，opentype
 * 给的是默认粗细的轮廓，别的字都对。这种字体内部的毛病挑字体时看不出来，只能画出来
 * 比；对不上的那个字改走描字形。
 */
const looksRight = (cluster: string, subPaths: SubPath[], style: Style): boolean => {
    if (!checkCtx) {
        checkCtx = document.createElement('canvas').getContext('2d', {willReadFrequently: true});
    }
    const ctx = checkCtx;
    if (!ctx) {
        return true;
    }
    const w = CHECK_PX * 3;
    const h = CHECK_PX * 2;
    ctx.canvas.width = w;
    ctx.canvas.height = h;
    const ox = CHECK_PX;
    const oy = CHECK_PX * 1.4;
    const grab = (): Uint8ClampedArray => ctx.getImageData(0, 0, w, h).data;
    ctx.clearRect(0, 0, w, h);
    ctx.font = `${style.italic ? 'italic ' : ''}${style.weight} ${CHECK_PX}px ${style.stack}`;
    ctx.fillStyle = '#000';
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'left';
    ctx.fillText(cluster, ox, oy);
    const shown = grab();
    ctx.clearRect(0, 0, w, h);
    ctx.save();
    ctx.translate(ox, oy);
    ctx.fill(toPath2D(subPaths), 'nonzero');
    ctx.restore();
    const ours = grab();
    let both = 0;
    let either = 0;
    for (let i = 3; i < shown.length; i += 4) {
        const a = shown[i] >= 128;
        const b = ours[i] >= 128;
        if (a && b) {
            both++;
        }
        if (a || b) {
            either++;
        }
    }
    // 对得上的字在这个字号下重合度 0.93 以上；差一个字重、差一套轴的掉到 0.8 以下。
    return either === 0 || both / either >= 0.85;
};

/* 排一行 ------------------------------------------------------------------- */

export interface PlacedCluster {
    text: string;
    /** 原点（基线左端）离行首多远，浏览器量的。 */
    x: number;
    /** 到下一个字的距离（含字距）。 */
    advance: number;
    /** 原点在 (0,0)、基线 y=0 的轮廓。 */
    subPaths: SubPath[];
    /** 轮廓从哪来：字体文件、描字形、空白。 */
    via: 'font' | 'trace' | 'blank';
}

export interface OutlinedLine {
    clusters: PlacedCluster[];
    /** 整行的推进宽度，和画布上对齐用的那个一样。 */
    width: number;
}

export interface TextOutlines {
    lines: OutlinedLine[];
    /** 屏幕上本来就是方框、取不到字形的字（去重）。 */
    missing: string[];
}

let measureCtx: CanvasRenderingContext2D | null = null;

/**
 * 一个文字节点所有行的字形轮廓，每个字摆在浏览器排它的位置上。
 * @param node 文字节点。
 * @return 每行每个字的轮廓与位置，加上取不到的字。
 */
export const outlineText = async (node: TextNode): Promise<TextOutlines> => {
    const stack = textFamily(node);
    const families = splitFamilies(stack);
    // 内置字体先加载好：没加载的话浏览器画的是回退字体，量出来、描出来的都不对。
    for (const family of families) {
        if (fontSpec(family)?.files.length) {
            // eslint-disable-next-line no-await-in-loop
            await ensureFont(family);
        }
    }
    const style: Style = {
        weight: node.weight ?? 400,
        italic: Boolean(node.italic),
        size: node.size,
        stack,
        families
    };
    const resolver = new Resolver(style);
    if (!measureCtx) {
        measureCtx = document.createElement('canvas').getContext('2d');
    }
    const ctx = measureCtx;
    const missing = new Set<string>();
    const lines: OutlinedLine[] = [];
    for (const line of node.text.split('\n')) {
        const placed: PlacedCluster[] = [];
        let width = 0;
        if (ctx) {
            ctx.font = textFont(node);
            (ctx as unknown as {letterSpacing: string}).letterSpacing = `${node.letterSpacing ?? 0}px`;
            width = ctx.measureText(line).width;
        }
        const clusters = clustersOf(line);
        // 每个字的起点 = 整行宽 − 从它开始的后半截的宽：这样它和前一个字之间的字偶距也算进去了。
        const xs = clusters.map(c => (ctx ? width - ctx.measureText(line.slice(c.start)).width : 0));
        for (let i = 0; i < clusters.length; i++) {
            const {text} = clusters[i];
            const x = xs[i];
            const advance = (i + 1 < clusters.length ? xs[i + 1] : width) - x;
            if (/^\s+$/.test(text)) {
                placed.push({text, x, advance, subPaths: [], via: 'blank'});
                continue;
            }
            // eslint-disable-next-line no-await-in-loop
            const source = await resolver.resolve(text);
            let subPaths: SubPath[] | null = null;
            let via: PlacedCluster['via'] = 'font';
            if (source && source.kind === 'font') {
                subPaths = fontSubPaths(source.face, source.glyph, node.size);
            }
            if (!subPaths) {
                via = 'trace';
                const traced = traceCluster(text, style);
                if (traced.tofu) {
                    missing.add(text);
                }
                subPaths = traced.subPaths;
            }
            placed.push({text, x, advance, subPaths, via});
        }
        lines.push({clusters: placed, width});
    }
    return {lines, missing: [...missing]};
};
