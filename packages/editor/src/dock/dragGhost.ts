/**
 * 跨窗口桌面拖拽幽灵（Drag Ghost）前端控制器：
 *
 * 在 Windows 桌面端拖动 Blockly 积木或造型绘制器（paint2）图形组件离开所在窗口边界时，
 * 将被拖拽内容光栅化为带透明通道的 RGBA 图像，交给宿主原生 `WS_EX_LAYERED` 顶层幽灵窗口，
 * 实现在任意桌面位置、副屏或窗口间隙下始终在鼠标下方显示真实积木/组件预览。
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

import {clientBridge} from '@/client/mode';

export interface DragGhostImage {
    rgba: Uint8Array;
    width: number;
    height: number;
    grabX: number;
    grabY: number;
}

const MAX_GHOST_DIM = 480;

let ghostVisible = false;
let activeImage: DragGhostImage | null = null;

export const isDragGhostSupported = (): boolean =>
    Boolean(clientBridge()?.tearOffWindow?.showDragGhost && clientBridge()?.tearOffWindow?.hideDragGhost);

export const showDragGhostImage = (img: DragGhostImage): void => {
    const host = clientBridge()?.tearOffWindow;
    if (!host?.showDragGhost) return;
    if (ghostVisible && activeImage === img) return;
    ghostVisible = true;
    activeImage = img;
    void host.showDragGhost(img).catch(() => {
        ghostVisible = false;
        activeImage = null;
    });
};

export const hideDragGhost = (): void => {
    if (!ghostVisible) return;
    ghostVisible = false;
    activeImage = null;
    const host = clientBridge()?.tearOffWindow;
    if (!host?.hideDragGhost) return;
    void host.hideDragGhost().catch(() => {});
};

export const isDragGhostVisible = (): boolean => ghostVisible;

export const onDesktopDragGhostRelease = (
    handler: (payload: {physX: number; physY: number}) => void
): (() => void) => {
    const host = clientBridge()?.tearOffWindow;
    if (!host?.onDragGhostRelease) return () => {};
    return host.onDragGhostRelease(payload => {
        ghostVisible = false;
        activeImage = null;
        handler(payload);
    });
};

const BLOCKLY_SVG_STYLE = `
.blocklyText {
  fill: #fff;
  font-family: "Helvetica Neue", Helvetica, "PingFang SC", "Microsoft YaHei", sans-serif;
  font-size: 12pt;
  font-weight: 500;
}
.blocklyNonEditableText > text, .blocklyEditableText > text {
  fill: #575E75;
}
.blocklyDropdownText {
  fill: #fff !important;
}
.blocklyNonEditableText > rect, .blocklyEditableText > rect {
  fill: #fff;
}
`;

/**
 * 将正在拖拽的 Blockly 积木栈 SVG 渲染为带 Alpha 通道的物理像素 RGBA 图像。
 *
 * @param block 正在拖拽的顶层积木。
 * @param workspace 当前所属工作区。
 * @param clientX 光标在工作区所在窗口中的 CSS clientX。
 * @param clientY 光标在工作区所在窗口中的 CSS clientY。
 */
