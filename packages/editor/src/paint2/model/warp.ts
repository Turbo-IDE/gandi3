import {Vec, vec} from './geom';
import {Anchor, PathData} from './path';

/**
 * 封套变形:按路径的包围盒把它整体弯一下 —— 弧形、波浪、膨胀。
 *
 * 每个点先归一化到包围盒里的 (u,v)(u 横 0..1,v 竖 0..1),按变形函数挪位置。手柄
 * 是相对锚点的向量,做法是把手柄的绝对端点也变形,再减回锚点得到新手柄,这样曲线
 * 跟着弯而不是保持原样。变形是非线性的,手柄只是近似,但视觉上够顺。
 */

export type Warp = 'arch' | 'wave' | 'bulge';

interface Box {
    minX: number;
    minY: number;
    w: number;
    h: number;
}

const boxOf = (path: PathData): Box | null => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const sub of path.subPaths) {
        for (const a of sub.anchors) {
            for (const p of [a.at, {x: a.at.x + a.in.x, y: a.at.y + a.in.y},
                {x: a.at.x + a.out.x, y: a.at.y + a.out.y}]) {
                minX = Math.min(minX, p.x);
                minY = Math.min(minY, p.y);
                maxX = Math.max(maxX, p.x);
                maxY = Math.max(maxY, p.y);
            }
        }
    }
    if (!Number.isFinite(minX) || maxX - minX < 1e-6 || maxY - minY < 1e-6) {
        return null;
    }
    return {minX, minY, w: maxX - minX, h: maxY - minY};
};

const warpPoint = (p: Vec, box: Box, mode: Warp, amount: number): Vec => {
    const u = (p.x - box.minX) / box.w;
    const cy = box.minY + (box.h / 2);
    if (mode === 'arch') {
        return vec(p.x, p.y - (amount * box.h * Math.sin(Math.PI * u)));
    }
    if (mode === 'wave') {
        return vec(p.x, p.y + (amount * box.h * 0.5 * Math.sin(2 * Math.PI * u)));
    }
    // bulge:中间竖向鼓起(正)或收窄(负)。
    return vec(p.x, cy + ((p.y - cy) * (1 + (amount * Math.sin(Math.PI * u)))));
};

export const warpPath = (path: PathData, mode: Warp, amount: number): PathData => {
    const box = boxOf(path);
    if (!box || amount === 0) {
        return path;
    }
    const move = (p: Vec): Vec => warpPoint(p, box, mode, amount);
    return {
        subPaths: path.subPaths.map(sub => ({
            closed: sub.closed,
            anchors: sub.anchors.map((a): Anchor => {
                const at = move(a.at);
                const inAbs = move(vec(a.at.x + a.in.x, a.at.y + a.in.y));
                const outAbs = move(vec(a.at.x + a.out.x, a.at.y + a.out.y));
                return {
                    at,
                    in: vec(inAbs.x - at.x, inAbs.y - at.y),
                    out: vec(outAbs.x - at.x, outAbs.y - at.y),
                    join: a.join
                };
            })
        }))
    };
};
