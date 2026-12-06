/*
 * 把引擎扩展各打成一个单文件产物。
 *
 * 产物形态照旧：一个 IIFE，跑完把 `globalThis.tempExt` 摆好给 VM 的脚本加载器
 * 捡（见 scratch-vm extension-manager.js 里 `if (global.tempExt)` 那段）。编辑器
 * 端的东西也在同一个产物里：入口检测到宿主暴露的 `__gandi3Engine` 就顺手把
 * 面板、检查器分节这些注册进去 —— 一个文件，两边都装。
 *
 * `@gandi-engine/<包>` 用 alias 指到 packages/fx/<目录>（fx-core 在 core/），不靠 workspace 的软链，
 * 这样 clone 下来不 install 也能看懂引用关系。
 *
 * 页面用的不是 dist/ 而是 packages/editor/public/engine/ 里的拷贝件：打完自动拷过去
 * （目录在才拷，`--no-copy` 不拷）。每个产物顶上写一句 `__GANDI_ENGINE_BUILD__ = '<时间>'`，
 * 探针拿页面里这个值和刚打出来的对，才知道浏览器跑的是不是新代码。
 *
 * 用法：node packages/fx/build.mjs [--watch] [--only lighting,physics] [--no-copy]（或在 packages/fx 里 pnpm build）
 */
import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const watch = args.includes('--watch');
const noCopy = args.includes('--no-copy');
const only = (args[args.indexOf('--only') + 1] || '').split(',').filter(Boolean);

const EXTENSIONS = ['lighting', 'particles', 'physics', 'kamera'].filter(x => only.length === 0 || only.includes(x));
const PUBLIC_DIR = path.resolve(root, '..', 'editor', 'public', 'engine');

// 包名 → 目录：fx-core 住在 core/，其余同名
const PACKAGES = {'fx-core': 'core', lighting: 'lighting', particles: 'particles', physics: 'physics', kamera: 'kamera'};
const alias = {};
for (const [name, dir] of Object.entries(PACKAGES)) {
    alias[`@gandi-engine/${name}`] = path.join(root, dir);
}

const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
// 一次构建一个戳，三个产物同一个值。watch 模式下 esbuild 的选项在建 context 时就定死了，
// banner 改不动，所以重打完直接改产物第一行；一次改动会让三个 context 各自重打一遍，
// 两秒内取同一个戳，三份还是同一个值
const stampOf = () => new Date().toISOString();
let stamp = stampOf();
let stampedAt = Date.now();
const freshStamp = () => {
    if (Date.now() - stampedAt > 2000) {
        stamp = stampOf();
        stampedAt = Date.now();
    }
    return stamp;
};
const STAMP_RE = /__GANDI_ENGINE_BUILD__ = '[^']*'/;
const restamp = file => {
    const text = fs.readFileSync(file, 'utf8');
    fs.writeFileSync(file, text.replace(STAMP_RE, `__GANDI_ENGINE_BUILD__ = '${stamp}'`));
};

/** dist → public/engine：页面加载的是那边，不拷等于没改。 */
const copyOut = ext => {
    if (noCopy || !fs.existsSync(PUBLIC_DIR)) {
        return false;
    }
    const name = `gandi-${ext}.js`;
    fs.copyFileSync(path.join(root, 'dist', name), path.join(PUBLIC_DIR, name));
    return true;
};

const contexts = [];
for (const ext of EXTENSIONS) {
    const entry = path.join(root, ext, 'src', 'index.js');
    if (!fs.existsSync(entry)) {
        console.warn(`跳过 ${ext}：没有 ${entry}`);
        continue;
    }
    const opts = {
        entryPoints: [entry],
        outfile: path.join(root, 'dist', `gandi-${ext}.js`),
        bundle: true,
        format: 'iife',
        platform: 'browser',
        target: ['es2022'],
        sourcemap: true,
        minify: false,
        legalComments: 'none',
        alias,
        define: {
            __ENGINE_VERSION__: JSON.stringify(version),
            __ENGINE_EXT__: JSON.stringify(ext)
        },
        banner: {js: `globalThis.__GANDI_ENGINE_BUILD__ = '${stamp}';`},
        loader: {'.svg': 'dataurl', '.png': 'dataurl', '.glsl': 'text'},
        logLevel: 'info',
        plugins: [{
            name: 'copy-to-public',
            setup (build) {
                build.onEnd(result => {
                    if (result.errors.length) {
                        return;
                    }
                    if (watch) {
                        // 首次那轮 banner 里已经是这个戳；之后每次重打换新的再写回产物
                        freshStamp();
                        restamp(opts.outfile);
                    }
                    if (copyOut(ext)) {
                        console.log(`${ext.padEnd(10)} → ${PUBLIC_DIR}`);
                    }
                });
            }
        }]
    };
    if (watch) {
        const ctx = await esbuild.context(opts);
        await ctx.watch();
        contexts.push(ctx);
    } else {
        await esbuild.build(opts);
    }
}

if (watch) {
    console.log(`盯着 ${EXTENSIONS.join(' / ')}，改了就重打。Ctrl+C 停。`);
} else {
    for (const ext of EXTENSIONS) {
        const f = path.join(root, 'dist', `gandi-${ext}.js`);
        if (fs.existsSync(f)) {
            console.log(`${ext.padEnd(10)} ${(fs.statSync(f).size / 1024).toFixed(0).padStart(6)} KB`);
        }
    }
    console.log(`构建戳 ${stamp}${noCopy || !fs.existsSync(PUBLIC_DIR) ? '（没拷到 public/engine）' : ''}`);
}