export const rasterizeBlockSvg = async (
    block: any,
    workspace: any,
    clientX: number,
    clientY: number
): Promise<DragGhostImage | null> => {
    const svgRoot: SVGGElement | null = block?.getSvgRoot?.() ?? null;
    const parentSvg: SVGSVGElement | null = workspace?.getParentSvg?.() ?? null;
    if (!svgRoot || !parentSvg) return null;

    let bbox: DOMRect | null = null;
    let rect: DOMRect | null = null;
    try {
        bbox = svgRoot.getBBox();
    } catch {
        bbox = null;
    }
    try {
        rect = svgRoot.getBoundingClientRect();
    } catch {
        rect = null;
    }
    const wsScale = typeof workspace?.scale === 'number' && workspace.scale > 0 ? workspace.scale : 0.675;
    const rawW = (rect && rect.width > 0) ? rect.width : ((bbox && bbox.width > 0) ? bbox.width * wsScale : 140);
    const rawH = (rect && rect.height > 0) ? rect.height : ((bbox && bbox.height > 0) ? bbox.height * wsScale : 44);
    const vbBaseX = bbox && bbox.width > 0 ? bbox.x : 0;
    const vbBaseY = bbox && bbox.height > 0 ? bbox.y : 0;
    const vbBaseW = bbox && bbox.width > 0 ? bbox.width : rawW / wsScale;
    const vbBaseH = bbox && bbox.height > 0 ? bbox.height : rawH / wsScale;

    const win = parentSvg.ownerDocument?.defaultView ?? window;
    const dpr = Math.max(1, Math.min(2, win.devicePixelRatio || 1));

    const pad = 4;
    const vbX = vbBaseX - pad;
    const vbY = vbBaseY - pad;
    const vbW = vbBaseW + pad * 2;
    const vbH = vbBaseH + pad * 2;

    const scaleX = rawW / Math.max(1, vbBaseW);
    const scaleY = rawH / Math.max(1, vbBaseH);
    const cssW = Math.max(1, vbW * scaleX);
    const cssH = Math.max(1, vbH * scaleY);

    let physW = Math.max(1, Math.round(cssW * dpr));
    let physH = Math.max(1, Math.round(cssH * dpr));
    let downscale = 1;
    if (physW > MAX_GHOST_DIM || physH > MAX_GHOST_DIM) {
        downscale = Math.min(MAX_GHOST_DIM / physW, MAX_GHOST_DIM / physH);
        physW = Math.max(1, Math.round(physW * downscale));
        physH = Math.max(1, Math.round(physH * downscale));
    }

    const grabCssX = rect && rect.width > 0 && Number.isFinite(clientX)
        ? Math.max(0, Math.min(cssW, clientX - rect.left + pad * scaleX))
        : cssW * 0.3;
    const grabCssY = rect && rect.height > 0 && Number.isFinite(clientY)
        ? Math.max(0, Math.min(cssH, clientY - rect.top + pad * scaleY))
        : Math.min(24, cssH * 0.5);
    const grabX = grabCssX * dpr * downscale;
    const grabY = grabCssY * dpr * downscale;

    const svgNS = 'http://www.w3.org/2000/svg';
    const wrapper = document.createElementNS(svgNS, 'svg');
    wrapper.setAttribute('xmlns', svgNS);
    wrapper.setAttribute('xmlns:xlink', 'http://www.w3.org/1999/xlink');
    wrapper.setAttribute('width', String(physW));
    wrapper.setAttribute('height', String(physH));
    wrapper.setAttribute('viewBox', `${vbX} ${vbY} ${vbW} ${vbH}`);

    const styleEl = document.createElementNS(svgNS, 'style');
    styleEl.textContent = BLOCKLY_SVG_STYLE;
    wrapper.appendChild(styleEl);

    const defs = parentSvg.querySelector('defs');
    if (defs) {
        wrapper.appendChild(defs.cloneNode(true));
    }

    const clone = svgRoot.cloneNode(true) as SVGGElement;
    clone.removeAttribute('transform');
    // 移除可能导致 SVG 光栅化失败或污染画布的 foreignObject 与非 data: 外部图片引用
    for (const fo of clone.querySelectorAll('foreignObject')) {
        fo.remove();
    }
    for (const img of clone.querySelectorAll('image')) {
        const href = img.getAttribute('href') || img.getAttribute('xlink:href') || '';
        if (!href || !href.startsWith('data:')) {
            img.remove();
        }
    }
    wrapper.appendChild(clone);

    const xml = new XMLSerializer().serializeToString(wrapper);
    const dataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(xml)}`;

    const img = await new Promise<HTMLImageElement | null>(resolve => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => resolve(null);
        el.src = dataUrl;
    });

    const canvas = document.createElement('canvas');
    canvas.width = physW;
    canvas.height = physH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    let drawn = false;
    if (img) {
        try {
            ctx.globalAlpha = 0.92;
            ctx.drawImage(img, 0, 0, physW, physH);
            drawn = true;
        } catch {
            drawn = false;
        }
    }
    if (!drawn) {
        // 兜底：若个别含特殊元素的积木无法转成 SVG 图像，画一块同色圆角积木占位，避免幽灵消失
        ctx.clearRect(0, 0, physW, physH);
        ctx.globalAlpha = 0.9;
        ctx.fillStyle = typeof block?.getColour === 'function' ? (block.getColour() || '#4c97ff') : '#4c97ff';
        const r = Math.min(10 * dpr, physH / 2);
        ctx.beginPath();
        ctx.roundRect(2, 2, Math.max(4, physW - 4), Math.max(4, physH - 4), r);
        ctx.fill();
    }

    let imageData: ImageData;
    try {
        imageData = ctx.getImageData(0, 0, physW, physH);
    } catch {
        return null;
    }

    return {
        rgba: new Uint8Array(imageData.data.buffer, imageData.data.byteOffset, imageData.data.byteLength),
        width: physW,
        height: physH,
        grabX,
        grabY
    };
};

/**
 * 为跨窗口拖动标签页生成一张与 `.dock-drag-ghost` 风格一致的透明胶囊图。
 */
export const rasterizeTabGhost = (title: string, count = 1): DragGhostImage | null => {
    const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    const isLight =
        document.documentElement.dataset.bootTheme === 'light' ||
        document.documentElement.getAttribute('data-theme') === 'light';
    const label = count > 1 ? `${title} (${count})` : title;
    const fontSize = Math.round(12 * dpr);
    const padX = Math.round(12 * dpr);
    const physH = Math.round(30 * dpr);

    const canvas = document.createElement('canvas');
    const measureCtx = canvas.getContext('2d');
    if (!measureCtx) return null;
    measureCtx.font = `500 ${fontSize}px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
    const textW = Math.ceil(measureCtx.measureText(label).width);
    const physW = Math.min(MAX_GHOST_DIM, Math.max(Math.round(72 * dpr), textW + padX * 2 + Math.round(8 * dpr)));

    canvas.width = physW;
    canvas.height = physH;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    const r = Math.round(8 * dpr);
    ctx.fillStyle = isLight ? 'rgba(255, 255, 255, 0.94)' : 'rgba(34, 38, 46, 0.94)';
    ctx.strokeStyle = isLight ? 'rgba(0, 0, 0, 0.16)' : 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = Math.max(1, dpr);
    ctx.beginPath();
    ctx.roundRect(dpr, dpr, physW - dpr * 2, physH - dpr * 2, r);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = isLight ? '#1f2329' : '#f0f3f8';
    ctx.font = `500 ${fontSize}px "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif`;
    ctx.textBaseline = 'middle';
    ctx.fillText(label, padX, physH / 2 + dpr * 0.5, physW - padX * 2);

    try {
        const imageData = ctx.getImageData(0, 0, physW, physH);
        return {
            rgba: new Uint8Array(imageData.data.buffer, imageData.data.byteOffset, imageData.data.byteLength),
            width: physW,
            height: physH,
            grabX: Math.min(Math.round(24 * dpr), Math.round(physW * 0.35)),
            grabY: Math.round(physH * 0.5)
        };
    } catch {
        return null;
    }
};
