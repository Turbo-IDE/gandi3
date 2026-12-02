/*
 * 跑 src/quickadd/__cases__.ts 里的解析用例。
 *
 *     node scripts/quickadd-cases.mjs            # 全跑，只列不过的
 *     node scripts/quickadd-cases.mjs --all      # 每句都把解析结果打出来
 *     node scripts/quickadd-cases.mjs 等待       # 只跑句子里带这几个字的
 *
 * 仓库里没有测试框架，这个脚本就是：用 vite 自带的 esbuild 把用例连同 parse.ts 打成
 * 一个 node 能跑的包（顺手把 '@/' 这个别名解掉），然后 import 它。解析本身不碰
 * Blockly，只要有一份积木清单就能在 node 里跑；清单是从真编辑器里导出来的
 * __catalog__.json（导法见 __cases__.ts 开头）。
 */
import {build} from 'esbuild';
import {fileURLToPath, pathToFileURL} from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(os.tmpdir(), `quickadd-cases-${process.pid}.mjs`);

await build({
    entryPoints: [path.join(root, 'src/quickadd/__cases__.ts')],
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node18',
    outfile: out,
    logLevel: 'warning',
    plugins: [{
        name: 'alias',
        setup(b) {
            // tsconfig 里 '@/' 指 src/；esbuild 不认这个别名，也不会自己补扩展名。
            b.onResolve({filter: /^@\//}, args => {
                const base = path.join(root, 'src', args.path.slice(2));
                for (const ext of ['', '.ts', '.tsx', '/index.ts']) {
                    if (fs.existsSync(base + ext) && fs.statSync(base + ext).isFile()) {
                        return {path: base + ext};
                    }
                }
                return {path: base};
            });
        }
    }]
});

try {
    const {main} = await import(pathToFileURL(out).href);
    process.exitCode = main(process.argv.slice(2));
} finally {
    fs.rmSync(out, {force: true});
    fs.rmSync(`${out}.map`, {force: true});
}
