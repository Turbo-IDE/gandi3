import type {ComponentType} from 'react';
import type {PluginContext} from '@/plugins/types';

/**
 * 引擎层给扩展的契约。
 *
 * 在插件系统（plugins/types.ts 的 PluginContext）上多出来的一截。规矩和那边一样：
 * 注册什么返回什么的 dispose；不返回也行，setup 结束时宿主把这一轮注册的东西全记
 * 在扩展名下，卸载时一起撤。
 *
 * 每个能画东西的位置都有三档写法：`rows`（声明一份 schema，控件是宿主画的）、
 * `component`（你的 React，用宿主那一份 React）、`render`（一块空地，写什么都行）。
 * 三档是平等的，schema 只是最省事的那一档。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Any = any;

export type Off = () => void;
export interface Disposable {
    dispose: Off;
}

/* ---------- 物体 ---------- */

export interface Point {
    x: number;
    y: number;
}

/**
 * 挂点：定义在物体上，位置在造型上。
 *
 * - `fixed`：所有帧一个坐标（`at`）。
 * - `perFrame`：每帧各存各的（`frames`，键是造型名）；没存过的帧继承前一帧。
 * - `center`：永远等于造型的旋转中心，不存坐标。
 */
export interface Anchor {
    id: string;
    name: string;
    mode: 'fixed' | 'perFrame' | 'center';
    at?: Point;
    frames?: Record<string, Point>;
}

/**
 * 物体 = 一个被标记的造型文件夹。引擎层的配置都挂在这一层。
 *
 * `id` 是文件夹路径（`'篝火'`、`'演员//史莱姆'`，分隔符和资源库一样是 `//`），空串是
 * 「默认物体」——没被任何标记盖住的造型都归它。作者什么都不标时，整个角色就是一个
 * 默认物体，行为和「配置挂在角色上」完全一样。
 */
/**
 * 一列里的一件（一盏灯、一个发射器、一个碰撞体）：id 唯一，name 给人看。
 *
 * 下划线开头的键（`_locked` 这种）是编辑器自己用的，运行时一律不看。
 */
export interface Item {
    id: string;
    name: string;
    [key: string]: unknown;
}

/** 写数据时的附加项：`key` 相同的连续几步合成一条撤销，`label` 是撤销菜单里那句话。 */
export interface SetOptions {
    key?: string;
    label?: string;
}

export interface GandiObject {
    readonly id: string;
    readonly name: string;
    readonly spriteId: string;
    /** 属于这个物体的造型名，按造型顺序。 */
    readonly costumes: readonly string[];
    readonly anchors: readonly Anchor[];
    /** 一份的那种节（材质、刚体）。 */
    data<T = Any>(ns: string): T;
    set(ns: string, patch: Record<string, unknown>, opts?: SetOptions): void;
    /** 一列的那种节（灯、发射器、碰撞体）：不含默认值。 */
    items(ns: string): Item[];
    addItem(ns: string, patch?: Record<string, unknown>, name?: string): Item;
    setItem(ns: string, id: string, patch: Record<string, unknown>, opts?: SetOptions): void;
    removeItem(ns: string, id: string): void;
    /** 挂点在某一帧的位置；没有这个挂点就是 null。 */
    anchor(id: string, costume?: string): Point | null;
}

/* ---------- 变更总线 ---------- */

/**
 * 一处数据的地址：哪个角色、哪个物体、哪一节、哪种东西。
 *
 * - `data`：物体上一份的那种节（材质、刚体），`ns` 是节 id
 * - `items`：一列挂件，`ns` 是节 id，`itemId` 有就是只动了那一件
 * - `anchors`：挂点（`ns` 固定为 'anchors'）
 * - `marks`：哪些文件夹是物体（`objectId`、`ns` 为空）
 * - `scene`：舞台上的场景数据，`spriteId` 是舞台 id、`ns` 是节 id
 */
export type AddrKind = 'data' | 'items' | 'anchors' | 'marks' | 'scene';
export interface Addr {
    spriteId: string;
    objectId: string;
    ns: string;
    kind: AddrKind;
    itemId?: string;
}

