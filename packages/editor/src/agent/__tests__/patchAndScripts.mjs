// apply_patch 和 run_sandbox_js 接在真 VM 的虚拟文件上：补丁格式、整批检查、原子提交与回滚、
// 脚本读写暂存、脚本里调工具、脚本失败不留部分写入、按版本号执行、联网的拦截和授权
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const entry = path.join(here, '__entry_patch.ts');
fs.writeFileSync(entry, [
    `export {vmProjectSources, createVmResource} from '../vmProject';`,
    `export {VirtualFiles} from '../virtualFiles';`,
    `export {applyPatch} from '../applyPatch';`,
    `export {parsePatch, applyHunks} from '../patch';`,
    `export {runSandboxScript} from '../sandbox/host';`,
    `export {blockedHost} from '../sandbox/network';`,
    `export {installGandiAssetTypes} from '@/vm/gandiAssets';`,
    `export {compileDsl} from '@/dsl';`
].join('\n'));
let mod;
try {
    const {outputFiles} = await build({entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false,
        logLevel: 'silent', alias: {'@': path.resolve(root, 'src')},
        define: {'import.meta.env.VITE_GANDI_ASSET_HOST': '""'},
        plugins: [{name: 'browser-render-stub', setup(b) {
            b.onResolve({filter: /sound2\/audio\/render$/}, () => ({path: 'sound2-render', external: true}));
        }}]});
    mod = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
} finally {
    fs.rmSync(entry, {force: true});
}
const {vmProjectSources, createVmResource, VirtualFiles, applyPatch, parsePatch, applyHunks, runSandboxScript,
    blockedHost, installGandiAssetTypes} = mod;
globalThis.location ??= {origin: 'http://127.0.0.1:5173'};

const require = createRequire(import.meta.url);
const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
const vm = makeVM();
vm.runtime.gandi.supportedAssetTypes = installGandiAssetTypes(vm.runtime.storage);
await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
const files = new VirtualFiles(() => vmProjectSources(vm), (p, c, commitGuard) => createVmResource(vm, p, c, undefined, undefined, {commitGuard}));
const page = (await files.list()).find(file => file.kind === 'blocks' && !file.path.includes('/stage/') &&
    !file.path.startsWith('/Stage'));
assert.ok(page, 'sprite blocks page');
const blocksOf = () => Object.values(vm.runtime.targets.find(t => !t.isStage && t.isOriginal).blocks._blocks);

// ---------- 补丁格式 ----------
{
    const ops = parsePatch(['*** Begin Patch', '*** Add File: /自动化/scripts/a.js', '+line1', '+line2',
        '*** Update File: /x.js', '@@ anchor', ' keep', '-old', '+new', '*** Delete File: /y.js', '*** End Patch'].join('\n'));
    assert.deepEqual(ops.map(op => op.op), ['add', 'update', 'delete']);
    assert.equal(ops[0].content, 'line1\nline2\n');
    assert.equal(ops[1].hunks[0].lines.length, 3);
    assert.throws(() => parsePatch('*** Add File: /a'), {code: 'E_PATCH'});
    assert.throws(() => parsePatch('*** Begin Patch\n*** Add File: /a\n+x'), {code: 'E_PATCH'});
    assert.equal(applyHunks('a\nb\nc\n', [{anchor: '', lines: [{kind: ' ', text: 'a'}, {kind: '-', text: 'b'},
        {kind: '+', text: 'B'}]}], 'f'), 'a\nB\nc\n');
    assert.throws(() => applyHunks('x\nx\n', [{anchor: '', lines: [{kind: '-', text: 'x'}]}], 'f'), /2 places/);
    assert.throws(() => applyHunks('a\n', [{anchor: '', lines: [{kind: '-', text: 'zzz'}]}], 'f'), /does not match/);
}

