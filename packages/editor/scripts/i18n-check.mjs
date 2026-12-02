/**
 * 挡住新写进来的硬编码中文。
 *
 * `npm run i18n:check`。列出所有还没走 `t()` 的界面文案；`--summary` 只出每个目录的
 * 条数。迁移做完之后它应该是零，之后谁再往界面上直接写中文，这里就会报出来。
 *
 * 判断哪些中文算界面文案、哪些是比较用的值，见 `i18n-lib.mjs` 的 `isDisplayText`。
 * 个别判不了的写一句 `@i18n-ignore` 在同一行上放过。
 */

import {findText, listFiles} from './i18n-lib.mjs';
import fs from 'node:fs';

const args = process.argv.slice(2);
const summaryOnly = args.includes('--summary');
const root = args.find(a => !a.startsWith('--')) ?? 'src';

const files = listFiles(root);
let total = 0;
const perDir = new Map();
const rows = [];

for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    const {found} = findText(file, text);
    if (!found.length) {
        continue;
    }
    total += found.length;
    const dir = file.split('/').slice(0, 2).join('/');
    perDir.set(dir, (perDir.get(dir) ?? 0) + found.length);
    for (const f of found) {
        rows.push(`${file}:${f.line}  [${f.kind}${f.moduleLevel ? ' 顶层' : ''}] ${f.message.replace(/\s+/g, ' ').slice(0, 60)}`);
    }
}

if (!summaryOnly) {
    rows.forEach(r => console.log(r));
}
console.log('--- 按目录 ---');
[...perDir].sort((a, b) => b[1] - a[1]).forEach(([d, n]) => console.log(String(n).padStart(6), d));
console.log(`合计 ${total} 处硬编码中文（${files.length} 个文件）`);

process.exitCode = total > 0 && args.includes('--strict') ? 1 : 0;
