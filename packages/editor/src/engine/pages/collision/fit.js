/**
 * 一键套框：按造型的不透明像素，算一个刚好包住它的方框 / 圆 / 多边形。
 *
 * 和「按轮廓重新生成」不是一回事 —— 那个是**贴着**边描出来的（可能很多顶点、可能凹进去），
 * 这个是**包住**（凸的、顶点少）。做游戏时大多数时候要的是后者：判定稍微宽一点没关系，
 * 但不能一件东西切成几十个顶点拖慢一切。
 *
 * 可以只套一块：给一个选区，就只看选区里的像素。
 */

/** alpha 大于这个才算造型的像素（和运行期 Silhouette 的「不透明」一个意思）。 */
const ALPHA = 8;
/** 套出来的多边形最多留这么多个顶点。 */
const MAX_VERTICES = 16;

/**
 * 挑出不透明的像素点（本地坐标）。
 *
 * 大图上逐像素取会取出几十万个点，凸包和最小圆都不需要那么多 —— 按步长抽样，
 * 边缘上再补一遍（轮廓才是决定外框的那部分）。
 * @param {ImageData} img 造型像素。
 * @param {{x0: number, y0: number}} bounds 包围盒左上角（本地坐标）。
 * @param {?{x0: number, y0: number, x1: number, y1: number}} area 选区；不给就是整张。
 * @returns {Array<{x: number, y: number}>} 点表（本地坐标）。
 */
export const opaquePoints = (img, bounds, area) => {
    const w = img.width;
    const h = img.height;
    const data = img.data;
    const lo = {
        x: area ? Math.max(0, Math.floor(area.x0 - bounds.x0)) : 0,
        y: area ? Math.max(0, Math.floor(area.y0 - bounds.y0)) : 0
    };
    const hi = {
        x: area ? Math.min(w, Math.ceil(area.x1 - bounds.x0)) : w,
        y: area ? Math.min(h, Math.ceil(area.y1 - bounds.y0)) : h
    };
    const step = Math.max(1, Math.round(Math.sqrt(((hi.x - lo.x) * (hi.y - lo.y)) / 20000)));
    const pts = [];
    for (let y = lo.y; y < hi.y; y++) {
        // 每一行只要最左和最右那个不透明像素，外框只由它们决定；中间的抽样留着给圆心用
        let first = -1;
        let last = -1;
        for (let x = lo.x; x < hi.x; x++) {
            if (data[(((y * w) + x) * 4) + 3] > ALPHA) {
                if (first < 0) {
                    first = x;
                }
                last = x;
            }
        }
        if (first < 0) {
            continue;
        }
        /*
         * 外框取的是像素的**边**，不是像素的序号：第 x 个像素盖住 [x, x + 1]。按序号取的话
         * 右边和下边永远少一个像素，一张 120 宽的图套出 119 宽的框。每行最左那个像素的左边、
         * 最右那个像素的右边，上下两条边都要。
         */
        pts.push({x: bounds.x0 + first, y: bounds.y0 + y});
        pts.push({x: bounds.x0 + first, y: bounds.y0 + y + 1});
        pts.push({x: bounds.x0 + last + 1, y: bounds.y0 + y});
        pts.push({x: bounds.x0 + last + 1, y: bounds.y0 + y + 1});
        if (step > 1 && (y - lo.y) % step !== 0) {
            continue;
        }
        for (let x = first; x <= last; x += step) {
            if (data[(((y * w) + x) * 4) + 3] > ALPHA) {
                pts.push({x: bounds.x0 + x, y: bounds.y0 + y});
            }
        }
    }
    return pts;
};

/** 点表的外框。 */
const boxOf = pts => {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const p of pts) {
        x0 = Math.min(x0, p.x);
        y0 = Math.min(y0, p.y);
        x1 = Math.max(x1, p.x);
        y1 = Math.max(y1, p.y);
    }
    return {x0, y0, x1, y1};
};

