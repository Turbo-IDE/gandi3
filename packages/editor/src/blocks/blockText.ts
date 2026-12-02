/**
 * 主题改积木上的字。
 *
 * 积木的标签不是 React 渲染的，是积木库在**建积木那一刻**从 `Blockly.Msg` 里读走
 * 的一串字（`MOTION_MOVESTEPS` = `移动 %1 步`）。所以「换一句话」这件事只有一个
 * 落点：在积木被建出来之前，把 `Blockly.Msg` 里那一条换掉。
 *
 * ## 两个顺序的坑
 *
 * 一、`ScratchMsgs.setLocale()` 是 `Blockly.Msg = Object.assign({}, Blockly.Msg,
 * locales[locale])` —— 它**整个换掉**了 Msg 这个对象。所以覆盖必须排在它后面，而且
 * 切一次语言之前存下的「原值」全都作废（那是上一门语言的话，拿它还原会把界面
 * 语言搞混）。{@link reapplyBlockText} 就是干这个的：基线重新认一遍，再盖上去。
 *
 * 二、主题换来换去不能层层叠加。每次应用前先把上一套覆盖还原回原值，再盖新的，
 * 否则第二套主题没列到的那几条会留着第一套的字，退都退不回去。
 *
 * ## 为什么要挡参数个数
 *
 * `%1` `%2` 不是普通文字，是积木上输入框的位置。少写一个，那个输入框在积木上就
 * **直接消失**了 —— 积木还在、脚本还在、值也还在，就是没地方改，看起来像积木坏了。
 * 所以个数对不上的那一条不应用，并且界面上要能提前拦住（{@link checkBlockText}）。
 */

import {t, tm} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 消息分类：键名前缀决定归哪一类。 */
export type BlockTextGroup =
    'motion' | 'looks' | 'sound' | 'event' | 'control' | 'sensing' | 'operators' | 'data' | 'procedures' | 'other';

/** 键名前缀 → 分类。顺序无关，键名是 `<前缀>_<名字>`。 */
const GROUP_BY_PREFIX: Record<string, BlockTextGroup> = {
    MOTION: 'motion',
    LOOKS: 'looks',
    SOUND: 'sound',
    EVENT: 'event',
    CONTROL: 'control',
    SENSING: 'sensing',
    OPERATORS: 'operators',
    DATA: 'data',
    PROCEDURES: 'procedures'
};

/** 分类的中文名，给界面分组标题用。模块顶层的表，所以用 tm（见 i18n/core）。 */
export const BLOCK_TEXT_GROUP_LABELS: Record<BlockTextGroup, string> = {
    motion: tm('运动'),
    looks: tm('外观'),
    sound: tm('声音'),
    event: tm('事件'),
    control: tm('控制'),
    sensing: tm('侦测'),
    operators: tm('运算'),
    data: tm('变量'),
    procedures: tm('自制积木'),
    other: tm('其它')
};

/** 界面上按这个顺序铺，跟积木栏一致；other 垫底。 */
export const BLOCK_TEXT_GROUPS: BlockTextGroup[] = [
    'motion', 'looks', 'sound', 'event', 'control', 'sensing', 'operators', 'data', 'procedures', 'other'
];

const groupOf = (key: string): BlockTextGroup => GROUP_BY_PREFIX[key.split('_')[0]] ?? 'other';

export interface BlockMessage {
    /** 消息名，也就是主题 `blockText` 里的键。 */
    key: string;
    /** 当前语言里这一条的**原文**（不含主题的覆盖）：界面拿它当占位和「恢复默认」。 */
    current: string;
    category: BlockTextGroup;
}

const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

/** 积木库正在说哪门语言。它自己记着，比设置里那份准（设置里的语言积木库不一定有）。 */
const localeOf = (Blockly: Any): string => Blockly?.ScratchMsgs?.currentLocale_ || 'en';

/** 当前语言那一份消息表 —— 「哪些键是积木的字」的唯一判据。 */
const localeTable = (Blockly: Any): Record<string, string> =>
    (Blockly?.ScratchMsgs?.locales?.[localeOf(Blockly)] as Record<string, string>) ?? {};

/* --- 覆盖 -------------------------------------------------------------- */

/** 当前生效的那一套覆盖（已应用过的），切语言时照着再盖一遍。 */
let applied: Record<string, string> = {};

/**
 * 被覆盖的键在盖上去之前长什么样。`undefined` 表示本来就没有这个键（还原就是删掉）。
 * 只对**当前这个 `Blockly.Msg` 对象**有效：setLocale 换了对象，这张表就得清空。
 */
let originals: Record<string, string | undefined> = {};

/** `%1` `%2` 这些参数位。 */
const placeholders = (text: string): string[] => (text.match(/%\d+/g) ?? []).slice().sort();

const samePlaceholders = (a: string, b: string): boolean => {
    const pa = placeholders(a);
    const pb = placeholders(b);
    return pa.length === pb.length && pa.every((v, i) => v === pb[i]);
};

/** 某一条的原文：被覆盖过就是存下来的那份，否则就是 Msg 里现在这份。 */
const baseline = (Blockly: Any, key: string): string | undefined => {
    if (Object.prototype.hasOwnProperty.call(originals, key)) {
        return originals[key];
    }
    const msg = Blockly?.Msg as Record<string, string> | undefined;
    return msg ? msg[key] : undefined;
};

