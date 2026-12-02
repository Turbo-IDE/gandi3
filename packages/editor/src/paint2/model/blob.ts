import {Vec, vec} from './geom';
import {Anchor, PathData, SubPath} from './path';
import {simplify} from './freehand';

/**
 * 对原始笔迹做移动平均平滑，消除鼠标手抖（保留首尾端点）。
 */
const smoothTrajectory = (points: Vec[], passes: number): Vec[] => {
    let cur = points;
    for (let pass = 0; pass < passes; pass++) {
        if (cur.length < 3) {
            break;
        }
        const next: Vec[] = [cur[0]];
        for (let i = 1; i < cur.length - 1; i++) {
            const a = cur[i - 1];
            const b = cur[i];
            const c = cur[i + 1];
            next.push(vec(
                (a.x * 0.25) + (b.x * 0.5) + (c.x * 0.25),
                (a.y * 0.25) + (b.y * 0.5) + (c.y * 0.25)
            ));
        }
        next.push(cur[cur.length - 1]);
        cur = next;
    }
    return cur;
};

/**
 * 闭合轮廓抽稀后的后处理：合并过近点和近似共线点（包括闭合抽稀时强制留下的起点），
 * 让节点更稀疏、顺滑，方便节点工具手动调整。
 */
const pruneClosedLoop = (points: Vec[], minDist: number, collinearTol: number): Vec[] => {
    if (points.length <= 3) {
        return points;
    }
    let cur = points.slice();
    const minDistSq = minDist * minDist;

    // 1. 合并过近的相邻点
    if (minDist > 0) {
        const merged: Vec[] = [];
        for (const p of cur) {
            const prev = merged[merged.length - 1];
            if (!prev || (((p.x - prev.x) * (p.x - prev.x)) + ((p.y - prev.y) * (p.y - prev.y))) >= minDistSq) {
                merged.push(p);
            }
        }
        while (merged.length > 3) {
            const first = merged[0];
            const last = merged[merged.length - 1];
            const dSq = ((first.x - last.x) * (first.x - last.x)) + ((first.y - last.y) * (first.y - last.y));
            if (dSq < minDistSq) {
                merged.pop();
            } else {
                break;
            }
        }
        if (merged.length >= 3) {
            cur = merged;
        }
    }

    // 2. 去掉近似共线的冗余点（含起点）
    if (collinearTol > 0 && cur.length > 3) {
        let changed = true;
        let guard = 0;
        while (changed && cur.length > 3 && guard < 4) {
            changed = false;
            guard++;
            const next: Vec[] = [];
            const n = cur.length;
            for (let i = 0; i < n; i++) {
                if ((next.length + (n - i - 1)) < 3) {
                    next.push(cur[i]);
                    continue;
                }
                const prev = next.length > 0 ? next[next.length - 1] : cur[n - 1];
                const at = cur[i];
                const after = cur[(i + 1) % n];
                const vx1 = at.x - prev.x;
                const vy1 = at.y - prev.y;
                const vx2 = after.x - at.x;
                const vy2 = after.y - at.y;
                // 折返尖角不能删
                if (((vx1 * vx2) + (vy1 * vy2)) <= 0) {
                    next.push(at);
                    continue;
                }
                const dx = after.x - prev.x;
                const dy = after.y - prev.y;
                const len = Math.hypot(dx, dy);
                if (len < 1e-9) {
                    changed = true;
                    continue;
                }
                const perp = Math.abs(((at.x - prev.x) * dy) - ((at.y - prev.y) * dx)) / len;
                if (perp <= collinearTol) {
                    changed = true;
                    continue;
                }
                next.push(at);
            }
            if (next.length >= 3) {
                cur = next;
            } else {
                break;
            }
        }
    }

    return cur;
};

