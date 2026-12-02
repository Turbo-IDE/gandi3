/**
 * Points, matrices, rectangles and Béziers.
 *
 * The floor of the whole editor, so it is written to be dull: plain objects,
 * no classes, nothing that allocates when it does not have to. Everything here
 * is pure -- given the same numbers it returns the same numbers -- because the
 * document is immutable and the renderer runs this code many thousands of
 * times a frame.
 *
 * One convention throughout: a matrix maps *local* coordinates to *parent*
 * coordinates. A node's `transform` is how it sits inside whatever contains
 * it, and the viewport's is how the document sits inside the screen. Composing
 * outwards therefore gives the screen position of anything.
 */

export interface Vec {
    x: number;
    y: number;
}

export interface Rect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/**
 * A 2D affine matrix, in the order canvas uses.
 *
 *     | a c e |
 *     | b d f |
 *     | 0 0 1 |
 */
export interface Mat {
    a: number;
    b: number;
    c: number;
    d: number;
    e: number;
    f: number;
}

export const vec = (x: number, y: number): Vec => ({x, y});

export const IDENTITY: Mat = {a: 1, b: 0, c: 0, d: 1, e: 0, f: 0};

export const mat = (
    a: number, b: number, c: number, d: number, e: number, f: number
): Mat => ({a, b, c, d, e, f});

export const translation = (x: number, y: number): Mat => mat(1, 0, 0, 1, x, y);

export const scaling = (sx: number, sy = sx, at?: Vec): Mat => (at
    ? mat(sx, 0, 0, sy, at.x - (sx * at.x), at.y - (sy * at.y))
    : mat(sx, 0, 0, sy, 0, 0));

export const rotation = (radians: number, at?: Vec): Mat => {
    const cos = Math.cos(radians);
    const sin = Math.sin(radians);
    if (!at) {
        return mat(cos, sin, -sin, cos, 0, 0);
    }
    return mat(
        cos, sin, -sin, cos,
        at.x - (cos * at.x) + (sin * at.y),
        at.y - (sin * at.x) - (cos * at.y)
    );
};

/** `m` then `n`, i.e. apply m first. */
export const compose = (n: Mat, m: Mat): Mat => ({
    a: (n.a * m.a) + (n.c * m.b),
    b: (n.b * m.a) + (n.d * m.b),
    c: (n.a * m.c) + (n.c * m.d),
    d: (n.b * m.c) + (n.d * m.d),
    e: (n.a * m.e) + (n.c * m.f) + n.e,
    f: (n.b * m.e) + (n.d * m.f) + n.f
});

export const apply = (m: Mat, p: Vec): Vec => ({
    x: (m.a * p.x) + (m.c * p.y) + m.e,
    y: (m.b * p.x) + (m.d * p.y) + m.f
});

/** Like apply, but for a direction: the translation is left out. */
export const applyVector = (m: Mat, p: Vec): Vec => ({
    x: (m.a * p.x) + (m.c * p.y),
    y: (m.b * p.x) + (m.d * p.y)
});

export const determinant = (m: Mat): number => (m.a * m.d) - (m.b * m.c);

/** Null when the matrix collapses space -- a zero scale, say. */
export const invert = (m: Mat): Mat | null => {
    const det = determinant(m);
    if (!det || !Number.isFinite(det)) {
        return null;
    }
    return {
        a: m.d / det,
        b: -m.b / det,
        c: -m.c / det,
        d: m.a / det,
        e: ((m.c * m.f) - (m.d * m.e)) / det,
        f: ((m.b * m.e) - (m.a * m.f)) / det
    };
};

/**
 * How much this matrix scales lengths by.
 *
 * There is no single answer for a matrix that scales the axes differently, so
 * this takes the larger -- which is what the things that ask want: how big to
 * draw a handle, how close a click counts as a hit, how finely to flatten a
 * curve.
 */
export const scaleOf = (m: Mat): number => Math.max(
    Math.hypot(m.a, m.b),
    Math.hypot(m.c, m.d)
);

/* Rectangles ------------------------------------------------------------- */

