import {vec} from './geom';
import {Anchor, PathData, SubPath} from './path';

/**
 * 图像描摹:把一张位图变成矢量轮廓。
 *
 * 做法是「像素边界追踪」——把图按阈值分成实/空两种像素,取实像素与空像素之间的
 * 那些单位边,按固定绕向(实心在左)串成一圈圈闭合折线,再把一条直边上多余的点
 * 合掉。绕向让外轮廓和洞反向,配 even-odd 填充,洞就是洞。
 *
 * 这样出来的是直角阶梯轮廓(斜边会有锯齿),精确、简单、能处理洞;要平滑再对结果
 * 跑一遍 simplifyPath 即可(描摹命令那边给了开关)。
 */

export interface TraceOptions {
    /** 0..1;alpha 模式下低于它算空,luma 模式下亮度高于它算空。 */
    threshold?: number;
    /** 'alpha' 看透明度(有透明通道的造型),'luma' 看明暗(实心图)。 */
    mode?: 'alpha' | 'luma';
}

type Key = number;
interface Edge {
    ax: number;
    ay: number;
    bx: number;
    by: number;
}

const keyOf = (x: number, y: number): Key => (y * 100000) + x;

/** 边界追踪核心:给宽高和「这个像素算实心吗」,还一圈圈闭合角点路径。 */
export const traceMask = (
    w: number, h: number, filled: (x: number, y: number) => boolean
): PathData => {
    // 实像素每条「邻居是空」的边,按逆时针(y 向下)发一条有向单位边。
    const edges: Edge[] = [];
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (!filled(x, y)) {
                continue;
            }
            if (!filled(x, y - 1)) {
                edges.push({ax: x + 1, ay: y, bx: x, by: y});
            }
            if (!filled(x - 1, y)) {
                edges.push({ax: x, ay: y, bx: x, by: y + 1});
            }
            if (!filled(x, y + 1)) {
                edges.push({ax: x, ay: y + 1, bx: x + 1, by: y + 1});
            }
            if (!filled(x + 1, y)) {
                edges.push({ax: x + 1, ay: y + 1, bx: x + 1, by: y});
            }
        }
    }

    // 按起点索引,串成闭环。一个顶点可能是两圈的交点,所以用列表存同起点的多条边。
    const byStart = new Map<Key, Edge[]>();
    for (const e of edges) {
        const k = keyOf(e.ax, e.ay);
        const list = byStart.get(k);
        if (list) {
            list.push(e);
        } else {
            byStart.set(k, [e]);
        }
    }

    const used = new Set<Edge>();
    const loops: {x: number; y: number}[][] = [];
    for (const start of edges) {
        if (used.has(start)) {
            continue;
        }
        const loop: {x: number; y: number}[] = [];
        let cur: Edge | undefined = start;
        while (cur && !used.has(cur)) {
            used.add(cur);
            loop.push({x: cur.ax, y: cur.ay});
            const nexts = byStart.get(keyOf(cur.bx, cur.by));
            cur = nexts?.find(e => !used.has(e));
        }
        if (loop.length >= 4) {
            loops.push(loop);
        }
    }

    // 一条直边上的中间点没用,合掉,只留拐角。
    const corners = (loop: {x: number; y: number}[]): {x: number; y: number}[] => {
        const n = loop.length;
        const out: {x: number; y: number}[] = [];
        for (let i = 0; i < n; i++) {
            const prev = loop[(i - 1 + n) % n];
            const p = loop[i];
            const next = loop[(i + 1) % n];
            const d1x = p.x - prev.x;
            const d1y = p.y - prev.y;
            const d2x = next.x - p.x;
            const d2y = next.y - p.y;
            if ((d1x * d2y) - (d1y * d2x) !== 0 || (d1x * d2x) + (d1y * d2y) <= 0) {
                out.push(p);
            }
        }
        return out;
    };

    const subPaths: SubPath[] = loops.map(loop => {
        const pts = corners(loop);
        const anchors: Anchor[] = pts.map(p => ({
            at: vec(p.x, p.y), in: vec(0, 0), out: vec(0, 0), join: 'sharp'
        }));
        return {anchors, closed: true};
    }).filter(sub => sub.anchors.length >= 3);

    return {subPaths};
};

/** 单色描摹:按阈值分实/空,追踪一层轮廓。 */
export const traceImageData = (data: ImageData, opts: TraceOptions = {}): PathData => {
    const {width: w, height: h} = data;
    const px = data.data;
    const cut = (opts.threshold ?? 0.5) * 255;
    const mode = opts.mode ?? 'alpha';
    const filled = (x: number, y: number): boolean => {
        if (x < 0 || y < 0 || x >= w || y >= h) {
            return false;
        }
        const i = ((y * w) + x) * 4;
        if (mode === 'luma') {
            if (px[i + 3] < 8) {
                return false;
            }
            const luma = (0.299 * px[i]) + (0.587 * px[i + 1]) + (0.114 * px[i + 2]);
            return luma < cut;
        }
        return px[i + 3] >= cut;
    };
    return traceMask(w, h, filled);
};

