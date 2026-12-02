import {Anchor, PathData, SubPath} from './path';
import {Vec, distance, vec} from './geom';
import {TextNode} from './doc';
import {flattenSub} from './pathFx';
import {outlineText} from './glyphs';

/**
 * 文字沿路径:把一段文字的字形一个个摆到一条路径上,每个字沿着路径方向转。
 *
 * 路径先拍成折线、按弧长参数化;每个字的原点落在它对应的弧长位置,整字按那一点
 * 的切线方向刚性旋转(逐字刚性,是最常见的文字绕路径做法)。字形轮廓和每个字的推进
 * 宽度取自 model/glyphs(和屏幕上画的是同一个字形,缺字照样回退),原点在基线 y=0,
 * 所以旋转+平移后基线正好贴着路径走。
 *
 * 取路径第一条子路径当轨迹。有字取不到字形(屏幕上本来就是方框)时返回 null。
 */

const pointAngleAt = (
    pts: Vec[], cum: number[], d: number
): {point: Vec; angle: number} => {
    const total = cum[cum.length - 1];
    const dist = Math.max(0, Math.min(total, d));
    let i = 1;
    while (i < cum.length - 1 && cum[i] < dist) {
        i++;
    }
    const a = pts[i - 1];
    const b = pts[i];
    const segLen = cum[i] - cum[i - 1];
    const t = segLen < 1e-9 ? 0 : (dist - cum[i - 1]) / segLen;
    return {
        point: vec(a.x + ((b.x - a.x) * t), a.y + ((b.y - a.y) * t)),
        angle: Math.atan2(b.y - a.y, b.x - a.x)
    };
};

export const textOnPath = async (text: TextNode, path: PathData): Promise<PathData | null> => {
    const track = path.subPaths[0];
    if (!track || track.anchors.length < 2) {
        return null;
    }
    // 轨迹折线 + 累计弧长。
    const pts = flattenSub(track, 0.5);
    if (pts.length < 2) {
        return null;
    }
    const cum = [0];
    for (let i = 1; i < pts.length; i++) {
        cum.push(cum[i - 1] + distance(pts[i - 1], pts[i]));
    }
    const total = cum[cum.length - 1];

    const line = text.text.replace(/\n/g, ' ');
    const {lines, missing} = await outlineText({...text, text: line});
    const laid = lines[0];
    if (!laid || missing.length > 0) {
        return null;
    }
    const width = laid.width;
    let cursor = 0;
    if (text.align === 'center') {
        cursor = (total - width) / 2;
    } else if (text.align === 'right') {
        cursor = total - width;
    }

    const subPaths: SubPath[] = [];
    for (const cluster of laid.clusters) {
        const start = cursor;
        cursor += cluster.advance;
        if (cluster.subPaths.length === 0) {
            continue;
        }
        if (start > total) {
            break;
        }
        const {point, angle} = pointAngleAt(pts, cum, Math.max(0, start));
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        // 这个字的轮廓原点在基线 y=0,刚性旋转+平移到路径上。
        for (const sub of cluster.subPaths) {
            const place = (v: Vec): Vec => vec(
                point.x + ((v.x * cos) - (v.y * sin)),
                point.y + ((v.x * sin) + (v.y * cos))
            );
            const rot = (v: Vec): Vec => vec((v.x * cos) - (v.y * sin), (v.x * sin) + (v.y * cos));
            const anchors: Anchor[] = sub.anchors.map(a => ({
                at: place(a.at),
                in: rot(a.in),
                out: rot(a.out),
                join: a.join
            }));
            subPaths.push({anchors, closed: sub.closed});
        }
    }
    if (subPaths.length === 0) {
        return null;
    }
    return {subPaths};
};
