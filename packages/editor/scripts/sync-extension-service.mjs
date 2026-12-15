// Mirror Gandi's official extension service into public/extensions-service/.
//
// The service is a webpack bundle hosted outside this repo (see manifest.json
// for the exact source URL it was taken from): a small bootstrap main.js whose
// runtime lazy-loads one chunk per extension from static/js/. The editor
// (extensions/services.ts) loads main.js through the VM, which registers the
// whole catalogue as ``official`` extensions; the per-extension chunks then
// load on demand through the webpack runtime's public path.
//
// Mirroring it here makes the library work without the upstream host: the
// editor points at the copy (config/site.ts falls back to it), and the one
// public-path assignment in main.js is rewritten to read the base the editor
// injects (window.__TURBO_EXT_SERVICE_BASE__), because the VM executes the
// fetched source through `new Function` -- there is no <script> element (and
// no document.currentScript) to derive the path from at runtime.
//
// Usage:
//   node scripts/sync-extension-service.mjs [--url <main.js URL>] [--out <dir>]
// Re-running replaces the mirrored chunks wholesale and drops stale hashed
// files, so upstream rebuilds (new chunk hashes) do not accumulate.

import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const editorRoot = path.resolve(here, '..');

// The bootstrap the live Gandi deployment (gandi.kuke.ink/editor/gandi) bakes
// into its config. Recorded in manifest.json on every sync; --url overrides.
const DEFAULT_SOURCE_URL = 'https://static.xiguacity.cn/h1t86b7fg6c7k36wnt0cb30m/static/js/main.js';

const args = process.argv.slice(2);
const argValue = name => {
    const i = args.indexOf(name);
    return i >= 0 && args[i + 1] ? args[i + 1] : null;
};

const outDir = path.resolve(editorRoot, argValue('--out') ?? path.join('public', 'extensions-service'));
const manifestPath = path.join(outDir, 'manifest.json');

const previousSource = (() => {
    try {
        return JSON.parse(readFileSync(manifestPath, 'utf8'))?.sourceUrl ?? null;
    } catch {
        return null;
    }
})();
const sourceUrl = argValue('--url') ?? previousSource ?? DEFAULT_SOURCE_URL;

const sha256 = buf => `sha256:${createHash('sha256').update(buf).digest('hex')}`;

const fetchText = async (url, what) => {
    let lastErr;
    for (let attempt = 0; attempt < 3; attempt++) {
        try {
            const res = await fetch(url, {headers: {accept: '*/*'}});
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            return {text: await res.text(), finalUrl: res.url || url};
        } catch (err) {
            lastErr = err;
            await new Promise(r => setTimeout(r, 500 * (attempt + 1)));
        }
    }
    throw new Error(`failed to fetch ${what} (${url}): ${lastErr?.message ?? lastErr}`);
};

/** Balanced-brace object literal starting at the first `{` at/after `from`. */
const objectLiteralAt = (text, from) => {
    const start = text.indexOf('{', from);
    if (start < 0) return null;
    let depth = 0;
    let inString = false;
    for (let i = start; i < text.length; i++) {
        const ch = text[i];
        if (inString) {
            if (ch === '\\') i++;
            else if (ch === '"') inString = false;
            continue;
        }
        if (ch === '"') inString = true;
        else if (ch === '{') depth++;
        else if (ch === '}' && --depth === 0) return text.slice(start, i + 1);
    }
    return null;
};

const entriesOf = literal => {
    const map = new Map();
    for (const m of literal.matchAll(/(\d+):"([^"]*)"/g)) map.set(Number(m[1]), m[2]);
    return map;
};

