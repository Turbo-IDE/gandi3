/**
 * 从 Scratch 官方的语言包里借词。
 *
 * ```sh
 * node scripts/i18n-scratch-terms.mjs en        # 出一份对照，写进 locales/en.json（只补空的）
 * node scripts/i18n-scratch-terms.mjs en --dry  # 只看能对上多少
 * ```
 *
 * `scratch-l10n` 里有 Scratch 编辑器界面 80 种语言 × 913 条的官方翻译，其中就有
 * zh-cn 和 en。所以「角色」「造型」「舞台」「背景」这些词能**反查**出官方的英文写法 ——
 * 这不是省事，是**对齐**：用 Scratch 的人看到 Sprite / Costume / Backdrop 才认得，
 * 我们自己另起一套 Role / Skin 就等于把这个编辑器从 Scratch 生态里摘出去了。
 *
 * 只补**还没翻**的条目，已经翻好的不覆盖 —— 官方那份是给 Scratch 的界面用的，有些
 * 词在我们这儿语境不同（它的「声音」是 sound 标签页，我们的可能是「音量」旁边那个）。
 * 所以这一步是**打底**，不是定稿。
 */

import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';

const require = createRequire(import.meta.url);

const args = process.argv.slice(2);
const dry = args.includes('--dry');
const locale = args.find(a => !a.startsWith('--')) ?? 'en';

const bundle = require('scratch-l10n/locales/editor-msgs.js');
const all = bundle.default ?? bundle;
const zh = all['zh-cn'];
const target = all[locale];
if (!zh || !target) {
    console.error(`scratch-l10n 里没有 ${locale}`);
    process.exit(1);
}

/*
 * 中文 → 官方译法。
 *
 * 同一句中文在 Scratch 里可能对多个英文（不同的 message id），那种含糊的直接扔掉 ——
 * 打底要的是稳，拿不准的留给人翻。
 */
const byChinese = new Map();
for (const id of Object.keys(zh)) {
    const cn = String(zh[id] ?? '').trim();
    const en = String(target[id] ?? '').trim();
    if (!cn || !en) {
        continue;
    }
    if (byChinese.has(cn) && byChinese.get(cn) !== en) {
        byChinese.set(cn, null);   // 有歧义
        continue;
    }
    if (!byChinese.has(cn)) {
        byChinese.set(cn, en);
    }
}

const CATALOG = 'src/i18n/messages.json';
const OUT = path.join('src/i18n/locales', `${locale}.json`);
if (!fs.existsSync(CATALOG)) {
    console.error('先跑 node scripts/i18n-extract.mjs');
    process.exit(1);
}
const keys = Object.keys(JSON.parse(fs.readFileSync(CATALOG, 'utf8')));
const table = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : {};

let added = 0;
const samples = [];
for (const key of keys) {
    if (table[key]) {
        continue;
    }
    // 语境后缀（gettext 那个 EOT）不参与查表
    const plain = key.split('')[0];
    const hit = byChinese.get(plain.trim());
    if (hit) {
        table[key] = hit;
        added++;
        if (samples.length < 20) {
            samples.push(`  ${plain}  →  ${hit}`);
        }
    }
}

console.log(`语料 ${keys.length} 条，从 Scratch 官方 ${locale} 里对上 ${added} 条`);
samples.forEach(s => console.log(s));
if (!dry) {
    fs.writeFileSync(OUT, `${JSON.stringify(table, null, 2)}\n`);
    console.log(`写好了 ${OUT}，现在共 ${Object.keys(table).length} 条`);
}
