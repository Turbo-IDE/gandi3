// node src/codemode/__tests__/procedureUnion.mjs — no browser or broad test run.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../procedureUnion.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {probeProcedureHistory: probe, walkProcedureHistory: walk, restoreProcedureHistory: restore,
    startsProcedureHistoryReplay: starts, procedureHistoryFits: fits} =
    await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
// A strict public-method history adapter: distinct alternative versions are restored by redo.
// Keep a pre-baseline edit to prove that bounded probing/replay never erases older user history.
class Model {
    constructor(texts, index = texts.length - 1) {this.texts = texts; this.at = index;}
    getValue() {return this.texts[this.at];}
    getAlternativeVersionId() {return this.at + 10;}
    pushStackElement() {}
    undo() {if (this.at > 0) this.at--;}
    redo() {if (this.at < this.texts.length - 1) this.at++;}
}
let model = new Model(['older user work', 'canonical old page', 'typed r', 'typed re', 'edited definition', 'generated same-page caller']);
const history = probe(model, 'canonical old page');
assert.equal(history.states.length, 5);
assert.equal(model.at, 5, 'probe restores ALL units');
assert.ok(fits(model, history, true));
model.undo();
assert.ok(starts(model, history, false), 'first generated edit undo triggers linked migration');
const checkpoint = walk(model, history, false);
assert.equal(model.at, 1);
assert.ok(fits(model, history, false));
restore(model, history, checkpoint);
assert.equal(model.at, 4, 'failed backend replay restores exact first-event checkpoint');
model.redo(); assert.equal(model.at, 5, 'content handler can then compensate initiating event');
walk(model, history, false); model.redo();
assert.ok(starts(model, history, true));
walk(model, history, true); assert.equal(model.at, 5);
walk(model, history, false); model.undo();
assert.equal(model.getValue(), 'older user work', 'pre-baseline native user history remains');
model = new Model(['older', 'old', 'one', 'two', 'three']);
assert.throws(() => probe(model, 'old', 2), /unavailable/);
assert.equal(model.at, 4, 'bounded rejection restores edited endpoint');
assert.throws(() => probe(model, 'missing'), /unavailable/);
assert.equal(model.at, 4, 'exhausted rejection restores endpoint');
assert.throws(() => probe(model, 'old', 0), /invalid history bound/);
assert.equal(model.at, 4);
const single = probe(model, 'three'); assert.equal(single.states.length, 1);
assert.equal(starts(model, single, false), false);
model = new Model(['old', 'edited']); const stale = probe(model, 'old');
model.texts[1] = 'foreign edit';
assert.throws(() => walk(model, stale, false), /history changed/);
assert.equal(model.getValue(), 'foreign edit');
// Real DSL compiler source/canonical texts, including a same-page call changed by the signature.
const compilerBundle = await build({entryPoints: [path.resolve(here, '../../dsl/compiler.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {compileDsl} = await import(`data:text/javascript;base64,${Buffer.from(compilerBundle.outputFiles[0].contents).toString('base64')}`);
const before = 'define("run %s", (value) => { looks.say(value); });\ncall["run %s"]("user");';
const typed = 'define("renamed %s", (value) => { looks.say(value); });\ncall["run %s"]("user");';
const canonical = 'define("renamed %s", (value) => { looks.say(value); });\ncall["renamed %s"]("user");';
const original = compileDsl(before, {autoLayout: false});
const final = compileDsl(canonical, {autoLayout: false});
assert.ok(original.blocks, JSON.stringify(original.diagnostics));
assert.ok(final.blocks, JSON.stringify(final.diagnostics));
assert.ok(Object.values(final.blocks).some(block => block.opcode === 'procedures_call' && block.mutation.proccode === 'renamed %s'));
model = new Model(['older', before, before.replace('run', 'r'), typed, canonical]);
const joint = probe(model, before);
model.undo(); assert.ok(starts(model, joint, false)); walk(model, joint, false);
assert.equal(model.getValue(), before, 'native joint owner/caller undo ends at original whole page');
model.redo(); assert.ok(starts(model, joint, true)); walk(model, joint, true);
assert.equal(model.getValue(), canonical);
console.log('procedureUnion: bounded multi-unit probe, exact rollback, linked generated same-page caller replay and real compiler fixture passed');
