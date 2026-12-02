import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const vmRoot = process.env.SCRATCH_VM_ROOT ? path.resolve(process.env.SCRATCH_VM_ROOT) : path.resolve(root, '../vm');
if (!fs.existsSync(path.join(vmRoot, 'test/fixtures/make-test-vm.js'))) {
    console.error(`找不到 VM 包（${vmRoot}）：用 SCRATCH_VM_ROOT 指到 packages/vm，schema / 往返 / 验收测试都要它`);
    process.exit(2);
}
for (const [script, ...args] of [
    ['scripts/generate-dsl-schema.mjs', '--check'],
    ['src/dsl/__tests__/new-dsl.mjs'],
    ['src/dsl/__tests__/js-syntax.mjs'],
    ['src/dsl/__tests__/robustness.mjs'],
    ['src/dsl/__tests__/schema.mjs'],
    ['src/dsl/__tests__/ext-signature-locale.mjs'],
    ['src/dsl/__tests__/ext-palette-xml.mjs'],
    ['src/dsl/__tests__/roundtrip.mjs'],
    ['src/dsl/__tests__/vm-acceptance.mjs'],
    ['src/dsl/__tests__/code-mode-m0.mjs'],
    ['src/dsl/__tests__/lossless.test.cjs']
]) {
    const result = spawnSync(process.execPath, [path.join(root, script), ...args], {
        cwd: root,
        env: {...process.env, SCRATCH_VM_ROOT: vmRoot},
        stdio: 'inherit'
    });
    if (result.status !== 0) process.exit(result.status ?? 1);
}
