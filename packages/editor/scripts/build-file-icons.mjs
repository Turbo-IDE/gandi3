/**
 * 生成文件图标的 sprite 和映射表。
 *
 * 图标来自 Material Icon Theme（MIT，见 LICENSES/material-icon-theme.txt），只在构建期用：
 * 只挑后缀 / 文件名白名单里用得到的几十个 SVG 压成一份 sprite，生成物进仓库，
 * 平时 `npm run build` 不依赖这个包，也不会把整个图标包带进 bundle。
 *
 * 用法：
 *   npm i material-icon-theme@5.39.0 --prefix <某个临时目录>
 *   ICON_PKG=<临时目录>/node_modules/material-icon-theme npm run icons:build
 * （不写进 devDependencies：它只在偶尔更新图标时才需要，写进去会让 lock 文件跟着动。）
 *
 * 产物：
 *   src/files/icons/sprite.ts   一个 <svg> 字符串，里面是 <symbol id="fi-…">
 *   src/files/icons/map.ts      后缀 → 图标名、特殊文件名 → 图标名、有浅色版的图标名
 *   src/files/icons/folders.css 文件夹开 / 合两个图标（树里的文件夹是 CSS 画的，要 data URI）
 */
import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const outDir = path.join(root, 'src/files/icons');
const BUDGET = 150_000;

const pkgDir = process.env.ICON_PKG ||
    path.dirname(createRequire(import.meta.url).resolve('material-icon-theme/package.json'));
const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
const {generateManifest} = createRequire(import.meta.url)(path.join(pkgDir, 'dist/module/index.cjs'));
const manifest = generateManifest();

/* 白名单 ------------------------------------------------------------------ */

const EXTS = (
    // 文本（fileTypes.ts 的 TEXT_EXTENSIONS）
    'js mjs cjs jsx ts tsx json jsonc json5 py pyw glsl vert frag wgsl html htm css scss sass less xml svg ' +
    'yaml yml toml ini cfg conf md markdown txt text csv tsv log env gitignore c h cpp cc cxx hpp hh hxx cs java ' +
    'kt kts swift go rs rb php lua pl r dart scala sql vue svelte sol zig nim ex exs erl hs cmake make mk gradle ' +
    'proto graphql gql tex srt vtt atlas mtl lang properties rc ' +
    // 图片 / 音频 / 视频 / 字体 / 压缩 / 文档
    'png jpg jpeg gif webp bmp ico avif tif tiff psd ai ' +
    'wav mp3 ogg flac m4a aac mid midi mp4 webm mov avi mkv ' +
    'ttf otf woff woff2 eot zip rar 7z gz tar tgz bz2 xz ' +
    'pdf doc docx xls xlsx ppt pptx obj fbx gltf glb wasm lock map'
).split(' ');

const NAMES = [
    'package.json', 'package-lock.json', 'tsconfig.json', 'jsconfig.json', 'readme.md', 'readme', 'readme.txt',
    'license', 'license.md', 'license.txt', 'licence', 'changelog.md', 'makefile', 'dockerfile', 'cmakelists.txt',
    '.gitignore', '.gitattributes', '.env.local', '.editorconfig', '.prettierrc', '.eslintrc',
    '.eslintrc.json', '.eslintrc.js', 'eslint.config.js', 'eslint.config.mjs', 'vite.config.ts', 'vite.config.js',
    'webpack.config.js', 'rollup.config.js', '.babelrc', 'babel.config.js', 'yarn.lock', 'pnpm-lock.yaml',
    'robots.txt', 'favicon.ico', 'requirements.txt', 'pyproject.toml'
];

