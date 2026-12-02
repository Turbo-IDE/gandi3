import {Vec, cubicSplit, distance, vec} from './geom';
import {Anchor, PathData, SubPath, segment} from './path';

/**
 * Editing a path's points.
 *
 * All of these return a new path, sharing the sub-paths they did not touch,
 * for the same reason the document does: undo is a stack of references.
 *
 * The subtle part throughout is the handle either side of an anchor. A smooth
 * point's two handles are one straight line through it, so moving one has to
 * move the other; a corner's are independent. Getting that wrong is what makes
 * a node editor feel broken, and it is why `join` is stored per anchor rather
 * than inferred each time.
 */

const replaceSub = (
    path: PathData, index: number, sub: SubPath
): PathData => ({
    subPaths: path.subPaths.map((s, i) => (i === index ? sub : s))
});

const replaceAnchor = (
    path: PathData, sub: number, index: number, anchor: Anchor
): PathData => replaceSub(path, sub, {
    ...path.subPaths[sub],
    anchors: path.subPaths[sub].anchors.map((a, i) => (i === index ? anchor : a))
});

export const moveAnchor = (
    path: PathData, sub: number, index: number, to: Vec
): PathData => {
    const anchor = path.subPaths[sub]?.anchors[index];
    if (!anchor) {
        return path;
    }
    // The handles are stored relative to the anchor, so they come along.
    return replaceAnchor(path, sub, index, {...anchor, at: to});
};

/**
 * Move one handle, taking the other with it when the point is smooth.
 *
 * `free` is the Alt-drag: it breaks the symmetry and leaves a corner, which is
 * how every editor lets you put a kink in a curve without first changing the
 * point's type.
 */
export const moveHandle = (
    path: PathData, sub: number, index: number,
    which: 'in' | 'out', to: Vec, free = false
): PathData => {
    const anchor = path.subPaths[sub]?.anchors[index];
    if (!anchor) {
        return path;
    }
    const offset = vec(to.x - anchor.at.x, to.y - anchor.at.y);
    const other = which === 'in' ? 'out' : 'in';

    if (free || anchor.join === 'sharp') {
        return replaceAnchor(path, sub, index, {
            ...anchor, [which]: offset, join: 'sharp'
        });
    }

    const length = Math.hypot(offset.x, offset.y);
    if (length < 1e-9) {
        return replaceAnchor(path, sub, index, {...anchor, [which]: offset});
    }

    if (anchor.join === 'tangent') {
        // Opposite direction, but each side keeps its own length.
        const otherLength = Math.hypot(anchor[other].x, anchor[other].y);
        return replaceAnchor(path, sub, index, {
            ...anchor,
            [which]: offset,
            [other]: vec(
                (-offset.x / length) * otherLength,
                (-offset.y / length) * otherLength
            )
        });
    }

    // Smooth: the mirror image.
    return replaceAnchor(path, sub, index, {
        ...anchor, [which]: offset, [other]: vec(-offset.x, -offset.y)
    });
};

/**
 * Insert a point partway along a segment, keeping the shape exactly.
 *
 * De Casteljau gives the two curves either side of `t` whose union *is* the
 * original curve, so the outline does not move at all -- which is what the
 * user expects when they click on a line to add a point to it. The handles of
 * the two neighbours have to be updated too: splitting shortens them.
 */
export const insertAnchor = (
    path: PathData, sub: number, index: number, t: number
): {path: PathData; index: number} => {
    const source = path.subPaths[sub];
    if (!source) {
        return {path, index: -1};
    }
    const anchors = source.anchors;
    const from = anchors[index];
    const next = anchors[(index + 1) % anchors.length];
    if (!from || !next) {
        return {path, index: -1};
    }

    const [left, right] = cubicSplit(segment(from, next), t);

    const made: Anchor = {
        at: left.p1,
        in: vec(left.c1.x - left.p1.x, left.c1.y - left.p1.y),
        out: vec(right.c0.x - right.p0.x, right.c0.y - right.p0.y),
        join: 'smooth'
    };
    const updatedFrom: Anchor = {
        ...from,
        out: vec(left.c0.x - from.at.x, left.c0.y - from.at.y)
    };
    const updatedNext: Anchor = {
        ...next,
        in: vec(right.c1.x - next.at.x, right.c1.y - next.at.y)
    };

    const out = [...anchors];
    out[index] = updatedFrom;
    out[(index + 1) % anchors.length] = updatedNext;
    out.splice(index + 1, 0, made);

    return {
        path: replaceSub(path, sub, {...source, anchors: out}),
        index: index + 1
    };
};

