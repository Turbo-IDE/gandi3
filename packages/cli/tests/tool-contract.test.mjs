import {test} from 'node:test';
import assert from 'node:assert/strict';
import {toolDescriptors, toolContract, validateToolArgs, requiresBinding} from '../lib/tool-contract.mjs';
import {assertExactToolNames} from './tool-names.mjs';

test('shared discovery schemas are strict, frozen and validate actual runner arguments', () => {
    assertExactToolNames(assert, toolDescriptors);
    for (const name of ['find_files', 'search_files', 'export_project', 'operation_status', 'cancel_operation'])
        assert.ok(toolContract[name], `new tool ${name} is discoverable`);
    for (const item of toolDescriptors) {
        assert.equal(item.inputSchema.additionalProperties, false);
        assert.ok(item.effects.length);
        assert.ok(Object.isFrozen(item.inputSchema));
        assert.equal(toolContract[item.name], item);
        assert.ok(Array.isArray(item.approval));
    }
    for (const [name, args] of [['run', {seconds: 2}], ['run', {frames: 0}], ['run', {inputs: [{frame: 0, typo: true}]}],
        ['run', {setup: [{sprites: {hero: {seconds: 2}}}]}], ['list_files', {kind: 'nonexistent'}],
        ['view', {area: {x: 0, y: 0, width: 0, height: 1}}], ['read_file', {}], ['get_overview', {unexpected: true}]])
        assert.throws(() => validateToolArgs(name, args), value => value.code === 'E_ARGS');
    assert.throws(() => validateToolArgs('__proto__', {}), value => value.code === 'E_TOOL');
    assert.throws(() => validateToolArgs('run', null), value => value.code === 'E_ARGS');
    validateToolArgs('run', {frames: 120, setup: [{variables: {score: 2}, sprites: {hero: {x: 3}}}], read: {lists: ['items']}});
    assert.equal(requiresBinding('run', {}), true);
    assert.equal(requiresBinding('apply_patch', {patch: 'p', dryRun: true}), false);
    assert.equal(requiresBinding('run_sandbox_js', {path: 's', expectedRev: 'r', dryRun: true}), true);
});

test('project settings, locals and realClock are part of the shared contract', () => {
    assert.equal(toolContract.get_project_settings.binding, 'none');
    assert.equal(toolContract.set_project_settings.binding, 'session');
    assert.deepEqual(toolContract.set_project_settings.effects, ['project-write']);
    assert.equal(requiresBinding('get_project_settings', {}), false);
    assert.equal(requiresBinding('set_project_settings', {framerate: 60}), true);
    validateToolArgs('set_project_settings', {framerate: 0, maxClones: 'unlimited', turbo: false, compiled: true, hq: true,
        fencing: false, interpolation: true, enhancedBlocks: false});
    validateToolArgs('set_project_settings', {maxClones: 300});
    for (const args of [{framerate: 251}, {framerate: -1}, {framerate: 1.5}, {maxClones: 'many'}, {maxClones: -2}, {turbo: 'yes'}, {unknown: 1}])
        assert.throws(() => validateToolArgs('set_project_settings', args), value => value.code === 'E_ARGS', JSON.stringify(args));
    validateToolArgs('read_state', {sprites: ['Hero'], locals: true});
    validateToolArgs('run', {frames: 3, realClock: true, read: {sprites: ['Hero'], locals: true}});
    assert.throws(() => validateToolArgs('read_state', {locals: 'yes'}), value => value.code === 'E_ARGS');
});
