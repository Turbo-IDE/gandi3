import fs from 'node:fs';
import path from 'node:path';
import type {Plugin} from 'vite';

/**
 * scratch-vm and scratch-render-fonts are written for webpack, and a handful
 * of their imports name a webpack loader inline:
 *
 *     require('base64-loader!./NotoSans-Medium.ttf')
 *     require('worker-loader?inline=true!./extension-worker')
 *     require('./tw-load-script-as-plain-text!./tw-iframe-extension-worker-entry')
 *
 * There are exactly three of these across both packages.  Rewriting them in
 * the engine would be a fork of someone else's source for no reason, and
 * building the engine with webpack first would cost a build step on every
 * edit, so they are translated here into what Vite already does natively.
 */
/**
 * brfs, for the two packages that were written expecting it.
 *
 * `grapheme-breaker` and `linebreak` read their Unicode tables with
 *
 *     fs.readFileSync(__dirname + '/classes.trie')
 *
 * and ship that source as it is, because browserify's brfs transform replaces
 * the call with the file's contents when the bundle is built.  Nothing here
 * runs brfs, so the built page opens on "__dirname is not defined" -- the one
 * line that kills the whole editor.
 *
 * So the same substitution is made here: the call becomes the bytes.  Only
 * this shape is handled, which is the only shape those two packages use; a
 * readFileSync of anything else is left alone rather than quietly turned into
 * something that is not what it says.
 */