/**
 * 广播出去的一条变更。
 *
 * - `change`：某个地址的数据变了，`version` 是变完之后这个地址的版本号
 * - `select`：装配编辑器点选了某个物体；撤销 / 重做之后也发一条（`by`），带着开批时记下的选中态 `sel`
 * - `targets`：正在编辑的角色、造型名单或角色数量变了（VM 的 targetsUpdate 只在这时才转成引擎事件）
 * - `reset`：换了作品，缓存和撤销栈都清了
 *
 * 批（一次拖动）打开期间的 `change` 合并到下一帧一起发，所以扩展的 onData 可能晚一帧收到。
 */
export type Change =
    | {kind: 'change'; addr: Addr; version: number}
    | {kind: 'select'; spriteId: string; objectId: string; costume: string | null; sel?: Any; label?: string; by?: 'pick' | 'undo' | 'redo'}
    | {kind: 'targets'; spriteId: string | null}
    | {kind: 'reset'};

/** 订阅时的过滤：给地址的一部分（都匹配才收），或者自己写判断；null 是全收。 */
export type ChangeFilter =
    | null
    | ((c: Change) => boolean)
    | (Partial<Addr> & {kinds?: Array<Change['kind']>});

/** 撤销 / 重做一次的结果：撤的是哪条、动的是哪儿、当时选中的是什么。 */
export interface UndoResult {
    label: string;
    addr: Addr | null;
    sel?: Any;
}

/* ---------- 检查器分节 ---------- */

export interface RowCommon {
    /** 只在这时显示。 */
    when?: (d: Any) => boolean;
    /** 灰掉。 */
    disabled?: (d: Any) => boolean;
    /** 只在「进行中 / 失败 / 此刻无意义」时给一句；控件说得清的不写。 */
    hint?: (d: Any) => string | null | undefined;
    /** 鼠标停上去的一句解释。 */
    title?: string;
    /** 不常用：收进「更多」里（只有画在碰撞页的节认）。 */
    more?: boolean;
    /** 整个物体共用，不能按造型单独改（逐层覆盖的节里，选着一张造型时这一行不出现）。 */
    shared?: boolean;
    /**
     * 这一行管着哪几项。逐层覆盖的节靠它判断「这一行在这一层改没改过」、以及改回跟着上一级时
     * 拿掉哪几项；不写就是 `key` 那一项（group 是各子行的并集）。
     */
    keys?: string[];
    /** 显示的值不是直接存着的那一项时：从整份数据算出来。 */
    value?: (d: Any) => Any;
    /** 改了之后写进去的不止 `key` 一项时：给出要写的那几项。 */
    patch?: (v: Any, d: Any) => Record<string, unknown>;
}

export type Row = RowCommon & (
    | {kind: 'number'; key: string; label?: string; suffix?: string; min?: number; max?: number; step?: number}
    | {kind: 'slider'; key: string; label?: string; min: number; max: number; step?: number}
    | {kind: 'seg'; key: string; label?: string; options: Array<string | {value: string; label: string; title?: string}>; wide?: boolean}
    | {kind: 'select'; key: string; label?: string; options: Array<string | {value: string; label: string}>}
    | {kind: 'switch'; key: string; label?: string}
    | {kind: 'colour'; key: string; label?: string}
    | {kind: 'text'; key: string; label?: string; placeholder?: string}
    | {kind: 'tags'; key: string; label?: string; options: Array<string | {value: string; label: string}>}
    | {kind: 'ref'; key: string; label?: string; assetKind: string}
    | {kind: 'anchor'; key: string; label?: string}
    | {kind: 'button'; label: string; onClick: (api: SectionApi) => void}
    | {kind: 'group'; label?: string; children: Row[]}
    /** 可折叠的子组（「进阶」）：默认按 `collapsed`，之后记住用户开没开。 */
    | {kind: 'sub'; label: string; collapsed?: boolean; children: Row[]}
    | {kind: 'note'; text: string}
    | {kind: 'mount'; render: (host: HTMLElement, api: SectionApi) => Off | void}
    | {kind: 'component'; of: ComponentType<SectionProps>}
);

export interface SectionApi {
    data<T = Any>(): T;
    /** `opts.key` 相同的连续几步合成一条撤销（滑条、数字框拖动）。 */
    set(patch: Record<string, unknown>, opts?: SetOptions): void;
    onData(fn: (d: Any) => void): Off;
    /** 这一节挂在哪个物体上（场景分节没有）。 */
    object: GandiObject | null;
    /** 当前看的是哪一帧（造型名）。 */
    costume: string | null;
}

