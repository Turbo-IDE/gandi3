// @i18n-ignore-file
/**
 * 给 Monaco 的 JavaScript 服务看的 Gandi / Scratch 扩展接口声明。
 *
 * 在 `extension.js` 这类文件里键入 `Scratch.` 时，补全和悬停提示靠它。
 * 来源：docs/features/extension-api.md、public/examples/gandi-showcase.js、
 * scratch-vm/src/extension-support（argument-type / block-type / target-type / tw-unsandboxed-extension-runner）。
 *
 * 只在第一次打开 JS 文件时才被 import（单独一个 chunk），不拖慢编辑器启动。
 */

/** 声明文本。作为一个虚拟文件 `gandi-lib/scratch.d.ts` 加进 JS 服务。 */
export const SCRATCH_TYPES = String.raw`
/** 积木参数的类型。 */
interface ScratchArgumentTypes {
    /** 角度选择器（0–360）。 */
    readonly ANGLE: 'angle';
    /** 布尔六边形槽。 */
    readonly BOOLEAN: 'Boolean';
    /** 颜色选择器。 */
    readonly COLOR: 'color';
    /** 数字槽。 */
    readonly NUMBER: 'number';
    /** 文本槽。 */
    readonly STRING: 'string';
    /** 5x5 点阵。 */
    readonly MATRIX: 'matrix';
    /** 音符选择器。 */
    readonly NOTE: 'note';
    /** 行内图标（参数里给 dataURI）。 */
    readonly IMAGE: 'image';
    /** 造型下拉。 */
    readonly COSTUME: 'costume';
    /** 声音下拉。 */
    readonly SOUND: 'sound';
    /** 可从积木上拖出来的参数椭圆，用在 LOOP / CONDITIONAL / HAT 上。 */
    readonly CCW_HAT_PARAMETER: 'ccw_hat_parameter';
    readonly XIGUA_MATRIX: 'xigua_matrix';
    readonly XIGUA_WHITE_BOARD_NOTE: 'xigua_white_board_note';
}

/** 积木的形状 / 类型。 */
interface ScratchBlockTypes {
    /** 布尔报告器（六边形）。 */
    readonly BOOLEAN: 'Boolean';
    /** 积木栏里的一颗按钮，点它调 func。 */
    readonly BUTTON: 'button';
    /** 积木栏里的一行文字。 */
    readonly LABEL: 'label';
    /** 命令积木（可以接在上下）。 */
    readonly COMMAND: 'command';
    /** 带分支的积木（如果 / 否则），用 util.startBranch 开分支。 */
    readonly CONDITIONAL: 'conditional';
    /** 事件帽子：由扩展自己用 runtime.startHats 触发。 */
    readonly EVENT: 'event';
    /** 边沿触发帽子：函数每帧被轮询，返回 true 时触发。 */
    readonly HAT: 'hat';
    /** 循环积木，用 util.startBranch(1, true) 开分支。 */
    readonly LOOP: 'loop';
    /** 数值 / 文本报告器（圆角）。 */
    readonly REPORTER: 'reporter';
    /** 原样塞进积木栏的 XML。 */
    readonly XML: 'xml';
}

interface ScratchTargetTypes {
    readonly SPRITE: 'sprite';
    readonly STAGE: 'stage';
}

/** 一块积木的参数声明。 */
interface ScratchArgumentInfo {
    /** 参数类型，见 Scratch.ArgumentType。 */
    type?: ScratchArgumentTypes[keyof ScratchArgumentTypes];
    /** 默认值。 */
    defaultValue?: string | number | boolean;
    /** 下拉菜单：引用 menus 里的名字，或直接写一个选项数组 / 函数名。 */
    menu?: string | Array<string | number | {text: string; value: string | number}>;
    /** 下拉菜单是否允许放进别的积木（默认 true）。 */
    acceptReporters?: boolean;
    /** type 为 IMAGE 时的图片地址。 */
    dataURI?: string;
}

/**
 * 编译字段。三档（声明 / 模板 / 分支）都可选，不写的积木照旧走解释器。
 * 详见 docs/features/extension-api.md「让积木进编译器」。
 */
interface ScratchCompileInfo {
    /** 承诺：函数不返回 Promise，不让出。 */
    sync?: boolean;
    /** 承诺：返回值一定是这个类型。 */
    returns?: 'number' | 'string' | 'boolean';
    /** 承诺：结果只由参数决定，没有副作用。 */
    pure?: boolean;
    /** 参数不转换，按函数收到的原样代进模板。 */
    raw?: boolean;
    /**
     * 模板：把积木本体写成一行 JS。占位符 $参数名、$$（扩展实例）、$target、$stage、$runtime、$thread；
     * LOOP / CONDITIONAL 里用 $SUBSTACK、$SUBSTACK2、$YIELD。
     * 也可以是函数：收到各参数的 JS 源码，返回一段源码。
     */
    js?: string | ((args: Record<string, string>, c: {
        constant(name: string): unknown;
        type(name: string): string;
        local(): string;
        substack(name: string): string;
    }) => string);
}

/** 扩展里的一块积木。 */
interface ScratchBlockInfo {
    /** 积木的 opcode，同时是扩展对象上方法的名字。 */
    opcode?: string;
    /** 积木类型，见 Scratch.BlockType。 */
    blockType?: ScratchBlockTypes[keyof ScratchBlockTypes];
    /** 积木上的文字，用 [名字] 引用 arguments 里的参数。 */
    text?: string | string[];
    /** 参数声明，键是文字里 [ ] 中的名字。 */
    arguments?: Record<string, ScratchArgumentInfo>;
    /** 分支数量（CONDITIONAL 默认 1）。 */
    branchCount?: number;
    /** 被 util.startBranch 之外的方式调用时的函数名（BUTTON 用）。 */
    func?: string;
    /** 鼠标悬停说明。 */
    tooltip?: string;
    /** 积木只在这些目标类型里出现。 */
    filter?: Array<ScratchTargetTypes[keyof ScratchTargetTypes]>;
    /** 终止积木：下面不能再接积木。 */
    isTerminal?: boolean;
    /** 不在积木栏显示（老积木保留兼容用）。 */
    hideFromPalette?: boolean;
    /** 编译字段。 */
    compile?: 'sync' | ScratchCompileInfo;
    /** 积木自己的颜色（覆盖扩展的 color1）。 */
    color1?: string;
    color2?: string;
    color3?: string;
    [key: string]: unknown;
}

/** 积木栏里的分隔 / 标签，写在 blocks 数组里。 */
type ScratchBlockEntry = ScratchBlockInfo | '---' | string;

/** getInfo() 的返回值。 */
interface ScratchExtensionInfo {
    /** 扩展 id：字母数字和下划线，作品里存的就是它。 */
    id: string;
    /** 积木栏里显示的名字。 */
    name?: string;
    /** 主色，积木本体。 */
    color1?: string;
    /** 次色，下拉和输入槽的底。 */
    color2?: string;
    /** 描边色。 */
    color3?: string;
    /** 可选：积木从 color1 斜着渐变到这个颜色。 */
    colorGradient?: string;
    /** 积木栏分类的图标（dataURI）。 */
    blockIconURI?: string;
    menuIconURI?: string;
    /** 积木定义。 */
    blocks: ScratchBlockEntry[];
    /** 下拉菜单：键是名字，值是选项或返回选项的方法名。 */
    menus?: Record<string, Array<string | number | {text: string; value: string | number}> | {
        acceptReporters?: boolean;
        items: Array<string | number | {text: string; value: string | number}> | string;
    }>;
    /** 扩展用到的积木栏之外的目标类型限制。 */
    targetTypes?: Array<ScratchTargetTypes[keyof ScratchTargetTypes]>;
    docsURI?: string;
    [key: string]: unknown;
}

/** 注册进去的扩展对象：必须有 getInfo，积木函数按 opcode 同名。 */
interface ScratchExtensionInstance {
    getInfo(): ScratchExtensionInfo;
    [opcode: string]: any;
}

/** 积木函数收到的第二个参数。 */
interface ScratchBlockUtility {
    /** 当前执行这块积木的角色。 */
    readonly target: any;
    /** 当前线程。 */
    readonly thread: any;
    /** 运行时。 */
    readonly runtime: any;
    /** 这一次执行这块积木的私有状态（循环计数、等待标记放这里）。 */
    readonly stackFrame: Record<string, any>;
    /** 让出一帧，下一帧再调一次这个函数。 */
    yield(): void;
    /** 让出一次执行片，同一帧稍后接着跑。 */
    yieldTick(): void;
    /**
     * 开一个分支。branchNum 从 1 开始；isLoop 为真时分支跑完回来再调一次本函数；
     * params 给分支里的 CCW_HAT_PARAMETER 赋值。
     */
    startBranch(branchNum: number, isLoop?: boolean, params?: Record<string, unknown>): void;
    /** 停掉本角色的所有脚本。 */
    stopAll(): void;
    stopOtherTargetThreads(): void;
    stopThisScript(): void;
    startHats(opcode: string, optMatchFields?: Record<string, unknown>, optTarget?: any): any[];
    [key: string]: any;
}

interface ScratchCast {
    toNumber(value: unknown): number;
    toNumberOrNaN(value: unknown): number;
    toBoolean(value: unknown): boolean;
    toString(value: unknown): string;
    toRgbColorList(value: unknown): [number, number, number];
    toRgbColorObject(value: unknown): {r: number; g: number; b: number};
    isWhiteSpace(value: unknown): boolean;
    compare(a: unknown, b: unknown): number;
    isInt(value: unknown): boolean;
    toListIndex(index: unknown, length: number, acceptAll: boolean): number | 'ALL' | 'INVALID';
    readonly LIST_INVALID: 'INVALID';
    readonly LIST_ALL: 'ALL';
}

interface ScratchVM {
    readonly runtime: any;
    readonly editingTarget: any;
    greenFlag(): void;
    stopAll(): void;
    on(event: string, listener: (...args: any[]) => void): void;
    off(event: string, listener: (...args: any[]) => void): void;
    emit(event: string, ...args: any[]): void;
    [key: string]: any;
}

interface ScratchStageOverlayOptions {
    /** 真：这一层的坐标系固定成舞台原生尺寸，缩放交给编辑器。 */
    scale?: boolean;
    /** 真：这一层接收鼠标事件（会挡住下面的舞台）。 */
    interactive?: boolean;
    /** 写到元素的 data-overlay 上，便于排查。 */
    name?: string;
}

/** 只有 Gandi 3.0 系的编辑器里才有；别的编辑器里是 undefined，访问要带 ?. */
interface ScratchGandi {
    /** 是不是跑在 Gandi 3.0 里。 */
    readonly isGandi3: boolean;
    readonly stage: {
        /** 舞台画布。量尺寸、读像素可以，不要改它的样式。 */
        getCanvas(): HTMLCanvasElement | null;
        /** 画布和监视器共处的盒子，只读。 */
        getContainer(): HTMLElement | null;
        /** 申请一层贴满舞台的 div，盖在画布之上、监视器之下。没有舞台服务时返回 null。 */
        addOverlay(options?: ScratchStageOverlayOptions): HTMLDivElement | null;
        /** 收掉 addOverlay 要来的那一层。 */
        removeOverlay(element: HTMLElement): boolean;
    };
}

interface ScratchTranslate {
    (message: string | {default: string; id?: string; description?: string}, args?: Record<string, unknown>): string;
    /** 注册各语言的翻译表：{'zh-cn': {}, en: {…}}。要在 getInfo() 里调。 */
    setup(translations: Record<string, Record<string, string>> | null): void;
    readonly language: string;
}

declare namespace Scratch {
    /** 积木参数类型。 */
    const ArgumentType: ScratchArgumentTypes;
    /** 积木类型。 */
    const BlockType: ScratchBlockTypes;
    /** 目标类型（角色 / 舞台）。 */
    const TargetType: ScratchTargetTypes;
    /** 类型转换，和积木解释器用的是同一套。 */
    const Cast: ScratchCast;
    const translate: ScratchTranslate;
    /** 可扩展参数 ➕➖ 段的读值函数。 */
    function expandedSlots(args: Record<string, unknown>, id?: string): unknown[];
    function expandedValues(args: Record<string, unknown>, id?: string): unknown[];

    const extensions: {
        /** 非沙箱扩展里为 true。 */
        readonly unsandboxed: boolean;
        /** 注册扩展：传一个带 getInfo() 的对象。 */
        register(extensionObject: ScratchExtensionInstance): void;
    };

    /** 虚拟机（仅非沙箱扩展）。 */
    const vm: ScratchVM;
    /** 舞台渲染器（仅非沙箱扩展；没有渲染器时为 null）。 */
    const renderer: any;
    /** Gandi 宿主接口，别的编辑器里没有。 */
    const gandi: ScratchGandi | undefined;

    /** 受权限控制的 fetch：用户没允许的网址会被拒绝。 */
    function fetch(url: string | URL | Request, options?: RequestInit): Promise<Response>;
    function openWindow(url: string, features?: string): Promise<Window | null>;
    function redirect(url: string): Promise<void>;
    function canFetch(url: string): Promise<boolean>;
    function canOpenWindow(url: string): Promise<boolean>;
    function canRedirect(url: string): Promise<boolean>;
    function canEmbed(url: string): Promise<boolean>;
    function canRecordAudio(): Promise<boolean>;
    function canRecordVideo(): Promise<boolean>;
    function canReadClipboard(): Promise<boolean>;
    function canNotify(): Promise<boolean>;
    function canGeolocate(): Promise<boolean>;
}
`;

/** 虚拟文件名：不会和作品里的文件重名。 */
export const SCRATCH_TYPES_PATH = 'gandi-lib/scratch.d.ts';
