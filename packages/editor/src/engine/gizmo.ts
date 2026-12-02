import type {Gizmo, Point} from './types';

/**
 * 画 gizmo 的小画笔。
 *
 * 扩展拿到的是它，不是原始 canvas：手柄的形状和颜色在这里统一 —— 方块是常规选择、
 * 圆点是物理、大圆点是光源、十字是挂点。扩展只说「这里有个能拖的点叫 radius」，
 * 命中测试由宿主按记下来的命中区做。
 *
 * 攒出来的是 SVG 片段（字符串）、手柄命中区列表和「身体」列表：一把工具在自己的
 * 作用域里画的圈、扇形、轮廓、点都算它的身体，点在身体上就是点中了这把工具 ——
 * 没选中时也能点中，不用先去左边树里找。
 *
 * 每个作用域画的东西包在一个 `<g data-scope="…">` 里，宿主按它整组隐藏 / 高亮；
 * 作用域的包围盒（图元 + 手柄）在 done() 里一起给出，拉框、聚焦、吸附都靠它。
 *
 * 坐标是物体本地坐标，图层自己套 transform 把它对到画布上。
 */

export interface Hit {
    id: string;
    x: number;
    y: number;
    r: number;
    /** 悬停在这颗手柄上的光标；没给就是抓手。缩放手柄给对应方向的箭头。 */
    cursor?: string;
}

/** 手柄的可选项：types.ts 那份之外多一个光标，碰撞体的缩放手柄要按方向给箭头。 */
export interface HandleOpts {
    shape?: 'square' | 'round' | 'big';
    tint?: string;
    cursor?: string;
}

/**
 * 「往 deg 方向拉」该用哪种双向箭头（deg 是画布角度：0 朝右、90 朝下）。CSS 只有
 * 四种斜度，取最近的那种 —— 转了 30° 的方框，右边那颗手柄朝右下，离 45° 更近，给 nwse。
 */
export const resizeCursor = (deg: number): string => {
    const turned = ((deg % 180) + 180) % 180;
    return `${['ew', 'nwse', 'ns', 'nesw'][Math.round(turned / 45) % 4]}-resize`;
};

/** 本地坐标下的包围盒，闭区间。 */
export interface Rect {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
}

/** 一块能点中的身体：`test` 给出点到它的关系，`area` 越小越优先（小东西压在大东西上）；`bbox` 先粗筛。 */
export interface Body {
    id: string;
    area: number;
    bbox: Rect;
    test: (pt: Point) => boolean;
}

export interface GizmoOutput {
    svg: string;
    hits: Hit[];
    bodies: Body[];
    /** 每个作用域画的全部图元 + 手柄的并集；没画东西的作用域没有条目。 */
    bounds: Map<string, Rect>;
}

interface ShapeOpts {
    tint?: string;
    dash?: boolean;
    /** 描红：轮廓自相交这类「这件坏了」的状态。 */
    warn?: boolean;
    fill?: boolean;
    width?: number;
}

/**
 * 画笔的完整接口：types.ts 的 Gizmo 是扩展看到的那份，这份多了碰撞体用的胶囊 / 矩形
 * 和描红开关。两份要保持一致，这里先扩着让宿主能用上。
 */
export interface RigGizmo extends Gizmo {
    handle(id: string, x: number, y: number, opts?: HandleOpts): void;
    path(d: string, opts?: {tint?: string; fill?: boolean; width?: number; warn?: boolean}): void;
    outline(points: readonly Point[], opts?: {tint?: string; closed?: boolean; warn?: boolean; dash?: boolean}): void;
    /** 胶囊：中心 (x, y)，长 w 宽 h（短边定圆径），绕中心转 angleDeg；含身体。 */
    stadium(x: number, y: number, w: number, h: number, angleDeg: number, opts?: ShapeOpts): void;
    /** 可旋转矩形：中心 (x, y)，绕中心转 angleDeg；含身体。 */
    rect(x: number, y: number, w: number, h: number, angleDeg: number, opts?: ShapeOpts): void;
}

const WARN_TINT = 'var(--g-danger)';

