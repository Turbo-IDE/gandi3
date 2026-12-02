/**
 * 贴进来的一组脚本落在哪儿：尽量就是指针下面，压到已有的脚本就往下让。
 *
 * 纯几何，不碰积木库，单测直接喂矩形。
 */

export interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

const overlaps = (a: Rect, b: Rect, gap: number): boolean =>
    a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/**
 * 把 box 平移到不压住 occupied 里任何一块的地方，返回要挪的距离。
 *
 * 没压住就是 (0, 0)。压住了：落到压住它的那一块的正下方，再查一遍，一直让到没人压
 * 为止；让了 maxTries 次还不行（下面排得满满的），直接放到所有已有内容的最下面。
 * 只往下让，不往右：脚本是从上往下读的，往下让的位置用户不用横向找。
 */
export const freeShift = (box: Rect, occupied: Rect[], gap = 24, maxTries = 64): {dx: number; dy: number} => {
    let top = box.y;
    for (let i = 0; i < maxTries; i++) {
        const probe = {...box, y: top};
        const hit = occupied.filter(rect => overlaps(probe, rect, gap)).sort((a, b) => b.y + b.h - (a.y + a.h))[0];
        if (!hit) return {dx: 0, dy: top - box.y};
        top = hit.y + hit.h + gap;
    }
    const bottom = Math.max(...occupied.map(rect => rect.y + rect.h));
    return {dx: 0, dy: Math.max(top, bottom + gap) - box.y};
};

/** 一批矩形的外接框；空的就是 null。 */
export const unionOf = (rects: Rect[]): Rect | null => {
    if (!rects.length) return null;
    const left = Math.min(...rects.map(rect => rect.x));
    const top = Math.min(...rects.map(rect => rect.y));
    const right = Math.max(...rects.map(rect => rect.x + rect.w));
    const bottom = Math.max(...rects.map(rect => rect.y + rect.h));
    return {x: left, y: top, w: right - left, h: bottom - top};
};
