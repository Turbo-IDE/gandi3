import {tm} from '@/i18n';
import type {LiveKind} from './live';

/**
 * 引导的每一步。
 *
 * 目标都按「面板」找，不按屏幕位置：用户可能在窄屏上落到经典布局，那里没有独立积木栏，
 * 这一步就该直接跳过，而不是圈住一块不相干的地方。
 */

export interface TourStep {
    id: string;
    title: string;
    body: string;
    /** 和 2.0 哪里不一样。只写查得到出处的（DESIGN、功能文档），没把握的步骤不写。 */
    versus?: string;
    /** 圈哪些东西（取并集）。没有 = 居中的卡片。找不到 = 跳过这一步。 */
    targets?: () => Element[];
    /** 进这一步时替用户打开的东西（抽屉、菜单），退出这一步时要收回去。 */
    open?: {trigger: string; shown: string};
    /** 卡片里的小演示。 */
    demo?: 'drag' | 'scenes';
    /** 这一步让编辑器真的动起来，见 live.tsx。 */
    live?: LiveKind;
    /** 整个编辑器都是展示内容：不压暗、不圈，卡片靠下，也不让点。 */
    full?: boolean;
}

const groupOf = (panel: string): Element[] => {
    const tab = document.querySelector(`.dock-tab[data-panel-id="${panel}"]`);
    const box = tab?.closest('.dock-float, .dock-group');
    return box ? [box] : [];
};

const shown = (selector: string): Element[] =>
    [...document.querySelectorAll(selector)].filter(el => el.getClientRects().length > 0);

export const STEPS: TourStep[] = [
    {
        id: 'welcome',
        title: tm('全新的编辑器，熟悉的积木'),
        body: tm('界面布局已重新设计，积木的使用方式保持不变。接下来将介绍各主要区域。')
    },
    {
        id: 'sprites',
        title: tm('角色'),
        body: tm('作品中的舞台、角色、造型、声音和代码文件均以树状结构集中管理。选中角色后，可在工作区中编辑其内容。'),
        targets: () => groupOf('sprites')
    },
    {
        id: 'toolbox',
        title: tm('积木栏'),
        body: tm('将积木从此处拖入工作区即可使用。标题显示当前对应的角色；点击其他工作区后，积木栏会随之切换。'),
        versus: tm('积木栏已从工作区中独立出来。如需保留原有方式，可切换至经典布局。'),
        targets: () => groupOf('toolbox')
    },
    {
        id: 'workspace',
        title: tm('工作区'),
        body: tm('工作区、造型和声音以页签形式排列。选中角色后按 Ctrl + Enter 可打开新的工作区，积木可在工作区之间直接拖动。'),
        versus: tm('2.0 同一时间只能查看一个角色的脚本，现在可以同时查看多个。'),
        targets: () => groupOf('blocks'),
        demo: 'drag'
    },
    {
        id: 'stage',
        title: tm('舞台'),
        body: tm('舞台以独立窗口显示，可自由移动，绿旗也位于此处。默认布局下，舞台会随页签调整：编辑造型时缩小为预览，编辑声音时自动收起。'),
        // 连工作区那一组一起圈：要看得见是哪个页签让它变的。舞台缩成小窗或收起时没有页签，
        // 找不到它，但小窗就压在这一组里面，圈还是对的。
        targets: () => [...groupOf('blocks'), ...groupOf('stage')],
        live: 'tabs'
    },
    {
        id: 'library',
        title: tm('资源'),
        body: tm('作品中全部的造型、声音和文件汇总在这里，可以统一整理和导出。'),
        targets: () => groupOf('library'),
        live: 'library'
    },
    {
        id: 'scenes',
        title: tm('场景'),
        body: tm('一个作品可以分成多个场景，每个场景拥有独立的舞台、角色和脚本。可以在此切换和管理。'),
        targets: () => shown('.scene-switcher'),
        demo: 'scenes'
    },
    {
        id: 'bar',
        title: tm('窗口开关'),
        body: tm('顶栏用于打开和关闭各个窗口，高亮表示窗口已打开。地图、粒子、调试等功能位于「全部功能」中。'),
        versus: tm('2.0 同一时间只能打开一个全屏窗口，现在可以同时打开多个。'),
        targets: () => [...shown('.pb-host'), ...shown('.pb-drawer.is-open')],
        open: {trigger: '.pb-more', shown: '.pb-drawer.is-open'}
    },
    {
        id: 'extensions',
        title: tm('扩展库'),
        body: tm('为作品添加扩展积木。可以按分类浏览，安装后积木会出现在积木栏中。'),
        targets: () => shown('.app-shell'),
        open: {trigger: '[data-entry="extensions"]', shown: '.extlib'},
        full: true
    },
    {
        id: 'layout',
        title: tm('布局'),
        body: tm('拖动面板标题可调整其位置，或将其转为浮动窗口。整套布局可在顶栏的布局菜单中切换，其中经典布局更接近 2.0。'),
        targets: () => shown('.app-shell'),
        live: 'layouts',
        full: true
    },
    {
        id: 'themes',
        title: tm('主题'),
        body: tm('内置多套主题，配色、圆角、字体和积木外观都会随之变化，也可以在主题工作室中自定义。'),
        targets: () => shown('.app-shell'),
        live: 'themes',
        full: true
    },
    {
        id: 'organise',
        title: tm('整理积木'),
        body: tm('作品变大之后，可以用这些功能保持脚本清晰。'),
        live: 'organise'
    },
    {
        id: 'advanced',
        title: tm('进阶积木'),
        body: tm('需要更强的表达能力时，可以使用这些功能。'),
        live: 'advanced'
    },
    {
        id: 'speed',
        title: tm('高效操作'),
        body: tm('这些功能可以明显加快编辑速度。'),
        live: 'speed'
    },
    {
        id: 'more',
        title: tm('更多功能'),
        body: tm('除积木之外，编辑器还内置了以下工具，可从顶栏打开。'),
        live: 'more'
    },
    {
        id: 'done',
        title: tm('介绍完毕'),
        body: tm('以下快捷操作可以帮助你更快地找到所需内容。如需再次查看本引导，请前往「设置」。')
    }
];
