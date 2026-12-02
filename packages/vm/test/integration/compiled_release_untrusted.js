/**
 * An attacker-written project must not get code executed just by being opened.
 *
 * A compiled release carries JavaScript source in its project.json. Anybody can write that file by hand, so the VM may
 * only evaluate it when whoever is loading it said that it trusts this very program (see compiled-program.js,
 * `trust`). These tests are the attack and its refusals: the payload below would set a marker on the global object
 * the moment the project is loaded, no green flag needed.
 */
const {test} = require('tap');
const path = require('path');
const fs = require('fs');
const VirtualMachine = require('../../src/virtual-machine');
const {exportProgram} = require('../../src/release/compiled-program');
const makeTestStorage = require('../fixtures/make-test-storage');

const MARK = '__g3_untrusted_code_ran__';
const fixture = path.resolve(__dirname, '../fixtures/tw-stored-settings/empty-comment.sb3');

const newVM = ({playerOnly = true} = {}) => {
    const vm = new VirtualMachine();
    vm.attachStorage(makeTestStorage());
    vm.setCompilerOptions({enabled: true});
    if (playerOnly) vm.runtime.setIsPlayerOnly(true);
    return vm;
};

/** A hand-written release for the empty fixture: every field is well formed, and the payload sits in startingFunction. */
const attackProject = async revision => {
    const editor = new VirtualMachine();
    editor.attachStorage(makeTestStorage());
    await editor.loadProject(fs.readFileSync(fixture));
    const json = JSON.parse(editor.toJSON());
    const stage = editor.runtime.getTargetForStage();
    for (const target of json.targets) target.blocks = {};
    json.gandiCompiledProgram = {
        abi: 'gandi-compiled-program-3',
        vmRevision: revision,
        extensions: [],
        compilerOptions: {enabled: true},
        numericVariables: [],
        targets: [{
            id: stage.id, name: stage.getName(), isStage: true,
            scripts: [{
                id: 'evil', opcode: 'event_whenflagclicked', fields: {}, inputs: {}, broadcastParams: [],
                // evaluated by `new Function(...)` as `return <this text>` the moment the project is installed
                startingFunction: `(globalThis.${MARK} = true, function* () {})`,
                procedures: {}
            }]
        }]
    };
    return JSON.stringify(json);
};

const reset = () => { delete globalThis[MARK]; };

test('the attack really does run when nothing stops it (proves the payload is live, so the refusals below mean something)', async t => {
    reset();
    const vm = newVM();
    const {revisionOf} = require('../../src/release/compiled-program');
    // the fingerprint is not a secret: it is readable from the project file of any release, so copying it passes the check
    const project = await attackProject(revisionOf(vm.runtime));
    vm.runtime.trustCompiledPrograms = () => true; // the host that opts in, no matter what the program is
    await vm.loadProject(project);
    t.equal(globalThis[MARK], true, 'with trust granted for everything the payload runs at load time, before any green flag');
    reset();
    t.end();
});

test('by default no player runs a compiled program: the payload does not run and the project is refused', async t => {
    reset();
    const vm = newVM();
    const {revisionOf} = require('../../src/release/compiled-program');
    const project = await attackProject(revisionOf(vm.runtime));
    await t.rejects(vm.loadProject(project), /not trusted|untrusted|trust/i, 'refused with a message that says why');
    t.equal(globalThis[MARK], undefined, 'and the payload never ran');
    t.equal(vm.runtime._compiledProgramInstalled, undefined, 'nothing was installed');
    reset();
    t.end();
});

test('a copied revision is no credential: even the right vmRevision does not get a program past the trust check', async t => {
    reset();
    const vm = newVM();
    vm.runtime.trustCompiledPrograms = () => false;
    const {revisionOf} = require('../../src/release/compiled-program');
    await t.rejects(vm.loadProject(await attackProject(revisionOf(vm.runtime))), /not trusted|untrusted|trust/i);
    t.equal(globalThis[MARK], undefined, 'the payload did not run');
    reset();
    t.end();
});

test('a trust callback that throws, or answers anything but true, is a refusal', async t => {
    const {revisionOf} = require('../../src/release/compiled-program');
    for (const answer of [() => { throw new Error('boom'); }, () => 'yes', () => 1, () => ({}), () => undefined, () => Promise.resolve(true)]) {
        reset();
        const vm = newVM();
        vm.runtime.trustCompiledPrograms = answer;
        await t.rejects(vm.loadProject(await attackProject(revisionOf(vm.runtime))), /not trusted|untrusted|trust/i, `answer ${answer.toString().slice(0, 30)}`);
        t.equal(globalThis[MARK], undefined, 'payload did not run');
    }
    reset();
    t.end();
});

