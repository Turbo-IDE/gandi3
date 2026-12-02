// 读取路径：缺扩展自动安装（一次、不重复、带 installedExtensions）、没权限 / 找不到 / 不同意 / 超时退回只读预览、
// 逐页容错（搜索、概览、大纲）、大列表声明折叠与 full、折叠占位写回不改列表、F13（读很多页的总字节数）、
// 角色 folder 元信息与「角色多了没分组」的一次性提示。真 VM + 桩扩展库。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const {outputFiles} = await build({
    stdin: {contents: [
        "export {vmProjectSources, createVmResource, missingExtensionBlocks} from './vmProject.ts';",
        "export {VirtualFiles, FileError} from './virtualFiles.ts';",
        "export {searchFiles} from './fileQuery.ts';",
        "export {projectOutline} from './outline.ts';",
        "export {editFile} from './exactEdit.ts';",
        "export {ensureReadExtensions, collectExtensionNeeds, ReadExtensionState} from './readExtensions.ts';",
        "export {expandFoldedLists, foldedListsIn, shouldFoldList, foldedPlaceholder} from './foldedLists.ts';",
        "export {printDsl, compileDsl} from '@/dsl';",
        "export {installGandiAssetTypes} from '@/vm/gandiAssets';"
    ].join('\n'), resolveDir: path.resolve(here, '..'), loader: 'ts'},
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', alias: {'@': path.resolve(root, 'src')},
    define: {'import.meta.env.VITE_GANDI_ASSET_HOST': '""'},
    plugins: [{name: 'browser-render-stub', setup(b) {
        b.onResolve({filter: /sound2[/]audio[/]render$/}, () => ({path: 'sound2-render', external: true}));
    }}]
});
const api = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const {vmProjectSources, createVmResource, VirtualFiles, FileError, searchFiles, projectOutline, editFile,
    ensureReadExtensions, collectExtensionNeeds, ReadExtensionState, expandFoldedLists, foldedListsIn, shouldFoldList,
    printDsl, compileDsl, installGandiAssetTypes} = api;
const require = createRequire(import.meta.url);
const makeVM = require(path.resolve(root, '../vm/test/fixtures/make-test-vm'));
const coreSchema = JSON.parse(fs.readFileSync(path.resolve(root, 'src/dsl/core-schema.json'), 'utf8'));
let passed = 0;
const check = async (name, run) => {await run(); passed++; console.log(`PASS ${name}`);};

const vm = makeVM();
vm.runtime.gandi.supportedAssetTypes = installGandiAssetTypes(vm.runtime.storage);
await vm.loadProject(fs.readFileSync(path.resolve(root, '../vm/test/fixtures/default.sb3')));
// 当前 schema：装上扩展 = 往里加一条
let schema = coreSchema;
const dollySpec = {shape: 'command', inputs: {DIST: {type: 'number', shadowOpcode: 'math_number'}}, fields: {},
    parameters: ['DIST'], category: 'dollyPro'};
const files = new VirtualFiles(() => vmProjectSources(vm, {schema: () => schema}),
    (p, c, commitGuard) => createVmResource(vm, p, c, undefined, undefined, {schema: () => schema, commitGuard}));
const stage = vm.runtime.targets.find(t => t.isStage);
const sprite = vm.runtime.targets.find(t => t.isOriginal && !t.isStage);
const pageOf = async target => (await files.list()).find(f => f.kind === 'blocks' && f.id.startsWith(`blocks:${target.id}:`));
const spriteFile = (await files.list()).find(f => f.id === `sprite:${sprite.id}`);
const sceneDir = spriteFile.path.split('/').slice(0, 2).join('/');
const spriteDir = spriteFile.path.slice(0, -'sprite.json'.length);

