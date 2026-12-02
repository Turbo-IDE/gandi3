// node src/codemode/__tests__/readonlyPendingStatus.mjs
// Execute extracted production members/bridge/pool; no browser or VM mutations.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import ts from 'typescript';
const parse = path => ts.createSourceFile(path, readFileSync(new URL(path, import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true);
const source = parse('../pageDoc.ts');
const cls = source.statements.find(n => ts.isClassDeclaration(n) && n.name?.text === 'PageDoc');
const names = ['scriptCount', 'rangeOf', 'textOf', 'lockedReason', 'canEditSegment', 'stateOf', 'stateFromText', 'status', 'unappliedCount', 'localDrafts'];
const members = names.map(name => {
    const member = cls.members.find(n => n.name?.getText(source) === name);
    assert.ok(member, `Missing actual production member ${name}`);
    return member.getText(source);
}).join('\n');
const declaration = (file, name) => {
    const node = file.statements.find(n => ts.isVariableStatement(n) && n.declarationList.declarations.some(d => d.name.getText(file) === name));
    assert.ok(node, `Missing actual production declaration ${name}`);
    return node.getText(file);
};
const load = async code => {
    const result = ts.transpileModule(code, {reportDiagnostics: true, compilerOptions: {target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022}});
    assert.deepEqual((result.diagnostics ?? []).filter(d => d.category === ts.DiagnosticCategory.Error), []);
    return import(`data:text/javascript;base64,${Buffer.from(result.outputText).toString('base64')}`);
};
const host = {allowed: false, permissionCalls: 0, writes: 0};
const hostKey = '__readonlyPendingStatus';
assert.equal(Object.hasOwn(globalThis, hostKey), false);
globalThis[hostKey] = host;
try {
    const pool = ['docs', 'poolListeners', 'stateListeners', 'poolKey', 'releaseDoc', 'dropDoc', 'sweepDocs', 'openDocs'].map(name => declaration(source, name)).join('\n');
    const {PageDoc, docs, releaseDoc, sweepDocs, openDocs} = await load(`
const host = globalThis.${hostKey};
const t = text => text;
const canApplyCode = () => {host.permissionCalls++; return host.allowed;};
const describeCheck = () => 'self-check readonly';
const unprintable = segment => segment.check;
export class PageDoc {${members}}
${pool}
export {docs};`);
    const make = (id, entries) => {
        const doc = new PageDoc();
        Object.assign(doc, {targetId: id, pageId: 'page', editable: true, touched: true, applyTimer: 17,
            holders: 1, broken: null, retainedByMove: false, isDisposed: false, list: []});
        const ranges = new Map(), texts = new Map();
        doc.model = {getDecorationRange: key => ranges.get(key) ?? null, getValueInRange: range => texts.get(range) ?? ''};
        doc.flush = () => {assert.equal(host.allowed, false); return {applied: 0, failed: 0, deleted: 0};};
        doc.saveDraftsNow = async () => {};
        doc.dispose = () => {doc.isDisposed = true;};
        // All reporting must remain side-effect free, even if a write boundary were accessible.
        doc.landSegments = doc.compileSegment = () => {host.writes++; throw Error('Unexpected VM write');};
        entries.forEach(({current, line = 1, noRange = false, ...patch}, i) => {
            const segment = {kind: 'script', key: `script:${i}`, topId: String(i), text: 'base', hash: 'hash', decoration: String(i), ...patch};
            doc.list.push(segment);
            if (!noRange) {const range = {startLineNumber: line}; ranges.set(segment.decoration, range); texts.set(range, current ?? segment.text);}
        });
        return doc;
    };
    const doc = make('retained', [
        {current: 'local', line: 3},
        {current: 'base', line: 8, conflict: {text: 'remote'}, diagnostics: [{severity: 'error', line: 2, message: 'ignored conflict diagnostic'}]},
        {current: 'bad', failed: 'bad', line: 14, diagnostics: [{severity: 'warning', line: 1, message: 'warning'}, {severity: 'error', line: 3, message: 'exact error message'}]},
        {current: '', text: '', gone: true, noRange: true},
        {current: 'new input', text: '', topId: null, fresh: true, line: 22},
        {current: 'base', line: 27},
        {kind: 'note', current: 'different', line: 30}
    ]);
    assert.deepEqual(doc.list.filter(s => s.kind === 'script').map(s => doc.stateOf(s)), Array(6).fill('readonly'));
    assert.ok(doc.list.every(s => !doc.canEditSegment(s)), 'Readonly action guards remain closed');
    assert.deepEqual(doc.status(), {phase: 'unapplied', scripts: 5, readonly: 6, unapplied: [
        {key: 'script:0', state: 'dirty', line: 3, message: ''},
        {key: 'script:1', state: 'conflict', line: 9, message: '此脚本已在别处被修改'},
        {key: 'script:2', state: 'error', line: 16, message: 'exact error message'},
        {key: 'script:3', state: 'dirty', line: 1, message: ''},
        {key: 'script:4', state: 'dirty', line: 22, message: ''}
    ]});
    const beforePermissions = host.permissionCalls;
    assert.equal(doc.unappliedCount, 5);
    assert.equal(host.permissionCalls, beforePermissions, 'Count must not traverse permission authority');
    assert.deepEqual(doc.localDrafts(), [
        {segment: 'script:0', topId: '0', text: 'local', base: 'hash'},
        {segment: 'script:1', topId: '1', text: 'base', base: ''},
        {segment: 'script:2', topId: '2', text: 'bad', base: 'hash'},
        {segment: 'script:3', topId: '3', text: '', base: 'hash'},
        {segment: 'new:1', topId: null, text: 'new input', base: ''}
    ]);
    const synced = make('synced', [{current: 'base'}]); synced.touched = false; synced.applyTimer = 0;
    assert.deepEqual(synced.status(), {phase: 'synced', unapplied: [], scripts: 1, readonly: 1});
    assert.equal(synced.unappliedCount, 0); assert.deepEqual(synced.localDrafts(), []);
    // Underlying error equality is still an error even if its base happens to match.
    const error = make('error', [{current: 'base', failed: 'base'}]);
    assert.equal(error.unappliedCount, 1); assert.equal(error.status().unapplied[0].state, 'error');
    // Fresh/conflict precedence and changed failed input follow the actual text state rules.
    const freshConflict = make('fresh-conflict', [{current: 'bad', text: '', topId: null, fresh: true,
        gone: true, failed: 'bad', conflict: {text: 'remote'}}]);
    assert.equal(freshConflict.status().unapplied[0].state, 'conflict');
    assert.equal(freshConflict.unappliedCount, 1);
    const changedFailure = make('changed-failure', [{current: 'new draft', failed: 'old failure'}]);
    assert.equal(changedFailure.status().unapplied[0].state, 'dirty');
    assert.equal(changedFailure.unappliedCount, 1);
    // Actual pendingCodeDocs reads the production count, not a fabricated constant fixture.
    const editor = parse('../editorState.ts');
    const {pendingCodeDocs} = await load(`const api = {openDocs: () => globalThis.${hostKey}.openDocs()};\n${declaration(editor, 'pendingCodeDocs')}`);
    host.openDocs = openDocs;
    docs.set('retained\u0000page', doc); docs.set('synced\u0000page', synced);
    assert.deepEqual(pendingCodeDocs(), [doc]);
    releaseDoc(doc); assert.equal(doc.holders, 0); assert.equal(doc.isDisposed, false);
    releaseDoc(synced); assert.equal(synced.isDisposed, true);
    sweepDocs(() => true); assert.deepEqual(openDocs(), [doc], 'Alive readonly drafts stay retained by unchanged pool rules');
    assert.deepEqual(pendingCodeDocs(), [doc]);
    sweepDocs(() => false); assert.equal(doc.isDisposed, true, 'Dead-target cleanup remains unchanged');
    // Self-check readonly is also distinct from underlying pending classification.
    host.allowed = true;
    const checked = make('checked', [{current: 'local', check: {status: 'readonly'}}]);
    assert.equal(checked.stateOf(checked.list[0]), 'readonly');
    assert.equal(checked.status().phase, 'unapplied'); assert.equal(checked.unappliedCount, 1);
    const editable = make('editable', [{current: 'local'}]);
    assert.equal(editable.status().phase, 'pending', 'Ordinary authorized debounce phase is unchanged');
    assert.equal(host.writes, 0);
    console.log('PASS readonlyPendingStatus: extracted status/getters, readonly dirty/conflict/error/gone/fresh/synced, exact lines/messages, authority-free count, local drafts, actual pendingCodeDocs and unchanged pool retention; no VM writes');
} finally {
    delete globalThis[hostKey];
}
