import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const {outputFiles, metafile} = await build({
    stdin: {contents: 'export * from "./saveNotice"; export * from "./pendingNavigation";',
        resolveDir: fileURLToPath(new URL('.', import.meta.url)), loader: 'ts'},
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent', metafile: true,
    plugins: [{name: 'notice-dependencies', setup(builder) {
        builder.onResolve({filter: /^(@\/i18n|@\/ui\/toast|@\/vm\/engine|\.\/navigation|\.\/editorState)$/}, args => ({path: args.path, namespace: 'test'}));
        builder.onLoad({filter: /.*/, namespace: 'test'}, args => ({loader: 'js', contents:
            args.path === '@/i18n' ? 'export const t=(text,args)=>text.replace("{n}",args?.n);' :
            args.path === '@/ui/toast' ? 'export const toast={warn:(text,options)=>globalThis.notices.push({text,options})};' :
            args.path === '@/vm/engine' ? 'export const targetById=id=>globalThis.targets.get(id);' :
            args.path === './navigation' ? 'export const codeEditorVisible=e=>e.visible; export const codePageOfBlock=()=>globalThis.blockPage; export const requestCodeNavigation=r=>{globalThis.blockRequests.push(r);return {kind:"fallback"};};' :
            'export const pendingCodeDocs=()=>globalThis.pending;'
        }));
    }}]
});
const pendingDoc = (targetId, pageId, unappliedCount = 1) => {
    const range = {startLineNumber: 999, startColumn: 1, endLineNumber: 1000, endColumn: 10};
    const segment = {key: 'new:1', kind: 'script', topId: null, fresh: true, text: 'valid'};
    const doc = {targetId, pageId, unappliedCount, segments: [segment], version: 1,
        model: {isDisposed: () => false, getVersionId() {return doc.version;}},
        textOf: () => 'invalid pending last line', rangeOf: () => range};
    return doc;
};
const setup = () => {
    const frames = new Map(); let sequence = 0;
    const context = {module: {exports: {}}, notices: [], pending: [], targets: new Map(), blockRequests: [],
        window: {requestAnimationFrame: fn => {frames.set(++sequence, fn); return sequence;},
            cancelAnimationFrame: id => frames.delete(id), setTimeout: () => 1, clearTimeout: () => {}}};
    vm.runInNewContext(outputFiles[0].text, context);
    return {...context.module.exports, context, tick: () => {
        const next = [...frames.values()]; frames.clear(); next.forEach(fn => fn());
    }};
};

test('ordinary saves with no pending code do not show a notice or load Monaco/PageDoc', () => {
    const {showUnappliedSaveNotice, context} = setup();
    showUnappliedSaveNotice();
    assert.equal(context.notices.length, 0);
    assert.ok(Object.keys(metafile.inputs).every(path => !/pageDoc|monaco/.test(path)));
});

test('notice counts segments across pages, including read-only or broken drafts without mutating them', () => {
    const {showUnappliedSaveNotice, context} = setup();
    context.pending = [
        {targetId: 'a', pageId: 'one', unappliedCount: 2, broken: 'printer failed'},
        {targetId: 'b', pageId: 'two', unappliedCount: 3, isEditable: false}
    ];
    showUnappliedSaveNotice();
    assert.equal(context.notices.length, 1);
    assert.equal(context.notices[0].text, '已保存有效积木，代码有 5 段未应用');
    assert.equal(context.notices[0].options.action.label, '回去改');
    assert.equal(context.notices[0].options.life, 8000);
});

