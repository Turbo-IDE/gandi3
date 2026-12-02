import {
    IDENTITY, Mat, Rect, Vec, apply, compose, invert, rect, scaleOf, scaling,
    translation, vec
} from '../model/geom';

/**
 * Where the document is being looked at from.
 *
 * The canvas is unbounded, so there is no scroll range and nothing to clamp
 * to: the viewport is just a matrix taking document units to screen pixels,
 * and panning and zooming are multiplications. Keeping it as one matrix rather
 * than as {x, y, zoom} means a zoom about the pointer is a single composition
 * instead of three lines of arithmetic that are easy to get subtly wrong.
 */

export interface Viewport {
    /** Document -> screen. */
    matrix: Mat;
}

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 256;

/**
 * 「铺满可用空间」最多放到多大。
 *
 * 光按 fit 算的话，小造型会被顶到很高的倍数 —— 一个 122×199 的角色在一屏画布里能
 * 撑到 360%，一进来满屏是它的一条腿，既不知道整体长什么样，也不知道自己在舞台的哪
 * 个位置。
 *
 * 150% 是个折中：还是比原尺寸大（看得清笔画），但一眼能看到整个造型和它周围的余地。
 * 想看细节滚轮推上去就是了，那是主动的动作；一进来就贴在脸上不是。
 */
export const FIT_MAX_ZOOM = 1.5;

export const viewportOf = (matrix: Mat = IDENTITY): Viewport => ({matrix});

export const zoomOf = (view: Viewport): number => scaleOf(view.matrix);

export const toScreen = (view: Viewport, p: Vec): Vec => apply(view.matrix, p);

export const toDocument = (view: Viewport, p: Vec): Vec => {
    const inverse = invert(view.matrix);
    return inverse ? apply(inverse, p) : p;
};

export const pan = (view: Viewport, dx: number, dy: number): Viewport =>
    viewportOf(compose(translation(dx, dy), view.matrix));

/**
 * Zoom by a factor, keeping the document point under `at` (screen) still.
 *
 * That fixed point is what makes wheel zoom feel like a camera rather than a
 * slider: whatever is under the pointer stays under the pointer.
 */
export const zoomBy = (view: Viewport, factor: number, at: Vec): Viewport => {
    const current = zoomOf(view);
    const wanted = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, current * factor));
    const real = wanted / current;
    if (real === 1) {
        return view;
    }
    return viewportOf(compose(scaling(real, real, at), view.matrix));
};

export const zoomTo = (view: Viewport, zoom: number, at: Vec): Viewport =>
    zoomBy(view, zoom / zoomOf(view), at);

/**
 * Fit a document rectangle into a screen rectangle.
 *
 * With nothing to fit -- an empty costume -- the caller passes null and gets a
 * hundred-percent view centred on the origin, which is where drawing starts.
 */
export const fit = (
    box: Rect | null, screen: Rect, padding = 48, cap = FIT_MAX_ZOOM
): Viewport => {
    if (!box || box.width <= 0 || box.height <= 0) {
        return viewportOf(translation(
            screen.x + (screen.width / 2),
            screen.y + (screen.height / 2)
        ));
    }
    const zoom = Math.min(
        (screen.width - (padding * 2)) / box.width,
        (screen.height - (padding * 2)) / box.height,
        cap,
        MAX_ZOOM
    );
    const z = Math.max(MIN_ZOOM, zoom);
    return viewportOf(compose(
        translation(
            screen.x + (screen.width / 2) - (z * (box.x + (box.width / 2))),
            screen.y + (screen.height / 2) - (z * (box.y + (box.height / 2)))
        ),
        scaling(z, z)
    ));
};

/** The document rectangle currently on screen, for culling. */
export const visibleDocument = (view: Viewport, screen: Rect): Rect => {
    const inverse = invert(view.matrix);
    if (!inverse) {
        return screen;
    }
    const a = apply(inverse, vec(screen.x, screen.y));
    const b = apply(inverse, vec(screen.x + screen.width, screen.y));
    const c = apply(inverse, vec(screen.x + screen.width, screen.y + screen.height));
    const d = apply(inverse, vec(screen.x, screen.y + screen.height));
    const minX = Math.min(a.x, b.x, c.x, d.x);
    const minY = Math.min(a.y, b.y, c.y, d.y);
    return rect(
        minX, minY,
        Math.max(a.x, b.x, c.x, d.x) - minX,
        Math.max(a.y, b.y, c.y, d.y) - minY
    );
};
