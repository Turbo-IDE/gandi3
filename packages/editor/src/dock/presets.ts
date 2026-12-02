import {uiLayoutScale, uiPx} from '@/ui/uiScale';
import {ANCHOR_INSET, ANCHOR_RIGHT, DockLayout, STAGE_FLOAT_Y, group, panelsIn, split} from './model';
import {parsePanelId} from '@/panels/registry';
import type {ToolboxState} from './toolboxState';
import {TOOLBOX_WIDTH_DEFAULT} from '@/settings';
import {tm} from '@/i18n';
import {floatingMinWidth} from './minSize';

/**
 * The layouts the editor ships with.
 *
 * These are in the source rather than in the browser's storage, so everyone who
 * opens the editor gets them -- which is the difference between "a layout I
 * saved" and "the layout this editor has".  A layout worked out by hand is
 * exported from the layout menu and pasted in here.
 *
 * The first one is the default: what a first visit opens with, and what 默认布局
 * goes back to.
 */

export interface Preset {
    id: string;
    name: string;
    layout: DockLayout;
    /** 这套布局配什么样的积木栏。 */
    toolbox: ToolboxState;
}

/**
 * What opens on a first visit.
 *
 * Exported from the editor and pasted in whole, which is why it reads as data
 * rather than as the split()/group() calls the classic one below uses: it is
 * an arrangement somebody worked out by moving panels about, and the shape it
 * was left in is the shape that matters.
 *
 * The sprite tree and the palette share the left half; blocks, costumes and
 * sounds are stacked in one group down the right, which is where the work
 * happens; the stage floats over the top right, out of the way until it is
 * wanted.
 *
 * **场景不占位置。** 它是「现在在作品的哪一幕」，是导航不是编辑区，日常只需要
 * 顶栏那颗胶囊；要管理（改名、副本、排序）从胶囊里弹一扇悬浮窗。上一版把它做成
 * 左上角一条常驻面板，代价是一个和工作区平级的格子九成时间是空白 —— 卡片是流式
 * 的一行，内容高度封顶就那么多，剩下的全是白给。
 */
export const DEFAULT_LAYOUT: DockLayout = {
    root: {
        kind: 'split',
        id: 'preset-split-root',
        direction: 'row',
        children: [
            {
                kind: 'split',
                id: 'preset-split-left',
                direction: 'row',
                children: [
                    {
                        kind: 'group',
                        id: 'preset-group-sprites',
                        panels: ['sprites'],
                        active: 'sprites'
                    },
                    {
                        kind: 'group',
                        id: 'preset-group-toolbox',
                        panels: ['toolbox'],
                        active: 'toolbox'
                    }
                ],
                weights: [0.5, 0.5]
            },
            {
                kind: 'group',
                id: 'preset-group-editors',
                /*
                 * 「资源」跟三个编辑器一组，排末尾。它是作品级的素材表，三栏（树 /
                 * 网格 / 详情）至少要七百像素，只有这一组够宽；角色组在 1920 屏上
                 * 才 285px，塞进去第一眼就是残缺的。「数据」同理（两栏），排在资源后面。
                 */
                panels: ['blocks', 'costumes', 'sounds', 'library', 'datapanel'],
                active: 'blocks'
            }
        ],
        weights: [0.29737224157645403, 0.702627758423546]
    },
    floating: [
        {
            id: 'preset-float-stage',
            panels: ['stage'],
            active: 'stage',
            /*
             * 贴右上角，跟屏幕走，并且**离边留一点**。
             *
             * 原来写死的是 `x: 1760` —— 那是照某一台两千二百多像素宽的屏量出
             * 来的：窄屏上舞台整个飘到屏幕外，宽屏上右边又空一大条，两头都不
             * 对。`ANCHOR_RIGHT` 是"锚在右边缘"的约定，落位在 `DockContext`
             * 的 `fitFloating` 里做（见 `model.ts` 上那段说明）。
             */
            x: ANCHOR_RIGHT,
            y: STAGE_FLOAT_Y,
            /*
             * 高度照 4:3 的画面配：内容区宽 500，画面要 375 高，加上绿旗那排 47、
             * 标题栏 32 和上下两道边线。配不上的话画面四周就多出一圈空。
             */
            width: 502,
            height: 456,
            z: 1,
            /*
             * 贴在编辑器那一组上，跟着它的页签走（见 floatContext.ts）：
             * 工作区 → 普通窗口；造型 → 缩成右下角的小预览；声音 / 资源 → 收起，
             * 标签条右端留个胶囊。不写的话首次渲染后也会按位置量出来，但那要
             * 等一帧，首屏会先按普通窗口画一下再变 —— 写死了就没有那一下。
             */
            contextGroupId: 'preset-group-editors'
        }
    ],
    hidden: [],
    maximised: null
};

