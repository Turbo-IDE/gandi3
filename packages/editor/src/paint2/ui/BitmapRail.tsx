import React from 'react';
import {BitmapTool, Editor} from './useEditor';
import {toolKey} from './bitmapKeys';
import {icons} from './icons';
import {t, tm} from '@/i18n';

/**
 * 像素模式的工具竖栏。
 *
 * 工具从顶栏搬到画布左边贴着站成一竖条 —— Aseprite / Photoshop / Krita 都是这个
 * 位置。理由不是「别人都这样」：工具是整块编辑器里点得最频繁的东西，顶栏横着排
 * 时它和颜色、色板、画布开关、「完成」挤同一条，条子一窄先被挤掉的就是它；竖栏
 * 的长度由编辑器的高度管，横向再窄也不动它一根汗毛。顶栏腾出来的地方正好给当前
 * 工具的选项，选项不必再单开一行。
 *
 * 分组之间不用竖线那种 `.p2-sep`，改成一道细线加一段空档：竖着排的时候一条横线
 * 就是天然的分隔，比挤出来的一像素竖线清楚。
 *
 * 长相是中性灰的（见 paint2.css 的 .p2-rail）：选中那颗靠亮图标 + 浅底方块认，
 * 不靠强调色 —— 这一条永远有一颗是选中的，用彩色等于画布边上一直挂着一块色。
 */

interface Tool {
    id: BitmapTool;
    name: string;
    icon: React.ReactNode;
}

// 画笔、铅笔、橡皮、油漆桶、取色跟矢量工具条上那几颗是同一幅图（见 icons.tsx）。
export const TOOLS: Tool[] = [
    {id: 'marquee', name: tm('选框'), icon: icons.marquee},
    {id: 'lasso', name: tm('套索'), icon: icons.lasso},
    {id: 'wand', name: tm('魔棒'), icon: icons.wand},
    {id: 'brush', name: tm('画笔', '工具'), icon: icons.brush},
    {id: 'pencil', name: tm('铅笔'), icon: icons.pencil},
    {id: 'eraser', name: tm('橡皮'), icon: icons.eraser},
    {id: 'fill', name: tm('油漆桶'), icon: icons.fill},
    {id: 'line', name: tm('直线'), icon: icons.line},
    {id: 'rect', name: tm('矩形'), icon: icons.rect},
    {id: 'ellipse', name: tm('椭圆'), icon: icons.ellipse},
    {id: 'pick', name: tm('取色'), icon: icons.eyedropper},
    {id: 'move', name: tm('移动'), icon: icons.move}
];

/** 选区 / 绘制 / 形状 / 其它，竖栏和文档里的顺序都按这个。 */
const GROUPS: BitmapTool[][] = [
    ['marquee', 'lasso', 'wand'],
    ['brush', 'pencil', 'eraser', 'fill'],
    ['line', 'rect', 'ellipse'],
    ['pick', 'move']
];

export const byId = (id: BitmapTool): Tool | undefined => TOOLS.find(x => x.id === id);

/**
 * 面板矮了就把按钮收小一号，还装不下才滚。
 *
 * 造型编辑器是块可停靠的面板，高度什么数都可能；十三颗 36 像素的按钮要 500 多
 * 像素，半屏高的面板装不下。先收成 32（一竖条还是一眼扫得完），实在不行再滚 ——
 * 一上来就给滚动条，等于让人为了点「移动」先滚一下。
 */
const useCompact = (ref: React.RefObject<HTMLElement>): boolean => {
    const [compact, setCompact] = React.useState(false);
    React.useEffect(() => {
        const el = ref.current;
        if (!el) {
            return undefined;
        }
        // 量的是内容比盒子高多少：36 档放不下就进 32 档，32 档还放不下由 CSS 去滚。
        const measure = (): void => setCompact(prev => {
            const over = el.scrollHeight > el.clientHeight + 1;
            // 回 36 档要留出十三颗按钮各长 4 像素的余量，不然两档之间来回跳。
            return prev ? over || el.scrollHeight > el.clientHeight - 60 : over;
        });
        measure();
        const ro = new ResizeObserver(measure);
        ro.observe(el);
        return () => ro.disconnect();
    }, [ref]);
    return compact;
};

const BitmapRail: React.FC<{editor: Editor}> = ({editor}) => {
    const {brush} = editor;
    const rail = React.useRef<HTMLDivElement>(null);
    const compact = useCompact(rail);
    const hasRegion = editor.region !== null;

    return (
        <div ref={rail} className={`p2-rail${compact ? ' is-compact' : ''}`} role="toolbar">
            {GROUPS.map((ids, gi) => (
                <React.Fragment key={ids[0]}>
                    {gi > 0 ? <div className="p2-rail-gap" /> : null}
                    {ids.map(id => {
                        const tool = byId(id) as Tool;
                        return (
                            <button
                                key={id}
                                type="button"
                                className={`p2-tool${brush.tool === id ? ' is-on' : ''}`}
                                title={`${t(tool.name)}  ${toolKey(id)}`}
                                aria-pressed={brush.tool === id}
                                onClick={() => editor.setBrush({...brush, tool: id})}
                            >
                                {tool.icon}
                            </button>
                        );
                    })}
                    {gi === GROUPS.length - 1 ? (
                        <button
                            type="button"
                            className="p2-tool"
                            title={`${t('裁剪到选区')}  ${toolKey('crop')}`}
                            // 变换到一半时选区还是变换前的那块，照它裁就裁错了。
                            disabled={!hasRegion || editor.pixelTransform !== null}
                            onClick={editor.cropPixels}
                        >{icons.crop}</button>
                    ) : null}
                </React.Fragment>
            ))}
        </div>
    );
};

export default BitmapRail;
