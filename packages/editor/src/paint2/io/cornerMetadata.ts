import {drawnAs, strokeShows, type Fill, type PathNode, type Stroke} from '../model/doc';
import {drawnPath, segments, type PathData} from '../model/path';
import {parsePath, writePath} from './svgPath';
import {starMatchesPath} from '../model/starShape';

// These limits apply before drawing untrusted authoring data. In particular,
// taperOutline resamples by length, not anchor count: finite coordinates alone
// do not bound its work.
const MAX_BYTES = 1000000;
const MAX_ANCHORS = 4096;
const MAX_SAMPLES = 20000;
const record = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v);
const keys = (v: Record<string, unknown>, allowed: string[]): boolean =>
    Object.keys(v).every(k => allowed.includes(k));
const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 1e9;
const radiusOK = (v: unknown): v is number => finite(v) && v >= 0;
const unit = (v: unknown): v is number => finite(v) && v >= 0 && v <= 1;
const optional = (v: unknown, check: (x: unknown) => boolean): boolean => v === undefined || check(v);
const oneOf = (v: unknown, values: string[]): boolean => typeof v === 'string' && values.includes(v);
const pointOK = (v: unknown): boolean => record(v) && keys(v, ['x', 'y']) && finite(v.x) && finite(v.y);
const radiusListOK = (v: unknown): boolean => radiusOK(v) ||
    (Array.isArray(v) && v.length <= MAX_ANCHORS && v.every(radiusOK));

const geometryOK = (v: unknown): v is PathData => {
    if (!record(v) || !keys(v, ['subPaths']) || !Array.isArray(v.subPaths) ||
        !v.subPaths.length || v.subPaths.length > 256) return false;
    let count = 0;
    return v.subPaths.every(sub => record(sub) && keys(sub, ['closed', 'anchors']) &&
        typeof sub.closed === 'boolean' && Array.isArray(sub.anchors) &&
        (count += sub.anchors.length) <= MAX_ANCHORS && sub.anchors.every(a => record(a) &&
            keys(a, ['at', 'in', 'out', 'join', 'cornerRadius']) &&
            pointOK(a.at) && pointOK(a.in) && pointOK(a.out) &&
            optional(a.join, x => oneOf(x, ['sharp', 'smooth', 'tangent'])) &&
            optional(a.cornerRadius, radiusOK))) && count > 0;
};
const starOK = (value: unknown, path: PathData): boolean => record(value) &&
    keys(value, ['version', 'points', 'innerRadius', 'outerRadius', 'frame']) &&
    radiusOK(value.innerRadius) && radiusOK(value.outerRadius) && record(value.frame) &&
    keys(value.frame, ['a', 'b', 'c', 'd', 'e', 'f']) && Object.values(value.frame).every(finite) &&
    starMatchesPath(value, path);

