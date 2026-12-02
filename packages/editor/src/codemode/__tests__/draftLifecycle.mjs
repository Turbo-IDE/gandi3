// node src/codemode/__tests__/draftLifecycle.mjs
// Pure memory: execute current PageDoc members, not a copied lifecycle implementation.
// No browser, Scratch VM, node:vm, workers, IndexedDB, generated files or full suite.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';

const sourceUrl = new URL('../pageDoc.ts', import.meta.url);
const parse = (url) => ts.createSourceFile(url.pathname, readFileSync(url, 'utf8'),
    ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const source = parse(sourceUrl);
const pageClass = source.statements.find(node => ts.isClassDeclaration(node) && node.name?.text === 'PageDoc');
assert.ok(pageClass, 'PageDoc must exist in the actual source');
assert.ok(source.statements.some(node => ts.isImportDeclaration(node) && node.moduleSpecifier.text === './collaboration' &&
    node.importClause?.namedBindings?.elements?.some(item => item.name.text === 'canApplyCode')),
'Keep the live canApplyCode import in the dependency fixture');

const importTs = async (text, filename) => {
    const result = ts.transpileModule(text, {fileName: filename, reportDiagnostics: true,
        compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022}});
    assert.deepEqual((result.diagnostics ?? []).filter(item => item.category === ts.DiagnosticCategory.Error), [],
        `Cannot transpile extracted source: ${filename}`);
    return import(`data:text/javascript;base64,${Buffer.from(result.outputText).toString('base64')}`);
};
const declaration = (file, name) => {
    const node = file.statements.find(item => ts.isVariableStatement(item) &&
        item.declarationList.declarations.some(value => value.name.getText(file) === name));
    assert.ok(node, `Actual source declaration ${name} must exist`);
    return node.getText(file);
};
// The real scanner and splitter participate too; no toy split/scan logic in the fixture.
const scannerSource = parse(new URL('../scan.ts', import.meta.url));
const scanner = await importTs(scannerSource.getFullText(), 'scan.ts');
const segmentsSource = parse(new URL('../../dsl/segments.ts', import.meta.url));
const {splitSegments} = await importTs(declaration(segmentsSource, 'splitSegments'), 'splitSegments.ts');

const methods = new Set(['segments', 'scriptCount', 'unappliedCount', 'draftsReady', 'rangeOf', 'textOf',
    'lockedReason', 'stateOf', 'stateFromText', 'status', 'setEditable', 'notifyState', 'touch', 'scan', 'rangeAt', 'offsetsOf',
    'moveDecorations', 'dropSegment', 'resort', 'flush', 'localDrafts', 'queueDrafts', 'saveDraftsNow', 'loadStoredDrafts']);
for (const name of methods) assert.ok(pageClass.members.some(node => node.name?.getText(source) === name),
    `Actual PageDoc member ${name} must exist`);
const members = pageClass.members.filter(node => ts.isPropertyDeclaration(node) || ts.isConstructorDeclaration(node) ||
    methods.has(node.name?.getText(source)));
const helpers = ['canonOf', 'clone', 'hex', 'describeCheck', 'unprintable', 'APPLY_DELAY_MS', 'DRAFT_INTERVAL_MS',
    'MAX_TOMBS', 'stateListeners', 'SEGMENT_DECORATION'].map(name => declaration(source, name)).join('\n');
const hostKey = '__pageDocDraftLifecycle';
assert.equal(Object.hasOwn(globalThis, hostKey), false);
const host = {allowed: true, leased: false, targetExists: true, project: 'local:original', placeCalls: [], loads: [], writes: [],
    events: [], timers: new Map(), nextTimer: 0, source: {blocks: {}, comments: {}, schema: {}, revision: 0},
    async save(place, drafts) {this.writes.push({place, drafts: structuredClone(drafts)}); return true;}};
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
globalThis[hostKey] = {host, scanner, splitSegments};
globalThis.window = {
    setTimeout(fn, delay) {const id = ++host.nextTimer; host.timers.set(id, {fn, delay}); return id;},
    clearTimeout(id) {host.timers.delete(id);}
};

