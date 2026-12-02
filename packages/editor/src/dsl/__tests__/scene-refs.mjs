// gandiScene 场景菜单的引用：DSL 里写场景名，积木里存场景 id；打印写名字（重名回退 id）；往返无损。
//
//   node src/dsl/__tests__/scene-refs.mjs
//
// 约定：DSL 永远是双向无损的 —— 积木 → DSL → 积木，结构完全一致，带底和不带底、js 和 blocks 两种风格都要过。
// 扩展积木用真实 schema（装上 gandiScene，取 getInfo()，走编辑器同一段 exportSchema）；场景表用夹具数组。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const built = await build({entryPoints: [path.join(here, '../index.ts'), path.join(here, '../menuRefs.ts')],
    outdir: path.join(here, '__bundle__'), bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const load = async file => import(`data:text/javascript;base64,${Buffer.from(file.contents).toString('base64')}`);
const {compileDsl, printDsl, exportSchema} = await load(built.outputFiles.find(file => file.path.endsWith('index.js')));
const refs = await load(built.outputFiles.find(file => file.path.endsWith('menuRefs.js')));
const require = createRequire(import.meta.url);
process.env.SCRATCH_VM_ROOT ??= path.resolve(here, '../../../../vm');
const makeVM = require(path.resolve(process.env.SCRATCH_VM_ROOT, 'test/fixtures/make-test-vm'));
const coreSchema = JSON.parse(fs.readFileSync(path.join(here, '../core-schema.json'), 'utf8'));

const vm = makeVM();
await vm.loadProject(fs.readFileSync(path.resolve(process.env.SCRATCH_VM_ROOT, 'test/fixtures/default.sb3')));
await vm.extensionManager.loadExtensionURL('gandiScene');
const extensions = vm.runtime._blockInfo.map(category => ({id: category.id,
    blocks: (category.blocks ?? []).map(block => block.info ?? block), menus: category.menuInfo,
    version: category.version, url: category.url}));
const schema = {...coreSchema, ...exportSchema({Blocks: {}, Workspace: class { dispose() {} }}, extensions)};

// ---- 夹具：三个场景 ----
const A = {id: 'aaaa1111bbbb2222cccc', name: '第一关'};
const B = {id: 'bbbb3333cccc4444dddd', name: '第二关'};
const C = {id: 'cccc5555dddd6666eeee', name: 'HUD'};
const scenes = [A, B, C];
const sceneMenus = {scenes};

const canon = blocks => {
    const seen = new Map();
    const tops = Object.values(blocks).filter(b => b.topLevel && !b.shadow)
        .sort((a, b) => (a.y ?? 0) - (b.y ?? 0) || (a.x ?? 0) - (b.x ?? 0) || a.opcode.localeCompare(b.opcode));
    const walk = id => {
        if (!id || !blocks[id]) return null;
        if (seen.has(id)) return `#${seen.get(id)}`;
        seen.set(id, seen.size);
        const b = blocks[id];
        return {op: b.opcode, shadow: !!b.shadow,
            fields: Object.fromEntries(Object.entries(b.fields).sort().map(([k, f]) => [k, String(f.value)])),
            inputs: Object.fromEntries(Object.entries(b.inputs).sort().map(([k, i]) =>
                [k, {block: walk(i.block), shadow: i.shadow === i.block ? '=' : i.shadow ? 'covered' : null}])),
            ...(b.mutation ? {mutation: JSON.stringify(b.mutation)} : {}), next: walk(b.next)};
    };
    return tops.map(top => walk(top.id));
};
const compile = (source, options = {}) => compileDsl(source, {schema, autoLayout: false, sceneMenus, ...options});
const compileOk = (source, options = {}) => {
    const result = compile(source, options);
    assert.deepEqual(result.diagnostics, [], `${source}\n${JSON.stringify(result.diagnostics)}`);
    return result;
};
const print = (blocks, style = 'js', menus = sceneMenus) => printDsl(blocks, false, {}, {}, schema, {}, {style, sceneMenus: menus});
const menuValues = blocks => Object.values(blocks).filter(b => /^gandiScene_menu_/.test(b.opcode))
    .map(b => Object.values(b.fields)[0].value);
