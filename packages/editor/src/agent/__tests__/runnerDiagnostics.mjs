import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createRequire} from 'node:module';
import {build} from 'esbuild';
const require = createRequire(import.meta.url);
const bundle = await build({stdin: {contents: `export {BackgroundStage} from './src/runner/host';
export {runProject,readLogs,installRunnerDiagnostics,resetRunnerDiagnostics,runnerProjectOptions,applyRunnerProjectOptions} from './src/agent/runner';`, resolveDir: process.cwd(), loader: 'ts'},
    bundle: true, platform: 'node', format: 'esm', write: false, logLevel: 'silent', alias: {'@': process.cwd() + '/src'},
    plugins: [{name: 'debug-stub', setup(p) {p.onResolve({filter: /^@\/debug\//}, a => ({path: a.path, external: true}));}}]});
const {BackgroundStage,runProject,readLogs,installRunnerDiagnostics,resetRunnerDiagnostics,runnerProjectOptions,applyRunnerProjectOptions} =
    await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const makeVM = require('../../../../vm/test/fixtures/make-test-vm');
const host = makeVM(), background = makeVM();
const listeners = new Map();
globalThis.location = {origin: 'http://diagnostics.test'};
globalThis.window = {setTimeout, clearTimeout, addEventListener(type, fn) {if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn);},
    removeEventListener(type, fn) {listeners.get(type)?.delete(fn);}};
const dispatch = (type, event) => {for (const fn of [...(listeners.get(type) ?? [])]) fn(event);};
let created = 0, saves = 0, loads = 0, version = 1;
const emitMessage = (frame, data) => dispatch('message', {source: frame.contentWindow, origin: location.origin, data});
let settings = {framerate: 60, stageWidth: 640, stageHeight: 400};
globalThis.document = {createElement() {created++; const frame = {style: {}, setAttribute() {}, remove() {}, contentWindow: {postMessage(message) {
    void (async () => {const r = message.request; let result;
        if (r.op === 'load') {loads++; resetRunnerDiagnostics(background); await background.loadProject(r.sb3);
            result = {settings: applyRunnerProjectOptions(background, r.options), skinsReady: true};}
        else if (r.op === 'run') result = await runProject(background, r.options);
        else if (r.op === 'logs') result = readLogs(background, r.query, 'background');
        else if (r.op === 'state') result = {frame: background.runtime.frameCounter};
        else if (r.op === 'assert') result = {passed: 0, failed: 0, results: []};
        else if (r.op === 'screenshot') result = {image: 'data:image/png;base64,dGVzdA==', width: r.width, height: r.height};
        else throw Error('unexpected op ' + r.op);
        emitMessage(frame, {gandiRunner: 1, id: message.id, ok: true, result});
    })().catch(error => emitMessage(frame, {gandiRunner: 1, id: message.id, ok: false, error: {code: 'E_TEST', message: error.message}}));
}}}; return frame;}, body: {appendChild(frame) {queueMicrotask(() => emitMessage(frame, {gandiRunner: 1, ready: true}));}}};
const diagnostic = installRunnerDiagnostics(background, window);
let stage;
try {
    const bytes = fs.readFileSync('../vm/test/fixtures/default.sb3');
    await host.loadProject(bytes);
    const sprite = host.runtime.targets.find(t => t.isOriginal && !t.isStage);
    sprite.blocks.deleteAllBlocks();
    const block = (id, opcode, next, parent, inputs = {}, fields = {}) => sprite.blocks.createBlock({id, opcode, next, parent, inputs, fields, shadow: false, topLevel: !parent});
    block('flag', 'event_whenflagclicked', 'clone1', null);
    block('clone1', 'control_create_clone_of', 'clone2', 'flag', {CLONE_OPTION: {name: 'CLONE_OPTION', block: 'menu1', shadow: 'menu1'}});
    block('menu1', 'control_create_clone_of_menu', null, 'clone1', {}, {CLONE_OPTION: {name: 'CLONE_OPTION', value: '_myself_'}});
    block('clone2', 'control_create_clone_of', null, 'clone1', {CLONE_OPTION: {name: 'CLONE_OPTION', block: 'menu2', shadow: 'menu2'}});
    block('menu2', 'control_create_clone_of_menu', null, 'clone2', {}, {CLONE_OPTION: {name: 'CLONE_OPTION', value: '_myself_'}});
    block('cloneHat', 'control_start_as_clone', 'say', null);
    block('say', 'looks_say', null, 'cloneHat', {MESSAGE: {name: 'MESSAGE', block: 'text', shadow: 'text'}});
    block('text', 'text', null, 'say', {}, {TEXT: {name: 'TEXT', value: 'background clone'}});
    host.setFramerate(60); host.setStageSize(640, 400);
    const before = {comments: JSON.stringify(host.runtime.getTargetForStage().comments), options: runnerProjectOptions(host),
        blocks: JSON.stringify(sprite.blocks._blocks)};
    let changed = 0; host.runtime.on('PROJECT_CHANGED', () => changed++);
    stage = new BackgroundStage({version: () => version, options: () => settings, save: async () => {saves++; return (await host.saveProjectSb3()).arrayBuffer();}});
    const absent = await stage.readLogs();
    assert.equal(absent.status, 'not-created'); assert.equal(absent.clones, null);
    assert.equal((await stage.readState({})).status, 'not-created');
    assert.equal((await stage.assert(['anything == 1'])).evaluated, false);
    assert.equal((await stage.screenshot(480, 360)).image, '');
    assert.equal(created, 0); assert.equal(saves, 0);
    const result = await stage.run({frames: 5, probe: 2});
    assert.equal(result.time.fps, 60); assert.equal(result.time.frameMs, 1000 / 60);
    assert.equal(result.load.settings.source, 'current-project-options');
    assert.equal(result.load.settings.overridesArchive, true);
    assert.deepEqual(runnerProjectOptions(background), settings);
    const logs = await stage.readLogs({sprites: [sprite.getName()]});
    assert.equal(logs.runner, 'background'); assert.equal(logs.clones, 2); assert.equal(logs.cloneStates.length, 2);
    assert.ok(logs.said.some(r => r.message === 'background clone'));
    assert.ok(logs.performance.frames > 0);
    const eventKinds = logs.performance.eventRecords.map(row => logs.performance.dict.names[row[1]]);
    assert.ok(eventKinds.includes('clone'), JSON.stringify(eventKinds));
    assert.equal(host.runtime.targets.filter(t => !t.isOriginal).length, 0, 'host 0 is not background 0');
    const frameBefore = background.runtime.frameCounter, probeFrame = background.runtime.probe.frame;
    settings = {...settings, framerate: 30};
    assert.equal(stage.status().stale, true, 'settings-only changes invalidate the loaded options without PROJECT_CHANGED');
    version++;
    const stale = await stage.readLogs();
    assert.equal(stale.status, 'stale'); assert.equal(stale.settings.framerate, 60);
    assert.equal((await stage.readState({})).status, 'stale');
    assert.equal((await stage.assert([])).status, 'stale');
    assert.equal((await stage.screenshot(480, 360)).status, 'stale');
    assert.equal(stale.reloaded, false); assert.equal(loads, 1); assert.equal(saves, 1);
    assert.equal(background.runtime.frameCounter, frameBefore); assert.equal(background.runtime.probe.frame, probeFrame);
    // Real background sequencer/script exception, not a synthetic window error mislabelled as runtime.
    background.runtime._primitives.looks_say = () => {throw Error('background primitive failed');};
    await assert.rejects(stage.run({frames: 2, probe: 1}), /background primitive failed/);
    const failed = await stage.readLogs();
    assert.ok(failed.runtimeErrors.some(r => r.kind === 'script-exception' && r.message === 'background primitive failed'));
    assert.equal(failed.settings.framerate, 30);
    dispatch('error', {message: 'iframe page error'});
    const errors = await stage.readLogs();
    assert.ok(errors.pageErrors.some(r => r.message === 'iframe page error'));
    assert.ok(!errors.runtimeErrors.some(r => r.message === 'iframe page error'));
    assert.equal(changed, 0); assert.equal(JSON.stringify(host.runtime.getTargetForStage().comments), before.comments);
    assert.deepEqual(runnerProjectOptions(host), before.options); assert.equal(JSON.stringify(sprite.blocks._blocks), before.blocks);
    diagnostic.dispose(); stage.dispose();
    assert.equal((listeners.get('error') ?? new Set()).size, 0);
    console.log('Background real clones/events/script errors, read-only absent/stale queries, 60 fps settings overrides, and no host mutation passed');
} finally {stage?.dispose(); diagnostic.dispose(); host.quit(); background.quit();}
