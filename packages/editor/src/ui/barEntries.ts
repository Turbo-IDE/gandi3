import type {PanelKind} from '@/panels/registry';
import type {NavIcon} from './navIcons';
import type {BarEntry} from './barPrefs';
import {tm} from '@/i18n';

/**
 * 顶栏能放的全部入口，一份名单。
 *
 * 顶栏那一排、展开的弹层、设置里的增删都读这一份 —— 分开写三份的话，加一个面板要
 * 记得改三处，漏一处的表现是「设置里有、弹层里没有」这种查起来很烦的毛病。
 */

export interface BarItem {
    entry: BarEntry;
    icon: NavIcon;
    /**
     * 按钮的名字：顶栏上是 tooltip，抽屉里写在格子下面。
     *
     * **是面板开关的，这里必须和 `KIND_TITLES` 里那个面板的标题一字不差。** 一个开关
     * 的提示说的就是它要打开的那扇窗，顶栏写「积木栏」、开出来的面板标题也写「积木栏」，
     * 两处才对得上。曾经这里是另一套词（「代码选择区」开出「积木栏」），同一个东西两个
     * 叫法，用户没法把提示和面板连起来。
     */
    label: string;
    /** 分在弹层的哪一组。 */
    group: '编辑器' /* @i18n-ignore */ | '应用' | '其它';
    /** 一句话说明，设置里显示。 */
    hint?: string;
}

/*
 * 下面每一项的 `group` 是**归栏用的 id**（类型就是那三个字面量），不是显示出来的标题 ——
 * 抽屉里的栏目标题在 PluginBar 的 NOTE 表里，那边是翻译过的。所以这一列中文不进语料。
 */
export const BAR_ITEMS: BarItem[] = [
    /*
     * 编辑器自己的几个区。
     *
     * **场景不在这儿。** 它不是一个「区」，是作品的状态：切场景是换上下文，不是打开
     * 一个工具。它的家在顶栏那颗胶囊（scenes/SceneSwitcher）。
     */
    {entry: 'stage', icon: 'stage', label: tm('舞台'), group: '编辑器' /* @i18n-ignore */},
    {entry: 'sprites', icon: 'sprite', label: tm('角色'), group: '编辑器' /* @i18n-ignore */},
    {entry: 'blocks', icon: 'script', label: tm('工作区'), group: '编辑器' /* @i18n-ignore */},
    {entry: 'toolbox', icon: 'code', label: tm('积木栏'), group: '编辑器' /* @i18n-ignore */},
    {entry: 'costumes', icon: 'pen', label: tm('造型'), group: '编辑器' /* @i18n-ignore */},
    {entry: 'sounds', icon: 'sound', label: tm('声音'), group: '编辑器' /* @i18n-ignore */},
    {entry: 'rig', icon: 'rig', label: tm('装配'), group: '编辑器' /* @i18n-ignore */, hint: tm('为物体添加碰撞体、光源、发射器')},
    {entry: 'particles', icon: 'particles', label: tm('粒子'), group: '编辑器' /* @i18n-ignore */, hint: tm('制作粒子效果：火焰、烟雾、烟花、魔法')},
    {entry: 'tilemap', icon: 'tilemap', label: tm('地图'), group: '编辑器' /* @i18n-ignore */, hint: tm('绘制瓦片地图：地形、关卡、迷宫')},
    {
        entry: 'library', icon: 'library', label: tm('资源'), group: '编辑器' /* @i18n-ignore */,
        hint: tm('作品里全部造型、声音和文件')
    },

    {
        entry: 'extensions', icon: 'extension', label: tm('扩展库'), group: '应用' /* @i18n-ignore */,
        hint: tm('为作品添加扩展')
    },
    {entry: 'terminal', icon: 'terminal', label: tm('Gandi 终端'), group: '应用' /* @i18n-ignore */},
    {entry: 'debugger', icon: 'debug', label: tm('调试'), group: '应用' /* @i18n-ignore */, hint: tm('性能分析、断点、变量监视')},
    {
        entry: 'datapanel', icon: 'variables', label: tm('数据'), group: '应用' /* @i18n-ignore */,
        hint: tm('查看和修改运行中的变量、列表')
    },
    {
        entry: 'input', icon: 'input', label: tm('输入'), group: '应用' /* @i18n-ignore */,
        hint: tm('动作、按键组和键位：一套脚本同时支持键盘和手柄')
    },
    {entry: 'history', icon: 'history', label: tm('版本历史'), group: '应用' /* @i18n-ignore */, hint: tm('本机、云端和发布过的版本，随时预览和还原')},
    {entry: 'lint', icon: 'lint', label: tm('问题'), group: '应用' /* @i18n-ignore */, hint: tm('检查整个作品：未定义的变量、缺失的扩展、无人接收的广播')},

    {
        entry: 'backpack', icon: 'backpack', label: tm('云背包'), group: '其它' /* @i18n-ignore */,
        hint: tm('尚未完成')
    },
    // 成就、排行榜、数据库是一个窗口里的三个页签（apps/ServicesPanel），顶栏只要这一个入口
    {
        entry: 'achievements', icon: 'achievement', label: tm('作品服务'),
        group: '其它' /* @i18n-ignore */, hint: tm('成就、排行榜和云数据库')
    }
];

export const itemOf = (entry: BarEntry): BarItem | undefined =>
    BAR_ITEMS.find(x => x.entry === entry);

/** 扩展库不是一个 dock 面板，单独处理；其余的都是。 */
export const isPanelEntry = (entry: BarEntry): entry is PanelKind =>
    entry !== 'extensions';