const STYLES = ['js', 'blocks'];
/** 往返：不带底、带底（逐字节还原）、再打印一次文字不变 */
const roundTrip = (blocks, menus = sceneMenus, label = '') => {
    for (const style of STYLES) {
        const text = print(blocks, style, menus);
        const fresh = compileOk(text, {sceneMenus: menus});
        assert.deepEqual(canon(fresh.blocks), canon(blocks), `${label} [${style}] text-only\n${text}`);
        assert.equal(print(fresh.blocks, style, menus), text, `${label} [${style}] reprint`);
        const based = compileOk(text, {sceneMenus: menus, baseBlocks: blocks});
        assert.deepEqual(based.blocks, blocks, `${label} [${style}] with base\n${text}`);
    }
};

// ======================= 1. 纯函数：解析与显示 =======================
{
    const resolve = value => refs.resolveSceneMenuValue(value, scenes);
    assert.equal(resolve('第二关'), B.id, 'name');
    assert.equal(resolve(B.id), B.id, 'full id');
    assert.equal(resolve('cccc5'), C.id, 'id prefix (>= 4)');
    assert.equal(resolve('hud'), C.id, 'name is case-insensitive');
    assert.equal(resolve(' hud '), C.id, 'name ignores surrounding spaces');
    assert.equal(resolve(''), '', 'the reserved empty value stays');
    const fails = value => { try { resolve(value); } catch (error) { return error; } assert.fail(`${value} should not resolve`); };
    const unknown = fails('第三关');
    assert.equal(unknown.code, 'E_UNKNOWN_SCENE');
    assert.match(unknown.message, /"第一关", "第二关", "HUD"/, 'lists every scene');
    assert.match(unknown.fix, /第二关|第一关/, 'nearest candidate');
    assert.equal(fails('第').code, 'E_UNKNOWN_SCENE', 'too short for a prefix');
    assert.equal(fails('bbb').code, 'E_UNKNOWN_SCENE', 'prefix under 4 characters is not an id');

    const twin = [{id: 'x1111111', name: '同名'}, {id: 'x2222222', name: '同名'}, {id: 'y3333333', name: '唯一'}];
    assert.equal(refs.tryResolveSceneMenuValue('同名', twin), null, 'duplicate names are ambiguous');
    assert.throws(() => refs.resolveSceneMenuValue('同名', twin), error => error.code === 'E_SCENE_AMBIGUOUS' && /x1111111/.test(error.message));
    assert.throws(() => refs.resolveSceneMenuValue('x111', [{id: 'x1111111', name: 'a'}, {id: 'x1112222', name: 'b'}]),
        error => error.code === 'E_SCENE_AMBIGUOUS', 'ambiguous prefix');
    assert.equal(refs.displaySceneMenuValue('y3333333', twin), '唯一');
    assert.equal(refs.displaySceneMenuValue('x1111111', twin), 'x1111111', 'duplicate name falls back to the id');
    assert.equal(refs.displaySceneMenuValue('', twin), '');
    assert.equal(refs.displaySceneMenuValue('gone0000', twin), 'gone0000', 'dangling value is printed as it is');
    // 名字恰好等于另一个场景的 id：id 全等优先，所以这个名字会被解析走 → 回退 id
    const shadowed = [{id: 'p1111111', name: 'p2222222'}, {id: 'p2222222', name: 'z'}];
    assert.equal(refs.displaySceneMenuValue('p1111111', shadowed), 'p1111111');
    assert.equal(refs.displaySceneMenuValue('p2222222', shadowed), 'z');
    assert.equal(refs.displaySceneMenuValue('p1111111', [{id: 'p1111111', name: ''}]), 'p1111111', 'empty name');
    assert.equal(refs.isSceneMenuOpcode('gandiScene_menu_scenes'), true);
    assert.equal(refs.isSceneMenuOpcode('gandiScene_menu_scenesOrAny'), true);
    assert.equal(refs.isSceneMenuOpcode('gandiScene_menu_onOff'), false);
}

