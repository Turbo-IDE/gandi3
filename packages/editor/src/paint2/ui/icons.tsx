import React from 'react';
import {
    LuBrush, LuCircle, LuCrop, LuEraser, LuFilm, LuHighlighter, LuImagePlus, LuLasso, LuMagnet, LuMousePointer2, LuMoon,
    LuMove, LuPaintBucket, LuPaintRoller, LuPencil, LuPenTool, LuPentagon, LuPipette, LuRuler, LuSquare,
    LuSquareDashed, LuStar, LuSun, LuType, LuWandSparkles
} from 'react-icons/lu';

/**
 * 造型编辑器的图标，一套。
 *
 * 矢量工具条、位图竖栏、工具组的下拉菜单、画布开关用的都是这里的 —— 以前三处各画
 * 各的：线宽 1.4 / 1.8 / 2.6 混着用，画笔和橡皮缩到 0.9 倍，磁铁却是粗笔画，同一条
 * 工具条上的图标大小、粗细、风格都对不上。
 *
 * 能用 Lucide 的就用它：编辑器其余地方（造型条、菜单、右上角的撤销和缩放）用的就是
 * 这一套，工具条跟它们是同一种笔画。Lucide 没有的（直线、位图、舞台边界）按它的规矩
 * 自己画：24 格、线宽 2、圆头圆角、四周留 2 格。
 *
 * 显示尺寸由 CSS 定（`.p2-tool svg`、`.p2-tool-menu-icon svg`），这里只给一个缺省值。
 */

const SIZE = 18;

/** 自己画的那几个：跟 Lucide 同一套坐标和笔画。 */
const Drawn: React.FC<{children: React.ReactNode}> = ({children}) => (
    <svg
        width={SIZE}
        height={SIZE}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
    >{children}</svg>
);

/** 直线：一条斜线，两头各一个端点 —— 光一条斜线在 18 像素下像个斜杠字符。 */
const LineIcon: React.FC = () => (
    <Drawn>
        <path d="M6.5 17.5 17.5 6.5" />
        <circle cx="5" cy="19" r="2" />
        <circle cx="19" cy="5" r="2" />
    </Drawn>
);

/** 位图：一块画布，对角两个实心像素 —— 跟「导入图片」那张风景画分开。 */
const BitmapIcon: React.FC = () => (
    <Drawn>
        <rect x="3" y="3" width="18" height="18" rx="2" />
        <rect x="7" y="7" width="5" height="5" rx="0.5" fill="currentColor" stroke="none" />
        <rect x="12" y="12" width="5" height="5" rx="0.5" fill="currentColor" stroke="none" />
    </Drawn>
);

/** 舞台边界：一个横的取景框，正中一个十字 —— 舞台是 4:3 的，旋转中心就在正中。 */
const StageIcon: React.FC = () => (
    <Drawn>
        <path d="M3 9V7a2 2 0 0 1 2-2h2" />
        <path d="M17 5h2a2 2 0 0 1 2 2v2" />
        <path d="M21 15v2a2 2 0 0 1-2 2h-2" />
        <path d="M7 19H5a2 2 0 0 1-2-2v-2" />
        <path d="M12 10v4M10 12h4" />
    </Drawn>
);

/** 节点：指针加一个锚点方块 —— Lucide 的样条曲线更像「画曲线」，不像「编辑节点」。 */
const NodeIcon: React.FC = () => (
    <Drawn>
        <path
            transform="translate(-1.2 -1.2) scale(0.85)"
            d="M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z"
        />
        <rect x="14" y="14" width="6" height="6" rx="1" fill="currentColor" />
    </Drawn>
);

const lu = (Icon: React.ComponentType<{size?: number; 'aria-hidden'?: boolean}>): React.ReactNode =>
    <Icon size={SIZE} aria-hidden />;

export const icons = {
    select: lu(LuMousePointer2),
    node: <NodeIcon />,
    pen: lu(LuPenTool),
    pencil: lu(LuPencil),
    brush: lu(LuBrush),
    /* 画笔的笔型：马克笔、色块（滚筒 —— 刷一片）。铅笔、毛笔用上面两个。 */
    marker: lu(LuHighlighter),
    roller: lu(LuPaintRoller),
    eraser: lu(LuEraser),
    rect: lu(LuSquare),
    ellipse: lu(LuCircle),
    polygon: lu(LuPentagon),
    star: lu(LuStar),
    line: <LineIcon />,
    bitmap: <BitmapIcon />,
    text: lu(LuType),
    image: lu(LuImagePlus),
    video: lu(LuFilm),
    eyedropper: lu(LuPipette),
    fill: lu(LuPaintBucket),
    marquee: lu(LuSquareDashed),
    lasso: lu(LuLasso),
    wand: lu(LuWandSparkles),
    move: lu(LuMove),
    crop: lu(LuCrop),
    moon: lu(LuMoon),
    sun: lu(LuSun),
    stage: <StageIcon />,
    rulers: lu(LuRuler),
    snap: lu(LuMagnet)
};
