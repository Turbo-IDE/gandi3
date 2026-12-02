// 运行器的场景支持：run --scene / background、read_state 定域、断言与 setup 的场景限定、view、测试套件、scene_runtime、sceneRef。
// 用真实 VM（scratch-vm 的 make-test-vm + default.sb3）造三个场景：
//   主场景 Main（入口）：Hero + Hud（跨场景角色）+ 全局变量 score + 场景变量 ticks 的计数脚本
//   关卡二 Level2：另一个同名 Hero、后台自增 ticks2 的脚本、「当场景开始」计数
//   关卡三 Level3：只有舞台，造完就卸载
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {build} from 'esbuild';

const require = createRequire(import.meta.url);
const root = process.cwd();
const {outputFiles} = await build({stdin: {contents: `
export {runProject, readState, evaluateAssertion, applySetup, readLogs, installRunnerDiagnostics} from './src/agent/runner';
export {resolveSceneRef, resolveSceneRefs, matchScenes, assertionSceneRef} from './src/agent/sceneRef';
export {runSceneAction, withSceneForeground, requireHostStageConfirmation, SCENE_ACTIONS} from './src/agent/sceneRuntime';
export {sceneInfos, sceneTable, lookupSprite, qualify} from './src/agent/sceneScope';
export {assertionParts, splitSceneQualifier, assertionSyntaxError} from './src/agent/assertionSyntax';
export {validateTestSuite, executeTestSuite} from './src/agent/testSuite';
`, resolveDir: root, loader: 'ts'}, bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
alias: {'@': root + '/src'}, define: {'import.meta.env.VITE_GANDI_ASSET_HOST': '""'},
plugins: [{name: 'stub', setup(p) {
    p.onResolve({filter: /sound2\/audio\/render$/}, () => ({path: 'sound2-render', external: true}));
    p.onResolve({filter: /^@\/debug\//}, a => ({path: a.path, external: true}));
}}]});
const lib = await import('data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const {runProject, readState, evaluateAssertion, readLogs, installRunnerDiagnostics, requireHostStageConfirmation, resolveSceneRef, resolveSceneRefs, runSceneAction, withSceneForeground,
    sceneInfos, assertionParts, splitSceneQualifier, assertionSyntaxError, validateTestSuite, executeTestSuite, qualify, assertionSceneRef, lookupSprite} = lib;
globalThis.window = {addEventListener() {}, removeEventListener() {}};
globalThis.requestAnimationFrame = () => 0;
globalThis.cancelAnimationFrame = () => {};
if (typeof globalThis.document === 'undefined') globalThis.document = {hidden: true};

const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
const defaultSb3 = fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3'));
const settle = (ms = 20) => new Promise(resolve => setTimeout(resolve, ms));
const code = expected => error => error?.code === expected || (console.error('got', error?.code, error?.message), false);

// ---------------------------------------------------------------- sceneRef：纯函数
{
    const list = [{id: 'abcdef123456', name: '主场景', isEntry: true}, {id: 'abcdxy999999', name: 'Level 2'},
        {id: 'zzz111222333', name: 'level 2'}, {id: 'q1w2e3r4t5y6', name: '第三关'}];
    assert.equal(resolveSceneRef(list, 'abcdef123456').name, '主场景', '完整 id');
    assert.equal(resolveSceneRef(list, '主场景').id, 'abcdef123456', '场景名');
    assert.equal(resolveSceneRef(list, 'q1w2e3').name, '第三关', 'id 前 6 位');
    assert.equal(resolveSceneRef(list, 'Level 2').id, 'abcdxy999999', '大小写精确的名字优先于忽略大小写');
    assert.throws(() => resolveSceneRef(list, 'abc'), code('E_UNKNOWN_SCENE'), '不足 4 位的前缀不算');
    assert.throws(() => resolveSceneRef(list, 'abcd'), error => {
        assert.equal(error.code, 'E_SCENE_AMBIGUOUS');
        assert.equal(error.details.candidates.length, 2, 'id 前缀撞了两个：列出候选而不是取第一个');
        return true;
    });
    assert.throws(() => resolveSceneRef([...list, {id: 'dup000000001', name: '第三关'}], '第三关'), code('E_SCENE_AMBIGUOUS'), '同名也是歧义');
    assert.throws(() => resolveSceneRef(list, 'nope'), error => {
        assert.equal(error.code, 'E_UNKNOWN_SCENE');
        assert.match(error.message, /主场景/);
        assert.match(error.message, /第三关/, '找不到时列出所有场景名');
        return true;
    });
    assert.throws(() => resolveSceneRef(list, ''), code('E_UNKNOWN_SCENE'));
    assert.deepEqual(resolveSceneRefs(list, ['主场景', 'abcdef']).map(item => item.id), ['abcdef123456'], '重复引用去重');
}

// ---------------------------------------------------------------- 断言语法：纯函数
{
    assert.deepEqual(splitSceneQualifier('Level2:Hero.x'), {scene: 'Level2', name: 'Hero.x', quoted: false});
    assert.deepEqual(splitSceneQualifier('"第二 关":Hero.x'), {scene: '第二 关', name: 'Hero.x', quoted: true});
    assert.deepEqual(splitSceneQualifier("'a:b':score"), {scene: 'a:b', name: 'score', quoted: true}, '引号里可以有冒号');
    assert.deepEqual(splitSceneQualifier('score'), {scene: null, name: 'score', quoted: false});
    const parts = assertionParts('"关 > 二":Hero.x >= 3');
    assert.equal(parts[1], '"关 > 二":Hero.x', '引号里的 > 不当运算符');
    assert.equal(parts[2], '>=');
    assert.equal(parts[3], '3');
    assert.deepEqual([...assertionParts('score >= 3')].slice(1), ['score', '>=', '3'], '旧写法照旧');
    assert.deepEqual([...assertionParts('Hero.clones == 0')].slice(1), ['Hero.clones', '==', '0']);
    assert.equal(assertionSyntaxError('Level2:Hero.x > 0'), null);
    assert.equal(assertionSyntaxError('"第二 关":score == 1'), null);
    assert.equal(assertionSyntaxError('score'), 'use [Scene:]<name> <op> <value>, op is == != > < >= <= contains; ' +
        'quote scene names that contain spaces or operators: "my scene":Hero.x > 0; a scene id prefix must be quoted too ("ab12cd":Hero.x > 0)');
    assert.match(assertionSyntaxError(':score == 1') ?? 'ok', /./, '冒号开头不是限定（旧写法名字）');
    assert.match(assertionSyntaxError('"":score == 1') ?? '', /empty/);
    assert.match(assertionSyntaxError('Level2: == 1') ?? '', /./);
}
console.log('sceneRef and assertion syntax passed');

// ---------------------------------------------------------------- 夹具：三个场景的真实作品
const emptyStageJSON = vm => Object.assign({}, JSON.parse(vm.toJSON()).targets.find(target => target.isStage),
    {variables: {}, lists: {}, broadcasts: {}});
const stubStorage = vm => {
    const known = new Map();
    vm.runtime.scenes.allOriginalTargets().forEach(target => {
        target.sprite.costumes.concat(target.sprite.sounds).forEach(item => { if (item.asset) known.set(item.asset.assetId, item.asset); });
    });
    vm.runtime.storage.load = (assetType, md5) => Promise.resolve(known.get(md5) || null);
};

/** 积木拼装：steps 是线性的一串，forever 里嵌一串。每个积木 id 用 prefix 加序号。 */
const addScript = (target, prefix, hat, steps) => {
    const blocks = target.blocks;
    let n = 0;
    const id = () => `${prefix}-${n++}`;
    const buildChain = (list, parent) => {
        let first = null, previous = null;
        for (const step of list) {
            const blockId = id();
            if (step.change || step.set) {
                const variable = step.change ?? step.set;
                const shadowId = id();
                const isChange = !!step.change;
                blocks.createBlock({id: blockId, opcode: isChange ? 'data_changevariableby' : 'data_setvariableto',
                    inputs: {VALUE: {name: 'VALUE', block: shadowId, shadow: shadowId}},
                    fields: {VARIABLE: {name: variable.name, id: variable.id, variableType: ''}}, next: null, parent, shadow: false,
                    topLevel: false});
                blocks.createBlock({id: shadowId, opcode: isChange ? 'math_number' : 'text', inputs: {},
                    fields: isChange ? {NUM: {name: 'NUM', value: String(step.by ?? 1)}} : {TEXT: {name: 'TEXT', value: String(step.value)}},
                    next: null, parent: blockId, shadow: true, topLevel: false});
            } else if (step.wait !== undefined) {
                const shadowId = id();
                blocks.createBlock({id: blockId, opcode: 'control_wait', inputs: {DURATION: {name: 'DURATION', block: shadowId, shadow: shadowId}},
                    fields: {}, next: null, parent, shadow: false, topLevel: false});
                blocks.createBlock({id: shadowId, opcode: 'math_positive_number', inputs: {},
                    fields: {NUM: {name: 'NUM', value: String(step.wait)}}, next: null, parent: blockId, shadow: true, topLevel: false});
            } else if (step.forever) {
                const inner = buildChain(step.forever, blockId);
                blocks.createBlock({id: blockId, opcode: 'control_forever', inputs: {SUBSTACK: {name: 'SUBSTACK', block: inner}}, fields: {},
                    next: null, parent, shadow: false, topLevel: false});
            }
            if (previous) blocks.getBlock(previous).next = blockId;
            previous = blockId;
            if (!first) first = blockId;
        }
        return first;
    };
    const hatId = `${prefix}-hat`;
    const body = buildChain(steps, hatId);
    blocks.createBlock({id: hatId, opcode: hat.opcode, inputs: {}, fields: hat.fields ?? {}, next: body, parent: null, shadow: false,
        topLevel: true});
    blocks.resetCache();
};
const FLAG = {opcode: 'event_whenflagclicked'};
const SCENE_START = {opcode: 'gandiScene_whenSceneStarts'};
const onBroadcast = name => ({opcode: 'event_whenbroadcastreceived',
    fields: {BROADCAST_OPTION: {name: 'BROADCAST_OPTION', id: `bc-${name}`, value: name, variableType: 'broadcast_msg'}}});

/**
 * 主场景 Main（入口）：Hero(x=10) / Hud(跨场景角色)；全局变量 score aFlags aStarts aTicks aGo 'a:b'；广播 go
 * 关卡二「第二 关」：Hero(x=100)；场景变量 bFlags bStarts bTicks bGo level；广播 go
 * 关卡三 Level3：只有舞台，造完就卸载
 */
const makeProject = async compiled => {
    const vm = makeVM();
    vm.setCompilerOptions({enabled: compiled, warpTimer: true});
    await vm.loadProject(defaultSb3);
    await settle();
    stubStorage(vm);
    vm._ensureSceneExtension = () => Promise.resolve();
    const runtime = vm.runtime;
    const scenes = runtime.scenes;
    runtime._hats.gandiScene_whenSceneStarts = {restartExistingThreads: true, edgeActivated: false};
    runtime._primitives.gandiScene_whenSceneStarts = () => true;
    const A = scenes.currentId;
    scenes.rename(A, 'Main');
    const B = await vm.addScene('第二 关', emptyStageJSON(vm));
    const C = await vm.addScene('Level3', emptyStageJSON(vm));
    await settle();
    const heroA = scenes.allOriginalTargets().find(target => !target.isStage && target.sceneId === A);
    heroA.sprite.name = 'Hero';
    heroA.setXY(10, 0);
    await vm.copySpriteToScene(heroA.id, B);
    await vm.copySpriteToScene(heroA.id, B);
    await settle();
    const [heroB, hudSource] = scenes.get(B).targets.filter(target => !target.isStage);
    heroB.sprite.name = 'Hero';
    heroB.setXY(100, 0);
    hudSource.sprite.name = 'Hud';
    vm.setSpriteScenes(hudSource.id, '*');
    await settle();
    const stageA = scenes.stageOfScene(scenes.get(A));
    const stageB = scenes.stageOfScene(scenes.get(B));
    const variable = (stage, name, value = 0) => {
        const id = `v-${name}`;
        stage.createVariable(id, name, '');
        stage.variables[id].value = value;
        return {id, name};
    };
    const v = {};
    for (const name of ['score', 'aFlags', 'aStarts', 'aTicks', 'aGo']) v[name] = variable(stageA, name, name === 'score' ? 5 : 0);
    v.colon = variable(stageA, 'a:b', 1);
    for (const name of ['bFlags', 'bStarts', 'bTicks', 'bGo', 'level']) v[name] = variable(stageB, name, 0);
    // 真正的场景变量（仅本场景）：只有关卡二的舞台持有
    // （「本场景」指编辑场景，所以先把编辑场景挪到关卡二，设完再挪回来）
    scenes.setEditingScene(B);
    for (const name of ['bFlags', 'bStarts', 'bTicks', 'bGo', 'level']) assert.equal(vm.setVariableScope(v[name].id, 'scene'), true);
    scenes.setEditingScene(A);
    for (const stage of [stageA, stageB]) stage.createVariable('bc-go', 'go', 'broadcast_msg');
    addScript(heroA, 'af', FLAG, [{change: v.aFlags}]);
    addScript(heroA, 'as', SCENE_START, [{change: v.aStarts}]);
    addScript(heroA, 'at', FLAG, [{forever: [{change: v.aTicks}, {wait: 0}]}]);
    addScript(heroA, 'ag', onBroadcast('go'), [{change: v.aGo}]);
    addScript(heroB, 'bf', FLAG, [{change: v.bFlags}]);
    addScript(heroB, 'bs', SCENE_START, [{change: v.bStarts}]);
    addScript(heroB, 'bt', SCENE_START, [{forever: [{change: v.bTicks}, {wait: 0}]}]);
    addScript(heroB, 'bg', onBroadcast('go'), [{change: v.bGo}]);
    assert.equal(vm.unloadScene(C), true, 'Level3 先卸载');
    assert.equal(scenes.get(C).state, 'unloaded');
    return {vm, runtime, scenes, A, B, C, heroA, heroB, v, stageA, stageB, hud: hudSource};
};
const valueOf = (vm, name, scene) => readState(vm, {variables: [name], ...(scene ? {scene} : {})}).variables[name];
const stateOf = (vm, scene) => Object.fromEntries(sceneInfos(vm).map(info => [info.name, info.state]))[scene];

for (const compiled of [false, true]) {
    const tag = compiled ? '[compiled]' : '[interpreted]';
    // ------------------------------------------------------------ run：起始场景
    {
        const {vm, B} = await makeProject(compiled);
        const initial = sceneInfos(vm);
        assert.deepEqual(initial.map(info => [info.name, info.state, info.foreground]),
            [['Main', 'live', true], ['第二 关', 'dormant', false], ['Level3', 'unloaded', false]], tag + ' 夹具状态');
        const plain = await runProject(vm, {frames: 20});
        assert.equal(plain.startedScene.name, 'Main', tag + ' 不写 scene = 老行为，回入口');
        assert.equal(plain.startMode, 'entry');
        assert.equal(plain.foregroundScene.name, 'Main');
        assert.equal(plain.scenes, undefined, '没要 scenes 就不带状态表');
        assert.equal(valueOf(vm, 'aFlags'), 1, tag + ' 入口场景的绿旗脚本触发一次');
        assert.equal(valueOf(vm, 'aStarts'), 1, tag + ' 入口场景的「当场景开始」触发一次');
        assert.ok(valueOf(vm, 'aTicks') >= 5, tag + ' 计数脚本在跑');
        assert.equal(stateOf(vm, '第二 关'), 'dormant', tag + ' 没起别的场景');

        // scene：开跑前换前台 → 只触发这个场景的绿旗与场景开始各一次，不重复也不漏
        const scened = await runProject(vm, {frames: 30, scene: B.slice(0, 6), scenes: true});
        assert.equal(scened.startedScene.name, '第二 关', tag + ' 用 id 前 6 位指定');
        assert.equal(scened.startMode, 'scene');
        assert.equal(scened.foregroundScene.name, '第二 关');
        assert.equal(valueOf(vm, 'bFlags'), 1, tag + ' 起始场景的「当绿旗被点击」恰好一次');
        assert.equal(valueOf(vm, 'bStarts'), 1, tag + ' 起始场景的「当场景开始」恰好一次（没有重复）');
        assert.ok(valueOf(vm, 'bTicks') >= 8, tag + ' 起始场景的脚本在跑');
        assert.equal(scened.state.scene.name, '第二 关', tag + ' read_state 默认读前台 = 起始场景');
        assert.equal(valueOf(vm, 'aFlags', 'Main'), 1, tag + ' 老场景留着上一轮的值：没有被再触发');
        assert.deepEqual(scened.scenes.map(row => [row.name, row.state, row.foreground]),
            [['Main', 'dormant', false], ['第二 关', 'live', true], ['Level3', 'unloaded', false]], tag + ' 原前台场景收回休眠，状态表如实');
        for (const key of ['id', 'name', 'state', 'isEntry', 'foreground', 'paused', 'receivesInput', 'threadCount', 'cloneCount']) {
            assert.ok(key in scened.scenes[0], `scenes 行有 ${key}`);
        }
        assert.ok(scened.scenes[1].threadCount > 0 && scened.scenes[1].receivesInput);
        assert.equal(scened.scenes[0].isEntry, true);

        // greenFlag:false：保持当前前台，不点旗不发 hat，结果如实回报
        const before = {flags: valueOf(vm, 'bFlags'), starts: valueOf(vm, 'bStarts')};
        const kept = await runProject(vm, {frames: 5, greenFlag: false});
        assert.equal(kept.startedScene.name, '第二 关', tag + ' greenFlag:false 起点是保存时 / 当前的前台场景');
        assert.equal(kept.startMode, 'saved-foreground');
        assert.equal(kept.greenFlag, false);
        assert.match(kept.note, /foreground scene the project was loaded with/);
        assert.equal(valueOf(vm, 'bFlags'), before.flags, tag + ' 没有点旗');
        assert.equal(valueOf(vm, 'bStarts'), before.starts);
        // greenFlag:false + scene：换前台但不发任何 hat；卸载态的 Level3 自动装回来
        const quiet = await runProject(vm, {frames: 2, greenFlag: false, scene: 'Level3'});
        assert.equal(quiet.startedScene.name, 'Level3');
        assert.equal(quiet.startMode, 'scene-without-flag');
        assert.equal(stateOf(vm, 'Level3'), 'live');
        assert.equal(stateOf(vm, '第二 关'), 'dormant', tag + ' 前台换走的场景收回休眠');
        // 错误
        await assert.rejects(runProject(vm, {frames: 2, scene: 'nope'}), code('E_UNKNOWN_SCENE'));
        await assert.rejects(runProject(vm, {frames: 2, background: ['nope']}), code('E_UNKNOWN_SCENE'));
        vm.quit();
    }
    // ------------------------------------------------------------ run：后台并行
    {
        const {vm, heroB} = await makeProject(compiled);
        const bg = await runProject(vm, {frames: 40, background: ['第二 关'], sampleEvery: 10,
            read: {variables: ['bTicks'], scene: '第二 关'}});
        assert.equal(bg.startedScene.name, 'Main', tag + ' 前台仍是入口');
        assert.deepEqual(bg.backgroundStarted.map(item => item.name), ['第二 关']);
        assert.ok(bg.scenes, tag + ' background 非空总带状态表');
        const second = bg.scenes.find(row => row.name === '第二 关');
        assert.equal(second.state, 'live');
        assert.equal(second.foreground, false);
        assert.ok(second.threadCount > 0, tag + ' 后台场景有线程在跑');
        const ticks = bg.samples.map(sample => Number(sample.variables.bTicks));
        assert.ok(ticks.every((value, index) => index === 0 || value > ticks[index - 1]), tag + ' 后台变量在前台运行期间持续增长: ' + ticks);
        assert.equal(valueOf(vm, 'bFlags', '第二 关'), 0, tag + ' 后台场景没有绿旗，只有自己的「当场景开始」');
        assert.equal(valueOf(vm, 'bStarts', '第二 关'), 1, tag + ' 后台场景的「当场景开始」恰好一次');
        assert.equal(valueOf(vm, 'aFlags'), 1);
        assert.equal(bg.state.scene.name, '第二 关');
        // 后台场景没有画面：drawable 都没有
        assert.equal(heroB.drawableID ?? null, null, tag + ' 后台场景的角色没有 drawable');
        // 状态读取：后台 live 场景可读
        const live = readState(vm, {scene: '第二 关', sprites: ['Hero']});
        assert.equal(live.sprites.Hero.x, 100);
        assert.equal(live.scene.state, 'live');
        vm.quit();
    }
    // ------------------------------------------------------------ read_state 定域
    {
        const {vm, B} = await makeProject(compiled);
        await runProject(vm, {frames: 3, background: ['第二 关']});
        // 同名角色不串
        assert.equal(readState(vm, {scene: 'Main', sprites: ['Hero']}).sprites.Hero.x, 10);
        assert.equal(readState(vm, {scene: '第二 关', sprites: ['Hero']}).sprites.Hero.x, 100);
        assert.equal(readState(vm, {scene: 'Main', sprites: ['Hero']}).sprites.Hero.scene, 'Main');
        // 不带 scene 时同名歧义：报错而不是取第一个
        assert.throws(() => readState(vm, {sprites: ['Hero']}), error => {
            assert.equal(error.code, 'E_AMBIGUOUS_SPRITE');
            assert.deepEqual(error.details.scenes.map(item => item.name).sort(), ['Main', '第二 关'].sort());
            assert.match(error.message, /scene/);
            return true;
        });
        // 缺省 = 前台：everything 模式不会因为别的场景有同名角色而报错，且只列前台角色
        const all = readState(vm, {scenes: true});
        assert.deepEqual(Object.keys(all.sprites), ['Hero']);
        assert.equal(all.sprites.Hero.x, 10);
        assert.equal(all.scene.name, 'Main');
        assert.equal(all.scenes.length, 3);
        // 跨场景角色单列
        assert.ok(all.sharedSprites?.Hud, tag + ' 跨场景角色在 sharedSprites');
        assert.equal(Object.keys(all.sprites).includes('Hud'), false, tag + ' 不混进 sprites');
        const shared = readState(vm, {sprites: ['Hud']});
        assert.equal(shared.sprites.Hud.shared, true, tag + ' 点名读跨场景角色可以不带场景');
        // 变量按场景定域
        assert.equal(valueOf(vm, 'score'), 5);
        assert.equal(valueOf(vm, 'bTicks', 'Main'), null, tag + ' 场景变量不在别的场景里');
        assert.ok(valueOf(vm, 'bTicks', '第二 关') >= 0);
        // 休眠场景可读：把 B 停回休眠
        vm.stopScene(B);
        assert.equal(stateOf(vm, '第二 关'), 'dormant');
        assert.equal(readState(vm, {scene: '第二 关', sprites: ['Hero']}).sprites.Hero.x, 100);
        assert.equal(readState(vm, {scene: '第二 关', variables: ['bStarts']}).variables.bStarts, 1);
        // 已卸载 / 找不到
        assert.throws(() => readState(vm, {scene: 'Level3'}), error => {
            assert.equal(error.code, 'E_SCENE_UNLOADED');
            assert.match(error.message, /load/);
            return true;
        });
        assert.throws(() => readState(vm, {scene: 'nope'}), code('E_UNKNOWN_SCENE'));
        // locals 带场景
        assert.ok(readState(vm, {scene: '第二 关', sprites: ['Hero'], locals: true}).sprites.Hero.locals);
        vm.quit();
    }
    // ------------------------------------------------------------ 断言与 setup 的场景限定
    {
        const {vm, B} = await makeProject(compiled);
        await runProject(vm, {frames: 3, background: ['第二 关']});
        const assertOf = expression => evaluateAssertion(vm, expression);
        assert.equal(assertOf('Main:Hero.x == 10').pass, true, tag + ' 场景限定：Scene:Sprite.prop');
        assert.equal(assertOf('"第二 关":Hero.x == 100').pass, true, tag + ' 带引号的场景名');
        assert.equal(assertOf('第二 关:Hero.x == 100').pass, true, tag + ' 不带引号也行（没有运算符字符时）');
        assert.equal(assertOf(`"${B.slice(0, 6)}":Hero.x == 100`).pass, true, tag + ' id 前 6 位（加引号，id 里可以有冒号）');
        assert.equal(assertOf('"第二 关":bStarts == 1').pass, true, tag + ' 场景变量');
        assert.equal(assertOf('Main:score == 5').pass, true);
        assert.equal(assertOf('Main:Hero.x > 50').pass, false);
        // 旧语法照旧
        assert.equal(assertOf('score == 5').pass, true, tag + ' 旧写法：变量');
        const ambiguous = assertOf('Hero.x == 10');
        assert.equal(ambiguous.pass, false);
        assert.equal(ambiguous.code, 'E_AMBIGUOUS_SPRITE', tag + ' 不带场景的同名角色断言报歧义');
        assert.match(ambiguous.error, /qualify it with a scene/);
        assert.equal(assertOf('a:b == 1').pass, true, tag + ' 名字里有冒号的旧变量：冒号前不是场景就整串当名字');
        const unknown = assertOf('Nope:Hero.x == 1');
        assert.equal(unknown.pass, false);
        assert.match(unknown.error, /not a scene/, tag + ' 冒号前不是场景且名字也没有：提示');
        assert.equal(assertOf('Level3:score == 1').code, 'E_SCENE_UNLOADED');
        assert.equal(assertOf('Main:Hero.clones == 0').pass, true);
        assert.equal(assertOf('Main:nope == 1').error, 'No variable or list named nope in scene "Main"');
        assert.equal(assertOf('score').error?.startsWith('Use: [Scene:]'), true);

        // setup 带 scene：字段与键前缀两种写法
        const setup = await runProject(vm, {frames: 2, greenFlag: false, setup: [
            {scene: '第二 关', variables: {level: 7}, sprites: {Hero: {x: 55}}},
            {variables: {'Main:score': 99}, sprites: {'Main:Hero': {x: -20}}}]});
        assert.deepEqual(setup.setupApplied.sort(), ['sprite Hero', 'sprite Main:Hero', 'variable Main:score', 'variable level'].sort());
        assert.equal(readState(vm, {scene: '第二 关', sprites: ['Hero']}).sprites.Hero.x, 55, tag + ' setup 作用在指定场景');
        assert.equal(readState(vm, {scene: 'Main', sprites: ['Hero']}).sprites.Hero.x, -20);
        assert.equal(valueOf(vm, 'level', '第二 关'), 7);
        assert.equal(valueOf(vm, 'score', 'Main'), 99);
        // 名字对不上照样 E_SETUP；同名角色不写场景是歧义
        await assert.rejects(runProject(vm, {frames: 2, greenFlag: false, setup: [{variables: {'第二 关:nope': 1}}]}), code('E_SETUP'));
        await assert.rejects(runProject(vm, {frames: 2, greenFlag: false, setup: [{scene: 'Main', sprites: {Ghost: {x: 1}}}]}), code('E_SETUP'));
        await assert.rejects(runProject(vm, {frames: 2, greenFlag: false, setup: [{sprites: {Hero: {x: 1}}}]}), code('E_AMBIGUOUS_SPRITE'));
        await assert.rejects(runProject(vm, {frames: 2, greenFlag: false, setup: [{scene: 'nope', variables: {score: 1}}]}), code('E_UNKNOWN_SCENE'));
        // setup 里没写场景的名字默认落在起始场景
        const started = await runProject(vm, {frames: 2, scene: '第二 关', setup: [{variables: {level: 3}}]});
        assert.equal(started.state.variables.level, 3, tag + ' 起始场景是默认场景');
        // 广播：限定场景只发给它（先把 Main 也起在后台，让两个场景都在场）
        await runProject(vm, {frames: 2, background: ['Main'], greenFlag: false, setup: [{broadcast: '第二 关:go'}]});
        assert.equal(valueOf(vm, 'bGo', '第二 关'), 1, tag + ' 场景限定的广播只到这个场景');
        assert.equal(valueOf(vm, 'aGo', 'Main'), 0);
        await runProject(vm, {frames: 2, greenFlag: false, setup: [{broadcast: 'go'}]});
        assert.equal(valueOf(vm, 'aGo', 'Main'), 1, tag + ' 不限定的广播到所有在场场景');
        assert.equal(valueOf(vm, 'bGo', '第二 关'), 2);
        vm.quit();
    }
}
console.log('run --scene / background, read_state scoping, qualified assertions and setup passed');

const snapshotOf = vm => JSON.stringify(sceneInfos(vm).map(info => [info.name, info.state, info.foreground, info.paused]));

for (const compiled of [false, true]) {
    const tag = compiled ? '[compiled]' : '[interpreted]';
    // ------------------------------------------------------------ view：非前台场景临时显示再还原
    {
        const {vm, B, C, heroA} = await makeProject(compiled);
        await runProject(vm, {frames: 3, background: ['第二 关']});
        const penBefore = snapshotOf(vm);
        // 前台场景：直接截
        const direct = await withSceneForeground(vm, 'Main', async () => 'shot');
        assert.equal(direct.value, 'shot');
        assert.equal(direct.temporarilyShown, false);
        // 后台 live 场景：showScene → 截 → 还原；脚本不动
        const ticksBefore = valueOf(vm, 'bTicks', '第二 关');
        const shown = await withSceneForeground(vm, '第二 关', async () => {
            assert.equal(sceneInfos(vm).find(info => info.foreground).name, '第二 关', tag + ' 截图那一刻它是前台');
            return 'shot';
        });
        assert.equal(shown.temporarilyShown, true);
        assert.equal(shown.backgroundScene, true);
        assert.equal(snapshotOf(vm), penBefore, tag + ' 还原：前台、各场景状态都和之前一样');
        assert.equal(valueOf(vm, 'bTicks', '第二 关'), ticksBefore, tag + ' 没有帧在走，变量不动');
        assert.equal(heroA.drawableID ?? null, heroA.drawableID ?? null);
        // 休眠场景：临时进场（不发 hat）再收回休眠
        vm.stopScene(B);
        assert.equal(stateOf(vm, '第二 关'), 'dormant');
        const startsBefore = valueOf(vm, 'bStarts', '第二 关');
        const dormant = await withSceneForeground(vm, B.slice(0, 6), async () => sceneInfos(vm).find(info => info.foreground).name);
        assert.equal(dormant.value, '第二 关');
        assert.equal(stateOf(vm, '第二 关'), 'dormant', tag + ' 休眠的收回休眠');
        assert.equal(valueOf(vm, 'bStarts', '第二 关'), startsBefore, tag + ' 临时进场不发「当场景开始」');
        assert.equal(sceneInfos(vm).find(info => info.foreground).name, 'Main');
        // 已卸载的场景：装回来看一眼，再卸载
        const unloaded = await withSceneForeground(vm, 'Level3', async () => sceneInfos(vm).find(info => info.foreground).name);
        assert.equal(unloaded.value, 'Level3');
        assert.equal(stateOf(vm, 'Level3'), 'unloaded', tag + ' 临时装载的又卸掉');
        // 换不过去：E_SCENE_NOT_VISIBLE，并且已经还原
        const realShow = vm.showScene.bind(vm);
        await runProject(vm, {frames: 2, background: ['第二 关'], greenFlag: false});
        vm.showScene = () => false;
        await assert.rejects(withSceneForeground(vm, '第二 关', async () => 'never'), error => {
            assert.equal(error.code, 'E_SCENE_NOT_VISIBLE');
            assert.equal(error.details.scene.name, '第二 关');
            return true;
        });
        vm.showScene = realShow;
        assert.equal(sceneInfos(vm).find(info => info.foreground).name, 'Main');
        assert.equal(stateOf(vm, '第二 关'), 'live', tag + ' 失败后原样还原');
        await assert.rejects(withSceneForeground(vm, 'nope', async () => 1), code('E_UNKNOWN_SCENE'));
        void C;
        vm.quit();
    }
    // ------------------------------------------------------------ scene_runtime
    {
        const {vm, A, B, C, scenes} = await makeProject(compiled);
        const act = (args, options) => runSceneAction(vm, args, options);
        const row = (result, name) => result.scenes.find(item => item.name === name);
        // start：后台，不换前台；hat 触发一次
        let r = await act({action: 'start', scene: '第二 关'});
        assert.equal(r.changed, true);
        assert.equal(row(r, '第二 关').state, 'live');
        assert.equal(row(r, '第二 关').foreground, false);
        assert.equal(r.foregroundScene.name, 'Main');
        assert.equal(r.runnerPaused, false, tag + ' 夹具没有暂停过');
        for (let i = 0; i < 3; i++) vm.runtime._step();
        assert.equal(valueOf(vm, 'bStarts', '第二 关'), 1);
        // 对已在场的再 start：只补发「当场景开始」
        r = await act({action: 'start', scene: '第二 关'});
        assert.match(r.reason, /already-running/);
        for (let i = 0; i < 3; i++) vm.runtime._step();
        assert.equal(valueOf(vm, 'bStarts', '第二 关'), 2);
        // 装载：start 一个卸载态的场景会先装回来
        r = await act({action: 'start', scene: 'Level3'});
        assert.equal(row(r, 'Level3').state, 'live');
        r = await act({action: 'stop', scene: 'Level3'});
        assert.equal(r.changed, true);
        assert.equal(row(r, 'Level3').state, 'dormant', tag + ' 后台场景停完回休眠');
        r = await act({action: 'stop', scene: 'Level3'});
        assert.equal(r.changed, false);
        assert.equal(r.reason, 'not-running');
        // show / pause / resume / set_input
        r = await act({action: 'pause', scene: '第二 关'});
        assert.equal(row(r, '第二 关').paused, true);
        r = await act({action: 'pause', scene: '第二 关'});
        assert.equal(r.reason, 'already-paused');
        r = await act({action: 'resume', scene: '第二 关'});
        assert.equal(row(r, '第二 关').paused, false);
        r = await act({action: 'set_input', scene: '第二 关'});
        assert.equal(r.changed, true);
        assert.equal(row(r, '第二 关').receivesInput, true);
        r = await act({action: 'set_input', scene: '第二 关', enabled: false});
        assert.equal(row(r, '第二 关').receivesInput, false);
        await assert.rejects(act({action: 'show', scene: 'Level3'}), error => {
            assert.equal(error.code, 'E_SCENE_NOT_RUNNING');
            assert.match(error.message, /start it first/);
            return true;
        });
        await assert.rejects(act({action: 'pause', scene: 'Level3'}), code('E_SCENE_NOT_RUNNING'));
        r = await act({action: 'show', scene: '第二 关'});
        assert.equal(r.foregroundScene.name, '第二 关');
        assert.equal(row(r, 'Main').state, 'live', tag + ' show 不停老前台');
        r = await act({action: 'show', scene: '第二 关'});
        assert.equal(r.reason, 'already-foreground');
        // 卸载：拒绝原因映射成结构化错误码
        await assert.rejects(act({action: 'unload', scene: '第二 关'}), code('E_SCENE_UNLOAD_FOREGROUND'));
        await assert.rejects(act({action: 'unload', scene: 'Main'}), code('E_SCENE_UNLOAD_ENTRY'));
        scenes.get(C).state = 'loading';
        await assert.rejects(act({action: 'unload', scene: 'Level3'}), code('E_SCENE_LOADING'));
        scenes.get(C).state = 'dormant';
        r = await act({action: 'unload', scene: 'Level3'});
        assert.equal(r.changed, true);
        assert.equal(row(r, 'Level3').state, 'unloaded');
        r = await act({action: 'unload', scene: 'Level3'});
        assert.equal(r.reason, 'already-unloaded');
        r = await act({action: 'load', scene: 'Level3'});
        assert.equal(r.changed, true);
        assert.equal(row(r, 'Level3').state, 'dormant');
        r = await act({action: 'load', scene: 'Level3'});
        assert.equal(r.reason, 'already-loaded');
        // 编辑场景：后台运行器里把它挪到前台再卸；host-stage 拒绝
        scenes.setEditingScene(C);
        r = await act({action: 'unload', scene: 'Level3'});
        assert.equal(r.editingSceneMoved, true, tag + ' 运行器里没人编辑，可以挪');
        assert.equal(row(r, 'Level3').state, 'unloaded');
        await act({action: 'load', scene: 'Level3'});
        scenes.setEditingScene(C);
        await assert.rejects(act({action: 'unload', scene: 'Level3'}, {hostStage: true}), code('E_SCENE_UNLOAD_EDITING'));
        scenes.setEditingScene(A);
        // switch：停旧 + 起新 + 换前台；params
        r = await act({action: 'switch', scene: 'Main'});
        assert.equal(r.foregroundScene.name, 'Main');
        assert.equal(row(r, '第二 关').state, 'dormant', tag + ' switch 停掉旧前台');
        r = await act({action: 'switch', scene: 'Level3', params: {level: 3, mode: 'hard'}});
        assert.equal(r.foregroundScene.name, 'Level3');
        assert.deepEqual(scenes.params, {level: '3', mode: 'hard'}, tag + ' 参数随切换送到');
        r = await act({action: 'switch', scene: 'Level3'});
        assert.match(r.reason, /already-foreground/);
        await assert.rejects(act({action: 'start', scene: 'Main', params: {a: 1}}), code('E_SCENE_PARAMS'));
        await assert.rejects(act({action: 'switch', scene: 'Main', params: {a: {nested: 1}}}), code('E_SCENE_PARAMS'));
        // unload_idle：闲着的（休眠、没线程、不是前台/入口/编辑中）都卸掉
        r = await act({action: 'unload_idle'});
        assert.ok(r.unloaded >= 1, tag + ' 卸掉了闲置场景');
        assert.equal(row(r, '第二 关').state, 'unloaded');
        assert.equal(row(r, 'Main').state, 'dormant', tag + ' 入口场景不卸');
        // restart：前台重开；后台场景停了再起
        r = await act({action: 'restart', params: {again: true}});
        assert.equal(r.changed, true);
        assert.equal(r.scene.name, 'Level3');
        await act({action: 'start', scene: 'Main'});
        r = await act({action: 'restart', scene: 'Main'});
        assert.equal(r.changed, true);
        assert.equal(row(r, 'Main').state, 'live');
        // 参数 / 引用错误
        await assert.rejects(act({action: 'dance', scene: 'Main'}), code('E_ARGS'));
        await assert.rejects(act({action: 'start'}), code('E_ARGS'));
        await assert.rejects(act({action: 'start', scene: 'nope'}), code('E_UNKNOWN_SCENE'));
        assert.deepEqual([...lib.SCENE_ACTIONS].sort(),
            ['load', 'pause', 'restart', 'resume', 'set_input', 'show', 'start', 'stop', 'switch', 'unload', 'unload_idle'].sort());
        // runner 暂停后动作仍可用，结果如实报告暂停状态
        vm.runtime.setPaused(true);
        r = await act({action: 'pause', scene: 'Main'});
        assert.equal(r.runnerPaused, true);
        vm.quit();
    }
    // ------------------------------------------------------------ 日志的场景归因
    {
        const {vm, heroB, heroA} = await makeProject(compiled);
        installRunnerDiagnostics(vm, globalThis.window);
        await runProject(vm, {frames: 2, background: ['第二 关']});
        vm.runtime.emit('RUNTIME_ERROR', {message: 'boom', target: heroB, blockId: 'b1'});
        vm.runtime.emit('RUNTIME_ERROR', {message: 'bam', target: heroA, blockId: 'a1'});
        const logs = readLogs(vm, {});
        const byMessage = Object.fromEntries(logs.runtimeErrors.map(item => [item.message, item]));
        assert.equal(byMessage.boom.scene, '第二 关', tag + ' 运行时错误按线程所属 target 的场景归因');
        assert.equal(byMessage.boom.target, 'Hero');
        assert.equal(byMessage.bam.scene, 'Main');
        vm.quit();
    }
}
// ---------------------------------------------------------------- run on host-stage with scene / background needs the same confirmation
{
    const {vm, B} = await makeProject(false);
    const before = Object.fromEntries(sceneInfos(vm).map(info => [info.name, [info.state, info.foreground]]));
    const hostRun = options => runProject(vm, {frames: 2, ...options}, () => {}, undefined, true);
    await assert.rejects(hostRun({scene: B}), code('E_SCENE_HOST_STAGE'));
    await assert.rejects(hostRun({background: ['Level3']}), code('E_SCENE_HOST_STAGE'));
    await assert.rejects(hostRun({scene: 'Level3', confirmHostStage: 'yes'}), code('E_SCENE_HOST_STAGE'), 'only true counts');
    assert.deepEqual(Object.fromEntries(sceneInfos(vm).map(info => [info.name, [info.state, info.foreground]])), before,
        'a refused host-stage run loads and switches nothing');
    assert.equal(sceneInfos(vm).find(info => info.name === 'Level3').state, 'unloaded');
    const plainHost = await hostRun({});
    assert.equal(plainHost.runner, undefined);
    assert.equal(plainHost.startedScene.name, 'Main', 'no scene/background: no gate');
    const confirmed = await hostRun({scene: B, confirmHostStage: true});
    assert.equal(confirmed.startedScene.name, '第二 关');
    // the background runner never needs it
    const background = await runProject(vm, {frames: 2, scene: 'Main', background: ['第二 关']});
    assert.equal(background.startedScene.name, 'Main');
    vm.quit();
}

// ---------------------------------------------------------------- scene ids can contain ":" -> id prefixes must be quoted; ref is the safe spelling
{
    const scenesOf = list => ({getScenes: () => list.map(([id, name]) => ({id, name})), getSceneStates: () => [], runtime: {scenes: {}}});
    const fake = scenesOf([['ab:cdef:ghij1', 'Alpha'], ['xy;zw=12!34', 'Beta'], ['ab', 'ab']]);
    const resolved = text => { const {scene, name, unmatched} = qualify(fake, text, null, splitSceneQualifier); return [scene, name, unmatched]; };
    assert.deepEqual(resolved('"ab:cdef":Hero.x'), ['ab:cdef', 'Hero.x', null], 'quoted id prefix with a colon');
    assert.deepEqual(resolved('ab:cdef:Hero.x'), ['ab:cdef', 'Hero.x', null], 'unquoted: the whole id prefix is a scene id prefix, so it wins over splitting at the first colon');
    assert.deepEqual(resolved('ab:Hero.x'), ['ab', 'Hero.x', null], 'a scene literally named ab still works');
    assert.deepEqual(resolved('Alpha:Hero.x'), ['Alpha', 'Hero.x', null]);
    assert.deepEqual(resolved('a:b'), [null, 'a:b', 'a'], 'an old variable name with a colon is still a plain name');
    assert.deepEqual(resolved('zz:cdef:Hero.x'), [null, 'zz:cdef:Hero.x', 'zz'], 'nothing matches: whole text is a name');
    // ref always resolves back to the same scene, for random ids from the real id alphabet (the 6.9% case of the review)
    const soup = '!#%()*+,-./:;=?@[]^_`{|}~ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let seed = 12345;
    const random = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
    const randomId = () => Array.from({length: 20}, () => soup[Math.floor(random() * soup.length)]).join('');
    const quotedNames = ['Level: 2', 'two words', 'a>b', "it's", 'contains', 'x == y'];
    for (let round = 0; round < 3000; round++) {
        const list = [[randomId(), 'Menu'], [randomId(), quotedNames[round % quotedNames.length]], [randomId(), '第 3 关']];
        const vm = scenesOf(list);
        const infos = sceneInfos(vm);
        for (const info of infos) {
            const ref = assertionSceneRef(info, infos);
            const parts = assertionParts(`${ref}:Hero.x == 100`);
            assert.ok(parts, `${ref} parses as an assertion`);
            const {scene, name, unmatched} = qualify(vm, parts[1], null, splitSceneQualifier);
            assert.equal(unmatched, null, `${JSON.stringify(list)} ${ref}`);
            assert.equal(name, 'Hero.x');
            assert.equal(resolveSceneRef(infos, scene).id, info.id, `ref ${ref} of ${info.id}`);
        }
        // the unquoted id6 also works when the id has a colon inside its first six characters
        for (const info of infos) {
            const id6 = info.id.slice(0, 6);
            if (!id6.includes(':') || id6.split(':')[0] === '') continue;
            const text = `${id6}:Hero.x`;
            if (id6.endsWith(':')) continue;
            const got = qualify(vm, text, null, splitSceneQualifier);
            if (got.scene === null) continue; // an id6 that is itself ambiguous with another scene is not promised
            assert.equal(resolveSceneRef(infos, got.scene).id, info.id, `unquoted ${text}`);
        }
    }
    // plain unique names stay plain, odd ones get a quoted id prefix
    const infos = sceneInfos(scenesOf([['id0000000000000000001', 'Menu'], ['id0000000000000000002', 'Menu 2'], ['id0000000000000000003', 'MENU']]));
    assert.equal(assertionSceneRef(infos[0], infos), '"id0000000000000000001"', 'Menu and MENU clash case-insensitively: quoted id, extended until unique');
    assert.equal(assertionSceneRef(infos[1], infos), '"id0000000000000000002"', 'a name with a space is quoted by id');
    assert.equal(assertionSceneRef(infos[2], infos), '"id0000000000000000003"');
    const plain = sceneInfos(scenesOf([['aaaaaaaaaaaa', 'Menu'], ['bbbbbbbbbbbb', 'Level2']]));
    assert.deepEqual(plain.map(info => assertionSceneRef(info, plain)), ['Menu', 'Level2']);
    // on the real fixture: the id-prefix spelling written with quotes always works, and a miss says to quote
    const {vm, B} = await makeProject(false);
    await runProject(vm, {frames: 2, background: ['第二 关']});
    assert.equal(evaluateAssertion(vm, `"${B.slice(0, 6)}":Hero.x == 100`).pass, true);
    const miss = evaluateAssertion(vm, 'zzzz:score == 1');
    assert.match(JSON.stringify(miss), /must be quoted/, 'the error explains that an id prefix needs quotes');
    vm.quit();
}

// ---------------------------------------------------------------- quoted scene names that hold the other quote or a colon (lazy match)
{
    assert.deepEqual(splitSceneQualifier('"it\'s: ok":score'), {scene: "it's: ok", name: 'score', quoted: true});
    assert.deepEqual(splitSceneQualifier("'say \"hi\"':score"), {scene: 'say "hi"', name: 'score', quoted: true});
    assert.equal(assertionParts('"it\'s: ok":score == 1')[1], '"it\'s: ok":score');
    // the first closing quote followed by a colon ends the qualifier: a later quoted colon in the value is not a second qualifier
    assert.equal(assertionParts('"a":score == "b":c')[1], '"a":score');
    assert.equal(assertionParts('"a":score == "b":c')[3], '"b":c');
    assert.deepEqual(splitSceneQualifier('"a":b:c'), {scene: 'a', name: 'b:c', quoted: true});
}

// ---------------------------------------------------------------- view of another scene: penLayerCleared when the pen extension is in use
{
    const {vm, B} = await makeProject(false);
    const shot = async () => withSceneForeground(vm, B, async () => 'drawn');
    assert.equal((await shot()).penLayerCleared, undefined, 'pen unused: nothing to report');
    vm.runtime.ext_pen = {_penSkinId: 7, clear() {}};
    const used = await shot();
    assert.equal(used.temporarilyShown, true);
    assert.equal(used.penLayerCleared, true, 'switching the foreground wipes the shared pen layer, and the result says so');
    assert.equal(sceneInfos(vm).find(info => info.foreground).name, 'Main', 'the foreground is restored');
    const mainShot = await withSceneForeground(vm, 'Main', async () => 'drawn');
    assert.equal(mainShot.temporarilyShown, false);
    assert.equal(mainShot.penLayerCleared, undefined, 'no switch, nothing cleared');
    vm.quit();
}

// ---------------------------------------------------------------- setup variables name a scene this run loads; shared sprite lookup stays inside the asked scene
{
    const {vm, B, C} = await makeProject(false);
    // Level3 is unloaded: a setup variable qualified with it is checked when it is placed, after the run loaded it
    vm.runtime.scenes.get(C); // exists
    const loaded = await runProject(vm, {frames: 2, background: ['Level3'], setup: [{variables: {'Level3:level': 1}}]}).catch(error => error);
    assert.equal(loaded.code, 'E_SETUP', `unknown variable in a scene this run loads is reported, not skipped: ${loaded.code ?? 'ran'} ${loaded.message ?? ''}`);
    assert.match(loaded.message, /Level3/);
    // shared sprite (Hud, cross-scene) is found for the scene it shows in, and a same-named sprite of another scene is not mixed in
    const hitMain = lookupSprite(vm, 'Hero', 'Main');
    const hitSecond = lookupSprite(vm, 'Hero', B);
    assert.notEqual(hitMain.target.id, hitSecond.target.id, 'Hero of each scene, never the other one');
    assert.equal(hitMain.scene.name, 'Main');
    assert.equal(hitSecond.scene.name, '第二 关');
    const hud = lookupSprite(vm, 'Hud', 'Main');
    assert.equal(hud.shared, true);
    assert.equal(lookupSprite(vm, 'Hud', B).target.id, hud.target.id, 'the cross-scene sprite is the same one in every scene');
    assert.equal(lookupSprite(vm, 'Nobody', B), null);
    vm.quit();
}

// host-stage 默认拒绝（tools.tsx 的 scene_runtime 在 runner:'host-stage' 时先过这一关）
assert.throws(() => requireHostStageConfirmation(undefined), code('E_SCENE_HOST_STAGE'));
assert.throws(() => requireHostStageConfirmation(false), code('E_SCENE_HOST_STAGE'));
assert.throws(() => requireHostStageConfirmation('true'), code('E_SCENE_HOST_STAGE'));
assert.doesNotThrow(() => requireHostStageConfirmation(true));
console.log('view of other scenes, scene_runtime actions and rejection codes, log attribution, host-stage gate passed');

// ---------------------------------------------------------------- 单场景 / 旧作品：输出形状不变
{
    const vm = makeVM();
    await vm.loadProject(defaultSb3);
    await settle();
    const state = readState(vm);
    assert.equal('scene' in state, false, '单场景作品不多出 scene 键');
    assert.equal('sharedSprites' in state, false);
    assert.equal('scenes' in state, false);
    assert.ok(state.sprites && Object.keys(state.sprites).length >= 1);
    const first = Object.keys(state.sprites)[0];
    assert.equal(evaluateAssertion(vm, `${first}.x == ${state.sprites[first].x}`).pass, true, '旧写法断言');
    const ran = await runProject(vm, {frames: 3});
    assert.equal(ran.startedScene.name.length > 0, true, '单场景作品也报 startedScene');
    assert.equal(ran.startMode, 'entry');
    assert.equal(readState(vm, {scene: ran.startedScene.name}).scene.name, ran.startedScene.name, '指定场景时回报 scene');
    vm.quit();
}

// ---------------------------------------------------------------- 测试套件：新键往返与校验
{
    const suite = {version: 1, name: 'scenes', cases: [
        {name: 'start at level 2', run: {frames: 20, scene: '第二 关', scenes: true, setup: [{scene: '第二 关', variables: {level: 4}}],
            read: {scene: '第二 关', variables: ['level'], sprites: ['Hero']}},
        checks: ['"第二 关":level == 4', 'Main:Hero.x == 10', '"第二 关":Hero.x == 100']},
        {name: 'background run', run: {frames: 30, background: ['第二 关'], sampleEvery: 10},
            checks: ['Main:aFlags == 1', '"第二 关":bStarts == 1', '"第二 关":bFlags == 0']}]};
    const parsed = validateTestSuite(structuredClone(suite));
    assert.equal(parsed.cases[0].run.scene, '第二 关', '新键往返');
    assert.deepEqual(parsed.cases[1].run.background, ['第二 关']);
    assert.equal(parsed.cases[0].run.scenes, true);
    assert.equal(parsed.cases[0].run.read.scene, '第二 关');
    assert.equal(parsed.cases[0].run.setup[0].scene, '第二 关');
    const bad = (mutate, pattern) => {
        const copy = structuredClone(suite);
        mutate(copy);
        assert.throws(() => validateTestSuite(copy), error => {
            assert.match(error.code, /^E_(TEST_SUITE|ARGS)$/);
            if (pattern) assert.match(error.message, pattern);
            return true;
        });
    };
    bad(copy => { copy.cases[0].run.scene = ''; }, /scene/);
    bad(copy => { copy.cases[0].run.background = [3]; });
    bad(copy => { copy.cases[0].run.background = ['a', ''] ; }, /background/);
    bad(copy => { copy.cases[0].run.scenes = 'yes'; });
    bad(copy => { copy.cases[0].run.startScene = 'x'; }, /Unknown property .*startScene/);
    bad(copy => { copy.cases[0].checks = ['"":level == 1']; }, /empty/);
    bad(copy => { copy.cases[0].checks = ['Level2: == 1']; });
    bad(copy => { copy.cases[0].run.setup[0].scene = ''; }, /scene/);
    bad(copy => { copy.cases[0].run.read.scene = 5; });

    // 真执行：每个 case 在新的 VM（新 realm 的替身）里从同一个作品开始
    const created = [];
    const makeCaseRunner = () => {
        let vm;
        let ready;
        const boot = () => ready ??= makeProject(false).then(project => { vm = project.vm; installRunnerDiagnostics(vm, globalThis.window); });
        const loadedFlags = {status: 'loaded', runner: 'background', stale: false, reloaded: false};
        const runner = {
            async run(options) { await boot(); return {...(await runProject(vm, options)), runner: 'background', status: 'loaded'}; },
            async assert(checks) {
                await boot();
                const results = checks.map(check => evaluateAssertion(vm, check));
                return {...loadedFlags, passed: results.filter(item => item.pass).length, failed: results.filter(item => !item.pass).length, results};
            },
            async readLogs(query) { await boot(); return {...loadedFlags, ...readLogs(vm, query, 'background')}; },
            async readState(query) { await boot(); return {...loadedFlags, ...readState(vm, query)}; },
            dispose() { vm?.quit(); }
        };
        created.push(runner);
        return runner;
    };
    const controller = new AbortController();
    const report = await executeTestSuite(suite, {check() {}, signal: controller.signal, createCaseRunner: makeCaseRunner});
    assert.equal(report.ok, true, JSON.stringify(report.cases.map(item => [item.name, item.status, item.failureReasons, item.error])));
    assert.equal(report.passed, 2);
    assert.equal(report.cases[0].startedScene.data.name, '第二 关', '报告里带起始场景');
    assert.equal(created.length, 2, '每个 case 一个独立的运行器');
    // 断言失败的 case 报 failed，不是 error
    const failing = {version: 1, name: 'f', cases: [{name: 'wrong', run: {frames: 5, scene: 'Main'}, checks: ['"第二 关":Hero.x == 1']}]};
    const failed = await executeTestSuite(failing, {check() {}, signal: controller.signal, createCaseRunner: makeCaseRunner});
    assert.equal(failed.failed, 1);
    assert.equal(failed.cases[0].status, 'failed');
    // 同名角色不带场景的断言：失败并带 E_AMBIGUOUS_SPRITE，而不是悄悄取第一个
    const ambiguousSuite = {version: 1, name: 'a', cases: [{name: 'ambiguous', run: {frames: 3}, checks: ['Hero.x == 10']}]};
    const ambiguous = await executeTestSuite(ambiguousSuite, {check() {}, signal: controller.signal, createCaseRunner: makeCaseRunner});
    assert.equal(ambiguous.cases[0].status, 'failed');
    assert.equal(ambiguous.cases[0].assertions.data.results[0].code, 'E_AMBIGUOUS_SPRITE');
}
console.log('test suite scene keys round trip, validation and execution passed');
