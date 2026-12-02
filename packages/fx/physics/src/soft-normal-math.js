// Texture U points right and normal-map green points up (opposite texture V).
// Derive these axes from each actual triangle, never from the sprite's fitted
// overall rotation. UVs can survive tears, mirroring and non-affine deformation.
export function triangleTangents(ax, ay, bx, by, cx, cy, uvA, uvB, uvC) {
    const u1 = uvB[0] - uvA[0],
        v1 = uvB[1] - uvA[1],
        u2 = uvC[0] - uvA[0],
        v2 = uvC[1] - uvA[1],
        det = u1 * v2 - u2 * v1;
    if (Math.abs(det) < 1e-12) return [0, 0, 0, 0];
    const x1 = bx - ax,
        y1 = by - ay,
        x2 = cx - ax,
        y2 = cy - ay;
    return [(x1 * v2 - x2 * v1) / det, (y1 * v2 - y2 * v1) / det, (x1 * u2 - x2 * u1) / det, (y1 * u2 - y2 * u1) / det];
}
export const normalProjection = (projection, size) => [
    projection[0] * size[0],
    projection[1] * size[1],
    projection[4] * size[0],
    projection[5] * size[1]
];
// Preserve established normal-map strength under pure sprite scaling. Unit
// tangents retain rotation/reflection; inverse transpose handles local shear.
export function projectedNormalBasis(t, p) {
    let ax = p[0] * t[0] + p[2] * t[1],
        ay = p[1] * t[0] + p[3] * t[1],
        bx = p[0] * t[2] + p[2] * t[3],
        by = p[1] * t[2] + p[3] * t[3];
    const al = Math.hypot(ax, ay),
        bl = Math.hypot(bx, by);
    if (al < 1e-12 || bl < 1e-12) return [0, 0, 0, 0];
    ax /= al;
    ay /= al;
    bx /= bl;
    by /= bl;
    const det = ax * by - ay * bx;
    if (Math.abs(det) < 1e-8) return [0, 0, 0, 0];
    return [by / det, -bx / det, -ay / det, ax / det];
}
export function decodeMeshNormal(color, strength, flipY, basis, out) {
    const alpha = color[3] || 255,
        x = ((color[0] / alpha) * 2 - 1) * strength,
        y = ((color[1] / alpha) * 2 - 1) * strength * (flipY ? -1 : 1),
        z = (color[2] / alpha) * 2 - 1;
    const nx = basis[0] * x + basis[2] * y,
        ny = basis[1] * x + basis[3] * y,
        length = Math.hypot(nx, ny, z);
    out[0] = length > 1e-8 ? nx / length : 0;
    out[1] = length > 1e-8 ? ny / length : 0;
    out[2] = length > 1e-8 ? z / length : 1;
    return out;
}