export interface SectionProps {
    data: Any;
    set: (patch: Record<string, unknown>) => void;
    api: SectionApi;
}

export interface SectionDef {
    id: string;
    title: string;
    /** 只用于标题左边那颗 7px 色点。 */
    tint?: string;
    /** 一列挂件（一个物体想装几个装几个），而不是物体上的一份。 */
    many?: boolean;
    /** 新装一件叫什么（会自动编号：灯 1、灯 2）。 */
    itemName?: string;
    /**
     * 位置与挂点由宿主统一画在标题下面（永远可编辑，换挂点东西不动）。
     *
     * 给字段名：`x` / `y` 是相对挂点的偏移，`anchor` 是挂点 id 那个键。`many` 且
     * defaults 里有 dx / dy 时不写也自动按 {x:'dx', y:'dy', anchor:'anchor'} 来；
     * `false` 关掉。rows 里自己写的同名行宿主会跳过，不会画两遍。
     */
    position?: {x: string; y: string; anchor?: string} | false;
    defaults: Record<string, unknown>;
    /** 收起时右边那个小摘要。 */
    summary?: (d: Any) => string;
    /**
     * `many` 的节在角色栏里每一行右边的一个小按钮（发射器的「编辑效果」）。`update` 改这一件
     * （写回它所在的物体），比如另存了一份效果之后让这一件改挂新的那份。
     */
    itemAction?: {label: string; title?: string; run: (item: Any, ctx: {spriteId: string; update: (patch: Record<string, unknown>) => void}) => void};
    order?: number;
    /** 三选一。都不给就是一节空的。 */
    rows?: Row[];
    component?: ComponentType<SectionProps>;
    render?: (host: HTMLElement, api: SectionApi) => Off | void;
    /** 档 3 专用：给 shadow root 而不是普通节点。 */
    isolated?: boolean;
    /**
     * 画在哪一页。现在只有 `'collision'`：内置碰撞页的右栏顶上（那一页整页自己画，
     * 不走通用的右栏）。只认 `rows`。
     */
    page?: string;
    /**
     * 逐层覆盖：这一节除了物体那一份，分组（文件夹）和单张造型还能各自只改其中几项，没改的
     * 跟着上一级（见 objects.ts 的 dataLayers）。只对「一份」的节有意义。
     */
    layered?: boolean;
}

/* ---------- 装配工具与舞台叠加层 ---------- */

/**
 * 画 gizmo 用的小画笔。
 *
 * 不给原始 canvas：手柄的形状和颜色由它统一（方块＝常规选择、圆点＝物理、大圆点
 * ＝光源、十字＝挂点），扩展想画歪也画不歪。命中测试宿主做，扩展只收到「哪个手柄
 * 被拖到哪儿」。坐标是物体本地坐标（原点在旋转中心，y 向下）。
 */
export interface Gizmo {
    ring(x: number, y: number, r: number, opts?: {dash?: boolean; tint?: string}): void;
    wedge(x: number, y: number, r: number, angleDeg: number, directionDeg: number, opts?: {tint?: string}): void;
    line(x1: number, y1: number, x2: number, y2: number, opts?: {dash?: boolean; tint?: string; width?: number}): void;
    path(d: string, opts?: {tint?: string; fill?: boolean; width?: number; warn?: boolean}): void;
    dot(x: number, y: number, opts?: {tint?: string}): void;
    handle(id: string, x: number, y: number, opts?: {shape?: 'square' | 'round' | 'big'; tint?: string}): void;
    label(x: number, y: number, text: string, opts?: {tint?: string}): void;
    trail(points: readonly Point[], opts?: {tint?: string}): void;
    /** `warn` 描红：轮廓自相交这类「这件坏了」的状态。 */
    outline(points: readonly Point[], opts?: {tint?: string; closed?: boolean; warn?: boolean}): void;
    nodes(points: readonly Point[], opts?: {tint?: string; idPrefix?: string}): void;
    /** 胶囊：中心 (x, y)，长 w 宽 h（短边定圆径），绕中心转 angleDeg；含身体。 */
    stadium(x: number, y: number, w: number, h: number, angleDeg: number, opts?: {tint?: string; dash?: boolean; warn?: boolean; fill?: boolean; width?: number}): void;
    /** 可旋转矩形：中心 (x, y)，绕中心转 angleDeg；含身体。 */
    rect(x: number, y: number, w: number, h: number, angleDeg: number, opts?: {tint?: string; dash?: boolean; warn?: boolean; fill?: boolean; width?: number}): void;
}

