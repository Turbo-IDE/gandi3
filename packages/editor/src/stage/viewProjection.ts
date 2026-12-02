/**
 * 舞台坐标 ↔ 画面上的位置，照渲染器真正画这个角色时用的那张投影矩阵算。
 *
 * 平常投影就是「舞台中心在画面中心、1 格 = 1 舞台单位」，叠加层按舞台坐标直接画就对得上。
 * 相机扩展（Kamera 相机 / G 相机）移动、缩放、旋转视野时换的是 `renderer._projection`，
 * 角色的 x / y 不变；「固定在屏幕上」的角色另挂 `drawable.customizedProjection`。
 * 叠加层（F3 碰撞框、舞台辅助线）和指针命中不照这张矩阵换算，开了相机就和画面错开。
 *
 * 只认仿射部分（相机扩展和渲染器默认的正交投影都是仿射的），透视分量当作没有。
 */

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

/**
 * 舞台坐标（y 向上）→ 画面上的比例位置（u 从左 0 到右 1，v 从上 0 到下 1）：
 * `u = a·x + b·y + c`，`v = d·x + e·y + f`。
 */
export interface View {
    a: number;
    b: number;
    c: number;
    d: number;
    e: number;
    f: number;
}

/** 渲染器画这个 drawable 时用的投影：固定在屏幕上的角色用它自己的那张。 */
export const projectionOf = (renderer: Any, drawable?: Any): ArrayLike<number> | null => {
    const m = drawable?.customizedProjection || renderer?._projection;
    return m && m.length === 16 ? m : null;
};

/** 投影矩阵（列主序，裁剪空间 -1..1）换成 View。 */
export const viewOf = (m: ArrayLike<number>): View => {
    const w = m[15] || 1;
    return {
        a: m[0] / w / 2,
        b: m[4] / w / 2,
        c: (m[12] / w + 1) / 2,
        d: -m[1] / w / 2,
        e: -m[5] / w / 2,
        f: (1 - m[13] / w) / 2
    };
};

/** 没装相机、没拿到矩阵时的那一张：舞台中心对画面中心，等比铺满。 */
export const plainView = (native: readonly number[]): View => ({
    a: 1 / native[0], b: 0, c: 0.5, d: 0, e: -1 / native[1], f: 0.5
});

/** 这个 drawable 在画面上的 View；拿不到矩阵按平常的算。 */
export const viewOfDrawable = (renderer: Any, drawable: Any, native: readonly number[]): View => {
    const m = projectionOf(renderer, drawable);
    return m ? viewOf(m) : plainView(native);
};

const EPS = 1e-9;

/** 和平常的投影一样（没开相机，或相机停在原点、原大、朝 90°）。 */
export const isPlainView = (v: View, native: readonly number[]): boolean => {
    const p = plainView(native);
    return Math.abs(v.a - p.a) < EPS && Math.abs(v.b) < EPS && Math.abs(v.c - p.c) < EPS &&
        Math.abs(v.d) < EPS && Math.abs(v.e - p.e) < EPS && Math.abs(v.f - p.f) < EPS;
};

/** 舞台上的一点落在画面上的比例位置 [u, v]。 */
export const toView = (v: View, x: number, y: number): [number, number] =>
    [v.a * x + v.b * y + v.c, v.d * x + v.e * y + v.f];

/** 画面上的比例位置 [u, v] 换回舞台坐标；矩阵退化（缩到 0）时给 null。 */
export const fromView = (v: View, u: number, w: number): [number, number] | null => {
    const det = v.a * v.e - v.b * v.d;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
    const du = u - v.c;
    const dw = w - v.f;
    return [(v.e * du - v.b * dw) / det, (v.a * dw - v.d * du) / det];
};

/** 用来判断两次之间相机动没动的签名。 */
export const viewKey = (v: View): string =>
    `${v.a.toFixed(6)},${v.b.toFixed(6)},${v.c.toFixed(5)},${v.d.toFixed(6)},${v.e.toFixed(6)},${v.f.toFixed(5)}`;