test('action navigates once through the latest live workspace and rechecks pending pages', () => {
    const {showUnappliedSaveNotice, onSaveNoticeNavigation, context} = setup();
    const opened = [];
    onSaveNoticeNavigation(() => assert.fail('older workspace must not duplicate navigation'));
    const dispose = onSaveNoticeNavigation(doc => opened.push(doc));
    context.pending = [{targetId: 'old', pageId: 'old-page', unappliedCount: 1}];
    showUnappliedSaveNotice();
    const next = pendingDoc('new', 'new-page', 2);
    context.pending = [next];
    context.targets.set('new', {codeFiles: {files: [{id: 'new-page'}]}});
    context.notices[0].options.action.run();
    assert.deepEqual(opened, [next]);
    dispose();
    context.pending = [];
    context.notices[0].options.action.run();
    assert.equal(opened.length, 1);
});

test('a dismissed workspace or resolved draft makes an old action harmless', () => {
    const {showUnappliedSaveNotice, onSaveNoticeNavigation, context} = setup();
    const dispose = onSaveNoticeNavigation(() => assert.fail('unmounted workspace'));
    context.pending = [{targetId: 'a', pageId: 'one', unappliedCount: 1}];
    showUnappliedSaveNotice();
    dispose();
    assert.doesNotThrow(() => context.notices[0].options.action.run());
});

const editorFor = doc => {
    const actions = [], decorations = [];
    const off = () => ({dispose() {}});
    return {actions, decorations, visible: true, getModel: () => doc.model, hasWidgetFocus: () => true,
        getDomNode: () => null, focus: () => actions.push('focus'), setSelection: range => actions.push(range),
        revealRangeInCenterIfOutsideViewport: range => actions.push(['center', range]),
        createDecorationsCollection: () => ({set: value => decorations.push(value), clear() {}}),
        onKeyDown: off, onMouseDown: off, onDidChangeModel: off, onDidChangeModelContent: off, onDidBlurEditorWidget: off};
};

test('active page action genuinely selects, centers and flashes the last pending model lines', () => {
    const api = setup(), doc = pendingDoc('a', 'one'), editor = editorFor(doc);
    api.context.targets.set('a', {codeFiles: {files: [{id: 'one'}]}});
    api.context.pending = [doc];
    api.registerPendingCodeNavigation(editor, doc, () => true);
    api.onSaveNoticeNavigation(() => {});
    api.showUnappliedSaveNotice(); api.context.notices[0].options.action.run(); api.tick();
    assert.equal(editor.actions[0], 'focus');
    assert.equal(editor.actions[1].startLineNumber, 999);
    assert.equal(editor.actions[2][0], 'center');
    assert.equal(editor.decorations[0][0].range.startLineNumber, 999);
    assert.equal(api.context.blockRequests.length, 0);
});

test('disposed view cannot consume a queued jump', () => {
    const api = setup(), doc = pendingDoc('a', 'one'), editor = editorFor(doc);
    api.context.targets.set('a', {codeFiles: {files: [{id: 'one'}]}}); api.context.pending = [doc];
    const off = api.registerPendingCodeNavigation(editor, doc, () => true);
    const cancelChrome = api.onSaveNoticeNavigation(() => {}); api.showUnappliedSaveNotice();
    api.context.notices[0].options.action.run(); off(); api.tick();
    assert.equal(editor.actions.length, 0); cancelChrome();
});

test('broken pending model jumps without entering refreshing block bus', () => {
    const api = setup(), doc = pendingDoc('a', 'one'), editor = editorFor(doc);
    doc.broken = 'printer failed'; Object.assign(doc.segments[0], {topId: 'root', fresh: false});
    api.context.blockPage = 'one';
    api.context.targets.set('a', {codeFiles: {files: [{id: 'one'}]}}); api.context.pending = [doc];
    api.registerPendingCodeNavigation(editor, doc, () => true); api.onSaveNoticeNavigation(() => {});
    api.showUnappliedSaveNotice(); api.context.notices[0].options.action.run(); api.tick();
    assert.equal(editor.actions[1].startLineNumber, 999); assert.equal(api.context.blockRequests.length, 0);
});

