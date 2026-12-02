/**
 * 覆盖检查：手画的碰撞体和造型差在哪。
 *
 * 画碰撞箱最容易出的两种错是「有一块没盖住」（角色的脚伸出框外，跑起来穿模）和
 * 「盖多了」（框比人大一圈，明明没碰上却算碰上）。这两件事光看轮廓线看不出来，
 * 所以在画布上直接把差集涂出来：红 = 造型有、形状没有，橙 = 形状有、造型没有。
 */

import {bboxOf, fillShape, pointIn} from './shape-math.js';

const MISS = '#ff5c7a';
const OVER = '#ffa94d';
/** 量一次最多采这么多个点：再密也看不出差别，但会卡住界面。 */
const MAX_SAMPLES = 120000;
/** alpha 大于这个才算造型的像素（和运行期 Silhouette 的「不透明」一个意思）。 */
const ALPHA = 8;

let layerA = null;
let layerB = null;
let hatchTile = null;

/**
 * 斜纹：「多余」那一层铺的是纹理不是实色。
 *
 * 多余的区域常常整块盖在角色身上，实色一涂就变成给角色上了一层滤镜，看不出那是
 * 「框比人大出来的部分」；斜纹一眼就知道是标注。
 */
const hatch = (c2d, colour) => {
    if (!hatchTile) {
        hatchTile = document.createElement('canvas');
        hatchTile.width = 8;
        hatchTile.height = 8;
    }
    const t = hatchTile.getContext('2d');
    t.clearRect(0, 0, 8, 8);
    t.strokeStyle = colour;
    t.lineWidth = 2.5;
    t.beginPath();
    t.moveTo(-2, 10);
    t.lineTo(10, -2);
    t.moveTo(2, 14);
    t.lineTo(14, 2);
    t.stroke();
    return c2d.createPattern(hatchTile, 'repeat');
};

const scratch = (c, w, h) => {
    const canvas = c && c.width === w && c.height === h ? c : document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return canvas;
};

/**
 * 把红橙两层画到装配画布上。
 *
 * 差集用合成算子做，不逐像素：形状层减造型层就是「多余」，造型层减形状层就是
 * 「没盖住」。缩放、平移时这几笔跟着视口走，不用重算。
 *
 * @param {CanvasRenderingContext2D} c2d 装配画布（CSS 像素坐标）。
 * @param {{scale: number, ox: number, oy: number, costume: HTMLCanvasElement|null}} view 视口。
 * @param {Array<object>} hulls 生效中的碰撞体（默认值已合并）。
 */
export const paintCoverage = (c2d, view, hulls) => {
    if (!view.costume) {
        return;
    }
    const W = c2d.canvas.width;
    const H = c2d.canvas.height;
    const ratio = c2d.getTransform().a || 1;

    layerA = scratch(layerA, W, H);
    const S = layerA.getContext('2d');
    S.setTransform(ratio, 0, 0, ratio, 0, 0);
    S.clearRect(0, 0, W / ratio, H / ratio);
    S.globalCompositeOperation = 'source-over';
    S.fillStyle = '#fff';
    for (const h of hulls) {
        fillShape(S, h, view);
    }

    layerB = scratch(layerB, W, H);
    const O = layerB.getContext('2d');
    const paste = (base, cut, colour, alpha, striped) => {
        O.setTransform(1, 0, 0, 1, 0, 0);
        O.globalCompositeOperation = 'source-over';
        O.clearRect(0, 0, W, H);
        O.drawImage(base, 0, 0);
        O.globalCompositeOperation = 'destination-out';
        O.drawImage(cut, 0, 0);
        O.globalCompositeOperation = 'source-in';
        O.fillStyle = striped ? hatch(O, colour) : colour;
        O.fillRect(0, 0, W, H);
        c2d.save();
        c2d.setTransform(1, 0, 0, 1, 0, 0);
        c2d.globalAlpha = alpha;
        c2d.globalCompositeOperation = 'source-over';
        c2d.drawImage(layerB, 0, 0);
        c2d.restore();
    };
    paste(view.costume, layerA, MISS, 0.62, false);
    paste(layerA, view.costume, OVER, 0.75, true);
};

