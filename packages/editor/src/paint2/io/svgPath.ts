import {Vec, vec} from '../model/geom';
import {Anchor, PathData, SubPath} from '../model/path';

/**
 * SVG's `d` attribute, in and out.
 *
 * The document stores anchors with a handle either side (see model/path); `d`
 * is a list of commands. This is the conversion, and it is the one place in
 * the editor that has to know about every SVG command -- arcs, quadratics,
 * smooth continuations, relative forms and the rest. Everything above works
 * with cubics only.
 */

/* Parsing ---------------------------------------------------------------- */

/**
 * Split a `d` into commands.
 *
 * The grammar is looser than it looks: numbers may be separated by commas, by
 * spaces, by neither when the sign makes it unambiguous (`10-5`), and an
 * exponent may contain a sign of its own (`1e-5`). A regex for numbers rather
 * than splitting on separators is what copes with all three.
 */
const NUMBER = /[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/g;
const NUMBER_AT = /[+-]?(?:\d*\.\d+|\d+\.?)(?:[eE][+-]?\d+)?/y;
const SEP_AT = /[\s,]*/y;

/**
 * Parse arguments for SVG elliptical arc (`A` / `a`) commands.
 *
 * Per the SVG path grammar, `large-arc-flag` and `sweep-flag` (positions 3 and 4
 * of each 7-arg tuple) are single-character `'0'` or `'1'` flags and may be
 * immediately followed by the next flag or coordinate with no separator
 * (e.g. `a161.5 161.5 0 01-29.7 10` or `a10 10 0 0110 10`). A plain number
 * regex swallows `01` or `0110` as one number and corrupts the rest of the path.
 */
const parseArcArgs = (rest: string): number[] => {
    const args: number[] = [];
    let i = 0;
    const len = rest.length;
    const skipSep = (): void => {
        SEP_AT.lastIndex = i;
        SEP_AT.exec(rest);
        i = SEP_AT.lastIndex;
    };
    while (i < len) {
        skipSep();
        if (i >= len) {
            break;
        }
        const slot = args.length % 7;
        if (slot === 3 || slot === 4) {
            const ch = rest[i];
            if (ch !== '0' && ch !== '1') {
                break;
            }
            args.push(ch === '1' ? 1 : 0);
            i += 1;
        } else {
            NUMBER_AT.lastIndex = i;
            const m = NUMBER_AT.exec(rest);
            if (!m) {
                break;
            }
            args.push(Number(m[0]));
            i = NUMBER_AT.lastIndex;
        }
    }
    return args;
};

interface Command {
    op: string;
    args: number[];
}

const tokenise = (d: string): Command[] => {
    const out: Command[] = [];
    // Commands are single letters; everything between two of them is numbers.
    const parts = d.match(/[MmLlHhVvCcSsQqTtAaZz][^MmLlHhVvCcSsQqTtAaZz]*/g);
    if (!parts) {
        return out;
    }
    for (const part of parts) {
        const op = part[0];
        const rest = part.slice(1);
        const args = op === 'a' || op === 'A'
            ? parseArcArgs(rest)
            : (rest.match(NUMBER) ?? []).map(Number);
        out.push({op, args});
    }
    return out;
};

/** How many numbers each command takes; a command may repeat its arguments. */
const ARITY: Record<string, number> = {
    m: 2, l: 2, h: 1, v: 1, c: 6, s: 4, q: 4, t: 2, a: 7, z: 0
};

/**
 * An elliptical arc as up to four cubics.
 *
 * Scratch's own costumes have no arcs, but pasted and imported SVGs do, and a
 * dropped arc is a hole in the shape. The maths is the SVG spec's endpoint-to-
 * centre conversion; the split into at most quarter-turns is what keeps a
 * cubic a good approximation of a circular sweep.
 */
const arcToCubics = (
    from: Vec, rx: number, ry: number, rotation: number,
    largeArc: boolean, sweep: boolean, to: Vec
): {c0: Vec; c1: Vec; to: Vec}[] => {
    if (rx === 0 || ry === 0) {
        return [{c0: from, c1: to, to}];
    }
    const phi = (rotation * Math.PI) / 180;
    const cos = Math.cos(phi);
    const sin = Math.sin(phi);

    const dx = (from.x - to.x) / 2;
    const dy = (from.y - to.y) / 2;
    const x1 = (cos * dx) + (sin * dy);
    const y1 = (-sin * dx) + (cos * dy);

    let ax = Math.abs(rx);
    let ay = Math.abs(ry);
    // The spec's correction for radii too small to span the two points.
    const lambda = ((x1 * x1) / (ax * ax)) + ((y1 * y1) / (ay * ay));
    if (lambda > 1) {
        const root = Math.sqrt(lambda);
        ax *= root;
        ay *= root;
    }

    const sign = largeArc === sweep ? -1 : 1;
    const numerator = (ax * ax * ay * ay) - (ax * ax * y1 * y1) - (ay * ay * x1 * x1);
    const denominator = (ax * ax * y1 * y1) + (ay * ay * x1 * x1);
    const factor = sign * Math.sqrt(Math.max(0, numerator / denominator));
    const cx1 = (factor * ax * y1) / ay;
    const cy1 = (-factor * ay * x1) / ax;

    const cx = (cos * cx1) - (sin * cy1) + ((from.x + to.x) / 2);
    const cy = (sin * cx1) + (cos * cy1) + ((from.y + to.y) / 2);

    const angle = (ux: number, uy: number, vx: number, vy: number): number => {
        const dot = (ux * vx) + (uy * vy);
        const len = Math.hypot(ux, uy) * Math.hypot(vx, vy);
        let a = Math.acos(Math.min(1, Math.max(-1, dot / (len || 1))));
        if ((ux * vy) - (uy * vx) < 0) {
            a = -a;
        }
        return a;
    };

    const start = angle(1, 0, (x1 - cx1) / ax, (y1 - cy1) / ay);
    let sweepAngle = angle(
        (x1 - cx1) / ax, (y1 - cy1) / ay,
        (-x1 - cx1) / ax, (-y1 - cy1) / ay
    );
    if (!sweep && sweepAngle > 0) {
        sweepAngle -= Math.PI * 2;
    } else if (sweep && sweepAngle < 0) {
        sweepAngle += Math.PI * 2;
    }

    const pieces = Math.max(1, Math.ceil(Math.abs(sweepAngle) / (Math.PI / 2)));
    const step = sweepAngle / pieces;
    // The handle length that makes a cubic match a circular arc of `step`.
    const k = (4 / 3) * Math.tan(step / 4);

    const out: {c0: Vec; c1: Vec; to: Vec}[] = [];
    let theta = start;
    for (let i = 0; i < pieces; i++) {
        const next = theta + step;
        const onEllipse = (t: number): Vec => vec(
            cx + (ax * Math.cos(t) * cos) - (ay * Math.sin(t) * sin),
            cy + (ax * Math.cos(t) * sin) + (ay * Math.sin(t) * cos)
        );
        const derivative = (t: number): Vec => vec(
            (-ax * Math.sin(t) * cos) - (ay * Math.cos(t) * sin),
            (-ax * Math.sin(t) * sin) + (ay * Math.cos(t) * cos)
        );
        const p1 = onEllipse(theta);
        const p2 = onEllipse(next);
        const d1 = derivative(theta);
        const d2 = derivative(next);
        out.push({
            c0: vec(p1.x + (k * d1.x), p1.y + (k * d1.y)),
            c1: vec(p2.x - (k * d2.x), p2.y - (k * d2.y)),
            to: i === pieces - 1 ? to : p2
        });
        theta = next;
    }
    return out;
};

/**
 * Parse a `d` into sub-paths of anchors.
 *
 * Handles are collected as the commands arrive: the control point leaving a
 * point comes from the curve after it, the one arriving from the curve before,
 * so each anchor is finished only once the next command has been read.
 */
export const parsePath = (d: string): PathData => {
    const subPaths: SubPath[] = [];
    let anchors: Anchor[] = [];
    let closed = false;
    let cursor = vec(0, 0);
    let startOfSub = vec(0, 0);
    // The reflection point for S and T, in absolute coordinates.
    let lastControl: Vec | null = null;
    let lastOp = '';

    const flush = (): void => {
        if (anchors.length > 0) {
            subPaths.push({anchors, closed});
        }
        anchors = [];
        closed = false;
    };

    const push = (at: Vec): Anchor => {
        const a: Anchor = {at, in: vec(0, 0), out: vec(0, 0), join: 'sharp'};
        anchors.push(a);
        return a;
    };

    /** Record a curve ending at `to`, with absolute control points. */
    const curveTo = (c0: Vec, c1: Vec, to: Vec): void => {
        const previous = anchors[anchors.length - 1];
        if (previous) {
            previous.out = vec(c0.x - previous.at.x, c0.y - previous.at.y);
        }
        const next = push(to);
        next.in = vec(c1.x - to.x, c1.y - to.y);
        cursor = to;
    };

    for (const {op, args} of tokenise(d)) {
        const lower = op.toLowerCase();
        const relative = op !== op.toUpperCase();
        const arity = ARITY[lower] ?? 0;

        if (lower === 'z') {
            closed = true;
            /*
             * A closed sub-path's last anchor is the first one again in the
             * command list, but the same point twice in the anchor list would
             * show as a node on top of another node. So it is dropped, and the
             * handle it carried is moved onto the anchor it duplicates.
             */
            if (anchors.length > 1) {
                const last = anchors[anchors.length - 1];
                const first = anchors[0];
                if (Math.abs(last.at.x - first.at.x) < 1e-9 &&
                    Math.abs(last.at.y - first.at.y) < 1e-9) {
                    first.in = last.in;
                    anchors.pop();
                }
            }
            flush();
            cursor = startOfSub;
            lastControl = null;
            lastOp = lower;
            continue;
        }

        // A command may carry several sets of arguments; after the first, an
        // `m` continues as `l`, which is the one special case in the spec.
        let first = true;
        for (let i = 0; i + arity <= args.length || (arity === 0 && first); i += arity) {
            const n = args.slice(i, i + arity);
            const abs = (x: number, y: number): Vec =>
                (relative ? vec(cursor.x + x, cursor.y + y) : vec(x, y));

            let effective = lower;
            if (lower === 'm' && !first) {
                effective = 'l';
            }

            switch (effective) {
            case 'm': {
                flush();
                cursor = abs(n[0], n[1]);
                startOfSub = cursor;
                push(cursor);
                lastControl = null;
                break;
            }
            case 'l': {
                cursor = abs(n[0], n[1]);
                push(cursor);
                lastControl = null;
                break;
            }
            case 'h': {
                cursor = relative ? vec(cursor.x + n[0], cursor.y) : vec(n[0], cursor.y);
                push(cursor);
                lastControl = null;
                break;
            }
            case 'v': {
                cursor = relative ? vec(cursor.x, cursor.y + n[0]) : vec(cursor.x, n[0]);
                push(cursor);
                lastControl = null;
                break;
            }
            case 'c': {
                const c0 = abs(n[0], n[1]);
                const c1 = abs(n[2], n[3]);
                const to = abs(n[4], n[5]);
                curveTo(c0, c1, to);
                lastControl = c1;
                break;
            }
            case 's': {
                // The first control point mirrors the previous curve's last.
                const c0 = lastControl && 'cs'.includes(lastOp)
                    ? vec((2 * cursor.x) - lastControl.x, (2 * cursor.y) - lastControl.y)
                    : cursor;
                const c1 = abs(n[0], n[1]);
                const to = abs(n[2], n[3]);
                curveTo(c0, c1, to);
                lastControl = c1;
                break;
            }
            case 'q': {
                const q = abs(n[0], n[1]);
                const to = abs(n[2], n[3]);
                // A quadratic is a cubic whose handles are two thirds of the
                // way to the single control point.
                curveTo(
                    vec(cursor.x + ((2 / 3) * (q.x - cursor.x)),
                        cursor.y + ((2 / 3) * (q.y - cursor.y))),
                    vec(to.x + ((2 / 3) * (q.x - to.x)),
                        to.y + ((2 / 3) * (q.y - to.y))),
                    to
                );
                lastControl = q;
                break;
            }
            case 't': {
                const q: Vec = lastControl && 'qt'.includes(lastOp)
                    ? vec((2 * cursor.x) - lastControl.x, (2 * cursor.y) - lastControl.y)
                    : cursor;
                const to = abs(n[0], n[1]);
                curveTo(
                    vec(cursor.x + ((2 / 3) * (q.x - cursor.x)),
                        cursor.y + ((2 / 3) * (q.y - cursor.y))),
                    vec(to.x + ((2 / 3) * (q.x - to.x)),
                        to.y + ((2 / 3) * (q.y - to.y))),
                    to
                );
                lastControl = q;
                break;
            }
            case 'a': {
                const to = abs(n[5], n[6]);
                for (const piece of arcToCubics(
                    cursor, n[0], n[1], n[2], n[3] !== 0, n[4] !== 0, to
                )) {
                    curveTo(piece.c0, piece.c1, piece.to);
                }
                lastControl = null;
                break;
            }
            default:
                break;
            }
            first = false;
            if (arity === 0) {
                break;
            }
        }
        lastOp = lower;
    }
    flush();

    // Anything with a handle is a smooth point unless the handles disagree,
    // which is what lets the node tool know whether to keep them in line.
    for (const sub of subPaths) {
        for (const a of sub.anchors) {
            const hasIn = a.in.x !== 0 || a.in.y !== 0;
            const hasOut = a.out.x !== 0 || a.out.y !== 0;
            if (!hasIn && !hasOut) {
                continue;
            }
            const opposite = Math.abs(a.in.x + a.out.x) < 1e-6 &&
                Math.abs(a.in.y + a.out.y) < 1e-6;
            const sameLength = Math.abs(Math.hypot(a.in.x, a.in.y) -
                Math.hypot(a.out.x, a.out.y)) < 1e-6;
            a.join = opposite ? (sameLength ? 'smooth' : 'tangent') : 'sharp';
        }
    }
    return {subPaths};
};

/* Writing ---------------------------------------------------------------- */

/** Trim a number for output: no exponent, no trailing zeros, no `-0`. */
const num = (n: number): string => {
    const rounded = Math.abs(n) < 1e-12 ? 0 : Number(n.toFixed(8));
    return String(rounded);
};

export const writePath = (path: PathData): string => {
    const out: string[] = [];
    for (const sub of path.subPaths) {
        const {anchors} = sub;
        if (anchors.length === 0) {
            continue;
        }
        out.push(`M ${num(anchors[0].at.x)} ${num(anchors[0].at.y)}`);
        const link = (from: Anchor, to: Anchor): void => {
            const straight = from.out.x === 0 && from.out.y === 0 &&
                to.in.x === 0 && to.in.y === 0;
            if (straight) {
                out.push(`L ${num(to.at.x)} ${num(to.at.y)}`);
                return;
            }
            out.push(`C ${num(from.at.x + from.out.x)} ${num(from.at.y + from.out.y)} ` +
                `${num(to.at.x + to.in.x)} ${num(to.at.y + to.in.y)} ` +
                `${num(to.at.x)} ${num(to.at.y)}`);
        };
        for (let i = 0; i + 1 < anchors.length; i++) {
            link(anchors[i], anchors[i + 1]);
        }
        if (sub.closed && anchors.length > 1) {
            link(anchors[anchors.length - 1], anchors[0]);
            out.push('Z');
        }
    }
    return out.join(' ');
};
