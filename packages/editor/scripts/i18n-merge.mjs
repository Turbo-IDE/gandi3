/**
 * 把分区翻好的稿子并进语言包。
 *
 * ```sh
 * node scripts/i18n-merge.mjs en         # locales/_todo/*.json → locales/en.json
 * node scripts/i18n-merge.mjs en --keep  # 并完不删稿子
 * ```
 *
 * 分区翻是为了并行，也是为了语境连贯（见 i18n-todo）。并进来的时候顺手验三件事，
 * 每一件都是真出过错的：
 *
 * - **占位符对不上**：原文有 `{name}` 而译文没有，运行时那个名字就没了；译文多出一个
 *   原文没有的，会原样印出 `{who}` 这样的字。
 * - **空值**：漏翻的直接跳过，别把空串写进语言包 —— 空串会盖掉退回原文那条路，
 *   界面上就是一块空白。
 * - **语料里没有的键**：原文改过之后留下的旧条目，列出来提醒。
 */

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const keep = args.includes('--keep');
const locale = args.find(a => !a.startsWith('--')) ?? 'en';

const TODO = 'src/i18n/locales/_todo';
const OUT = path.join('src/i18n/locales', `${locale}.json`);
const CATALOG = 'src/i18n/messages.json';

const catalog = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
const known = new Set(Object.keys(catalog));
const table = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};

/**
 * 一句话用到了哪几个参数。
 *
 * 三种写法都要算上：`{name}`、`{n, plural, …}`、`{n, number}` —— 它们用的是同一个参数。
 * 复数分支里的 `{# 块}` 和分支名 `one {…}` 不算：`#` 不在字符类里，分支名后面跟的是
 * 空格和 `{`，都匹配不上。
 */
const holes = s => new Set(
    [...String(s).matchAll(/\{\s*([A-Za-z0-9_]+)\s*[},]/g)].map(m => m[1])
);

let added = 0;
let empty = 0;
const problems = [];
const unknown = [];

for (const file of fs.readdirSync(TODO).filter(f => f.endsWith('.json'))) {
    const part = JSON.parse(fs.readFileSync(path.join(TODO, file), 'utf8'));
    for (const [key, value] of Object.entries(part)) {
        if (!value || !String(value).trim()) {
            empty++;
            continue;
        }
        if (!known.has(key)) {
            unknown.push(`${file}: ${key.slice(0, 40)}`);
        }
        const want = holes(key.split('')[0]);
        const got = holes(value);
        const missing = [...want].filter(h => !got.has(h));
        const extra = [...got].filter(h => !want.has(h));
        if (missing.length) {
            problems.push(`${file}: 「${key.slice(0, 30)}」译文少了 ${missing.map(h => `{${h}}`).join(' ')}`);
            continue;
        }
        if (extra.length) {
            problems.push(`${file}: 「${key.slice(0, 30)}」译文多了 ${extra.map(h => `{${h}}`).join(' ')}`);
            continue;
        }
        table[key] = value;
        added++;
    }
}

const sorted = {};
for (const key of Object.keys(table).sort()) {
    sorted[key] = table[key];
}
fs.writeFileSync(OUT, `${JSON.stringify(sorted, null, 2)}\n`);

console.log(`并进 ${added} 条，${OUT} 现在 ${Object.keys(sorted).length} 条`);
if (empty) {
    console.log(`${empty} 条还是空的，跳过了（空串会盖掉「退回中文」那条路）`);
}
if (problems.length) {
    console.log(`\n${problems.length} 条占位符对不上，没有并进去：`);
    problems.slice(0, 20).forEach(p => console.log(`  ${p}`));
}
if (unknown.length) {
    console.log(`\n${unknown.length} 条不在语料里（原文改过？）：`);
    unknown.slice(0, 10).forEach(p => console.log(`  ${p}`));
}

const done = Object.keys(catalog).filter(k => sorted[k]).length;
console.log(`\n${locale}：${done}/${known.size}（${Math.round(done / known.size * 100)}%）`);

if (!keep && !problems.length) {
    fs.rmSync(TODO, {recursive: true, force: true});
    console.log(`并完了，${TODO} 删掉了`);
}