/**
 * The arrangement the editor used to open with, kept as a way back.
 *
 * Blocks, costumes and sounds stacked in one group, so switching between them
 * is a click on a tab -- the three editors Scratch puts behind tabs, in the
 * place Scratch puts them -- with the stage above the sprites on the right.
 */
/*
 * 经典布局配的是**内置**积木栏：积木栏在工作区里面，所以面板树里没有独立的
 * 积木栏那一栏 —— 左边一整块给编辑器，右边一竖条是舞台在上、角色在下。
 * 见 `toolbox`：切到这套布局时积木栏自动切成内置、靠左。
 *
 * 从编辑器里导出来的，权重照抄：左边那组 0.785；舞台只留三成多 —— 右栏本来就窄，
 * 舞台再高也看不清，角色列表反而常翻页。
 */
const CLASSIC_LAYOUT: DockLayout = {
    root: split('row', [
        // 「资源」跟三个编辑器一组，排末尾：它是作品级的素材表，三栏（树 / 网格 /
        // 详情）至少要七百像素，只有这一组够宽；角色组在 1920 屏上才 285px。
        group(['blocks', 'costumes', 'sounds', 'library', 'datapanel']),
        split('column', [group(['stage']), group(['sprites'])], [0.35, 0.65])
    ], [0.785, 0.215]),
    floating: [],
    hidden: ['toolbox'],
    maximised: null
};

/*
 * 竖着拿的平板：上面一排舞台和角色，下面一整块给编辑器，积木栏内置在工作区里。
 *
 * 默认布局是照横屏排的：左半边角色和积木栏各分一半、舞台浮在右上角。竖屏上那
 * 一半只剩两百来像素，积木栏只露出积木的一个角，浮着的舞台又把工作区盖掉大半。
 */
const PORTRAIT_LAYOUT: DockLayout = {
    root: split('column', [
        split('row', [group(['stage']), group(['sprites'])], [0.56, 0.44]),
        group(['blocks', 'costumes', 'sounds', 'library', 'datapanel'])
    ], [0.36, 0.64]),
    floating: [],
    hidden: ['toolbox'],
    maximised: null
};

/**
 * The built-in layouts, offered above the ones the user has saved.  The first
 * is the default: what a first visit opens with.
 *
 * To add one: arrange the editor, choose 导出当前布局 from the layout menu, and
 * paste what it copied in here as another entry.  Nothing else has to change.
 */
export const PRESETS: Preset[] = [
    {
        id: 'preset-default', name: tm('默认布局'), layout: DEFAULT_LAYOUT,
        toolbox: {mode: 'detached', side: 'left', palette: 'left', width: TOOLBOX_WIDTH_DEFAULT}
    },
    {
        id: 'preset-classic', name: tm('经典布局'), layout: CLASSIC_LAYOUT,
        toolbox: {mode: 'embedded', side: 'left', palette: 'left', width: TOOLBOX_WIDTH_DEFAULT}
    },
    {
        id: 'preset-portrait', name: tm('竖屏布局'), layout: PORTRAIT_LAYOUT,
        toolbox: {mode: 'embedded', side: 'left', palette: 'left', width: TOOLBOX_WIDTH_DEFAULT}
    }
];

/**
 * 第一次打开（没有存过布局）时用哪一套。
 *
 * 默认布局要一千三百来像素宽才排得开（左边两栏各要两百多，舞台浮窗五百宽）。
 * 窄一点的横屏（平板、桌面小窗）用经典布局：积木栏内置、舞台和角色收在右边一竖条，
 * 没有浮窗压着工作区；竖屏用竖屏布局。只管第一次，之后用户选的那套一直跟着他。
 *
 * @returns 该用的预设
 */
export const firstRunPreset = (): Preset => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    const id = h > w ? 'preset-portrait' : (w < 1300 ? 'preset-classic' : 'preset-default');
    return PRESETS.find(p => p.id === id) ?? PRESETS[0];
};

/**
 * Whether a panel means the same thing in somebody else's project.
 *
 * `blocks` does: every project has a workspace.  `costumes@f3k2` does not --
 * it names one sprite of one project, and in anyone else's it is a panel that
 * cannot be drawn.  A layout meant to be shared holds only the first kind.
 */
