// 配对码重启桥后不变（存在用户目录的文件里）；--new-code 换一个；文件坏了就重新生成
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';

const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gandi-mcp-code-')), 'pairing.json');
const start = (...extra) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/gandi-mcp.mjs', ...extra], {cwd: process.cwd(),
        env: {...process.env, GANDI_MCP_TEST_PORT: '0', GANDI_MCP_PAIRING_FILE: file}, stdio: ['pipe', 'ignore', 'pipe']});
    let output = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error(`MCP did not start: ${output}`)); }, 10000);
    child.stderr.on('data', chunk => {
        output += chunk.toString();
        const match = /pairing code: ([a-f0-9]{48})/.exec(output);
        if (match) {
            clearTimeout(timer);
            child.once('exit', code => code === 0 ? resolve(match[1]) : reject(new Error(`MCP exit ${code}: ${output}`)));
            child.stdin.end();
        }
    });
});
try {
    const first = await start();
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).code, first);
    assert.equal(await start(), first, 'restart keeps the code');
    const renewed = await start('--new-code');
    assert.notEqual(renewed, first, '--new-code changes it');
    assert.equal(await start(), renewed, 'and the new one is kept');
    fs.writeFileSync(file, '{broken');
    const fresh = await start();
    assert.match(fresh, /^[a-f0-9]{48}$/);
    assert.notEqual(fresh, renewed);
    console.log('MCP pairing code persists across restarts, --new-code rotates it, a broken file is replaced');
} finally {
    fs.rmSync(path.dirname(file), {recursive: true, force: true});
}