export const rect = (x: number, y: number, width: number, height: number): Rect =>
    ({x, y, width, height});

export const rectFrom = (a: Vec, b: Vec): Rect => rect(
    Math.min(a.x, b.x), Math.min(a.y, b.y),
    Math.abs(a.x - b.x), Math.abs(a.y - b.y)
);

export const rectContains = (r: Rect, p: Vec): boolean =>
    p.x >= r.x && p.y >= r.y && p.x <= r.x + r.width && p.y <= r.y + r.height;

export const rectOverlaps = (a: Rect, b: Rect): boolean =>
    a.x < b.x + b.width && b.x < a.x + a.width &&
    a.y < b.y + b.height && b.y < a.y + a.height;

export const rectUnion = (a: Rect | null, b: Rect | null): Rect | null => {
    if (!a) {
        return b;
    }
    if (!b) {
        return a;
    }
    const x = Math.min(a.x, b.x);
    const y = Math.min(a.y, b.y);
    return rect(
        x, y,
        Math.max(a.x + a.width, b.x + b.width) - x,
        Math.max(a.y + a.height, b.y + b.height) - y
    );
};

export const rectGrow = (r: Rect, by: number): Rect =>
    rect(r.x - by, r.y - by, r.width + (by * 2), r.height + (by * 2));

export const rectCentre = (r: Rect): Vec =>
    vec(r.x + (r.width / 2), r.y + (r.height / 2));

/**
 * The bounding box of a rectangle after a transform.
 *
 * A rotated rectangle is not a rectangle, so this is the box around it -- all
 * four corners, not just two, or a rotation would give nonsense.
 */
export const rectTransform = (m: Mat, r: Rect): Rect => {
    const p1 = apply(m, vec(r.x, r.y));
    const p2 = apply(m, vec(r.x + r.width, r.y));
    const p3 = apply(m, vec(r.x + r.width, r.y + r.height));
    const p4 = apply(m, vec(r.x, r.y + r.height));
    const minX = Math.min(p1.x, p2.x, p3.x, p4.x);
    const minY = Math.min(p1.y, p2.y, p3.y, p4.y);
    return rect(
        minX, minY,
        Math.max(p1.x, p2.x, p3.x, p4.x) - minX,
        Math.max(p1.y, p2.y, p3.y, p4.y) - minY
    );
};

/* Cubic Béziers ---------------------------------------------------------- */

/**
 * Everything curved in the document is a cubic. Quadratics and arcs are
 * converted to cubics when they come in, so there is one curve type to hit
 * test, measure, split and draw rather than four.
 */
export interface Cubic {
    p0: Vec;
    c0: Vec;
    c1: Vec;
    p1: Vec;
}

export const cubicAt = (c: Cubic, t: number): Vec => {
    const u = 1 - t;
    const a = u * u * u;
    const b = 3 * u * u * t;
    const d = 3 * u * t * t;
    const e = t * t * t;
    return vec(
        (a * c.p0.x) + (b * c.c0.x) + (d * c.c1.x) + (e * c.p1.x),
        (a * c.p0.y) + (b * c.c0.y) + (d * c.c1.y) + (e * c.p1.y)
    );
};

/** The tangent, unnormalised. Zero-length when the handles are degenerate. */
export const cubicTangent = (c: Cubic, t: number): Vec => {
    const u = 1 - t;
    const a = 3 * u * u;
    const b = 6 * u * t;
    const d = 3 * t * t;
    return vec(
        (a * (c.c0.x - c.p0.x)) + (b * (c.c1.x - c.c0.x)) + (d * (c.p1.x - c.c1.x)),
        (a * (c.c0.y - c.p0.y)) + (b * (c.c1.y - c.c0.y)) + (d * (c.p1.y - c.c1.y))
    );
};

