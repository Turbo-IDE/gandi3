/**
 * 文件图标 sprite 的体积预算：sprite.ts + folders.css 合计不得超过 150 KB。
 * 几毫秒就量完，npm run build 之前跑。
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/files/icons');
const BUDGET = 150_000;

let total = 0;
for (const name of ['sprite.ts', 'folders.css']) {
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) {
        console.error(`缺少 ${name}，先跑 npm run icons:build`);
        process.exit(1);
    }
    total += fs.statSync(file).size;
}
console.log(`文件图标 sprite ${total} B（预算 ${BUDGET} B）`);
if (total > BUDGET) {
    console.error('超出体积预算');
    process.exit(1);
}
