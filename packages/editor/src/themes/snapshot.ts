/**
 * 一套主题画成一张 1280×800 的 PNG，给创意工坊当预览图（ui/workshop.ts 的分享）。
 *
 * 和 Preview.tsx 是同一张示意图（顶栏、积木栏、工作区里几串积木、舞台和角色栏），放大了画细一点。
 * 直接用 Canvas 2D 画，不走 SVG foreignObject 截 DOM：不依赖页面上此刻的样式、不碰跨域资源，
 * 在哪个宿主里都画得一样。用的颜色全是这套主题自己算出来的令牌和类别色，圆角跟着它的圆角倍数。
 * 背景图铺满编辑器的主题，图也画上（只认本机的图和 data URL，网上的图不下载）。
 */

import {assetBlob} from './assets';
import {paintedCategories, resolveCategories, resolveColours, type ThemeDoc} from './model';

const W = 1280;
const H = 800;

const rounded = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void => {
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, rr);
};

const fillBox = (ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number, colour: string): void => {
    rounded(ctx, x, y, w, h, r);
    ctx.fillStyle = colour;
    ctx.fill();
};

const loadBackground = async (doc: ThemeDoc): Promise<ImageBitmap | null> => {
    const ref = doc.background?.image;
    if (!ref || !(ref.startsWith('asset:') || ref.startsWith('data:'))) {
        return null;
    }
    try {
        const blob = await assetBlob(ref);
        return blob ? await createImageBitmap(blob) : null;
    } catch {
        return null;
    }
};

