import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {fileURLToPath} from 'node:url';
import WebSocket from 'ws';
import {createBridge} from '../lib/bridge.mjs';

const bin = fileURLToPath(new URL('../bin/gandi.mjs', import.meta.url));
const invoke = (args, env = {}) => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, ...args], {env: {...process.env, ...env}});
    let out = '';
    let err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('error', reject);
    child.on('close', code => resolve({code, out, err}));
});

/** A fake editor behind a real bridge: records every request (method + args) and answers {ok: true}. */
const withEditor = async work => {
    const home = fs.mkdtempSync(path.join(fileURLToPath(new URL('./', import.meta.url)), '.scenes-'));
    const code = 'c'.repeat(48);
    fs.writeFileSync(path.join(home, 'cli-pairing.json'), JSON.stringify({code}));
    const bridge = createBridge({code, wsPort: 0, httpPort: 0, log: () => {}});
    let editor;
    try {
        await bridge.ready;
        const env = {GANDI_CLI_HOME: home, GANDI_CLI_ENDPOINT: `http://127.0.0.1:${bridge.http.address().port}`};
        editor = new WebSocket(`ws://127.0.0.1:${bridge.wss.address().port}`);
        await once(editor, 'open');
        const paired = once(editor, 'message');
        editor.send(JSON.stringify({type: 'pair', code, generation: 1}));
        await paired;
        const calls = [];
        editor.on('message', raw => {
            const message = JSON.parse(raw);
            if (message.type !== 'request') return;
            calls.push([message.method, message.args]);
            editor.send(JSON.stringify({type: 'response', id: message.id, result: {ok: true}}));
        });
        assert.equal((await invoke(['bind'], env)).code, 0);
        const call = async args => {
            calls.length = 0;
            const result = await invoke(args, env);
            return {result, calls: calls.slice()};
        };
        await work(call);
    } finally {
        editor?.close();
        await bridge.close();
        fs.rmSync(home, {recursive: true, force: true});
    }
};

const sent = async (call, args) => {
    const {result, calls} = await call(args);
    assert.equal(result.code, 0, `${args.join(' ')} -> ${result.err}`);
    const real = calls.filter(([method]) => !['get_overview'].includes(method));
    assert.equal(real.length, 1, `${args.join(' ')} sent ${JSON.stringify(real)}`);
    return real[0];
};
const failure = async (call, args) => {
    const {result, calls} = await call(args);
    assert.notEqual(result.code, 0, `${args.join(' ')} should fail`);
    assert.deepEqual(calls.filter(([method]) => method === 'scene_edit'), [], 'nothing reaches the editor when the arguments are wrong');
    return JSON.parse(result.err.trim().split('\n').at(-1)).error;
};

test('gandi scenes: list and every scene_edit action map flags to arguments', async () => {
    await withEditor(async call => {
        assert.deepEqual(await sent(call, ['scenes']), ['list_scenes', {}]);
        assert.deepEqual(await sent(call, ['scenes', 'list']), ['list_scenes', {}]);
        assert.deepEqual(await sent(call, ['scenes', 'create', '--name', '第二关']), ['scene_edit', {action: 'create', name: '第二关'}]);
        assert.deepEqual(await sent(call, ['scenes', 'create', '--name', 'Copy', '--copy-from', 'Main']),
            ['scene_edit', {action: 'create', name: 'Copy', copyFrom: 'Main'}]);
        assert.deepEqual(await sent(call, ['scenes', 'rename', '--scene', 'Main', '--name', 'Menu']),
            ['scene_edit', {action: 'rename', scene: 'Main', name: 'Menu'}]);
        assert.deepEqual(await sent(call, ['scenes', 'duplicate', '--scene', 'Menu', '--name', 'Menu2']),
            ['scene_edit', {action: 'duplicate', scene: 'Menu', name: 'Menu2'}]);
        assert.deepEqual(await sent(call, ['scenes', 'set-entry', '--scene', 'Menu']), ['scene_edit', {action: 'set_entry', scene: 'Menu'}]);
        assert.deepEqual(await sent(call, ['scenes', 'edit', '--scene', 'Menu']), ['scene_edit', {action: 'edit', scene: 'Menu'}]);
        assert.deepEqual(await sent(call, ['scenes', 'move-sprite', '--sprite', 'Hero', '--scene', 'Menu']),
            ['scene_edit', {action: 'move_sprite', sprite: 'Hero', scene: 'Menu'}]);
        assert.deepEqual(await sent(call, ['scenes', 'copy-sprite', '--sprite', 'Hero', '--scene', 'Menu']),
            ['scene_edit', {action: 'copy_sprite', sprite: 'Hero', scene: 'Menu'}]);
        assert.deepEqual(await sent(call, ['scenes', 'set-variable-scope', '--variable', 'score', '--scope', 'scene', '--scene', 'Menu', '--confirm']),
            ['scene_edit', {action: 'set_variable_scope', variable: 'score', scope: 'scene', scene: 'Menu', confirm: true}]);
        assert.deepEqual(await sent(call, ['scenes', 'set-variable-scope', '--variable', 'score', '--scope', 'local', '--sprite', 'Hero']),
            ['scene_edit', {action: 'set_variable_scope', variable: 'score', scope: 'local', sprite: 'Hero'}]);
    });
});

