import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

// Execute the real host/hooks/event callbacks with only UI/environment dependencies mocked.
const source = fs.readFileSync(new URL('../src/codemode/CodeModeHost.tsx', import.meta.url), 'utf8');
assert.equal(source.split("import('./printWorker')").length, 2);
assert.doesNotMatch(source, /import\s+[^;]+from ['"]\.\/printWorker['"]/);
assert.doesNotMatch(source, /releasePrintWorker/);
const code = ts.transpileModule(source.replace("import('./printWorker')", 'importPrintWorker()'), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React}
}).outputText;
let enabled = true, mode = 'blocks', imports = 0, warms = 0, editorLoads = 0;
let deferred;
const importPrintWorker = () => {
    imports++;
    return new Promise((resolve, reject) => {deferred = {resolve, reject};});
};
let active;
const React = {
    createElement: (type, props, ...children) => ({type, props: {...props, children}}),
    lazy: () => {editorLoads++; return 'LazyCodeView';},
    Fragment: 'Fragment'
};
const hooks = {
    default: React, Suspense: 'Suspense',
    useRef: value => {const i = active.index++; return active.slots[i] ??= {current: value};},
    useState: value => {active.index++; return [value, () => {}];},
    useCallback: fn => {active.index++; return fn;},
    useEffect: (fn, deps) => {
        const i = active.index++, prev = active.slots[i];
        if (!prev || deps.some((v, n) => v !== prev.deps[n])) {
            prev?.cleanup?.();
            active.slots[i] = {deps};
            active.effects.push(() => {active.slots[i].cleanup = fn();});
        }
    }
};
const dependencies = {
    react: hooks, '@/blocks/dragBridge': {forEachWorkspace() {}}, '@/search/jump': {}, '@/blocks/visibleArea': {},
    '@/i18n': {t: value => value}, '@/settings': {useSettings: () => ({})}, '@/dock/DockContext': {useDock: () => ({})},
    '@/vm/engine': {}, '@/ui/keymap': {}, './editorState': {useCodeStateRevision() {}, pendingCodeDocs: () => []},
    './viewMode': {useCodeModeEnabled: () => enabled, useViewMode: () => mode}, './codemode.css': {}
};
const exports = {};
new Function('exports', 'require', 'window', 'ResizeObserver', 'cancelAnimationFrame', 'importPrintWorker', code)(
    exports, name => {assert.ok(name in dependencies, `unexpected import ${name}`); return dependencies[name];},
    {addEventListener() {}, removeEventListener() {}}, class {observe() {} disconnect() {}}, () => {}, importPrintWorker);
// React.lazy registers the loader but never invokes it in our createElement mock.
assert.equal(editorLoads, 1);
const createHost = () => {
    const state = {slots: [], index: 0, effects: []};
    const props = {panelId: 'panel', targetId: 'target', pageId: 'page', covered: false,
        host: {current: {clientWidth: 600, querySelector: () => null}}, blocks: {current: null}};
    return {
        props,
        render() {
            active = state; state.index = 0;
            const tree = exports.default(props);
            for (const fn of state.effects.splice(0)) fn();
            const find = node => {
                if (!node || typeof node !== 'object') return null;
                if (node.props?.role === 'tab' && node.props.children.some(v => v === '代码')) return node.props;
                for (const child of node.props?.children.flat(Infinity) ?? []) {const found = find(child); if (found) return found;}
                return null;
            };
            return find(tree);
        },
        destroy() {for (const slot of state.slots) slot?.cleanup?.();}
    };
};
const settle = async () => {await Promise.resolve(); await Promise.resolve();};
const api = {warmPrintWorker: () => {warms++; return true;}};
const reset = () => {enabled = true; mode = 'blocks'; imports = 0; warms = 0;};
reset();
const normal = createHost(); const button = normal.render();
assert.equal(imports, 0, 'mount is cold even when enabled');
button.onPointerEnter(); button.onFocus(); assert.equal(imports, 1, 'one import per host');
deferred.resolve(api); await settle(); assert.equal(warms, 1);
button.onBlur(); button.onPointerLeave(); button.onPointerEnter(); assert.equal(imports, 1);
normal.destroy(); assert.equal(warms, 1, 'teardown does not release shared worker');
reset(); enabled = false;
const disabled = createHost(); assert.equal(disabled.render(), null); assert.equal(imports, 0); disabled.destroy();
reset();
const disabledPending = createHost(); const stale = disabledPending.render(); stale.onFocus();
enabled = false; disabledPending.render(); deferred.resolve(api); await settle(); assert.equal(warms, 0); disabledPending.destroy();
reset();
const reenabled = createHost(); reenabled.render().onPointerEnter();
enabled = false; reenabled.render(); enabled = true; reenabled.render();
deferred.resolve(api); await settle(); assert.equal(warms, 0, 'disable invalidates old pointer intent even if reenabled'); reenabled.destroy();
reset();
const destroyed = createHost(); destroyed.render().onPointerEnter(); destroyed.destroy();
deferred.resolve(api); await settle(); assert.equal(warms, 0);
reset();
const left = createHost(); const leftButton = left.render(); leftButton.onPointerEnter(); leftButton.onPointerLeave();
deferred.resolve(api); await settle(); assert.equal(warms, 0, 'current intent required'); left.destroy();
reset();
const focused = createHost(); const focusButton = focused.render(); focusButton.onPointerEnter(); focusButton.onFocus(); focusButton.onPointerLeave();
deferred.resolve(api); await settle(); assert.equal(warms, 1, 'focus independently preserves intent'); focused.destroy();
reset();
const covered = createHost(); covered.render().onFocus(); covered.props.covered = true; covered.render();
deferred.resolve(api); await settle(); assert.equal(warms, 0); covered.destroy();
reset();
const entered = createHost(); entered.render().onFocus(); mode = 'code'; entered.render();
deferred.resolve(api); await settle(); assert.equal(warms, 0); entered.destroy();
reset();
const failed = createHost(); failed.render().onFocus(); deferred.reject(new Error('network failure'));
await settle(); assert.equal(warms, 0); failed.destroy();
reset();
const throwing = createHost(); throwing.render().onFocus(); deferred.resolve({warmPrintWorker() {throw new Error('optional warm failed');}});
await settle(); throwing.destroy();

// Run the actual bridge to prove warming another host reuses a worker and never sends VM data.
let workers = 0, posts = 0, terminated = 0;
const bridgeSource = fs.readFileSync(new URL('../src/codemode/printWorker.ts', import.meta.url), 'utf8');
const bridgeCode = ts.transpileModule(bridgeSource.replaceAll('import.meta.url', "'file:///printWorker.ts'").replaceAll('import.meta.hot', 'undefined'), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}
}).outputText;
const bridge = {};
new Function('exports', 'Worker', bridgeCode)(bridge, class {
    constructor() {workers++;}
    postMessage() {posts++;}
    terminate() {terminated++;}
});
assert.equal(bridge.warmPrintWorker(), true); assert.equal(bridge.warmPrintWorker(), true);
assert.equal(workers, 1); assert.equal(posts, 0); assert.equal(terminated, 0);
bridge.releasePrintWorker(); assert.equal(terminated, 1);
console.log('codemode intent lazy-import/live/disabled/destroyed/failure/shared-worker cases passed');
