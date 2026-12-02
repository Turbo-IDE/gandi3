import type {PrintVariable} from '../dsl/printer';

/** 有界列表样本，避免 hover stringify 整个大列表或嵌套值。 */
export const listValuePreview = (variable: PrintVariable): {count: number; sample: string; omitted: number} | null => {
    if (variable.type !== 'list' || !Array.isArray(variable.value)) return null;
    const values = variable.value;
    const sample = values.slice(0, 8).map(value => {
        if (typeof value === 'string') return JSON.stringify(value.length > 80 ? `${value.slice(0, 80)}…` : value);
        if (value === null || typeof value === 'number' || typeof value === 'boolean') return String(value);
        return Array.isArray(value) ? '[…]' : '{…}';
    }).join(', ');
    return {count: values.length, sample: `[${sample}${values.length > 8 ? ', …' : ''}]`, omitted: Math.max(0, values.length - 8)};
};
