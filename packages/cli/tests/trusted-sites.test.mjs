import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {trustedWebsiteOrigin} from '../lib/website-auth.mjs';
import {TRUSTED_SITES} from '../lib/trusted-sites.mjs';

test('the project site may ask for authorization; look-alikes may not', () => {
    assert.ok(TRUSTED_SITES.includes('https://gandi.kuke.ink'));
    assert.equal(trustedWebsiteOrigin('https://gandi.kuke.ink'), true);
    for (const origin of ['http://gandi.kuke.ink', 'https://gandi.kuke.ink.evil.com', 'https://gandi.kuke.ink/',
        'https://evil.kuke.ink', 'https://example.com']) {
        assert.equal(trustedWebsiteOrigin(origin), false, origin);
    }
    assert.equal(trustedWebsiteOrigin('http://127.0.0.1:5173'), true);
});

test('GANDI_CLI_TRUSTED_SITES adds exact https origins and ignores anything else', () => {
    const probe = `import('./lib/trusted-sites.mjs').then(m => console.log(JSON.stringify(m.TRUSTED_SITES)))`;
    const run = value => JSON.parse(spawnSync(process.execPath, ['--input-type=module', '-e', probe], {
        cwd: new URL('..', import.meta.url), env: {...process.env, GANDI_CLI_TRUSTED_SITES: value}, encoding: 'utf8'
    }).stdout);
    assert.deepEqual(run('https://editor.example.com'), ['https://gandi.kuke.ink', 'https://editor.example.com']);
    assert.deepEqual(run('http://plain.example.com, https://a.example.com/path, https://u:p@b.example.com, nonsense'),
        ['https://gandi.kuke.ink']);
});