/** Gandi 自己的类型：Material 里没有，自绘。名字都是 fi- 之后的部分。 */
const CUSTOM = {
    // 扩展：拼图块，沿用旧配色的紫
    extension: {
        viewBox: '0 0 16 16',
        body: '<path fill="#a78bfa" d="M6.2 1.5A1.7 1.7 0 0 1 9.6 1.5V3H12a1 1 0 0 1 1 1v2.4h-1.5a1.7 1.7 0 0 0 0 3.4H13V12a1 1 0 0 1-1 1H9.6v-1.5a1.7 1.7 0 0 0-3.4 0V13H4a1 1 0 0 1-1-1V9.6h1.5a1.7 1.7 0 0 0 0-3.4H3V4a1 1 0 0 1 1-1h2.2z"/>'
    },
    // 作品 / 角色：两条积木杠，和树里「积木页」的图标是一家人，但一个蓝一个橙，且带文件外形
    sb3: {
        viewBox: '0 0 16 16',
        body: '<rect x="1.5" y="2" width="13" height="12" rx="2.2" fill="#4c97ff"/><rect x="3.8" y="4.2" width="8.4" height="2.4" rx="1" fill="#fff"/><rect x="3.8" y="8" width="5.6" height="2.4" rx="1" fill="#fff" fill-opacity=".85"/>'
    },
    sprite3: {
        viewBox: '0 0 16 16',
        body: '<rect x="1.5" y="2" width="13" height="12" rx="2.2" fill="#ff8c1a"/><circle cx="8" cy="6.2" r="2" fill="#fff"/><path fill="#fff" fill-opacity=".85" d="M4.2 12.2a3.8 3.8 0 0 1 7.6 0z"/>'
    }
};
/** 自绘图标挂的后缀 / 文件名。 */
const CUSTOM_EXTS = {sb3: 'sb3', sprite3: 'sprite3', sprite2: 'sprite3'};
// 扩展靠 kind === 'Extension' 认（只有根目录那一个 extension.js 才是扩展），不按文件名：
// 别处一个叫 extension.js 的普通脚本不该顶着扩展的图标。

/* 取图标 ------------------------------------------------------------------ */

const iconsDir = path.join(pkgDir, 'icons');
const defs = manifest.iconDefinitions;
const idOf = id => defs[id]?.iconPath.split('/').pop().replace(/\.svg$/, '');
const symbols = new Map(); // 图标名 -> {viewBox, body}
const warn = [];

const clean = svg => {
    const m = svg.match(/<svg\b([^>]*)>([\s\S]*)<\/svg>\s*$/);
    if (!m) {
        throw new Error('不是 SVG');
    }
    const vb = m[1].match(/viewBox="([^"]+)"/);
    const body = m[2]
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/<(title|desc|metadata)[\s\S]*?<\/\1>/g, '')
        .replace(/\s+xmlns(:\w+)?="[^"]*"/g, '')
        .replace(/\s+(data-[\w-]+|class)="[^"]*"/g, '')
        .replace(/\s*\/>/g, '/>')
        .replace(/>\s+</g, '><')
        .replace(/\s{2,}/g, ' ')
        .trim();
    // 根元素上的 fill="none" 之类要带到 symbol 上：不带的话，没写 fill 的占位矩形会变成黑块
    const attrs = [...m[1].matchAll(/\s(fill|fill-rule|clip-rule|stroke|stroke-width|stroke-linecap|stroke-linejoin|opacity)="([^"]*)"/g)]
        .map(a => ` ${a[1]}="${a[2]}"`).join('');
    return {viewBox: vb ? vb[1] : '0 0 16 16', body, attrs};
};

/** 读一个 Material 图标并登记成 symbol，返回图标名。 */
const take = name => {
    if (!symbols.has(name)) {
        const file = path.join(iconsDir, `${name}.svg`);
        if (!fs.existsSync(file)) {
            throw new Error(`包里没有 ${name}.svg`);
        }
        const sym = clean(fs.readFileSync(file, 'utf8'));
        if (/\bid="/.test(sym.body)) {
            // 内部 id（渐变 / 裁剪）会在合并后撞名；给它加上图标名前缀
            sym.body = sym.body.replace(/\bid="([^"]+)"/g, `id="${name}-$1"`)
                .replace(/url\(#([^)]+)\)/g, `url(#${name}-$1)`)
                .replace(/href="#([^"]+)"/g, `href="#${name}-$1"`);
        }
        symbols.set(name, sym);
    }
    return name;
};

const extMap = {};
const nameMap = {};
// 官方没给、但就是同一种东西的后缀 / 文件名，借别人的图标
// ogg 在 Scratch 里几乎都是声音，官方却把它归到视频
const EXT_ALIAS = {ogg: 'mp3', text: 'txt', midi: 'mid', make: 'mk', gitignore: 'gitattributes'};
const lightOf = {}; // 图标名 -> 它的浅色版图标名

const withLight = (id, lightId) => {
    const name = take(idOf(id));
    if (lightId) {
        lightOf[name] = take(idOf(lightId));
    }
    return name;
};

