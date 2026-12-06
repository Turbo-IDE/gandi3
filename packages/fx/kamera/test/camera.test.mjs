import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const {outputFiles} = await build({
    entryPoints: [path.join(root, 'kamera/src/extension.js')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    write: false,
    alias: {'@gandi-engine/fx-core': path.join(root, 'core')}
});
const {KameraExtension} = await import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);

const setup = () => {
    const listeners = new Map();
    const baseProjection = new Float32Array([1 / 240, 0, 0, 0, 0, 1 / 180, 0, 0, 0, 0, -1, 0, 0, 0, 0, 1]);
    const drawable = {customizedProjection: null, skin: null};
    const target = {
        id: 'hero',
        sprite: {name: 'Hero', folder: 'Players'},
        drawableID: 0,
        x: 25,
        y: -8,
        setXY(x, y) { this.x = x; this.y = y; }
    };
    const renderer = {
        _projection: baseProjection,
        _xLeft: -240,
        _xRight: 240,
        _yBottom: -180,
        _yTop: 180,
        _allDrawables: [drawable],
        _allSkins: [],
        _backgroundColor4f: [1, 1, 1, 1],
        dirty: false,
        setBackgroundColor(r, g, b) { this._backgroundColor4f = [r, g, b, 1]; },
        getBounds() { return {left: target.x - 1, right: target.x + 1, bottom: target.y - 1, top: target.y + 1}; }
    };
    const runtime = {
        renderer,
        targets: [target],
        on(event, listener) { listeners.set(event, listener); },
        off(event, listener) { if (listeners.get(event) === listener) listeners.delete(event); },
        requestRedraw() {}
    };
    return {runtime, renderer, target, drawable, baseProjection, listeners};
};

test('exposes the v0.2 opcode set with callable implementations', () => {
    const {runtime} = setup();
    const extension = new KameraExtension(runtime);
    const blocks = extension.getInfo().blocks;
    assert.equal(blocks.length, 43);
    assert.equal(new Set(blocks.map(block => block.opcode)).size, 43);
    for (const block of blocks) assert.equal(typeof extension[block.opcode], 'function', block.opcode);
    extension.dispose();
});

test('camera projection, self-targeting, fixed-screen sprites and disposal preserve renderer state', async () => {
    const {runtime, renderer, target, drawable, baseProjection, listeners} = setup();
    const extension = new KameraExtension(runtime);
    extension.setBoth({X: 30, Y: -12});
    extension.setZoom({VAL: 200});
    assert.ok(Math.abs(renderer._projection[0] - 4 / 480) < 1e-7);
    assert.ok(Math.abs(renderer._projection[12] + 0.25) < 1e-7);
    assert.ok(Math.abs(renderer._projection[13] - 48 / 360) < 1e-7);

    extension.cameraAutoFollow({SPRITE: '__myself__', X: 5, Y: 2, ALG: 'hardFollow'}, {target});
    extension.update();
    assert.equal(extension.cameraX, 30);
    assert.equal(extension.cameraY, -6);

    extension.setFixedOneSprite({SPRITE: '__myself__', FOLLOW: 'unfollow'}, {target});
    assert.ok(drawable.customizedProjection);
    extension.setFixedOneSprite({SPRITE: '__myself__', FOLLOW: 'follow'}, {target});
    assert.equal(drawable.customizedProjection, null);
    await extension.spriteMotion({SPRITE: '__myself__', T: 0, X: 40, Y: 20, Z: 100}, {target});
    assert.deepEqual([target.x, target.y], [40, 20]);

    extension.setCol({VAL: '#336699'});
    assert.deepEqual(renderer._backgroundColor4f, [0x33 / 255, 0x66 / 255, 0x99 / 255, 1]);
    extension.dispose();
    assert.deepEqual([...renderer._projection], [...baseProjection]);
    assert.deepEqual(renderer._backgroundColor4f, [1, 1, 1, 1]);
    assert.equal(listeners.size, 0);
});