/**
 * 画笔、橡皮一笔扫过的形状。
 *
 * 一笔就是「一个圆沿着指针走过的轨迹拖过去」扫出来的那块地方。用路径偏移去算（左右
 * 各偏半个笔宽、拐角接圆弧），在急转弯、笔迹自己交叉、画圈的地方都会自相交，还得再
 * 做一遍自己并自己。这里换个办法：让 canvas 用圆头圆角把这一笔描到一张离屏图上 ——
 * 这正是它最拿手的 —— 再沿透明度 50% 的等值线把轮廓取回来。抗锯齿的边缘本身带着亚
 * 像素的位置，线性插值出来的轮廓比像素格准得多。最后抽稀、配上平滑的手柄。
 *
 * 画圈围出来的洞、自己交叉的笔迹都天然是对的。精度跟离屏图的分辨率走：笔宽至少占
 * 16 个像素、屏幕上一个像素至少对应 2 个，最大 2048 见方。
 *
 * 结果是若干条闭合子路径，外圈和洞的绕向不保证相反，按 even-odd 填。
 * @param points 这一笔的轨迹，文档坐标。
 * @param width 笔宽，文档单位。
 * @param zoom 画布当前的缩放，决定要多精细。
 * @param simplifyStrength 平滑与节点精简强度，0..100（0 为原样最精细，默认 50）。
 * @returns 这一笔的轮廓。
 */
export const strokeBlob = (
    points: Vec[], width: number, zoom: number, simplifyStrength = 50
): PathData => {
    if (!points.length || !(width > 0)) {
        return {subPaths: []};
    }
    const strength = Math.max(0, Math.min(100, simplifyStrength)) / 100;
    let workPoints = points;
    if (strength > 0 && points.length > 2) {
        const passes = Math.max(1, Math.round(strength * 3));
        const smoothed = smoothTrajectory(points, passes);
        const inputTol = strength * ((0.8 / Math.max(zoom, 0.25)) + (width * 0.06));
        const simplified = simplify(smoothed, inputTol);
        workPoints = simplified.length >= 2 ? simplified : [points[0], points[points.length - 1]];
    }

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const p of workPoints) {
        minX = Math.min(minX, p.x);
        minY = Math.min(minY, p.y);
        maxX = Math.max(maxX, p.x);
        maxY = Math.max(maxY, p.y);
    }
    const reach = width / 2;
    const x0 = minX - reach;
    const y0 = minY - reach;
    const spanX = (maxX - minX) + width;
    const spanY = (maxY - minY) + width;
    let s = Math.max(16 / width, 2 * zoom);
    s = Math.min(s, 2048 / Math.max(spanX, spanY, 1e-6));
    // 四周各留一像素空白：等值线碰不到边，每一圈都是闭合的。
    const w = Math.max(3, Math.ceil(spanX * s) + 2);
    const h = Math.max(3, Math.ceil(spanY * s) + 2);

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', {willReadFrequently: true});
    if (!ctx) {
        return {subPaths: []};
    }
    ctx.setTransform(s, 0, 0, s, 1 - (x0 * s), 1 - (y0 * s));
    ctx.fillStyle = '#000';
    ctx.strokeStyle = '#000';
    ctx.lineWidth = width;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (workPoints.length === 1) {
        ctx.beginPath();
        ctx.arc(workPoints[0].x, workPoints[0].y, reach, 0, Math.PI * 2);
        ctx.fill();
    } else if (strength > 0 && workPoints.length >= 3) {
        ctx.beginPath();
        ctx.moveTo(workPoints[0].x, workPoints[0].y);
        for (let i = 1; i < workPoints.length - 1; i++) {
            const mx = (workPoints[i].x + workPoints[i + 1].x) * 0.5;
            const my = (workPoints[i].y + workPoints[i + 1].y) * 0.5;
            ctx.quadraticCurveTo(workPoints[i].x, workPoints[i].y, mx, my);
        }
        const last = workPoints[workPoints.length - 1];
        ctx.lineTo(last.x, last.y);
        ctx.stroke();
    } else {
        ctx.beginPath();
        ctx.moveTo(workPoints[0].x, workPoints[0].y);
        for (let i = 1; i < workPoints.length; i++) {
            ctx.lineTo(workPoints[i].x, workPoints[i].y);
        }
        ctx.stroke();
    }
    const rgba = ctx.getImageData(0, 0, w, h).data;
    const alpha = new Float32Array(w * h);
    for (let i = 0; i < w * h; i++) {
        alpha[i] = rgba[(i * 4) + 3] / 255;
    }

    const toDoc = (p: Vec): Vec => vec(((p.x - 1) / s) + x0, ((p.y - 1) / s) + y0);
    const baseTol = 0.5 / s;
    const extraTol = strength > 0
        ? ((0.45 / Math.max(zoom, 0.5)) + (width * 0.14)) * Math.pow(strength, 1.15)
        : 0;
    const outlineTol = baseTol + extraTol;
    const prune = strength > 0
        ? {
            minDist: Math.max(outlineTol * 0.85, width * 0.08 * strength),
            collinearTol: outlineTol * 0.75
        }
        : undefined;
    return {subPaths: alphaOutline(alpha, w, h, toDoc, outlineTol, prune)};
};