/* ---- 多色描摹(中位切分量化 + 分层追踪) ------------------------------- */

interface Px {
    r: number;
    g: number;
    b: number;
}

/** 中位切分:把一堆颜色分成 count 个盒子,每个盒子还它的平均色。 */
const medianCut = (pixels: Px[], count: number): Px[] => {
    if (pixels.length === 0) {
        return [];
    }
    let boxes: Px[][] = [pixels];
    while (boxes.length < count) {
        // 找方差(用极差近似)最大的盒子来切。
        let pick = -1;
        let widest = -1;
        let axis: 'r' | 'g' | 'b' = 'r';
        boxes.forEach((box, i) => {
            if (box.length < 2) {
                return;
            }
            for (const ch of ['r', 'g', 'b'] as const) {
                let lo = Infinity;
                let hi = -Infinity;
                for (const p of box) {
                    lo = Math.min(lo, p[ch]);
                    hi = Math.max(hi, p[ch]);
                }
                if (hi - lo > widest) {
                    widest = hi - lo;
                    pick = i;
                    axis = ch;
                }
            }
        });
        if (pick < 0) {
            break;
        }
        const box = boxes[pick].slice().sort((a, b) => a[axis] - b[axis]);
        const mid = box.length >> 1;
        boxes = boxes.filter((_, i) => i !== pick).concat([box.slice(0, mid), box.slice(mid)]);
    }
    return boxes.filter(b => b.length > 0).map(box => {
        let r = 0;
        let g = 0;
        let b = 0;
        for (const p of box) {
            r += p.r;
            g += p.g;
            b += p.b;
        }
        return {r: r / box.length, g: g / box.length, b: b / box.length};
    });
};

const dist2 = (a: Px, b: Px): number =>
    ((a.r - b.r) ** 2) + ((a.g - b.g) ** 2) + ((a.b - b.b) ** 2);

export interface ColourLayer {
    colour: string;
    path: PathData;
    area: number;
}

/**
 * 多色描摹:把图量化成 count 种代表色,每种色的像素追踪成一层,由大到小叠。
 *
 * 先中位切分选代表色(采样加速),再把每个不透明像素归到最近的代表色,逐色追踪。
 * 返回按面积从大到小排的层,好让大块在下、细节在上。
 */
export const traceColours = (data: ImageData, count: number, alphaCut = 128): ColourLayer[] => {
    const {width: w, height: h} = data;
    const px = data.data;
    // 采样(最多约 4000 个像素)选代表色,省得整图跑量化。
    const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 4000)));
    const sample: Px[] = [];
    for (let y = 0; y < h; y += step) {
        for (let x = 0; x < w; x += step) {
            const i = ((y * w) + x) * 4;
            if (px[i + 3] >= alphaCut) {
                sample.push({r: px[i], g: px[i + 1], b: px[i + 2]});
            }
        }
    }
    const reps = medianCut(sample, Math.max(1, count));
    if (reps.length === 0) {
        return [];
    }
    // 每个像素归到最近代表色,算一次存起来(-1 表示透明/不算)。
    const labels = new Int16Array(w * h).fill(-1);
    const areas = new Array(reps.length).fill(0);
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const idx = (y * w) + x;
            const i = idx * 4;
            if (px[i + 3] < alphaCut) {
                continue;
            }
            const p = {r: px[i], g: px[i + 1], b: px[i + 2]};
            let best = 0;
            let bestD = Infinity;
            for (let k = 0; k < reps.length; k++) {
                const d = dist2(p, reps[k]);
                if (d < bestD) {
                    bestD = d;
                    best = k;
                }
            }
            labels[idx] = best;
            areas[best]++;
        }
    }
    const layers: ColourLayer[] = [];
    for (let k = 0; k < reps.length; k++) {
        const area = areas[k];
        if (area === 0) {
            continue;
        }
        const filled = (x: number, y: number): boolean =>
            x >= 0 && y >= 0 && x < w && y < h && labels[(y * w) + x] === k;
        const c = reps[k];
        layers.push({
            colour: `rgb(${Math.round(c.r)}, ${Math.round(c.g)}, ${Math.round(c.b)})`,
            path: traceMask(w, h, filled),
            area
        });
    }
    return layers.sort((a, b) => b.area - a.area);
};
