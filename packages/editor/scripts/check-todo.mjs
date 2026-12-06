import fs from 'node:fs';
import path from 'node:path';

const TODO = 'src/i18n/locales/_todo';
const files = fs.existsSync(TODO) ? fs.readdirSync(TODO).filter(f => f.endsWith('.json')) : [];
for (const f of files) {
    const p = path.join(TODO, f);
    try {
        const t = JSON.parse(fs.readFileSync(p, 'utf8'));
        const keys = Object.keys(t);
        const empty = keys.filter(k => !t[k] || !String(t[k]).trim()).length;
        console.log(`${f.padEnd(20)} ${String(keys.length).padStart(5)} key  empty=${empty}`);
    } catch (e) {
        console.log(`${f.padEnd(20)} INVALID JSON: ${e.message}`);
    }
}
console.log(`--- ${files.length} files ---`);