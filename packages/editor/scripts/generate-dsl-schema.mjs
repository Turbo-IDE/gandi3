import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const {JSDOM} = require('jsdom');
const browser = new JSDOM('<!doctype html><html><body></body></html>', {runScripts: 'outside-only', url: 'http://localhost'});
const root = path.resolve(here, '../../blocks');
for (const file of ['blockly_compressed_vertical.js', 'msg/messages.js', 'msg/scratch_msgs.js',
    'blocks_compressed.js', 'blocks_compressed_vertical.js']) {
    browser.window.eval(fs.readFileSync(path.join(root, file), 'utf8'));
}
const library = browser.window.Blockly;
library.ScratchMsgs.setLocale('en');
const {outputFiles} = await build({entryPoints: [path.join(here, '../src/dsl/schema.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {exportSchema} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
// 随包 schema 的参数顺序就是英文文案下积木库排出来的顺序：这里要现读，不能再套随包的旧顺序
const schema = exportSchema(library, [], library.Blocks.defaultToolbox, 'en', {parameterOrder: 'live'});
library.ScratchMsgs.setLocale('zh-cn');
const chinese = exportSchema(library, [], library.Blocks.defaultToolbox, 'zh');
for (const [opcode, spec] of Object.entries(schema)) {
    if (chinese[opcode]?.text?.zh) spec.text = {...spec.text, zh: chinese[opcode].text.zh};
}
const output = path.join(here, '../src/dsl/core-schema.json');
const content = `${JSON.stringify(Object.fromEntries(Object.entries(schema).sort(([left], [right]) =>
    left.localeCompare(right))), null, 2)}\n`;
if (process.argv.includes('--check')) {
    if (fs.readFileSync(output, 'utf8') !== content) {
        const previous = JSON.parse(fs.readFileSync(output, 'utf8'));
        console.error('Different opcodes:', Object.keys(schema).filter(opcode =>
            JSON.stringify(previous[opcode]) !== JSON.stringify(schema[opcode])).join(', '));
        console.error(`Schema differs from ${output}; run npm run dsl:schema`);
        process.exitCode = 1;
    }
} else fs.writeFileSync(output, content);
console.log(`${process.argv.includes('--check') ? 'Checked' : 'Generated'} ${Object.keys(schema).length} block definitions at ${output}`);
browser.window.close();
