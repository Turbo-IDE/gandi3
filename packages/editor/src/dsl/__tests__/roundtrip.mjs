import assert from 'node:assert/strict';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.join(here, '../index.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl, printDsl, exportSchema} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const require = createRequire(import.meta.url);
// --style=js|blocks：按哪种风格打印（默认用打印器的默认风格）
const style = process.argv.find(arg => arg.startsWith('--style='))?.slice(8);
process.env.SCRATCH_VM_ROOT ??= path.resolve(here, '../../../../vm');
const {loadTargets, corpusFiles} = require('./corpus.cjs');
const {testable} = require('./skip.cjs');
// 作品的 schema = 随包的核心积木 + 作品里装上的扩展（和 textonly.mjs 一样）
const coreSchema = JSON.parse((await import('node:fs')).readFileSync(path.join(here, '../core-schema.json'), 'utf8'));
const schemaOf = extensions => ({...coreSchema, ...exportSchema({Blocks: {}, Workspace: class { dispose() {} }}, extensions)});
const simple = compileDsl('@at(80, 20) when.flagclicked(() => {' +
    ' control.repeat(2, () => { motion.movesteps(7); }); });');
assert.deepEqual(simple.diagnostics, []);
const source = printDsl(simple.blocks);
assert.equal(printDsl(compileDsl(source).blocks), source);
const changed = compileDsl(source.replace('motion.movesteps(7)', 'motion.movesteps(23)'),
    {baseBlocks: simple.blocks});
assert.deepEqual(changed.diagnostics, []);
assert.equal(Object.values(changed.blocks).find(block => block.opcode === 'motion_movesteps').id,
    Object.values(simple.blocks).find(block => block.opcode === 'motion_movesteps').id);
let tested = 0;
let mismatches = 0;
let diagnostics = 0;
const fullAudit = process.argv.includes('--full');
const fileFilter = process.argv.find(arg => arg.startsWith('--file='))?.slice(7);
for (const file of fileFilter ? corpusFiles().filter(item => item.includes(fileFilter)) :
    fullAudit ? corpusFiles().filter(testable) : corpusFiles().filter(testable).slice(0, 3)) {
    const result = await loadTargets(file);
    if (result.error) continue;
    const schema = schemaOf(result.extensions ?? []);
    for (const target of result.targets) {
        const variables = owner => Object.entries(owner?.variables ?? {}).map(([id, item]) => ({
            id, name: item.name, type: item.type, value: item.type === 'list' ? [] : 0}));
        let printed;
        try {
            printed = printDsl(target.blocks, false, target.comments, target.frames, schema,
            {stage: variables(result.targets.find(item => item.isStage)),
                sprite: target.isStage ? [] : variables(target)}, {style});
        } catch (error) {
            // schema 里没有的积木（Node 里装不上的扩展）按设计报错，不算往返差异
            if (error.name === 'DslPrintError') continue;
            throw error;
        }
        const stage = result.targets.find(item => item.isStage);
        const bindings = owner => {
            const result = {};
            for (const [id, item] of Object.entries(owner?.variables ?? {})) {
                if (item.type !== '' && item.type !== 'list') continue;
                const entry = {id, type: item.type === 'list' ? 'list' : 'variable'};
                result[item.name] = [...(result[item.name] ?? []), entry];
            }
            return result;
        };
        const broadcasts = Object.fromEntries(Object.entries(stage?.variables ?? {}).filter(([, item]) =>
            item.type === 'broadcast_msg').map(([id, item]) => [item.name, id]));
        // 别的角色里的全局自制积木也能调用（和编辑器里 procedureContext 一样）
        const globals = Object.fromEntries(result.targets.filter(other => other !== target).flatMap(other =>
            Object.values(other.blocks).filter(b => b.opcode === 'procedures_prototype' &&
                (b.mutation?.isglobal === 'true' || b.mutation?.isglobal === true)).map(b => [b.id, b])));
        const compiled = compileDsl(printed, {schema, procedureBlocks: globals, baseBlocks: target.blocks, baseComments: target.comments,
            baseFrames: target.frames, variables: {stage: bindings(stage), self: target.isStage ? {} : bindings(target)},
            broadcasts});
        if (compiled.diagnostics.length) {
            diagnostics++;
            if (fullAudit) {
                if (diagnostics <= 8) console.log('Compilation difference', file, target.name,
                    compiled.diagnostics.slice(0, 3));
                continue;
            }
            assert.deepEqual(compiled.diagnostics, [], `${file} ${target.name}\n${printed.slice(0, 500)}`);
        }
        // 打印器自己写的注释，解析必须全部认回去
        const lost = compiled.warnings.find(item => item.code === 'W_COMMENT_DROPPED');
        if (lost) {
            mismatches++;
            if (mismatches <= 8) console.log('Comment dropped', file, target.name, printed.split('\n')[lost.line - 1]);
        }
        try { assert.deepEqual(compiled.blocks, target.blocks); }
        catch (error) {
            mismatches++;
            if (mismatches <= 8) console.log('Structure difference', file, target.name,
                error.message.slice(0, 350));
            if (fullAudit && mismatches === 1) {
                const first = Object.keys(target.blocks).find(id => compiled.blocks[id] &&
                    JSON.stringify(target.blocks[id]) !== JSON.stringify(compiled.blocks[id]));
                console.log('First mismatch source', printed.slice(0, 1300));
                console.log('First mismatch blocks', target.blocks[first], compiled.blocks[first]);
                console.log('First mismatch shadows', target.blocks[target.blocks[first]?.inputs?.INDEX?.shadow],
                    compiled.blocks[compiled.blocks[first]?.inputs?.INDEX?.shadow]);
            }
        }
        // 积木上的注释文字也要一字不差（带底：积木 id 不变，按「积木 id: 文字」比）
        const commentTexts = table => Object.values(table ?? {}).filter(item => item.blockId).map(item =>
            `${item.blockId}:${JSON.stringify(item.text)}`).sort();
        try { assert.deepEqual(commentTexts(compiled.comments), commentTexts(target.comments)); }
        catch (error) {
            mismatches++;
            if (mismatches <= 8) console.log('Comment difference', file, target.name, error.message.slice(0, 350));
        }
        tested++;
    }
}
console.log(`New DSL ${fullAudit ? 'full audit' : 'regression'}: ${tested} VM corpus targets; ` +
    `${diagnostics} compilation and ${mismatches} full-structure differences`);
// 装上的扩展（音乐、视频侦测）留着计时器，进程不会自己退出
process.exit(mismatches || diagnostics ? 1 : 0);