const esc = (s: string): string => s.replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c] as string));
const n = (v: number): string => (Math.round(v * 100) / 100).toString();

const inPolygon = (pts: readonly Point[], p: Point): boolean => {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const a = pts[i];
        const b = pts[j];
        if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) {
            inside = !inside;
        }
    }
    return inside;
};
const nearPolyline = (pts: readonly Point[], p: Point, tol: number, closed: boolean): boolean => {
    const count = closed ? pts.length : pts.length - 1;
    for (let i = 0; i < count; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len2 = dx * dx + dy * dy || 1;
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
        if (Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy)) <= tol) {
            return true;
        }
    }
    return false;
};
const polygonArea = (pts: readonly Point[]): number => {
    let s = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        s += (pts[j].x + pts[i].x) * (pts[j].y - pts[i].y);
    }
    return Math.abs(s / 2);
};

const emptyRect = (): Rect => ({x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity});
const growRect = (r: Rect, x: number, y: number, pad = 0): void => {
    if (x - pad < r.x0) {
        r.x0 = x - pad;
    }
    if (y - pad < r.y0) {
        r.y0 = y - pad;
    }
    if (x + pad > r.x1) {
        r.x1 = x + pad;
    }
    if (y + pad > r.y1) {
        r.y1 = y + pad;
    }
};
const unionRect = (a: Rect, b: Rect): void => {
    growRect(a, b.x0, b.y0);
    growRect(a, b.x1, b.y1);
};
const inRect = (r: Rect, p: Point): boolean => p.x >= r.x0 && p.x <= r.x1 && p.y >= r.y0 && p.y <= r.y1;
const pointsRect = (pts: readonly Point[], pad: number): Rect => {
    const r = emptyRect();
    for (const p of pts) {
        growRect(r, p.x, p.y, pad);
    }
    return r;
};
/** 两个角度差多少度（0–180）；先取正模，方向值超过一圈或为负也算得对。 */
const angleDiff = (a: number, b: number): number => Math.abs(((((a - b) % 360) + 540) % 360) - 180);
/** 扇形的外接框：圆心、两端点，加上落在弧内的四个正方向点。 */
const wedgeRect = (x: number, y: number, r: number, angle: number, dir: number, pad: number): Rect => {
    const box = emptyRect();
    growRect(box, x, y, pad);
    for (const a of [dir - angle / 2, dir + angle / 2]) {
        growRect(box, x + Math.cos((a * Math.PI) / 180) * r, y + Math.sin((a * Math.PI) / 180) * r, pad);
    }
    for (let a = 0; a < 360; a += 90) {
        if (angleDiff(a, dir) <= angle / 2) {
            growRect(box, x + Math.cos((a * Math.PI) / 180) * r, y + Math.sin((a * Math.PI) / 180) * r, pad);
        }
    }
    return box;
};
/** path 的 d 粗略扫一遍取顶点范围：弧和曲线只算端点 / 控制点，够拉框和聚焦用。 */
const pathRect = (d: string): Rect => {
    const box = emptyRect();
    const re = /([MLHVCSQTAZmlhvcsqtaz])|(-?\d*\.?\d+(?:e[-+]?\d+)?)/g;
    let cmd = 'M';
    let cx = 0;
    let cy = 0;
    let sx = 0;
    let sy = 0;
    const nums: number[] = [];
    const flush = (): void => {
        const rel = cmd === cmd.toLowerCase();
        const c = cmd.toUpperCase();
        const take = (i: number, isX: boolean): number => nums[i] + (rel ? (isX ? cx : cy) : 0);
        let i = 0;
        while (i < nums.length) {
            if (c === 'H') {
                cx = take(i, true);
                i += 1;
            } else if (c === 'V') {
                cy = take(i, false);
                i += 1;
            } else if (c === 'C' && i + 5 < nums.length) {
                growRect(box, take(i, true), take(i + 1, false));
                growRect(box, take(i + 2, true), take(i + 3, false));
                cx = take(i + 4, true);
                cy = take(i + 5, false);
                i += 6;
            } else if ((c === 'S' || c === 'Q') && i + 3 < nums.length) {
                growRect(box, take(i, true), take(i + 1, false));
                cx = take(i + 2, true);
                cy = take(i + 3, false);
                i += 4;
            } else if (c === 'A' && i + 6 < nums.length) {
                cx = take(i + 5, true);
                cy = take(i + 6, false);
                i += 7;
            } else if (i + 1 < nums.length) {
                cx = take(i, true);
                cy = take(i + 1, false);
                i += 2;
                if (c === 'M') {
                    sx = cx;
                    sy = cy;
                    cmd = rel ? 'l' : 'L';
                }
            } else {
                break;
            }
            growRect(box, cx, cy);
        }
        nums.length = 0;
    };
    let m: RegExpExecArray | null;
    while ((m = re.exec(d))) {
        if (m[1]) {
            flush();
            cmd = m[1];
            if (cmd.toUpperCase() === 'Z') {
                cx = sx;
                cy = sy;
            }
        } else {
            nums.push(parseFloat(m[2]));
        }
    }
    flush();
    return box;
};
/** 把点绕 (cx, cy) 转 rad。 */
const rot = (cx: number, cy: number, x: number, y: number, rad: number): Point => {
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    return {x: cx + x * c - y * s, y: cy + x * s + y * c};
};