/** 本地坐标下的包围盒，闭区间。 */
export interface LocalRect {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
}

export interface PaintView {
    /** 本地单位 → 画布像素 */
    scale: number;
    /** 物体原点在画布上的位置（CSS 像素） */
    ox: number;
    oy: number;
    /** 只含造型像素的一张图，尺寸和画布一样（设备像素）；没底图时 null */
    costume: HTMLCanvasElement | null;
}

export interface RigToolContext {
    object: GandiObject;
    costume: string;
    /** 这一件的数据（一列的那种是这一件，一份的那种是那一节），默认值已合并。 */
    data: Any;
    set: (patch: Record<string, unknown>) => void;
    /** 一列的那种：正在画 / 拖 / 放的那一件；onPlace 时是当前选中的那一件（可能没有）。 */
    item: Item | null;
    /** 一列的那种：这个物体上的全部。 */
    items: Item[];
    /** 一列的那种：新装一件（默认值 + patch），并选中它。 */
    create: (patch?: Record<string, unknown>) => Item;
    /** onPlace 时按着 Shift 没有。 */
    shiftKey?: boolean;
    /** 这个工具的数据挂在哪个挂点上（按 data.anchor 找）；没有就是造型中心。 */
    anchor: Point;
    selected: boolean;
    /** 离这一件（挂点 + dx/dy）最近的挂点；onPlace 时是离落点最近的。 */
    nearestAnchor: Anchor | null;
    /** 当前造型的包围盒（本地坐标，未乘 bitmapResolution）；底图是空的就是 null。 */
    bounds: LocalRect | null;
    /**
     * 把当前造型画成像素：1 本地单位 = 1 像素（位图的 bitmapResolution 已折算），
     * 像素 (i, j) 对应本地坐标 (bounds.x0 + i, bounds.y0 + j)。同一造型的结果会缓存。
     */
    rasterize: () => Promise<ImageData>;
    /** 数据没变但想重画这一件（异步算完的轮廓预览）。 */
    refresh: () => void;
}

export interface RigToolDef {
    id: string;
    label: string;
    /** 快捷键，一个字母。 */
    key?: string;
    tint?: string;
    /** 一段 SVG 或一个字，画在工具条按钮里。 */
    icon?: string;
    /** 这个工具编辑的是哪一节的数据（registerObjectSection 的 id）。 */
    section: string;
    /** 能整个拖着走：点在它身体上拖，宿主当作拖 'pos' 手柄调 onDrag。 */
    movable?: boolean;
    /** 放下一个之后工具还留在手上（画多边形这种要连点好几下的）；Enter / Esc 放下。 */
    sticky?: boolean;
    /** 工具在手上时画布下面那句提示。 */
    placeHint?: string;
    /** 按钮提示卡上那一句用途。 */
    hint?: string;
    /** 选中了它的某个手柄再按 Delete：删掉那个手柄代表的东西（多边形的一个顶点）。 */
    onDeleteHandle?: (handle: string, ctx: RigToolContext) => void;
    draw?: (g: Gizmo, ctx: RigToolContext) => void;
    /** 工具在手上、指针悬在画布上时画的幽灵（将要放下的样子）；ctx.item 是当前选中的那一件（可能没有）。 */
    ghost?: (g: Gizmo, pt: Point, ctx: RigToolContext) => void;
    onDrag?: (handle: string, pt: Point, ctx: RigToolContext) => void;
    onPlace?: (pt: Point, ctx: RigToolContext) => void;
    /**
     * 在空白处按下去拖一段再松手：拖出一个方框那种放法。
     * 给了这个，宿主就等到松手再决定 —— 没怎么动（不到 6 像素）还是调 `onPlace`，
     * 动了才调这个，两点是拖动的起止（本地坐标）。
     */
    onPlaceDrag?: (from: Point, to: Point, ctx: RigToolContext) => void;
    /** 要完全自由：拿原始 2D 上下文自己画，命中测试也自己算。 */
    /**
     * 装配画布上的预览，每件各调一次；`view.costume` 是只含造型像素的一张图（和画布同一坐标），
     * 要把效果乘到画面上就拿它做遮罩。
     */
    paint?: (c2d: CanvasRenderingContext2D, view: PaintView, ctx: RigToolContext) => void;
    /** 同上，但一次拿到这个物体上全部的件（几盏灯要先加在一起再乘到画面上，就用这个）。 */
    paintAll?: (c2d: CanvasRenderingContext2D, view: PaintView, ctxs: RigToolContext[]) => void;
    hitTest?: (pt: Point, ctx: RigToolContext) => string | null;
}