/** De Casteljau: the two curves either side of t. */
export const cubicSplit = (c: Cubic, t: number): [Cubic, Cubic] => {
    const lerp = (a: Vec, b: Vec): Vec =>
        vec(a.x + ((b.x - a.x) * t), a.y + ((b.y - a.y) * t));
    const a0 = lerp(c.p0, c.c0);
    const a1 = lerp(c.c0, c.c1);
    const a2 = lerp(c.c1, c.p1);
    const b0 = lerp(a0, a1);
    const b1 = lerp(a1, a2);
    const mid = lerp(b0, b1);
    return [
        {p0: c.p0, c0: a0, c1: b0, p1: mid},
        {p0: mid, c0: b1, c1: a2, p1: c.p1}
    ];
};

/**
 * The exact bounding box.
 *
 * The convex hull of the four points contains the curve but is often much
 * bigger than it, which shows up as selection boxes that are visibly too
 * large. The real extremes are where the derivative crosses zero, which for a
 * cubic is a quadratic per axis.
 */
export const cubicBounds = (c: Cubic): Rect => {
    let minX = Math.min(c.p0.x, c.p1.x);
    let maxX = Math.max(c.p0.x, c.p1.x);
    let minY = Math.min(c.p0.y, c.p1.y);
    let maxY = Math.max(c.p0.y, c.p1.y);

    const axis = (v0: number, v1: number, v2: number, v3: number,
        lo: (n: number) => void, hi: (n: number) => void): void => {
        // The derivative's coefficients, at² + bt + c.
        const a = (-3 * v0) + (9 * v1) - (9 * v2) + (3 * v3);
        const b = (6 * v0) - (12 * v1) + (6 * v2);
        const cc = (-3 * v0) + (3 * v1);
        const consider = (t: number): void => {
            if (t <= 0 || t >= 1) {
                return;
            }
            const u = 1 - t;
            const value = (u * u * u * v0) + (3 * u * u * t * v1) +
                (3 * u * t * t * v2) + (t * t * t * v3);
            lo(value);
            hi(value);
        };
        if (Math.abs(a) < 1e-12) {
            if (Math.abs(b) > 1e-12) {
                consider(-cc / b);
            }
            return;
        }
        const disc = (b * b) - (4 * a * cc);
        if (disc < 0) {
            return;
        }
        const root = Math.sqrt(disc);
        consider((-b + root) / (2 * a));
        consider((-b - root) / (2 * a));
    };

    axis(c.p0.x, c.c0.x, c.c1.x, c.p1.x,
        n => {
            minX = Math.min(minX, n);
        },
        n => {
            maxX = Math.max(maxX, n);
        });
    axis(c.p0.y, c.c0.y, c.c1.y, c.p1.y,
        n => {
            minY = Math.min(minY, n);
        },
        n => {
            maxY = Math.max(maxY, n);
        });

    return rect(minX, minY, maxX - minX, maxY - minY);
};

/**
 * The point on the curve nearest `p`, as {t, distance}.
 *
 * Coarse sampling followed by a few rounds of narrowing. Exact would mean
 * solving a fifth-degree polynomial; this is what every editor actually does,
 * and clicking near a curve does not need more than a fraction of a pixel.
 */
export const cubicNearest = (c: Cubic, p: Vec): {t: number; distance: number} => {
    const dist2 = (t: number): number => {
        const q = cubicAt(c, t);
        return ((q.x - p.x) ** 2) + ((q.y - p.y) ** 2);
    };
    const STEPS = 24;
    let bestT = 0;
    let best = Infinity;
    for (let i = 0; i <= STEPS; i++) {
        const t = i / STEPS;
        const d = dist2(t);
        if (d < best) {
            best = d;
            bestT = t;
        }
    }
    let span = 1 / STEPS;
    for (let round = 0; round < 12; round++) {
        span /= 2;
        const lo = Math.max(0, bestT - span);
        const hi = Math.min(1, bestT + span);
        const dLo = dist2(lo);
        const dHi = dist2(hi);
        if (dLo < best) {
            best = dLo;
            bestT = lo;
        }
        if (dHi < best) {
            best = dHi;
            bestT = hi;
        }
    }
    return {t: bestT, distance: Math.sqrt(best)};
};

export const distance = (a: Vec, b: Vec): number => Math.hypot(a.x - b.x, a.y - b.y);
