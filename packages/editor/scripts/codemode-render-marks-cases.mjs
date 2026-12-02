import assert from 'node:assert/strict';
import fs from 'node:fs';
import ts from 'typescript';

const source = fs.readFileSync(new URL('../src/codemode/pageDoc.ts', import.meta.url), 'utf8');
const ast = ts.createSourceFile('pageDoc.ts', source, ts.ScriptTarget.Latest, true);
const dependencies = Object.fromEntries(ast.statements.filter(ts.isImportDeclaration).map(node => [node.moduleSpecifier.text, {}]));
let allowed = true;
let guards = [];
const translate = (text, args = {}) => text.replace(/\{(\w+)\}/g, (_, key) => args[key] ?? `{${key}}`);
dependencies['@/i18n'] = {t: translate};
dependencies['./collaboration'] = {canApplyCode: (...args) => {guards.push(args); return allowed;}};
const code = ts.transpileModule(source.replace('if (import.meta.hot) import.meta.hot.accept(() => window.location.reload());', ''), {
    compilerOptions: {module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022}
}).outputText;
const exports = {};
new Function('exports', 'require', 'window', code)(exports, name => {
    assert.ok(name in dependencies, `unexpected import ${name}`);
    return dependencies[name];
}, {Blockly: {Blocks: {}}});
const {PageDoc} = exports;

// Frozen pre-optimization state/render oracle; production lockedReason remains
// shared so permission and self-check policy is not reimplemented by this test.
const legacyState = function (segment) {
    if (this.lockedReason(segment)) return 'readonly';
    if (segment.conflict) return 'conflict';
    const text = this.textOf(segment);
    if (segment.gone) return 'dirty';
    if (segment.failed !== undefined && segment.failed === text) return 'error';
    return text === segment.text ? 'synced' : 'dirty';
};
const legacyRender = function () {
    if (this.disposed || this.broken !== null) return;
    const marks = [], markers = [], severity = this.monaco.MarkerSeverity;
    for (const segment of this.list) {
        const range = this.rangeOf(segment);
        if (!range) continue;
        const reason = this.lockedReason(segment);
        const lines = new this.monaco.Range(range.startLineNumber, 1, range.endLineNumber, 1);
        if (reason) {
            const odd = segment.kind === 'script';
            const {missing = [], shared = [], tooDeep} = segment.problems ?? {};
            const check = segment.problems ? {detail: missing.length ? `not in the schema: ${missing.join(', ')}` :
                shared.length ? `referenced from two places: ${shared.join(', ')}` : tooDeep ? 'nested too deep to print' : ''} : segment.check;
            marks.push({range: lines, options: {isWholeLine: true, className: segment.kind === 'frame' ? undefined : 'cm-readonly-line',
                ...(odd ? {linesDecorationsClassName: 'cm-readonly-mark',
                    linesDecorationsTooltip: check?.detail ? `${reason}\n${check.detail}` : reason} : {})}});
            if (odd) {
                const column = this.model.getLineMaxColumn(range.startLineNumber);
                marks.push({range: new this.monaco.Range(range.startLineNumber, column, range.startLineNumber, column), options: {
                    showIfCollapsed: true, after: {content: `  // ${translate('只读：{reason}', {reason})}`, inlineClassName: 'cm-problem-note'}}});
            }
            continue;
        }
        if (segment.kind !== 'script') continue;
        const state = legacyState.call(this, segment);
        if (state === 'error' || state === 'conflict' || state === 'dirty') {
            marks.push({range: lines, options: {isWholeLine: true,
                linesDecorationsClassName: state === 'error' ? 'cm-error-mark' : state === 'conflict' ? 'cm-conflict-mark' : 'cm-dirty-mark',
                linesDecorationsTooltip: state === 'error' ? translate('这一段没应用到积木') : state === 'conflict' ? translate('这段脚本在别处被改了') : translate('改了，还没应用')}});
        }
        const text = this.textOf(segment);
        const current = segment.failed !== undefined ? segment.failed === text : text === segment.text;
        if (!segment.diagnostics || !current) continue;
        for (const item of segment.diagnostics) {
            const line = Math.min(range.startLineNumber + item.line - 1, range.endLineNumber);
            const column = Math.min(item.line === 1 ? range.startColumn + item.column - 1 : item.column, this.model.getLineMaxColumn(line));
            const word = this.model.getWordAtPosition({lineNumber: line, column});
            const end = word && word.endColumn > column ? word.endColumn : Math.min(column + 1, this.model.getLineMaxColumn(line));
            markers.push({severity: item.severity === 'error' ? severity.Error : item.code === 'W_GANDI_ONLY' ? severity.Info : severity.Warning,
                message: item.detail || item.message, code: item.code, source: 'Gandi DSL',
                startLineNumber: line, startColumn: end > column ? column : Math.max(1, column - 1), endLineNumber: line, endColumn: end});
        }
    }
    this.marks = this.model.deltaDecorations(this.marks, marks);
    this.monaco.editor.setModelMarkers(this.model, 'gandi-dsl', markers);
};
class Range {
    constructor(startLineNumber, startColumn, endLineNumber, endColumn) {
        Object.assign(this, {startLineNumber, startColumn, endLineNumber, endColumn});
    }
}
const diagnostic = (severity, code, line = 1, column = 2) => ({severity, code, line, column, message: 'short', detail: code === 'E_TEST' ? 'full detail' : ''});
const diagnostics = [diagnostic('error', 'E_TEST'), diagnostic('warning', 'W_GANDI_ONLY', 2),
    diagnostic('warning', 'W_TEST', 99, 99)];