export interface StageLayerContext {
    /** 舞台上每一个角色（含克隆体）对应的物体和位置。 */
    targets: ReadonlyArray<{
        targetId: string;
        object: GandiObject | null;
        costume: string;
        x: number;
        y: number;
        direction: number;
        size: number;
        /** 'all around' / 'left-right' / 'don't rotate'。 */
        rotationStyle: string;
        selected: boolean;
        /**
         * 物体本地坐标的一点（y 向下、未乘 size）在舞台上的位置（舞台坐标，y 向上）。
         * 和运行时 host.js 的 localOnStage 同一公式，含 rotationStyle 的翻转 / 不转。
         */
        place: (lx: number, ly: number) => Point;
    }>;
}

export interface StageLayerDef {
    id: string;
    label: string;
    tint?: string;
    /** 'on' 一直开；'selected' 选中角色时自动开；'off' 默认关。 */
    defaultOn?: 'on' | 'selected' | 'off';
    /** 每帧画一次；运行时宿主自动不调。里面不许改数据。 */
    draw: (g: Gizmo, ctx: StageLayerContext) => void;
}

/* ---------- 装配编辑器的页 ---------- */

/**
 * 一个引擎扩展在装配编辑器里占一页。不注册也有页（拿扩展名当标题），注册是为了
 * 把标题起短一点、排个序、说清楚这一页用不用挂点。
 */
export interface RigPageDef {
    /** 页签上的字，两三个字最好（「碰撞」「光照」「粒子」）。 */
    label: string;
    /** 越小越靠前，默认 0。 */
    order?: number;
    /** 这一页要不要挂点工具。碰撞体不挂在挂点上，这种页给 false。 */
    anchors?: boolean;
    /**
     * 自己画的那几块关进 shadow root：宿主的 CSS 进不来，你的也漏不出去。
     *
     * 页往宿主的 DOM 里写类名是没有护栏的 —— 前缀撞上宿主某个组件（比如取色器的
     * `.cp`，它是 `position: fixed`）就会把整栏掀出正常流，而且量出来的尺寸全是对的，
     * 极难查。类名起得够独特就不必开；拿不准就开。主题变量是继承的，照样能用。
     */
    isolated?: boolean;
    /** 页签左边那颗色点。 */
    tint?: string;
    /**
     * 页头右边那句话：这个物体现在是什么状况。
     *
     * 给作者看「我配的这些东西现在到底生效成什么样」—— 比如碰撞页要告诉他，画了
     * 碰撞体就走形状判定，其中有一件是「按造型轮廓」就整个退回逐像素。宿主不知道
     * 这些规则，所以由扩展自己算。每次重画都会调，别在里面做重活。
     */
    status?: (object: GandiObject, costume: string) => RigPageStatus | null;
    /**
     * 这一页要外壳的哪几块。不给就是全都要。
     *
     * 一页做到后来常常是一个独立的产品面（比如「专门画碰撞箱」那一页），左右两栏
     * 通用的那套反而是噪音。砍掉哪块就写 false，然后用下面的 `left` / `right` 换成
     * 自己的；整页都自己画就用 `render`。
     */
    chrome?: EditorChrome;
    /** 自己画左栏（`chrome.left` 为 false 时不画）。返回值当卸载函数。 */
    left?: (host: HTMLElement, api: RigPageApi) => Off | void;
    /** 自己画右栏。 */
    right?: (host: HTMLElement, api: RigPageApi) => Off | void;
    /**
     * 用宿主内置的一整页（按名字，比如 'particles'）。扩展包里不带界面代码，页的样子由宿主
     * 出（engine/pages/）；宿主没有这一页（老版本）就当没写，退回通用那套。
     */
    host?: string;
    /**
     * 整页接管：给了它，上面几块都不看，画布也归你。
     *
     * 一般别急着用 —— 留着宿主的画布就白拿造型渲染、缩放平移、标尺、吸附、撤销和
     * 快捷键作用域；多数时候换掉左右两栏就够了。
     */
    render?: (host: HTMLElement, api: RigPageApi) => Off | void;
    /**
     * 刚粘贴出来的几件（宿主一律贴在物体那一层）：页要按自己的作用域挪到别的层就在这里挪，
     * 和粘贴同在一条撤销里。碰撞页用它把件放进左栏选中的那张造型。
     */
    pasted?: (refs: Array<{ns: string; id: string}>) => void;
}

