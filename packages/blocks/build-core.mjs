/**
 * 编译 core/*.js 成 blockly_compressed_vertical.js。
 *
 * 官方那套(build.py)已经不能用了:要 Python 2,还要调 Google 那个关停了的在线闭
 * 包编译器。这里换成现在的工具链 —— npm 上的 google-closure-compiler,Windows 上是
 * 一个原生 exe,连 Java 都不用。
 *
 * 文件清单不自己算依赖,直接从 blockly_uncompressed_vertical.js 里那串
 * goog.addDependency 读 —— 那份就是官方构建生成的、顺序正确的清单。
 *
 * 用法:
 *   node build-core.mjs            # 编译到 blockly_compressed_vertical.js
 *   node build-core.mjs --out X.js # 编译到别处(验证用,不动正在用的那个)
 */
import {execFileSync} from 'node:child_process';
import {createRequire} from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * 编译器可执行文件:优先用原生的(免 Java),没有就退回 jar。
 *
 * 这些包导出的是 `{default: 路径}`(ESM 互操作的产物),不是字符串本身。
 */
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
            // 这个平台的包没装,试下一个。
        }
    }
    const jar = unwrap(require('google-closure-compiler-java'));
    return {cmd: 'java', pre: ['-jar', jar]};
};

const outArg = process.argv.indexOf('--out');
const OUT = path.join(here, outArg > 0 ? process.argv[outArg + 1] : 'blockly_compressed_vertical.js');
const CLOSURE = path.join(here, 'node_modules', 'google-closure-library', 'closure', 'goog');

// 1) core 文件清单(官方构建算好的依赖顺序)。
const uncompressed = fs.readFileSync(
    path.join(here, 'blockly_uncompressed_vertical.js'), 'utf8');
const files = [];
// 路径是拼出来的:goog.addDependency("../../../../" + dir + "/core/xxx.js", …)
const re = /goog\.addDependency\([^)]*?"\/(core\/[^"]+?\.js)"/g;
let m;
while ((m = re.exec(uncompressed))) {
    if (!files.includes(m[1])) {
        files.push(m[1]);
    }
}
if (files.length === 0) {
    throw new Error('没能从 blockly_uncompressed_vertical.js 里读出 core 清单');
}
console.log(`core 文件 ${files.length} 个`);

/*
 * 2) 参数写进 flagfile。
 *
 * 一百多个 --js 拼出来的命令行会超过 Windows 的长度上限;闭包编译器本来就支持
 * --flagfile。
 */
const slash = (p) => p.split(path.sep).join('/');
const flagfile = path.join(here, 'build', 'core.flags');
const lines = [
    '--compilation_level', 'SIMPLE',
    '--warning_level', 'QUIET',
    '--language_in', 'ECMASCRIPT_2017',
    '--language_out', 'ECMASCRIPT5',
    '--rewrite_polyfills', 'false',
    '--define', 'goog.DEBUG=false',
    /*
     * core 的每个文件都是入口(它们靠 goog.provide 挂到 Blockly 上,没人 require),
     * PRUNE 会从这些入口出发,只把真正用到的闭包库文件带进来。
     */
    '--dependency_mode', 'PRUNE',
    '--js_output_file', `"${slash(OUT)}"`
];

/*
 * 闭包库的文件自己列出来,不用通配符。
 *
 * `--js "…/**.js"` 让编译器自己展开在这里不管用(它把整串当成一个不存在的路径),
 * 结果就是 goog.array 之类全都 "never defined"。
 */
const walk = (dir) => {
    const out = [];
    for (const e of fs.readdirSync(dir, {withFileTypes: true})) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
            out.push(...walk(full));
        } else if (e.name.endsWith('.js') &&
            !e.name.endsWith('_test.js') && !e.name.endsWith('_perf.js')) {
            out.push(full);
        }
    }
    return out;
};
for (const f of walk(CLOSURE)) {
    lines.push('--js', `"${slash(f)}"`);
}
for (const f of files) {
    lines.push('--js', `"${slash(path.join(here, f))}"`);
    lines.push('--entry_point', `"${slash(path.join(here, f))}"`);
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
const size = fs.statSync(OUT).size;
console.log(`好了: ${path.basename(OUT)} ${(size / 1048576).toFixed(2)} MB, ` +
    `${((Date.now() - started) / 1000).toFixed(1)}s`);
