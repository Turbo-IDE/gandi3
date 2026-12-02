/**
 * 自制积木的外观：颜色、分类、说明。
 *
 * 三样都记在自制积木的 mutation 上（`colour` / `category` / `description`），积木库
 * 那边负责画（gandi-blocks 的 blocks_vertical/procedures.js）；这里是编辑对话框要用
 * 的那几件事：备选色板、从本色推三档、列出作品里已有的分类、把一个颜色一次用到整个
 * 分类上。
 */

import {tripleFrom} from '@/themes/model';
import {categoryColour} from './colours';
import {tm} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

export interface Shades {
    primary: string;
    secondary: string;
    tertiary: string;
}

/** 一个备选色：名字给悬停提示用。 */
export interface Preset {
    name: string;
    colour: string;
}

/**
 * 色板。
 *
 * 前十个是 Scratch 自己的类别色（含列表） —— 一块「运动」颜色的自制积木和运动积木排在一起
 * 不会显得突兀；后面几个是类别色里没有的色相，给想和内置积木区分开的人用。
 * 「默认」（跟着主题的自制积木粉）不在这里，它是单独的一格。
 */
export const PRESETS: Preset[] = [
    {name: tm('运动'), colour: '#4C97FF'},
    {name: tm('外观'), colour: '#9966FF'},
    {name: tm('声音'), colour: '#CF63CF'},
    {name: tm('事件'), colour: '#FFBF00'},
    {name: tm('控制'), colour: '#FFAB19'},
    {name: tm('侦测'), colour: '#5CB1D6'},
    {name: tm('运算'), colour: '#59C059'},
    {name: tm('变量'), colour: '#FF8C1A'},
    // 列表在积木栏里是独立的一档橙红（data_lists），自制积木想和列表积木排在一起要有这个色号
    {name: tm('列表'), colour: '#FF661A'},
    {name: tm('画笔'), colour: '#0FBD8C'},
    {name: tm('珊瑚红'), colour: '#FF5C5C'},
    {name: tm('靛蓝'), colour: '#5C6BC0'},
    {name: tm('青'), colour: '#26A69A'},
    {name: tm('石板灰'), colour: '#6C7A89'},
    {name: tm('棕'), colour: '#A1785A'},
    {name: tm('玫红'), colour: '#E91E63'},
    {name: tm('墨绿'), colour: '#2E7D32'}
];

/** 是不是一串 #RRGGBB。 */
export const isHexColour = (value: string): boolean => /^#[0-9a-fA-F]{6}$/.test(value);

/**
 * 从本色推三档。走积木库的算法（Blockly.Colours.shadesOf），对话框里的预览和积木
 * 画出来的才一模一样；积木库还没装好（不该发生）就退回主题面板那份。
 */
export const shadesOf = (colour: string): Shades => {
    const fn = blockly()?.Colours?.shadesOf;
    if (typeof fn === 'function') {
        return fn(colour) as Shades;
    }
    const t = tripleFrom(colour);
    return {primary: t.primary.toUpperCase(), secondary: t.secondary.toUpperCase(), tertiary: t.tertiary.toUpperCase()};
};

/** 没配颜色时归哪一类：自制积木是粉的，事件是黄的。 */
export type DefaultKind = 'more' | 'event';

const FALLBACKS: Record<DefaultKind, [string, string, string]> = {
    more: ['#FF6680', '#FF4D6A', '#FF3355'],
    event: ['#FFBF00', '#E6AC00', '#CC9900']
};

/** 没配颜色时的三档：当前主题里这一类的颜色。 */
export const defaultShades = (kind: DefaultKind = 'more'): Shades => {
    const style = getComputedStyle(document.documentElement);
    const token = (name: string, fallback: string): string => style.getPropertyValue(name).trim() || fallback;
    const fallback = FALLBACKS[kind];
    return {
        primary: categoryColour(kind) || token(`--g-cat-${kind}`, fallback[0]),
        secondary: token(`--g-cat-${kind}-2`, fallback[1]),
        tertiary: token(`--g-cat-${kind}-3`, fallback[2])
    };
};

/** 一块积木该画成的三档：配了颜色按颜色推，没配就是这一类的默认色。 */
export const shadesFor = (colour: string, kind: DefaultKind = 'more'): Shades =>
    (isHexColour(colour) ? shadesOf(colour) : defaultShades(kind));

export interface CategoryInfo {
    name: string;
    /** 这一组积木共同的颜色（配得最多的那种）；都没配是空串。 */
    colour: string;
    count: number;
}

/**
 * 这个工作区看得到的所有分类（含别的角色定义的全局积木），按名字排。
 * @param workspace 积木要做在哪个工作区里。
 */
export const listCategories = (workspace: Any): CategoryInfo[] => {
    const fn = blockly()?.Procedures?.allCategories;
    if (!workspace || typeof fn !== 'function') {
        return [];
    }
    try {
        return (fn(workspace) as CategoryInfo[]).map(c => ({
            name: String(c.name), colour: String(c.colour ?? ''), count: Number(c.count) || 0
        }));
    } catch {
        return [];
    }
};

/**
 * 这个分类里、定义在这个工作区的、颜色和给定值不一样的积木有几块。
 *
 * 对话框用它决定要不要问「也用到这个分类的其他积木上」：一块都没有就不问。
 * @param workspace 工作区。
 * @param category 分类名。
 * @param colour 要用的颜色（空串是默认色）。
 * @param exceptProcCode 正在编辑的那一块，不算。
 */
export const countOtherColours = (
    workspace: Any, category: string, colour: string, exceptProcCode: string | null
): number => {
    const fn = blockly()?.Procedures?.prototypesInCategory;
    if (!workspace || !category || typeof fn !== 'function') {
        return 0;
    }
    let count = 0;
    for (const proto of fn(workspace, category) as Any[]) {
        if (exceptProcCode !== null && proto.getProcCode?.() === exceptProcCode) {
            continue;
        }
        if ((proto.procColour_ ?? '') !== colour) {
            count += 1;
        }
    }
    return count;
};

/**
 * 把一个颜色用到整个分类上。
 *
 * 每一块都走一遍正常的「编辑积木」流程（`editProcedureCallbackFactory_`），所以调用块
 * 跟着变、全局积木同步到别的角色，和手动一块一块改完全一样；调用方把这一步和主积木
 * 的那一步放进同一个事件组，撤销时一起回去。
 * @param workspace 工作区。
 * @param category 分类名。
 * @param colour 要用的颜色（空串是默认色）。
 * @param exceptProcCode 正在编辑的那一块，它自己那条路已经改过了。
 * @returns 改了几块。
 */
export const recolourCategory = (
    workspace: Any, category: string, colour: string, exceptProcCode: string | null
): number => {
    const procedures = blockly()?.Procedures;
    if (!workspace || !category || !procedures?.prototypesInCategory || !procedures?.editProcedureCallbackFactory_) {
        return 0;
    }
    let changed = 0;
    for (const proto of procedures.prototypesInCategory(workspace, category) as Any[]) {
        if (exceptProcCode !== null && proto.getProcCode?.() === exceptProcCode) {
            continue;
        }
        if ((proto.procColour_ ?? '') === colour) {
            continue;
        }
        const mutation = proto.mutationToDom(true);
        if (colour) {
            mutation.setAttribute('colour', colour);
        } else {
            mutation.removeAttribute('colour');
        }
        try {
            if (procedures.editProcedureCallbackFactory_(proto)(mutation) !== false) {
                changed += 1;
            }
        } catch (err) {
            console.warn('[blocks] 给分类换色时有一块没改成', proto.getProcCode?.(), err);
        }
    }
    return changed;
};
