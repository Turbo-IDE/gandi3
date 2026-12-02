import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const {outputFiles} = await build({entryPoints: [fileURLToPath(new URL('./dirty.ts', import.meta.url))],
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent'});
const context = {module: {exports: {}}};
vm.runInNewContext(outputFiles[0].text, context);
const {createDirtyTracker} = context.module.exports;

test('a loaded project is clean until it changes', () => {
    const dirty = createDirtyTracker();
    dirty.bump();
    dirty.reset();
    assert.equal(dirty.isDirty(), false);
    dirty.bump();
    assert.equal(dirty.isDirty(), true);
});

test('edits made while a save is in flight stay dirty after the receipt', () => {
    const dirty = createDirtyTracker();
    dirty.bump();
    const snapshot = dirty.mark();
    dirty.bump();
    dirty.saved(snapshot);
    assert.equal(dirty.isDirty(), true);
    dirty.saved(dirty.mark());
    assert.equal(dirty.isDirty(), false);
});

test('a late receipt for an older snapshot never marks newer work as saved', () => {
    const dirty = createDirtyTracker();
    dirty.bump();
    const older = dirty.mark();
    dirty.bump();
    dirty.saved(dirty.mark());
    dirty.saved(older);
    assert.equal(dirty.isDirty(), false);
    dirty.bump();
    dirty.saved(older);
    assert.equal(dirty.isDirty(), true);
});

test('save state follows edits and saves, and only notifies on changes', async () => {
    const d = createDirtyTracker();
    const seen = [];
    d.subscribe(() => seen.push(d.state()));
    assert.equal(d.state(), 'saved');
    d.bump(); d.bump();
    assert.equal(d.state(), 'unsaved');
    d.beginSave();
    const at = d.mark();
    assert.equal(d.state(), 'saving');
    d.saved(at); d.endSave();
    assert.equal(d.state(), 'saved');
    d.bump(); d.beginSave(); d.endSave();
    assert.equal(d.state(), 'unsaved', 'a failed save keeps the work unsaved');
    assert.deepEqual([...seen], ['unsaved', 'saving', 'saved', 'unsaved', 'saving', 'unsaved']);
});
