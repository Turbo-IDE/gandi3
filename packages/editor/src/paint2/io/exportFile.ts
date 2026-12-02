import {Doc, NodeId, docBounds, findNode} from '../model/doc';
import {Rect, rectGrow, rectUnion} from '../model/geom';
import {tightBoundsIn} from '../model/doc';
import {DARK, LIGHT, draw} from '../render/render';
import {viewportOf} from '../render/viewport';
import {mat} from '../model/geom';
import {writeSVG} from './svgOut';
import {allowTakeOut} from '@/client/sourcePolicy';

/**
 * 把画布上的东西导出成文件。
 *
 * 导出的范围是内容本身，不是视野 —— 这是无限画布上唯一说得通的取景：屏幕上看
 * 到多少取决于你把画布拖到哪里了，而那跟你想要的图没有关系。选中了东西就只导
 * 出那些，什么都没选就是整幅。
 */

export type ExportFormat = 'png' | 'svg';

/** 要导出的那一块，文档坐标。 */
const areaOf = (doc: Doc, ids: NodeId[]): Rect | null => {
    if (ids.length === 0) {
        return docBounds(doc);
    }
    let box: Rect | null = null;
    for (const id of ids) {
        const node = findNode(doc, id);
        box = rectUnion(box, node ? tightBoundsIn(node) : null);
    }
    return box;
};

/**
 * 只留下选中的那些。
 *
 * 导出选中的部分时，别的东西不能画进去，但也不能真的从文档里删掉 —— 所以造一
 * 份只含它们的文档，原来那份一个字节都不动。
 */
const onlyThese = (doc: Doc, ids: NodeId[]): Doc => {
    if (ids.length === 0) {
        return doc;
    }
    const want = new Set(ids);
    return {
        ...doc,
        children: doc.children.filter(n => want.has(n.id))
    };
};

export interface ExportOptions {
    format: ExportFormat;
    /** PNG 的倍数；SVG 用不上。 */
    scale?: number;
    /** 亮色还是暗色的透明背景棋盘 —— 导出永远是透明的，这只影响抗锯齿边缘。 */
    theme?: 'light' | 'dark';
    /** 边上留一点，阴影和外描边才不会被切掉。 */
    padding?: number;
}

/** 导出成 PNG，返回一个 blob。 */
export const toPNG = (
    doc: Doc, ids: NodeId[], options: ExportOptions
): Promise<Blob | null> => {
    const scale = Math.max(0.05, Math.min(16, options.scale ?? 1));
    const area = areaOf(doc, ids);
    if (!area || area.width <= 0 || area.height <= 0) {
        return Promise.resolve(null);
    }
    const padded = rectGrow(area, options.padding ?? 0);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(padded.width * scale));
    canvas.height = Math.max(1, Math.round(padded.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return Promise.resolve(null);
    }
    /*
     * 背景要留空。
     *
     * draw 平时会铺上编辑器的底色和网格，那是给编辑看的；导出的图必须是透明
     * 的，否则贴到别处就多出一块灰底。所以这里给它一个透明的主题。
     */
    const base = options.theme === 'light' ? LIGHT : DARK;
    draw(ctx, {
        doc: onlyThese(doc, ids),
        view: viewportOf(mat(scale, 0, 0, scale, -padded.x * scale, -padded.y * scale)),
        theme: {
            ...base,
            background: 'transparent',
            grid: 'transparent',
            gridStrong: 'transparent',
            origin: 'transparent'
        },
        width: canvas.width,
        height: canvas.height,
        ratio: 1
    });
    return new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
};

/** 导出成 SVG，返回文本。 */
export const toSVG = (doc: Doc, ids: NodeId[]): string =>
    writeSVG(onlyThese(doc, ids)).svg;

/**
 * 存到本地。
 *
 * 用一个临时的 <a download>：这是浏览器里唯一不需要服务端配合、也不会被弹窗
 * 拦截的存文件方式（前提是在一次真实点击里调用）。
 */
export const download = (blob: Blob, name: string): void => {
    if (!allowTakeOut()) {
        return;
    }
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    // 立刻回收会让下载在某些浏览器里断掉，等一拍再放。
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
};

export const exportNow = async (
    doc: Doc, ids: NodeId[], name: string, options: ExportOptions
): Promise<boolean> => {
    if (options.format === 'svg') {
        download(new Blob([toSVG(doc, ids)], {type: 'image/svg+xml'}), `${name}.svg`);
        return true;
    }
    const blob = await toPNG(doc, ids, options);
    if (!blob) {
        return false;
    }
    const scale = options.scale ?? 1;
    download(blob, `${name}${scale === 1 ? '' : `@${scale}x`}.png`);
    return true;
};
