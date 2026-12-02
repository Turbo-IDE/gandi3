/**
 * 编译器的报错是英文句子（给 AI / CLI 看的）。代码视图里按报错代码换成一句短的中文，原文留在悬停里。
 * 词表照 docs/features/dsl-syntax.md 的报错表。
 */
import {t, tm} from '@/i18n';
import type {Diagnostic} from '@/dsl/parser';

const LABELS: Record<string, string> = {
    E_PARSE: tm('语法错误'),
    E_UNKNOWN_VAR: tm('未知的变量、列表或广播'),
    E_UNKNOWN_BLOCK: tm('未知的积木'),
    E_AMBIGUOUS_VAR: tm('存在两个同名项，需指明具体使用哪一个'),
    E_SLOT_TYPE: tm('此处不允许使用该值'),
    E_BAD_OPTION: tm('选项中不含该值'),
    E_UNKNOWN_ARG: tm('参数过多，或参数名无效'),
    E_MISSING_ARG: tm('缺少必填参数'),
    E_PROC: tm('自制积木的定义或调用写法有误'),
    E_JS_EXPR: tm('没有与此表达式对应的积木'),
    E_UNSUPPORTED: tm('没有与此语句对应的积木'),
    E_UNSUPPORTED_FOR: tm('for 仅支持计数形式'),
    E_DECL: tm('声明写法有误'),
    E_FRAME: tm('代码框写法有误'),
    E_NOTE: tm('游离注释写法有误'),
    E_HAT_PARAMS: tm('回调的形参个数与积木不一致'),
    E_TOO_DEEP: tm('嵌套过深'),
    E_ASSIGN_TARGET: tm('不支持此种赋值方式'),
    E_ASSIGN_PARAM: tm('不能给参数赋值'),
    E_CHAINED_COMPARE: tm('不支持连续比较'),
    E_BROADCAST: tm('广播须使用已声明的名称'),
    E_RETURN_OUTSIDE: tm('return 只能写在自制积木的定义里'),
    E_DECORATOR: tm('标记只能写在脚本之前'),
    E_POSITION: tm('位置只能写在脚本之前'),
    E_MDT_MISSING: tm('需先安装「高级数据结构」扩展'),
    E_UNKNOWN_SCENE: tm('未知的场景'),
    E_SCENE_AMBIGUOUS: tm('该名称匹配多个场景'),
    E_DYNAMIC_LIMIT: tm('参数个数不足'),
    E_VARIADIC_LIMIT: tm('参数个数过多'),
    E_PARAM_SHADOWED: tm('内层回调无法读取外层的该形参'),
    E_VAR_TYPE: tm('变量与列表混用'),
    E_INTERNAL: tm('编译器错误'),
    E_APPLY: tm('无法应用到积木'),
    W_COMMENT_DROPPED: tm('普通注释不会保存到积木中'),
    W_LEGACY_ARG_ORDER: tm('此为旧版参数顺序'),
    W_GANDI_ONLY: tm('使用了 Gandi 专有积木，无法在原版 Scratch 中打开'),
    W_INDEX_FROM_ONE: tm('序号从 1 开始'),
    W_LITERAL_CHANGED: tm('该值保存到积木后会发生变化'),
    W_RETURN_OUTSIDE: tm('return 位于自制积木定义之外'),
    W_PROC_UNDEFINED: tm('此角色上没有该自制积木的定义'),
    W_STALE_CALL_IDS: tm('此调用的参数与定义不一致，已保持原样')
};

/** 报错原文里的行列是编译器内部的（带着声明区），对不上编辑器里的行号：去掉 */
const tidy = (message: string): string => message.replace(/\s*\(\d+:\d+\)/g, '').trim();

/** 报错里点名的那个东西（变量名、积木名） */
const subject = (item: Diagnostic): string => {
    const match = /^Unknown (?:identifier|block|variable|list|broadcast) ([^;]+)/.exec(item.message) ??
        /^Declare (?:broadcast )?(\S+)/.exec(item.message) ?? /^(\S+) is ambiguous/.exec(item.message);
    return match ? match[1].trim() : '';
};

/** 界面上的一句话 */
export const describeDiagnostic = (item: Diagnostic): string => {
    const label = LABELS[item.code];
    if (!label) return tidy(item.message);
    const name = subject(item);
    return name ? t('{what}：{name}', {what: t(label), name}) : t(label);
};

/** 悬停里的全文：短句、原文、建议 */
export const diagnosticDetail = (item: Diagnostic): string => {
    const short = describeDiagnostic(item);
    const original = tidy(item.message);
    return [short, original === short ? '' : original, item.fix ? `→ ${item.fix}` : ''].filter(Boolean).join('\n');
};