/**
 * 页自己画那几块时拿到的东西。
 *
 * 引用固定，字段是活的：页只挂一次，之后每次读到的都是当下的值。要跟着变就订
 * `on(cb)`，自己决定重画哪一块 —— 整栏重挂会丢掉滚动位置和正在输入的输入框。
 */
export interface RigPageApi {
    /**
     * 当前物体：名字、造型名单、挂点、一份的那种节（材质、刚体）都在它上面。
     *
     * 一列的那些（灯、发射器、碰撞体）别拿它写 —— 当前造型可能自己配了一套，写它会
     * 写回整组去。那些用 `objectFor(ns)`。
     */
    object: GandiObject | null;
    /** 这一节现在归谁：这张造型自己配了就是造型那份，没配就是物体那份。读写都用它。 */
    objectFor: (ns: string) => GandiObject | null;
    /** 当前造型的包围盒（本地坐标，空造型是 null）。 */
    bounds: LocalRect | null;
    /** 当前造型的像素（1 本地单位 = 1 像素，像素 (i, j) 对应 `(bounds.x0 + i, bounds.y0 + j)`）。 */
    rasterize: () => Promise<ImageData | null>;
    /** 当前看的是哪一帧（造型全名）。 */
    costume: string;
    /** 这个物体的造型，按顺序。 */
    frames: readonly string[];
    /** 这个角色的全部造型（含别的物体的），按顺序。 */
    costumes: ReadonlyArray<{index: number; name: string; url: string | null}>;
    target: Any;
    vm: Any;
    objects: ObjectsApi;
    /** 现在选中了什么，以及换选中。 */
    selection: Any;
    select: (sel: Any) => void;
    /** 切到哪一帧（造型全名或序号）。 */
    setCostume: (costume: string | number) => void;
    /** 数据没变但要求重画。 */
    refresh: () => void;
    /** 手上拿着哪把工具：`pick` 是选择，其余是 `registerRigTool` 的 id。 */
    tool: string;
    /** 换一把工具；给 `pick` 回到选择。拿起来之后在画布上拖就是放一件。 */
    setTool: (id: string) => void;
    /** 画布现在的缩放（1 = 100%）；整页接管时页自己出缩放条要用。 */
    zoom: number;
    /** 改缩放，围着画布中心缩。 */
    setZoom: (z: number) => void;
    /** 镜头回到「刚好装下这个物体」。 */
    fitView: () => void;
    /**
     * 把宿主那块画布挂进你给的容器里（整页接管时用）。
     *
     * 搬过去的是画布本体、手柄层和标尺 —— 缩放平移、吸附、撤销、快捷键作用域、命中
     * 测试都跟着来。工具带、缩放条、引导卡这些外壳不来，归页自己出。容器要有自己的
     * 尺寸（画布跟着它走，position 不能是 static），返回值是卸载函数。
     */
    mountCanvas: (el: HTMLElement | null) => Off;
    /** 这一页的状态（和页头那句是同一份）。 */
    status: RigPageStatus | null;
    /** 上面任何一样变了就叫一声（选中、造型、物体、这个角色名下的数据）。返回退订。 */
    on: (cb: () => void) => Off;
}

export interface RigPageStatus {
    /** 一句短话，四五个字。 */
    text: string;
    /** 'ok' 绿、'warn' 黄、不给就是中性灰。 */
    tone?: 'ok' | 'warn';
    /** 鼠标停上去解释一句为什么。 */
    hint?: string;
}

/* ---------- 造型编辑器图层 ---------- */

export interface CostumeLayerDef {
    id: string;
    label: string;
    tint?: string;
    /** 这一层的数据存在哪一节里（按造型名存）。 */
    section: string;
}

/* ---------- 积木分类 ---------- */