test('closed view waits for registration; existing error roots reuse bus without replacing error text', () => {
    const api = setup(), doc = pendingDoc('a', 'one'), editor = editorFor(doc);
    Object.assign(doc.segments[0], {topId: 'root', fresh: false, failed: doc.textOf()});
    api.context.blockPage = 'one';
    api.context.targets.set('a', {codeFiles: {files: [{id: 'one'}]}}); api.context.pending = [doc];
    api.onSaveNoticeNavigation(() => {}); api.showUnappliedSaveNotice();
    api.context.notices[0].options.action.run(); api.tick(); assert.equal(editor.actions.length, 0);
    api.registerPendingCodeNavigation(editor, doc, () => true); api.tick();
    assert.equal(editor.actions[1].startLineNumber, 999);
    assert.equal(api.context.blockRequests[0].blockId, 'root');
    assert.equal(doc.textOf(), 'invalid pending last line');
});

for (const mode of ['resolved', 'version', 'page', 'project', 'stale', 'disposed', 'chrome disposed', 'readonly', 'gone']) {
    test(`pending jump lifecycle: ${mode}`, () => {
        const api = setup(), doc = pendingDoc('a', 'one'), editor = editorFor(doc);
        const target = {codeFiles: {files: [{id: 'one'}]}};
        api.context.targets.set('a', target); api.context.pending = [doc];
        api.registerPendingCodeNavigation(editor, doc, () => true);
        const dispose = api.onSaveNoticeNavigation(() => {}); api.showUnappliedSaveNotice();
        api.context.notices[0].options.action.run();
        if (mode === 'resolved') doc.textOf = () => 'valid';
        if (mode === 'version') doc.version++;
        if (mode === 'page') target.codeFiles.files = [];
        if (mode === 'project') api.context.targets.set('a', {codeFiles: target.codeFiles});
        if (mode === 'stale') doc.stale = true;
        if (mode === 'disposed') doc.isDisposed = true;
        if (mode === 'chrome disposed') dispose();
        if (mode === 'readonly') doc.isEditable = false;
        if (mode === 'gone') doc.segments[0].gone = true;
        api.tick();
        assert.equal(editor.actions.length > 0, mode === 'readonly' || mode === 'gone');
    });
}

test('save/export integration flushes through authority-aware lazy bridge, and notices only follow success', () => {
    const engine = readFileSync(new URL('../vm/engine.ts', import.meta.url), 'utf8');
    assert.match(engine, /import \{flushCodeDocs\} from '@\/codemode\/editorState'/);
    assert.match(engine, /async snapshotProject\([^]*?flushCodeDocs\(\);[^]*?beforeSerialize\?\.\(\);[^]*?return this\.vm\.saveProjectSb3\(\)/);
    const bridge = readFileSync(new URL('./editorState.ts', import.meta.url), 'utf8');
    assert.match(bridge, /doc\.setEditable\(canEditCode\(\)\);\s*doc\.flush\(\)/);
    const app = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    assert.match(app, /setStatus\(i18nT\('已保存到电脑'\)\);\s*showUnappliedSaveNotice\(\)/);
    assert.match(app, /setStatus\(i18nT\('已保存到宿主'\)\);\s*showUnappliedSaveNotice\(\)/);
    const exporting = readFileSync(new URL('../ui/openExportDialog.tsx', import.meta.url), 'utf8');
    assert.match(exporting, /const result = await host\.run\(data\);\s*completed = !result\.canceled;\s*if \(completed\) showUnappliedSaveNotice\(\)/);
    const host = readFileSync(new URL('../ui/PluginBar.tsx', import.meta.url), 'utf8');
    assert.match(host, /onSaveNoticeNavigation\(doc => \{[^]*?setSetting\('experimentalCodeMode', true\);[^]*?blocks#\$\{doc\.pageId\}@\$\{doc\.targetId\}[^]*?setViewMode\(id, 'code'\);\s*dock\.open\(id\);\s*dock\.activate\(id\)/);
});