/**
 * 开一支画笔。`scale` 是画布缩放，线宽和手柄大小按它反向补偿 —— 放大画布时手柄
 * 不跟着变大，永远是屏幕上那么大。
 */
export const makeGizmo = (scale = 1, tint = 'var(--g-accent)'): {
    g: RigGizmo;
    done: () => GizmoOutput;
    /**
     * 接下来画的东西算谁的身体；null 谁的也不是。`locked` 的作用域照画，但手柄和
     * 身体都不登记 —— 大纲里锁住的件在画布上看得见点不中。
     */
    scope: (id: string | null, opts?: {locked?: boolean}) => void;
    /** 接下来的手柄 id 前面加什么（'tool:light:'）；扩展自己只管叫 radius、v:0。 */
    prefix: (p: string) => void;
} => {
    const parts: string[] = [];
    const hits: Hit[] = [];
    const bodies: Body[] = [];
    const bounds = new Map<string, Rect>();
    let current: string | null = null;
    let locked = false;
    let box: Rect | null = null;   // 当前作用域的包围盒累加器
    let idPrefix = '';
    const px = (v: number): number => v / scale;   // 屏幕像素换成本地单位
    const extend = (r: Rect): void => {
        if (box) {
            unionRect(box, r);
        }
    };
    const extendPt = (x: number, y: number, pad: number): void => {
        if (box) {
            growRect(box, x, y, pad);
        }
    };
    const body = (area: number, bbox: Rect, test: (pt: Point) => boolean): void => {
        extend(bbox);
        if (current && !locked) {
            bodies.push({id: current, area, bbox, test});
        }
    };
    const closeScope = (): void => {
        if (current) {
            parts.push('</g>');
            if (box && box.x0 <= box.x1) {
                bounds.set(current, box);
            }
        }
        current = null;
        locked = false;
        box = null;
    };
    // 已带 vector-effect="non-scaling-stroke"，线宽和虚线长度本身就是屏幕 CSS 像素，不能再乘 px() 除以 scale
    const stroke = (o?: {tint?: string; width?: number; dash?: boolean; warn?: boolean}): string =>
        `stroke="${o?.warn ? WARN_TINT : o?.tint ?? tint}" stroke-width="${n(o?.width ?? 1.5)}" fill="none"` +
        (o?.dash ? ' stroke-dasharray="5 5"' : '') +
        ' vector-effect="non-scaling-stroke"';
    /** 闭合形状（矩形 / 胶囊 / 轮廓）的通用画法：描边一层，要填充再垫一层淡色。 */
    const shape = (d: string, o?: ShapeOpts): void => {
        const t = o?.warn ? WARN_TINT : o?.tint ?? tint;
        if (o?.fill) {
            parts.push(`<path d="${d}" fill="${t}" fill-opacity="0.12" stroke="${t}" stroke-width="${n(o.width ?? 1.5)}"` +
                (o.dash ? ' stroke-dasharray="5 5"' : '') + ' vector-effect="non-scaling-stroke"/>');
        } else {
            parts.push(`<path d="${d}" ${stroke(o)}/>`);
        }
    };
    /** 多边形身体：边线附近或里面都算。 */
    const polygonBody = (pts: Point[]): void => {
        const tol = px(6);
        body(polygonArea(pts), pointsRect(pts, tol), pt => nearPolyline(pts, pt, tol, true) || inPolygon(pts, pt));
    };

    const g: RigGizmo = {
        ring: (x, y, r, o) => {
            parts.push(`<circle cx="${n(x)}" cy="${n(y)}" r="${n(r)}" ${stroke({tint: o?.tint, dash: o?.dash, width: 1})} opacity="0.85"/>`);
            // 只有圈线那一圈是身体：圈里面往往就是整个造型，算进去的话在画布上什么都框不了
            const tol = px(6);
            body(2 * Math.PI * r * tol, {x0: x - r - tol, y0: y - r - tol, x1: x + r + tol, y1: y + r + tol},
                pt => Math.abs(Math.hypot(pt.x - x, pt.y - y) - r) <= tol);
        },
        wedge: (x, y, r, angle, dir, o) => {
            const a0 = ((dir - angle / 2) * Math.PI) / 180;
            const a1 = ((dir + angle / 2) * Math.PI) / 180;
            const x0 = x + Math.cos(a0) * r;
            const y0 = y + Math.sin(a0) * r;
            const x1 = x + Math.cos(a1) * r;
            const y1 = y + Math.sin(a1) * r;
            const big = angle > 180 ? 1 : 0;
            const d = `M${n(x)} ${n(y)} L${n(x0)} ${n(y0)} A${n(r)} ${n(r)} 0 ${big} 1 ${n(x1)} ${n(y1)} Z`;
            parts.push(`<path d="${d}" ${stroke({tint: o?.tint, width: 1})} opacity="0.85"/>`);
            parts.push(`<path d="${d}" fill="${o?.tint ?? tint}" opacity="0.08"/>`);
            const tol = px(6);
            const core = px(8);
            // 身体的角度放宽了 4°，外接框也按放宽后的扇形算，不然贴着边的那一条命中会被早出漏掉
            body((Math.PI * r * r * angle) / 360, wedgeRect(x, y, r, angle + 8, dir, Math.max(tol, core)), pt => {
                const d2 = Math.hypot(pt.x - x, pt.y - y);
                if (d2 > r + tol) {
                    return false;
                }
                if (d2 <= core) {
                    return true;
                }
                const at = (Math.atan2(pt.y - y, pt.x - x) * 180) / Math.PI;
                return angleDiff(at, dir) <= angle / 2 + 4;
            });
        },
        line: (x1, y1, x2, y2, o) => {
            parts.push(`<line x1="${n(x1)}" y1="${n(y1)}" x2="${n(x2)}" y2="${n(y2)}" ${stroke(o)}/>`);
            extendPt(x1, y1, 0);
            extendPt(x2, y2, 0);
        },
        path: (d, o) => {
            shape(esc(d), o);
            if (box) {
                extend(pathRect(d));
            }
        },
        dot: (x, y, o) => {
            parts.push(`<circle cx="${n(x)}" cy="${n(y)}" r="${n(px(3))}" fill="${o?.tint ?? tint}" opacity="0.6"/>`);
            const r = px(8);
            body(r * r, {x0: x - r, y0: y - r, x1: x + r, y1: y + r}, pt => Math.hypot(pt.x - x, pt.y - y) <= r);
        },
        handle: (rawId, x, y, o) => {
            const id = idPrefix + rawId;
            const shp = o?.shape ?? 'square';
            const t = o?.tint ?? tint;
            const size = shp === 'big' ? px(6) : px(4.5);
            const cursor = locked ? 'default' : o?.cursor ?? 'grab';
            if (shp === 'square') {
                parts.push(`<rect x="${n(x - size)}" y="${n(y - size)}" width="${n(size * 2)}" height="${n(size * 2)}" rx="${n(px(2))}" fill="#fff" stroke="${t}" stroke-width="${n(px(1.5))}" data-handle="${esc(id)}" style="cursor:${cursor}"/>`);
            } else {
                parts.push(`<circle cx="${n(x)}" cy="${n(y)}" r="${n(size)}" fill="#fff" stroke="${t}" stroke-width="${n(px(1.5))}" data-handle="${esc(id)}" style="cursor:${cursor}"/>`);
            }
            const r = shp === 'big' ? px(12) : px(9);
            extendPt(x, y, r);
            if (!locked) {
                hits.push(o?.cursor ? {id, x, y, r, cursor: o.cursor} : {id, x, y, r});
            }
        },
        label: (x, y, text, o) => {
            const size = px(11);
            parts.push(`<text x="${n(x + size)}" y="${n(y + px(4))}" fill="${o?.tint ?? tint}" font-size="${n(size)}" font-family="Segoe UI, PingFang SC, Microsoft YaHei, sans-serif">${esc(text)}</text>`);
            if (box) {
                // 没有度量文字的地方，按字数估：汉字一个字宽，拉丁字母六成
                let w = 0;
                for (let i = 0; i < text.length; i++) {
                    w += text.charCodeAt(i) > 255 ? size : size * 0.6;
                }
                growRect(box, x + size, y - px(8));
                growRect(box, x + size + w, y + px(4));
            }
        },
        trail: (points, o) => {
            if (points.length < 2) {
                return;
            }
            const d = points.map((p, i) => `${i ? 'L' : 'M'}${n(p.x)} ${n(p.y)}`).join(' ');
            parts.push(`<path d="${d}" ${stroke({tint: o?.tint, dash: true, width: 1.5})} opacity="0.7"/>`);
            for (const p of points) {
                parts.push(`<circle cx="${n(p.x)}" cy="${n(p.y)}" r="${n(px(3))}" fill="${o?.tint ?? tint}" opacity="0.45"/>`);
            }
            if (box) {
                extend(pointsRect(points, px(3)));
            }
        },
        outline: (points, o) => {
            if (points.length < 2) {
                return;
            }
            const closed = o?.closed !== false;
            const d = points.map((p, i) => `${i ? 'L' : 'M'}${n(p.x)} ${n(p.y)}`).join(' ') + (closed ? ' Z' : '');
            parts.push(`<path d="${d}" ${stroke({tint: o?.tint, width: 1.5, warn: o?.warn, dash: o?.dash})}/>`);
            const pts = [...points];
            if (closed && pts.length >= 3) {
                polygonBody(pts);
            } else {
                const tol = px(6);
                body(tol * pts.length * 10, pointsRect(pts, tol), pt => nearPolyline(pts, pt, tol, closed));
            }
        },
        nodes: (points, o) => {
            points.forEach((p, i) => g.handle(`${o?.idPrefix ?? 'node'}:${i}`, p.x, p.y, {shape: 'round', tint: o?.tint}));
        },
        rect: (x, y, w, h, angleDeg, o) => {
            const rad = (angleDeg * Math.PI) / 180;
            const hw = w / 2;
            const hh = h / 2;
            const pts = [rot(x, y, -hw, -hh, rad), rot(x, y, hw, -hh, rad), rot(x, y, hw, hh, rad), rot(x, y, -hw, hh, rad)];
            shape(pts.map((p, i) => `${i ? 'L' : 'M'}${n(p.x)} ${n(p.y)}`).join(' ') + ' Z', o);
            polygonBody(pts);
        },
        stadium: (x, y, w, h, angleDeg, o) => {
            const rad = (angleDeg * Math.PI) / 180;
            const r = Math.min(w, h) / 2;
            // 直段沿长边：两个圆心在中心两侧 ±half 处
            const along = w >= h;
            const half = Math.max(0, (along ? w : h) / 2 - r);
            const c0 = along ? rot(x, y, -half, 0, rad) : rot(x, y, 0, -half, rad);
            const c1 = along ? rot(x, y, half, 0, rad) : rot(x, y, 0, half, rad);
            // 直段方向的法线：圆弧从一侧切点画到另一侧切点
            const nx = along ? -Math.sin(rad) : Math.cos(rad);
            const ny = along ? Math.cos(rad) : Math.sin(rad);
            const p0 = {x: c0.x + nx * r, y: c0.y + ny * r};
            const p1 = {x: c1.x + nx * r, y: c1.y + ny * r};
            const p2 = {x: c1.x - nx * r, y: c1.y - ny * r};
            const p3 = {x: c0.x - nx * r, y: c0.y - ny * r};
            const arc = `A${n(r)} ${n(r)} 0 0 ${along ? 0 : 1}`;
            shape(`M${n(p0.x)} ${n(p0.y)} L${n(p1.x)} ${n(p1.y)} ${arc} ${n(p2.x)} ${n(p2.y)} L${n(p3.x)} ${n(p3.y)} ${arc} ${n(p0.x)} ${n(p0.y)} Z`, o);
            const tol = px(6);
            const bbox = emptyRect();
            growRect(bbox, c0.x, c0.y, r + tol);
            growRect(bbox, c1.x, c1.y, r + tol);
            // 身体 = 到中轴线段的距离不超过 r（外加边线容差）
            const dx = c1.x - c0.x;
            const dy = c1.y - c0.y;
            const len2 = dx * dx + dy * dy || 1;
            body(Math.PI * r * r + 2 * r * half * 2, bbox, pt => {
                const t = Math.max(0, Math.min(1, ((pt.x - c0.x) * dx + (pt.y - c0.y) * dy) / len2));
                return Math.hypot(pt.x - (c0.x + t * dx), pt.y - (c0.y + t * dy)) <= r + tol;
            });
        }
    };

    return {
        g,
        scope: (id, opts) => {
            closeScope();
            if (id) {
                current = id;
                locked = Boolean(opts?.locked);
                box = emptyRect();
                parts.push(`<g data-scope="${esc(id)}"${locked ? ' data-locked="1"' : ''}>`);
            }
        },
        prefix: p => {
            idPrefix = p;
        },
        done: () => {
            closeScope();
            return {svg: parts.join(''), hits, bodies, bounds};
        }
    };
};

