import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/agent/sha256.ts', import.meta.url), 'utf8');
const js = ts.transpileModule(source, {
    compilerOptions: {module: ts.ModuleKind.ESNext}
}).outputText;
const {sha256} = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);

test('ArrayBuffer and typed-array asset hashes agree with native SHA256 at padding boundaries', () => {
    for (const length of [0, 1, 55, 56, 63, 64, 65, 127, 128, 129, 1024, 44144, 4844]) {
        const bytes = Uint8Array.from({length}, (_, i) => i * 37 % 256);
        const expected = createHash('sha256').update(bytes).digest('hex');
        assert.equal(sha256(bytes), expected);
        assert.equal(sha256(bytes.buffer), expected);

        // A view must hash only its bytes, not the surrounding backing buffer.
        const padded = new Uint8Array(length + 12);
        padded.set(bytes, 7);
        assert.equal(sha256(padded.subarray(7, 7 + length)), expected);
    }
});
