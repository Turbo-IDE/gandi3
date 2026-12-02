const assert = require('node:assert/strict');
const {loadTargets, corpusFiles} = require('./corpus.cjs');
const {printBlocks, parseBlocks} = require('../lossless.cjs');

const main = async () => {
    let loaded = 0;
    let count = 0;
    for (const file of corpusFiles()) {
        const result = await loadTargets(file);
        if (result.error) continue;
        loaded++;
        for (const target of result.targets) {
            const parsed = parseBlocks(printBlocks(target.blocks));
            assert.deepStrictEqual(parsed.diagnostics, [], file);
            assert.deepStrictEqual(parsed.blocks, target.blocks, file);
            count += Object.keys(target.blocks).length;
        }
    }
    assert.ok(loaded >= 200, `Only ${loaded} projects loaded`);
    assert.ok(count >= 14000, `Only ${count} blocks checked`);
    console.log(`Round-trip passed: ${loaded} projects, ${count} blocks`);
};

const invalid = () => {
    assert.equal(parseBlocks('process.exit(1);').diagnostics[0].code, 'E_JS_EXPR');
    assert.equal(parseBlocks('block({"id":"a","value":{"id":"a"}});\nblock({"id":"a","value":{"id":"a"}});').diagnostics[0].code, 'E_BLOCK');
};

invalid();
// VM 的延迟装载定时器会让进程挂住：显式退出
main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });
