import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {EventEmitter} from 'node:events';
import {build} from 'esbuild';
import {fileURLToPath} from 'node:url';

const helper = fileURLToPath(new URL('./cameraLifecycle.ts', import.meta.url));
const {outputFiles} = await build({entryPoints: [helper], bundle: true, platform: 'node', format: 'esm', write: false,
    logLevel: 'silent'});
const {constructKnownCamera, disposeKnownCameraConstruction} = await import(
    `data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
// This local fixture is the exact fetched source, never refetched during tests.
const sourcePath = process.env.GANDI_CAMERA_SOURCE ?? '';
const source = fs.readFileSync(sourcePath, 'utf8');
assert.equal(crypto.createHash('sha256').update(source).digest('hex'),
    '4468941ce404cb1a4bde6d864bdad2b9d8f53fba3128e21dea8634d78665aa96');

const savedInterval = globalThis.setInterval;
const savedClear = globalThis.clearInterval;
const timers = new Map();
const canceled = [];
let nextTimer = 1;
let baseAction = () => {};
globalThis.setInterval = (callback, ms) => {
    const id = nextTimer++;
    timers.set(id, {callback, ms});
    return id;
};
globalThis.clearInterval = id => { canceled.push(id); timers.delete(id); };
const originalInterval = globalThis.setInterval;
let checked = 0;
const test = (name, fn) => { fn(); checked++; console.log(`PASS ${name}`); };

try {
    const self = {webpackChunkscratch_extensions: []};
    new Function('self', 'Scratch', 'requestAnimationFrame', source)(self, {vm: {}}, () => 0);
    // Dependency shim is deliberately narrow. The camera constructor and all
    // its methods below are the real source; Base's test-owned draw mutation
    // additionally exercises preservation without claiming real Base coverage.
    class Base {
        constructor(runtime) {
            this.runtime = runtime;
            baseAction(runtime, this);
        }
    }
    const modules = {80673: {}, 29122: {}, 30138: {}, 83392: {}, 28250: {Vx() {}, oY: {}},
        14493: {Z: ''}, 49576: {}, 74138: {a: Base}};
    const require = id => { assert(id in modules); return modules[id]; };
    require.n = value => () => value;
    require.r = () => {};
    require.d = (exports, defs) => {
        for (const [key, getter] of Object.entries(defs)) Object.defineProperty(exports, key, {get: getter});
    };
    const exports = {};
    self.webpackChunkscratch_extensions[0][1][52260]({}, exports, require);
    const Camera = exports.default;
    const constructorSource = Function.prototype.toString.call(Camera);
    assert.equal(constructorSource.length, 1030);
    assert.equal(crypto.createHash('sha256').update(constructorSource).digest('hex'),
        '17ae488ca9e936e50bafba6e6d98d223634df97f7357f9e6bd6379aeab7eae8c');
    const runtime = () => Object.assign(new EventEmitter(), {runtimeOptions: {fencing: true}, targets: [],
        renderer: {offscreenTouching: false, draw() { return 'normal draw'; }}});
    const noCameraListeners = r => {
        assert.equal(r.listenerCount('STAGE_SIZE_CHANGED'), 0);
        assert.equal(r.listenerCount('PROJECT_STOP_ALL'), 0);
        assert.equal(r.listenerCount('RUNTIME_OPTIONS_CHANGED'), 0);
    };

    test('real source repeated construction removes owned timer/listeners/options', () => {
        const r = runtime();
        for (let i = 0; i < 4; i++) {
            const beforeOn = r.on;
            const ext = constructKnownCamera(Camera, r);
            assert(ext instanceof Camera);
            assert.equal(r.on, beforeOn);
            assert.equal(Object.hasOwn(r, 'on'), false);
            assert.equal(globalThis.setInterval, originalInterval);
            assert.equal(timers.size, 1);
            assert.equal(r.runtimeOptions.fencing, false);
            assert.equal(r.renderer.offscreenTouching, true);
            assert.equal(r.listenerCount('STAGE_SIZE_CHANGED'), 1);
            assert.equal(r.listenerCount('PROJECT_STOP_ALL'), 1);
            ext.dispose();
            ext.dispose();
            assert.equal(timers.size, 0);
            assert.equal(r.runtimeOptions.fencing, true);
            assert.equal(r.renderer.offscreenTouching, false);
            noCameraListeners(r);
        }
    });

    test('captured late timer and listeners are inert after disposal', () => {
        const r = runtime();
        const ext = constructKnownCamera(Camera, r);
        const delayed = [...timers.values()][0].callback;
        const stage = r.listeners('STAGE_SIZE_CHANGED')[0];
        const stop = r.listeners('PROJECT_STOP_ALL')[0];
        let hooks = 0;
        ext.hackSomeScratchFunctions = () => { hooks++; };
        ext.updateFixedProjection = () => { hooks++; };
        ext.updateCamera = () => { hooks++; };
        ext.__updateCameraBoundariesAndCamera = () => { hooks++; };
        disposeKnownCameraConstruction(ext);
        r.targets.push({});
        delayed(); stage(); stop();
        assert.equal(hooks, 0);
        assert.equal(timers.size, 0);
        noCameraListeners(r);
    });

    test('live constructor timer retains actual callback behavior', () => {
        const r = runtime();
        const ext = constructKnownCamera(Camera, r);
        let hooks = 0;
        ext.hackSomeScratchFunctions = () => { hooks++; };
        r.targets.push({});
        const handle = [...timers.keys()][0];
        [...timers.values()][0].callback();
        assert.equal(hooks, 1);
        assert.equal(timers.size, 0);
        // Emulate a recycled browser timer handle after the camera self-clear.
        timers.set(handle, {callback() {}, ms: 55});
        ext.dispose();
        assert(timers.has(handle));
        globalThis.clearInterval(handle);
    });

    test('another runtime, external timers and listeners remain untouched', () => {
        const a = runtime(), b = runtime();
        const userTimer = globalThis.setInterval(() => {}, 42);
        const external = () => {};
        a.on('STAGE_SIZE_CHANGED', external);
        const ext = constructKnownCamera(Camera, a);
        assert.equal(b.runtimeOptions.fencing, true);
        ext.dispose();
        assert(timers.has(userTimer));
        assert.deepEqual(a.listeners('STAGE_SIZE_CHANGED'), [external]);
        assert.equal(b.listenerCount('PROJECT_STOP_ALL'), 0);
        globalThis.clearInterval(userTimer);
    });

    test('later draw wrapper and option changes are preserved', () => {
        const r = runtime();
        const draw = r.renderer.draw;
        baseAction = runtime => { runtime.renderer.draw = () => 'constructor draw'; };
        const ext = constructKnownCamera(Camera, r);
        const laterDraw = () => 'human draw';
        r.renderer.draw = laterDraw;
        r.runtimeOptions.fencing = 'later fencing';
        r.renderer.offscreenTouching = 'later touching';
        ext.dispose();
        assert.equal(r.renderer.draw, laterDraw);
        assert.equal(r.runtimeOptions.fencing, 'later fencing');
        assert.equal(r.renderer.offscreenTouching, 'later touching');
        assert.notEqual(draw, laterDraw);
        baseAction = () => {};
    });

    test('owned constructor draw restores original but not inherited own shadow', () => {
        const r = runtime();
        const draw = r.renderer.draw;
        baseAction = runtime => { runtime.renderer.draw = () => 'constructor draw'; };
        const ext = constructKnownCamera(Camera, r);
        ext.dispose();
        assert.equal(r.renderer.draw, draw);
        const inherited = {draw};
        r.renderer = Object.assign(Object.create(inherited), {offscreenTouching: false});
        const second = constructKnownCamera(Camera, r);
        assert(Object.hasOwn(r.renderer, 'draw'));
        second.dispose();
        assert.equal(Object.hasOwn(r.renderer, 'draw'), false);
        assert.equal(r.renderer.draw, draw);
        baseAction = () => {};
    });

    test('later draw chain keeps outer owner while disposed inner layer becomes inert', () => {
        const r = runtime();
        let cameraDraws = 0;
        baseAction = runtime => { runtime.renderer.draw = () => { cameraDraws++; return 'camera'; }; };
        const ext = constructKnownCamera(Camera, r);
        assert.equal(r.renderer.draw(), 'camera');
        const inner = r.renderer.draw;
        const outer = r.renderer.draw = () => 'outer:' + inner();
        ext.dispose();
        assert.equal(r.renderer.draw, outer);
        assert.equal(r.renderer.draw(), 'outer:normal draw');
        assert.equal(cameraDraws, 1);
        baseAction = () => {};
    });

    test('later same-value settings event prevents ABA restoration', () => {
        const r = runtime();
        const ext = constructKnownCamera(Camera, r);
        r.emit('RUNTIME_OPTIONS_CHANGED', {fencing: false});
        ext.dispose();
        assert.equal(r.runtimeOptions.fencing, false);
        assert.equal(r.renderer.offscreenTouching, true);
        noCameraListeners(r);
    });

    test('runtime options identity replacement prevents restoration', () => {
        const r = runtime();
        const ext = constructKnownCamera(Camera, r);
        const oldOptions = r.runtimeOptions;
        r.runtimeOptions = {...oldOptions};
        ext.dispose();
        assert.equal(r.runtimeOptions.fencing, false);
        assert.equal(oldOptions.fencing, false);
        assert.equal(r.renderer.offscreenTouching, true);
    });

    test('unknown constructor even spoofed toString has no interception', () => {
        let calls = 0;
        class Unknown { constructor() { calls++; } }
        Unknown.toString = () => constructorSource;
        const r = runtime();
        assert.equal(constructKnownCamera(Unknown, r), undefined);
        assert.equal(calls, 0);
        assert.equal(timers.size, 0);
        noCameraListeners(r);
    });

    test('throwing real constructor restores synchronous API capture and owned effects', () => {
        const r = runtime();
        const beforeOn = r.on;
        const originalOn = r.on;
        r.on = function (event, listener) {
            if (event === 'PROJECT_STOP_ALL') throw new Error('constructor listener failure');
            return originalOn.call(this, event, listener);
        };
        const outerOn = r.on;
        assert.throws(() => constructKnownCamera(Camera, r), /constructor listener failure/);
        assert.equal(r.on, outerOn);
        assert.equal(globalThis.setInterval, originalInterval);
        assert.equal(r.runtimeOptions.fencing, true);
        assert.equal(r.renderer.offscreenTouching, false);
        noCameraListeners(r);
        r.on = beforeOn;
    });

    test('throwing timer registration cleans both constructor listeners', () => {
        const r = runtime();
        const interval = globalThis.setInterval;
        globalThis.setInterval = () => { throw new Error('timer denied'); };
        const throwing = globalThis.setInterval;
        assert.throws(() => constructKnownCamera(Camera, r), /timer denied/);
        assert.equal(globalThis.setInterval, throwing);
        assert.equal(r.runtimeOptions.fencing, true);
        noCameraListeners(r);
        globalThis.setInterval = interval;
    });

    test('later synchronous API wrappers survive finally and capture becomes inert', () => {
        const r = runtime();
        let laterInterval, laterOn;
        baseAction = runtime => {
            const capturedInterval = globalThis.setInterval;
            const capturedOn = runtime.on;
            globalThis.setInterval = laterInterval = (...args) => capturedInterval(...args);
            runtime.on = laterOn = function (...args) { return capturedOn.apply(this, args); };
        };
        const ext = constructKnownCamera(Camera, r);
        assert.equal(globalThis.setInterval, laterInterval);
        assert.equal(r.on, laterOn);
        const userTimer = globalThis.setInterval(() => {}, 123);
        const external = () => {};
        r.on('PROJECT_STOP_ALL', external);
        ext.dispose();
        assert(timers.has(userTimer));
        assert.deepEqual(r.listeners('PROJECT_STOP_ALL'), [external]);
        globalThis.clearInterval(userTimer);
        globalThis.setInterval = originalInterval;
        baseAction = () => {};
    });

    assert.equal(timers.size, 0);
    console.log(JSON.stringify({tests: checked, passed: checked, actualSource: true,
        bundleSha256: '4468941ce404cb1a4bde6d864bdad2b9d8f53fba3128e21dea8634d78665aa96',
        limitations: ['Base dependency shim; constructor is actual upstream source',
            'Non-emitting direct same-value writes cannot be detected', 'Source module RAF predates constructor']}));
} finally {
    globalThis.setInterval = savedInterval;
    globalThis.clearInterval = savedClear;
}
