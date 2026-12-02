/**
 * Bridge the editor's theme into Blockly.
 *
 * Blockly draws its workspace, palette, scrollbars and fields as SVG with the
 * colours held in `Blockly.Colours`, and `inject` takes a `colours` override.
 * It never consults CSS, so the theme variables have to be read out of the
 * document and handed over -- which is why they are read here rather than
 * written down twice.
 *
 * 主题换了不重建工作区：主题引擎每应用一次这里就读一遍令牌，交给每个活着的
 * 工作区的 `recolour`（gandi-blocks 里加的，按类别给已画出来的积木重新上色）。
 * 类别色也从令牌来（`--g-cat-*`），所以运动蓝、控制黄都是主题说了算。
 *
 * 积木的形状（凸起、圆角、帽子、输入槽、大小）也从主题来：`Blockly.BlockSvg.applyShape`
 * 把渲染器的常量整套重算，然后每块积木重排一遍、积木栏重建（ToolboxPanel 看
 * `blocklyShapeVersion` 变了就重建）。
 *
 * Blockly 只认 #RRGGBB：铺了背景图的主题会把表面写成带透明度的 rgba，这里先压
 * 在实底色上再交出去。
 */

import {installBgFollow} from '@/themes/bgFollow';
import {onThemeApplied} from '@/themes/apply';
import {compositeOver, parseColour, toHex} from '@/themes/colour';
import {BlockShape, CATEGORIES, resolveBlockShape, ThemeDoc} from '@/themes/model';
import {resolveCat, type Cat} from '@/themes/cats';
import {makePainter, type BlockPalette} from '@/themes/blockPalette';
import {applyBlockText} from './blockText';
import {currentTheme} from '@/themes/store';
import {installZoomIcons, repaintZoomIcons} from './zoomIcons';

const FALLBACK: Record<string, string> = {
    '--g-bg-solid': '#16191f',
    '--g-blocks-workspace': '#F9F9F9',
    '--g-blocks-grid': '#DDDDDD',
    '--g-blocks-flyout': '#F9F9F9',
    '--g-blocks-toolbox': '#FFFFFF',
    '--g-blocks-toolbox-text': '#575E75',
    '--g-blocks-toolbox-selected': '#E9EEF2',
    '--g-blocks-scrollbar': '#CECDCE',
    '--g-blocks-field-text': '#575E75',
    '--g-blocks-field': '#FFFFFF',
    '--g-blocks-insertion': '#000000',
    '--g-blocks-report-bg': '#FFFFFF',
    '--g-blocks-report-border': '#AAAAAA',
    '--g-blocks-font': '"Helvetica Neue", Helvetica, sans-serif'
};

const read = (): ((name: string) => string) => {
    const style = getComputedStyle(document.documentElement);
    return name => style.getPropertyValue(name).trim() || FALLBACK[name] || '';
};