export const renderThemeSnapshot = async (doc: ThemeDoc): Promise<Blob | null> => {
    const c = resolveColours(doc);
    const cats = resolveCategories(doc);
    // 积木本身按积木配色画；分类条上的圆点和编辑器里一样仍是类别原色
    const look = paintedCategories(doc);
    const canvas = document.createElement('canvas');
    canvas.width = W;
    canvas.height = H;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return null;
    }
    const r = (px: number): number => px * doc.shape.radius;

    ctx.fillStyle = c.bg;
    ctx.fillRect(0, 0, W, H);

    // 铺满编辑器的背景图：照主题的不透明度和压暗画上，表面按 surfaceAlpha 透出来。
    const bg = doc.background;
    const image = bg?.target === 'app' ? await loadBackground(doc) : null;
    let surface = 1;
    if (image && bg) {
        const scale = Math.max(W / image.width, H / image.height);
        const iw = image.width * scale;
        const ih = image.height * scale;
        ctx.save();
        ctx.globalAlpha = bg.opacity;
        if (bg.blur > 0) {
            ctx.filter = `blur(${bg.blur}px)`;
        }
        ctx.drawImage(image, (W - iw) / 2, (H - ih) / 2, iw, ih);
        ctx.restore();
        if (bg.dim > 0) {
            ctx.fillStyle = `rgb(0 0 0 / ${bg.dim})`;
            ctx.fillRect(0, 0, W, H);
        }
        image.close();
        surface = Math.max(0.35, Math.min(1, bg.surfaceAlpha));
    }

    const panel = (x: number, y: number, w: number, h: number, colour: string = c.panel): void => {
        ctx.save();
        ctx.globalAlpha = surface;
        fillBox(ctx, x, y, w, h, r(10), colour);
        ctx.restore();
        rounded(ctx, x + 0.5, y + 0.5, w - 1, h - 1, r(10));
        ctx.strokeStyle = c.line;
        ctx.lineWidth = 1;
        ctx.stroke();
    };
    const pill = (x: number, y: number, w: number, h: number, colour: string, alpha = 1): void => {
        ctx.save();
        ctx.globalAlpha = alpha;
        fillBox(ctx, x, y, w, h, h / 2, colour);
        ctx.restore();
    };

    // 顶栏
    ctx.save();
    ctx.globalAlpha = surface;
    ctx.fillStyle = c['panel-head'];
    ctx.fillRect(0, 0, W, 56);
    ctx.restore();
    ctx.fillStyle = c.line;
    ctx.fillRect(0, 56, W, 1);
    fillBox(ctx, 22, 16, 24, 24, r(7), c.accent);
    [72, 64, 80, 58].reduce((x, w) => {
        pill(x, 24, w, 9, c['text-dim'], 0.55);
        return x + w + 22;
    }, 68);
    pill(W - 196, 18, 90, 20, c.btn);
    fillBox(ctx, W - 92, 16, 70, 24, r(8), c.accent);
    pill(W - 78, 25, 42, 6, c['on-accent'], 0.85);

    // 积木栏：分类圆点 + 一列积木
    const top = 68;
    const bottom = H - 12;
    panel(12, top, 300, bottom - top, c['blocks-flyout']);
    const keys = ['motion', 'looks', 'sounds', 'event', 'control', 'sensing', 'operators', 'data', 'more'] as const;
    keys.forEach((key, i) => {
        const y = top + 26 + i * 64;
        ctx.beginPath();
        ctx.arc(46, y + 10, 12, 0, Math.PI * 2);
        ctx.fillStyle = cats[key].primary;
        ctx.fill();
        pill(30, y + 30, 32, 6, c['blocks-toolbox-text'], 0.6);
    });
    ctx.fillStyle = c.line;
    ctx.fillRect(84, top + 1, 1, bottom - top - 2);
    const block = (x: number, y: number, w: number, key: typeof keys[number], hat = false): void => {
        const h = 40;
        const t = look[key];
        if (hat) {
            ctx.save();
            ctx.beginPath();
            ctx.ellipse(x + 40, y, 40, 16, 0, Math.PI, 0);
            ctx.lineTo(x + w - r(8), y);
            ctx.arcTo(x + w, y, x + w, y + r(8), r(8));
            ctx.lineTo(x + w, y + h - r(6));
            ctx.arcTo(x + w, y + h, x + w - r(6), y + h, r(6));
            ctx.lineTo(x + r(6), y + h);
            ctx.arcTo(x, y + h, x, y + h - r(6), r(6));
            ctx.closePath();
            ctx.fillStyle = t.primary;
            ctx.fill();
            ctx.strokeStyle = t.tertiary;
            ctx.stroke();
            ctx.restore();
        } else {
            rounded(ctx, x, y, w, h, r(6));
            ctx.fillStyle = t.primary;
            ctx.fill();
            ctx.strokeStyle = t.tertiary;
            ctx.stroke();
        }
        pill(x + 14, y + 16, Math.min(70, w * 0.35), 8, t.text, 0.9);
        fillBox(ctx, x + w * 0.5, y + 9, Math.min(54, w * 0.3), 22, 11, t.secondary);
    };
    const palette: [typeof keys[number], number][] = [
        ['motion', 170], ['motion', 196], ['motion', 150], ['looks', 184], ['looks', 140],
        ['sounds', 160], ['event', 170], ['control', 150], ['sensing', 186]
    ];
    palette.forEach(([key, w], i) => block(100, top + 22 + i * 76, w, key));

    // 工作区
    const wsX = 324;
    const wsW = 600;
    ctx.save();
    ctx.globalAlpha = surface;
    fillBox(ctx, wsX, top, wsW, bottom - top, r(10), c['blocks-workspace']);
    ctx.restore();
    rounded(ctx, wsX + 0.5, top + 0.5, wsW - 1, bottom - top - 1, r(10));
    ctx.strokeStyle = c.line;
    ctx.stroke();
    ctx.fillStyle = c['blocks-grid'];
    for (let gx = wsX + 24; gx < wsX + wsW; gx += 32) {
        for (let gy = top + 24; gy < bottom; gy += 32) {
            ctx.fillRect(gx - 1, gy - 1, 2, 2);
        }
    }
    block(wsX + 50, top + 80, 220, 'event', true);
    block(wsX + 50, top + 120, 250, 'motion');
    block(wsX + 50, top + 160, 210, 'looks');
    // C 形的「重复执行」
    const cx = wsX + 50;
    const cy = top + 200;
    const ct = look.control;
    rounded(ctx, cx, cy, 240, 150, r(6));
    ctx.fillStyle = ct.primary;
    ctx.fill();
    ctx.strokeStyle = ct.tertiary;
    ctx.stroke();
    fillBox(ctx, cx + 24, cy + 40, 216, 70, r(4), c['blocks-workspace']);
    pill(cx + 14, cy + 16, 70, 8, ct.text, 0.9);
    block(cx + 24, cy + 40, 200, 'motion');
    block(cx + 24, cy + 80, 176, 'sounds');
    block(wsX + 340, top + 420, 200, 'event', true);
    block(wsX + 340, top + 460, 220, 'data');
    block(wsX + 340, top + 500, 190, 'operators');

    // 舞台和角色栏
    const sx = wsX + wsW + 12;
    const sw = W - 12 - sx;
    panel(sx, top, sw, 296);
    pill(sx + 16, top + 16, 60, 8, c['text-dim'], 0.6);
    ctx.beginPath();
    ctx.arc(sx + sw - 26, top + 20, 7, 0, Math.PI * 2);
    ctx.fillStyle = c.accent;
    ctx.fill();
    fillBox(ctx, sx + 12, top + 40, sw - 24, (sw - 24) * 0.75 - 6, r(6), '#f3f4f6');
    panel(sx, top + 308, sw, bottom - top - 308);
    pill(sx + 16, top + 324, 52, 8, c['text-dim'], 0.6);
    for (let i = 0; i < 6; i++) {
        const tx = sx + 14 + (i % 3) * ((sw - 28) / 3);
        const ty = top + 352 + Math.floor(i / 3) * 112;
        const tw = (sw - 28) / 3 - 10;
        fillBox(ctx, tx, ty, tw, 92, r(8), i === 0 ? c.accent : c.btn);
        fillBox(ctx, tx + tw / 2 - 20, ty + 18, 40, 40, r(8), i === 0 ? c['on-accent'] : c.input);
        pill(tx + tw / 2 - 22, ty + 70, 44, 6, i === 0 ? c['on-accent'] : c['text-dim'], 0.7);
    }

    return new Promise(resolve => canvas.toBlob(b => resolve(b), 'image/png'));
};
