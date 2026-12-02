/**
 * 收集语料，出一份给翻译用的清单。
 *
 * ```sh
 * node scripts/i18n-extract.mjs            # 写 src/i18n/messages.json
 * node scripts/i18n-extract.mjs --stats    # 只看统计，不写文件
 * ```
 *
 * 出的是 `src/i18n/messages.json`：**中文原文 → 这句话在哪儿出现过**。它不是语言包
 * （语言包是 `locales/*.json`），是给人看的一份底稿：翻译时对着它做，看到同一句话
 * 出现在十个地方就知道要挑一个放之四海的译法。
 *
 * 顺带做三件事：
 *
 * - **对一遍已有的语言包**：语言包里有、源码里已经没有的条目列出来（原文改过了）；
 *   源码里有、语言包里没有的算缺词，报一个覆盖率。
 * - **挑出可疑的**：同一句中文出现在很多处，多半需要分语境（见 core 里的 `_`）。
 * - **留住已有的译文**：重跑不会把翻好的冲掉。
 */

import fs from 'node:fs';
import path from 'node:path';
import {findCalls, listFiles} from './i18n-lib.mjs';

const args = process.argv.slice(2);
const statsOnly = args.includes('--stats');
const OUT = 'src/i18n/messages.json';
const LOCALES = 'src/i18n/locales';

/** 原文 → 出现的位置。 */
const messages = new Map();

for (const file of listFiles('src')) {
    const text = fs.readFileSync(file, 'utf8');
    for (const call of findCalls(file, text)) {
        const key = call.context ? `${call.message}${call.context}` : call.message;
        if (!messages.has(key)) {
            messages.set(key, []);
        }
        messages.get(key).push(`${file}:${call.line}`);
    }
}

const keys = [...messages.keys()].sort();
console.log(`收集到 ${keys.length} 条文案，出现 ${[...messages.values()].reduce((s, v) => s + v.length, 0)} 次`);

/* 出现得特别多的：多半是「导出」「关闭」这种一词多义，翻译时要留神。 */
const busy = [...messages].filter(([, at]) => at.length >= 8).sort((a, b) => b[1].length - a[1].length);
if (busy.length) {
    console.log(`\n出现 8 次以上的 ${busy.length} 条（同一个词在不同地方未必是同一个意思，必要时用 t('…', {_: '语境'}) 分开）：`);
    busy.slice(0, 15).forEach(([k, at]) => console.log(`  ${String(at.length).padStart(3)}×  ${k.replace('', ' · ')}`));
}

/* 对一遍已有的语言包。 */
if (fs.existsSync(LOCALES)) {
    const known = new Set(keys);
    for (const name of fs.readdirSync(LOCALES).filter(f => f.endsWith('.json'))) {
        const table = JSON.parse(fs.readFileSync(path.join(LOCALES, name), 'utf8'));
        const have = Object.keys(table).filter(k => table[k]);
        const stale = have.filter(k => !known.has(k));
        const missing = keys.filter(k => !table[k]);
        const done = keys.length - missing.length;
        console.log(`\n${name}：翻了 ${done}/${keys.length}（${Math.round(done / Math.max(1, keys.length) * 100)}%）`);
        if (stale.length) {
            console.log(`  ${stale.length} 条源码里已经没有了（原文改过？），可以删：`);
            stale.slice(0, 8).forEach(k => console.log(`    ${k.replace('', ' · ')}`));
        }
    }
}

if (!statsOnly) {
    const out = {};
    for (const key of keys) {
        out[key] = messages.get(key);
    }
    fs.mkdirSync(path.dirname(OUT), {recursive: true});
    fs.writeFileSync(OUT, `${JSON.stringify(out, null, 2)}\n`);
    console.log(`\n写好了 ${OUT}`);
}
