import assert from 'node:assert/strict';
import {build} from 'esbuild';
const {outputFiles} = await build({stdin: {contents: 'export * from "./src/codemode/missingExtensions";', resolveDir: process.cwd()}, bundle: true, platform: 'node', format: 'esm', write: false});
const {missingPageExtensions, extensionInstallSource, matchMissingExtensions, missingExtensionLabel, safeMissingInstallSource} =
    await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const block = opcode => ({opcode});
const source = {schema: {demo_ok: {shape: 'command'}}, blocks: {
    a: block('my_ext_go'), b: block('my_ext_go'), c: block('my_ext_stop'), d: block('motion_old'), e: block('demo_ok'), f: block('Unknown_run')
}};
const needs = missingPageExtensions(source, ['my', 'my_ext']);
assert.deepEqual(needs.find(item => item.id === 'my_ext').opcodes, ['my_ext_go', 'my_ext_stop']);
assert.equal(needs.some(item => item.id === 'motion' || item.id === 'demo'), false);
assert.ok(needs.some(item => item.id === 'Unknown'));
assert.equal(extensionInstallSource(needs.find(item => item.id === 'my_ext')), 'my_ext.go();');
assert.equal(extensionInstallSource({id: 'FurryR.NotJS', opcodes: ['FurryR.NotJS_run']}), 'FurryR.NotJS.run();');
for (const id of ['https://bad.test/x', 'evil();run', 'x["evil"]', 'x\n.run', 'x/*y*/', 'x";'])
    assert.equal(extensionInstallSource({id, opcodes: [`${id}_run`]}), null, id);
const item = {id: 'demo', opcodes: ['demo_run']};
assert.equal(extensionInstallSource({...item, opcodes: ['demo_run();evil()']}), null);
const entries = [{id: 'demo', name: 'Demo'}, {id: 'hidden', name: 'H', hidden: true}, {id: 'url', name: 'URL', promptForUrl: true}];
const matched = matchMissingExtensions([item, {id: 'hidden', opcodes: ['hidden_run']}, {id: 'url', opcodes: ['url_run']}, {id: 'absent', opcodes: ['absent_run']}], entries, new Set());
assert.equal(matched[0].installSource, 'demo.run();');
assert.ok(matched.slice(1).every(item => item.installSource === null));
assert.equal(safeMissingInstallSource(matched), null);
assert.equal(safeMissingInstallSource(matched.slice(0, 1)), 'demo.run();');
assert.equal(matchMissingExtensions([item], entries, new Set(['demo']))[0].installSource, null);
assert.equal(matchMissingExtensions([item], entries, new Set(['demo']))[0].installed, true);
assert.equal(safeMissingInstallSource(Array(17).fill(matched[0])), null);
assert.equal(missingExtensionLabel(Array(100).fill(matched[0])), 'Demo、Demo、Demo…');
assert.equal(matchMissingExtensions([item], [{id: 'demo', name: '\0' + 'x'.repeat(1000)}], new Set())[0].name.length, 80);
// Canonical printer failure text has no extension call: raw source still identifies requirements.
assert.equal(missingPageExtensions({schema: {}, blocks: {a: block('my_ext_go')}}, ['my_ext'])[0].id, 'my_ext');
console.log('missingExtensions: raw-page detection, longest IDs, parser-safe sources, registry/loaded gates and bounds passed');
