// guide data-structures 里的骨架：从指南原文抠出每个骨架，用真实编译器（高级数据结构的静态 getInfo 夹具）编译，
// 打印回去再编、再打印，文字必须一字不差。标签以 market- 开头的骨架只用集市版（test.moreDataTypes）夹具，
// 其余骨架在线上版（moreDataTypes）和集市版两套 schema 下都要通过。夹具缺失时跳过并打印 SKIP。
// 指南里的骨架格式：一行 "   <label>.js:"，后面是缩进 7 格的代码行。
//
//   node src/agent/__tests__/dataStructuresGuideSkeletons.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../../..');
const built = await build({
    stdin: {contents: "export {compileDsl, printDsl, exportSchema} from '@/dsl';", resolveDir: path.resolve(here, '..'), loader: 'ts'},
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', alias: {'@': path.resolve(root, 'src')},
    define: {'import.meta.env.VITE_GANDI_ASSET_HOST': '""'}
});
const {compileDsl, printDsl, exportSchema} =
    await import(`data:text/javascript;base64,${Buffer.from(built.outputFiles[0].contents).toString('base64')}`);
const {projectGuides} = await import(new URL('../../../../cli/lib/project-guides.mjs', import.meta.url));
const coreSchema = JSON.parse(fs.readFileSync(path.join(root, 'src/dsl/core-schema.json'), 'utf8'));
const fixtureDir = path.join(root, 'src/dsl/__tests__/fixtures');
const readFixture = name => {
    const file = path.join(fixtureDir, name);
    return fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
};
const emptyBlockly = {Blocks: {}, Workspace: class { dispose() {} }};
const schemaFrom = (id, fixture) => fixture ? {...coreSchema, ...exportSchema(emptyBlockly, [{id, blocks: fixture.blocks, menus: fixture.menus}])} : null;
const legacySchema = schemaFrom('moreDataTypes', readFixture('moreDataTypes-getInfo.json'));
const marketSchema = schemaFrom('test.moreDataTypes', readFixture('moreDataTypes-market-getInfo.json'));

/** 指南里的骨架：{label, code} */
const skeletons = [];
const lines = projectGuides['data-structures'].split('\n');
for (let i = 0; i < lines.length; i++) {
    const header = /^ {3}(\S.*\.js):$/.exec(lines[i]);
    if (!header) continue;
    const code = [];
    while (i + 1 < lines.length && /^ {7}/.test(lines[i + 1])) code.push(lines[++i].slice(7));
    skeletons.push({label: header[1], code: code.join('\n')});
}
assert.ok(skeletons.length >= 6, `found ${skeletons.length} skeletons`);

const check = (label, code, schema, version) => {
    const result = compileDsl(code, {schema, autoLayout: false});
    assert.deepEqual(result.diagnostics, [], `${label} [${version}]\n${code}\n${JSON.stringify(result.diagnostics)}`);
    for (const style of ['js', 'blocks']) {
        const text = printDsl(result.blocks, false, {}, {}, schema, {}, {style});
        const again = compileDsl(text, {schema, autoLayout: false});
        assert.deepEqual(again.diagnostics, [], `${label} [${version}/${style}] reprint does not compile\n${text}`);
        assert.equal(printDsl(again.blocks, false, {}, {}, schema, {}, {style}), text, `${label} [${version}/${style}] round trip`);
    }
};

let passed = 0;
for (const {label, code} of skeletons) {
    const marketOnly = label.startsWith('market-');
    const targets = marketOnly ? [['market', marketSchema]] : [['legacy', legacySchema], ['market', marketSchema]];
    for (const [version, schema] of targets) {
        if (!schema) { console.log(`SKIP ${label} [${version}] (fixture missing)`); continue; }
        check(label, code, schema, version);
        passed++;
        console.log(`PASS ${label} [${version}]`);
    }
}
console.log(`${passed} data-structures guide skeleton checks passed`);
process.exit(0);
