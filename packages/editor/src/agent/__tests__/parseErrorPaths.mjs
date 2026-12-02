import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {build} from 'esbuild';

/*
 * CLI feedback P2: "write reported success but the project still ran the old page" after a string literal contained a
 * real newline. Every write path (write_file overwrite, create, apply_patch, edit_file, preview_edit) must report
 * the parse failure, and the page must be left untouched.
 */
const require = createRequire(import.meta.url);
const {outputFiles} = await build({stdin: {contents: `export {VirtualFiles, FileError} from './src/agent/virtualFiles';
export {vmProjectSources, createVmResource} from './src/agent/vmProject';export {applyPatch} from './src/agent/applyPatch';
export {editFile} from './src/agent/exactEdit';`, resolveDir: process.cwd(), loader: 'ts'}, bundle: true, platform: 'node',
format: 'esm', write: false, logLevel: 'silent', alias: {'@': process.cwd() + '/src'},
define: {'import.meta.env.VITE_GANDI_ASSET_HOST': '""'}, plugins: [{name: 'stub', setup(p) {
    p.onResolve({filter: /sound2\/audio\/render$/}, () => ({path: 'sound2-render', external: true}));
    p.onResolve({filter: /^@\/debug\//}, a => ({path: a.path, external: true}));
}}]});
const {VirtualFiles, vmProjectSources, createVmResource, applyPatch, editFile} = await import(
    'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));

const good = 'when.flagclicked(() => {\n  looks.say("hello");\n});';
// A genuine line break inside a string literal: "Unterminated string constant" for the JS parser.
const bad = 'when.flagclicked(() => {\n  looks.say("hello\nworld");\n});';
const vm = require('../../../../vm/test/fixtures/make-test-vm')();
try {
    await vm.loadProject(fs.readFileSync('../vm/test/fixtures/default.sb3'));
    const files = new VirtualFiles(() => vmProjectSources(vm), (p, c, g) => createVmResource(vm, p, c, undefined, undefined, {commitGuard: g}));
    const target = vm.runtime.targets.find(t => !t.isStage && t.isOriginal);
    const page = (await files.list()).find(f => f.kind === 'blocks' && f.id.startsWith(`blocks:${target.id}:`));
    const first = await files.read(page.id);
    const written = await files.write(page.id, good, first.rev);
    assert.match((await files.read(page.id)).content, /looks\.say\("hello"\)/);
    const stable = await files.read(page.id);

    const unchanged = async label => {
        const now = await files.read(page.id);
        assert.equal(now.rev, stable.rev, `${label}: revision must not move`);
        assert.equal(now.content, stable.content, `${label}: page content must not change`);
    };
    const parseFailure = error => {
        assert.ok(['E_DSL', 'E_PARSE'].includes(error.code) || /Unterminated|E_PARSE/.test(String(error.message) + JSON.stringify(error.details ?? '')),
            `unexpected failure ${error.code}: ${error.message}`);
        return true;
    };

    // 1. write_file over an existing page
    await assert.rejects(files.write(page.id, bad, stable.rev), parseFailure);
    await unchanged('write overwrite');

    // 2. check (read-only) reports valid:false instead of throwing; the CLI turns that into exit code 2
    const checked = await files.check(page.id, bad);
    assert.equal(checked.valid, false);
    assert.ok(checked.diagnostics.some(item => item.code === 'E_PARSE'), JSON.stringify(checked.diagnostics));

    // 3. write_file creating a brand-new page
    const created = page.path.replace(/[^/]*$/, 'newpage.js');
    await assert.rejects(files.write(created, bad, null), parseFailure);
    assert.equal((await files.list()).some(f => f.path === created), false, 'no half-created page remains');

    // 4. apply_patch: Add File, and Update File carrying the bad text
    const add = `*** Begin Patch\n*** Add File: ${created}\n${bad.split('\n').map(line => '+' + line).join('\n')}\n*** End Patch`;
    await assert.rejects(applyPatch(files, add, {}), parseFailure);
    assert.equal((await files.list()).some(f => f.path === created), false);
    const lines = stable.content.replace(/\r\n/g, '\n').split('\n').filter((line, index, all) => index < all.length - (all.at(-1) === '' ? 1 : 0));
    const update = `*** Begin Patch\n*** Update File: ${page.path}\n${lines.map(line => '-' + line).join('\n')}\n${bad.split('\n').map(line => '+' + line).join('\n')}\n*** End Patch`;
    await assert.rejects(applyPatch(files, update, {baseRevs: {[page.path]: stable.rev}}), error => {
        assert.notEqual(error.code, undefined);
        return true;
    });
    await unchanged('apply_patch update');

    // 5. edit_file / preview_edit: exact replacement introducing the newline
    const args = {ref: page.id, baseRev: stable.rev, edits: [{oldText: 'hello', newText: 'hello\nworld'}]};
    await assert.rejects(editFile(files, args, {}), parseFailure);
    await unchanged('edit_file');
    const preview = await editFile(files, args, {dryRun: true}).catch(error => ({failed: error}));
    assert.ok(preview.failed || preview.valid === false || preview.diagnostics?.length || preview.checks?.valid === false,
        'preview must flag the same problem: ' + JSON.stringify(preview).slice(0, 300));

    // The page the project runs is still the good one.
    assert.match((await files.read(page.id)).content, /looks\.say\("hello"\)/);
    void written;
} finally { vm.quit(); }
console.log('parse errors fail every write path (write/create/patch/edit/preview) and leave the page untouched');