let checks = 0;
try {
    const dependencies = `
const {host, scanner, splitSegments} = globalThis.${hostKey};
const {scanSegments, shiftAnchors} = scanner;
const t = text => text;
const DSL_LANGUAGE = 'gandi-dsl';
const toast = {info() {}};
const canApplyCode = (target, page, script) => {host.events.push(['permission', target, page]);
    return host.allowed && (!host.leased || script === false);};
const draftPlaceOf = (target, page) => {host.placeCalls.push([target, page]);
    return host.targetExists ? {project: host.project, target: 'Original sprite', page: 'Original page'} : null;};
const loadDrafts = async place => {host.loads.push(place); return [];};
const saveDrafts = (place, drafts) => host.save(place, drafts);
const sourceOf = () => host.source;
const diffEdits = () => [];
const segmentBlocks = () => ({blocks: {}, comments: {}});
const prepareSegmentComments = () => new Map();
const prepareProcedureBackend = () => null;
const compileSegment = text => {host.events.push(['compile', text, host.source.revision]);
    return {ok: true, warnings: [], roots: [], map: []};};
const landSegments = (target, page, jobs) => {host.events.push(['land', target, page]);
    return {stopped: 0, declared: false, segments: jobs.map(job => ({job, ok: false, error: 'fixture write rejection'}))};};
const describeDiagnostic = () => 'fixture write rejection';
`;
    const {PageDoc, APPLY_DELAY_MS, DRAFT_INTERVAL_MS} = await importTs(`${dependencies}\n${helpers}\nexport class PageDoc {\n${
        members.map(node => node.getText(source)).join('\n')}\n}`, 'pageDoc.lifecycle.ts');
    // Peripheral rendering/rebuild/compiler/VM boundaries are doubles. Target lifecycle
    // members (including constructor, scan, status, touch and all draft methods) remain real.
    Object.assign(PageDoc.prototype, {
        rebuild() {}, onContent() {}, heal() {return 0;}, declarationsFor() {return '';},
        cacheRegions() {}, renderMarks() {},
        refresh() {host.events.push(['refresh', this.stale]); host.source.revision++; this.stale = false;},
        restoreDrafts() {throw Error('Unexpected stored drafts in empty-load fixture');}
    });

    class Range {
        constructor(startLineNumber, startColumn, endLineNumber, endColumn) {
            Object.assign(this, {startLineNumber, startColumn, endLineNumber, endColumn});
        }
    }
    class MemoryModel {
        value = '';
        decorations = new Map();
        counter = 0;
        setEOL() {}
        updateOptions() {}
        onDidChangeContent() {return {dispose() {}};}
        getValue() {return this.value;}
        getPositionAt(offset) {
            const lines = this.value.slice(0, offset).split('\n');
            return {lineNumber: lines.length, column: lines.at(-1).length + 1};
        }
        getOffsetAt({lineNumber, column}) {
            return this.value.split('\n').slice(0, lineNumber - 1).reduce((sum, line) => sum + line.length + 1, 0) + column - 1;
        }
        getDecorationRange(id) {return this.decorations.get(id) ?? null;}
        getValueInRange(range) {
            return this.value.slice(this.getOffsetAt({lineNumber: range.startLineNumber, column: range.startColumn}),
                this.getOffsetAt({lineNumber: range.endLineNumber, column: range.endColumn}));
        }
        deltaDecorations(old, entries) {
            for (const id of old) this.decorations.delete(id);
            return entries.map(({range}) => {const id = `decoration:${++this.counter}`; this.decorations.set(id, range); return id;});
        }
        changeDecorations(fn) {fn({changeDecoration: (id, range) => this.decorations.set(id, range)});}
    }
    const monaco = {Range, Uri: {from: value => value}, editor: {getModel: () => null,
        createModel: () => new MemoryModel(), EndOfLineSequence: {LF: 0}}};
    const reset = () => {
        host.allowed = true; host.leased = false; host.targetExists = true; host.project = 'local:original';
        host.placeCalls = []; host.loads = []; host.writes = []; host.events = []; host.timers.clear();
        host.source = {blocks: {}, comments: {}, schema: {}, revision: 0};
        host.save = async (place, drafts) => {host.writes.push({place, drafts: structuredClone(drafts)}); return true;};
    };
    const makeDoc = async (value = '') => {
        const doc = new PageDoc(monaco, 'sprite', 'page');
        await doc.draftLoad;
        doc.model.value = value;
        return doc;
    };
    const seed = (doc, {key = 'script:root', base = 'move(10)', start = 0, end = doc.model.value.length, ...extra} = {}) => {
        const [decoration] = doc.model.deltaDecorations([], [{range: doc.rangeAt(start, end)}]);
        const segment = {key, kind: 'script', topId: 'root', hash: 'base-hash', text: base, map: [], decoration,
            check: {status: 'ok'}, ...extra};
        doc.list.push(segment); doc.byKey.set(key, segment);
        return segment;
    };
    const observe = (doc, name) => {
        const original = doc[name]; const calls = [];
        doc[name] = function (...args) {calls.push(args); return original.apply(this, args);};
        return calls;
    };
    const fireTimer = (id) => {
        const timer = host.timers.get(id); assert.ok(timer, 'Expected queued timer');
        host.timers.delete(id); timer.fn();
    };
    const checkpoint = () => new Promise(resolve => setImmediate(resolve));
    const deferred = () => {let resolve; const promise = new Promise(done => {resolve = done;}); return {promise, resolve};};
    const test = async (name, fn) => {reset(); await fn(); checks++; console.log(`ok ${checks} - ${name}`);};

    await test('revocation scans new scripts, queues drafts, preserves touched and stays unapplied through flush', async () => {
        const oldText = 'move(20)'; const newText = 'turn(15)';
        const doc = await makeDoc(`${oldText}\n\n${newText}`);
        seed(doc, {end: oldText.length});
        doc.touch(); const applyTimer = doc.applyTimer;
        const scans = observe(doc, 'scan'); const queues = observe(doc, 'queueDrafts');
        doc.setEditable(false);
        assert.equal(doc.touched, true); assert.equal(doc.applyTimer, 0);
        assert.equal(host.timers.has(applyTimer), false, 'Revoke cancels scheduled apply');
        assert.equal(scans.length, 1); assert.equal(queues.length, 1);
        assert.ok(doc.segments.some(segment => segment.fresh && doc.textOf(segment) === newText));
        assert.equal(doc.status().phase, 'unapplied'); assert.equal(doc.status().unapplied.length, 2);
        const status = doc.status();
        assert.deepEqual(doc.flush(), {applied: 0, failed: 0, deleted: 0});
        assert.equal(doc.touched, true, 'Blocked flush must not consume pending edits');
        assert.equal(scans.length, 2); assert.equal(queues.length, 2);
        assert.deepEqual(doc.status(), status);
        assert.ok(!host.events.some(([kind]) => kind === 'compile' || kind === 'land'));
        await doc.saveDraftsNow();
        assert.deepEqual(host.writes[0].drafts.map(draft => draft.text), [oldText, newText]);
    });

    await test('restoring edit permission retries retained input using the actual touch/apply timer', async () => {
        const doc = await makeDoc('move(20)'); seed(doc); doc.touch(); doc.setEditable(false);
        const touches = observe(doc, 'touch'); const flushes = observe(doc, 'flush');
        doc.setEditable(true);
        assert.equal(touches.length, 1); assert.equal(doc.status().phase, 'pending');
        assert.equal(host.timers.get(doc.applyTimer).delay, APPLY_DELAY_MS);
        fireTimer(doc.applyTimer);
        assert.equal(flushes.length, 1); assert.ok(host.events.some(([kind]) => kind === 'land'));
    });

    await test('restoring permission also retries existing unapplied segments when touched is false', async () => {
        const doc = await makeDoc('move(20)'); seed(doc); doc.setEditable(false); doc.touched = false;
        const touches = observe(doc, 'touch');
        doc.setEditable(true);
        assert.equal(touches.length, 1); assert.equal(doc.touched, true); assert.ok(doc.applyTimer);
    });

    await test('every flush refreshes before compile/write even when stale is false', async () => {
        const doc = await makeDoc('move(20)'); const segment = seed(doc);
        for (let run = 1; run <= 2; run++) {
            host.events = []; doc.stale = false; doc.touched = true; delete segment.failed;
            assert.equal(doc.flush().failed, 1, 'Reach the mocked write boundary');
            assert.deepEqual(host.events.map(([kind]) => kind), ['refresh', 'permission', 'permission', 'compile', 'land']);
            assert.deepEqual(host.events[0], ['refresh', false]);
            assert.equal(host.events.find(([kind]) => kind === 'compile')[2], run, 'Compiler sees the source sampled by this flush');
        }
    });

    await test('live canApplyCode denial preserves input and queues drafts independently of editable', async () => {
        const doc = await makeDoc('move(20)'); seed(doc); doc.touch(); host.allowed = false;
        const scans = observe(doc, 'scan'); const queues = observe(doc, 'queueDrafts');
        assert.deepEqual(doc.flush(), {applied: 0, failed: 0, deleted: 0});
        assert.equal(doc.touched, true); assert.equal(scans.length, 1); assert.equal(queues.length, 1);
        assert.deepEqual(host.events.map(([kind]) => kind), ['refresh', 'permission']);
    });

    for (const authority of ['lost permissions', 'remote lease']) {
        await test(`${authority} preserves existing and fresh persisted drafts without VM writes`, async () => {
            const texts = ['move(20)', 'turn(30)', 'say("conflict")', 'wait(1)', 'move(99)', 'turn(15)'];
            const doc = await makeDoc(texts.join('\n\n'));
            let start = 0;
            const entries = [
                {key: 'script:dirty', topId: 'dirty', base: 'move(10)'},
                {key: 'script:error', topId: 'error', base: 'turn(10)', failed: texts[1]},
                {key: 'script:conflict', topId: 'conflict', base: texts[2], conflict: {text: 'say("remote")'}},
                {key: 'script:synced', topId: 'synced', base: texts[3]},
                {key: 'note:excluded', topId: null, kind: 'note', base: 'move(98)'}
            ];
            entries.forEach((entry, index) => {
                seed(doc, {...entry, start, end: start + texts[index].length});
                start += texts[index].length + 2;
            });
            seed(doc, {key: 'script:gone', topId: 'gone', base: 'hide()', start: 0, end: 0});
            const expected = [
                {segment: 'script:dirty', topId: 'dirty', text: texts[0], base: 'base-hash'},
                {segment: 'script:gone', topId: 'gone', text: '', base: 'base-hash'},
                {segment: 'script:error', topId: 'error', text: texts[1], base: 'base-hash'},
                {segment: 'script:conflict', topId: 'conflict', text: texts[2], base: ''},
                {segment: 'new:1', topId: null, text: texts[5], base: ''}
            ];
            await doc.saveDraftsNow();
            assert.deepEqual(host.writes[0].drafts, expected, 'Persist unsynced drafts before authority changes');
            assert.ok(doc.segments.some(segment => segment.fresh && doc.textOf(segment) === texts[5]));
            if (authority === 'lost permissions') host.allowed = false;
            else host.leased = true;
            assert.ok(doc.lockedReason(doc.byKey.get('script:dirty')), 'Existing script is now locked');
            assert.equal(doc.lockedReason(doc.segments.find(segment => segment.fresh)),
                authority === 'remote lease' ? null : '没有编辑积木的权限，代码只读',
                'A remote script lease does not revoke fresh-script target/page authority');
            assert.deepEqual(doc.localDrafts(), expected, 'Authority loss must not filter any retained draft');
            await doc.saveDraftsNow();
            assert.equal(host.writes.length, 1, 'Authority loss must not overwrite persisted drafts with a reduced snapshot');
            // Change fresh input to force a real storage write while authority remains lost.
            doc.model.value = doc.model.value.slice(0, -texts[5].length) + 'turn(25)';
            expected.at(-1).text = 'turn(25)';
            await doc.saveDraftsNow();
            assert.equal(host.writes.length, 2);
            assert.deepEqual(host.writes[1].drafts, expected, 'Existing and fresh drafts survive the next persisted snapshot');
            assert.ok(!host.writes[1].drafts.some(draft => draft.segment === 'script:synced' || draft.segment === 'note:excluded'),
                'Synced scripts and non-script regions remain excluded');
            assert.equal(doc.draftSignature, JSON.stringify(expected));
            doc.setEditable(false); // The view becomes read-only after authority/lease notification.
            doc.touched = true;
            assert.deepEqual(doc.flush(), {applied: 0, failed: 0, deleted: 0});
            assert.ok(!host.events.some(([kind]) => kind === 'compile' || kind === 'land'),
                'Draft persistence must not compile or write blocks while authority is lost');
        });
    }

    await test('localDrafts includes a gone empty-string script even when it equals the stored text', async () => {
        const doc = await makeDoc(''); seed(doc, {base: '', gone: true});
        assert.deepEqual(doc.localDrafts(), [{segment: 'script:root', topId: 'root', text: '', base: 'base-hash'}]);
        doc.scan(); await doc.saveDraftsNow();
        assert.equal(host.writes[0].drafts[0].text, '');
        assert.equal(doc.status().phase, 'unapplied');
    });

    await test('saveDraftsNow scans never-flushed new text and clears removed fresh drafts', async () => {
        const doc = await makeDoc('move(30)');
        assert.equal(doc.segments.length, 0);
        await doc.saveDraftsNow();
        assert.equal(doc.segments.length, 1); assert.equal(doc.segments[0].fresh, true);
        assert.deepEqual(host.writes[0].drafts, [{segment: 'new:1', topId: null, text: 'move(30)', base: ''}]);
        doc.model.value = ''; doc.model.decorations.set(doc.segments[0].decoration, doc.rangeAt(0, 0));
        await doc.saveDraftsNow();
        assert.equal(doc.segments.length, 0); assert.deepEqual(host.writes[1].drafts, []);
        await doc.saveDraftsNow(); assert.equal(host.writes.length, 2, 'Successful empty signature is deduplicated too');
    });

    await test('failed save keeps the last successful signature and identical text can retry', async () => {
        const doc = await makeDoc('move(30)'); await doc.saveDraftsNow();
        const successfulSignature = doc.draftSignature;
        doc.model.value = 'move(40)'; let succeeds = false;
        host.save = async (place, drafts) => {host.writes.push({place, drafts: structuredClone(drafts)}); return succeeds;};
        await doc.saveDraftsNow();
        assert.equal(doc.draftSignature, successfulSignature);
        succeeds = true; await doc.saveDraftsNow();
        assert.equal(host.writes.length, 3); assert.deepEqual(host.writes[1].drafts, host.writes[2].drafts);
        assert.equal(doc.draftSignature, JSON.stringify(host.writes[2].drafts));
        await doc.saveDraftsNow(); assert.equal(host.writes.length, 3, 'Only successful writes deduplicate');
    });

    await test('asynchronous writes are serialized and the older snapshot cannot cover the newer one', async () => {
        const doc = await makeDoc('move(30)'); const started = []; let persisted = null; let active = 0; let maximum = 0;
        host.save = async (place, drafts) => {
            const gate = deferred(); const snapshot = structuredClone(drafts);
            started.push({place, snapshot, gate}); active++; maximum = Math.max(maximum, active);
            const success = await gate.promise;
            if (success) persisted = snapshot;
            active--; return success;
        };
        const oldSave = doc.saveDraftsNow(); await checkpoint();
        assert.equal(started.length, 1); assert.equal(doc.draftSignature, '');
        doc.model.value = 'move(40)'; const newSave = doc.saveDraftsNow(); await checkpoint();
        assert.equal(started.length, 1, 'New storage write cannot start while old storage write is pending');
        started[0].gate.resolve(true); await oldSave; await checkpoint();
        assert.equal(started.length, 2); assert.equal(persisted[0].text, 'move(30)');
        assert.equal(started[1].snapshot[0].text, 'move(40)'); assert.equal(maximum, 1);
        started[1].gate.resolve(true); await newSave;
        assert.equal(persisted[0].text, 'move(40)'); assert.equal(doc.draftSignature, JSON.stringify(persisted));
        await doc.saveDraftsNow(); assert.equal(started.length, 2);
    });

    await test('constructor captures draft ownership once; disappearing target/project change cannot redirect saves', async () => {
        const doc = await makeDoc('move(30)'); const initialPlace = doc.draftPlace;
        assert.equal(doc.draftsReady, true); assert.equal(host.placeCalls.length, 1);
        assert.strictEqual(host.loads[0], initialPlace);
        host.targetExists = false; host.project = 'local:different-project';
        await doc.saveDraftsNow();
        assert.equal(host.placeCalls.length, 1, 'Saving must not recalculate ownership after the target disappears');
        assert.strictEqual(host.writes[0].place, initialPlace);
        assert.deepEqual(host.writes[0].place, {project: 'local:original', target: 'Original sprite', page: 'Original page'});
        const missingDoc = await makeDoc('turn(90)');
        assert.equal(missingDoc.draftPlace, null);
        host.targetExists = true; await missingDoc.saveDraftsNow();
        assert.equal(host.writes.length, 1, 'A constructor without an owner must not acquire another owner later');
    });

    console.log(`PASS ${checks} PageDoc draft lifecycle checks (actual TypeScript members; pure memory)`);
} finally {
    delete globalThis[hostKey];
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else delete globalThis.window;
}