const main = async () => {
    console.log(`source: ${sourceUrl}`);
    const {text: mainText} = await fetchText(sourceUrl, 'service bootstrap');

    // --- public path ------------------------------------------------------
    // Exactly one `<require>.p = "<url>"` assignment carries the base the
    // chunk loader prepends to every chunk URL.
    const pathMatches = [...mainText.matchAll(/([A-Za-z_$][\w$]*)\.p="((?:https?:\/\/|\/)[^"]*)"/g)];
    if (pathMatches.length !== 1) {
        throw new Error(`expected exactly one webpack public-path assignment, found ${pathMatches.length}; refusing to patch blindly`);
    }
    const [pathMatch] = pathMatches;
    const [, requireVar, publicBaseRaw] = pathMatch;
    const publicBase = publicBaseRaw.endsWith('/') ? publicBaseRaw : `${publicBaseRaw}/`;
    console.log(`public path: ${publicBase}`);

    // Rewrite it to the base the editor injects before loading the service
    // (assetUrl('extensions-service/')), so the mirror works under any
    // deployment base / embed host / desktop origin. The "./" fallback is
    // the service's own directory: static catalogue extraction resolves the
    // public path against the service URL, and the editor always injects
    // the global before loading a mirror URL anyway.
    const patchedMain = mainText.replace(
        pathMatch[0],
        `${requireVar}.p=window.__TURBO_EXT_SERVICE_BASE__||"./"`
    );
    if (patchedMain === mainText) throw new Error('public-path rewrite did not apply');
    // Same parse the VM loader does before executing (extension-load-helper).
    new Function(`"use strict";\n${patchedMain}`); // eslint-disable-line no-new

    // --- chunk tables -------------------------------------------------------
    const uIndex = mainText.indexOf('.u=');
    if (uIndex < 0) throw new Error('no webpack chunk-url function (.u=) found in bootstrap');
    const namesLiteral = objectLiteralAt(mainText, uIndex);
    const hashesLiteral = namesLiteral ? objectLiteralAt(mainText, mainText.indexOf(namesLiteral) + namesLiteral.length) : null;
    if (!namesLiteral || !hashesLiteral) throw new Error('chunk name/hash tables not found after .u=');
    const names = entriesOf(namesLiteral);
    const hashes = entriesOf(hashesLiteral);
    if (!hashes.size) throw new Error('chunk hash table is empty');

    const chunks = [...hashes.entries()].map(([id, hash]) => {
        const name = names.get(id) ?? String(id);
        const file = `${name}.${hash}.js`;
        return {id, name, file, url: new URL(`static/js/${file}`, publicBase).href};
    });
    const catalogue = chunks.find(c => c.name === 'extensions');
    console.log(`chunks: ${chunks.length} (catalogue: ${catalogue ? catalogue.file : 'NOT FOUND'})`);
    if (!catalogue) throw new Error('no "extensions" catalogue chunk in the table; refusing to mirror a partial service');

    // --- fetch chunks -------------------------------------------------------
    const results = new Array(chunks.length);
    let cursor = 0;
    const worker = async () => {
        while (cursor < chunks.length) {
            const i = cursor++;
            const chunk = chunks[i];
            const {text} = await fetchText(chunk.url, `chunk ${chunk.file}`);
            results[i] = {...chunk, text};
        }
    };
    await Promise.all(Array.from({length: 8}, worker));

    // --- write mirror ---------------------------------------------------------
    const jsDir = path.join(outDir, 'static', 'js');
    mkdirSync(jsDir, {recursive: true});
    const wanted = new Set(results.map(c => c.file));
    for (const existing of readdirSync(jsDir)) {
        if (!wanted.has(existing)) {
            rmSync(path.join(jsDir, existing));
            console.log(`removed stale chunk ${existing}`);
        }
    }
    let totalBytes = 0;
    const chunkRecords = results.map(({text, ...chunk}) => {
        const buf = Buffer.from(text, 'utf8');
        totalBytes += buf.length;
        writeFileSync(path.join(jsDir, chunk.file), buf);
        return {id: chunk.id, name: chunk.name, file: chunk.file, bytes: buf.length, sha256: sha256(buf)};
    });
    const mainBuf = Buffer.from(patchedMain, 'utf8');
    writeFileSync(path.join(outDir, 'main.js'), mainBuf);

    const manifest = {
        sourceUrl,
        publicPath: publicBase,
        mirroredAt: new Date().toISOString(),
        main: {file: 'main.js', bytes: mainBuf.length, sha256: sha256(mainBuf)},
        chunks: chunkRecords,
        totalBytes: totalBytes + mainBuf.length
    };
    writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

    writeFileSync(path.join(outDir, 'README.md'), `# Extension service mirror

A verbatim mirror of Gandi's official extension service bundle, synced by
\`packages/editor/scripts/sync-extension-service.mjs\`
(\`pnpm --filter @gandi3/editor extensions:sync\`).

- Source: ${sourceUrl}
- Mirrored at: ${manifest.mirroredAt}
- Chunks: ${chunkRecords.length} (\`static/js/\`), catalogue chunk: \`${catalogue.file}\`
- The single public-path assignment in \`main.js\` is rewritten to read
  \`window.__TURBO_EXT_SERVICE_BASE__\` (injected by the editor from
  \`assetUrl('extensions-service/')\`); everything else is byte-identical to
  upstream, see \`manifest.json\` for per-file sha256.

Each extension keeps its own author's license (LGPL-2.1 by default in the
upstream \`custom-extension\` sources, with per-extension exceptions). This
directory is a redistribution of those bundles for offline/self-hosted use;
do not edit the chunk files by hand -- re-run the sync script instead.
`);
    if (!existsSync(path.join(outDir, 'LICENSE'))) {
        writeFileSync(path.join(outDir, 'LICENSE'), `The files in this directory are a mirror of Gandi's official extension
service bundle (see README.md / manifest.json for provenance). Each
extension retains its original author's license -- LGPL-2.1 by default
for the upstream custom-extension sources, with per-extension
exceptions noted by their authors. The editor that loads them is MIT
licensed (see the repository LICENSE); these bundled extension chunks
are not covered by it.
`);
    }

    // Audit hint for the CCW-dependent screen (catalogue.ts): which chunks
    // mention a CCW/Cocrea endpoint. Informational only -- the hide list
    // itself is curated in code.
    const ccwHits = results
        .filter(c => /ccw\.site|cocrea\.world/i.test(c.text))
        .map(c => c.name);
    console.log(`\nmirrored ${chunkRecords.length} chunks, ${(manifest.totalBytes / 1024 / 1024).toFixed(2)} MB -> ${path.relative(editorRoot, outDir)}`);
    console.log(`chunks mentioning a ccw.site/cocrea endpoint (${ccwHits.length}): ${ccwHits.join(', ') || '(none)'}`);
    console.log('next: run the CCW audit (grep the chunks) and update CCW_DEPENDENT_EXTENSIONS in src/extensions/catalogue.ts');
};

main().catch(err => {
    console.error(`sync-extension-service: ${err.message}`);
    process.exit(1);
});