test('the trust callback is shown the program it is deciding about, so it can check a signature or a digest', async t => {
    reset();
    const vm = newVM();
    const {revisionOf} = require('../../src/release/compiled-program');
    const seen = [];
    vm.runtime.trustCompiledPrograms = program => { seen.push(program); return false; };
    await t.rejects(vm.loadProject(await attackProject(revisionOf(vm.runtime))));
    t.equal(seen.length, 1);
    t.equal(seen[0].targets[0].scripts[0].id, 'evil', 'the callback got the real program, as written in the file');
    reset();
    t.end();
});

test('a malformed program is refused before anything is evaluated, trusted or not', async t => {
    reset();
    const vm = newVM();
    const {revisionOf} = require('../../src/release/compiled-program');
    vm.runtime.trustCompiledPrograms = () => true;
    const project = JSON.parse(await attackProject(revisionOf(vm.runtime)));
    project.gandiCompiledProgram.targets[0].scripts[0].startingFunction = {not: 'a string'};
    await t.rejects(vm.loadProject(JSON.stringify(project)), /invalid script/);
    t.equal(globalThis[MARK], undefined);
    reset();
    t.end();
});

test('installProgram is safe on its own: called directly it refuses an untrusted program and evaluates nothing', async t => {
    // loadProject asks the host first, but installProgram is exported and must not depend on its caller having done so
    const {installProgram, revisionOf} = require('../../src/release/compiled-program');
    for (const policy of [undefined, () => false, () => 'yes', () => { throw new Error('boom'); }]) {
        reset();
        const vm = newVM();
        const project = JSON.parse(await attackProject(revisionOf(vm.runtime)));
        // a project with no program (so loadProject installs nothing), then the program is handed over directly
        const program = project.gandiCompiledProgram;
        delete project.gandiCompiledProgram;
        await vm.loadProject(JSON.stringify(project));
        if (policy) vm.runtime.trustCompiledPrograms = policy;
        t.throws(() => installProgram(vm.runtime, program), /trust/i, `policy ${policy ? policy.toString().slice(0, 28) : 'none'}`);
        t.equal(globalThis[MARK], undefined, 'payload did not run');
        t.equal(vm.runtime._compiledProgramInstalled, undefined, 'nothing installed');
    }
    reset();
    t.end();
});

test('with no trust policy at all the refusal is the explicit "does not trust" one, not a side effect of something else', async t => {
    const {assertTrusted} = require('../../src/release/compiled-program');
    t.throws(() => assertTrusted({}, {}), /does not trust compiled releases/);
    t.throws(() => assertTrusted({trustCompiledPrograms: 'yes'}, {}), /does not trust compiled releases/, 'a non-function is no policy');
    t.throws(() => assertTrusted({trustCompiledPrograms: () => false}, {}), /not trusted by this host/);
    t.doesNotThrow(() => assertTrusted({trustCompiledPrograms: () => true}, {}));
    t.end();
});

test('loadProject asks the host before installing anything of the project', async t => {
    // the project holds only a program (no usable targets): if the VM got as far as installing it, it would fail
    // for another reason than trust. The refusal must be the trust one, so the host was asked first.
    const vm = newVM();
    let asked = 0;
    vm.runtime.trustCompiledPrograms = () => { asked++; return false; };
    const {revisionOf} = require('../../src/release/compiled-program');
    const project = JSON.parse(await attackProject(revisionOf(vm.runtime)));
    project.gandiCompiledProgram.targets[0].id = 'does-not-exist';
    await t.rejects(vm.loadProject(JSON.stringify(project)), /not trusted by this host/);
    t.equal(asked, 1, 'asked exactly once, before the project was read any further');
    t.equal(vm.runtime.targets.filter(x => x.isOriginal).length, 0, 'and nothing of the project was installed');
    t.end();
});

