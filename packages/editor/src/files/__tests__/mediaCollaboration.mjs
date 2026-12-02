/* Media-source collaboration regressions. Run: node src/files/__tests__/mediaCollaboration.mjs
 * Uses the existing esbuild + node:assert style. Mocks transport/VM dependencies;
 * these assertions are unit behavior, not a substitute for two-peer browser E2E.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
const here = path.dirname(fileURLToPath(import.meta.url));
const events = new Map();
const files = new Map();
const bytes = new Map();
const opened = [];
globalThis.__mediaCollabTest = {events, files, bytes, opened, warnings: [], rejectDecode: false};
const stubs = {
    react: 'export const useSyncExternalStore = (_subscribe, read) => read();',
    './followView': 'export const fileDock = () => ({openBeside: (...args) => globalThis.__mediaCollabTest.opened.push(args)});',
    './gandiFiles': 'export const getFileById = id => globalThis.__mediaCollabTest.files.get(id); export const readFileBytes = id => globalThis.__mediaCollabTest.bytes.get(id); export const writeFileBytesById = () => {};',
    // mediaSource（造型当文件源）跟着 mediaOpen 进来：这里测的都是真文件，角色和权限给个空的
    '@/collab/session': 'export const canEdit = () => true;',
    '@/i18n': 'export const t = value => value;',
    '@/ui/toast': 'export const toast = {warn: value => globalThis.__mediaCollabTest.warnings.push(value)};',
    '@/sound2/io/midiIn': 'export const parseMidiWithReport = () => ({score:{tracks:[{}]}});',
    '@/panels/registry': 'export const panelId = kind => kind;',
    '@/dock/closeGuard': 'export const registerPanelCloseGuard = () => {};',
    './mediaPreflight': 'export const preflightMedia = async () => {if(globalThis.__mediaCollabTest.rejectDecode) throw new Error("decode");};',
    '@/vm/engine': 'export const engine = {vm:{runtime:{on:(event,fn)=>globalThis.__mediaCollabTest.events.set(event,fn)}}}; export const targetById = () => null;'
};
const {outputFiles} = await build({entryPoints:[path.join(here, '../mediaOpen.ts')], bundle:true,
    platform:'node', format:'esm', write:false, logLevel:'silent', plugins:[{name:'media-test-stubs',setup(b){
        b.onResolve({filter:/.*/}, args => args.path in stubs ? {path:args.path,namespace:'stub'} : undefined);
        b.onLoad({filter:/.*/,namespace:'stub'}, args=>({contents:stubs[args.path],loader:'js'}));
    }}]});
const M = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString('base64')}`);
let count = 0;
const test = async (name, fn) => {await fn(); ++count; console.log(`ok   ${name}`);};
const remote = () => events.get('GANDI_ASSET_UPDATE_FROM_SERVER')();
for (const [kind, ext, read] of [['image','png',M.imageSource],['audio','wav',M.audioSource],['video','webm',M.videoSource]]) {
    const id = `${kind}-stable-id`;
    files.set(id,{id,dataFormat:ext}); bytes.set(id,new Uint8Array([0,255,128,13]));
    await test(`${kind}: open by file ID and preserve on re-open`, async()=>{
        await M.openMediaInEditor(id,kind); const source = read();
        assert.equal(source.id,id); await M.openMediaInEditor(id,kind);
        assert.equal(read(),source,'same source must not discard dirty edits');
    });
    await test(`${kind}: unchanged-byte remote event does not refresh`,()=>{
        const source=read(); remote(); assert.equal(read(),source);
    });
    await test(`${kind}: clean binary remote replacement refreshes revision`,()=>{
        const before=read(); bytes.set(id,new Uint8Array([255,0,129,10])); remote();
        assert.equal(read().id,id); assert.equal(read().revision,before.revision+1);
        assert.equal(M.mediaExternalRevision(kind),0);
    });
    await test(`${kind}: dirty remote replacement preserves local source and signals conflict`,()=>{
        const off=M.registerMediaDirty(kind,()=>true); const before=read();
        bytes.set(id,new Uint8Array([128,255,0,9])); remote();
        assert.equal(read(),before); assert.equal(M.mediaExternalRevision(kind),1);
        M.clearMediaExternalRevision(kind); assert.equal(M.mediaExternalRevision(kind),0);
        remote(); assert.equal(M.mediaExternalRevision(kind),0); off();
    });
}
await test('audio: same ID changes preview/edit without replacing source and obeys dirty mode guard', async () => {
    const source = M.audioSource();
    await M.openMediaInEditor(source.id, 'audio', {audioMode: 'preview'});
    assert.equal(M.getAudioMode(), 'preview'); assert.equal(M.audioSource(), source);
    await M.openMediaInEditor(source.id, 'audio'); assert.equal(M.getAudioMode(), 'edit');
    const off = M.registerAudioModeGuard(async () => false);
    await M.openMediaInEditor(source.id, 'audio', {audioMode: 'preview'});
    assert.equal(M.getAudioMode(), 'edit'); assert.equal(M.audioSource(), source); off();
    await M.setAudioMode('preview'); assert.equal(M.getAudioMode(), 'preview');
});
await test('audio: unsupported callback only decode failure, never dirty switch refusal', async () => {
    const id = 'other-audio'; files.set(id, {id, dataFormat: 'ogg'}); bytes.set(id, new Uint8Array([1]));
    const source = M.audioSource(); let fallback = 0;
    globalThis.__mediaCollabTest.rejectDecode = true;
    await M.openMediaInEditor(id, 'audio', {audioMode: 'preview', onUnsupported: () => ++fallback});
    assert.equal(fallback, 1); assert.equal(M.audioSource(), source);
    globalThis.__mediaCollabTest.rejectDecode = false;
    const off = M.registerMediaLeaveGuard('audio', () => false);
    await M.openMediaInEditor(id, 'audio', {audioMode: 'preview', onUnsupported: () => ++fallback});
    assert.equal(fallback, 1); assert.equal(M.audioSource(), source); off();
});
await test('audio: mode requests invalidate older async transitions', async () => {
    await M.setAudioMode('edit'); let complete;
    const off = M.registerAudioModeGuard(() => new Promise(resolve => {complete = resolve;}));
    const pending = M.setAudioMode('preview');
    await M.setAudioMode('edit'); complete(true);
    assert.equal(await pending, false); assert.equal(M.getAudioMode(), 'edit'); off();
});
await test('MIDI: preview request still selects direct score editing', async () => {
    const id = 'score-midi'; files.set(id, {id, dataFormat: 'mid'}); bytes.set(id, new Uint8Array([1]));
    await M.openMediaInEditor(id, 'audio', {audioMode: 'preview'});
    assert.equal(M.getAudioMode(), 'edit'); assert.equal(M.audioSource().id, id);
});
console.log(`\n${count}/${count} passed`);
delete globalThis.__mediaCollabTest;
