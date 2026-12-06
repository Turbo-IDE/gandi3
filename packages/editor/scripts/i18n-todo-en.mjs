/**
 * 导出某个区域「还没翻」的条目，并带上英文译文，给译者（人或机器）打底。
 *
 * ```sh
 * node scripts/i18n-todo-en.mjs vi debug            # {中文key: 英文} 打到 stdout
 * node scripts/i18n-todo-en.mjs vi debug > a.json   # 存成文件
 * ```
 *
 * 只出 `vi.json` 里还空着的 key；英文取自 `en.json`（已 100%）。
 * 输出是 {中文原文: 英文}，不是语言包 —— 译者照着填 `locales/_todo/<area>.json`。
 */

import fs from 'node:fs';
import path from 'node:path';

const args = process.argv.slice(2);
const locale = args[0] ?? 'vi';
const area = args[1];

const catalog = JSON.parse(fs.readFileSync('src/i18n/messages.json', 'utf8'));
const tablePath = path.join('src/i18n/locales', `${locale}.json`);
const table = fs.existsSync(tablePath) ? JSON.parse(fs.readFileSync(tablePath, 'utf8')) : {};
const enPath = path.join('src/i18n/locales', 'en.json');
const en = fs.existsSync(enPath) ? JSON.parse(fs.readFileSync(enPath, 'utf8')) : {};

const areaOf = places => {
    const first = places[0] ?? '';
    const parts = first.split('/');
    return parts.length > 2 ? `${parts[1]}` : (parts[1] ?? 'src').replace(/\.tsx?.*$/, '');
};

const out = {};
for (const [key, places] of Object.entries(catalog)) {
    if (table[key]) {
        continue;
    }
    if (area && areaOf(places) !== area) {
        continue;
    }
    out[key] = en[key] ?? '';
}

process.stdout.write(`${JSON.stringify(out, null, 2)}\n`);