/** 刚好包住这些点的方框。 */
export const fitBox = pts => {
    const b = boxOf(pts);
    return {
        source: 'box',
        dx: Math.round((b.x0 + b.x1) / 2),
        dy: Math.round((b.y0 + b.y1) / 2),
        width: Math.max(2, Math.round(b.x1 - b.x0)),
        height: Math.max(2, Math.round(b.y1 - b.y0)),
        angle: 0
    };
};

/**
 * 贴着外框的椭圆（外框是正方形时就是正圆）。
 *
 * 角色大多是「高的」，用正圆去套要么盖不住头脚、要么左右胖出一大圈；椭圆按外框的
 * 两个半轴走，贴合度高得多 —— 玩家角色的碰撞箱在游戏里本来就常是竖着的椭圆。
 * 注意它是**内切**外框，四个角上的像素会漏出去一点，要全包住用矩形。
 */
export const fitCircle = pts => {
    const b = boxOf(pts);
    const rx = Math.max(2, Math.round((b.x1 - b.x0) / 2));
    const ry = Math.max(2, Math.round((b.y1 - b.y0) / 2));
    return {
        source: 'circle',
        dx: Math.round((b.x0 + b.x1) / 2),
        dy: Math.round((b.y0 + b.y1) / 2),
        radius: rx,
        ry,
        angle: 0
    };
};

/** 凸包（Andrew's monotone chain），顺时针。 */
const hullOf = pts => {
    const s = [...pts].sort((a, b) => (a.x - b.x) || (a.y - b.y));
    if (s.length < 3) {
        return s;
    }
    const cross = (o, a, b) => ((a.x - o.x) * (b.y - o.y)) - ((a.y - o.y) * (b.x - o.x));
    const half = list => {
        const out = [];
        for (const p of list) {
            while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) {
                out.pop();
            }
            out.push(p);
        }
        out.pop();
        return out;
    };
    return [...half(s), ...half([...s].reverse())];
};

/**
 * 刚好包住这些点的多边形（凸包，顶点数压到十几个以内）。
 *
 * 凸包本身可能有几百个顶点（抗锯齿的边缘每个像素都是一个角），逐个丢掉「丢了之后面积
 * 涨得最少」的那个顶点，直到顶点够少 —— 丢的是最不起眼的那个角，包住的性质不变。
 */
export const fitPolygon = pts => {
    let hull = hullOf(pts);
    if (hull.length < 3) {
        return null;
    }
    while (hull.length > MAX_VERTICES) {
        let at = 0;
        let best = Infinity;
        for (let i = 0; i < hull.length; i++) {
            const a = hull[(i - 1 + hull.length) % hull.length];
            const b = hull[i];
            const c = hull[(i + 1) % hull.length];
            // 去掉 b 之后多出来的面积，正比于 b 到 ac 的距离
            const area = Math.abs(((b.x - a.x) * (c.y - a.y)) - ((b.y - a.y) * (c.x - a.x)));
            if (area < best) {
                best = area;
                at = i;
            }
        }
        hull = hull.filter((_, i) => i !== at);
    }
    const b = boxOf(hull);
    const cx = Math.round((b.x0 + b.x1) / 2);
    const cy = Math.round((b.y0 + b.y1) / 2);
    return {
        source: 'polygon',
        dx: cx,
        dy: cy,
        polygon: hull.map(p => [Math.round(p.x - cx), Math.round(p.y - cy)])
    };
};

/**
 * 按种类套一个。
 * @param {string} kind 'box' | 'circle' | 'polygon'。
 * @param {Array<{x: number, y: number}>} pts 不透明像素点。
 * @returns {?object} 新一件的数据；点太少时 null。
 */
export const fitShape = (kind, pts) => {
    if (pts.length < 3) {
        return null;
    }
    if (kind === 'circle') {
        return fitCircle(pts);
    }
    if (kind === 'polygon') {
        return fitPolygon(pts);
    }
    return fitBox(pts);
};
