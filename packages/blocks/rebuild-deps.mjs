/**
 * 从上一次构建留下的 flagfile 重建 blockly_uncompressed_vertical.js。
 *
 * build-core.mjs 只把那份文件当**清单**用：正则扫出里面所有
 * `goog.addDependency(".../core/xxx.js", …)`，得到顺序正确的 core 文件列表。
 * 而这份 monorepo 副本里没有它（官方构建才会生成，那套 build.py 早就跑不动了）。
 *
 * 好在 `build/core.flags` 是上一次成功构建留下的，里面按正确顺序列着每一个
 * core 文件 —— 顺序正是官方依赖解析算出来的那个。把它翻译回 addDependency 的
 * 形式就够 build-core.mjs 用了。
 *
 * 只跑一次；有了这份文件之后 `npm run build:core` 就能正常工作。
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const flags = fs.readFileSync(path.join(here, 'build', 'core.flags'), 'utf8');

// flagfile 里每个文件都带引号，路径是构建那台机器上的绝对路径。
const seen = [];
const re = /["']([^"']*\/core\/([^"'/]+\.js))["']/g;
let m;
while ((m = re.exec(flags))) {
    if (!seen.includes(m[2])) {
        seen.push(m[2]);
    }
}
if (seen.length === 0) {
    throw new Error('没能从 build/core.flags 读出 core 清单');
}

// 清单里的文件必须真的存在，否则编译器会报路径错。
const missing = seen.filter(n => !fs.existsSync(path.join(here, 'core', n)));
if (missing.length) {
    console.log(`清单里有 ${missing.length} 个文件在 core/ 里找不到：`,
        missing.slice(0, 5));
}
const files = seen.filter(n => fs.existsSync(path.join(here, 'core', n)));

/*
 * 清单之外的文件一概不要，而且要把 horizontal 渲染器剔掉。
 *
 * core/ 里躺着 vertical 和 horizontal 两套积木渲染器，两个都 goog.provide
 * 同一个命名空间 Blockly.BlockSvg.render。这是 vertical 构建，两份一起编进去
 * 编译器会直接报 JSC_DUPLICATE_NAMESPACE 退出。
 *
 * flyout_horizontal.js 不在此列 —— 那是横向积木栏，命名空间不冲突，官方构建
 * 本来就带着它。
 */
const all = files.filter(n => n !== 'block_render_svg_horizontal.js');
/*
 * 路径必须写成 `.../core/xxx.js` 且 core 前面紧挨着一个斜杠。
 *
 * build-core.mjs 的正则是 /goog\.addDependency\([^)]*?"\/(core\/[^"]+?\.js)"/ ——
 * 它要在引号后面直接看到 `/core/`。官方那份文件里长这样：
 * `goog.addDependency("../../../../" + dir + "/core/block.js", …)`，斜杠来自
 * 拼接的那一段。这里不拼接，就把斜杠直接写进字面量。
 */
const lines = all.map(n =>
    `goog.addDependency("/core/${n}", [], []);`);

const out = `// 由 rebuild-deps.mjs 生成：build-core.mjs 只拿它当 core 文件清单用。
// 顺序来自 build/core.flags，也就是上一次成功构建时官方依赖解析算出来的顺序。
${lines.join('\n')}
`;
fs.writeFileSync(path.join(here, 'blockly_uncompressed_vertical.js'), out);
console.log(`写好 blockly_uncompressed_vertical.js，${all.length} 个 core 文件`);