/**
 * 选区那个虚线框。
 *
 * 蚂蚁线（会动的虚线）这里没必要 —— 这一页的选区是「套框前先圈一块」，不是持续编辑的
 * 状态，静止的虚线加一层淡淡的填充就够看清，也不会跟碰撞体的实线轮廓混。
 * @param {CanvasRenderingContext2D} c2d 画布。
 * @param {{scale: number, ox: number, oy: number}} view 视口。
 * @param {{x0: number, y0: number, x1: number, y1: number}} area 选区（本地坐标）。
 */
export const paintArea = (c2d, view, area) => {
    const x = view.ox + (area.x0 * view.scale);
    const y = view.oy + (area.y0 * view.scale);
    const w = (area.x1 - area.x0) * view.scale;
    const h = (area.y1 - area.y0) * view.scale;
    c2d.save();
    c2d.fillStyle = 'rgba(53, 208, 196, 0.10)';
    c2d.fillRect(x, y, w, h);
    c2d.strokeStyle = '#35d0c4';
    c2d.lineWidth = 1;
    c2d.setLineDash([5, 4]);
    c2d.strokeRect(x + 0.5, y + 0.5, w, h);
    c2d.restore();
};

/**
 * 量一次：没盖住的比例、多余的比例。
 *
 * 在本地坐标的网格上采样，网格覆盖「造型的包围盒 ∪ 全部形状的包围盒」 —— 只量造型
 * 那块的话，整个画在角色外面的框会一点都不算多余。
 *
 * @param {function(): Promise<ImageData>} rasterize 宿主给的造型像素。
 * @param {{x0: number, y0: number, x1: number, y1: number}} bounds 造型包围盒（本地坐标）。
 * @param {Array<object>} hulls 生效中的碰撞体。
 * @returns {Promise<{miss: number, over: number, shapes: number}>} 两个比例（0–1）和参与的形状数。
 */
export const measure = async (rasterize, bounds, hulls) => {
    const usable = hulls.filter(h => bboxOf(h));
    const img = await rasterize();
    if (!img || !bounds) {
        return {miss: 0, over: 0, shapes: usable.length};
    }
    let x0 = bounds.x0, y0 = bounds.y0, x1 = bounds.x1, y1 = bounds.y1;
    for (const h of usable) {
        const b = bboxOf(h);
        x0 = Math.min(x0, b.x0);
        y0 = Math.min(y0, b.y0);
        x1 = Math.max(x1, b.x1);
        y1 = Math.max(y1, b.y1);
    }
    const w = Math.max(1, x1 - x0);
    const h = Math.max(1, y1 - y0);
    const step = Math.max(1, Math.ceil(Math.sqrt((w * h) / MAX_SAMPLES)));
    const data = img.data;
    let inCostume = 0;
    let inShape = 0;
    let bothCount = 0;
    for (let y = y0; y < y1; y += step) {
        const row = Math.round(y - bounds.y0);
        const inRow = row >= 0 && row < img.height;
        for (let x = x0; x < x1; x += step) {
            const col = Math.round(x - bounds.x0);
            const c = inRow && col >= 0 && col < img.width && data[(((row * img.width) + col) * 4) + 3] > ALPHA;
            let s = false;
            for (let i = 0; i < usable.length; i++) {
                if (pointIn(usable[i], x, y)) {
                    s = true;
                    break;
                }
            }
            if (c) {
                inCostume++;
            }
            if (s) {
                inShape++;
            }
            if (c && s) {
                bothCount++;
            }
        }
    }
    return {
        miss: inCostume ? (inCostume - bothCount) / inCostume : 0,
        over: inShape ? (inShape - bothCount) / inShape : 0,
        shapes: usable.length
    };
};
