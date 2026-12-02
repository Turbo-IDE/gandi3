import {PathData, SubPath} from './path';
import {TextNode, textLayout} from './doc';
import {outlineText} from './glyphs';

export {commandsToSubPaths} from './glyphs';
export type {Cmd} from './glyphs';

/**
 * 文字转路径:把一个文字节点变成矢量轮廓。
 *
 * 字形从哪来、每个字摆在哪，见 model/glyphs —— 原则是**和屏幕上画出来的一样**:主字体
 * 缺的字跟着浏览器回退、字重挑对那一份、合成的粗体斜体照做、字距照浏览器量的。基线
 * 跟渲染器(paintText)用同一份 textLayout,转完的轮廓落在文字原来的位置。
 */

export interface TextToPathData {
    /** 轮廓;一个字都没有(全是空白)时是 null。 */
    path: PathData | null;
    /** 屏幕上本来就是方框、取不到字形的字。非空时调用方不该转这个节点。 */
    missing: string[];
}

/** 把文字节点的每一行取轮廓,合成一条路径(字形用非零环绕填充,洞是反绕的)。 */
export const textToPathData = async (node: TextNode): Promise<TextToPathData> => {
    const {lines, missing} = await outlineText(node);
    const {baselines} = textLayout(node);
    const subPaths: SubPath[] = [];
    lines.forEach((line, i) => {
        // 基线取的就是 paintText 用的那一条(doc.ts 量出来的),转完落在原位。
        const y = baselines[i] ?? 0;
        // 对齐和画布一样按整行的推进宽度算(画布的 textAlign 用的就是它)。
        const x0 = node.align === 'center' ? -line.width / 2 : node.align === 'right' ? -line.width : 0;
        for (const cluster of line.clusters) {
            const dx = x0 + cluster.x;
            for (const sub of cluster.subPaths) {
                subPaths.push({
                    closed: sub.closed,
                    anchors: sub.anchors.map(a => ({...a, at: {x: a.at.x + dx, y: a.at.y + y}}))
                });
            }
        }
    });
    return {path: subPaths.length > 0 ? {subPaths} : null, missing};
};