// ---------- apply_patch：整篇替换积木页 + 新建脚本，一起成功 ----------
{
    const before = await files.read(page.id);
    const result = await applyPatch(files, ['*** Begin Patch',
        `*** Update File: ${page.path}`,
        '@at(0, 0)', 'when.flagclicked(() => {', '    motion.movesteps(42);', '});',
        '*** Add File: /自动化/scripts/gen.js',
        '+async function main({input}) { return input; }',
        '*** End Patch'].join('\n'), {baseRevs: {[page.path]: before.rev}});
    assert.deepEqual(result.files.map(item => item.op).sort(), ['create', 'update']);
    assert.ok(blocksOf().some(b => b.opcode === 'motion_movesteps'));
    assert.match((await files.read('/自动化/scripts/gen.js')).content, /async function main/);
}
// ---------- apply_patch：片段替换 ----------
{
    const current = await files.read(page.id);
    await applyPatch(files, ['*** Begin Patch', `*** Update File: ${page.path}`, '@@', '-    motion.movesteps(42);',
        '+    motion.movesteps(7);', '*** End Patch'].join('\n'));
    assert.match((await files.read(page.id)).content, /movesteps\(7\)/);
    assert.notEqual((await files.read(page.id)).rev, current.rev);
}
// ---------- apply_patch：一个文件有错，整批不写 ----------
{
    const pageBefore = await files.read(page.id);
    await assert.rejects(applyPatch(files, ['*** Begin Patch',
        '*** Add File: /自动化/scripts/should_not_exist.js', '+async function main() {}',
        `*** Update File: ${page.path}`, 'when.flagclicked(() => { nonsense.block(); });',
        '*** End Patch'].join('\n')), {code: 'E_DSL'});
    assert.equal((await files.read(page.id)).content, pageBefore.content, 'blocks page untouched');
    await assert.rejects(files.read('/自动化/scripts/should_not_exist.js'), {code: 'E_NOT_FOUND'});
}
// 提交中后续创建失败：前面已写的积木页按原始快照还原，连 id 一起保留。
{
    const beforeBlocks = JSON.parse(JSON.stringify(blocksOf()));
    const beforeContent = (await files.read(page.id)).content;
    const failing = new VirtualFiles(() => vmProjectSources(vm), () => { throw new Error('injected create failure'); });
    await assert.rejects(applyPatch(failing, ['*** Begin Patch', `*** Update File: ${page.path}`,
        '@at(0, 0)', 'when.flagclicked(() => { looks.say("changed"); });',
        '*** Add File: /自动化/scripts/rollback_probe.js', '+async function main() {}', '*** End Patch'].join('\n')),
    error => {
        assert.match(error.message, /injected create failure/);
        assert.equal(error.code, 'E_COMMIT');
        assert.deepEqual(error.details.transaction.committed, [page.id]);
        assert.deepEqual(error.details.transaction.rollback, [{ref: page.id, ok: true}]);
        assert.equal(error.details.transaction.failedOperation.path, '/自动化/scripts/rollback_probe.js');
        assert.deepEqual(error.details.transaction.notAttempted, []);
        return true;
    });
    assert.deepEqual(blocksOf(), beforeBlocks, 'rollback preserves complete block records and ids');
    assert.equal((await files.read(page.id)).content, beforeContent);
}
// ---------- apply_patch：dryRun 不写；版本号过期报冲突 ----------
{
    const pageBefore = await files.read(page.id);
    const dry = await applyPatch(files, ['*** Begin Patch', `*** Update File: ${page.path}`,
        'when.flagclicked(() => { motion.movesteps(99); });', '*** End Patch'].join('\n'), {dryRun: true});
    assert.equal(dry.dryRun, true);
    assert.equal((await files.read(page.id)).content, pageBefore.content);
    await assert.rejects(applyPatch(files, ['*** Begin Patch', `*** Update File: ${page.path}`,
        'when.flagclicked(() => {});', '*** End Patch'].join('\n'), {baseRevs: {[page.path]: 'stale'}}), {code: 'E_CONFLICT'});
}
// ---------- apply_patch：只读文件不能改，脚本能改名、能删 ----------
{
    const order = (await files.list()).find(file => file.kind === 'order');
    await assert.rejects(applyPatch(files, `*** Begin Patch\n*** Update File: ${order.path}\n[]\n*** End Patch`),
        {code: 'E_READ_ONLY'});
    // 角色属性：改位置、造型编号；新建一个角色（带造型）
    const spriteFile = (await files.list()).find(file => file.kind === 'sprite' && !file.path.includes('/stage/'));
    const props = JSON.parse((await files.read(spriteFile.id)).content);
    await applyPatch(files, `*** Begin Patch\n*** Update File: ${spriteFile.path}\n${JSON.stringify({...props, x: 123, y: -45, currentCostume: 1})}\n*** End Patch`);
    const moved = vm.runtime.getTargetById(props.id);
    assert.deepEqual([moved.x, moved.y, moved.currentCostume], [123, -45, 1]);
    const sceneDir = spriteFile.path.split('/').slice(0, 2).join('/');
    const box = '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><rect width="16" height="16" fill="#0a0"/></svg>';
    await files.write(`${sceneDir}/Goomba/sprite.json`, JSON.stringify({x: 50, y: 10, costumes: [{name: 'walk1', svg: box}, {name: 'walk2', svg: box}]}), null);
    const goomba = vm.runtime.getSpriteTargetByName('Goomba');
    assert.ok(goomba);
    assert.deepEqual([goomba.x, goomba.y, goomba.getCostumes().map(c => c.name)], [50, 10, ['walk1', 'walk2']]);
    await assert.rejects(files.write(`${sceneDir}/Goomba/sprite.json`, '{}', null), {code: 'E_CREATE'});
    // 创建时直接写「分组//名字」：// 只许一次、两侧非空；其余的 / 和 \ 仍然拒绝
    for (const bad of ['a/b', '//x', 'x//', 'a//b//c', 'a///b', 'a//b/c', 'a\\b', ' // x'])
        await assert.rejects(files.write(`${sceneDir}/Bad/sprite.json`, JSON.stringify({name: bad}), null), {code: 'E_CREATE'}, bad);
    const grouped = await files.write(`${sceneDir}/Bat/sprite.json`, JSON.stringify({name: '敌人//Bat'}), null);
    assert.ok(vm.runtime.getSpriteTargetByName('敌人//Bat'));
    // 目录段把 / 编码成 %2F：这个角色的路径不会被 // 切开，按路径能读回、按它的 main.js 能找到
    assert.match(grouped.path, /\/敌人%2F%2FBat~[^/]+\/sprite\.json$/);
    assert.equal(JSON.parse((await files.read(grouped.path)).content).name, '敌人//Bat');
    const batDirectory = grouped.path.slice(0, -'sprite.json'.length);
    assert.ok((await files.list(batDirectory)).some(file => file.path.startsWith(`${batDirectory}main`)));
    // 整份的 engine.json 已经拆成装配文件（rigFiles.ts，要编辑器的 objects，在浏览器里验）：这里不再列
    assert.ok(!(await files.list()).some(file => file.path.endsWith('/engine.json')));
    await applyPatch(files, '*** Begin Patch\n*** Update File: /自动化/scripts/gen.js\n*** Move to: /自动化/scripts/gen2.js\n*** End Patch');
    await assert.rejects(files.read('/自动化/scripts/gen.js'), {code: 'E_NOT_FOUND'});
    assert.match((await files.read('/自动化/scripts/gen2.js')).content, /async function main/);
}

