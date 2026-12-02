// Run: node --test src/agent/__tests__/extensionServiceManifest.mjs
// Untrusted fixtures are always parsed as text; only our TypeScript is transpiled/imported.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync, existsSync} from 'node:fs';
import {createRequire} from 'node:module';
import {pathToFileURL} from 'node:url';
const require = createRequire(import.meta.url);
const ts = require('typescript');
const transpile = source => ts.transpileModule(source, {compilerOptions: {
    target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.ES2020
}}).outputText;
const dataURL = source => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`;
const shaURL = dataURL(transpile(readFileSync(new URL('../sha256.ts', import.meta.url), 'utf8')));
const compiled = transpile(readFileSync(new URL('../extensionServiceManifest.ts', import.meta.url), 'utf8'))
    .replace("from 'acorn'", `from '${pathToFileURL(require.resolve('acorn')).href}'`)
    .replace("from './sha256'", `from '${shaURL}'`);
const {extractServiceManifest: extract, SERVICE_MANIFEST_LIMITS: limits} = await import(dataURL(compiled));
const base = 'https://static.example.test/version/service.js';
const bootstrap = `(()=>{const r={};r.p="https://static.example.test/version/";
r.u=i=>"static/js/"+({1499:"gandi_kamera",2991:"extensions"}[i]||i)+"."+{1499:"abc123",2991:"def456",6387:"feed01"}[i]+".js";
const loader=()=>Promise.all([r.e(6387),r.e(2991)]).then(r.bind(r,20163));
r.d(out,{default:()=>loader});})();`;
const camera = `{Extension:()=>r.e(1499).then(r.bind(r,52260)),info:{extensionId:"GandiKamera",name:"camera.name",description:"camera.desc",doc:"camera.doc",tags:["camera"],authors:[{name:"Author",url:"https://example.test"}]},l10n:{"zh-cn":{"camera.name":"相机","camera.desc":"控制相机，让所有角色自动移动。","camera.doc":"https://example.test/cn"},en:{"camera.name":"Camera","camera.desc":"Move all sprites with the camera.","camera.doc":"https://example.test/en"}}}`;
const registry = `export default {GandiKamera:${camera}};`;

test('literal export, exact chunk URL, bilingual real text and content fingerprint', () => {
    const out = extract(bootstrap + '\n' + registry, base);
    assert.equal(out.entries.length, 1);
    const row = out.entries[0];
    assert.equal(row.id, 'GandiKamera');
    assert.equal(row.sourceUrl, 'https://static.example.test/version/static/js/gandi_kamera.abc123.js');
    assert.deepEqual({...row.names}, {'zh-cn':'相机',en:'Camera'});
    assert.match(row.descriptions.en, /all sprites/);
    assert.equal(row.docURLs.en, 'https://example.test/en');
    assert.deepEqual(row.tags, ['camera']);
    assert.deepEqual(row.authors, [{name:'Author',url:'https://example.test'}]);
    assert.equal(row.metadataComplete, true);
    assert.equal(out.complete, true);
    assert.match(out.sourceVersion, /^sha256:[a-f0-9]{64}$/);
    assert.equal(extract(bootstrap + '\n' + registry, base).sourceVersion, out.sourceVersion);
});

test('a factory with only a literal registry return is inspected, never called', () => {
    const out=extract(bootstrap+'\nexport default ()=>({camera:'+camera+'});',base);
    assert.equal(out.entries[0].id,'GandiKamera');
    assert.equal(out.complete,true);
});

test('bootstrap discovery prioritizes one catalogue over numeric dependencies', () => {
    const out = extract(bootstrap, base);
    assert.deepEqual(out.manifestSourceUrls, [
        'https://static.example.test/version/static/js/extensions.def456.js',
        'https://static.example.test/version/static/js/6387.feed01.js'
    ]);
    assert.equal(out.entries.length, 0);
    assert.equal(out.status, 'partial');
});

test('only attribute exported operands, not unrelated cards or arbitrary fake export calls', () => {
    const unrelated = `const decoy=${camera.replaceAll('GandiKamera', 'Decoy')};`;
    const out = extract(bootstrap + '\n' + unrelated + '\n' + registry, base);
    assert.deepEqual(out.entries.map(row=>row.id), ['GandiKamera']);
    assert.equal(extract(`fake.d(out,{default:()=>decoy});${unrelated}`, base).entries.length, 0);
});

test('exported alias and compiled merges retain evidence but never claim helper output', () => {
    const source = bootstrap + `\nconst a=${camera}; const unrelated=${camera.replaceAll('GandiKamera','Decoy')};
    const composed=merge(merge({}, {camera:a}),other);export default composed;`;
    const out = extract(source, base);
    assert.deepEqual(out.entries.map(row=>row.id), ['GandiKamera']);
    assert.equal(out.complete, false);
});

test('compiled computed-key insertion attributes its third operand only', () => {
    const out = extract(bootstrap + `\nconst a=${camera};const b={};
    const rows=merge((insert(b,a.info.extensionId,a),insert(b,"second",${camera.replaceAll('GandiKamera','second')})),{});
    export default rows;`, base);
    assert.deepEqual(out.entries.map(row=>row.id).sort(), ['GandiKamera','second']);
    assert.equal(out.complete, false);
});

test('webpack bootstrap selects the actual export module, excluding another default card module', () => {
    const bundle = `(self.webpackChunkFixture=self.webpackChunkFixture||[]).push([[2991],{
        20163:(module,exports,r)=>{r.d(exports,{default:()=>rows});const rows={camera:${camera}};},
        99999:(module,exports,r)=>{r.d(exports,{default:()=>rows});const rows={decoy:${camera.replaceAll('GandiKamera','Decoy')}};}
    }]);`;
    const out = extract(bootstrap+'\n'+bundle,base);
    assert.deepEqual(out.entries.map(row=>row.id),['GandiKamera']);
});

test('literal JSON metadata fills helper operands without executing a JSON call from source', () => {
    const json = JSON.stringify({info:{extensionId:'jsonCard',name:'json.name'},strings:{en:{'json.name':'JSON card'}}});
    const out = extract(bootstrap+`\nconst data=JSON.parse(${JSON.stringify(json)});
        export default {json:{Extension:()=>r.e(1499).then(r.bind(r,1)),info:merge({},data.info),l10n:data.strings}};`,base);
    assert.equal(out.entries[0].id,'jsonCard');
    assert.equal(out.entries[0].names.en,'JSON card');
    assert.equal(out.entries[0].metadataComplete,false);
});

test('helpers, factories, getters, getInfo and hostile source never execute', () => {
    globalThis.__manifestPoison = 0;
    const poison = '(()=>{globalThis.__manifestPoison++;throw Error("executed")})()';
    const source = bootstrap + `\n${poison};export default {camera:{Extension:${poison},info:helper(${camera.match(/info:(.*),l10n:/s)[1]}),l10n:${poison}}};`;
    const out = extract(source, base);
    assert.equal(globalThis.__manifestPoison, 0);
    assert.equal(out.entries.length, 1);
    assert.equal(out.entries[0].metadataComplete, false);
    assert.equal(out.complete, false);
    delete globalThis.__manifestPoison;
});

test('duplicate ids, spreads, mutation and external dictionaries remain honest partial', () => {
    const duplicate = extract(bootstrap + `\nexport default {a:${camera},b:${camera}}`, base);
    assert.equal(duplicate.entries.length, 0);
    assert.ok(duplicate.diagnostics.includes('duplicate-extension-ids'));
    assert.equal(extract(bootstrap + '\n' + registry.replace('export default {','export default {...unknown,'), base).complete, false);
    const external = extract(bootstrap + '\nexport default {camera:' + camera.slice(0,camera.indexOf(',l10n:')) + ',l10n:external}};', base);
    assert.equal(external.entries[0].metadataComplete, false);
});

test('reject oversized, deep and long recursive expression input before AST allocation', () => {
    assert.equal(limits.sourceBytes, 2 * 1024 * 1024);
    const sources = [
        ' '.repeat(limits.sourceBytes + 1),
        'export default ' + '['.repeat(1000) + '0' + ']'.repeat(1000),
        'export default ' + '!'.repeat(10000) + '0',
        'export default ' + 'x='.repeat(10000) + '0',
        'export default ' + 'x?x:'.repeat(10000) + '0',
        'export default ' + 'x=>'.repeat(10000) + '0',
        'export default ' + '(x)=>'.repeat(10000) + '0'
    ];
    for (const source of sources) {
        const out = extract(source, base);
        assert.equal(out.complete, false);
        assert.equal(out.entries.length, 0);
        assert.equal(out.astNodeCount, 0);
        assert.ok(out.diagnostics.some(d=>/limit/.test(d)));
    }
    assert.equal(extract('export default {', base).astNodeCount, 0);
    assert.ok(extract(registry,'http://example.test').diagnostics.includes('invalid-https-base-url'));
});

const fixtureRoot = process.env.EXTENSION_MANIFEST_FIXTURE_DIR || '';
const cataloguePath = `${fixtureRoot}/extension-catalogue-source.js`;
const bootstrapPath = `${fixtureRoot}/camera-service-source.js`;
test('optional real full fixture: exported 90 cards, exact camera primary and bilingual introductions',
    {skip: !existsSync(cataloguePath) || !existsSync(bootstrapPath)}, () => {
    const boot = readFileSync(bootstrapPath,'utf8');
    const catalogue = readFileSync(cataloguePath,'utf8');
    const realBase = 'https://extensions.example.test/main.js';
    const out = extract(boot+'\n'+catalogue, realBase);
    assert.equal(out.entries.length, 90);
    const camera = out.entries.find(row=>row.id==='GandiKamera');
    assert.ok(camera);
    const mapped = out.chunkUrls.find(row=>row.chunkId===1499);
    assert.equal(camera.sourceUrl, mapped.sourceUrl);
    assert.equal(camera.sourceUrl,'https://extensions.example.test/static/js/gandi_kamera.a7de2d08.js');
    assert.match(camera.sourceUrl, /\/static\/js\/gandi_kamera\.[a-f0-9]+\.js$/);
    assert.match(camera.names['zh-cn'], /相机/);
    assert.match(camera.descriptions['zh-cn'], /所有角色/);
    assert.match(camera.descriptions.en, /all the sprites/);
    assert.equal(out.complete, false);
    const main = extract(boot,realBase);
    assert.match(main.manifestSourceUrls[0], /\/extensions\./);
    assert.equal(main.manifestSourceUrls.length,2);
});
