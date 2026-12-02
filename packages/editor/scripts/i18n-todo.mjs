/**
 * 把还没翻的条目按区域导出来，给人（或者机器）分批翻。
 *
 * ```sh
 * node scripts/i18n-todo.mjs en                 # 看还差多少，按区域分
 * node scripts/i18n-todo.mjs en sound2 > a.json # 导出某个区域的待翻条目
 * ```
 *
 * 按**第一次出现的目录**分区：一批词来自同一个面板，语境是连贯的，翻起来才准 ——
 * 把「音量」和「响度」放在一起翻，和分别在两批里翻，结果不一样。
 */

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const locale = args[0] ?? 'en';
const area = args[1];

const catalog = JSON.parse(fs.readFileSync('src/i18n/messages.json', 'utf8'));
const out = path.join('src/i18n/locales', `${locale}.json`);
const table = fs.existsSync(out) ? JSON.parse(fs.readFileSync(out, 'utf8')) : {};

const areaOf = places => {
    const first = places[0] ?? '';
    const parts = first.split('/');
    return parts.length > 2 ? `${parts[1]}` : (parts[1] ?? 'src').replace(/\.tsx?.*$/, '');
};

const byArea = new Map();
for (const [key, places] of Object.entries(catalog)) {
    if (table[key]) {
        continue;
    }
    const a = areaOf(places);
    if (!byArea.has(a)) {
        byArea.set(a, {});
    }
    byArea.get(a)[key] = '';
}

if (area) {
    const picked = byArea.get(area) ?? {};
    process.stdout.write(`${JSON.stringify(picked, null, 2)}\n`);
    process.exit(0);
}

const total = Object.keys(catalog).length;
const done = Object.keys(catalog).filter(k => table[k]).length;
console.log(`${locale}：翻了 ${done}/${total}，还差 ${total - done}`);
console.log('--- 按区域 ---');
[...byArea].sort((a, b) => Object.keys(b[1]).length - Object.keys(a[1]).length)
    .forEach(([a, m]) => console.log(String(Object.keys(m).length).padStart(6), a));
