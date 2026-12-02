/** Conservative plain-data projection: never read extension-supplied accessors or call methods. */
export const ownData = (value: unknown, name: string): unknown => {
    if (!value || (typeof value !== 'object' && typeof value !== 'function')) return undefined;
    return Object.getOwnPropertyDescriptor(value, name)?.value;
};
export const dataKeys = (value: unknown, limit = 1000): string[] => {
    if (!value || typeof value !== 'object') return [];
    return Object.keys(value).slice(0, limit);
};
export const dataArray = (value: unknown, limit = 1000): unknown[] => {
    if (!Array.isArray(value)) return [];
    const length = ownData(value, 'length');
    const size = typeof length === 'number' ? Math.min(length, limit) : 0;
    return Array.from({length: size}, (_, index) => ownData(value, String(index)));
};
export const dataString = (value: unknown, limit = 2048): string => typeof value === 'string' ? value.slice(0, limit) : '';
export const translationWords = (l10n: unknown): Record<string, Record<string, string>> => {
    const result: Record<string, Record<string, string>> = Object.create(null);
    for (const locale of dataKeys(l10n, 20)) {
        const words: Record<string, string> = Object.create(null);
        const table = ownData(l10n, locale);
        for (const key of dataKeys(table, 2000)) {
            const text = ownData(table, key);
            if (typeof text === 'string') words[key] = text.slice(0, 1024);
        }
        result[locale] = words;
    }
    return result;
};
export const localizeDiscovery = (value: unknown, words: Record<string, Record<string, string>>): string => {
    const text = dataString(value);
    for (const locale of ['zh-cn', 'en']) {
        const key = Object.keys(words).find(name => name.toLowerCase() === locale);
        if (key && typeof words[key]?.[text] === 'string') return words[key][text];
    }
    return text;
};
export const allLocalized = (value: unknown, words: Record<string, Record<string, string>>): Record<string, string> => {
    const result: Record<string, string> = Object.create(null);
    const key = dataString(value);
    for (const [locale, table] of Object.entries(words)) if (table[key]) result[locale] = table[key];
    return result;
};