/**
 * 一张透明度图沿 50% 等值线取回的轮廓：抽稀、配手柄。画笔和「转为轮廓」描字形共用。
 *
 * 四周至少要空一像素，每一圈才是闭合的。外圈和洞的绕向不保证相反。
 * @param alpha 行优先的透明度，0..1。
 * @param w 宽。
 * @param h 高。
 * @param toDoc 像素坐标 → 文档坐标。
 * @param tolerance 抽稀的容差，文档单位；取半个像素：再细是在描抗锯齿的毛刺，再粗圆弧会出棱角。
 * @param prune 可选的后处理参数，用于合并过近和近似共线的冗余点。
 * @returns 闭合子路径。
 */
export const alphaOutline = (
    alpha: Float32Array,
    w: number,
    h: number,
    toDoc: (p: Vec) => Vec,
    tolerance: number,
    prune?: {minDist: number; collinearTol: number}
): SubPath[] => {
    const loops = contours(alpha, w, h, 0.5);
    const subPaths: SubPath[] = [];
    for (const loop of loops) {
        if (Math.abs(area(loop)) < 2) {
            continue;
        }
        const docPoints = loop.map(toDoc);
        // simplify 管的是开口的线，两头一定留着；闭合的先把起点再接一次，抽完去掉。
        let thinned = simplify([...docPoints, docPoints[0]], tolerance).slice(0, -1);
        if (prune) {
            thinned = pruneClosedLoop(thinned, prune.minDist, prune.collinearTol);
        }
        if (thinned.length < 3) {
            continue;
        }
        subPaths.push({anchors: fitClosed(thinned), closed: true});
    }
    return subPaths;
};

/**
 * 一圈抽稀过的轮廓点配上手柄。
 *
 * 不用 freehand 的 smoothThrough：它的手柄一律取前后两点连线的六分之一，点距均匀时
 * 很好，可轮廓抽稀之后直边上只剩两头、弯的地方很密，一长一短挨着的时候手柄冲过头，
 * 直边鼓出去、拐角往里收，一笔粗细均匀的线落下来成了忽粗忽细的一条。这里手柄长短
 * 各按自己那一侧线段的三分之一取，方向是前后两点的连线；拐得太急的点（凹角、笔迹
 * 的尖头）不加手柄，留成折点，不然平滑过去会绕出一根小刺。
 * @param points 闭合的一圈点，首尾不重复。
 * @returns 锚点。
 */
const fitClosed = (points: Vec[]): Anchor[] => {
    const n = points.length;
    return points.map((at, i) => {
        const before = points[(i - 1 + n) % n];
        const after = points[(i + 1) % n];
        const inLength = Math.hypot(at.x - before.x, at.y - before.y);
        const outLength = Math.hypot(after.x - at.x, after.y - at.y);
        const cos = inLength > 0 && outLength > 0
            ? (((at.x - before.x) * (after.x - at.x)) + ((at.y - before.y) * (after.y - at.y))) / (inLength * outLength)
            : 1;
        // 转过 50° 以上算尖角。
        if (cos < Math.cos(Math.PI * 50 / 180)) {
            return {at, in: vec(0, 0), out: vec(0, 0), join: 'sharp'};
        }
        const dx = after.x - before.x;
        const dy = after.y - before.y;
        const length = Math.hypot(dx, dy) || 1;
        const ux = dx / length;
        const uy = dy / length;
        return {
            at,
            in: vec(-ux * inLength / 3, -uy * inLength / 3),
            out: vec(ux * outLength / 3, uy * outLength / 3),
            join: 'smooth'
        };
    });
};

