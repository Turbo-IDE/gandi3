// 离线改动被盖掉的检测（src/collab/offline.ts）。node src/collab/__tests__/offline.test.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'collab-offline-')), 'offline.cjs');
await build({entryPoints: [path.join(here, '../offline.ts')], bundle: true, platform: 'node', format: 'cjs', outfile: out,
    external: ['yjs'], nodePaths: [path.join(here, '../../../node_modules')], logLevel: 'error'});
// 打出来的包在临时目录里，从那里找不到 yjs：让它和测试用同一份（instanceof 要对得上）
process.env.NODE_PATH = path.join(here, '../../../node_modules');
createRequire(import.meta.url)('node:module').Module._initPaths();
const require = createRequire(path.join(here, '../../../package.json'));
const Y = require('yjs');
const {offlineEdits, whereLost} = createRequire(pathToFileURL(out))(out);
const LOCAL = 'local';

const twoDocs = (clientA, clientB) => {
    const a = new Y.Doc();
    a.clientID = clientA;
    const t = a.getMap('targets');
    const sprite = new Y.Map();
    t.set('s1', sprite);
    sprite.set('props', {name: 'Cat', x: 0});
    sprite.set('blocks', new Y.Map());
    const b = new Y.Doc();
    b.clientID = clientB;
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
    return {a, b};
};
const merge = (a, b) => {
    const ua = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
    const ub = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
    Y.applyUpdate(b, ua, 'net');
    Y.applyUpdate(a, ub, 'net');
};
let failed = 0;
const test = (name, fn) => {
    try {
        fn();
        console.log(`ok   ${name}`);
    } catch (e) {
        failed++;
        console.log(`FAIL ${name}\n     ${e.stack}`);
    }
};

test('an offline edit the other side overwrote is reported', () => {
    // Yjs 里同一个键并发写，client id 大的那边留下：这里 B 赢
    const {a, b} = twoDocs(1, 2);
    const watch = offlineEdits(a, [LOCAL]);
    watch.start();
    a.transact(() => a.getMap('targets').get('s1').set('props', {name: 'Cat', x: 10}), LOCAL);
    a.transact(() => a.getMap('targets').get('s1').get('blocks').set('k', {op: 'mine'}), LOCAL);
    b.getMap('targets').get('s1').set('props', {name: 'Cat', x: 99});
    merge(a, b);
    const lost = watch.check();
    assert.deepEqual(lost, [{path: ['targets', 's1'], key: 'props'}]);
    assert.deepEqual(whereLost(a, lost, {project: 'P', scenes: 'S', library: 'L', files: 'F'}), ['Cat']);
    assert.equal(watch.recording, false);
});

test('an offline edit that won the merge is not reported', () => {
    const {a, b} = twoDocs(2, 1);
    const watch = offlineEdits(a, [LOCAL]);
    watch.start();
    a.transact(() => a.getMap('targets').get('s1').set('props', {name: 'Cat', x: 10}), LOCAL);
    b.getMap('targets').get('s1').set('props', {name: 'Cat', x: 99});
    merge(a, b);
    assert.deepEqual(watch.check(), []);
});

test('remote changes and edits made while online are not counted', () => {
    const {a, b} = twoDocs(1, 2);
    const watch = offlineEdits(a, [LOCAL]);
    a.transact(() => a.getMap('targets').get('s1').set('props', {name: 'Cat', x: 5}), LOCAL);
    watch.start();
    b.getMap('targets').get('s1').set('props', {name: 'Cat', x: 99});
    merge(a, b);
    assert.deepEqual(watch.check(), []);
});

test('a key deleted offline but kept by the other side is reported; comments are ignored', () => {
    const {a, b} = twoDocs(1, 2);
    a.getMap('targets').get('s1').get('blocks').set('k', {op: 'x'});
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)));
    const watch = offlineEdits(a, [LOCAL]);
    watch.start();
    a.transact(() => {
        a.getMap('targets').get('s1').get('blocks').delete('k');
        a.getMap('comments').set('t1', {author: 'a'});
    }, LOCAL);
    b.getMap('targets').get('s1').get('blocks').set('k', {op: 'theirs'});
    b.getMap('comments').set('t1', {author: 'b'});
    merge(a, b);
    assert.deepEqual(watch.check(), [{path: ['targets', 's1', 'blocks'], key: 'k'}]);
});

console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