export interface BlockCategoryDef {
    /** 和 VM 里 getInfo().id 一致。 */
    id: string;
    label: string;
    /** 只用于分类图标和积木左端那条 4px 色条。 */
    tint: string;
    /** 'engine' 排在内置分类下面，一条线加两个字「引擎」。 */
    group?: 'engine';
}

/* ---------- 资源类型 ---------- */

export interface AssetKindDef {
    id: string;
    label: string;
    icon?: string;
    tint?: string;
    create: () => Record<string, unknown>;
    thumbnail?: (host: HTMLElement, data: Any) => Off | void;
    /** 双击打开哪个编辑器（registerEditor 的 id）。 */
    openWith?: string;
    /** 被别的地方引用时怎么显示。 */
    describe?: (data: Any) => string;
}

/* ---------- 窗口 ---------- */

export interface Placement {
    group: 'center' | 'left' | 'right' | 'float';
    after?: string;
    before?: string;
}

export interface PanelOptions {
    /** SVG 串、内置图标名，或一两个字。 */
    icon?: string;
    /** 抽屉里分组。 */
    group?: '编辑器' | '应用' | '其它';
    hint?: string;
    /** 进顶栏名单，默认 true。 */
    bar?: boolean;
    /** 给 shadow root。 */
    isolated?: boolean;
    placement?: Placement;
    /** 装上就打开。默认 false —— 会动别人布局的事得明说。 */
    openOnInstall?: boolean;
}

/**
 * 外壳里画哪几块。
 *
 * `false` 说的是**这一块的宿主内容不画**，容器还在 —— 页自己画的那一栏挂在容器里。
 * 页给了 `left` / `right` 时，对应那块的宿主内容本来就不画，不必再写 `false`。
 */
export interface EditorChrome {
    left?: 'tree' | 'list' | false;
    canvas?: 'costume' | 'preview' | false;
    right?: 'sections' | false;
    strip?: 'frames' | false;
    /** 画布上那一条工具带（含预览开关）。关掉不影响工具本身，快捷键照常。 */
    tools?: 'bar' | false;
}

export interface EditorDef extends PanelOptions {
    id: string;
    title: string | ((subject: Any) => string);
    /** 每个角色一份 / 每个资源一份 / 全局一份。 */
    scope: 'sprite' | 'asset' | 'global';
    /** 用宿主的编辑器骨架；false 就整页自己画。 */
    chrome?: EditorChrome | false;
    /** 骨架里只显示这些装配工具（id）；不给就全部。 */
    tools?: string[];
    /** 骨架画布上编辑器自己的手柄；ctx 有 object / costume / frames / target / vm / setFrame / select。 */
    draw?: (g: Gizmo, ctx: Any) => void;
    onDrag?: (handle: string, pt: Point, ctx: Any) => void;
    onPlace?: (pt: Point, ctx: Any) => void;
    render?: (host: HTMLElement, api: Any) => Off | void;
    component?: ComponentType<Any>;
}

/* ---------- 调试 ---------- */

export interface DebugSample {
    ms: number;
    note?: string;
    advice?: {
        text: string;
        fix?: string;
        action?: {label: string; run: () => void};
    } | false | null;
}

export interface DebugRowDef {
    id: string;
    label: string;
    tint?: string;
    sample: () => DebugSample;
}

/* ---------- 往已有界面里插 ---------- */

export type SlotName =
    | 'sprite.inspector'
    | 'sprite.inspector.name'
    | 'sprite.inspector.fields'
    | 'sprite.row.badges'
    | 'stage.overlaybar'
    | 'stage.toolbar'
    | 'costume.tools'
    | 'costume.layers'
    | 'toolbox.header'
    | 'menu.sprite'
    | 'menu.block'
    | 'menu.costume'
    | `editor.${string}.left`
    | `editor.${string}.right`
    | `editor.${string}.strip`;

export interface ContributionDef {
    where: 'append' | 'prepend' | 'before' | 'after' | 'replace' | 'wrap';
    /** where 是 before / after / replace / wrap 时必填：点名槽位里的哪个部件。 */
    target?: string;
    order?: number;
    when?: (subject: Any) => boolean;
    rows?: Row[];
    component?: ComponentType<Any>;
    render?: (host: HTMLElement, api: Any) => Off | void;
}

/* ---------- 上下文 ---------- */

