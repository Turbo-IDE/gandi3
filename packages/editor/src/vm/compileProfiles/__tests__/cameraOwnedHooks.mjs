import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {parse} from 'acorn';
const {outputFiles} = await build({entryPoints: ['src/vm/compileProfiles/GandiKamera.ts'], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent'});
const {default: profile, installOwnedCameraHooks} = await import(
    'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64'));
const MARK = 'GandiKamera_origFun';
const descriptors = object => Object.getOwnPropertyDescriptors(object);

// Unknown installer is untouched: helper does not broaden the production hash trust gate.
const unknown = {tryHackedFunction() {}, dispose() {}};
const untouched = descriptors(unknown);
profile.onInstance(unknown);
assert.deepEqual(descriptors(unknown), untouched);
assert.equal(profile.blocks.setBoth.sync, true);

// Canonical installer extracted with Acorn from the webpack/Babel class S descriptor.
// Source: the official extension service bundle, chunk static/js/gandi_kamera.a7de2d08.js
// Whole bundle: 56,812 bytes, SHA256 4468941ce404cb1a4bde6d864bdad2b9d8f53fba3128e21dea8634d78665aa96.
// Only this method is retained; no external fixture path, bundle execution, constructor or networking.
// Babel emits {key:"tryHackedFunction",value:function(...) {...}}, not a native MethodDefinition.
const canonicalDescriptor = '{key:"tryHackedFunction",value:function(t,e,a){t["".concat(w,"_origFun")]||(t["".concat(w,"_origFun")]={});var o=t["".concat(w,"_origFun")];if(!o[e]){o[e]=!0;var r=t[e];t[e]=function(){for(var t=arguments.length,e=new Array(t),o=0;o<t;o++)e[o]=arguments[o];return a.call.apply(a,[this,r].concat(e))}}}}';
const descriptorAst = parse(`(${canonicalDescriptor})`, {ecmaVersion: 'latest'}).body[0].expression;
assert.equal(descriptorAst.properties.find(property => property.key.name === 'key').value.value, 'tryHackedFunction');
const installerAst = descriptorAst.properties.find(property => property.key.name === 'value').value;
assert.equal(installerAst.type, 'FunctionExpression');
const installerSource = `(${canonicalDescriptor})`.slice(installerAst.start, installerAst.end);
const makeKnownInstaller = () => Function('w', `"use strict"; return (${installerSource});`)('GandiKamera');
const fnv = source => {
    let hash = 2166136261;
    for (let index = 0; index < source.length; index++) hash = Math.imul(hash ^ source.charCodeAt(index), 16777619) >>> 0;
    return hash.toString(16);
};
const knownInstaller = makeKnownInstaller();
const actualHash = fnv(Function.prototype.toString.call(knownInstaller));
assert.equal(actualHash, '7a17d4a7', 'actual official native function must match the production trust gate');
assert.equal(Object.hasOwn(knownInstaller, 'toString'), false, 'no spoofed toString to enter the trust gate');
assert.equal(knownInstaller.toString(), installerSource, 'exact original minified spelling is preserved');

// Execute the actual installer before using the profile, proving the fixture has real patch behavior.
const officialTarget = {bias: 3, move: function (left, right) {return this.bias + left + right;}};
const officialOriginal = officialTarget.move;
knownInstaller(officialTarget, 'move', function (old, ...args) {
    assert.equal(this, officialTarget); assert.equal(old, officialOriginal);
    return old.apply(this, args) * 2;
});
assert.equal(officialTarget.move(4, 5), 24);
assert.equal(officialTarget[MARK].move, true);
const officialWrapper = officialTarget.move;
knownInstaller(officialTarget, 'move', () => {throw Error('official duplicate hook should not install');});
assert.equal(officialTarget.move, officialWrapper);

// Test the production onInstance path, not merely the exported ownership helper.
const gatedTarget = {bias: 10};
Object.defineProperty(gatedTarget, 'move', {value: officialOriginal, enumerable: false, writable: true, configurable: true});
const gatedBefore = descriptors(gatedTarget);
let gatedDisposeReceiver; let gatedDisposeArgs;
const gatedCamera = {tryHackedFunction: makeKnownInstaller(), dispose(...args) {
    gatedDisposeReceiver = this; gatedDisposeArgs = args;
    return 'official-profile-disposed';
}};
const gatedInstallerBefore = gatedCamera.tryHackedFunction;
const gatedDisposeBefore = gatedCamera.dispose;
profile.onInstance(gatedCamera);
assert.notEqual(gatedCamera.tryHackedFunction, gatedInstallerBefore, 'real known source enters production onInstance gate');
assert.notEqual(gatedCamera.dispose, gatedDisposeBefore, 'production gate adds instance-owned disposal');
gatedCamera.tryHackedFunction(gatedTarget, 'move', function (old, ...args) {
    assert.equal(this, gatedTarget); assert.equal(old, officialOriginal);
    return old.apply(this, args) * 2;
});
assert.equal(gatedTarget.move(2, 3), 30);
assert.equal(gatedCamera.dispose('cleanup'), 'official-profile-disposed');
assert.equal(gatedDisposeReceiver, gatedCamera); assert.deepEqual(gatedDisposeArgs, ['cleanup']);
assert.deepEqual(descriptors(gatedTarget), gatedBefore, 'actual known profile restores original descriptor and marker ownership');
gatedCamera.tryHackedFunction(gatedTarget, 'move', () => 999);
assert.deepEqual(descriptors(gatedTarget), gatedBefore, 'actual known installer replacement is inert after disposal');

// A genuinely modified source is unknown, without forging its .toString().
const changedInstaller = Function('w', `"use strict"; return (${installerSource.replace('o[e]=!0', 'o[e]=true')});`)('GandiKamera');
assert.notEqual(fnv(Function.prototype.toString.call(changedInstaller)), actualHash);
const changedCamera = {tryHackedFunction: changedInstaller, dispose() {return 'unchanged';}};
const changedBefore = descriptors(changedCamera);
profile.onInstance(changedCamera);
assert.deepEqual(descriptors(changedCamera), changedBefore, 'version drift does not broaden trust');

// This ownership helper only owns actual tryHackedFunction-installed properties.
// The official module-global requestAnimationFrame pump and constructor listeners/timers are NOT
// fixed or tested by this small installer fixture; constructor lifecycle integration is separate.

// Hook arguments, receiver and return value are preserved; full own descriptor is restored.
const target = {bias: 3};
const original = function (a, b) {return this.bias + a + b;};
Object.defineProperty(target, 'move', {value: original, configurable: true, writable: true, enumerable: false});
const before = descriptors(target);
let receiver; let disposeArgs; let disposalCalls = 0;
const camera = {dispose(...args) {receiver = this; disposeArgs = args; disposalCalls++; return 'disposed';}};
installOwnedCameraHooks(camera);
let hookArgs;
camera.tryHackedFunction(target, 'move', function (old, ...args) {
    hookArgs = args; assert.equal(this, target); assert.equal(old, original);
    return old.apply(this, args) * 2;
});
assert.equal(target.move(4, 5), 24);
assert.deepEqual(hookArgs, [4, 5]);
const wrapper = target.move;
camera.tryHackedFunction(target, 'move', () => {throw Error('duplicate');});
assert.equal(target.move, wrapper, 'known marker still prevents duplicate hooks');
assert.equal(camera.dispose.call(camera, 7), 'disposed');
assert.equal(receiver, camera); assert.deepEqual(disposeArgs, [7]); assert.equal(disposalCalls, 1);
assert.deepEqual(descriptors(target), before);
camera.tryHackedFunction(target, 'move', () => 0);
assert.deepEqual(descriptors(target), before, 'delayed installer after dispose is inert');

// An inherited method returns to the prototype, not a new own shadow.
const prototype = {move: original};
const inherited = Object.create(prototype); inherited.bias = 10;
const inheritedBefore = descriptors(inherited);
const second = {}; installOwnedCameraHooks(second);
second.tryHackedFunction(inherited, 'move', function (old, value) {return old.call(this, value, 0);});
assert.equal(inherited.move(2), 12);
assert.equal(Object.hasOwn(inherited, 'move'), true);
second.dispose();
assert.deepEqual(descriptors(inherited), inheritedBefore);
assert.equal(inherited.move, prototype.move);

// Existing markers/entry descriptors are not erased. Inherited marker entries are restored as inherited.
const inheritedEntries = {move: false};
const map = Object.create(inheritedEntries);
Object.defineProperty(map, 'other', {value: true, enumerable: false});
const marked = {[MARK]: map, move: original};
const mapBefore = descriptors(map); const markedBefore = descriptors(marked);
const third = {}; installOwnedCameraHooks(third);
third.tryHackedFunction(marked, 'move', (old, ...args) => old(...args));
third.dispose();
assert.deepEqual(descriptors(map), mapBefore);
assert.deepEqual(descriptors(marked), markedBefore);

// Preserve subsequent ownership, including a chained wrapper which still relies on the old hook marker.
const chained = {bias: 3, move: original};
const fourth = {}; installOwnedCameraHooks(fourth);
fourth.tryHackedFunction(chained, 'move', () => 42);
const owned = chained.move; const later = function (...args) {return owned.apply(this, args) + 1;};
chained.move = later;
assert.equal(chained.move(4, 5), 43, 'later chain includes active camera hook before disposal');
fourth.dispose();
assert.equal(chained.move, later);
assert.equal(chained.move(4, 5), 13, 'retained chain forwards original with receiver and args after camera disposal');
assert.equal(chained[MARK].move, true, 'do not remove marker needed by a retained chain');

// Marker map and entry replacements belong to the later writer.
const changed = {move: original}; const fifth = {}; installOwnedCameraHooks(fifth);
fifth.tryHackedFunction(changed, 'move', () => 1);
changed[MARK].move = 'later'; fifth.dispose();
assert.equal(changed.move, original); assert.equal(changed[MARK].move, 'later');
const replacedMap = {move: original}; const sixth = {}; installOwnedCameraHooks(sixth);
sixth.tryHackedFunction(replacedMap, 'move', () => 1);
const laterMap = {move: true, later: true}; replacedMap[MARK] = laterMap;
sixth.dispose(); assert.equal(replacedMap.move, original); assert.equal(replacedMap[MARK], laterMap);

// finally restores owned state even if the original dispose throws or tries to install another hook.
const throwingTarget = {move: original};
const seventh = {dispose() {
    this.tryHackedFunction(throwingTarget, 'newHook', () => 0);
    throw Error('original cleanup failed');
}};
installOwnedCameraHooks(seventh);
seventh.tryHackedFunction(throwingTarget, 'move', () => 1);
assert.throws(() => seventh.dispose(), /original cleanup failed/);
assert.deepEqual(descriptors(throwingTarget), descriptors({move: original}));

// Failed assignment does not leave the install entry set. No arbitrary prototype scanning is performed.
const immutable = {}; Object.defineProperty(immutable, 'move', {value: original});
const eighth = {}; installOwnedCameraHooks(eighth);
assert.throws(() => eighth.tryHackedFunction(immutable, 'move', () => 0), TypeError);
assert.equal(Object.hasOwn(immutable[MARK], 'move'), false);
eighth.dispose(); assert.equal(Object.hasOwn(immutable, MARK), false);
console.log(`Camera ownership: actual official installer native FNV ${actualHash} entered production onInstance; exact patch behavior, descriptors, inherited shadows, receiver/args, disposed retained-chain forwarding, later owners, disposal finally and delayed-install gate passed; unknown hash untouched. Module-global rAF is not covered/fixed by installer ownership.`);