/**
 * Remove a point.
 *
 * The neighbours' handles are stretched to cover the gap, which keeps the
 * curve roughly where it was rather than letting it snap flat -- a proper
 * refit would solve for the least-squares curve through the removed span, and
 * is worth doing later; this is the approximation every editor ships first and
 * is much better than nothing.
 *
 * A sub-path down to one point is not a shape, so it goes.
 */
export const deleteAnchor = (
    path: PathData, sub: number, index: number
): PathData => {
    const source = path.subPaths[sub];
    if (!source) {
        return path;
    }
    const anchors = source.anchors;
    if (anchors.length <= 2) {
        return {subPaths: path.subPaths.filter((_, i) => i !== sub)};
    }

    const before = anchors[(index - 1 + anchors.length) % anchors.length];
    const after = anchors[(index + 1) % anchors.length];
    const gone = anchors[index];

    const out = anchors.filter((_, i) => i !== index);
    // Lengthen the surviving handles by roughly what the removed point spanned.
    const stretch = (a: Anchor, towards: Vec, which: 'in' | 'out'): Anchor => {
        const handle = a[which];
        if (handle.x === 0 && handle.y === 0) {
            return a;
        }
        const was = distance(a.at, gone.at);
        const now = distance(a.at, towards);
        if (was < 1e-9) {
            return a;
        }
        const factor = Math.min(3, now / was);
        return {...a, [which]: vec(handle.x * factor, handle.y * factor)};
    };

    const beforeIndex = out.indexOf(before);
    const afterIndex = out.indexOf(after);
    if (beforeIndex !== -1) {
        out[beforeIndex] = stretch(before, after.at, 'out');
    }
    if (afterIndex !== -1) {
        out[afterIndex] = stretch(after, before.at, 'in');
    }

    return replaceSub(path, sub, {...source, anchors: out});
};

/**
 * Switch a point between a corner and a smooth point.
 *
 * Making a corner smooth has to invent handles, since a corner usually has
 * none: they point along the line between the two neighbours, at a third of
 * the distance, which is the standard construction and gives a curve that
 * looks like it was always meant to be there.
 */
export const setJoin = (
    path: PathData, sub: number, index: number, join: Anchor['join']
): PathData => {
    const source = path.subPaths[sub];
    const anchor = source?.anchors[index];
    if (!anchor) {
        return path;
    }
    if (join === 'sharp') {
        return replaceAnchor(path, sub, index, {...anchor, in: vec(0, 0), out: vec(0, 0), join});
    }

    const anchors = source.anchors;
    const hasIn = anchor.in.x !== 0 || anchor.in.y !== 0;
    const hasOut = anchor.out.x !== 0 || anchor.out.y !== 0;

    if (hasIn || hasOut) {
        // Already curved: make the two agree, keeping the longer one's line.
        const lead = hasOut ? anchor.out : vec(-anchor.in.x, -anchor.in.y);
        return replaceAnchor(path, sub, index, {
            ...anchor, out: lead, in: vec(-lead.x, -lead.y), join
        });
    }

    const before = anchors[(index - 1 + anchors.length) % anchors.length];
    const after = anchors[(index + 1) % anchors.length];
    const along = vec(after.at.x - before.at.x, after.at.y - before.at.y);
    const length = Math.hypot(along.x, along.y);
    if (length < 1e-9) {
        return replaceAnchor(path, sub, index, {...anchor, join});
    }
    const reach = Math.min(
        distance(anchor.at, before.at), distance(anchor.at, after.at)
    ) / 3;
    const unit = vec(along.x / length, along.y / length);
    return replaceAnchor(path, sub, index, {
        ...anchor,
        out: vec(unit.x * reach, unit.y * reach),
        in: vec(-unit.x * reach, -unit.y * reach),
        join
    });
};

/** Add a point to the end of an open sub-path; the pen tool's main move. */
export const appendAnchor = (
    path: PathData, sub: number, anchor: Anchor
): PathData => {
    const source = path.subPaths[sub];
    if (!source) {
        return {subPaths: [...path.subPaths, {anchors: [anchor], closed: false}]};
    }
    return replaceSub(path, sub, {...source, anchors: [...source.anchors, anchor]});
};

export const closeSubPath = (path: PathData, sub: number): PathData => {
    const source = path.subPaths[sub];
    if (!source || source.closed) {
        return path;
    }
    return replaceSub(path, sub, {...source, closed: true});
};

/** Whether a sub-path is worth keeping: two points, or one that is closed. */
export const isDrawable = (sub: SubPath): boolean =>
    sub.anchors.length >= 2;

export const pruneEmpty = (path: PathData): PathData => {
    const kept = path.subPaths.filter(isDrawable);
    return kept.length === path.subPaths.length ? path : {subPaths: kept};
};