/** #RRGGBB，半透明的先压在实底上。认不出来的原样给回去（Blockly 会当 CSS 色用）。 */
const solid = (value: string, bg: string): string => {
    const c = parseColour(value);
    if (!c) {
        return value;
    }
    return c.a >= 0.999 ? toHex(c).toUpperCase() : compositeOver(value, bg).toUpperCase();
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

/** The `colours` option for `Blockly.inject`, for the theme now in force. */
export const blocklyColours = (): Record<string, Any> => {
    const v = read();
    const bg = v('--g-bg-solid');
    const hex = (name: string): string => solid(v(name), bg);
    const out: Record<string, Any> = {
        workspace: hex('--g-blocks-workspace'),
        flyout: hex('--g-blocks-flyout'),
        toolbox: hex('--g-blocks-toolbox'),
        toolboxText: hex('--g-blocks-toolbox-text'),
        toolboxSelected: hex('--g-blocks-toolbox-selected'),
        scrollbar: hex('--g-blocks-scrollbar'),
        scrollbarHover: hex('--g-blocks-scrollbar'),
        // `text` is what fills a block's editable and non-editable fields --
        // the number in `move (10) steps` -- which sit on a white oval.  It is
        // not the block's label, so it does not follow the chrome's text
        // colour; making it light makes the numbers unreadable.
        text: hex('--g-blocks-field-text'),
        textField: hex('--g-blocks-field'),
        insertionMarker: hex('--g-blocks-insertion'),
        valueReportBackground: hex('--g-blocks-report-bg'),
        valueReportBorder: hex('--g-blocks-report-border')
    };
    for (const cat of CATEGORIES) {
        if (cat === 'extension') {
            continue;
        }
        /*
         * 渐变是可选的：主题定义了 --g-cat-<类别>-grad，这一类的积木就从主色斜着渐变
         * 到它；没定义就是纯色。
         *
         * 一定要把它一起传下去 —— Blockly 那边 overrideColours 收到一份没有 gradient
         * 的类别色时会把原来声明的渐变清掉（不然换完主题会变成「新主色 + 旧渐变色」）。
         * 不传的话，编辑器一启动跑的这一趟就把内置类别的渐变抹了。
         */
        const gradient = v(`--g-cat-${cat}-grad`);
        out[cat] = {
            primary: hex(`--g-cat-${cat}`),
            secondary: hex(`--g-cat-${cat}-2`),
            tertiary: hex(`--g-cat-${cat}-3`),
            ...(gradient ? {gradient: hex(`--g-cat-${cat}-grad`)} : {})
        };
    }
    return out;
};

/** The workspace grid, which is an inject option of its own rather than a colour. */
export const blocklyGridColour = (): string => {
    const v = read();
    return solid(v('--g-blocks-grid'), v('--g-bg-solid'));
};

/** 积木上的字体，给画布文字层用。 */
export const blocklyFont = (): string => read()('--g-blocks-font');

/** 类别色本色，界面上模仿积木的地方用（监视器的值、文件夹色）。 */
export const categoryColour = (category: string): string => {
    const v = read();
    return solid(v(`--g-cat-${category}`), v('--g-bg-solid'));
};

/* --- 猫猫帽子积木 ------------------------------------------------------ */

let appliedCat: string | null = null;

/**
 * 把猫交给渲染器；跟上次一样就什么都不做。返回有没有变。
 *
 * 必须排在 {@link applyShape} **后面**：积木库第一次开猫猫时会把当时的帽子记下来
 * 当「原样」，那一份得是形状调过之后的，不然关掉猫猫会退回 Scratch 出厂的帽子，
 * 把用户在主题里调的帽子高度吃掉。
 */
const applyCat = (Blockly: Any, cat: Cat | null): boolean => {
    const key = cat ? JSON.stringify(cat) : '';
    if (key === appliedCat) {
        return false;
    }
    if (!Blockly?.CatBlocks?.set) {
        return false;
    }
    appliedCat = key;
    shapeVersion++;
    Blockly.CatBlocks.set(cat);
    /*
     * 积木栏也要跟着换。
     *
     * 它为了切分类快会按 id 复用上一批积木（见 dropFlyoutRecycling），而猫脸是
     * **渲染时**画上去的 —— 复用的那一块不会重渲染，于是积木栏里的帽子积木还是
     * 光秃秃的。和改文案是同一个坑，用同一个办法。
     */
    dropFlyoutRecycling(Blockly);
    return true;
};

/** 眼睛跟着鼠标转。单独一个开关，因为只有它一直有开销。 */
const applyCatEyes = (Blockly: Any, on: boolean): void => {
    Blockly?.CatBlocks?.setEyesFollow?.(on);
};

/* --- 积木配色 --------------------------------------------------------- */

let appliedPalette: BlockPalette | null = null;

/**
 * 把积木配色（高对比度 / 深色）交给积木库。返回有没有变。
 *
 * 积木库每块积木上色时过一道这个函数（`Block.setPaint`），内置分类和扩展积木一视同仁；
 * 已经画出来的由紧跟着的 `recolour` 按原色重刷。积木栏会按 id 复用上一批积木，
 * 复用的那些还是旧配色，所以和换文案一样关掉一次回收、让积木栏重建。
 */
const applyPalette = (Blockly: Any, palette: BlockPalette): boolean => {
    if (palette === appliedPalette) {
        return false;
    }
    if (!Blockly?.Block?.setPaint) {
        return false;
    }
    const first = appliedPalette === null;
    appliedPalette = palette;
    Blockly.Block.setPaint(makePainter(palette));
    if (first) {
        return false;
    }
    shapeVersion++;
    dropFlyoutRecycling(Blockly);
    return true;
};

/* --- 形状 ------------------------------------------------------------- */

let appliedShape: string | null = null;
let shapeVersion = 0;

/** 每换一次积木形状加一。积木栏看它变了就重建。 */
export const blocklyShapeVersion = (): number => shapeVersion;

/** 把形状交给渲染器；跟上次一样就什么都不做。返回有没有变。 */
const applyShape = (Blockly: Any, shape: BlockShape): boolean => {
    const key = JSON.stringify(shape);
    if (key === appliedShape) {
        return false;
    }
    if (!Blockly?.BlockSvg?.applyShape) {
        return false;
    }
    appliedShape = key;
    shapeVersion++;
    Blockly.BlockSvg.applyShape(shape);
    return true;
};

/* --- 积木上的字 / 分类图标 --------------------------------------------- */

/**
 * 把主题的积木文案交给积木库。
 *
 * 标签是**建积木那一刻**从 Blockly.Msg 读走的，所以换了文案，已经摆在工作区里的
 * 积木不会自己换字。两边都要叫一遍：
 *
 * - 积木栏：版本号加一它就整个重建，再把回收关掉一帧，让它真的重造而不是复用旧的。
 * - 工作区：`refreshWorkspace()` 把当前角色的积木按 XML 重新装一遍 —— 换语言走的
 *   也是这条路。积木、脚本、值都在 XML 里，重装之后位置和内容不变，只是标签按新的
 *   Msg 重读了一遍。
 */
const applyText = (Blockly: Any, doc: ThemeDoc): boolean => {
    if (!applyBlockText(Blockly, doc.blockText)) {
        return false;
    }
    shapeVersion++;
    dropFlyoutRecycling(Blockly);
    // 已经摆在工作区里的积木要重新造一遍才会换字，见 rebuildWorkspaceBlocks
    requestAnimationFrame(() => rebuildWorkspaceBlocks(Blockly));
    return true;
};

/**
 * 把工作区里的积木重新造一遍。
 *
 * 标签是造积木那一刻从 `Blockly.Msg` 读走的，之后改 Msg 对已经存在的积木没有任何
 * 影响 —— 换语言也是这个道理，那条路是整个工作区重建。这里做的是同一件事的小号版：
 * 把工作区序列化成 XML 再装回去。积木、脚本、变量、注释、id 都在 XML 里，装回来
 * 是同一批 id，所以 VM 那边什么都不用动。
 *
 * **不能改成让 VM 重发一遍积木**（`vm.refreshWorkspace()`）：这个编辑器的工作区是
 * 分页的，一次只装当前那一页，VM 重发会把整个角色的积木全塞进来。
 *
 * 事件全程关掉：这是一次纯显示层的重建，VM 不该收到「积木被删了又建了」。
 * 拖动中不动它，滚动位置和缩放照原样放回去。
 *
 * @param Blockly 积木库。
 */
const rebuildWorkspaceBlocks = (Blockly: Any): void => {
    for (const ws of (Blockly?.Workspace?.getAll?.() ?? []) as Any[]) {
        if (!ws?.rendered || ws.isFlyout || ws.isDragging?.()) {
            continue;
        }
        if (!ws.getTopBlocks?.(false)?.length) {
            continue;
        }
        try {
            const dom = Blockly.Xml.workspaceToDom(ws);
            const {scrollX, scrollY} = ws;
            const scale = ws.scale;
            Blockly.Events.disable();
            try {
                ws.clear();
                Blockly.Xml.domToWorkspace(dom, ws);
            } finally {
                Blockly.Events.enable();
            }
            ws.setScale?.(scale);
            ws.scrollX = scrollX;
            ws.scrollY = scrollY;
            ws.resize?.();
        } catch (err) {
            // 换个字而已，重建失败也不该把主题应用整条链带走
            console.warn('[blocks] 换文案后重建工作区失败', err);
        }
    }
};

/**
 * 让积木栏下一次重建时把积木**重新造一遍**。
 *
 * 积木栏为了切分类快，会把上一批积木回收起来按 id 复用（flyout_base 的
 * recycleBlocks_）。标签是造积木那一刻从 Blockly.Msg 读走的，复用的那一块自然还是
 * 旧的字 —— 于是换了文案积木栏看上去纹丝不动。把回收关掉一帧，重建那一次就会
 * dispose 掉旧的、按新的 Msg 造新的；然后马上开回来，切分类照样快。
 */
const dropFlyoutRecycling = (Blockly: Any): void => {
    const flyouts: Any[] = [];
    for (const ws of (Blockly?.Workspace?.getAll?.() ?? []) as Any[]) {
        const flyout = ws?.getFlyout?.();
        if (flyout?.setRecyclingEnabled) {
            flyout.setRecyclingEnabled(false);
            flyout.emptyRecycleBlocks_?.();
            flyouts.push(flyout);
        }
    }
    if (!flyouts.length) {
        return;
    }
    // 积木栏的重建排在这一帧的后面（ToolboxPanel 也是 onThemeApplied 里挂的 rAF），
    // 所以下一帧再开回来。
    requestAnimationFrame(() => requestAnimationFrame(() => {
        for (const flyout of flyouts) {
            flyout.setRecyclingEnabled(true);
        }
    }));
};

/**
 * 分类图标换了没有。
 *
 * 图标本身是 blocks/toolbox 生成积木栏 XML 的时候现查主题的（那里才知道有哪些
 * 分类、要染成什么颜色），这里只负责发现「换了」并把积木栏叫起来重建。
 */
let appliedIcons: string | null = null;

const applyIcons = (doc: ThemeDoc): boolean => {
    const key = JSON.stringify(doc.categoryIcons ?? {});
    if (key === appliedIcons) {
        return false;
    }
    // 第一次只是记下来：那会儿积木栏还没建出来，本来就会读到主题的图标。
    const first = appliedIcons === null;
    appliedIcons = key;
    if (first) {
        return false;
    }
    shapeVersion++;
    return true;
};

/**
 * 注入一个工作区之前调一下：记下当前字体（之后字体变了才知道要重排），把当前
 * 主题的积木形状先交给渲染器（不然第一批积木还是 Scratch 原样）。
 */
export const prepareBlockly = (): void => {
    lastFont = blocklyFont();
    const Blockly = blockly();
    installZoomIcons(Blockly);
    installBgFollow(Blockly);
    const doc = currentTheme();
    const shape = resolveBlockShape(doc);
    if (applyShape(Blockly, shape)) {
        Blockly?.TextLayer?.setFontSize?.(shape.fontSize * 4 / 3);
        Blockly?.Field?.clearTextWidthCache?.();
    }
    // 第一批积木就要按配色上色，所以在注入之前交过去。
    applyPalette(Blockly, doc.blockPalette ?? 'default');
    // 排在 applyLocale 后面：setLocale 会整个重写 Blockly.Msg，先盖会被冲掉。注入的
    // 两处（BlocksPanel / ToolboxPanel）都是 applyLocale 之后才调到这里。
    applyText(Blockly, doc);
    applyIcons(doc);
    // 顺序：形状在前，猫在后。见 applyCat。
    applyCat(Blockly, resolveCat(doc.cat));
    applyCatEyes(Blockly, Boolean(doc.cat?.eyes));
};

/* --- 活着的工作区跟着主题走 ------------------------------------------ */

let scheduled = false;
let lastFont: string | null = null;
let pendingDoc: ThemeDoc | null = null;

const recolourNow = (): void => {
    const Blockly = blockly();
    if (!Blockly?.Workspace?.getAll) {
        return;
    }
    const doc = pendingDoc ?? currentTheme();
    pendingDoc = null;
    repaintZoomIcons();
    const colours = blocklyColours();
    const grid = blocklyGridColour();
    const font = blocklyFont();
    // 第一次只是记下来：字体没换就不必把每块积木都重排一遍。
    const fontChanged = lastFont !== null && font !== lastFont;
    lastFont = font;
    if (fontChanged) {
        Blockly.TextLayer?.setFontFamily?.(font);
        Blockly.Field?.clearTextWidthCache?.();
    }
    const shape = resolveBlockShape(doc);
    const shapeChanged = applyShape(Blockly, shape);
    if (shapeChanged) {
        // 字号是形状的一部分：画布文字层要跟样式表一致，量宽的缓存也作废。
        Blockly.TextLayer?.setFontSize?.(shape.fontSize * 4 / 3);
        Blockly.Field?.clearTextWidthCache?.();
    }
    // 配色要在下面的 recolour 之前换：recolour 按新配色把每块积木重刷一遍。
    applyPalette(Blockly, doc.blockPalette ?? 'default');
    // 字和分类图标只在积木栏重建的时候才读得到，已经画出来的积木不动。
    applyText(Blockly, doc);
    applyIcons(doc);
    // 猫换了也要整块重画：帽子的高度变了，底下的积木得让开。
    const catChanged = applyCat(Blockly, resolveCat(doc.cat));
    applyCatEyes(Blockly, Boolean(doc.cat?.eyes));
    for (const ws of Blockly.Workspace.getAll() as Any[]) {
        if (ws && typeof ws.recolour === 'function' && ws.rendered) {
            try {
                ws.recolour(colours, grid, fontChanged || shapeChanged || catChanged);
            } catch (err) {
                console.warn('[blocks] 工作区换色失败', err);
            }
        }
    }
};

/*
 * 网络字体是异步到的。
 *
 * 主题带字体地址时，applyTheme 只是往 head 里塞了个 <link>，下一帧换色的时候
 * 字体十有八九还没下来：量宽用的是回退字体，画布文字层也是用回退字体画的。
 * 等字体真的加载完，SVG 文字自己会换成新字体（浏览器管），但积木的宽度是按
 * 回退字体算的，画布上的字也不会自己重画 —— 于是字撑出积木、画布上还是旧字。
 * 所以字体加载完要把量宽缓存清掉、每块积木再排一遍。
 */
let fontRefreshQueued = false;
const refreshBlockFonts = (): void => {
    const Blockly = blockly();
    if (!Blockly?.Workspace?.getAll) {
        return;
    }
    Blockly.Field?.clearTextWidthCache?.();
    for (const ws of Blockly.Workspace.getAll() as Any[]) {
        if (ws && typeof ws.rerenderAll === 'function' && ws.rendered) {
            try {
                ws.rerenderAll();
            } catch (err) {
                console.warn('[blocks] 字体加载后重排失败', err);
            }
        }
    }
};
if (typeof document !== 'undefined' && document.fonts?.addEventListener) {
    document.fonts.addEventListener('loadingdone', () => {
        // 没有自定义字体地址的主题用的都是本机字体，不会走到这里；有的话，
        // 不管这批加载完的是不是积木字体，重排一遍的代价也只是一次。
        if (!currentTheme().fonts.url || fontRefreshQueued) {
            return;
        }
        fontRefreshQueued = true;
        requestAnimationFrame(() => {
            fontRefreshQueued = false;
            refreshBlockFonts();
        });
    });
}

/** 下一帧给所有工作区换色；一帧里改多次只做一次。 */
export const scheduleBlocklyRecolour = (): void => {
    if (scheduled) {
        return;
    }
    scheduled = true;
    requestAnimationFrame(() => {
        scheduled = false;
        recolourNow();
    });
};

onThemeApplied(doc => {
    pendingDoc = doc;
    scheduleBlocklyRecolour();
});
