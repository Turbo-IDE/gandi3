/**
 * 编译 blocks_vertical/*.js 成 blocks_compressed_vertical.js。
 *
 * 跟 build-core.mjs 是一对：那个管 core（引擎），这个管积木定义。原来两边都由
 * build.py 出，而 build.py 要 Python 2 和 Google 那个已经关停的在线编译器，所以
 * 改了 blocks_vertical 下的文件之后一直没有办法让压缩包跟上。
 *
 * 参数照抄 build.py 的 gen_blocks：SIMPLE，外加 core/colours.js 和
 * core/constants.js（积木要读颜色和形状常量），以及 build/gen_blocks.js —— 它只
 * 有一行 goog.provide('Blockly.Blocks')，是为了让编译器认得这个命名空间。代价是
 * 输出里会多一句 `var Blockly={Blocks:{}}`，那会把真正的 Blockly 全局覆盖掉，所
 * 以写文件之前要把它删掉。build.py 当年也是这么做的。
 *
 * 用法：
 *   node build-blocks.mjs            # blocks_vertical → blocks_compressed_vertical.js
 *   node build-blocks.mjs --common   # blocks_common   → blocks_compressed.js
 *   node build-blocks.mjs --out X.js # 编译到别处（验证用）
 *
 * blocks_common 是两套语法共用的那几块（数字格、文本格、颜色格、矩阵、音符）。
 * 它原来只能由 build.py 出，于是改了 blocks_common 下的文件压缩包跟不上，改了也
 * 白改 —— 列表下标那一格要能打字，就是卡在这儿。
 */
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

/** 编译器可执行文件：优先用原生的（免 Java），没有就退回 jar。 */
const compiler = () => {
    const unwrap = (mod) => (typeof mod === 'string' ? mod : mod?.default);
    for (const name of ['google-closure-compiler-windows',
        'google-closure-compiler-linux', 'google-closure-compiler-osx']) {
        try {
            const exe = unwrap(require(name));
            if (exe && fs.existsSync(exe)) {
                return {cmd: exe, pre: []};
            }
        } catch {
            // 这个平台的包没装，试下一个。
        }
    }
    const jar = unwrap(require('google-closure-compiler-java'));
    return {cmd: 'java', pre: ['-jar', jar]};
};

const common = process.argv.includes('--common');
const DIR = common ? 'blocks_common' : 'blocks_vertical';
const outArg = process.argv.indexOf('--out');
const DEFAULT_OUT = common ? 'blocks_compressed.js' : 'blocks_compressed_vertical.js';
const OUT = path.join(here, outArg > 0 ? process.argv[outArg + 1] : DEFAULT_OUT);
const TEMP = `${OUT}.tmp`;

// 顺序要定死，不然每次构建出来的文件都不一样。
const blocks = fs.readdirSync(path.join(here, DIR))
    .filter((name) => name.endsWith('.js'))
    .sort()
    .map((name) => path.join(DIR, name));
const files = [
    path.join('build', 'gen_blocks.js'),
    ...blocks,
    path.join('core', 'colours.js'),
    path.join('core', 'constants.js')
];
console.log(`${DIR} 文件 ${blocks.length} 个`);

const slash = (p) => p.split(path.sep).join('/');
const flagfile = path.join(here, 'build', 'blocks.flags');
const lines = [
    '--compilation_level', 'SIMPLE',
    '--warning_level', 'QUIET',
    '--language_in', 'ECMASCRIPT_2017',
    '--language_out', 'ECMASCRIPT5',
    '--rewrite_polyfills', 'false',
    // 这些文件没有一个是被别人 require 的入口，只按 provide/require 排个序。
    '--dependency_mode', 'SORT_ONLY',
    '--js_output_file', `"${slash(TEMP)}"`
];
for (const f of files) {
    lines.push('--js', `"${slash(path.join(here, f))}"`);
}
fs.mkdirSync(path.dirname(flagfile), {recursive: true});
fs.writeFileSync(flagfile, lines.join('\n'), 'utf8');

const {cmd, pre} = compiler();
console.log(`编译中…(${path.basename(cmd)})`);
const started = Date.now();
execFileSync(cmd, [...pre, '--flagfile', flagfile], {
    stdio: ['ignore', 'inherit', 'inherit'],
    cwd: here
});

/*
 * gen_blocks.js 那句 provide 编出来的空壳要拿掉。
 *
 * 留着的话，加载顺序是 blockly_compressed 在前、blocks_compressed 在后，这一句
 * 会把已经装好的 Blockly 整个换成 {Blocks:{}}，编辑器直接白屏。
 */
let code = fs.readFileSync(TEMP, 'utf8');
const shell = /var Blockly=\{Blocks:\{\}\};?/;
if (!shell.test(code)) {
    throw new Error('没在编译结果里找到 gen_blocks 的空壳，删之前先看看编译器输出成什么样了');
}
code = code.replace(shell, '');
fs.writeFileSync(OUT, code, 'utf8');
fs.unlinkSync(TEMP);

console.log(`好了: ${path.basename(OUT)} ${(fs.statSync(OUT).size / 1048576).toFixed(2)} MB, ` +
    `${((Date.now() - started) / 1000).toFixed(1)}s`);