test('refusals carry a stable code the host can switch on', async t => {
    const {revisionOf} = require('../../src/release/compiled-program');
    reset();
    const noPolicy = newVM();
    await t.rejects(noPolicy.loadProject(await attackProject(revisionOf(noPolicy.runtime))), {code: 'E_NOT_TRUSTED'}, 'no policy');
    const denied = newVM();
    denied.runtime.trustCompiledPrograms = () => false;
    await t.rejects(denied.loadProject(await attackProject(revisionOf(denied.runtime))), {code: 'E_NOT_TRUSTED'}, 'policy said no');
    const mismatch = newVM();
    mismatch.runtime.trustCompiledPrograms = () => true;
    await t.rejects(mismatch.loadProject(await attackProject('rt-00000000000000')), {code: 'E_VM_MISMATCH'}, 'another VM build (trusted)');
    t.equal(globalThis[MARK], undefined);
    reset();
    t.end();
});

test('trustCompiledProgramDigest: a page built around one program loads exactly that program', async t => {
    const {revisionOf, programDigest} = require('../../src/release/compiled-program');
    reset();
    const probe = newVM();
    const project = JSON.parse(await attackProject(revisionOf(probe.runtime)));
    const digest = programDigest(project.gandiCompiledProgram);
    // the page was built for this very program (the attacker's, here: the point is that the digest decides, not the content)
    const same = newVM();
    same.trustCompiledProgramDigest(digest);
    await same.loadProject(JSON.stringify(project));
    t.equal(globalThis[MARK], true, 'the program the page was built for is loaded');
    reset();
    // somebody drags a different file onto that page: one changed character is another program
    const swapped = JSON.parse(JSON.stringify(project));
    swapped.gandiCompiledProgram.targets[0].scripts[0].startingFunction = `(globalThis.${MARK} = 'other', function* () {})`;
    const strict = newVM();
    strict.trustCompiledProgramDigest(digest);
    await t.rejects(strict.loadProject(JSON.stringify(swapped)), {code: 'E_NOT_TRUSTED'}, 'a different program is refused');
    t.equal(globalThis[MARK], undefined, 'and it did not run');
    t.throws(() => newVM().trustCompiledProgramDigest('not a digest'), /64-digit/);
    reset();
    t.end();
});
test('inspectCompiledRelease tells a host whether this player can run a release, without evaluating anything', async t => {
    const {revisionOf} = require('../../src/release/compiled-program');
    reset();
    const vm = newVM();
    const mine = revisionOf(vm.runtime);
    t.same(vm.inspectCompiledRelease(JSON.stringify({targets: []})), {isRelease: false}, 'an ordinary project');
    const ok = vm.inspectCompiledRelease(await attackProject(mine));
    t.equal(ok.isRelease, true);
    t.equal(ok.compatible, true, 'same build');
    t.equal(ok.code, null);
    t.equal(ok.runningRevision, mine);
    const old = vm.inspectCompiledRelease(await attackProject('rt-00000000000000'));
    t.equal(old.compatible, false, 'another build (the player was updated since)');
    t.equal(old.code, 'E_VM_MISMATCH');
    t.equal(old.vmRevision, 'rt-00000000000000', 'it says which build made it, so a host can pick the right player');
    const project = JSON.parse(await attackProject(mine));
    project.gandiCompiledProgram.abi = 'gandi-compiled-program-99';
    t.equal(vm.inspectCompiledRelease(project).code, 'E_BAD_PROGRAM', 'an ABI this VM does not know');
    project.gandiCompiledProgram = 'not an object';
    t.same(vm.inspectCompiledRelease(project), {isRelease: false}, 'junk is not a release');
    t.equal(globalThis[MARK], undefined, 'and the payload in that file never ran: inspecting is reading, not running');
    reset();
    t.end();
});
test('an editor (not player-only) still refuses a compiled release outright, as before', async t => {
    reset();
    const vm = newVM({playerOnly: false});
    const {revisionOf} = require('../../src/release/compiled-program');
    vm.runtime.trustCompiledPrograms = () => true;
    await t.rejects(vm.loadProject(await attackProject(revisionOf(vm.runtime))), /cannot be opened as an editable project/);
    t.equal(globalThis[MARK], undefined);
    reset();
    t.end();
});

test('exportProgram is unaffected: exporting needs no trust, only loading does', async t => {
    const vm = newVM({playerOnly: false});
    await vm.loadProject(fs.readFileSync(fixture));
    const program = exportProgram(vm.runtime);
    t.equal(program.abi, 'gandi-compiled-program-3');
    t.end();
});