const make = (segment, text, hasRange = true) => {
    const doc = Object.create(PageDoc.prototype);
    const calls = {range: 0, text: 0, effects: [], decorations: null, markers: null};
    const range = new Range(3, 4, 4, 8);
    Object.assign(doc, {targetId: 'target', pageId: 'page', list: [segment], marks: ['old-mark'], disposed: false, broken: null, editable: true,
        revision: 42, monaco: {Range, MarkerSeverity: {Error: 8, Warning: 4, Info: 2}, editor: {
            setModelMarkers: (model, owner, items) => {assert.equal(model, doc.model); assert.equal(owner, 'gandi-dsl');
                calls.markers = items; calls.effects.push('markers');}}},
        model: {getDecorationRange: () => {calls.range++; return hasRange ? range : null;},
            getValueInRange: value => {assert.equal(value, range); calls.text++; return text;},
            getLineMaxColumn: line => line === 3 ? 20 : 8,
            getWordAtPosition: ({column}) => column < 5 ? {endColumn: 5} : null,
            deltaDecorations: (old, items) => {assert.deepEqual(old, doc.marks); calls.decorations = items;
                calls.effects.push('decorations'); return ['new-mark'];}}});
    return {doc, calls};
};
const variants = [
    {}, {fresh: true, topId: null}, {gone: true}, {failed: 'base'}, {failed: 'edited'},
    {conflict: {text: 'theirs', hash: 'hash', map: []}},
    {conflict: {text: 'theirs'}, gone: true, failed: 'base'},
    {check: {status: 'readonly', reason: 'compile-error', detail: 'cannot roundtrip'}},
    {check: {status: 'readonly', reason: 'different', detail: 'conflict in self-check'}},
    {check: {status: 'ok'}},
    {problems: {missing: ['missing_extension'], shared: []}},
    {problems: {missing: [], shared: ['shared_block']}},
    {problems: {missing: [], shared: [], tooDeep: true}},
    {fresh: true, problems: {missing: ['missing_extension'], shared: []}}
];
let cases = 0;
for (const kind of ['script', 'decl', 'frame', 'note']) for (const permission of [true, false]) {
    for (const variant of variants) for (const text of ['base', 'edited', '']) for (const withDiagnostics of [true, false]) {
        allowed = permission;
        const segment = {key: 'script:s', kind, topId: 's', text: 'base', decoration: 'segment', map: [],
            ...(withDiagnostics ? {diagnostics} : {}), ...variant};
        const previous = make(segment, text), next = make(segment, text);
        assert.equal(next.doc.stateOf(segment), legacyState.call(previous.doc, segment));
        previous.calls.range = previous.calls.text = next.calls.range = next.calls.text = 0;
        guards = [];
        legacyRender.call(previous.doc);
        guards = [];
        next.doc.renderMarks();
        assert.deepEqual(guards, kind === 'script' ? [['target', 'page', segment.topId ?? false]] : []);
        assert.deepEqual(next.calls.decorations, previous.calls.decorations);
        assert.deepEqual(next.calls.markers, previous.calls.markers);
        assert.deepEqual(next.calls.effects, ['decorations', 'markers']);
        assert.equal(next.calls.range, 1);
        assert.equal(next.calls.text, kind === 'script' && !next.doc.lockedReason(segment) ? 1 : 0);
        assert.equal(next.doc.revision, 42);
        assert.deepEqual(next.doc.marks, ['new-mark']);
        cases++;
    }
}
// Every pass rechecks permission: neither rendering nor stateOf grants landing authority.
allowed = true;
const segment = {key: 'script:s', kind: 'script', topId: 's', text: 'base', decoration: 'segment', map: []};
const changing = make(segment, 'base');
guards = []; changing.doc.renderMarks(); assert.equal(guards.length, 1);
allowed = false;
guards = []; changing.doc.renderMarks(); assert.equal(guards.length, 1);
assert.equal(changing.calls.decorations[0].options.linesDecorationsClassName, 'cm-readonly-mark');
assert.equal(changing.doc.stateOf(segment), 'readonly');
assert.equal(changing.doc.canEditSegment(segment), false);
for (const early of [{disposed: true}, {broken: 'missing extension'}, {noRange: true}]) {
    const {doc, calls} = make(segment, 'base', !early.noRange);
    Object.assign(doc, early); guards = []; doc.renderMarks();
    assert.equal(guards.length, 0); assert.equal(calls.text, 0);
    assert.deepEqual(calls.effects, early.noRange ? ['decorations', 'markers'] : []);
}
// Multiple script segments must independently check authority exactly once.
allowed = true;
const multiple = make(segment, 'base');
multiple.doc.list = [segment, {...segment, key: 'script:other', topId: 'other'}, {...segment, key: 'new:1', topId: null, fresh: true}];
guards = []; multiple.doc.renderMarks();
assert.deepEqual(guards, [['target', 'page', 's'], ['target', 'page', 'other'], ['target', 'page', false]]);
assert.equal(multiple.calls.text, 3);
console.log(`codemode render marks: ${cases} legacy equivalence cases + fresh guard/lifecycle cases passed`);
