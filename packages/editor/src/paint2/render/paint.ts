import {Effect, Fill, Stroke, isGradient, paintShows} from '../model/doc';
import {Rect, Vec} from '../model/geom';
import {gradientSquash, gradientStyle, withAlpha as foldAlpha} from './gradient';

/**
 * Turning paint into something canvas understands.
 *
 * Gradient coordinates are stored 0..1 within the shape's own box, so that a
 * gradient stays put when the shape is scaled. Canvas wants absolute
 * coordinates, so the box comes in here and the conversion happens per draw.
 */

/** Fold an opacity into a colour string. */
export const withAlpha = foldAlpha;

/*
 * 图片的宽高。
 *
 * 三种图片来源的属性名不一样：<img> 用 naturalWidth，canvas 和 ImageBitmap
 * 用 width。
 */
const imageWidth = (image: CanvasImageSource): number =>
    (image as HTMLImageElement).naturalWidth ?? (image as HTMLCanvasElement).width ?? 0;

const imageHeight = (image: CanvasImageSource): number =>
    (image as HTMLImageElement).naturalHeight ?? (image as HTMLCanvasElement).height ?? 0;

/**
 * A canvas paint style for a fill, positioned within `box`.
 *
 * Returns null for a fill that would not show, so the caller can skip the
 * drawing entirely rather than painting something invisible.
 */
export const styleOf = (
    ctx: CanvasRenderingContext2D, fill: Fill, box: Rect
): string | CanvasGradient | CanvasPattern | null => {
    if (!paintShows(fill)) {
        return null;
    }
    const alpha = fill.opacity ?? 1;

    if (fill.kind === 'solid') {
        return withAlpha(fill.colour, alpha);
    }

    /*
     * 图片填充也是一种「样式」，走的是 pattern。
     *
     * 用 pattern 加一个变换，而不是裁剪之后 drawImage：这样它和纯色、渐变在
     * 调用方眼里是同一种东西，多层填充、描边用图片、混合模式全都自动成立，不
     * 需要在每一处再分一次叉。
     */
    if (fill.kind === 'image') {
        const pattern = ctx.createPattern(
            fill.image, fill.mode === 'tile' ? 'repeat' : 'no-repeat'
        );
        if (!pattern) {
            return null;
        }
        const iw = imageWidth(fill.image);
        const ih = imageHeight(fill.image);
        if (iw < 1 || ih < 1) {
            return null;
        }
        const mode = fill.mode ?? 'cover';
        let sx = 1;
        let sy = 1;
        if (mode === 'stretch') {
            sx = box.width / iw;
            sy = box.height / ih;
        } else if (mode === 'cover' || mode === 'contain') {
            const scale = mode === 'cover'
                ? Math.max(box.width / iw, box.height / ih)
                : Math.min(box.width / iw, box.height / ih);
            sx = scale;
            sy = scale;
        }
        // cover 和 contain 摆在正中；stretch 和 tile 从盒子左上角起。
        const centred = mode === 'cover' || mode === 'contain';
        const dx = box.x + (centred ? (box.width - (iw * sx)) / 2 : 0);
        const dy = box.y + (centred ? (box.height - (ih * sy)) / 2 : 0);
        pattern.setTransform(new DOMMatrix([sx, 0, 0, sy, dx, dy]));
        return pattern;
    }

    // 四种渐变都在 gradient.ts 里：线性、径向是 canvas 原生的，角度和菱形
    // 是烘好的图案。对这里来说它们没有区别，都只是一个 fillStyle。
    return isGradient(fill) ? gradientStyle(ctx, fill, box, alpha) : null;
};

/**
 * The squash that makes a radial gradient elliptical, or null when it is
 * already round. Applied around the fill only.
 */
export const radialSquash = (
    fill: Fill, box: Rect
): {centre: Vec; scaleX: number; scaleY: number; angle: number} | null =>
    (isGradient(fill) ? gradientSquash(fill, box) : null);

export const strokeSettings = (
    ctx: CanvasRenderingContext2D, stroke: Stroke
): void => {
    ctx.lineWidth = stroke.width;
    ctx.lineCap = stroke.cap ?? 'round';
    ctx.lineJoin = stroke.join ?? 'round';
    ctx.miterLimit = stroke.miterLimit ?? 10;
    if (stroke.dash && stroke.dash.length > 0) {
        ctx.setLineDash(stroke.dash);
    } else {
        ctx.setLineDash([]);
    }
};

/** The switched-on effects of one kind. */
export const effectsOf = <K extends Effect['kind']>(
    effects: Effect[] | undefined, kind: K
): Extract<Effect, {kind: K}>[] =>
        (effects ?? []).filter(
            (e): e is Extract<Effect, {kind: K}> => e.kind === kind && e.on !== false
        );

/**
 * The blur radius canvas' filter needs to look like a Gaussian of `blur`.
 *
 * Figma's blur value is a diameter-ish figure and CSS `blur()` takes a
 * standard deviation; a half is the conversion everyone settles on and it
 * matches by eye.
 */
export const blurRadius = (blur: number): number => blur / 2;
