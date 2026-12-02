// 一个纯函数 / provider 合约测试，不启动 VM、DOM、worker 或浏览器。
// node src/codemode/__tests__/languageServices.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const mocks = {
    './blockPreview': 'export const blockPreview = () => "data:image/svg+xml;base64,PHN2Zy8+";',
    './pageDoc': 'export const docOfModel = model => globalThis.__dslTest?.doc?.model === model ? globalThis.__dslTest.doc : null;',
    './source': 'export const sourceOf = () => globalThis.__dslTest?.source ?? null;',
    '@/dsl/runtimeSchema': 'export const installExtensionsForDsl = async (source, operation) => { operation.check(); return globalThis.__dslTest.install(source, operation); };',
    '@/agent/operation': 'export const createOperation = () => ({generation: "test", signal: new AbortController().signal, check() {}, cancel() {}, dispose() {}});',
    '@/dsl/vmPage': 'export const originalTargets = () => [];',
    '@/vm/engine': 'export const engine = {vm: {runtime: {}}}; export const targetById = () => null;',
    '@/i18n': 'export const getLocale = () => "en"; export const t = (s, args = {}) => s.replace(/\\{(\\w+)\\}/g, (_, k) => args[k] ?? k);',
    '@/ui/toast': 'export const toast = {info: () => {}};'
};
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../languageServices.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent', plugins: [{name: 'pure-host', setup(builder) {
        builder.onResolve({filter: /.*/}, args => Object.hasOwn(mocks, args.path) ? {path: args.path, namespace: 'mock'} : undefined);
        builder.onLoad({filter: /.*/, namespace: 'mock'}, args => ({contents: mocks[args.path], loader: 'js'}));
    }}]});
