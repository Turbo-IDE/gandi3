import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomBytes} from 'node:crypto';
import WebSocket from 'ws';
import {createDeviceHub} from '../lib/device-hub.mjs';

const CODE = randomBytes(24).toString('hex');

const withHub = async fn => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'gandi-desktop-hub-'));
    const hub = createDeviceHub({code: CODE, port: 0, stateDir: dir, log: () => {}});
    await hub.ready;
    try { await fn(hub); }
    finally {
        await hub.close();
        await fs.rm(dir, {recursive: true, force: true});
    }
};

test('wait-editor exposes active waiting request on /info and clears on desktop connect', async () => {
    await withHub(async hub => {
        const info0 = await fetch(`${hub.endpoint}/info`).then(r => r.json());
        assert.equal(info0.ok, true);
        assert.equal(info0.result.waitingForEditor, null);

        // Browser origins cannot set wait-editor or call /desktop/connect.
        const badWait = await fetch(`${hub.endpoint}/service/wait-editor`, {
            method: 'POST',
            headers: {Authorization: `Bearer ${CODE}`, Origin: 'https://evil.example', 'Content-Type': 'application/json'},
            body: JSON.stringify({active: true, requestId: 'req12345678'})
        });
        assert.equal(badWait.status, 401);

        const waitRes = await fetch(`${hub.endpoint}/service/wait-editor`, {
            method: 'POST',
            headers: {Authorization: `Bearer ${CODE}`, 'Content-Type': 'application/json'},
            body: JSON.stringify({active: true, requestId: 'req12345678'})
        }).then(r => r.json());
        assert.equal(waitRes.ok, true);
        assert.equal(waitRes.result.waiting.active, true);
        assert.equal(waitRes.result.waiting.requestId, 'req12345678');

        const info1 = await fetch(`${hub.endpoint}/info`).then(r => r.json());
        assert.equal(info1.result.waitingForEditor.active, true);
        assert.equal(info1.result.waitingForEditor.requestId, 'req12345678');

        // Reject arbitrary remote editorOrigin.
        const badOrigin = await fetch(`${hub.endpoint}/desktop/connect`, {
            method: 'POST',
            headers: {Authorization: `Bearer ${CODE}`, 'Content-Type': 'application/json'},
            body: JSON.stringify({
                editorId: 'a'.repeat(32),
                title: 'Evil',
                editorOrigin: 'https://evil.example'
            })
        });
        assert.equal(badOrigin.status, 403);

        // Connect valid Tauri desktop origin and verify WebSocket bridge accepts that exact Origin.
        const editorId = 'b'.repeat(32);
        const connRes = await fetch(`${hub.endpoint}/desktop/connect`, {
            method: 'POST',
            headers: {Authorization: `Bearer ${CODE}`, 'Content-Type': 'application/json'},
            body: JSON.stringify({
                editorId,
                title: 'Gandi Desktop',
                editorOrigin: 'https://tauri.localhost'
            })
        }).then(r => r.json());
        assert.equal(connRes.ok, true);
        assert.equal(connRes.result.editorId, editorId);
        assert.match(connRes.result.wsEndpoint, /^ws:\/\/127\.0\.0\.1:\d+$/);

        // Waiting flag cleared after connect.
        const info2 = await fetch(`${hub.endpoint}/info`).then(r => r.json());
        assert.equal(info2.result.waitingForEditor, null);

        // WebSocket connects with https://tauri.localhost Origin and pairs.
        const ws = new WebSocket(connRes.result.wsEndpoint, {headers: {Origin: 'https://tauri.localhost'}});
        const paired = await new Promise((resolve, reject) => {
            ws.once('error', reject);
            ws.once('open', () => {
                ws.send(JSON.stringify({type: 'pair', code: connRes.result.pairingToken, generation: 'gen1'}));
            });
            ws.on('message', raw => {
                const msg = JSON.parse(raw.toString('utf8'));
                if (msg.type === 'paired') resolve(msg);
            });
        });
        assert.equal(paired.generation, 'gen1');
        ws.close();
    });
});
