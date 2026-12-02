// guide examples：从指南原文里抠出每个示例，用真实编译器编译（无诊断）、打印回去再编再打印一字不差；
// 「想写什么就看哪里」索引表里引用的主题、命令和骨架名必须真实存在；错误码速查里的每个码必须在源码里出现。
// 标签约定：一行 "   <前缀> <路径>.js:"（或 .json:），后面是缩进 7 格的代码行。
//   Shooter  核心积木           Backpack  线上版和集市版都要过的高级数据结构
//   Levels   多场景（真实 gandiScene schema 与场景表；.json 是测试套件）
//   Market   只在集市版（test.moreDataTypes）夹具下编译
// 集市版 / 线上版夹具缺失时跳过相应骨架并打印 SKIP。
//
//   node src/agent/__tests__/examplesGuideSkeletons.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const built = await build({
    stdin: {contents: [
        "export {compileDsl, printDsl, exportSchema} from '@/dsl';",
        "export {validateTestSuite} from './testSuite.ts';",
        "export {assertionSyntaxError} from './assertionSyntax.ts';"
    ].join('\n'), resolveDir: path.resolve(here, '..'), loader: 'ts'},
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', alias: {'@': path.resolve(root, 'src')},
    define: {'import.meta.env.VITE_GANDI_ASSET_HOST': '""'}
});
const {compileDsl, printDsl, exportSchema, validateTestSuite, assertionSyntaxError} =
    await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`);
const cli = new URL('../../../../cli/lib/', import.meta.url);
const {projectGuides, commandHelp} = await import(new URL('project-guides.mjs', cli));
const {guides} = await import(new URL('guides.mjs', cli));
const require = createRequire(import.meta.url);
process.env.SCRATCH_VM_ROOT ??= path.resolve(root, '../vm');
const coreSchema = JSON.parse(fs.readFileSync(path.join(root, 'src/dsl/core-schema.json'), 'utf8'));
const emptyBlockly = {Blocks: {}, Workspace: class { dispose() {} }};

// ---- schema：核心 / 线上版 / 集市版（静态 getInfo 夹具）/ 场景（真实 VM 装 gandiScene） ----
const readFixture = name => {
    const file = path.join(root, 'src/dsl/__tests__/fixtures', name);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
};
const schemaFrom = (id, fixture) => fixture ?
    {...coreSchema, ...exportSchema(emptyBlockly, [{id, blocks: fixture.blocks, menus: fixture.menus}])} : null;
const legacySchema = schemaFrom('moreDataTypes', readFixture('moreDataTypes-getInfo.json'));
const marketSchema = schemaFrom('test.moreDataTypes', readFixture('moreDataTypes-market-getInfo.json'));
let sceneSchema = null;
let vm = null;
const makeVMPath = path.resolve(process.env.SCRATCH_VM_ROOT, 'test/fixtures/make-test-vm.js');
if (fs.existsSync(makeVMPath)) {
    vm = require(makeVMPath)();
    await vm.loadProject(fs.readFileSync(path.resolve(process.env.SCRATCH_VM_ROOT, 'test/fixtures/default.sb3')));
    await vm.extensionManager.loadExtensionURL('gandiScene');
    const extensions = vm.runtime._blockInfo.map(category => ({id: category.id,
        blocks: (category.blocks ?? []).map(block => block.info ?? block), menus: category.menuInfo, version: category.version, url: category.url}));
    sceneSchema = {...coreSchema, ...exportSchema(emptyBlockly, extensions)};
}
const scenes = ['菜单', '关卡', '结算', '音乐'].map((name, i) => ({id: `scene${i}`.padEnd(8, '0') + 'abcdefghijkl', name}));
const sceneMenus = {scenes};

const text = projectGuides.examples;
assert.equal(typeof text, 'string', 'projectGuides.examples exists');
assert.equal(guides.examples, text, 'guides.examples is the same text');
assert.ok(!/\$\{|`|undefined|\[object Object\]/.test(text), 'no unreplaced placeholders');

// ---- 骨架 ----
const skeletons = [];
const lines = text.split('\n');
for (let i = 0; i < lines.length; i++) {
    const header = /^ {3}(\S.*\.(js|json)):$/.exec(lines[i]);
    if (!header) continue;
    const code = [];
    while (i + 1 < lines.length && /^ {7}/.test(lines[i + 1])) code.push(lines[++i].slice(7));
    skeletons.push({label: header[1], kind: header[2], code: code.join('\n')});
}
assert.ok(skeletons.length >= 14, `found ${skeletons.length} skeletons`);
const prefixes = ['Shooter', 'Backpack', 'Levels', 'Market'];
for (const prefix of prefixes) {
    assert.ok(skeletons.some(item => item.label.startsWith(`${prefix} `)), `${prefix} example present`);
    const total = skeletons.filter(item => item.label.startsWith(`${prefix} `))
        .reduce((sum, item) => sum + item.code.split('\n').length, 0);
    assert.ok(total <= 80, `${prefix} example has ${total} code lines (limit 80)`);
}

const check = (label, code, schema, version, menus) => {
    const options = {schema, autoLayout: false, ...(menus ? {sceneMenus: menus} : {})};
    const result = compileDsl(code, options);
    assert.deepEqual(result.diagnostics, [], `${label} [${version}]\n${code}\n${JSON.stringify(result.diagnostics)}`);
    for (const style of ['js', 'blocks']) {
        const printOptions = {style, ...(menus ? {sceneMenus: menus} : {})};
        const printed = printDsl(result.blocks, false, {}, {}, schema, {}, printOptions);
        const again = compileDsl(printed, options);
        assert.deepEqual(again.diagnostics, [], `${label} [${version}/${style}] reprint does not compile\n${printed}`);
        assert.equal(printDsl(again.blocks, false, {}, {}, schema, {}, printOptions), printed, `${label} [${version}/${style}] round trip`);
    }
};