for (const ext of EXTS) {
    if (CUSTOM_EXTS[ext]) {
        continue;
    }
    const id = manifest.fileExtensions[EXT_ALIAS[ext] ?? ext] ?? (EXT_ALIAS[ext] ? manifest.fileNames[EXT_ALIAS[ext]] : undefined);
    if (!id) {
        warn.push(`后缀 .${ext} 没有官方图标，走兜底`);
        continue;
    }
    extMap[ext] = withLight(id, manifest.light?.fileExtensions?.[ext]);
}
for (const name of NAMES) {
    const id = manifest.fileNames[name];
    if (!id) {
        warn.push(`文件名 ${name} 没有官方图标`);
        continue;
    }
    nameMap[name] = withLight(id, manifest.light?.fileNames?.[name]);
}
nameMap['.env'] = extMap.env;
for (const [ext, name] of Object.entries(CUSTOM_EXTS)) {
    symbols.set(name, CUSTOM[name]);
    extMap[ext] = name;
}
symbols.set('extension', CUSTOM.extension);

/** kind 对应的图标（kind 是 Gandi 自己的五种类型加一个通用文件）。 */
const kindMap = {
    JavaScript: extMap.js, Python: extMap.py, Json: extMap.json, GLSL: extMap.glsl, Extension: 'extension',
    File: take(idOf(manifest.file))
};
const fallback = kindMap.File;

// 文件夹用 CSS 变量里的 data URI 画，不进 sprite（树里文件夹是 span 不是 svg）
const folderSvg = id => {
    const sym = clean(fs.readFileSync(path.join(iconsDir, `${idOf(id)}.svg`), 'utf8'));
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${sym.viewBox}"${sym.attrs}>${sym.body}</svg>`;
};
const dataUri = svg => `url("data:image/svg+xml,${encodeURIComponent(svg).replace(/%20/g, ' ').replace(/'/g, '%27')}")`;
const folderCss = `/* 由 scripts/build-file-icons.mjs 生成，别手改 */
:root {
    --fi-folder: ${dataUri(folderSvg(manifest.folder))};
    --fi-folder-open: ${dataUri(folderSvg(manifest.folderExpanded))};
}
`;

/* 输出 -------------------------------------------------------------------- */

const symbolXml = [...symbols.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([name, s]) => `<symbol id="fi-${name}" viewBox="${s.viewBox}"${s.attrs ?? ''}>${s.body}</symbol>`)
    .join('');
const sprite = `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute" aria-hidden="true">` +
    `<filter id="fi-mono" color-interpolation-filters="sRGB"><feFlood style="flood-color:var(--g-text-dim,#8b93a7)"/><feComposite in2="SourceAlpha" operator="in"/></filter>` +
    `${symbolXml}</svg>`;

const spriteTs = `/* 由 scripts/build-file-icons.mjs 生成，别手改。图标来自 Material Icon Theme ${pkgJson.version}（MIT，见 LICENSES/material-icon-theme.txt）。 */
export const SPRITE = ${JSON.stringify(sprite)};
`;
const sortObj = o => Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
const mapTs = `/* 由 scripts/build-file-icons.mjs 生成，别手改。 */

/** 后缀（小写、不带点）-> 图标名（sprite 里的 symbol id 是 \`fi-\` + 图标名）。 */
export const EXT_ICON: Record<string, string> = ${JSON.stringify(sortObj(extMap), null, 4)};

/** 完整文件名（小写）-> 图标名，优先于后缀。 */
export const NAME_ICON: Record<string, string> = ${JSON.stringify(sortObj(nameMap), null, 4)};

/** Gandi 的文件类型 -> 图标名。 */
export const KIND_ICON: Record<string, string> = ${JSON.stringify(kindMap, null, 4)};

/** 有专门浅色版的图标：图标名 -> 浅色版图标名（浅色主题下用）。 */
export const LIGHT_ICON: Record<string, string> = ${JSON.stringify(sortObj(lightOf), null, 4)};

/** 什么都对不上时的通用文件图标。 */
export const FALLBACK_ICON = ${JSON.stringify(fallback)};
`;

fs.mkdirSync(outDir, {recursive: true});
fs.writeFileSync(path.join(outDir, 'sprite.ts'), spriteTs);
fs.writeFileSync(path.join(outDir, 'map.ts'), mapTs);
fs.writeFileSync(path.join(outDir, 'folders.css'), folderCss);

const bytes = Buffer.byteLength(spriteTs) + Buffer.byteLength(folderCss);
console.log(`图标 ${symbols.size} 个，后缀 ${Object.keys(extMap).length}，文件名 ${Object.keys(nameMap).length}，` +
    `浅色版 ${Object.keys(lightOf).length}；sprite.ts ${Buffer.byteLength(spriteTs)} B，合计 ${bytes} B`);
warn.forEach(w => console.warn(`警告：${w}`));
if (bytes > BUDGET) {
    console.error(`超出预算 ${BUDGET} B`);
    process.exit(1);
}