export const isPortablePanel = (panel: string): boolean => {
    const ref = parsePanelId(panel);
    return !!ref && ref.targetId === null;
};

/** The panels a layout would need from a project that is not this one. */
export const unportablePanels = (layout: DockLayout): string[] =>
    // panelsIn covers the tree and the floating windows; hidden is its own.
    [...panelsIn(layout), ...layout.hidden]
        .filter(panel => !isPortablePanel(panel));

type Box = {x: number; y: number; width: number; height: number};

/** 舞台窗口里画面以外那一截（标题栏 32、绿旗那排 47，100% 界面时）。见 DEFAULT_LAYOUT 的高度。 */
const STAGE_CHROME = 79;

/**
 * 浮窗跟着屏幕比例缩放：把布局里浮窗的几何从 `floatScale` 那块屏折算到现在这块。
 *
 * 舞台窗口在大屏上占工作区三分之一，笔记本上照原像素摆就占了一半多。所以宽高乘屏幕的比例，
 * 离哪边近就把那边的空隙也乘上（和 followViewport 一个思路），贴右上角的还在右上角。
 * 锚在右边缘的（ANCHOR_RIGHT）只缩大小，落位交给 fitFloating。
 *
 * 舞台窗口单独算高：画面按原来的宽高比，标题栏和绿旗那排跟界面大小走，不跟屏幕比例走 ——
 * 一起乘的话画面四周会多出一圈空。
 *
 * @param root dock 现在多大；不知道（还没挂载）时按左上角原点直接乘。
 */
export const scaleFloatsTo = (layout: DockLayout, root?: {w: number; h: number}): DockLayout => {
    const to = uiLayoutScale();
    const from = layout.floatScale ?? 1;
    const k = to / from;
    if (Math.abs(k - 1) < 1e-3) {
        return layout.floatScale === to ? layout : {...layout, floatScale: to};
    }
    const size = (b: Box, stage: boolean, minWidth: number): {width: number; height: number} => {
        const width = Math.max(minWidth, Math.round(2 + (b.width - 2) * k));
        if (!stage) return {width, height: Math.max(120, Math.round(2 + (b.height - 2) * k))};
        // 摆的时候的界面大小不知道，按那时的屏幕比例估（自动档就是这么算的）
        const chromeWas = STAGE_CHROME * Math.min(1.25, Math.max(0.8, from));
        const chrome = uiPx(STAGE_CHROME);
        const ratio = (b.width - 2) / Math.max(40, b.height - 2 - chromeWas);
        return {width, height: Math.round(2 + chrome + (width - 2) / ratio)};
    };
    const place = (b: Box, stage: boolean, minWidth: number): Box => {
        const {width, height} = size(b, stage, minWidth);
        if (b.x >= ANCHOR_RIGHT) return {x: b.x, y: Math.round(b.y * k), width, height};
        if (!root) return {x: Math.round(b.x * k), y: Math.round(b.y * k), width, height};
        // 离哪边近按哪边：那条空隙乘上比例，窗口贴着它
        // 窗口原先伸出了现在这块屏（存档来自更大的屏）：按留一点边算，别紧贴着边
        const right = Math.max(root.w - (b.x + b.width), b.x + b.width > root.w ? ANCHOR_INSET : 0);
        const bottom = root.h - (b.y + b.height);
        const x = right < b.x ? root.w - width - right * k : b.x * k;
        const y = bottom < b.y ? root.h - height - bottom * k : b.y * k;
        return {x: Math.round(x), y: Math.round(y), width, height};
    };
    // 小窗的大小跟界面大小走（floatContext 的 miniSize），只挪位置
    const plain = (b: Box | undefined): Box | undefined => b && {
        ...b, x: Math.round(b.x * k), y: Math.round(b.y * k)
    };
    return {
        ...layout,
        floatScale: to,
        floating: layout.floating.map(w => {
            const stage = w.active === 'stage';
            const minWidth = floatingMinWidth(w);
            const byContext = w.byContext && Object.fromEntries(Object.entries(w.byContext).map(([kind, st]) =>
                [kind, st && {...st, normal: st.normal && place(st.normal, stage, minWidth), mini: plain(st.mini)}]));
            return {
                ...w,
                ...place(w, stage, minWidth),
                ...(w.restore ? {restore: place(w.restore, stage, minWidth)} : {}),
                ...(byContext ? {byContext} : {})
            };
        })
    };
};

/** 预设是照 2000 × 1160 摆的。 */
export const presetForScreen = (layout: DockLayout): DockLayout =>
    scaleFloatsTo({...layout, floatScale: 1});