// Do not put DOM image handles (or executable/URL paint strings) in JSON.
// Unsupported paint falls back to the ordinary, already baked SVG unchanged.
const colourOK = (v: unknown): v is string => typeof v === 'string' && v.length <= 128 &&
    /^(?:#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})|[a-z]+|(?:rgb|hsl)a?\([\d\s.,%+\-]+\))$/i.test(v) &&
    !['currentcolor', 'inherit', 'initial', 'unset', 'none'].includes(v.toLowerCase());
const fillOK = (v: unknown): v is Fill => {
    if (!record(v) || !optional(v.opacity, unit) || !optional(v.on, x => typeof x === 'boolean')) return false;
    if (v.kind === 'solid') return keys(v, ['kind', 'colour', 'opacity', 'on']) && colourOK(v.colour);
    if (!oneOf(v.kind, ['linear', 'radial', 'angular', 'diamond']) ||
        !keys(v, ['kind', 'from', 'to', 'centre', 'radius', 'angle', 'stops', 'opacity', 'on']) ||
        !Array.isArray(v.stops) || v.stops.length > 256 || !v.stops.every(s => record(s) &&
            keys(s, ['at', 'colour', 'bias']) && unit(s.at) && colourOK(s.colour) && optional(s.bias, unit))) return false;
    return v.kind === 'linear' ? pointOK(v.from) && pointOK(v.to) &&
        v.centre === undefined && v.radius === undefined && v.angle === undefined :
        pointOK(v.centre) && pointOK(v.radius) && optional(v.angle, finite) &&
        v.from === undefined && v.to === undefined;
};
const strokeOK = (v: unknown): v is Stroke => record(v) &&
    keys(v, ['fill', 'width', 'align', 'cap', 'join', 'miterLimit', 'dash', 'on']) &&
    fillOK(v.fill) && radiusOK(v.width) &&
    optional(v.align, x => oneOf(x, ['center', 'inside', 'outside'])) &&
    optional(v.cap, x => oneOf(x, ['butt', 'round', 'square'])) &&
    optional(v.join, x => oneOf(x, ['miter', 'round', 'bevel'])) &&
    optional(v.miterLimit, x => radiusOK(x) && x >= 1) &&
    optional(v.dash, x => Array.isArray(x) && x.length <= 256 && x.every(radiusOK)) &&
    optional(v.on, x => typeof x === 'boolean');
type Appearance = Pick<PathNode, 'fills' | 'strokes' | 'outline' | 'fillRule'>;
const appearanceOK = (v: unknown): v is Appearance => record(v) &&
    keys(v, ['fills', 'strokes', 'outline', 'fillRule']) &&
    Array.isArray(v.fills) && v.fills.length <= 64 && v.fills.every(fillOK) &&
    Array.isArray(v.strokes) && v.strokes.length <= 64 && v.strokes.every(strokeOK) &&
    optional(v.outline, x => oneOf(x, ['stroke', 'taper', 'leaf'])) &&
    optional(v.fillRule, x => oneOf(x, ['nonzero', 'evenodd']));
const appearanceOf = (node: Appearance): Appearance => ({
    fills: node.fills, strokes: node.strokes, outline: node.outline, fillRule: node.fillRule
});

const boundedDrawing = (node: PathNode): boolean => {
    if (!node.outline) return true;
    const rounded = drawnPath(node.path, node.cornerRadius, node.cornerSmoothing);
    let samples = 0;
    let length = 0;
    for (const sub of rounded.subPaths) {
        samples += sub.anchors.length;
        for (const {cubic: c} of segments(sub)) {
            const rough = Math.hypot(c.c0.x - c.p0.x, c.c0.y - c.p0.y) +
                Math.hypot(c.c1.x - c.c0.x, c.c1.y - c.c0.y) +
                Math.hypot(c.p1.x - c.c1.x, c.p1.y - c.c1.y);
            samples += Math.min(96, Math.max(1, Math.ceil(rough / 4.5)));
            length += rough;
            if (!Number.isFinite(length) || samples > MAX_SAMPLES ||
                (node.outline !== 'stroke' && length > MAX_SAMPLES * 2)) return false;
        }
    }
    return true;
};

// Compare paint semantically, allowing only SVG's eight-decimal serialization
// error and default fields. Do not compare a saved signature to another saved
// signature: recompute the visible paint from the proposed authoring state.
const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-7;
const colour = (value: string): {paint: string; alpha: number} => {
    const rgba = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(value);
    if (rgba) return {
        paint: `#${rgba.slice(1, 4).map(n => Math.max(0, Math.min(255, Math.round(Number(n))))
            .toString(16).padStart(2, '0')).join('')}`,
        alpha: rgba[4] === undefined ? 1 : Number(rgba[4])
    };
    const hex = /^#([\da-f]{6})([\da-f]{2})$/i.exec(value);
    return hex ? {paint: `#${hex[1].toLowerCase()}`, alpha: parseInt(hex[2], 16) / 255} :
        {paint: value.toLowerCase(), alpha: 1};
};
const sameColour = (a: string, b: string, alphaA = 1, alphaB = 1): boolean => {
    const x = colour(a); const y = colour(b);
    return x.paint === y.paint && near(x.alpha * alphaA, y.alpha * alphaB);
};
const samePoint = (a: {x: number; y: number}, b: {x: number; y: number}): boolean =>
    near(a.x, b.x) && near(a.y, b.y);
const visibleFill = (f: Fill): Fill | null => {
    if (f.on === false || (f.kind === 'solid' && f.colour === 'transparent')) return null;
    if (f.kind !== 'solid' && f.kind !== 'image') {
        if (!f.stops.length) return null;
        if (f.stops.length === 1 && (f.kind === 'linear' || f.kind === 'radial')) {
            return {kind: 'solid', colour: f.stops[0].colour, opacity: f.opacity};
        }
    }
    return f;
};
const sameFill = (a: Fill, b: Fill): boolean => {
    if (a.kind !== b.kind) return false;
    if (a.kind === 'solid' && b.kind === 'solid') return sameColour(a.colour, b.colour, a.opacity ?? 1, b.opacity ?? 1);
    if (a.kind === 'image' || b.kind === 'image' || a.kind === 'solid' || b.kind === 'solid') return false;
    if (!near(a.opacity ?? 1, b.opacity ?? 1) || a.stops.length !== b.stops.length ||
        !a.stops.every((s, i) => near(s.at, b.stops[i].at) &&
            near(s.bias ?? 0.5, b.stops[i].bias ?? 0.5) && sameColour(s.colour, b.stops[i].colour))) return false;
    if (a.kind === 'linear' && b.kind === 'linear') return samePoint(a.from, b.from) && samePoint(a.to, b.to);
    if (a.kind === 'linear' || b.kind === 'linear') return false;
    return samePoint(a.centre, b.centre) && samePoint(a.radius, b.radius) &&
        (a.kind === 'radial' || near(a.angle ?? 0, b.angle ?? 0));
};
const sameStroke = (a: Stroke, b: Stroke): boolean => {
    const af = visibleFill(a.fill); const bf = visibleFill(b.fill);
    return !!af && !!bf && sameFill(af, bf) && near(a.width, b.width) &&
        (a.align ?? 'center') === (b.align ?? 'center') && (a.cap ?? 'round') === (b.cap ?? 'round') &&
        (a.join ?? 'round') === (b.join ?? 'round') &&
        ((a.join ?? 'round') !== 'miter' || near(a.miterLimit ?? 10, b.miterLimit ?? 10)) &&
        (a.dash?.length ?? 0) === (b.dash?.length ?? 0) &&
        (a.dash ?? []).every((n, i) => near(n, b.dash![i]));
};
const sameAppearance = (a: Appearance, b: Appearance): boolean => {
    const fills = (v: Appearance): Fill[] => v.fills.map(visibleFill).filter((f): f is Fill => !!f);
    const af = fills(a); const bf = fills(b);
    const as = a.strokes.filter(s => strokeShows(s) && visibleFill(s.fill));
    const bs = b.strokes.filter(s => strokeShows(s) && visibleFill(s.fill));
    return (a.fillRule ?? 'nonzero') === (b.fillRule ?? 'nonzero') &&
        af.length === bf.length && af.every((f, i) => sameFill(f, bf[i])) &&
        as.length === bs.length && as.every((s, i) => sameStroke(s, bs[i]));
};

/** Keep editable sources and their original paint while SVG consumers see the baked path. */
export const cornerMetadata = (node: PathNode): string | null => {
    const star = starOK(node.star, node.path) ? node.star : undefined;
    if (!star && !node.cornerRadius && !node.path.subPaths.some(s =>
        s.anchors.some(a => a.cornerRadius !== undefined))) return null;
    const appearance = appearanceOf(node);
    if (!geometryOK(node.path) || !optional(node.cornerRadius, radiusListOK) ||
        !optional(node.cornerSmoothing, unit) ||
        !appearanceOK(appearance) || !boundedDrawing(node)) return null;
    // 平滑度只在不为 0 时写：没用平滑的造型写出来和以前逐字节相同。
    const smoothing = node.cornerSmoothing ? node.cornerSmoothing : undefined;
    const raw = JSON.stringify({version: 2, source: writePath(node.path), geometry: node.path,
        radius: node.cornerRadius, smoothing, star, appearance,
        overrides: node.path.subPaths.map(s => s.anchors.map(a => a.cornerRadius ?? null))});
    return raw.length <= MAX_BYTES ? raw : null;
};

export const restoreCorners = (node: PathNode, raw: string | null): PathNode => {
    if (!raw || raw.length > MAX_BYTES) return node;
    try {
        const meta = JSON.parse(raw);
        if (!record(meta) ||
            !keys(meta, ['version', 'source', 'geometry', 'radius', 'smoothing', 'star', 'overrides', 'appearance']) ||
            (meta.version !== 1 && meta.version !== 2) || typeof meta.source !== 'string' ||
            !optional(meta.radius, radiusListOK) ||
            (meta.smoothing !== undefined && (meta.version !== 2 || !unit(meta.smoothing) || meta.smoothing === 0))) {
            return node;
        }
        let path: PathData;
        if (meta.geometry !== undefined) {
            if (!geometryOK(meta.geometry)) return node;
            path = meta.geometry;
            if (writePath(path) !== meta.source) return node;
        } else {
            // Legacy v1 could omit full-precision geometry. Only accept the
            // bounded canonical M/L/C/Z language our writer actually emitted.
            if (meta.version !== 1 || meta.source.length > MAX_ANCHORS * 160 ||
                !/^[MLCZ\d\s.eE+\-]*$/.test(meta.source)) return node;
            path = parsePath(meta.source);
            if (!geometryOK(path) || writePath(path) !== meta.source) return node;
        }
        if (!Array.isArray(meta.overrides) || meta.overrides.length !== path.subPaths.length) return node;
        for (let s = 0; s < path.subPaths.length; s++) {
            const anchors = path.subPaths[s].anchors;
            const overrides = meta.overrides[s];
            if (!Array.isArray(overrides) || overrides.length !== anchors.length) return node;
            for (let i = 0; i < anchors.length; i++) {
                const value = overrides[i];
                if (value !== null && !radiusOK(value)) return node;
                if (meta.version === 2 && (anchors[i].cornerRadius ?? null) !== value) return node;
                if (value !== null) anchors[i].cornerRadius = value;
            }
        }
        if (meta.star !== undefined && !starOK(meta.star, path)) return node;
        const authored: PathNode = {...node, path, cornerRadius: meta.radius as PathNode['cornerRadius'],
            ...(meta.smoothing !== undefined ? {cornerSmoothing: meta.smoothing as number} : {}),
            star: meta.star as PathNode['star']};
        if (meta.version === 1) {
            // Legacy data never described an outline or original paint. Preserve
            // the imported appearance; never let a forged v1 carry v2 fields.
            if (meta.appearance !== undefined || node.outline ||
                writePath(drawnPath(path, authored.cornerRadius)) !== writePath(node.path)) return node;
            return authored;
        }
        if (!appearanceOK(meta.appearance) || !appearanceOK(appearanceOf(node))) return node;
        const restored = {...authored, ...meta.appearance,
            outline: meta.appearance.outline, fillRule: meta.appearance.fillRule};
        if (!boundedDrawing(restored)) return node;
        const visible = drawnAs(restored);
        // Both the visible geometry and every available paint layer must still
        // agree. Otherwise an external edit wins, without partially restoring.
        if (writePath(visible.path) !== writePath(node.path) || !sameAppearance(visible, node)) return node;
        return restored;
    } catch {
        return node;
    }
};