// ---------- run_sandbox_js ----------
const noNet = async () => false;
const tools = async (name, args) => {
    if (name === 'check') return files.check(args.ref, args.content);
    if (name === 'get_blocks_help') return [{opcode: 'motion_movesteps', example: 'motion.movesteps(10);'}];
    if (name === 'list_files') return files.list(args.prefix ?? '');
    throw Object.assign(new Error(`no tool ${name}`), {code: 'E_TOOL'});
};
const script = async (name, source) => {
    const ref = `/自动化/scripts/${name}.js`;
    const existing = await files.read(ref).catch(() => null);
    await files.write(ref, source, existing ? existing.rev : null);
    return files.read(ref);
};
// 读 → 生成 → 检查 → 写，写完读回来看得到暂存；成功后一起提交
{
    const s = await script('grow', `async function main({vfs, tools, input, log}) {
        const page = await vfs.read(input.page);
        const lines = ['@at(0, 0)', 'when.flagclicked(() => {'];
        for (let i = 1; i <= input.count; i++) lines.push('    motion.movesteps(' + i * 10 + ');');
        lines.push('});');
        const next = lines.join('\\n') + '\\n';
        const checked = await tools.call('check', {ref: page.id, content: next});
        if (!checked.valid) return {diagnostics: checked.diagnostics};
        await vfs.write(page.id, next, {baseRev: page.rev});
        const again = await vfs.read(page.id);
        await vfs.write('/自动化/scripts/made_by_script.js', 'async function main() { return 1; }', {baseRev: null});
        log('steps', input.count);
        return {sameAsStaged: again.content === next, help: (await tools.call('get_blocks_help', {query: 'move'}))[0].opcode};
    }`);
    const r = await runSandboxScript(files, tools, noNet, {path: s.path, expectedRev: s.rev, input: {page: page.id, count: 5}});
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.deepEqual(r.value, {sameAsStaged: true, help: 'motion_movesteps'});
    assert.equal(blocksOf().filter(b => b.opcode === 'motion_movesteps').length, 5);
    assert.match((await files.read('/自动化/scripts/made_by_script.js')).content, /return 1/);
    assert.deepEqual(r.logs, ['steps 5']);
    assert.equal(r.changes.files.length, 2);
}
// 脚本中途抛错：前面暂存的写入一处都不留
{
    const before = await files.read(page.id);
    const s = await script('fail', `async function main({vfs}) {
        const page = await vfs.read(${JSON.stringify(page.id)});
        await vfs.write(page.id, 'when.flagclicked(() => { motion.movesteps(1); });', {baseRev: page.rev});
        await vfs.write('/自动化/scripts/orphan.js', 'x', {baseRev: null});
        throw new Error('changed my mind');
    }`);
    const r = await runSandboxScript(files, tools, noNet, {path: s.path, expectedRev: s.rev});
    assert.equal(r.ok, false);
    assert.equal(r.error.message, 'changed my mind');
    assert.equal((await files.read(page.id)).content, before.content);
    await assert.rejects(files.read('/自动化/scripts/orphan.js'), {code: 'E_NOT_FOUND'});
}
// 写了编不过的 DSL：提交前检查不过，不写
{
    const before = await files.read(page.id);
    const s = await script('bad', `async function main({vfs}) {
        const page = await vfs.read(${JSON.stringify(page.id)});
        await vfs.write(page.id, 'when.flagclicked(() => { not.a.block(); });', {baseRev: page.rev});
        return 'wrote';
    }`);
    const r = await runSandboxScript(files, tools, noNet, {path: s.path, expectedRev: s.rev});
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'E_DSL');
    assert.equal((await files.read(page.id)).content, before.content);
}
// 脚本里用 apply_patch；dryRun 只报改动不写
{
    const before = await files.read(page.id);
    const s = await script('patcher', `async function main({tools}) {
        return tools.call('apply_patch', {patch: ['*** Begin Patch', '*** Update File: ${page.path}',
            'when.flagclicked(() => { looks.say("hi"); });', '*** End Patch'].join('\\n')});
    }`);
    const dry = await runSandboxScript(files, tools, noNet, {path: s.path, expectedRev: s.rev, dryRun: true});
    assert.equal(dry.ok, true, JSON.stringify(dry.error));
    assert.equal(dry.changes.dryRun, true);
    assert.equal((await files.read(page.id)).content, before.content);
    const real = await runSandboxScript(files, tools, noNet, {path: s.path, expectedRev: s.rev});
    assert.equal(real.ok, true, JSON.stringify(real.error));
    assert.ok(blocksOf().some(b => b.opcode === 'looks_say'));
}
// 脚本里调运行工具：先把暂存的写入提交（跑的是改过的作品）；dryRun 里不许
{
    const seen = [];
    const runtimeTools = async (name, args) => {
        // 运行工具被调到的那一刻，作品里应该已经有暂存的那段脚本了
        seen.push({name, hasSay: blocksOf().some(b => b.opcode === 'looks_say' && JSON.stringify(b).length > 0 &&
            Object.values(b.inputs ?? {}).length > 0), args});
        if (name === 'view') return {image: 'data:image/png;base64,' + 'A'.repeat(400), width: 10, height: 10, describes: {}};
        return {ok: name};
    };
    const s = await script('runner', `async function main({vfs, tools}) {
        const page = await vfs.read(${JSON.stringify(page.id)});
        await vfs.write(page.id, '@at(0, 0)\\nwhen.flagclicked(() => { looks.say("run me"); });', {baseRev: page.rev});
        const ran = await tools.call('run', {frames: 3});
        const shot = await tools.call('view', {});
        await vfs.write('/自动化/scripts/after_run.js', 'async function main() { return 2; }', {baseRev: null});
        return {ran, shot};
    }`);
    const r = await runSandboxScript(files, tools, noNet, {path: s.path, expectedRev: s.rev}, undefined, runtimeTools);
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.deepEqual(seen.map(item => item.name), ['run', 'view']);
    assert.ok(JSON.stringify(blocksOf().find(b => b.opcode === 'looks_say')) !== undefined);
    assert.equal(r.committedBeforeRun.length, 1, 'staged page committed before run');
    assert.equal(r.committedBeforeRun[0].files[0].op, 'update');
    assert.deepEqual(r.value.shot, {width: 10, height: 10, describes: {}, imageBytes: 300}, 'no image data inside scripts');
    assert.equal(r.changes.files.length, 1, 'writes after run commit at the end');
    const dry = await runSandboxScript(files, tools, noNet, {path: s.path, expectedRev: s.rev, dryRun: true}, undefined, runtimeTools);
    assert.equal(dry.ok, false);
    assert.equal(dry.error.code, 'E_DRY_RUN');
}
// 没有暂存写入也不能在 dryRun 跑作品；中途提交后出错必须报告已经生效的批次。
{
    let calls = 0;
    const runtime = async () => { calls++; return {}; };
    const dryScript = await script('dry_runtime_only', 'async function main({tools}) { await tools.call("run", {frames: 1}); }');
    const dry = await runSandboxScript(files, tools, noNet,
        {path: dryScript.path, expectedRev: dryScript.rev, dryRun: true}, undefined, runtime);
    assert.equal(dry.ok, false);
    assert.equal(dry.error.code, 'E_DRY_RUN');
    assert.equal(calls, 0);
    const failing = await script('commit_then_fail', `async function main({vfs, tools}) {
        await vfs.write('/自动化/scripts/early_commit.js', 'async function main() { return 3; }', {baseRev: null});
        await tools.call('read_state', {});
        throw new Error('failure after commit');
    }`);
    const result = await runSandboxScript(files, tools, noNet,
        {path: failing.path, expectedRev: failing.rev}, undefined, runtime);
    assert.equal(result.ok, false);
    assert.equal(result.committedBeforeRun.length, 1);
    assert.equal(calls, 1);
    assert.match((await files.read('/自动化/scripts/early_commit.js')).content, /return 3/);
}
// 只跑刚读过的版本；脚本目录以外的文件不能跑；不开放的工具调不到
{
    const s = await script('ver', 'async function main() { return 1; }');
    await assert.rejects(runSandboxScript(files, tools, noNet, {path: s.path, expectedRev: 'old'}), {code: 'E_CONFLICT'});
    await assert.rejects(runSandboxScript(files, tools, noNet, {path: page.path, expectedRev: page.rev}), {code: 'E_PERM'});
    const t = await script('tool', `async function main({tools}) { try { await tools.call('run_sandbox_js', {}); } catch (e) { return e.code; } }`);
    assert.equal((await runSandboxScript(files, tools, noNet, {path: t.path, expectedRev: t.rev})).value, 'E_TOOL');
}
// 联网：内网、非 https、带凭据的地址直接拒；公开地址要用户点允许，拒绝就报 E_NET_DENIED
{
    for (const host of ['localhost', '127.0.0.1', '10.1.2.3', '192.168.1.1', '169.254.169.254', '[::1]', 'intranet',
        '2130706433', 'printer.local', 'fd00::1']) assert.ok(blockedHost(host), `${host} should be blocked`);
    for (const host of ['example.com', '8.8.8.8', 'api.github.com']) assert.equal(blockedHost(host), null, host);
    const asked = [];
    const s = await script('net', `async function main({net}) {
        const out = {};
        for (const url of ['http://example.com/', 'https://127.0.0.1/', 'https://user:pw@example.com/', 'https://example.com/a']) {
            try { await net.request({url}); out[url] = 'ok'; } catch (e) { out[url] = e.code; }
        }
        return out;
    }`);
    const r = await runSandboxScript(files, tools, async request => { asked.push(request.host); return false; },
        {path: s.path, expectedRev: s.rev});
    assert.equal(r.ok, true, JSON.stringify(r.error));
    assert.deepEqual(r.value, {'http://example.com/': 'E_NET_DENIED', 'https://127.0.0.1/': 'E_NET_DENIED',
        'https://user:pw@example.com/': 'E_NET_DENIED', 'https://example.com/a': 'E_NET_DENIED'});
    assert.deepEqual(asked, ['example.com'], 'only the public https request reaches the user');
}
console.log('apply_patch and run_sandbox_js on real VM files: format, atomic commit, rollback, staging, tools, versions and network gate passed');
process.exit(0);