const area = (loop: Vec[]): number => {
    let sum = 0;
    for (let i = 0; i < loop.length; i++) {
        const a = loop[i];
        const b = loop[(i + 1) % loop.length];
        sum += (a.x * b.y) - (b.x * a.y);
    }
    return sum / 2;
};

/**
 * 等值线（marching squares）：一张灰度图里「等于 iso」的那几圈线。
 *
 * 每个格子看四个角在不在里面，定下线从哪条边进、哪条边出，交点在边上按数值线性插值。
 * 两个对角在里面、另两个不在（鞍点）时，看格子中心的均值决定两条线怎么连。四周得是
 * 空的，线才都是闭合的圈。
 * @param value 行优先的灰度，0..1。
 * @param w 宽。
 * @param h 高。
 * @param iso 等值线的值。
 * @returns 一圈一圈的点（像素坐标），首尾相接。
 */
const contours = (value: Float32Array, w: number, h: number, iso: number): Vec[][] => {
    const at = (x: number, y: number): number => value[(y * w) + x];
    // 边的编号：横边 (x,y)-(x+1,y) 是 2·(y·w+x)，竖边 (x,y)-(x,y+1) 是 2·(y·w+x)+1。
    const horizontal = (x: number, y: number): number => ((y * w) + x) * 2;
    const vertical = (x: number, y: number): number => (((y * w) + x) * 2) + 1;
    const point = (edge: number): Vec => {
        const cell = edge >> 1;
        const x = cell % w;
        const y = (cell - x) / w;
        if ((edge & 1) === 0) {
            const a = at(x, y);
            const b = at(x + 1, y);
            return vec(x + ((iso - a) / (b - a || 1e-9)), y);
        }
        const a = at(x, y);
        const b = at(x, y + 1);
        return vec(x, y + ((iso - a) / (b - a || 1e-9)));
    };

    /** 每条边连着哪几条（一条等值线经过一条边，两头各连一段）。 */
    const links = new Map<number, number[]>();
    const link = (a: number, b: number): void => {
        const la = links.get(a);
        if (la) {
            la.push(b);
        } else {
            links.set(a, [b]);
        }
        const lb = links.get(b);
        if (lb) {
            lb.push(a);
        } else {
            links.set(b, [a]);
        }
    };

    for (let y = 0; y < h - 1; y++) {
        for (let x = 0; x < w - 1; x++) {
            const tl = at(x, y) >= iso ? 8 : 0;
            const tr = at(x + 1, y) >= iso ? 4 : 0;
            const br = at(x + 1, y + 1) >= iso ? 2 : 0;
            const bl = at(x, y + 1) >= iso ? 1 : 0;
            const code = tl | tr | br | bl;
            if (code === 0 || code === 15) {
                continue;
            }
            const T = horizontal(x, y);
            const B = horizontal(x, y + 1);
            const L = vertical(x, y);
            const R = vertical(x + 1, y);
            const centre = (at(x, y) + at(x + 1, y) + at(x + 1, y + 1) + at(x, y + 1)) / 4 >= iso;
            switch (code) {
            case 1: case 14: link(L, B); break;
            case 2: case 13: link(B, R); break;
            case 3: case 12: link(L, R); break;
            case 4: case 11: link(T, R); break;
            case 6: case 9: link(T, B); break;
            case 7: case 8: link(L, T); break;
            case 5:
                // 右上、左下在里面
                if (centre) {
                    link(L, T);
                    link(B, R);
                } else {
                    link(L, B);
                    link(T, R);
                }
                break;
            case 10:
                // 左上、右下在里面
                if (centre) {
                    link(T, R);
                    link(L, B);
                } else {
                    link(L, T);
                    link(B, R);
                }
                break;
            default:
                break;
            }
        }
    }

    const loops: Vec[][] = [];
    const used = new Set<number>();
    for (const start of links.keys()) {
        if (used.has(start)) {
            continue;
        }
        const loop: Vec[] = [];
        let prev = -1;
        let cur = start;
        for (let guard = 0; guard < links.size + 1; guard++) {
            used.add(cur);
            loop.push(point(cur));
            const next = (links.get(cur) ?? []).find(e => e !== prev && !used.has(e));
            if (next === undefined) {
                break;
            }
            prev = cur;
            cur = next;
        }
        if (loop.length >= 3) {
            loops.push(loop);
        }
    }
    return loops;
};