/** 命中测试：最近的那个手柄。 */
export const hitAt = (hits: readonly Hit[], pt: Point): Hit | null => {
    let best: Hit | null = null;
    let bestD = Infinity;
    for (const h of hits) {
        const dx = h.x - pt.x;
        const dy = h.y - pt.y;
        if (dx > h.r || dx < -h.r || dy > h.r || dy < -h.r) {
            continue;
        }
        const d = Math.hypot(dx, dy);
        if (d <= h.r && d < bestD) {
            best = h;
            bestD = d;
        }
    }
    return best;
};

/** 点在谁的身体上：几个叠着时取最小的那个。 */
export const bodyAt = (bodies: readonly Body[], pt: Point): Body | null => {
    let best: Body | null = null;
    for (const b of bodies) {
        if ((!best || b.area < best.area) && inRect(b.bbox, pt) && b.test(pt)) {
            best = b;
        }
    }
    return best;
};

/** 点在哪些身体上：按面积从小到大，Alt 点击在叠着的几件里轮着选就靠这个。 */
export const bodiesAt = (bodies: readonly Body[], pt: Point): Body[] => {
    const out: Body[] = [];
    for (const b of bodies) {
        if (inRect(b.bbox, pt) && b.test(pt)) {
            out.push(b);
        }
    }
    return out.sort((a, b) => a.area - b.area);
};

/** 挂点那个十字：不属于任何引擎，是画布的基础设施，所以放在这儿而不是扩展里。 */
export const anchorGlyph = (g: Gizmo, id: string, x: number, y: number, name: string, selected: boolean, scale: number): void => {
    const tint = 'var(--g-eng-anchor)';
    const s = 8 / scale;
    g.line(x - s, y, x + s, y, {tint});
    g.line(x, y - s, x, y + s, {tint});
    g.ring(x, y, 4.5 / scale, {tint});
    if (selected) {
        g.label(x, y, name, {tint});
    }
    g.handle(`anchor:${id}`, x, y, {shape: 'round', tint});
};