let passed = 0;
for (const {label, kind, code} of skeletons) {
    if (kind === 'json') {
        const suite = validateTestSuite(JSON.parse(code));
        for (const entry of suite.cases) {
            for (const item of entry.checks) assert.equal(assertionSyntaxError(item), null, `${label}: ${item}`);
        }
        passed++;
        console.log(`PASS ${label} (test suite, ${suite.cases.length} cases)`);
        continue;
    }
    const prefix = label.split(' ')[0];
    const targets = {
        Shooter: [['core', coreSchema]],
        Backpack: [['legacy', legacySchema], ['market', marketSchema]],
        Market: [['market', marketSchema]],
        Levels: [['scene', sceneSchema, sceneMenus]]
    }[prefix];
    assert.ok(targets, `${label}: unknown example prefix`);
    for (const [version, schema, menus] of targets) {
        if (!schema) { console.log(`SKIP ${label} [${version}] (fixture missing)`); continue; }
        check(label, code, schema, version, menus);
        passed++;
        console.log(`PASS ${label} [${version}]`);
    }
}

// ---- 索引表：主题 / 命令 / 骨架名必须真实存在 ----
const start = lines.findIndex(line => line.startsWith('1. Index'));
const end = lines.findIndex(line => line.startsWith('2. Complete examples'));
assert.ok(start >= 0 && end > start, 'index section found');
const entries = lines.slice(start + 1, end).filter(line => line.startsWith('- '));
assert.ok(entries.length >= 20, `${entries.length} index entries`);
const everyGuide = Object.values(guides).join('\n');
const seenTopics = new Set();
for (const line of entries) {
    const match = /^- (.+?) -> (?:guide (\S+)|gandi (\S+)) \| (.+?) \| (.+)$/.exec(line);
    assert.ok(match, `index entry shape: ${line}`);
    const [, task, topic, command, names, point] = match;
    if (topic) {
        assert.ok(Object.hasOwn(guides, topic), `${task}: guide ${topic} exists`);
        seenTopics.add(topic);
    } else {
        assert.ok(Object.hasOwn(commandHelp, command), `${task}: gandi ${command} exists`);
    }
    assert.ok(point.length > 10, `${task}: has a point`);
    if (names === '-') continue;
    for (const name of names.split(', ')) assert.ok(everyGuide.includes(name), `${task}: skeleton "${name}" exists in a guide`);
    if (topic && topic !== 'examples') {
        // 指向某主题时，至少一个骨架名要在那个主题（或本指南的示例标签）里
        assert.ok(names.split(', ').some(name => guides[topic].includes(name) || text.includes(`   ${name}:`)),
            `${task}: no skeleton found in guide ${topic}: ${names}`);
    }
}
for (const topic of ['project', 'variables', 'syntax', 'procedures', 'data-structures', 'scenes', 'extensions', 'testing', 'performance']) {
    assert.ok(seenTopics.has(topic), `index covers guide ${topic}`);
}
for (const pattern of 'ABCDEF') assert.ok(entries.some(line => line.includes(`Pattern ${pattern}`)), `index covers Pattern ${pattern}`);
assert.ok(commandHelp.guide.includes('examples'), 'commandHelp.guide lists examples');

// ---- 错误码速查：每个码都要在源码里出现 ----
const errorStart = lines.findIndex(line => line.startsWith('4. Error codes'));
const errorLines = lines.slice(errorStart + 1).filter(line => line.startsWith('- '));
assert.ok(errorLines.length >= 18, `${errorLines.length} error code lines`);
const sourceFiles = [];
const walk = dir => {
    for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            if (entry.name !== '__tests__' && entry.name !== 'node_modules') walk(full);
        } else if (/\.(ts|tsx|mjs)$/.test(entry.name)) sourceFiles.push(full);
    }
};
walk(path.join(root, 'src/dsl'));
walk(path.join(root, 'src/agent'));
sourceFiles.push(path.join(root, '../cli/bin/gandi.mjs'));
const sources = sourceFiles.map(file => fs.readFileSync(file, 'utf8')).join('\n');
const codes = new Set(errorLines.flatMap(line => line.match(/\b[EW]_[A-Z_]+\b/g) ?? []));
for (const code of codes) assert.ok(sources.includes(code), `error code ${code} appears in the sources`);
// 正文其他地方提到的码也要真实存在
for (const code of new Set(text.match(/\b[EW]_[A-Z][A-Z_]+\b/g))) assert.ok(sources.includes(code), `error code ${code} appears in the sources`);
for (const code of ['E_UNKNOWN_VAR', 'E_AMBIGUOUS_VAR', 'E_SLOT_TYPE', 'E_DEGRADED_WRITE', 'E_MDT_MISSING', 'E_MDT_RECEIVER',
    'E_UNKNOWN_SCENE', 'E_PARAM_SHADOWED', 'W_GANDI_ONLY']) assert.ok(codes.has(code), `quick table lists ${code}`);

console.log(`${passed} examples guide skeleton checks, ${entries.length} index entries, ${codes.size} error codes passed`);
vm?.quit?.();
process.exit(0);
