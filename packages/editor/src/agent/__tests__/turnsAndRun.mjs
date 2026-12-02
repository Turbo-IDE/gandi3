// 按轮撤销、变化推送、作品概要、逐帧运行 / 读状态 / 断言，接在真 VM 上
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const entry = path.join(here, '__entry_turns.ts');
fs.writeFileSync(entry, [
    `export {vmProjectSources, createVmResource} from '../vmProject';`,
    `export {VirtualFiles} from '../virtualFiles';`,
    `export {applyPatch} from '../applyPatch';`,
    `export {TurnLog} from '../turns';`,
    `export {projectOutline} from '../outline';`,
    `export {runProject, readState, evaluateAssertion, resolveKey} from '../runner';`,
    `export {installGandiAssetTypes} from '@/vm/gandiAssets';`
].join('\n'));
let mod;
try {
    const {outputFiles} = await build({entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', write: false,
        logLevel: 'silent', alias: {'@': path.resolve(root, 'src')},
        define: {'import.meta.env.VITE_GANDI_ASSET_HOST': '""'},
        plugins: [{name: 'browser-render-stub', setup(b) {
            b.onResolve({filter: /sound2\/audio\/render$/}, () => ({path: 'sound2-render', external: true}));
            // 调试工作台只在 run 带 probe 时才用（浏览器里），这里不打包它
            b.onResolve({filter: /^@\/debug\//}, args => ({path: args.path, external: true}));
        }}]});
    mod = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
} finally {
    fs.rmSync(entry, {force: true});
}
const {vmProjectSources, createVmResource, VirtualFiles, applyPatch, TurnLog, projectOutline, runProject, readState,
    evaluateAssertion, resolveKey, installGandiAssetTypes} = mod;
// runner 在浏览器里挂 window 的 error 监听
globalThis.window ??= {addEventListener() {}, removeEventListener() {}};

const require = createRequire(import.meta.url);
const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
const vm = makeVM();
vm.runtime.gandi.supportedAssetTypes = installGandiAssetTypes(vm.runtime.storage);
await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
const files = new VirtualFiles(() => vmProjectSources(vm), (p, c, commitGuard) => createVmResource(vm, p, c, undefined, undefined, {commitGuard}));
const turns = new TurnLog(files);
const sprite = vm.runtime.targets.find(t => !t.isStage && t.isOriginal);
const page = (await files.list()).find(f => f.kind === 'blocks' && f.id.startsWith(`blocks:${sprite.id}:`));
const pageOf = () => files.read(page.id);

// ---------- 变化推送：第一次只建基线；别人改了能看到哪几行 ----------
{
    const first = await turns.changesSince();
    assert.equal(first.baseline, true);
    assert.equal(first.changed.length, 0);
    // 「真人」改：直接动 VM（不经 VirtualFiles）
    const block = {id: 'human1', opcode: 'motion_movesteps', inputs: {STEPS: {name: 'STEPS', block: 'human1n', shadow: 'human1n'}},
        fields: {}, next: null, parent: null, shadow: false, topLevel: true, x: 500, y: 500};
    const num = {id: 'human1n', opcode: 'math_number', inputs: {}, fields: {NUM: {name: 'NUM', value: '77'}}, next: null,
        parent: 'human1', shadow: true, topLevel: false};
    sprite.blocks.createBlock(block);
    sprite.blocks.createBlock(num);
    const second = await turns.changesSince();
    assert.equal(second.baseline, false);
    const hit = second.changed.find(item => item.id === page.id);
    assert.ok(hit, JSON.stringify(second.changed.map(item => item.path)));
    assert.ok(hit.added.some(line => line.includes('motion.movesteps(77)')), JSON.stringify(hit));
    assert.equal((await turns.changesSince()).changed.length, 0, 'nothing new');
}

// ---------- 按轮撤销：积木 id 和被盖住的值原样回来；新建的文件删掉 ----------
{
    const beforePage = await pageOf();
    const beforeBlocks = JSON.stringify(Object.keys(sprite.blocks._blocks).sort());
    const turn = turns.begin('加跳跃');
    await applyPatch(files, ['*** Begin Patch', `*** Update File: ${page.path}`,
        '@at(0, 0)', 'when.keypressed("space", () => {', '    motion.changeyby(10);', '});',
        '*** Add File: /自动化/scripts/tmp.js', '+async function main() { return 1; }', '*** End Patch'].join('\n'));
    assert.ok(Object.values(sprite.blocks._blocks).some(b => b.opcode === 'motion_changeyby'));
    // AI 自己的写入不算「别人改的」
    assert.equal((await turns.changesSince()).changed.length, 0, 'own writes are not reported');
    const listed = turns.list();
    assert.equal(listed.at(-1).turnId, turn.id);
    assert.equal(listed.at(-1).files.length, 2);
    const undone = await turns.undo(turn.id);
    assert.deepEqual(undone.skipped, []);
    assert.equal(undone.restored.length, 1);
    assert.equal(undone.removed.length, 1);
    assert.equal(JSON.stringify(Object.keys(sprite.blocks._blocks).sort()), beforeBlocks, 'same block ids back');
    assert.equal((await pageOf()).content, beforePage.content);
    await assert.rejects(files.read('/自动化/scripts/tmp.js'), {code: 'E_NOT_FOUND'});
    await assert.rejects(turns.undo('turn-nope'), {code: 'E_TURN'});
}
// 别人在这一轮之后又改了同一个文件：不动它
{
    const turn = turns.begin('改速度');
    const current = await pageOf();
    await files.write(page.id, current.content.replace('motion.movesteps(77)', 'motion.movesteps(5)'), current.rev);
    sprite.blocks.getBlock('human1n') ?? null;
    const shadowId = Object.values(sprite.blocks._blocks).find(b => b.opcode === 'math_number' &&
        b.fields.NUM.value === '5')?.id;
    assert.ok(shadowId);
    sprite.blocks._blocks[shadowId].fields.NUM.value = '9'; // 真人又改
    const undone = await turns.undo(turn.id);
    assert.equal(undone.restored.length, 0);
    assert.equal(undone.skipped.length, 1);
    assert.match(undone.skipped[0].reason, /E_CONFLICT/);
}
// 这一轮新建的角色：撤销时删掉（以前跳过、报 cannot be deleted）；sprite.json 本身也能删，舞台的不能
{
    const scene = (await files.list()).find(f => f.kind === 'sprite' && f.id === `sprite:${sprite.id}`).path.split('/')[1];
    const turn = turns.begin('加敌人');
    const made = await files.write(`/${scene}/敌人/sprite.json`, JSON.stringify({name: '敌人', x: 50}), null);
    assert.ok(vm.runtime.getSpriteTargetByName('敌人'));
    const undone = await turns.undo(turn.id);
    assert.deepEqual(undone.skipped, []);
    assert.deepEqual(undone.removed, [made.path]);
    assert.equal(vm.runtime.getSpriteTargetByName('敌人'), undefined);
    const again = await files.write(`/${scene}/敌人2/sprite.json`, JSON.stringify({name: '敌人2'}), null);
    assert.equal(files.canRemove(again.id), true);
    await files.remove(again.id, again.rev);
    assert.equal(vm.runtime.getSpriteTargetByName('敌人2'), undefined);
    const stageFile = (await files.list()).find(f => f.kind === 'sprite' && f.path.includes('/stage/'));
    assert.equal(files.canRemove(stageFile.id), false);
}

// ---------- 作品概要 ----------
{
    const outline = projectOutline(vm, JSON.parse(fs.readFileSync(path.resolve(root, 'src/dsl/core-schema.json'), 'utf8')));
    const row = outline.targets.find(item => item.target === sprite.getName());
    assert.ok(row.scripts.length >= 1);
    assert.ok(row.scripts.some(script => /motion\.movesteps\(9\)/.test(script.summary)), JSON.stringify(row.scripts));
    assert.equal(typeof row.scripts[0].blocks, 'number');
}

// ---------- 逐帧运行、读状态、断言 ----------
{
    const current = await pageOf();
    await files.write(page.id, [
        'const 分数 = stage.variable("分数", 0);',
        '@at(0, 0)', 'when.flagclicked(() => {', '    data.set(分数, 0);', '    motion.gotoxy(0, 0);',
        // 测试 VM 没有渲染器，移动不会请求重画、循环不会每帧让一次；用 wait(0) 让它每帧走一圈
        '    control.repeat(10, () => {', '        motion.changexby(3);', '        data.change(分数, 1);', '        control.wait(0);', '    });', '});',
        '@at(0, 300)', 'when.keypressed("space", () => {', '    motion.changeyby(50);', '});'].join('\n'), current.rev);
    const result = await runProject(vm, {frames: 30, inputs: [{frame: 15, key: 'space'}],
        read: {variables: ['分数'], sprites: [sprite.getName()]}});
    assert.equal(result.state.variables['分数'], 10);
    assert.equal(result.state.sprites[sprite.getName()].x, 30);
    assert.equal(result.state.sprites[sprite.getName()].y, 50, 'space pressed on frame 15');
    const checks = ['分数 == 10', `${sprite.getName()}.x >= 30`, `${sprite.getName()}.visible == true`, '分数 > 99', 'nope == 1']
        .map(check => evaluateAssertion(vm, check));
    assert.deepEqual(checks.map(item => item.pass), [true, true, true, false, false]);
    assert.equal(checks[3].actual, 10);
    assert.match(checks[4].error, /No variable/);
    const all = readState(vm);
    assert.ok(all.variables && all.sprites);
    // 轨迹
    const traced = await runProject(vm, {frames: 12, sampleEvery: 4, read: {variables: ['分数']}});
    assert.deepEqual(traced.samples.map(sample => sample.variables['分数']), [1, 5, 9]);
    const reached = await runProject(vm, {frames: 30, until: ['分数 >= 4'], read: {variables: ['分数']}});
    assert.equal(reached.conditionMet, true);
    assert.equal(reached.stopReason, 'condition');
    assert.ok(reached.frames < 30);
    assert.equal(reached.state.variables['分数'], 4);
    const bounded = await runProject(vm, {frames: 3, until: ['分数 >= 100']});
    assert.equal(bounded.conditionMet, false);
    assert.equal(bounded.stopReason, 'frame_limit');
    assert.equal(bounded.frames, 3);
    // 失控：不 yield 的死循环在一帧里跑满，会被当成失控停下（编译后的 warp 死循环）
    const now = await pageOf();
    await files.write(page.id, ['@at(0, 0) @warp', 'define("spin", () => {', '    control.forever(() => { motion.turnright(1); });',
        '});', '@at(0, 300)', 'when.flagclicked(() => {', '    call["spin"]();', '});'].join('\n'), now.rev);
    await assert.rejects(runProject(vm, {frames: 5}), {code: 'E_RUNAWAY'});
    // 慢但不是脚本（渲染 / 素材在忙，刚装好的作品头几帧常见）：不算失控，照常跑完、记成慢帧
    const quiet = await pageOf();
    await files.write(page.id, ['@at(0, 0)', 'when.flagclicked(() => {', '    motion.movesteps(1);', '});'].join('\n'), quiet.rev);
    const busyWait = ms => { const end = performance.now() + ms; while (performance.now() < end) { /* 忙等：模拟纹理上传 */ } };
    // 在脚本之外（stepThreads 之后）拖慢这一帧，像渲染器在上传大纹理
    const step = vm.runtime._step;
    let heavy = 3;
    vm.runtime._step = function () { step.call(this); if (heavy-- > 0) busyWait(600); };
    const warming = await runProject(vm, {frames: 6});
    assert.equal(warming.frames, 6);
    assert.equal(warming.slowNonScriptFrames, 3);
    // 一直都这么慢（不是预热）：连续 20 帧后停下，报的是 E_SLOW_FRAMES 而不是「脚本卡死」
    vm.runtime._step = function () { step.call(this); busyWait(520); };
    await assert.rejects(runProject(vm, {frames: 40}), error => error.code === 'E_SLOW_FRAMES' &&
        /outside scripts/.test(error.message));
    vm.runtime._step = step;
    // setup：绿旗初始化之后摆状态（盖在初始化上），或在指定帧之前摆；名字写错开跑前就报
    const setupPage = await pageOf();
    await files.write(page.id, ['const 分数 = stage.variable("分数", 0);', 'const 背包 = stage.list("背包", []);',
        'const 开门 = broadcast("开门");',
        '@at(0, 0)', 'when.flagclicked(() => {', '    data.set(分数, 0);', '    motion.gotoxy(0, 0);', '});',
        '@at(0, 300)', 'when.broadcastreceived(开门, () => {', '    data.change(分数, 100);', '});'].join('\n'), setupPage.rev);
    const staged = await runProject(vm, {frames: 5, setup: [
        {variables: {分数: 50}, lists: {背包: ['钥匙', 3]}, sprites: {[sprite.getName()]: {x: 120, y: -40, costume: 2}}},
        {frame: 3, broadcast: '开门'}],
    read: {variables: ['分数'], lists: ['背包'], sprites: [sprite.getName()]}});
    assert.equal(staged.state.variables.分数, 150, JSON.stringify(staged));
    assert.deepEqual(staged.state.lists.背包, ['钥匙', 3]);
    assert.equal(staged.state.sprites[sprite.getName()].x, 120);
    assert.equal(staged.state.sprites[sprite.getName()].costumeNumber, 2);
    assert.ok(staged.setupApplied.includes('broadcast 开门'));
    await assert.rejects(runProject(vm, {frames: 2, setup: [{variables: {没有这个: 1}}]}),
        error => error.code === 'E_SETUP' && /没有这个/.test(error.message));
    // 按键名：Scratch 写法、浏览器写法、短写都认；写错的开跑前就报 E_KEY
    assert.equal(resolveKey('up arrow'), 'ArrowUp');
    assert.equal(resolveKey('Up Arrow'), 'ArrowUp');
    assert.equal(resolveKey('ArrowLeft'), 'ArrowLeft');
    assert.equal(resolveKey('left'), 'ArrowLeft');
    assert.equal(resolveKey('page_down'), 'PageDown');
    assert.equal(resolveKey('a'), 'a');
    assert.equal(resolveKey('uparrow'), 'ArrowUp');
    assert.equal(resolveKey('jump'), null);
    await assert.rejects(runProject(vm, {frames: 2, inputs: [{frame: 0, key: 'jump'}]}),
        error => error.code === 'E_KEY' && /jump/.test(error.message));
    // 同一帧按下又松开：项目看不到，报出来
    await assert.rejects(runProject(vm, {frames: 2, inputs: [{frame: 1, key: 'space', down: true},
        {frame: 1, key: 'space', down: false}]}), error => error.code === 'E_KEY' && /same frame/.test(error.message));
    // 「up arrow」真能让「当按下 ↑」触发
    const arrowPage = await pageOf();
    await files.write(page.id, ['@at(0, 0)', 'when.keypressed("up arrow", () => {', '    motion.changeyby(10);', '});'].join('\n'),
        arrowPage.rev);
    sprite.setXY(0, 0);
    const arrow = await runProject(vm, {frames: 4, greenFlag: false, inputs: [{frame: 1, key: 'up arrow'}],
        read: {sprites: [sprite.getName()]}});
    assert.equal(arrow.state.sprites[sprite.getName()].y, 10, JSON.stringify(arrow.state));
}
console.log('Turns (checkpoint, undo, conflict skip), change feed, outline, run/read_state/assert passed');
process.exit(0);