const api = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const {callContext, schemaSignatures, declarationFix, procedureSignatures, safeFormatEdits, registerDslServices} = api;
assert.equal(callContext('looks.say(random(1, 2), ' ).argument, 1);
assert.equal(callContext('looks.say("comma, (", /* , */ ' ).argument, 1);
assert.equal(callContext('when.flagclicked(() => {\n motion.movesteps(').name, 'motion.movesteps');
assert.equal(callContext('call["jump %n"](random(1, 2), ').name, 'call["jump %n"]');
assert.equal(callContext('ext["a-b"].go(').name, 'ext["a-b"].go');
assert.equal(callContext('ext["a-b"]["go-now"](').name, 'ext["a-b"]["go-now"]');
assert.equal(callContext('@warp\nwhen.flagclicked(() => {\nlooks.say(').name, 'looks.say');
assert.equal(callContext('motion.gotoxy({X: 1, Y: ').field, 'Y');
assert.equal(callContext('looks.say(`x, ${random(1, 2)}`, ').argument, 1);
const schema = {
    motion_gotoxy: {shape: 'command', fields: {}, inputs: {X: {type: 'number'}, Y: {type: 'number'}}, parameters: ['Y', 'X']},
    event_whenkeypressed: {shape: 'hat', fields: {KEY_OPTION: {options: ['space']}}, inputs: {}, parameters: ['KEY_OPTION']},
    'a-b_go-now': {shape: 'reporter', category: 'a-b', fields: {}, inputs: {}},
    math_number: {shape: 'shadow', fields: {}, inputs: {}}
};
const signatures = schemaSignatures(schema);
assert.equal(signatures[0].label, 'motion.gotoxy(Y: number, X: number)');
assert.equal(signatures[1].label, 'when.keypressed(KEY_OPTION: menu, () => void)');
assert.equal(signatures[2].name, 'ext["a-b"]["go-now"]');
assert.equal(signatures.length, 3);
assert.equal(schemaSignatures(schema), signatures);
const proc = procedureSignatures({p: {opcode: 'procedures_prototype', mutation: {proccode: 'jump %n %b', argumentnames: '["height","yes"]'}}});
assert.equal(proc[0].label, 'call["jump %n %b"](height: number, yes: boolean)');
const statement = 'const 得分 = sprite.variable("得分", 0);';
assert.equal(declarationFix({code: 'E_UNKNOWN_VAR', fix: statement}), statement);
assert.equal(declarationFix({code: 'E_UNKNOWN_VAR', fix: `no variable exists; declare it: ${statement}`}), statement);
assert.equal(declarationFix({code: 'E_DECL', fix: statement}), null);
assert.equal(declarationFix({code: 'E_UNKNOWN_VAR', fix: statement + ' looks.say("bad");'}), null);
assert.equal(declarationFix({code: 'E_UNKNOWN_VAR', fix: 'the parameters in scope here: x'}), null);
assert.equal(declarationFix({code: 'E_UNKNOWN_VAR', fix: 'const x = sprite.variable("other", 0);'}), null);
const listStatement = 'const items = sprite.list("items", []);';
const broadcastStatement = 'const ready = broadcast("ready");';
assert.equal(declarationFix({code: 'E_UNKNOWN_VAR', fix: `declare it: ${listStatement}`}), listStatement);
assert.equal(declarationFix({code: 'E_UNKNOWN_VAR', fix: listStatement}, 'stage'), 'const items = stage.list("items", []);');
assert.equal(declarationFix({code: 'E_UNKNOWN_VAR', fix: broadcastStatement}), broadcastStatement);
assert.equal(declarationFix({code: 'E_UNKNOWN_VAR', fix: broadcastStatement}, 'sprite'), null);
const scopedFix = 'declare it in this scope: const items = stage.list("items", []);';
assert.equal(declarationFix({code: 'E_UNKNOWN_VAR', fix: scopedFix}), 'const items = stage.list("items", []);');
assert.equal(declarationFix({code: 'E_UNKNOWN_VAR', fix: scopedFix}, 'sprite'), null);
for (const fix of ['const items = sprite.list("items", [looks.say("bad")]);',
    'const ready = broadcast("other");', 'const items = sprite.list("items", []); looks.say("bad");']) {
    assert.equal(declarationFix({code: 'E_UNKNOWN_VAR', fix}), null);
}
assert.equal(declarationFix({code: 'E_AMBIGUOUS_VAR', fix: listStatement}), null);
// Exercise actual compiler diagnostics, not merely handwritten suggestions.
const compilerBundle = await build({entryPoints: [path.resolve(here, '../../dsl/compiler.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl} = await import(`data:text/javascript;base64,${Buffer.from(compilerBundle.outputFiles[0].contents).toString('base64')}`);
const options = {base: {}, topId: null, variables: {self: {}, stage: {}}, broadcasts: {}};
const missingFix = source => compileDsl(source, options).diagnostics.find(item => item.code === 'E_UNKNOWN_VAR');
assert.equal(declarationFix(missingFix('data.addtolist("hello", "items");')), listStatement);
assert.equal(declarationFix(missingFix('data.addtolist("hello", items);')), listStatement);
assert.equal(declarationFix(missingFix('event.broadcast(ready);')), broadcastStatement);
assert.equal(declarationFix(missingFix('when.broadcastreceived("ready", () => {});')), broadcastStatement);
assert.equal(declarationFix(missingFix('data.addtolist("hello", "@stage/items");')), 'const items = stage.list("items", []);');
assert.equal(declarationFix(missingFix('data.addtolist("hello", "@stage/items");'), 'sprite'), null);
assert.equal(missingFix('data.addtolist("hello", "bad name");').fix, undefined);
assert.equal(missingFix('when.broadcastreceived("bad\\\"name", () => {});').fix, undefined);
let called = 0;
const fake = {segments: [{}], stateOf: () => 'error', formatEdits: () => {called++; return ['bad'];}};
assert.deepEqual(safeFormatEdits(fake), []);
assert.equal(called, 0);
fake.stateOf = () => 'conflict';
assert.deepEqual(safeFormatEdits(fake), []);
fake.stateOf = () => 'dirty';
fake.formatEdits = () => { fake.stateOf = () => 'error'; return ['bad']; };
assert.deepEqual(safeFormatEdits(fake), []);
fake.stateOf = () => 'synced';
fake.formatEdits = () => [{text: 'ok'}];
assert.deepEqual(safeFormatEdits(fake), [{text: 'ok'}]);
const providers = {};
let registrations = 0;
let declareCommand;
const commands = {};
const monaco = {editor: {registerCommand(id, command) { registrations++; commands[id] = command; if (id === 'gandi-dsl.declareDiagnostic') declareCommand = command; }}, languages: new Proxy({}, {get(_object, method) {
    return (_language, provider) => {registrations++; providers[method] = provider;};
}})};
registerDslServices(monaco, 'gandi-dsl');
const once = registrations;
registerDslServices(monaco, 'gandi-dsl');
assert.equal(registrations, once);
assert.equal(once, 11);
const model = {};
const position = {lineNumber: 1, column: 1};
assert.deepEqual(providers.registerCompletionItemProvider.provideCompletionItems(model, position), {suggestions: []});
assert.equal(providers.registerSignatureHelpProvider.provideSignatureHelp(model, position), null);
assert.equal(await providers.registerHoverProvider.provideHover(model, position, {isCancellationRequested: false}), null);
assert.deepEqual(providers.registerCodeActionProvider.provideCodeActions(model, {}).actions, []);
assert.deepEqual(providers.registerDocumentFormattingEditProvider.provideDocumentFormattingEdits(model), []);
assert.deepEqual(providers.registerDocumentSymbolProvider.provideDocumentSymbols(model), []);
assert.deepEqual(providers.registerFoldingRangeProvider.provideFoldingRanges(model), []);
// 真实 provider 请求仍只用纯内存 model / source，确认不盲修复、不在注释和字符串补积木。
let text = 'motion.';
Object.assign(model, {
    getValue: () => text,
    getOffsetAt: p => p.column - 1,
    getPositionAt: offset => ({lineNumber: 1, column: offset + 1}),
    getLineContent: () => text,
    getWordUntilPosition: p => {
        const word = /[\\p{L}\\p{N}_$]*$/u.exec(text.slice(0, p.column - 1))[0];
        return {word, startColumn: p.column - word.length, endColumn: p.column};
    },
    getVersionId: () => 1,
    getWordAtPosition: () => null
});
const segment = {key: 'script:1', text: 'x', failed: 'x', diagnostics: []};
const doc = {model, segments: [], segmentAt: () => null, lockedReason: () => null,
    textOf: s => s.failed, diagnosticsAt: () => segment.diagnostics.map(diagnostic => ({segment, diagnostic, line: 1, column: 1}))};
globalThis.__dslTest = {doc, source: {schema, blocks: {}, context: {stage: [], sprite: []}}};
const complete = () => providers.registerCompletionItemProvider.provideCompletionItems(model, {lineNumber: 1, column: text.length + 1}).suggestions;
assert.ok(complete().some(item => item.label === 'motion.gotoxy'));
const previewItem = complete().find(item => item.label === 'motion.gotoxy');
const resolved = await providers.registerCompletionItemProvider.resolveCompletionItem(previewItem, {isCancellationRequested: false});
assert.ok(resolved.documentation.value.includes('data:image/svg+xml;base64,'));
assert.equal(await providers.registerCompletionItemProvider.resolveCompletionItem(previewItem, {isCancellationRequested: true}), previewItem);
globalThis.__dslTest.source.schema = {...schema, demo_move: {shape: 'command', category: 'demo', extension: {id: 'demo'},
    inputs: {'x-axis': {type: 'number'}}, fields: {}, parameters: ['x-axis']}};
text = '';
const extensionItem = complete().find(item => item.label.includes('demo') && item.label.includes('move'));
assert.ok(extensionItem.insertText.includes('"x-axis": ${1:0}'), extensionItem.insertText);
globalThis.__dslTest.source.schema = {...schema, demo_loop: {shape: 'command', category: 'demo', extension: {id: 'demo'},
    inputs: {SUBSTACK: {type: 'stack'}}, fields: {}, parameters: ['SUBSTACK']},
    demo_when: {shape: 'hat', category: 'demo', extension: {id: 'demo'}, inputs: {}, fields: {}, parameters: []}};
const cItem = complete().find(item => item.label === 'demo.loop');
assert.ok(cItem.insertText.includes('SUBSTACK: ${1:'), cItem.insertText);
const hatItem = complete().find(item => item.label === 'demo.when');
assert.ok(hatItem.insertText.startsWith('demo.when({  }, ${1:'), hatItem.insertText);
// Full named mode: every real slot survives a reversed visual schema, including callback ovals,
// binder reporters, lambda bodies, stack inputs and initial variadic units.
const extension = {id: 'demo'};
const oval = {type: 'string', shadowOpcode: 'ccw_hat_parameter', hatParam: true};
const portable = {
    looks_say: {shape: 'command', category: 'looks', fields: {}, inputs: {MESSAGE: {type: 'string', shadowOpcode: 'text'}}, parameters: ['MESSAGE']},
    ccw_hat_parameter: {shape: 'reporter', category: 'ccw', fields: {VALUE: {}}, inputs: {}, parameters: ['VALUE']},
    text: {shape: 'shadow', fields: {TEXT: {}}, inputs: {}, parameters: ['TEXT']},
    math_number: {shape: 'shadow', fields: {NUM: {}}, inputs: {}, parameters: ['NUM']},
    demo_each: {shape: 'command', category: 'demo', extension, fields: {MODE: {options: ['mode']}},
        inputs: {A: oval, B: oval, SUBSTACK: {type: 'stack'}}, parameters: ['MODE', 'A', 'B', 'SUBSTACK']},
    demo_pick: {shape: 'reporter', category: 'demo', extension, fields: {MODE: {options: ['mode']}},
        inputs: {A: oval, B: oval, EXP: {type: 'string', shadowOpcode: 'text', defaultValue: 'result'}},
        parameters: ['MODE', 'A', 'B', 'EXP'], lambda: 'EXP'},
    demo_hat: {shape: 'hat', category: 'demo', extension, fields: {MODE: {options: ['mode']}},
        inputs: {A: oval, B: oval}, parameters: ['MODE', 'A', 'B']},
    demo_key: {shape: 'reporter', category: 'demo', extension, fields: {}, inputs: {}, parameters: []},
    demo_value: {shape: 'reporter', category: 'demo', extension, fields: {}, inputs: {}, parameters: []},
    demo_binders: {shape: 'command', category: 'demo', extension, fields: {},
        inputs: {KEY: {type: 'string', binder: true, shadowOpcode: 'demo_key'},
            VALUE: {type: 'string', binder: true, shadowOpcode: 'demo_value'}, SUBSTACK: {type: 'stack'}},
        parameters: ['KEY', 'VALUE', 'SUBSTACK']},
    demo_pairs: {shape: 'command', category: 'demo', extension, fields: {}, inputs: {}, parameters: [],
        variadic: [{compact: true, slots: [{name: 'CELL', kind: 'input', type: 'string', stride: 2, offset: -1,
            shadowOpcode: 'text', defaults: ['first', 'second']},
        {name: 'CELL', kind: 'input', type: 'number', stride: 2, shadowOpcode: 'math_number', defaults: [10, 20]}],
        min: 1, max: 8, start: 2, mutation: {count: 'items'}}]},
    demo_dynamicHat: {shape: 'hat', category: 'demo', extension, fields: {}, inputs: {A: oval, B: oval}, parameters: ['A', 'B'],
        variadic: [{compact: true, rename: true, slots: [{name: 'PARAM', kind: 'input', type: 'string',
            shadowOpcode: 'ccw_hat_parameter', hatParam: true, defaults: ['extra', 'other']}],
        min: 0, max: 8, start: 2, mutation: {count: 'items'}}]},
    demo_branches: {shape: 'command', category: 'demo', extension, fields: {}, inputs: {}, parameters: [],
        variadic: [{compact: true, slots: [{name: 'TEST', kind: 'input', type: 'boolean'},
            {name: 'BODY', kind: 'branch', type: 'stack'}], min: 1, max: 8, start: 1, mutation: {count: 'items'}}]}
};
const reverse = Object.fromEntries(Object.entries(portable).map(([opcode, spec]) =>
    [opcode, spec.extension ? {...spec, parameters: [...spec.parameters].reverse()} : spec]));
const expandSnippet = snippet => snippet.replace(/\$\{\d+:((?:\\.|[^}])*)\}/g,
    (_match, value) => value.replace(/\\([\\$}])/g, '$1')).replace(/\\([\\$}])/g, '$1');
globalThis.__dslTest.source.schema = portable;
text = '';
for (const opcode of ['demo_each', 'demo_pick', 'demo_hat', 'demo_binders', 'demo_pairs', 'demo_dynamicHat', 'demo_branches']) {
    const signature = schemaSignatures(portable).find(item => item.opcode === opcode);
    const item = complete().find(item => item.label === signature.name);
    const source = `${expandSnippet(item.insertText).replace(/\(\) => \{\n\t\n\}/g, '() => { looks.say("body"); }')};`;
    assert.match(source, /\(\{ /, source);
    const result = compileDsl(source, {schema: reverse, ...options});
    assert.ok(result.blocks, `${source}\n${JSON.stringify(result.diagnostics)}`);
    assert.equal(result.diagnostics.length, 0, source);
    const block = Object.values(result.blocks).find(block => block.opcode === opcode);
    const valueOf = name => {
        const child = result.blocks[block.inputs[name].block];
        return child.fields.VALUE?.value ?? child.fields.TEXT?.value ?? child.fields.NUM?.value ?? child.opcode;
    };
    if (block.inputs.A) { assert.equal(valueOf('A'), 'A'); assert.equal(valueOf('B'), 'B'); }
    if (opcode === 'demo_pick') assert.equal(valueOf('EXP'), 'result');
    if (opcode === 'demo_binders') { assert.equal(valueOf('KEY'), 'demo_key'); assert.equal(valueOf('VALUE'), 'demo_value'); }
    if (opcode === 'demo_pairs') {
        assert.deepEqual(['CELL1', 'CELL2', 'CELL3', 'CELL4'].map(valueOf), ['first', '10', 'second', '20']);
        // Initial shape may omit its optional mutation; explicit slots still identify both units.
        assert.ok(block.mutation === undefined || block.mutation.items === '2');
    }
    if (opcode === 'demo_dynamicHat') {
        assert.deepEqual(['PARAM1', 'PARAM2'].map(valueOf), ['extra', 'other']);
        // Initial shape may omit its optional mutation; explicit slots still identify both units.
        assert.ok(block.mutation === undefined || block.mutation.items === '2');
    }
    if (portable[opcode].shape === 'hat') {
        assert.match(source, /}, \(\) =>/, source);
        assert.equal(signature.parameters.at(-1).label, '() => void');
    } else assert.ok(signature.parameters.every(parameter => !parameter.callback));
    if (block.inputs.SUBSTACK) {
        assert.match(source, /SUBSTACK: \(\) =>/, source);
        assert.equal(result.blocks[block.inputs.SUBSTACK.block].opcode, 'looks_say');
    }
    if (portable[opcode].shape === 'hat') assert.equal(result.blocks[block.next].opcode, 'looks_say');
    if (opcode === 'demo_branches') assert.equal(result.blocks[block.inputs.BODY1.block].opcode, 'looks_say');
}
text = 'demo.hat({ A: "A", B: "B", MODE: "mode" }, ';
const hatHelp = providers.registerSignatureHelpProvider.provideSignatureHelp(model, {lineNumber: 1, column: text.length + 1});
assert.equal(hatHelp.value.activeParameter, schemaSignatures(portable).find(item => item.opcode === 'demo_hat').parameters.length - 1);
text = 'demo.each({ B: ';
const slotHelp = providers.registerSignatureHelpProvider.provideSignatureHelp(model, {lineNumber: 1, column: text.length + 1});
assert.equal(slotHelp.value.signatures[0].parameters[slotHelp.value.activeParameter].label, 'B: string');
// Default builtin snippets stay positional and keep the original schema order.
globalThis.__dslTest.source.schema = schema;
text = '';
assert.equal(complete().find(item => item.label === 'motion.gotoxy').insertText, 'motion.gotoxy(${1:0}, ${2:0})');
text = '// motion.';
assert.deepEqual(complete(), []);
text = 'looks.say("motion.';
assert.deepEqual(complete(), []);
text = 'when.keypressed("spa")';
const menu = providers.registerCompletionItemProvider.provideCompletionItems(model, {lineNumber: 1, column: 21}).suggestions;
assert.equal(menu.find(item => item.label === 'space')?.insertText, '"space"');
text = 'call["jump"]';
globalThis.__dslTest.source.compile = {procedureBlocks: {p: {opcode: 'procedures_prototype', mutation: {proccode: 'jump %n', argumentnames: '["height"]'}}}};
const procedures = providers.registerCompletionItemProvider.provideCompletionItems(model, {lineNumber: 1, column: 11}).suggestions;
assert.ok(procedures.some(item => item.label === 'call["jump %n"]'));
segment.diagnostics = [{code: 'E_UNKNOWN_VAR', fix: statement}, {code: 'E_OTHER', fix: 'replace the whole document'}];
const actions = providers.registerCodeActionProvider.provideCodeActions(model, {}).actions;
assert.equal(actions.length, 3);
assert.equal(actions[0].command.arguments[4], 'stage');
assert.ok(actions[1].command);
assert.equal(actions[0].edit, undefined);
assert.ok(actions[2].disabled);
assert.equal(actions[2].edit, undefined);
assert.equal(declarationFix({code: 'E_UNKNOWN_VAR', fix: statement}, 'stage'), 'const 得分 = stage.variable("得分", 0);');
let declared;
doc.segmentOf = key => key === segment.key ? segment : null;
doc.declare = value => { declared = value; return true; };
model.isDisposed = () => false;
const quickActions = fix => {
    segment.diagnostics = [{code: 'E_UNKNOWN_VAR', fix}];
    return providers.registerCodeActionProvider.provideCodeActions(model, {}).actions;
};
assert.equal(quickActions(listStatement).length, 2);
const broadcastActions = quickActions(broadcastStatement);
assert.equal(broadcastActions.length, 1);
declareCommand(null, ...broadcastActions[0].command.arguments);
assert.equal(declared, broadcastStatement);
const scopedActions = quickActions(scopedFix);
assert.equal(scopedActions.length, 1);
declareCommand(null, ...scopedActions[0].command.arguments);
assert.equal(declared, 'const items = stage.list("items", []);');
declared = undefined;
declareCommand(null, model, 0, segment.key, segment.diagnostics[0]);
assert.equal(declared, undefined); // Stale version cannot execute.
doc.lockedReason = () => 'readonly';
declareCommand(null, ...scopedActions[0].command.arguments);
assert.equal(declared, undefined);
assert.deepEqual(providers.registerCodeActionProvider.provideCodeActions(model, {}).actions, []);
doc.lockedReason = () => null;
segment.failed = 'old text';
doc.textOf = () => 'new draft';
assert.deepEqual(providers.registerCodeActionProvider.provideCodeActions(model, {}).actions, []);
// Schema-derived actions recompile current text and edit only parser-proven token spans.
doc.isEditable = true;
doc.textOf = () => text;
doc.rangeOf = () => ({startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: text.length + 1});
doc.segments = [];
globalThis.__dslTest.source.compile = {variables: {self: {}, stage: {}}, broadcasts: {}};
let version = 1;
model.getVersionId = () => version;
model.pushStackElement = () => {};
model.pushEditOperations = (_selection, edits) => {
    assert.equal(edits.length, 1);
    const {range, text: replacement} = edits[0];
    text = text.slice(0, range.startColumn - 1) + replacement + text.slice(range.endColumn - 1);
};
const diagnosticActions = source => {
    text = source;
    segment.text = source;
    segment.failed = source;
    segment.topId = null;
    segment.diagnostics = compileDsl(source, {schema, ...globalThis.__dslTest.source.compile}).diagnostics;
    return providers.registerCodeActionProvider.provideCodeActions(model, {}).actions;
};
let fixes = diagnosticActions('motion.gotoxz(1, 2);');
assert.equal(fixes.length, 1);
assert.equal(fixes[0].command.id, 'gandi-dsl.replaceDiagnostic');
assert.equal(fixes[0].command.arguments[4].text, 'motion.gotoxy');
commands[fixes[0].command.id](null, ...fixes[0].command.arguments);
assert.equal(text, 'motion.gotoxy(1, 2);');
fixes = diagnosticActions('motion.gotoxz(1, 2);');
version++;
commands[fixes[0].command.id](null, ...fixes[0].command.arguments);
assert.equal(text, 'motion.gotoxz(1, 2);');
fixes = diagnosticActions('motion.gotoxz(1, 2);');
doc.isEditable = false;
commands[fixes[0].command.id](null, ...fixes[0].command.arguments);
assert.equal(text, 'motion.gotoxz(1, 2);');
doc.isEditable = true;
fixes = diagnosticActions('motion.gotoxz(1, 2);');
globalThis.__dslTest.source.schema = {};
commands[fixes[0].command.id](null, ...fixes[0].command.arguments);
assert.equal(text, 'motion.gotoxz(1, 2);');
globalThis.__dslTest.source.schema = schema;
fixes = diagnosticActions('when.keypressed("spa", () => {});');
assert.equal(fixes.length, 1);
assert.equal(fixes[0].command.arguments[4].text, '"space"');
commands[fixes[0].command.id](null, ...fixes[0].command.arguments);
assert.equal(text, 'when.keypressed("space", () => {});');
fixes = diagnosticActions('unknownExt.doSomething();');
assert.equal(fixes[0].command.id, 'gandi-dsl.installDiagnosticExtension');
assert.equal(fixes[0].edit, undefined);
let installations = 0;
globalThis.__dslTest.install = async (_source, operation) => { operation.check(); installations++; return {installed: ['unknownExt'], notFound: []}; };
await commands[fixes[0].command.id](null, ...fixes[0].command.arguments);
assert.equal(installations, 1);
fixes = diagnosticActions('unknownExt.doSomething();');
version++;
await commands[fixes[0].command.id](null, ...fixes[0].command.arguments);
assert.equal(installations, 1);
globalThis.__dslTest.source.compile = {variables: {self: {items: {id: 'self-items', type: 'list'}},
    stage: {items: {id: 'stage-items', type: 'list'}}}, broadcasts: {}};
globalThis.__dslTest.source.context = {sprite: [{id: 'self-items', name: 'items', type: 'list'}],
    stage: [{id: 'stage-items', name: 'items', type: 'list'}]};
schema.data_addtolist = {shape: 'command', fields: {LIST: {variableType: 'list'}}, inputs: {ITEM: {type: 'string'}}, parameters: ['ITEM', 'LIST']};
globalThis.__dslTest.source.schema = {...schema};
fixes = diagnosticActions('data.addtolist("hello", "items");');
assert.equal(fixes.length, 2);
assert.deepEqual(fixes.map(item => item.command.arguments[4].text), ['"@self/items"', '"@stage/items"']);
commands[fixes[0].command.id](null, ...fixes[0].command.arguments);
assert.equal(text, 'data.addtolist("hello", "@self/items");');
// Suggested prose never determines the patch; a mismatched diagnostic token cannot execute.
fixes = diagnosticActions('motion.gotoxz(1, 2);');
segment.diagnostics[0].fix = 'motion.gotoxy(); looks.say("injected")';
const injected = {...fixes[0].command.arguments[4], text: 'looks.say("injected")'};
commands['gandi-dsl.replaceDiagnostic'](null, model, version, segment.key, segment.diagnostics[0], injected);
assert.equal(text, 'motion.gotoxz(1, 2);');
console.log('languageServices: pure helpers, safe fixes/formatting, one-time registration and provider contracts passed');