/** 往角色里塞一块没装扩展的积木（编译器写不出来，只能像打开别人的作品那样直接放进积木表） */
const injectExtBlock = (target, opcode, value) => {
    const id = `ext-${opcode}`; const shadow = `${id}-n`;
    target.blocks._blocks[shadow] = {id: shadow, opcode: 'math_number', inputs: {}, fields: {NUM: {name: 'NUM', value}},
        next: null, parent: id, topLevel: false, shadow: true};
    target.blocks._blocks[id] = {id, opcode, inputs: {DIST: {name: 'DIST', block: shadow, shadow}}, fields: {}, next: null,
        parent: null, topLevel: true, shadow: false, x: 10, y: 20};
    target.blocks._scripts.push(id);
    target.blocks.resetCache();
};
const blocksJson = target => JSON.stringify(target.blocks._blocks);
const firstPage = await pageOf(sprite);
// 第二页：纯核心积木，扩展问题不该牵连它
await files.write(`${spriteDir}plain.js`, 'when.flagclicked(() => { motion.movesteps(1); });\n', null);
const plainPage = (await files.list()).find(f => f.path === `${spriteDir}plain.js`);
assert.ok(plainPage);
injectExtBlock(sprite, 'dollyPro_move', '5');
const sourceOf = id => files.source(id);