// ======================= 2. 编译：存 id =======================
{
    for (const [ref, id] of [['第二关', B.id], [B.id, B.id], ['bbbb3', B.id], ['hud', C.id]]) {
        const result = compileOk(`gandiScene.switchTo(${JSON.stringify(ref)});`);
        assert.deepEqual(menuValues(result.blocks), [id], `ref ${ref}`);
    }
    // 各种场景菜单积木都走同一条解析
    const simple = Object.entries(schema).filter(([opcode, spec]) => opcode.startsWith('gandiScene_') && spec.shape !== 'shadow' &&
        spec.shape !== 'hat' && Object.keys(spec.inputs).join() === 'SCENE' && !spec.variadic && !Object.keys(spec.fields).length);
    assert.ok(simple.length >= 8, `scene blocks taking only a scene: ${simple.length}`);
    for (const [opcode, spec] of simple) {
        const call = `gandiScene.${opcode.slice('gandiScene_'.length)}("HUD")`;
        const source = spec.shape === 'boolean' ? `if (${call}) { }` : spec.shape === 'reporter' ? `looks.say(${call});` : `${call};`;
        const result = compileOk(source);
        assert.deepEqual(menuValues(result.blocks), [C.id], opcode);
        roundTrip(result.blocks, sceneMenus, opcode);
    }
    // 谓词与 hat（scenesOrAny）：场景名解析，空串是「任意场景」原样保留
    const predicate = compileOk('if (gandiScene.isCurrent("第一关")) { gandiScene.switchTo("第二关"); }');
    assert.deepEqual(menuValues(predicate.blocks).sort(), [A.id, B.id].sort());
    const any = compileOk('gandiScene.whenEnteredFrom("", () => { gandiScene.switchTo("HUD"); });');
    assert.deepEqual(menuValues(any.blocks).sort(), ['', C.id].sort(), 'any scene stays empty');
    const from = compileOk('gandiScene.whenEnteredFrom("第二关", () => { });');
    assert.deepEqual(menuValues(from.blocks), [B.id]);
    // 写错：报错带全部场景名和候选
    const bad = compile('gandiScene.switchTo("第三管");').diagnostics;
    assert.equal(bad.length, 1);
    assert.equal(bad[0].code, 'E_UNKNOWN_SCENE');
    assert.match(bad[0].message, /"第一关", "第二关", "HUD"/);
    assert.equal(bad[0].line, 1);
    assert.match(compile('gandiScene.switchTo("第二关");\ngandiScene.switchTo("nope");').diagnostics[0].fix ?? '', /list_scenes/);
    assert.equal(compile('gandiScene.switchTo("第三管");').blocks, null, 'a bad scene fails the whole compile');
    // 歧义
    const dup = {scenes: [A, {id: 'dddd7777eeee8888ffff', name: '第一关'}]};
    assert.equal(compile('gandiScene.switchTo("第一关");', {sceneMenus: dup}).diagnostics[0].code, 'E_SCENE_AMBIGUOUS');
    assert.deepEqual(menuValues(compileOk('gandiScene.switchTo("dddd7777eeee8888ffff");', {sceneMenus: dup}).blocks),
        ['dddd7777eeee8888ffff'], 'full id disambiguates');
    // 非字面量（reporter）不校验：运行时才知道
    const dynamic = compileOk('const s = sprite.variable("目标", "第二关");\ngandiScene.switchTo(s);\n' +
        'gandiScene.switchTo("场景" + 1);');
    assert.deepEqual(menuValues(dynamic.blocks).filter(value => value !== ''), [], 'reporters carry no stored scene name');
    // 显式 text("…") 是自己负责的文字：不解析、不校验
    const typed = compileOk('gandiScene.switchTo(text("不存在的场景"));');
    assert.deepEqual(Object.values(typed.blocks).filter(b => b.opcode === 'text').map(b => b.fields.TEXT.value), ['不存在的场景']);
    // 没有场景表：行为不变，原样存
    const none = compileDsl('gandiScene.switchTo("随便写");', {schema, autoLayout: false});
    assert.deepEqual(none.diagnostics, []);
    assert.deepEqual(menuValues(none.blocks), ['随便写']);
}

