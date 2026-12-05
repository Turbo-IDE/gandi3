import assert from 'node:assert/strict';
import {build} from 'esbuild';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createRequire} from 'node:module';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'collab-invite-test-')), 'invite.cjs');

await build({
    entryPoints: [path.join(here, '../client/invite.ts')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile: out,
    logLevel: 'error'
});

const require = createRequire(import.meta.url);
const {
    normalizeCollabUrl,
    isSameOriginUrl,
    isShareablePageOrigin,
    formatInviteShare,
    extractInviteToken,
    extractInviteLinkToken
} = require(out);

// normalizeCollabUrl
assert.equal(normalizeCollabUrl('https://example.com/api/collab/'), 'https://example.com/api/collab');
assert.equal(normalizeCollabUrl('http://127.0.0.1:1234///'), 'http://127.0.0.1:1234');
assert.equal(normalizeCollabUrl('/api/collab/'), '/api/collab');
assert.equal(normalizeCollabUrl('javascript:alert(1)'), '');
assert.equal(normalizeCollabUrl('//evil.com'), '');
assert.equal(normalizeCollabUrl(''), '');

// isSameOriginUrl
assert.equal(isSameOriginUrl('https://example.com/api/collab', 'https://example.com/editor/'), true);
assert.equal(isSameOriginUrl('/api/collab', 'https://example.com/editor/'), true);
assert.equal(isSameOriginUrl('https://example.com/api/collab', 'https://tauri.localhost/index.html'), false);
assert.equal(isSameOriginUrl('https://example.com/api/collab', 'tauri://localhost/index.html'), false);
assert.equal(isSameOriginUrl('http://127.0.0.1:1234', 'http://127.0.0.1:5174/'), false);

// isShareablePageOrigin
assert.equal(isShareablePageOrigin('https://example.com/editor/'), true);
assert.equal(isShareablePageOrigin('https://tauri.localhost/index.html'), false);
assert.equal(isShareablePageOrigin('tauri://localhost/index.html'), false);
assert.equal(isShareablePageOrigin('http://127.0.0.1:5174/'), false);
assert.equal(isShareablePageOrigin('file:///C:/app/index.html'), false);

// formatInviteShare: desktop with inviteBase configured
assert.deepEqual(
    formatInviteShare('abc12345_XYZ', {
        currentHref: 'https://tauri.localhost/index.html',
        inviteBase: 'https://example.com/editor/'
    }),
    {url: 'https://example.com/editor?invite=abc12345_XYZ', code: 'abc12345_XYZ'}
);

// formatInviteShare: desktop without inviteBase -> never emits tauri.localhost URL
assert.deepEqual(
    formatInviteShare('abc12345_XYZ', {
        currentHref: 'https://tauri.localhost/index.html'
    }),
    {url: null, code: 'abc12345_XYZ'}
);

// formatInviteShare: public web page preserves origin and optional ?collab=
assert.deepEqual(
    formatInviteShare('tok99999999', {
        currentHref: 'https://example.com/editor/?foo=1#bar',
        queryCollab: 'https://collab.example.com'
    }),
    {url: 'https://example.com/editor/?invite=tok99999999&collab=https%3A%2F%2Fcollab.example.com', code: 'tok99999999'}
);

// extractInviteToken
assert.equal(extractInviteToken('https://example.com/editor/?invite=Abc_1234-xyz'), 'Abc_1234-xyz');
assert.equal(extractInviteToken('gandi3://invite?token=Abc_1234-xyz'), 'Abc_1234-xyz');
assert.equal(extractInviteToken('  Abc_1234-xyz  '), 'Abc_1234-xyz');
assert.equal(extractInviteToken('邀请链接：https://example.com/editor/?invite=Abc_1234-xyz 快来'), 'Abc_1234-xyz');
assert.equal(extractInviteToken('short'), '');
assert.equal(extractInviteToken('https://example.com/editor/'), '');

// extractInviteLinkToken (strict URL match for clipboard auto-detection)
assert.equal(extractInviteLinkToken('https://example.com/editor/?invite=Abc_1234-xyz'), 'Abc_1234-xyz');
assert.equal(extractInviteLinkToken('gandi3://invite?token=Abc_1234-xyz'), 'Abc_1234-xyz');
assert.equal(extractInviteLinkToken('来一起编辑 https://example.com/editor/?invite=Abc_1234-xyz'), 'Abc_1234-xyz');
assert.equal(extractInviteLinkToken('Abc_1234-xyz'), '');
assert.equal(extractInviteLinkToken('e5ed827a9b1c2d3e4f5a6b7c'), '');
assert.equal(extractInviteLinkToken('https://example.com/editor/?token=Abc_1234-xyz'), '');

console.log('invite compat tests passed');