const inlineReadFileSync = (code: string, id: string): string | null => {
    if (!code.includes('__dirname') || !code.includes('readFileSync')) {
        return null;
    }
    const dir = path.dirname(id.split('?')[0]);
    const pattern = /[\w$.]*\breadFileSync\(\s*__dirname\s*\+\s*(['"])([^'"]+)\1\s*(?:,\s*(['"])([^'"]+)\3\s*)?\)/g;
    let changed = false;
    const out = code.replace(pattern, (whole, _q, rel, _q2, encoding) => {
        const file = path.join(dir, rel);
        if (!fs.existsSync(file)) {
            return whole;
        }
        changed = true;
        const base64 = JSON.stringify(fs.readFileSync(file).toString('base64'));
        if (encoding === 'base64') {
            return base64;
        }
        if (encoding) {
            return JSON.stringify(fs.readFileSync(file, encoding as BufferEncoding));
        }
        // No encoding asked for means the bytes.  Buffer if the page has one
        // -- these tables are handed to code that indexes them either way.
        return `(typeof Buffer !== 'undefined' ? Buffer.from(${base64}, 'base64') : ` +
            `Uint8Array.from(atob(${base64}), c => c.charCodeAt(0)))`;
    });
    return changed ? out : null;
};

export const webpackLoaderCompat = (): Plugin => {
    const PREFIX = '\0wpl:';

    return {
        name: 'gandi-webpack-loader-compat',
        enforce: 'pre',

        transform(code, id) {
            const inlined = inlineReadFileSync(code, id);
            return inlined === null ? null : {code: inlined, map: null};
        },

        async resolveId(source, importer) {
            if (!importer || !source.includes('!')) {
                return null;
            }
            const bang = source.lastIndexOf('!');
            const loader = source.slice(0, bang);
            const target = source.slice(bang + 1);

            // A font, wanted as a base64 string.
            if (loader.includes('base64-loader')) {
                const file = path.resolve(path.dirname(importer), target);
                return fs.existsSync(file) ? `${PREFIX}base64:${file}` : null;
            }

            // A shader, wanted as text.
            if (loader.includes('raw-loader')) {
                const file = path.resolve(path.dirname(importer), target);
                return fs.existsSync(file) ? `${PREFIX}text:${file}` : null;
            }

            // ify-loader is a browserify transform, applied when the package
            // is built rather than when it is imported.  The import itself
            // just means the module.
            if (loader.includes('ify-loader')) {
                const resolved = await this.resolve(target, importer, {skipSelf: true});
                return resolved ? resolved.id : null;
            }

            // Sandboxed extensions: one wants its worker inlined, the other
            // the text of a built script.  Vite can build a worker, but the
            // engine is CommonJS here and the two interops fight; ?raw would
            // hand back one file's source rather than a bundle of it and
            // everything it imports, which is not the same thing.
            //
            // Neither is needed to open, edit and run a project, so both get a
            // stub that says so if something reaches for it, rather than a
            // half-working one that fails somewhere less obvious.
            if (loader.includes('worker-loader')) {
                return `${PREFIX}noworker:${target}`;
            }
            if (loader.includes('load-script-as-plain-text')) {
                return `${PREFIX}notext:${target}`;
            }

            return null;
        },

        /*
         * What comes back is an ES module, not `module.exports = ...`.
         *
         * These ids begin with a NUL, which marks them as nobody's file, and
         * the commonjs plugin deliberately leaves such modules alone -- so a
         * `module.exports` written here would still say `module.exports` in the
         * built bundle, and the page would open to "module is not defined".
         * The dev server never showed it, because there the same modules go
         * through esbuild instead.
         *
         * `requireReturnsDefault` in the build config is the other half: the
         * importers say `require(...)` and expect the value itself, not a
         * namespace object around it.
         */
        load(id) {
            if (!id.startsWith(PREFIX)) {
                return null;
            }
            const rest = id.slice(PREFIX.length);
            const colon = rest.indexOf(':');
            const kind = rest.slice(0, colon);
            const what = rest.slice(colon + 1);

            if (kind === 'base64') {
                return `export default ${JSON.stringify(fs.readFileSync(what).toString('base64'))};`;
            }
            if (kind === 'text') {
                return `export default ${JSON.stringify(fs.readFileSync(what, 'utf8'))};`;
            }
            if (kind === 'noworker') {
                return [
                    `const message = ${JSON.stringify(
                        `${what}: sandboxed extension workers are not wired up in this build`
                    )};`,
                    'export default class UnsupportedWorker {',
                    '    constructor() { throw new Error(message); }',
                    '}'
                ].join('\n');
            }
            return `export default ''; // ${what}: not wired up in this build`;
        }
    };
};

/**
 * The same translation again, for esbuild.
 *
 * The dev server pre-bundles the engine with esbuild, which does not run Vite
 * plugins, so the rules have to exist in both shapes.  Only the file-reading
 * loaders matter here -- the two stubs are handled by returning empty modules.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const webpackLoaderCompatEsbuild = (): any => ({
    name: 'gandi-webpack-loader-compat',
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    setup(build: any) {
        build.onResolve({filter: /!/}, async (args: {path: string; resolveDir: string; kind: string}) => {
            const bang = args.path.lastIndexOf('!');
            const loader = args.path.slice(0, bang);
            const target = args.path.slice(bang + 1);

            if (loader.includes('base64-loader')) {
                return {path: path.resolve(args.resolveDir, target), namespace: 'wpl-base64'};
            }
            if (loader.includes('raw-loader')) {
                return {path: path.resolve(args.resolveDir, target), namespace: 'wpl-text'};
            }
            if (loader.includes('ify-loader')) {
                // A browserify build transform; the import means the module.
                // These are bare names living in the engine's own node_modules,
                // so esbuild has to resolve them from the importing file.
                return build.resolve(target, {
                    resolveDir: args.resolveDir,
                    kind: args.kind
                });
            }
            if (loader.includes('worker-loader')) {
                return {path: target, namespace: 'wpl-noworker'};
            }
            if (loader.includes('load-script-as-plain-text')) {
                return {path: target, namespace: 'wpl-empty'};
            }
            return null;
        });

        build.onLoad({filter: /.*/, namespace: 'wpl-base64'}, (args: {path: string}) => ({
            contents: `module.exports = ${JSON.stringify(fs.readFileSync(args.path).toString('base64'))};`,
            loader: 'js'
        }));
        build.onLoad({filter: /.*/, namespace: 'wpl-text'}, (args: {path: string}) => ({
            contents: `module.exports = ${JSON.stringify(fs.readFileSync(args.path, 'utf8'))};`,
            loader: 'js'
        }));
        build.onLoad({filter: /.*/, namespace: 'wpl-noworker'}, (args: {path: string}) => ({
            contents: [
                `const message = ${JSON.stringify(
                    `${args.path}: sandboxed extension workers are not wired up in this build`
                )};`,
                'module.exports = class UnsupportedWorker {',
                '    constructor() { throw new Error(message); }',
                '};'
            ].join('\n'),
            loader: 'js'
        }));
        build.onLoad({filter: /.*/, namespace: 'wpl-empty'}, () => ({
            contents: 'module.exports = "";',
            loader: 'js'
        }));

        /*
         * brfs again, this time for the dependency pre-bundle.
         *
         * The Vite plugin's transform hook (inlineReadFileSync above) never sees
         * these files: optimizeDeps runs esbuild on its own, before any Vite
         * transform.  So on the dev server `linebreak` kept its `__dirname` and
         * threw on first use -- and its first use is a sprite saying something,
         * where the throw escapes through stepThreads and stops every other
         * thread for that frame.  Same substitution, same two packages.
         */
        build.onLoad({filter: /[\\/](linebreak|grapheme-breaker)[\\/].*\.js$/}, (args: {path: string}) => {
            const code = fs.readFileSync(args.path, 'utf8');
            const inlined = inlineReadFileSync(code, args.path);
            return inlined === null ? null : {contents: inlined, loader: 'js'};
        });
    }
});

export default webpackLoaderCompat;
