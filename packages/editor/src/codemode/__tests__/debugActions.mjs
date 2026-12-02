import assert from 'node:assert/strict';
import {build} from 'esbuild';
const {outputFiles} = await build({entryPoints: ['src/codemode/debugActions.ts'], bundle: true, platform: 'node', format: 'esm', write: false});
const {registerCodeDebugActions} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const actions = [];
const calls = [];
let active = true;
const debug = {pausedAt: null, pauseAll: () => calls.push('pause'), resume: () => calls.push('resume'), step: mode => calls.push(mode)};
registerCodeDebugActions({addAction: action => {actions.push(action); return {dispose() {}};}},
    {KeyCode: {F8: 8, F9: 9, F10: 10}, KeyMod: {Shift: 1024}}, () => debug, () => active,
    {toggle: 'toggle', into: 'into', over: 'over', out: 'out'});
assert.equal(actions.length, 4);
actions[0].run();
actions[1].run();
assert.deepEqual(calls, ['pause']);
debug.pausedAt = {blockId: 'a'};
for (const action of actions) action.run();
assert.deepEqual(calls, ['pause', 'resume', 'into', 'over', 'out']);
active = false;
for (const action of actions) action.run();
assert.equal(calls.length, 5);
assert.deepEqual(actions[3].keybindings, [1033]);
console.log('debugActions: pause/resume, stepping, hidden-view guards and Shift+F9 passed');