// ======================= 3. 可变组与对象写法里的解析 =======================
{
    const group = compileOk('gandiScene.runScenes(["HUD", "第二关"]);');
    assert.deepEqual(menuValues(group.blocks), [C.id, B.id]);
    assert.equal(compile('gandiScene.runScenes(["HUD", "没有这个"]);').diagnostics[0].code, 'E_UNKNOWN_SCENE');
    const params = compileOk('gandiScene.switchToWithParams("第二关", {关卡: 3});');
    assert.deepEqual(menuValues(params.blocks), [B.id]);
    assert.equal(compile('gandiScene.switchToWithParams("第二管", {关卡: 3});').diagnostics[0].code, 'E_UNKNOWN_SCENE');
    if (schema.gandiScene_preloadScenes) assert.deepEqual(menuValues(compileOk('gandiScene.preloadScenes(["第一关", "HUD"]);').blocks), [A.id, C.id]);
    // 打印也走名字
    const text = print(group.blocks);
    assert.match(text, /runScenes\(\["HUD", "第二关"\]\)/, text);
    assert.match(print(params.blocks), /switchToWithParams\("第二关", \{/);
    roundTrip(group.blocks, sceneMenus, 'runScenes');
    roundTrip(params.blocks, sceneMenus, 'switchToWithParams');
}

// ======================= 4. 打印：名字、回退 id、悬空 =======================
{
    const result = compileOk('gandiScene.switchTo("第二关");');
    assert.match(print(result.blocks), /gandiScene\.switchTo\("第二关"\)/);
    assert.match(print(result.blocks, 'blocks'), /gandiScene\.switchTo\("第二关"\)/);
    // 旧调用方不带场景表：原样打印 id
    assert.match(print(result.blocks, 'js', null), new RegExp(`gandiScene\\.switchTo\\("${B.id}"\\)`));
    // 同名：回退完整 id，且重新编译得到同一个 id
    const dup = {scenes: [A, {id: 'dddd7777eeee8888ffff', name: '第一关'}, B]};
    const dupText = print(result.blocks, 'js', dup);
    assert.match(dupText, /switchTo\("第二关"\)/, 'unique name in a table with duplicates elsewhere');
    const first = compileOk('gandiScene.switchTo("dddd7777eeee8888ffff");', {sceneMenus: dup});
    assert.match(print(first.blocks, 'js', dup), /switchTo\("dddd7777eeee8888ffff"\)/, 'duplicate name prints the id');
    roundTrip(first.blocks, dup, 'duplicate names');
    // 名字被另一个场景的 id 盖住：回退 id
    const covered = {scenes: [{id: 'p1111111aaaa', name: 'p2222222bbbb'}, {id: 'p2222222bbbb', name: 'z'}]};
    const coveredBlocks = compileOk('gandiScene.switchTo("p1111111aaaa");', {sceneMenus: covered});
    assert.match(print(coveredBlocks.blocks, 'js', covered), /switchTo\("p1111111aaaa"\)/);
    roundTrip(coveredBlocks.blocks, covered, 'name shadowed by an id');
    // 保留值：空串原样；可以回读
    const empty = compileOk('gandiScene.whenEnteredFrom("", () => { });');
    assert.match(print(empty.blocks), /whenEnteredFrom\(""/);
    roundTrip(empty.blocks, sceneMenus, 'any scene');
}

// ======================= 5. 悬空引用：保留原值，给警告 =======================
{
    // 已删除场景的残留（id 或 VM 替换成的名字）：积木表里直接存着
    const stale = compileDsl('gandiScene.switchTo("x");', {schema, autoLayout: false}).blocks;
    const staleId = Object.values(stale).find(b => b.opcode === 'gandiScene_menu_scenes');
    staleId.fields.scenes.value = 'deleted0000id';
    const text = print(stale);
    assert.match(text, /switchTo\("deleted0000id"\)/, 'dangling value printed as it is');
    // 带底重编：值没动 → 保留、warning、不报错、积木表逐字节一致
    const based = compile(text, {baseBlocks: stale});
    assert.deepEqual(based.diagnostics, []);
    assert.deepEqual(based.blocks, stale);
    assert.equal(based.warnings.filter(w => w.code === 'W_SCENE_REF_DANGLING').length, 1);
    assert.match(based.warnings.find(w => w.code === 'W_SCENE_REF_DANGLING').message, /deleted0000id/);
    // 改成一个不存在的新名字：报错（不是警告）
    assert.equal(compile(text.replace('deleted0000id', 'another'), {baseBlocks: stale}).diagnostics[0].code, 'E_UNKNOWN_SCENE');
    // 不带底（新页）写悬空引用：报错
    assert.equal(compile(text).diagnostics[0].code, 'E_UNKNOWN_SCENE');
    // 旧作品里直接存场景名：打印原样、带底保持（不悄悄换成 id），不带底解析成 id
    staleId.fields.scenes.value = '第二关';
    const named = print(stale);
    assert.match(named, /switchTo\("第二关"\)/);
    const keep = compile(named, {baseBlocks: stale});
    assert.deepEqual(keep.diagnostics, []);
    assert.deepEqual(keep.blocks, stale);
    assert.deepEqual(keep.warnings, []);
    assert.deepEqual(menuValues(compileOk(named).blocks), [B.id]);
}

// ======================= 6. 改名：引用的 id 不变，名字跟着变 =======================
{
    const written = compileOk('gandiScene.switchTo("第二关");\ngandiScene.runScenes(["HUD", "第一关"]);');
    const stored = menuValues(written.blocks);
    const renamed = {scenes: [A, {id: B.id, name: '终章'}, {id: C.id, name: '界面'}]};
    const after = print(written.blocks, 'js', renamed);
    assert.match(after, /switchTo\("终章"\)/);
    assert.match(after, /runScenes\(\["界面", "第一关"\]\)/);
    // 改名后原样写回：存档里的 id 一个字节没变
    const again = compileOk(after, {sceneMenus: renamed, baseBlocks: written.blocks});
    assert.deepEqual(again.blocks, written.blocks);
    assert.deepEqual(menuValues(again.blocks), stored);
    // 旧名字已经不存在：写旧名字报错
    assert.equal(compile('gandiScene.switchTo("第二关");', {sceneMenus: renamed}).diagnostics[0].code, 'E_UNKNOWN_SCENE');
    // 换名字交换：A 改叫 B 的旧名，B 改叫 A 的旧名
    const swapped = {scenes: [{id: A.id, name: '第二关'}, {id: B.id, name: '第一关'}, C]};
    const swappedText = print(written.blocks, 'js', swapped);
    assert.match(swappedText, /switchTo\("第一关"\)/);
    roundTrip(written.blocks, swapped, 'swapped names');
}

// ======================= 7. 往返：综合语料，两种风格 =======================
{
    const source = [
        'gandiScene.whenEnteredFrom("第一关", () => {',
        '    gandiScene.switchToWithParams("第二关", {关卡: 3, 难度: "hard"});',
        '});',
        'gandiScene.whenEnteredFrom("", () => {',
        '    gandiScene.runScenes(["HUD", "第二关", "第一关"]);',
        '    if (gandiScene.isCurrent("HUD")) {',
        '        gandiScene.stopScene("第二关");',
        '    }',
        '});'
    ].join('\n');
    const result = compileOk(source);
    roundTrip(result.blocks, sceneMenus, 'corpus');
    // 没有场景表的两条往返（旧调用方）同样无损
    roundTrip(compileOk(source, {sceneMenus: null}).blocks, null, 'no scene table');
}

// ======================= 8. 读和写之间场景改名：不静默改指 =======================
{
    // 读到 switchTo("第一关")（存的是 A 的 id）；之后 A 改名「序章」、B 改名「第一关」，没改过的块不能被解析成 B
    const first = compileOk('gandiScene.switchTo("第一关");');
    assert.deepEqual(menuValues(first.blocks), [A.id]);
    const text = print(first.blocks);
    const renamed = [{id: A.id, name: '序章'}, {id: B.id, name: '第一关'}, C];
    const result = compile(text, {baseBlocks: first.blocks, sceneMenus: {scenes: renamed}});
    assert.deepEqual(result.diagnostics, []);
    assert.ok(result.warnings.some(item => item.code === 'W_SCENE_RENAMED'), JSON.stringify(result.warnings));
    const warning = result.warnings.find(item => item.code === 'W_SCENE_RENAMED');
    assert.match(warning.message, new RegExp(A.id), 'names the scene the block pointed at');
    assert.match(warning.message, new RegExp(B.id), 'names the scene it now points at');
    // 没改名：不告警；字面量就是旧值（id）：不告警
    assert.deepEqual(compile(text, {baseBlocks: first.blocks}).warnings.filter(item => item.code === 'W_SCENE_RENAMED'), []);
    assert.deepEqual(compile(`gandiScene.switchTo("${A.id}");`, {baseBlocks: first.blocks, sceneMenus: {scenes: renamed}})
        .warnings.filter(item => item.code === 'W_SCENE_RENAMED'), []);
    // 新积木（没有旧值）不告警
    assert.deepEqual(compile('gandiScene.switchTo("第二关");').warnings.filter(item => item.code === 'W_SCENE_RENAMED'), []);
}

// ======================= 9. 匹配核心：和 agent 层 sceneRef.ts 行为一致 =======================
{
    const agent = await build({entryPoints: [path.join(here, '../../agent/sceneRef.ts')], outdir: path.join(here, '__bundle__'),
        bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
    const {matchScenes} = await load(agent.outputFiles[0]);
    const table = [{id: 'aaaa1111bbbb', name: 'Level 1'}, {id: 'aaaa2222cccc', name: 'level 1 '}, {id: 'bbbb3333', name: '第二关'},
        {id: 'cccc4444', name: ' '}, {id: 'dddd5555', name: 'Main'}, {id: 'dddd6666', name: 'main'}, {id: 'eeee7777', name: '1234'},
        {id: '1234abcd', name: 'numeric id'}];
    const keys = ['', ' ', '  ', 'Level 1', 'level 1', ' LEVEL 1 ', 'aaaa', 'aaaa1', 'aaaa1111bbbb', 'bbb', 'bbbb', '第二关', ' 第二关 ',
        'main', 'MAIN', 'Main', 'Ma', 'dddd', '1234', 'nope', 'cccc4444', '	', 'a'.repeat(30), undefined, null, 5];
    for (const key of keys) {
        const left = matchScenes(table, key);
        const right = refs.matchSceneRefs(table, key);
        assert.deepEqual([right.tier, right.matches.map(item => item.id)], [left.tier, left.matches.map(item => item.id)],
            `matchSceneRefs and sceneRef.matchScenes agree on ${JSON.stringify(key)}`);
    }
    // 空白名字的场景：打印写完整 id（名字解析不回自己），重编得到同一个 id
    const blank = [{id: 'cccc4444dddd', name: ' '}, A];
    const block = compileOk(`gandiScene.switchTo("cccc4444dddd");`, {sceneMenus: {scenes: blank}});
    assert.ok(print(block.blocks, 'js', {scenes: blank}).includes('switchTo("cccc4444dddd")'));
    roundTrip(block.blocks, {scenes: blank}, 'blank scene name');
}

console.log('Scene references: resolve/display, compile to id, errors, reporters unchecked, groups, print fallback, dangling, rename (warning + revision), matcher shared with sceneRef, round trips passed');