test('gandi scenes reorder --index takes a whole number from 0 (regression: the pattern lacked a backslash)', async () => {
    await withEditor(async call => {
        for (const index of ['0', '1', '2', '15']) {
            assert.deepEqual(await sent(call, ['scenes', 'reorder', '--scene', 'Main', '--index', index]),
                ['scene_edit', {action: 'reorder', scene: 'Main', index: Number(index)}], `--index ${index}`);
        }
        for (const bad of ['abc', '-1', '1.5', '1e3', '']) {
            const error = await failure(call, ['scenes', 'reorder', '--scene', 'Main', '--index', bad]);
            assert.equal(error.code, 'E_ARGS', `--index ${JSON.stringify(bad)}`);
        }
    });
});

test('gandi scenes delete: confirm only when --confirm is given', async () => {
    await withEditor(async call => {
        assert.deepEqual(await sent(call, ['scenes', 'delete', '--scene', 'Level2']), ['scene_edit', {action: 'delete', scene: 'Level2'}]);
        assert.deepEqual(await sent(call, ['scenes', 'delete', '--scene', 'Level2', '--confirm']),
            ['scene_edit', {action: 'delete', scene: 'Level2', confirm: true}]);
    });
});

test('gandi scenes set-sprite-scenes: * / none / list; unknown actions and conflicting JSON are refused', async () => {
    await withEditor(async call => {
        assert.deepEqual(await sent(call, ['scenes', 'set-sprite-scenes', '--sprite', 'Hud', '--scenes', '*']),
            ['scene_edit', {action: 'set_sprite_scenes', sprite: 'Hud', scenes: '*'}]);
        assert.deepEqual(await sent(call, ['scenes', 'set-sprite-scenes', '--sprite', 'Hud', '--scenes', 'none']),
            ['scene_edit', {action: 'set_sprite_scenes', sprite: 'Hud', scenes: null}]);
        assert.deepEqual(await sent(call, ['scenes', 'set-sprite-scenes', '--sprite', 'Hud', '--scenes', 'A, B']),
            ['scene_edit', {action: 'set_sprite_scenes', sprite: 'Hud', scenes: ['A', 'B']}]);
        assert.equal((await failure(call, ['scenes', 'teleport'])).code, 'E_ARGS');
        assert.equal((await failure(call, ['scenes', 'rename', '--scene', 'A', '--name', 'B', '--json', '{"name":"C"}'])).code, 'E_ARGS');
    });
});

test('gandi scene: runner control actions, parameters and the host-stage confirmation flag', async () => {
    await withEditor(async call => {
        for (const [word, action] of [['start', 'start'], ['stop', 'stop'], ['show', 'show'], ['pause', 'pause'], ['resume', 'resume'],
            ['load', 'load'], ['unload', 'unload'], ['switch', 'switch'], ['restart', 'restart'], ['input', 'set_input']]) {
            assert.deepEqual(await sent(call, ['scene', word, '第二关']), ['scene_runtime', {action, scene: '第二关'}], word);
        }
        assert.deepEqual(await sent(call, ['scene', 'unload-idle']), ['scene_runtime', {action: 'unload_idle'}]);
        assert.deepEqual(await sent(call, ['scene', 'restart']), ['scene_runtime', {action: 'restart'}]);
        assert.deepEqual(await sent(call, ['scene', 'switch', 'Level2', '--params', '{"关卡":3}']),
            ['scene_runtime', {action: 'switch', scene: 'Level2', params: {关卡: 3}}]);
        assert.deepEqual(await sent(call, ['scene', 'start', 'Music', '--foreground']), ['scene_runtime', {action: 'start', scene: 'Music', background: false}]);
        assert.deepEqual(await sent(call, ['scene', 'start', 'Music', '--background']), ['scene_runtime', {action: 'start', scene: 'Music', background: true}]);
        assert.deepEqual(await sent(call, ['scene', 'input', 'Music', '--enabled', 'false']),
            ['scene_runtime', {action: 'set_input', scene: 'Music', enabled: false}]);
        assert.deepEqual(await sent(call, ['scene', 'load', 'Level3', '--runner', 'host-stage', '--confirm-host-stage']),
            ['scene_runtime', {action: 'load', scene: 'Level3', runner: 'host-stage', confirmHostStage: true}]);
    });
});

test('gandi run / state / view: scene options map to the tool arguments', async () => {
    await withEditor(async call => {
        assert.deepEqual(await sent(call, ['run', '--scene', '第二关', '--background', 'HUD, 音乐', '--scenes']),
            ['run', {scene: '第二关', background: ['HUD', '音乐'], scenes: true}]);
        assert.deepEqual(await sent(call, ['run', '--scene', 'Level2', '--runner', 'host-stage', '--confirm-host-stage']),
            ['run', {scene: 'Level2', runner: 'host-stage', confirmHostStage: true}]);
        assert.deepEqual(await sent(call, ['run', '--json', '{"frames":5}', '--scene', 'A']), ['run', {frames: 5, scene: 'A'}]);
        assert.deepEqual(await sent(call, ['state', '--scene', '第二关', '--scenes']), ['read_state', {scene: '第二关', scenes: true}]);
        assert.deepEqual(await sent(call, ['state', '--scene', 'A', '--sprite', 'Hero,Enemy']),
            ['read_state', {scene: 'A', sprites: ['Hero', 'Enemy'], locals: true}]);
        const view = await sent(call, ['view', '--scene', '第二关']);
        assert.equal(view[0], 'view');
        assert.equal(view[1].scene, '第二关');
        assert.equal((await failure(call, ['run', '--scene', 'A', '--json', '{"scene":"B"}'])).code, 'E_ARGS');
    });
});
