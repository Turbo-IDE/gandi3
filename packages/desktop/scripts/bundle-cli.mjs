/**
 * 将工作区内的 packages/cli 打包成单文件 ESM，随 Tauri 资源一起分发。
 * 这样桌面版用户无需手动执行 `npm install -g @kukemc/gandi-cli`，
 * 即可在终端直接使用 `gandi up` / `gandi pull` / `gandi push` 等全部 CLI 命令。
 */
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(here, '..');
const cliDir = path.resolve(desktopDir, '..', 'cli');
const outDir = path.resolve(desktopDir, 'src-tauri', 'resources', 'cli');
const outFile = path.join(outDir, 'gandi-cli.mjs');

fs.mkdirSync(outDir, {recursive: true});

const cliPkg = JSON.parse(fs.readFileSync(path.join(cliDir, 'package.json'), 'utf8'));

await build({
    entryPoints: [path.join(cliDir, 'bin', 'gandi.mjs')],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    target: 'node20',
    format: 'esm',
    banner: {
        // 兼容 ws 等 CJS 依赖在 ESM bundle 里的 require()
        js: 'import {createRequire as __gandiCreateRequire} from "node:module"; const require = __gandiCreateRequire(import.meta.url);'
    },
    define: {
        'process.env.GANDI_CLI_BUNDLED': '"1"'
    }
});

// lib/config.mjs 读取 ../package.json 获取 cliVersion，因此在资源目录旁边放一份精简 package.json
fs.writeFileSync(
    path.join(outDir, '..', 'package.json'),
    JSON.stringify({name: cliPkg.name, version: cliPkg.version, type: 'module'}, null, 2)
);
fs.writeFileSync(
    path.join(outDir, 'package.json'),
    JSON.stringify({name: cliPkg.name, version: cliPkg.version, type: 'module'}, null, 2)
);

const stat = fs.statSync(outFile);
console.log(`bundled gandi-cli -> ${path.relative(desktopDir, outFile)} (${(stat.size / 1024).toFixed(1)} KB, v${cliPkg.version})`);
