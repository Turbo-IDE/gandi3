// guide scenes 里的设计模式骨架：从指南原文里把每个骨架抠出来，用真实编译器（真实 gandiScene schema 与场景表）编译，
// 打印回去再编、再打印，文字必须一字不差；测试套件骨架走 validateTestSuite 与断言语法检查。
// 指南里的骨架格式：一行 "   <label>.js:"（或 .json:），后面是缩进 7 格的代码行。
//
//   node src/agent/__tests__/sceneGuideSkeletons.mjs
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
const {projectGuides} = await import(new URL('../../../../cli/lib/project-guides.mjs', import.meta.url));
const require = createRequire(import.meta.url);
process.env.SCRATCH_VM_ROOT ??= path.resolve(root, '../vm');
const makeVM = require(path.resolve(process.env.SCRATCH_VM_ROOT, 'test/fixtures/make-test-vm'));
const coreSchema = JSON.parse(fs.readFileSync(path.join(root, 'src/dsl/core-schema.json'), 'utf8'));

const vm = makeVM();
await vm.loadProject(fs.readFileSync(path.resolve(process.env.SCRATCH_VM_ROOT, 'test/fixtures/default.sb3')));
await vm.extensionManager.loadExtensionURL('gandiScene');
const extensions = vm.runtime._blockInfo.map(category => ({id: category.id,
    blocks: (category.blocks ?? []).map(block => block.info ?? block), menus: category.menuInfo, version: category.version, url: category.url}));
const schema = {...coreSchema, ...exportSchema({Blocks: {}, Workspace: class { dispose() {} }}, extensions)};
const scenes = ['菜单', '第一关', '第二关', '第三关', '结算', 'HUD', '音乐', '存档']
    .map((name, i) => ({id: `scene${i}`.padEnd(8, '0') + 'abcdefghijkl', name}));
const sceneMenus = {scenes};

/** 指南里的骨架：{label, kind, code} */
const skeletons = [];
const lines = projectGuides.scenes.split('\n');
for (let i = 0; i < lines.length; i++) {
    const header = /^ {3}(\S.*\.(js|json)):$/.exec(lines[i]);
    if (!header) continue;
    const code = [];
    while (i + 1 < lines.length && /^ {7}/.test(lines[i + 1])) code.push(lines[++i].slice(7));
    skeletons.push({label: header[1], kind: header[2], code: code.join('\n')});
}
assert.ok(skeletons.length >= 8, `found ${skeletons.length} skeletons`);

let passed = 0;
for (const {label, kind, code} of skeletons) {
    if (kind === 'json') {
        const suite = validateTestSuite(JSON.parse(code));
        for (const entry of suite.cases) {
            for (const check of entry.checks) assert.equal(assertionSyntaxError(check), null, `${label}: ${check}`);
        }
        passed++;
        console.log(`PASS ${label} (test suite, ${suite.cases.length} cases)`);
        continue;
    }
    const result = compileDsl(code, {schema, autoLayout: false, sceneMenus});
    assert.deepEqual(result.diagnostics, [], `${label}\n${code}\n${JSON.stringify(result.diagnostics)}`);
    for (const style of ['js', 'blocks']) {
        const text = printDsl(result.blocks, false, {}, {}, schema, {}, {style, sceneMenus});
        const again = compileDsl(text, {schema, autoLayout: false, sceneMenus});
        assert.deepEqual(again.diagnostics, [], `${label} [${style}] reprint does not compile\n${text}`);
        assert.equal(printDsl(again.blocks, false, {}, {}, schema, {}, {style, sceneMenus}), text, `${label} [${style}] round trip`);
    }
    passed++;
    console.log(`PASS ${label}`);
}
// 写错场景名要被拒绝
assert.equal(compileDsl('gandiScene.switchTo("没有这一关");', {schema, autoLayout: false, sceneMenus}).diagnostics[0].code, 'E_UNKNOWN_SCENE');
console.log(`${passed} scene guide skeletons passed`);
vm.quit?.();
process.exit(0);