// ---------- 1. 缺扩展：页仍可读（只读预览），其余页不受影响 ----------
await check('missing extension: the page still reads as a preview, other pages are unaffected', async () => {
    const source = sourceOf(firstPage.id);
    assert.deepEqual([...source.extensionNeeds()], [['dollyPro', ['dollyPro_move']]]);
    assert.equal(sourceOf(plainPage.id).extensionNeeds().size, 0);
    const preview = await files.read(firstPage.id);
    assert.match(preview.content, /dollyPro\.move\(/);
    const plain = await files.read(plainPage.id);
    assert.match(plain.content, /motion\.movesteps\(1\)/);
    assert.equal(preview.content.includes('dollyPro'), true);
});

await check('search_files: a degraded page is flagged with its missing extensions, the rest is scanned normally', async () => {
    const adapter = {assertCurrent: () => files.assertCurrent(), sourceList: () => files.sourceList(),
        revisionNow: file => files.revisionNow(file), getProjectRevision: () => 'e1'};
    const result = await searchFiles(adapter, {query: 'movesteps', kind: 'blocks'});
    assert.ok(result.results.some(hit => hit.path === plainPage.path), 'plain page still searched');
    assert.deepEqual(result.degraded?.map(item => [item.id, item.missingExtensions]), [[firstPage.id, ['dollyPro']]]);
    // 没有降级页时不带这个字段
    const none = await searchFiles(adapter, {query: 'movesteps', prefix: plainPage.path});
    assert.equal(none.degraded, undefined);
});

await check('a page that cannot be printed at all is skipped with an error row, not a failed search', async () => {
    const adapter = {assertCurrent: () => {}, revisionNow: () => 'r', getProjectRevision: () => 'e1',
        sourceList: () => [
            {id: 'blocks:x:1', path: '/s/bad.js', kind: 'blocks', stamp: () => 'a', extensionNeeds: () => new Map(),
                get: () => {throw new FileError('E_UNKNOWN_BLOCK', 'Blocks not in the schema', '/s/bad.js',
                    {missing: [{opcode: 'zz_a', extension: 'zz', count: 1}]});}},
            {id: 'blocks:x:2', path: '/s/good.js', kind: 'blocks', stamp: () => 'b', extensionNeeds: () => new Map(),
                get: () => 'needle here'}]};
    const result = await searchFiles(adapter, {query: 'needle'});
    assert.equal(result.total, 1);
    assert.deepEqual(result.skipped.map(item => [item.path, item.reason, item.missingExtensions]), [['/s/bad.js', 'error', ['zz']]]);
    assert.equal(result.truncated, true, 'incomplete scan is explicit');
});

await check('project_outline: degraded scripts are marked, others unaffected, missingExtensions summarised', async () => {
    const outline = projectOutline(vm, schema, {pageSize: 200});
    assert.deepEqual(outline.missingExtensions, ['dollyPro']);
    const rows = outline.targets.flatMap(target => target.scripts);
    const bad = rows.find(row => row.degraded);
    assert.deepEqual(bad.missingExtensions, ['dollyPro']);
    assert.match(bad.summary, /dollyPro/);
    assert.ok(rows.some(row => !row.degraded));
});

await check('degraded preview is read-only: every write is rejected with E_DEGRADED_WRITE and nothing changes', async () => {
    const preview = await files.read(firstPage.id);
    const before = blocksJson(sprite);
    // check 也如实报：这次写入不会成功
    const checked = await files.check(firstPage.id);
    assert.equal(checked.valid, false);
    assert.ok(checked.diagnostics.some(item => item.code === 'E_DEGRADED_WRITE'), JSON.stringify(checked.diagnostics));
    const degraded = error => error.code === 'E_DEGRADED_WRITE' && error.details.missingExtensions.includes('dollyPro');
    // 原样写回、改别处、新写一块没装扩展的积木：一律拒绝
    await assert.rejects(files.write(firstPage.id, preview.content, preview.rev), degraded);
    await assert.rejects(files.write(firstPage.id, `${preview.content.trimEnd()}\nwhen.flagclicked(() => { motion.movesteps(2); });\n`, preview.rev), degraded);
    await assert.rejects(files.write(firstPage.id, `${preview.content.trimEnd()}\nghostExt.thing();\n`, preview.rev), degraded);
    // edit_file 先过检查：同一个错码，整次不提交
    await assert.rejects(editFile(files, {ref: firstPage.id, baseRev: preview.rev, edits: [{oldText: 'dollyPro.move', newText: 'dollyPro.move'}]}),
        error => error.code === 'E_CHECK' && JSON.stringify(error.details).includes('E_DEGRADED_WRITE'));
    assert.equal(blocksJson(sprite), before, 'block table byte-identical after the rejected writes');
    assert.equal((await files.read(firstPage.id)).rev, preview.rev, 'the page revision did not move');
    // 别的页（没有缺扩展积木）照常能写
    const plain = await files.read(plainPage.id);
    await files.write(plainPage.id, plain.content, plain.rev);
});

await check('rich preview (extension hat / reporter / C block) prints, and stays read-only (write rejected, table untouched)', async () => {
    const target = vm.runtime.targets.find(t => t.isOriginal && !t.isStage && t !== sprite) ?? stage;
    void target;
    const saved = {blocks: JSON.stringify(sprite.blocks._blocks), scripts: [...sprite.blocks._scripts]};
    const table = sprite.blocks._blocks;
    const mk = item => {table[item.id] = {inputs: {}, fields: {}, next: null, parent: null, topLevel: false, shadow: false, ...item};};
    mk({id: 'rh', opcode: 'rich_whenX', topLevel: true, x: 5, y: 6, next: 'rm', fields: {MODE: {name: 'MODE', value: 'fast'}}});
    mk({id: 'rm', opcode: 'motion_movesteps', parent: 'rh', next: 'rl', inputs: {STEPS: {name: 'STEPS', block: 'rr', shadow: 'rn1'}}});
    mk({id: 'rn1', opcode: 'math_number', parent: 'rm', shadow: true, fields: {NUM: {name: 'NUM', value: '10'}}});
    mk({id: 'rr', opcode: 'rich_value', parent: 'rm', inputs: {K: {name: 'K', block: 'rn2', shadow: 'rn2'}}});
    mk({id: 'rn2', opcode: 'text', parent: 'rr', shadow: true, fields: {TEXT: {name: 'TEXT', value: 'abc'}}});
    mk({id: 'rl', opcode: 'rich_loop', parent: 'rm', next: 'rt', inputs: {SUBSTACK: {name: 'SUBSTACK', block: 'rc', shadow: null},
        TIMES: {name: 'TIMES', block: 'rn3', shadow: 'rn3'}}});
    mk({id: 'rn3', opcode: 'math_number', parent: 'rl', shadow: true, fields: {NUM: {name: 'NUM', value: '3'}}});
    mk({id: 'rc', opcode: 'motion_turnright', parent: 'rl', inputs: {DEGREES: {name: 'DEGREES', block: 'rn4', shadow: 'rn4'}}});
    mk({id: 'rn4', opcode: 'math_number', parent: 'rc', shadow: true, fields: {NUM: {name: 'NUM', value: '15'}}});
    mk({id: 'rt', opcode: 'rich_end', parent: 'rl'});
    sprite.blocks._scripts.push('rh');
    sprite.blocks.resetCache();
    const read = await files.read(firstPage.id);
    assert.match(read.content, /rich\.loop\(\{ SUBSTACK: \(\) => \{/);
    const before = blocksJson(sprite);
    await assert.rejects(files.write(firstPage.id, read.content, read.rev), {code: 'E_DEGRADED_WRITE'});
    assert.equal(blocksJson(sprite), before);
    assert.deepEqual(new Set(sourceOf(firstPage.id).extensionNeeds().keys()), new Set(['dollyPro', 'rich']));
    // 还原：别的用例不受影响
    for (const id of Object.keys(table)) if (id.startsWith('r') && !JSON.parse(saved.blocks)[id]) delete table[id];
    sprite.blocks._scripts = saved.scripts;
    sprite.blocks.resetCache();
});

// ---------- 2. ensureReadExtensions：装一次、不重复、各种装不上 ----------
const entry = id => ({id, hidden: false});
const makeEnv = (overrides = {}) => {
    const log = {guard: 0, library: 0, approve: [], installs: [], checks: 0};
    const env = {
        guard: () => {log.guard++;},
        library: async () => {log.library++; return {entries: [entry('dollyPro'), entry('other')], loaded: new Set(['music'])};},
        install: async item => {log.installs.push(item.id); if (item.id === 'dollyPro') schema = {...coreSchema, dollyPro_move: dollySpec}; return true;},
        approve: async ids => {log.approve.push(ids); return true;},
        check: () => {log.checks++;},
        ...overrides
    };
    return {env, log};
};

await check('auto install: installs once for the whole read, reports installed, then a second read installs nothing', async () => {
    const state = new ReadExtensionState();
    const {env, log} = makeEnv();
    const needs = collectExtensionNeeds(files.sourceList());
    assert.deepEqual([...needs.keys()], ['dollyPro']);
    const report = await ensureReadExtensions(needs, env, state);
    assert.deepEqual(report, {installed: ['dollyPro'], missing: []});
    assert.deepEqual(log.installs, ['dollyPro']);
    assert.deepEqual(log.approve, [['dollyPro']]);
    assert.deepEqual(state.installedLog, ['dollyPro']);
    // 装上后 schema 有了这块积木：页是正式写法，不再缺扩展
    assert.equal(collectExtensionNeeds(files.sourceList()).size, 0);
    const again = await ensureReadExtensions(collectExtensionNeeds(files.sourceList()), env, state);
    assert.deepEqual(again, {installed: [], missing: []});
    assert.deepEqual(log.installs, ['dollyPro'], 'no second install');
    const read = await files.read(firstPage.id);
    assert.match(read.content, /dollyPro\.move\(5\)/);
});

await check('after install the page round-trips: writing it back keeps the extension block', async () => {
    const read = await files.read(firstPage.id);
    const before = sprite.blocks._blocks['ext-dollyPro_move'];
    const written = await files.write(firstPage.id, read.content, read.rev);
    assert.equal(written.normalizedEqualsInput, true);
    const after = sprite.blocks._blocks['ext-dollyPro_move'];
    assert.equal(after.opcode, 'dollyPro_move');
    assert.equal(sprite.blocks._blocks[after.inputs.DIST.block].fields.NUM.value, sprite.blocks._blocks[before.inputs.DIST.block]?.fields.NUM.value ?? '5');
    assert.deepEqual(Object.keys(sprite.blocks._blocks).filter(id => sprite.blocks._blocks[id].opcode === 'dollyPro_move').length, 1);
});

const needsDolly = new Map([['dollyPro', ['dollyPro_move']], ['ghostExt', ['ghostExt_x']]]);
await check('no permission: nothing is installed, every extension is reported E_PERM (not cached)', async () => {
    const {env, log} = makeEnv({guard: () => {throw new FileError('E_PERM', 'collab: edit.project');}});
    const state = new ReadExtensionState();
    const report = await ensureReadExtensions(needsDolly, env, state);
    assert.deepEqual(log.installs, []);
    assert.equal(log.library, 0, 'library is not even queried');
    assert.deepEqual(report.missing.map(item => [item.extension, item.code, item.blocks]),
        [['dollyPro', 'E_PERM', ['dollyPro_move']], ['ghostExt', 'E_PERM', ['ghostExt_x']]]);
    assert.equal(state.failures.size, 0, 'permissions can change: not remembered');
});

await check('not in the library: E_EXTENSION with the missing blocks, the installable ones still install', async () => {
    const {env, log} = makeEnv();
    const state = new ReadExtensionState();
    const report = await ensureReadExtensions(needsDolly, env, state);
    assert.deepEqual(report.installed, ['dollyPro']);
    assert.deepEqual(report.missing.map(item => [item.extension, item.code, item.blocks]), [['ghostExt', 'E_EXTENSION', ['ghostExt_x']]]);
    assert.match(report.missing[0].reason, /not in the extension library/);
    // 记住了：连着读不会再去问库
    const libraryCalls = log.library;
    const second = await ensureReadExtensions(new Map([['ghostExt', ['ghostExt_x']]]), env, state);
    assert.equal(log.library, libraryCalls);
    assert.equal(second.missing[0].code, 'E_EXTENSION');
});

await check('user declines: E_APPROVAL, nothing installed, remembered so the dialog is not repeated', async () => {
    const {env, log} = makeEnv({approve: async ids => {log_approve.push(ids); return false;}});
    const log_approve = [];
    const state = new ReadExtensionState();
    const report = await ensureReadExtensions(new Map([['dollyPro', ['dollyPro_move']]]), env, state);
    assert.deepEqual([report.installed, report.missing.map(item => item.code)], [[], ['E_APPROVAL']]);
    await ensureReadExtensions(new Map([['dollyPro', ['dollyPro_move']]]), env, state);
    assert.equal(log_approve.length, 1);
    assert.deepEqual(log.installs, []);
});

await check('install failure and timeout: E_INSTALL, the read is not failed', async () => {
    const failing = makeEnv({install: async () => {throw new Error('network down');}});
    const failed = await ensureReadExtensions(new Map([['dollyPro', ['dollyPro_move']]]), failing.env, new ReadExtensionState());
    assert.deepEqual(failed.missing.map(item => [item.code, item.reason]), [['E_INSTALL', 'network down']]);
    const hanging = makeEnv({install: () => new Promise(() => {}), timeoutMs: 30});
    const started = Date.now();
    const timedOut = await ensureReadExtensions(new Map([['dollyPro', ['dollyPro_move']]]), hanging.env, new ReadExtensionState());
    assert.ok(Date.now() - started < 2000);
    assert.equal(timedOut.missing[0].code, 'E_INSTALL');
    assert.match(timedOut.missing[0].reason, /timed out/);
});

await check('cancellation is not swallowed as an install failure', async () => {
    let cancelled = false;
    const {env} = makeEnv({check: () => {if (cancelled) throw new FileError('E_CANCELLED', 'cancelled');},
        install: async () => {cancelled = true; throw new Error('aborted');}});
    await assert.rejects(ensureReadExtensions(new Map([['dollyPro', ['dollyPro_move']]]), env, new ReadExtensionState()),
        {code: 'E_CANCELLED'});
});

// ---------- 3. 折叠大列表 ----------
const bigSprite = Array.from({length: 300}, (_, i) => `sprite-item-${i}`);
const bigStage = Array.from({length: 120}, (_, i) => `stage-item-${i}`);
sprite.createVariable('list-big', 'BigSpriteList', 'list', false, true);
sprite.variables['list-big'].value = [...bigSprite];
stage.createVariable('list-stage', 'BigStageList', 'list', false, true);
stage.variables['list-stage'].value = [...bigStage];
sprite.createVariable('list-small', 'SmallList', 'list', false, true);
sprite.variables['list-small'].value = ['a', 'b', 'c'];
const listValues = () => JSON.stringify([sprite.variables['list-big'].value, stage.variables['list-stage'].value,
    sprite.variables['list-small'].value]);
const listsBefore = listValues();

// DSL 只声明本页用到的列表：先让第一页真的引用这三个列表（项目数），折叠断言才有声明行可读
const referenced = 'const big = sprite.list("BigSpriteList", []);\nconst wide = stage.list("BigStageList", []);\n' +
    'const small = sprite.list("SmallList", []);\n' +
    'when.flagclicked(() => { motion.movesteps(big.length + wide.length + small.length); });\n';
{
    const base = await files.read(firstPage.id);
    await files.write(firstPage.id, `${base.content.trimEnd()}\n${referenced}`, base.rev);
    assert.equal(listValues(), listsBefore, 'declaring existing lists never touches their values');
}

await check('read folds big list declarations, small ones stay, full: true returns everything with the same rev', async () => {
    const folded = await files.read(firstPage.id);
    assert.match(folded.content, /sprite\.list\("BigSpriteList", \[\/\* 300 items \*\/\]\)/);
    assert.match(folded.content, /stage\.list\("BigStageList", \[\/\* 120 items \*\/\]\)/);
    assert.match(folded.content, /sprite\.list\("SmallList", \["a","b","c"\]\)/);
    assert.ok(!folded.content.includes('sprite-item-299'));
    const full = await files.read(firstPage.id, {full: true});
    assert.ok(full.content.includes('sprite-item-299') && full.content.includes('stage-item-119'));
    assert.equal(full.rev, folded.rev, 'a view, not a different file state');
    assert.ok(full.size > folded.size * 3);
    // 折叠视图的大小才是列文件报的大小
    const listed = (await files.list()).find(f => f.id === firstPage.id);
    assert.equal(listed.size, folded.size);
    // 列表值本身没动
    assert.equal(listValues(), listsBefore);
});

await check('writing the folded text back keeps the lists exactly (placeholder = keep the current value)', async () => {
    const folded = await files.read(firstPage.id);
    const edited = `${folded.content.trimEnd()}\nwhen.flagclicked(() => { motion.movesteps(9); });\n`;
    const checked = await files.check(firstPage.id, edited);
    assert.equal(checked.valid, true, JSON.stringify(checked.diagnostics));
    const written = await files.write(firstPage.id, edited, folded.rev);
    assert.equal(listValues(), listsBefore, 'lists untouched');
    // 新加的脚本没写 @at，规范化后会多一行位置；差别只能在那里，不能在列表声明上
    assert.ok(!written.firstDifference || !/\.list\(/.test(written.firstDifference.input), JSON.stringify(written.firstDifference));
    const unchanged = await files.read(firstPage.id);
    const same = await files.write(firstPage.id, unchanged.content, unchanged.rev);
    assert.equal(same.normalizedEqualsInput, true, 'folded input compared against the full print');
    assert.equal(listValues(), listsBefore);
    assert.match((await files.read(firstPage.id, {full: true})).content, /movesteps\(9\)/);
    assert.equal(sprite.variables['list-big'].value.length, 300);
});

await check('edit_file works on the folded text and keeps the lists', async () => {
    const folded = await files.read(firstPage.id);
    const result = await editFile(files, {ref: firstPage.id, baseRev: folded.rev,
        edits: [{oldText: 'movesteps(9)', newText: 'movesteps(10)'}]});
    assert.equal(result.committed, true);
    assert.equal(listValues(), listsBefore);
    assert.match((await files.read(firstPage.id)).content, /movesteps\(10\)/);
});

await check('placeholder for a list that does not exist is rejected, never created empty', async () => {
    const folded = await files.read(firstPage.id);
    const edited = `${folded.content.trimEnd()}\nconst ghost = sprite.list("ghost", [/* 50 items */]);\n`;
    const checked = await files.check(firstPage.id, edited);
    assert.equal(checked.valid, false);
    assert.ok(checked.diagnostics.some(item => item.code === 'E_FOLDED_LIST'));
    await assert.rejects(files.write(firstPage.id, edited, folded.rev),
        error => error.code === 'E_DSL' && error.details.some(item => item.code === 'E_FOLDED_LIST'));
    assert.ok(!Object.values(sprite.variables).some(variable => variable.name === 'ghost'));
    // 占位写在别的位置（不是列表声明）也拒绝
    const stray = `${folded.content.trimEnd()}\nconst x = sprite.variable("x", [/* 3 items */]);\n`;
    assert.equal((await files.check(firstPage.id, stray)).valid, false);
    // 新建一页带占位：指向已有列表就能保持，指向不存在的列表拒绝
    await assert.rejects(files.write(`${spriteDir}newpage.js`, 'const g = sprite.list("ghost", [/* 9 items */]);\nwhen.flagclicked(() => { motion.movesteps(1); });\n', null),
        error => error.code === 'E_DSL' && error.details.some(item => item.code === 'E_FOLDED_LIST'));
    await files.write(`${spriteDir}newpage.js`, 'const g = sprite.list("BigSpriteList", [/* 300 items */]);\nwhen.flagclicked(() => { motion.movesteps(1); });\n', null);
    assert.equal(listValues(), listsBefore);
});

await check('a real array in place of the placeholder follows the F4 rule: existing list keeps its value, with a note', async () => {
    const folded = await files.read(firstPage.id);
    const edited = folded.content.replace('[/* 300 items */]', '["x", "y"]');
    assert.notEqual(edited, folded.content);
    const written = await files.write(firstPage.id, edited, folded.rev);
    assert.equal(listValues(), listsBefore, 'existing list: the initial value is ignored');
    assert.ok((written.notes ?? []).some(note => /BigSpriteList already exists; the initial value is ignored/.test(note)), JSON.stringify(written.notes));
});

await check('pure helpers: thresholds, expand line numbers and stray placeholders', async () => {
    assert.equal(shouldFoldList(Array.from({length: 21}, () => 1)), true);
    assert.equal(shouldFoldList(Array.from({length: 20}, () => 1)), false);
    assert.equal(shouldFoldList(['x'.repeat(3000)]), true, 'few but huge items fold by bytes');
    assert.equal(shouldFoldList([]), false);
    const text = 'const a = stage.list("A \\"q\\"", [/* 40 items */]);\nconst b = sprite.list("B", [/* 21 items */]);\n';
    assert.deepEqual(foldedListsIn(text).map(ref => [ref.scope, ref.name, ref.count, ref.line]), [['stage', 'A "q"', 40, 1], ['sprite', 'B', 21, 2]]);
    const out = expandFoldedLists(text, (scope, name) => scope === 'stage' && name === 'A "q"' ? [1, 2] : undefined);
    assert.equal(out.text.split('\n')[0], 'const a = stage.list("A \\"q\\"", [1,2]);');
    assert.deepEqual(out.unresolved.map(item => [item.name, item.line]), [['B', 2]]);
    assert.equal(expandFoldedLists('motion.movesteps(1);', () => undefined).expanded, 0);
    // 打印器选项：不折叠时是完整数组。只声明本页用到的列表，所以先编一页引用它的脚本（按名字解析到已有列表）
    const bigList = {id: 'l', name: 'L', type: 'list', value: Array.from({length: 30}, (_, i) => i)};
    const used = compileDsl('when.flagclicked(() => { motion.movesteps(L.length); });',
        {schema: coreSchema, autoLayout: false, variables: {stage: {L: [{id: 'l', type: 'list'}]}}});
    assert.deepEqual(used.diagnostics, []);
    const lists = {stage: [bigList], sprite: []};
    const plain = printDsl(used.blocks, false, {}, {}, coreSchema, lists);
    assert.match(plain, /stage\.list\("L", \[0,1,2/);
    const foldedPrint = printDsl(used.blocks, false, {}, {}, coreSchema, lists, {foldLists: {maxItems: 20, maxBytes: 2048}});
    assert.match(foldedPrint, /\[\/\* 30 items \*\/\]/);
    // 没被引用的大列表根本不声明（比折叠占位还小）
    const unused = printDsl({}, false, {}, {}, coreSchema, lists);
    assert.ok(!/\.list\(/.test(unused), unused);
});

// ---------- 4. F13：读很多页的总字节数 ----------
await check('F13: reading many pages with big lists costs a fraction of the unabridged bytes', async () => {
    for (let i = 0; i < 4; i++) {
        stage.createVariable(`wide-${i}`, `Wide${i}`, 'list', false, true);
        stage.variables[`wide-${i}`].value = Array.from({length: 2000}, (_, n) => `row-${i}-${n}-xxxxxxxxxxxx`);
    }
    for (let i = 0; i < 25; i++) {
        // 每页引用四个大列表（只声明本页用到的）：不折叠时每页都带上全部条目
        const declared = [0, 1, 2, 3].map(n => `const wide${n} = stage.list("Wide${n}", []);\n`).join('');
        await files.write(`${spriteDir}bulk${i}.js`, `${declared}when.flagclicked(() => { motion.movesteps(${i} + wide0.length + wide1.length + wide2.length + wide3.length); });\n`, null);
    }
    // 没引用任何列表的页根本不声明列表：比带折叠占位的页更小
    const untouched = await files.read(plainPage.id);
    assert.ok(!/\.list\(/.test(untouched.content), untouched.content);
    assert.ok(untouched.size < (await files.read((await files.list()).find(f => f.path === `${spriteDir}bulk0.js`).id)).size);
    const pages = (await files.list()).filter(f => f.kind === 'blocks');
    assert.ok(pages.length >= 28, `pages=${pages.length}`);
    let foldedBytes = 0; let fullBytes = 0;
    const startedFolded = performance.now();
    for (const page of pages) foldedBytes += (await files.read(page.id)).size;
    const foldedMs = performance.now() - startedFolded;
    const startedFull = performance.now();
    for (const page of pages) fullBytes += (await files.read(page.id, {full: true})).size;
    const fullMs = performance.now() - startedFull;
    assert.ok(foldedBytes * 20 < fullBytes, `folded ${foldedBytes} vs full ${fullBytes}`);
    console.log(`  F13 ${pages.length} pages: ${foldedBytes} bytes (${foldedMs.toFixed(0)} ms) folded vs ${fullBytes} bytes (${fullMs.toFixed(0)} ms) full`);
    // 搜索走折叠视图：一遍扫描的字符数同样大幅下降
    const adapter = {assertCurrent: () => files.assertCurrent(), sourceList: () => files.sourceList(),
        revisionNow: file => files.revisionNow(file), getProjectRevision: () => 'e2'};
    const scanned = await searchFiles(adapter, {query: 'movesteps', kind: 'blocks'});
    assert.ok(scanned.scannedChars * 20 < fullBytes, `scanned ${scanned.scannedChars} chars`);
    assert.equal(scanned.skipped.length, 0);
});

// ---------- 5. 角色 folder 元信息与分组提示 ----------
await check('sprite folder metadata, and a one-off grouping hint once the project has more than 10 sprites', async () => {
    const sprites = () => vm.runtime.targets.filter(t => t.isOriginal && !t.isStage).length;
    const grouped = await files.write(`${sceneDir}/Bat/sprite.json`, JSON.stringify({name: 'Enemies//Bat'}), null);
    assert.equal(grouped.folder, 'Enemies');
    assert.equal(grouped.hint, undefined);
    const listed = await files.list();
    assert.equal(listed.find(f => f.id === grouped.id).folder, 'Enemies');
    assert.equal(listed.find(f => f.id === spriteFile.id).folder, undefined, 'ungrouped sprites carry no folder');
    assert.equal((await files.read(grouped.id)).folder, 'Enemies');
    let created = 0; let hinted = 0;
    while (sprites() < 12) {
        const made = await files.write(`${sceneDir}/Cat${created}/sprite.json`, JSON.stringify({name: `Cat${created++}`}), null);
        assert.equal(made.hint !== undefined, sprites() > 10, `sprites=${sprites()}`);
        if (made.hint) {hinted++; assert.ok(made.hint.includes('group//name'));}
    }
    assert.ok(hinted >= 1);
    const eleventh = await files.write(`${sceneDir}/Dog/sprite.json`, JSON.stringify({name: 'Dog'}), null);
    assert.ok(eleventh.hint.includes('group//name'));
    const hintedGrouped = await files.write(`${sceneDir}/Cow/sprite.json`, JSON.stringify({name: 'Farm//Cow'}), null);
    assert.equal(hintedGrouped.hint, undefined, 'a grouped name needs no advice');
    // 一次性：再读这个角色不带提示
    assert.equal((await files.read(eleventh.id)).hint, undefined);
});

console.log(`${passed} read/fold/extension checks passed`);
