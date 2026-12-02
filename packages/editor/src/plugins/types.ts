/**
 * 外部插件的契约。
 *
 * 照着 Gandi 2.0 那套（见 gandi-plugins 仓库）：一个插件就是一个拿 PluginContext
 * 的函数，自己决定要注册什么 —— 顶栏入口、设置项、面板。区别是 2.0 的插件是个
 * React 组件，挂载即生效；这里改成一个普通函数，返回一个 dispose。
 *
 * 为什么不照搬组件的形式：2.0 把插件挂在一棵隐藏的 React 树上，插件想画东西得靠
 * portal 往外捅。gandi3 的面板本来就是注册出来的，插件注册一个面板比挂一棵树直接
 * 得多，也不必把 React 塞进插件的必需依赖里。
 *
 * 插件包本身仍是 UMD/window 形式（跟 2.0 一致），构建产物挂一个全局，加载器读它。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 设置面板里的一项。 */
export interface PluginSetting {
    key: string;
    label: string;
    /** 开关、数字、单行文本、从几个里挑一个。 */
    type: 'switch' | 'number' | 'text' | 'select';
    /** 没存过时用它。 */
    value?: string | number | boolean;
    /** type 为 select 时的候选。 */
    options?: Array<{label: string; value: string | number}>;
    /** 说明文字，画在标签下面。 */
    hint?: string;
    onChange?: (value: string | number | boolean) => void;
}

/** 顶栏第三个分区里的一个入口。 */
export interface PluginEntry {
    /** 同一个插件可以注册好几个入口，用它区分。 */
    id: string;
    label: string;
    /** 一段 SVG 或者一个字，画在按钮里；不给就用 label 的第一个字。 */
    icon?: string;
    onClick: () => void;
}

/**
 * 插件能拿到的东西。
 *
 * editor 是版本化编辑器 SDK；engine 是引擎编辑贡献。保留顶层旧 API，避免破坏已有插件。
 * 裸 VM / Blockly / React 和 getRaw* 是同 realm 的高级逃生口，不是安全沙箱或稳定存储契约。
 */
export interface PluginContext {
    /** Versioned editor SDK. All subscriptions belong to this installation. */
    editor: import('./editorContext').EditorPluginApi;
    /** Typed engine contributions; legacy top-level engine fields remain available. */
    engine: Omit<import('@/engine/types').EngineContext, keyof PluginContext>;
    /** 虚拟机，跟 2.0 一样。 */
    vm: Any;
    /** 积木库（window.Blockly）。 */
    blockly: Any;
    /** 当前正在编辑的那个工作区，没有就是 null。 */
    workspace: Any;
    /** 翻译：拿不到就把 key 原样返回。 */
    msg: (key: string) => string;
    /** 往顶栏第三个分区加一个入口。 */
    registerEntry: (entry: PluginEntry) => {dispose: () => void};
    /** 往设置里加一组选项。 */
    registerSettings: (
        title: string, settings: PluginSetting[]
    ) => {dispose: () => void};
    /**
     * 注册一个面板，随后可以用 openPanel 打开。
     *
     * render 拿到一个容器，往里画什么都行 —— 这样插件不必依赖 React。
     */
    registerPanel: (
        id: string,
        title: string,
        render: (host: HTMLElement) => (() => void) | void
    ) => {dispose: () => void};
    /** 把注册过的面板打开：停靠进去，或者浮成一个窗口。 */
    openPanel: (id: string, floating?: boolean) => void;
    /** 读写这个插件自己的设置，存在 localStorage 里。 */
    settings: {
        get: <T>(key: string, fallback: T) => T;
        set: (key: string, value: unknown) => void;
    };
}

/**
 * 定义一个插件。
 *
 * 只是把类型套上，运行时什么都不做 —— 但少了它，写错字段名要到装载失败时才发现。
 * 内置插件和外部插件写法一致，照着任何一个内置的改就能做新的。
 */
export const definePlugin = (mod: PluginModule): PluginModule => mod;

/** 插件包导出的东西。 */
export interface PluginModule {
    /** 唯一 id，也是存设置时的前缀。 */
    id: string;
    name: string;
    description?: string;
    /**
     * 编辑器的一部分，不是可选项。
     *
     * 写成插件只是因为这些功能是那样长出来的 —— 一段独立的 setup，动的是积木库而
     * 不是 React 树。但用的人不该需要知道这件事：框选、跳定义、下拉搜索就是编辑器
     * 该有的样子，所以它们永远装着，设置里也不给开关。
     */
    core?: boolean;
    /** 作者，画在设置里。 */
    credits?: string[];
    /** 装上时调用；返回的函数在卸载时调用。 */
    setup: (ctx: PluginContext) => (() => void) | void;
}
