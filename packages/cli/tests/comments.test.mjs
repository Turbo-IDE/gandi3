import {test} from 'node:test';
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const {outputFiles} = await build({entryPoints: [fileURLToPath(new URL('../../editor/src/blocks/comments/content.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent',
    plugins: [{name: 'i18n-stub', setup(plugin) {
        plugin.onResolve({filter: /^@\/i18n$/}, () => ({path: 'i18n', namespace: 'fixture'}));
        plugin.onLoad({filter: /.*/, namespace: 'fixture'}, () => ({contents: 'export const t = (text) => text;'}));
    }}]});
const content = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
test('DSL snippets round-trip as markdown and ignore XML fences', () => {
    const script = 'when.flagclicked(() => { motion.movesteps(10); });';
    const encoded = content.appendSnippet('# Example', script);
    assert.match(encoded, /```gandi-dsl\nwhen\.flagclicked/);
    assert.equal(content.decode(encoded).find(part => part.kind === 'blocks').dsl, script);
    const changed = content.replaceSnippet(encoded, 'looks.say("ok");', 0);
    assert.equal(content.decode(changed).find(part => part.kind === 'blocks').dsl, 'looks.say("ok");');
    assert.equal(content.decode('```blocks\n<block type="looks_say"/>\n```').filter(part => part.kind === 'blocks').length, 0);
    assert.equal(content.decode('```gandi-dsl\nunfinished')[0].md, '```gandi-dsl\nunfinished');
});
