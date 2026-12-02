import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {acquireStartupLock, reclaimDeadStartupLock, startupLockPath} from '../lib/config.mjs';

test('a startup lock left by a process that no longer exists is reclaimed; a live one is not', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'gandi-lock-'));
    const saved = process.env.GANDI_CLI_HOME;
    process.env.GANDI_CLI_HOME = home;
    try {
        // a crashed hub (the case that made gandi start time out forever)
        fs.writeFileSync(startupLockPath(), JSON.stringify({pid: 2 ** 22 + 12345}));
        const release = acquireStartupLock();
        assert.equal(JSON.parse(fs.readFileSync(startupLockPath(), 'utf8')).pid, process.pid);
        // held by a live process (this one): refused, with the holder named
        assert.throws(() => acquireStartupLock(), error => error.code === 'E_BUSY' && error.message.includes(String(process.pid)));
        assert.equal(reclaimDeadStartupLock(), false);
        // a live pid but nothing listens on the hub port and the lock is old: a reused pid, reclaimed
        const old = Date.now() / 1000 - 60;
        fs.utimesSync(startupLockPath(), old, old);
        assert.equal(reclaimDeadStartupLock({hubDown: true}), true);
        assert.equal(fs.existsSync(startupLockPath()), false);
        release();
    } finally {
        if (saved === undefined) delete process.env.GANDI_CLI_HOME; else process.env.GANDI_CLI_HOME = saved;
        fs.rmSync(home, {recursive: true, force: true});
    }
});