export interface ObjectsApi {
    /** 当前物体：装配编辑器点选的优先，否则按角色当前造型算；给 spriteId 就看那个角色的。 */
    current(spriteId?: string): GandiObject | null;
    list(spriteId?: string): GandiObject[];
    /** 把一个造型文件夹标成物体 / 取消。 */
    mark(spriteId: string, folder: string, on: boolean): void;
    /**
     * 老式订阅：`change` 收到的是哪个物体（marks / 场景 / targets 是 null）和哪一节；
     * 第三个参数是完整的 Change。想按地址过滤用 onChange。
     */
    on(ev: 'select' | 'change' | 'targets' | 'reset', fn: (obj: GandiObject | null, ns?: string, change?: Change) => void): Off;
    /** 按地址订阅变更：只有匹配的才叫你。 */
    onChange(filter: ChangeFilter, fn: (c: Change) => void): Off;
    /** 某个地址的版本号（没改过是 0）；每改一次加一，拿它做缓存键。 */
    versionOf(addr: Pick<Addr, 'spriteId' | 'objectId' | 'ns'>): number;
    /** 这个角色上任何一处改过的最新版本号。 */
    storeVersion(spriteId: string): number;
    /** 全局版本号：任何地方改过都加一。 */
    version(): number;
    /** 一段动作合成一条撤销：开批、收批、放弃（回滚到开批前，不进栈）。 */
    beginBatch(label: string, opts?: {sel?: Any}): void;
    endBatch(): void;
    cancelBatch(): void;
    transaction(label: string, fn: () => void): void;
    /** 当前看的是哪一帧。 */
    costume(): string | null;
    /** 场景级的数据（存在舞台上，切场景跟着换）。 */
    scene<T = Any>(ns: string): T;
    setScene(ns: string, patch: Record<string, unknown>, opts?: SetOptions): void;
}

export interface RuntimeApi {
    /**
     * 这一个克隆体当前穿的造型属于哪个物体，取它那份数据（含临时覆盖）。
     * 没有覆盖时返回的是冻结的缓存对象——别改它，要改走 override。
     */
    objectData<T = Any>(target: Any, ns: string): T;
    /** 这一个克隆体的临时覆盖；换到别的物体时清掉。 */
    override(target: Any, ns: string, patch: Record<string, unknown> | null): void;
    /** 挂点在这一帧的位置（物体本地坐标）；没有就是 null。返回的是冻结的缓存对象。 */
    anchor(target: Any, id: string): Point | null;
    /** 这个作品一帧多少毫秒。 */
    frameBudgetMs(): number;
    /** 当前穿的造型属于哪个物体（id）。 */
    objectId(target: Any): string;
    /** 场景级的数据：当前舞台上那份。 */
    sceneData<T = Any>(ns: string): T;
    /** 这一只角色 / 克隆体此刻的一列挂件（不含默认值）。数据没变时两次返回同一个冻结的数组。 */
    objectItems(target: Any, ns: string): readonly Item[];
}

export interface EngineContext extends PluginContext {
    objects: ObjectsApi;
    runtime: RuntimeApi;
    /** 宿主的 React 和组件库，可用可不用。 */
    react: typeof import('react');
    reactDom: typeof import('react-dom/client');
    ui: Record<string, ComponentType<Any>>;
    registerObjectSection(def: SectionDef): Disposable;
    registerSceneSection(def: SectionDef): Disposable;
    registerRigTool(def: RigToolDef): Disposable;
    /** 这个扩展在装配编辑器里那一页长什么样（标题、顺序、用不用挂点）。 */
    registerRigPage(def: RigPageDef): Disposable;
    registerStageLayer(def: StageLayerDef): Disposable;
    registerCostumeLayer(def: CostumeLayerDef): Disposable;
    registerBlockCategory(def: BlockCategoryDef): Disposable;
    registerAssetKind(def: AssetKindDef): Disposable;
    registerEditor(def: EditorDef): Disposable;
    registerDebugRow(def: DebugRowDef): Disposable;
    contribute(slot: SlotName, def: ContributionDef): Disposable;
    /** 带选项的面板注册：图标、分组、落位。 */
    registerPanelWith(id: string, title: string, render: (host: HTMLElement) => Off | void, options: PanelOptions): Disposable;
    openEditor(id: string, subjectId?: string): void;
    slots: {list(): SlotName[]};
}
