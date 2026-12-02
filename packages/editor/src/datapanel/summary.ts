/**
 * 左栏每一行右边那一小段：值、「N 项」、「{ N 个键 }」、「N 个值」。
 *
 * 一秒算十次，只碰长度和标量，不展开列表、不 stringify。
 */
import {t, tm} from '@/i18n';
import type {Entry} from './model';
import {instancesOf, jsonShapeOf, previewText, sensorValue, variableOf} from './source';
import {describeValue} from './values';

export type SummaryTone = 'num' | 'text' | 'empty' | 'struct' | 'missing';

export interface Summary {
    text: string;
    tone: SummaryTone;
}

export const SENSOR_TITLES: Record<string, string> = {
    timer: tm('计时器'),
    mouse: tm('鼠标 x, y'),
    answer: tm('回答')
};

/** 一项在界面上叫什么：传感值是固定的名字，变量是去掉分类的那一段。 */
export const entryTitle = (e: Entry): string => (e.kind === 'sensor' && !e.varId.startsWith('ext:') ? t(SENSOR_TITLES[e.varId] ?? e.varId) : e.short);

export const fmtCount = (n: number): string => n.toLocaleString();

/** JSON 字符串的形状：「{ 7 个键 }」「[ 4 项 ]」。括号不进译文（花括号是占位符的语法）。 */
export const jsonLabel = (kind: 'object' | 'array', size: number): string => (kind === 'object'
    ? `{ ${t('{n} 个键', {n: fmtCount(size)})} }`
    : `[ ${t('{n} 项', {n: fmtCount(size)})} ]`);

const scalar = (v: unknown): Summary => {
    if (v === '' || v === undefined || v === null) {
        return {text: t('（空）'), tone: 'empty'};
    }
    const struct = describeValue(v);
    if (struct) {
        const kids = struct.children ?? [];
        const listy = kids.length > 0 && kids.every(([k], i) => k === i);
        const size = listy ? `[ ${t('{n} 项', {n: fmtCount(kids.length)})} ]` : `{ ${t('{n} 个键', {n: fmtCount(kids.length)})} }`;
        return {text: `${t(struct.type)} ${struct.summary ?? size}`, tone: 'struct'};
    }
    const shape = jsonShapeOf(v);
    if (shape) {
        return {text: jsonLabel(shape.kind, shape.size), tone: 'struct'};
    }
    return {text: previewText(v), tone: typeof v === 'number' ? 'num' : 'text'};
};

export const summaryOf = (entry: Entry): Summary => {
    if (entry.kind === 'sensor') {
        return scalar(sensorValue(entry.varId as 'timer'));
    }
    // 克隆体各有一份的只说「N 个值」；列表照旧说本体那一份有几项（每个克隆体一张表，右栏看本体的）
    if (entry.scope === 'local' && entry.kind === 'var') {
        const all = instancesOf(entry);
        if (all.length > 1) {
            return {text: t('{n} 个值', {n: fmtCount(all.length)}), tone: 'struct'};
        }
    }
    const variable = variableOf(entry);
    if (!variable) {
        return {text: '—', tone: 'missing'};
    }
    if (entry.kind === 'list') {
        const n = Array.isArray(variable.value) ? variable.value.length : 0;
        return {text: t('{n} 项', {n: fmtCount(n)}), tone: n === 0 ? 'empty' : 'struct'};
    }
    return scalar(variable.value);
};

/** 比较用的一串：tone 和文字拼起来，`useTicked` 按它判「变了没有」。 */
export const summaryKey = (s: Summary): string => `${s.tone}\u0000${s.text}`;