/**
 * 检查一条覆盖能不能用。返回错误说明，没问题返回 null。
 *
 * 界面在用户敲字的时候调它；{@link applyBlockText} 自己也过一遍，因为主题文件是
 * 从外面来的，界面拦没拦过不作数。
 */
export const checkBlockText = (key: string, value: string): string | null => {
    if (typeof value !== 'string') {
        return t('必须是一段文字');
    }
    const Blockly = blockly();
    const original = baseline(Blockly, key) ?? localeTable(Blockly)[key];
    if (original === undefined) {
        return t('积木库中不存在条目 {key}', {key});
    }
    if (!samePlaceholders(original, value)) {
        const want = placeholders(original);
        return want.length === 0
            ? t('此条目不含参数，不能使用 %1 等参数位')
            : t('参数位必须原样保留：{list}', {list: want.join(' ')});
    }
    return null;
};

/** 把 applied 那一套盖到 Blockly.Msg 上，并记下原值。 */
const paint = (Blockly: Any): void => {
    const msg = Blockly?.Msg as Record<string, string> | undefined;
    if (!msg) {
        return;
    }
    for (const [key, value] of Object.entries(applied)) {
        const bad = checkBlockText(key, value);
        if (bad) {
            // 不应用这一条：少一个参数位那块积木的输入框会直接没掉，宁可显示原文。
            console.warn(`[blocks] 主题改字忽略 ${key}：${bad}`);
            continue;
        }
        if (!Object.prototype.hasOwnProperty.call(originals, key)) {
            originals[key] = Object.prototype.hasOwnProperty.call(msg, key) ? msg[key] : undefined;
        }
        msg[key] = value;
    }
};

/** 把上一套覆盖还原掉。Msg 对象没换过的时候才有意义。 */
const unpaint = (Blockly: Any): void => {
    const msg = Blockly?.Msg as Record<string, string> | undefined;
    if (msg) {
        for (const [key, was] of Object.entries(originals)) {
            if (was === undefined) {
                delete msg[key];
            } else {
                msg[key] = was;
            }
        }
    }
    originals = {};
};

/**
 * 换一套积木文案。先把上一套还原，再盖新的 —— 不然换几次主题之后退不回原文。
 *
 * 返回有没有变；调用方（blocks/colours）按它决定要不要让积木栏重建。
 */
export const applyBlockText = (Blockly: Any, overrides: Record<string, string> | undefined): boolean => {
    const next = overrides ?? {};
    if (JSON.stringify(next) === JSON.stringify(applied)) {
        return false;
    }
    unpaint(Blockly);
    applied = {...next};
    paint(Blockly);
    return true;
};

/**
 * `Blockly.Msg` 被 `ScratchMsgs.setLocale` 整个换过之后再盖一遍。
 *
 * 原值表直接扔掉重认：新的 Msg 里现在这份就是新语言的原文，上一门语言的原值留着
 * 只会把界面语言弄乱。
 */
export const reapplyBlockText = (Blockly: Any): void => {
    originals = {};
    paint(Blockly);
};

/* --- 给界面列清单 ------------------------------------------------------ */

/**
 * 编辑器自己往 `Blockly.Msg` 里补的键（原版增强的积木、核心补全、补帧……）。
 *
 * 它们不在 `ScratchMsgs.locales` 那张上游生成的表里，只看那张表的话清单里就永远没有这些积木：
 * 文案面板搜「四舍五入」显示「没有匹配的积木」，可它们明明是积木上的字、覆盖也盖得上。
 */
const hostKeys = new Set<string>();

/** 这几条补进 Msg 的是对话框 / 菜单的话，不是积木上的字，不进清单。 */
const NOT_BLOCK_TEXT = new Set([
    'PROCEDURE_USED_DELETE_ALL', 'RENAME_BROADCAST_MESSAGE', 'RENAME_BROADCAST_MESSAGE_MODAL_TITLE',
    'RENAME_BROADCAST_MESSAGE_TITLE'
]);

/** 包一层：往里写的键都记进 hostKeys。 */
export const recordHostMessages = (msg: Record<string, string>): Record<string, string> =>
    new Proxy(msg, {
        set(target, key, value) {
            if (typeof key === 'string' && !NOT_BLOCK_TEXT.has(key)) {
                hostKeys.add(key);
            }
            target[key as string] = value;
            return true;
        }
    });

/**
 * 能改的消息清单，按分类、再按键名排好。
 *
 * 列 `ScratchMsgs.locales[当前语言]` 里有的键（那一份就是积木的字），再加上编辑器自己补进 Msg 的
 * 积木字（{@link recordHostMessages}）。Blockly 自己的菜单和提示（messages.js 那些）不在里面，
 * 列出来只会让人以为能改。
 */
export const listBlockMessages = (): BlockMessage[] => {
    const Blockly = blockly();
    const table = localeTable(Blockly);
    const order = new Map(BLOCK_TEXT_GROUPS.map((g, i) => [g, i]));
    const extra = [...hostKeys].filter(key => !(key in table) && baseline(Blockly, key) !== undefined);
    return [
        // 原文以 Msg 为准：编辑器补字时会盖掉上游表里的同名键（CONTROL_FOREACH），表里那句积木上根本看不到。
        ...Object.keys(table).map(key => ({key, current: baseline(Blockly, key) ?? table[key], category: groupOf(key)})),
        ...extra.map(key => ({key, current: baseline(Blockly, key) as string, category: groupOf(key)}))
    ]
        .sort((a, b) => (order.get(a.category)! - order.get(b.category)!) || a.key.localeCompare(b.key));
};
