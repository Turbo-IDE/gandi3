/**
 * 「这一项在不在这一页上」：数据源面板的勾选框靠它。
 *
 * 一行里的引用按模板读：`{名字}` 先查行自己的 refs（变量按 id 记），查不到就是名字本身（内置项的 id）。
 */
import {editRows, type Page, type Row} from './layout';

const BRACES = /\{([^{}]+)\}/g;

/** 一行用到的所有引用。 */
export const rowRefs = (row: Row): string[] => {
    if (row.kind !== 'line' && row.kind !== 'note') return [];
    const out: string[] = [];
    for (const m of row.text.matchAll(BRACES)) {
        const name = m[1].trim();
        out.push(row.refs?.[name] ?? name);
    }
    return out;
};

/** 这一页上所有行用到的引用。 */
export const refsOnPage = (page: Page): Set<string> => new Set(page.rows.flatMap(rowRefs));

/**
 * 从当前页上拿掉一项：一行里只有它就删掉整行；一行拼了好几项（`克隆体 {clones}  线程 {threads}`）
 * 就只拿掉含它的那一项，别的留着。一步撤销。
 */
export const removeRefFromPage = (ref: string): void => {
    editRows(rows => rows.flatMap(row => {
        if (!rowRefs(row).includes(ref)) return [row];
        const parts = row.text.split(/\s{2,}|\t/).filter(part => {
            for (const m of part.matchAll(BRACES)) {
                const name = m[1].trim();
                if ((row.refs?.[name] ?? name) === ref) return false;
            }
            return true;
        });
        return parts.length ? [{...row, text: parts.join('  ')}] : [];
    }));
};
