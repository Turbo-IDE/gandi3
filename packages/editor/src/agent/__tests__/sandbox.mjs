// 沙箱（QuickJS）本身：能跑、能调宿主、拿不到宿主对象、死循环 / 爆内存 / 爆栈都会被停下
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.join(here, '../sandbox/runner.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {runScript, DEFAULT_LIMITS} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

const echo = async (method, args) => ({method, args});
const run = (source, options = {}) => runScript(source, options.input ?? null, options.host ?? echo,
    {...DEFAULT_LIMITS, ...options.limits});

// 1. 基本：main 收到 input，返回 JSON
{
    const r = await run('async function main({input}) { let s = 0; for (let i = 0; i < input.n; i++) s += i; return {s}; }',
        {input: {n: 100}});
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.deepEqual(r.value, {s: 4950});
}
// 2. 宿主调用：vfs / tools / net 都是宿主的 async 调用，结果回到脚本里；日志收集
{
    const seen = [];
    const host = async (method, args) => {
        seen.push(method);
        if (method === 'vfs.read') return {id: 'f1', content: 'hello', rev: 'r1'};
        if (method === 'tools.call') return {tool: args.name};
        if (method === 'net.request') throw Object.assign(new Error('denied'), {code: 'E_NET_DENIED'});
        return null;
    };
    const r = await run(`async function main({vfs, tools, net, log}) {
        const f = await vfs.read('/a.js');
        const t = await tools.call('get_blocks_help', {query: 'move'});
        let denied = null;
        try { await net.request({url: 'https://example.com'}); } catch (e) { denied = e.code; }
        log('read', f.content);
        return {content: f.content, tool: t.tool, denied};
    }`, {host});
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.deepEqual(r.value, {content: 'hello', tool: 'get_blocks_help', denied: 'E_NET_DENIED'});
    assert.deepEqual(seen, ['vfs.read', 'tools.call', 'net.request']);
    assert.deepEqual(r.logs, ['read hello']);
    assert.equal(r.calls.length, 3);
}
// 3. 拿不到宿主：没有 window / document / fetch / require / process / import
{
    const r = await run(`async function main() {
        return {
            window: typeof window, document: typeof document, fetch: typeof fetch, require: typeof require,
            process: typeof process, globalThisKeys: Object.keys(globalThis).filter(k => !k.startsWith('__')).sort(),
            ctor: (() => { try { return typeof (function(){}).constructor('return this')().fetch; } catch (e) { return 'threw'; } })()
        };
    }`);
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.equal(r.value.window, 'undefined');
    assert.equal(r.value.document, 'undefined');
    assert.equal(r.value.fetch, 'undefined');
    assert.equal(r.value.require, 'undefined');
    assert.equal(r.value.process, 'undefined');
    assert.equal(r.value.ctor, 'undefined');
    const imported = await run(`async function main() { return await import('node:fs'); }`);
    assert.equal(imported.ok, false);
}
// 4. 死循环：到点被打断
{
    const t0 = Date.now();
    const r = await run('async function main() { while (true) {} }', {limits: {timeMs: 500}});
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'E_TIMEOUT', JSON.stringify(r.error));
    assert.ok(Date.now() - t0 < 5000);
}
// 5. 一直等着不返回（等一个永远不落定的 promise）：到点结束
{
    const r = await run('async function main() { await new Promise(() => {}); }', {limits: {timeMs: 400}});
    assert.equal(r.error.code, 'E_TIMEOUT');
}
// 6. 爆内存、爆栈
{
    const memory = await run('async function main() { const a = []; while (true) a.push(new Array(100000).fill(1)); }',
        {limits: {memory: 16 * 1024 * 1024, timeMs: 10000}});
    assert.equal(memory.ok, false);
    assert.match(memory.error.code, /E_MEMORY|E_SCRIPT/);
    const stack = await run('async function main() { const f = n => f(n + 1) + 1; return f(0); }');
    assert.equal(stack.ok, false);
}
// 7. 宿主调用次数上限；返回值必须能序列化、不能太大
{
    const r = await run('async function main({vfs}) { for (let i = 0; i < 20; i++) await vfs.list(); return 1; }',
        {limits: {hostCalls: 5}});
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'E_LIMIT');
    const big = await run('async function main() { return "x".repeat(2000); }', {limits: {output: 100}});
    assert.equal(big.error.code, 'E_OUTPUT');
}
// 8. 没有 main、语法错、抛错都给出明确错误
{
    assert.equal((await run('const x = 1;')).error.code, 'E_SCRIPT');
    assert.equal((await run('async function main( {')).error.code, 'E_SCRIPT');
    const thrown = await run('async function main() { throw new Error("boom"); }');
    assert.equal(thrown.error.message, 'boom');
}
// 9. 两次运行互不相通
{
    await run('async function main() { globalThis.leak = 42; return 1; }');
    const r = await run('async function main() { return typeof globalThis.leak; }');
    assert.equal(r.value, 'undefined');
}
console.log('Sandbox: run, host calls, isolation, timeout, memory, stack, limits and errors passed');
process.exit(0);
