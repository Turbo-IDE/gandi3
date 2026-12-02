/**
 * 工作区缩放按钮的图标跟着主题。
 *
 * 积木库画的是三张写死颜色的 PNG（放大、缩小、复位，拼成一张竖卡片），CSS 改不了图里的颜色，
 * 所以换成按主题令牌现画的 SVG。顺序和位置照 gandi-blocks 的 zoom_controls.js。
 */

import {onUiScale, uiScale} from '@/ui/uiScale';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const SIZE = 36;
const XLINK = 'http://www.w3.org/1999/xlink';

const GLYPHS = [
    // 缩小
    '<circle cx="17" cy="17" r="6"/><path d="M21.5 21.5L25 25M14.5 17h5"/>',
    // 放大
    '<circle cx="17" cy="17" r="6"/><path d="M21.5 21.5L25 25M14.5 17h5M17 14.5v5"/>',
    // 复位
    '<path d="M11 15h14M11 21h14"/>'
];

/** 卡片的这一段：放大在最上面（上圆角），复位在最下面（下圆角），中间夹一条分隔线。 */
const cardPath = (index: number, r: number): string => {
    const e = SIZE - 0.5;
    const s = 0.5;
    if (index === 1) {
        return `M${s} ${SIZE}V${s + r}Q${s} ${s} ${s + r} ${s}H${e - r}Q${e} ${s} ${e} ${s + r}V${SIZE}`;
    }
    if (index === 2) {
        return `M${s} 0V${e - r}Q${s} ${e} ${s + r} ${e}H${e - r}Q${e} ${e} ${e} ${e - r}V0`;
    }
    return `M${s} 0V${SIZE}M${e} 0V${SIZE}`;
};

const iconUrl = (index: number): string => {
    const style = getComputedStyle(document.documentElement);
    const read = (name: string): string => style.getPropertyValue(name).trim();
    // 圆角倍数可以是 0（「像素」主题）：不能写 `|| 1`，那会把直角又变回 8px 的圆角。
    const radius = parseFloat(read('--g-radius'));
    const r = Math.min(12, 8 * (Number.isFinite(radius) ? radius : 1));
    const line = read('--g-line-strong') || read('--g-line');
    const path = cardPath(index, r);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">` +
        // 中间那段的轮廓只有左右两条线，围不出面，底色单独铺满。
        `<path d="${index === 0 ? `M0 0H${SIZE}V${SIZE}H0Z` : `${path}Z`}" fill="${read('--g-panel-solid')}"/>` +
        `<path d="${path}" fill="none" stroke="${line}"/>` +
        (index === 2 ? '' : `<path d="M6 ${SIZE - 0.5}H${SIZE - 6}" stroke="${line}"/>`) +
        `<g fill="none" stroke="${read('--g-text')}" stroke-width="1.6" stroke-linecap="round">${GLYPHS[index]}</g></svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
};

const paint = (group: Element): void => {
    Array.from(group.querySelectorAll('image')).forEach((image, index) => {
        image.setAttributeNS(XLINK, 'xlink:href', iconUrl(index));
    });
};

/** 页面上所有工作区的缩放按钮重画一遍；主题应用后调。 */
export const repaintZoomIcons = (): void => {
    document.querySelectorAll('.blocklyZoom').forEach(paint);
};

/**
 * 按钮跟着界面大小缩（ui/uiScale），和顶栏、侧栏的按钮一样大。
 *
 * 积木库按 36 × 124 的固定尺寸把整组摆到右下角（zoom_controls.js 的 position），这里在它摆完之后
 * 以右下角为锚点缩放：右边距、下边距不变，按钮往角落收。画布的缩放不影响它（它不在积木画布里）。
 * 界面大小最小 50%，按钮最小 18px，和同屏其它按钮同一个比例。
 */
const scaleToUi = (controls: Any): void => {
    const group = controls.svgGroup_;
    const s = uiScale();
    if (!group || Math.abs(s - 1) < 1e-6) {
        return;
    }
    // 从右到左的界面里按钮在左下角，左边不动。
    const left = controls.left_ + (controls.workspace_?.RTL ? 0 : controls.WIDTH_ * (1 - s));
    const top = controls.top_ + controls.HEIGHT_ * (1 - s);
    group.setAttribute('transform', `translate(${left},${top}) scale(${s})`);
};

/** 新建的工作区一出来就是主题的颜色。注入之前调。 */
export const installZoomIcons = (Blockly: Any): void => {
    const proto = Blockly?.ZoomControls?.prototype;
    if (!proto?.createDom || proto.createDom.gandiThemed) {
        return;
    }
    const createDom = proto.createDom;
    proto.createDom = function (this: Any): Element {
        const group = createDom.call(this);
        paint(group);
        return group;
    };
    proto.createDom.gandiThemed = true;

    const position = proto.position;
    proto.position = function (this: Any): void {
        position.call(this);
        scaleToUi(this);
    };
    // 界面大小变了不一定引起工作区 resize（面板尺寸可能没变），自己重摆一次。
    onUiScale(() => {
        for (const ws of Blockly.Workspace?.getAll?.() ?? []) {
            ws.zoomControls_?.position?.();
        }
    });
};
