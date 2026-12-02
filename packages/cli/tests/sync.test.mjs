import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pull, push, shortPaths, refOfLocal, readManifest} from '../lib/sync.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'gandi-sync-'));

/**
 * An in-memory project behind the three tools pull/push use. Paths carry ~ids like the editor's; refs may leave them
 * out. A block page's revision also moves when "shared variables" change (variables.json), like the editor.
 */
const fakeProject = () => {
    let counter = 0;
    let shared = 0;
    const files = new Map();
    const add = (id, filePath, kind, content, extra = {}) => files.set(id, {id, path: filePath, kind, content, writable: true, ...extra});
    add('scene:s', '/主场景~s1/scene.json', 'scene', '{"name":"主场景"}');
    add('sprite:a', '/主场景~s1/Hero~a1/sprite.json', 'sprite', '{"name":"Hero"}');
    add('blocks:a', '/主场景~s1/Hero~a1/main.js', 'blocks', 'when.flagclicked(() => {});\n');
    add('variables:a', '/主场景~s1/Hero~a1/variables.json', 'variables', '{}');
    add('costume:a:1', '/主场景~s1/Hero~a1/造型/idle~c1.png', 'png', Buffer.from('PNGDATA').toString('base64'), {encoding: 'base64'});
    add('pixels:a:1', '/主场景~s1/Hero~a1/造型/idle~c1.pixels.txt', 'pixels', '# 1×1 pixels\npalette:\n  . = transparent\n---\n.\n');
    add('sound:a:2', '/主场景~s1/Hero~a1/声音/jump~d1.wav', 'audio', Buffer.from('RIFFxxxxWAVE').toString('base64'), {encoding: 'base64'});
    add('score:a:2', '/主场景~s1/Hero~a1/声音/jump~d1.score.json', 'score', '{"assetId":"x","score":null}\n');
    add('overview', '/project.md', 'overview', 'summary', {writable: false});
    add('rig:a:physics', '/主场景~s1/Hero~a1/装配/@角色/物理.json', 'rig', JSON.stringify({$fields: {on: 'switch'}, value: {on: true, type: 'character'}}, null, 2));
    add('blocks:b', '/主场景~s1/Hero~a1/move.js', 'blocks', '');
    const revOf = file => hash(file.content + (file.kind === 'blocks' ? `:${shared}` : ''));
    const resolve = ref => files.get(ref) ?? [...files.values()].find(file => file.path === ref ||
        (file.path.split('/').length === ref.split('/').length && file.path.split('/').every((part, i) => {
            const want = ref.split('/')[i];
            return part === want || part.replace(/~[^.~/]+/, '') === want;
        })));
    const writes = [];
    const request = async (method, args) => {
        if (method === 'list_files') return [...files.values()].map(file => ({id: file.id, path: file.path, kind: file.kind,
            rev: revOf(file), writable: file.writable, encoding: file.encoding ?? 'utf8'}));
        if (method === 'read_file') {
            const file = resolve(args.ref);
            if (!file) throw {code: 'E_NOT_FOUND', message: args.ref};
            return {id: file.id, path: file.path, kind: file.kind, rev: revOf(file), encoding: file.encoding ?? 'utf8', content: file.content};
        }
        if (method === 'write_files') {
            const out = [];
            for (const change of args.changes) {
                if (args.dryRun) { out.push({ref: change.ref, path: change.ref, op: 'create'}); continue; }
                writes.push(change);
                let file = change.baseRev === null ? null : resolve(change.ref);
                if (change.baseRev !== null) {
                    if (!file) throw {code: 'E_NOT_FOUND', message: change.ref, path: change.ref};
                    // like the editor: a revision moved only by shared variables is fine when the content is what the caller saw
                    const rebased = change.baseSha256 && file.kind === 'blocks' && hash(file.content) === change.baseSha256;
                    if (revOf(file) !== change.baseRev && !rebased) throw {code: 'E_CONFLICT', message: `changed: ${file.path}`, path: file.path};
                    file.content = change.content;
                } else {
                    if (resolve(change.ref)) throw {code: 'E_CONFLICT', message: `File already exists: ${change.ref}`, path: change.ref};
                    const id = `new:${++counter}`;
                    if (change.ref.endsWith('/sprite.json')) {
                        // a new sprite comes with its own empty main.js, and the costumes given inline
                        const dir = change.ref.slice(0, -'sprite.json'.length).replace(/\/([^/]+)\/$/, `/$1~n${counter}/`);
                        add(id, `${dir}sprite.json`, 'sprite', change.content);
                        add(`blocks:${counter}`, `${dir}main.js`, 'blocks', '');
                        for (const costume of JSON.parse(change.content).costumes ?? [])
                            add(`pixels:${counter}:${costume.name}`, `${dir}造型/${costume.name}~k${counter}.pixels.txt`, 'pixels', costume.pixels);
                    } else add(id, change.ref, change.ref.endsWith('.js') ? 'blocks' : 'code', change.content);
                    file = files.get(id);
                }
                if (file.kind === 'variables') shared++;
                out.push({ref: file.id, path: file.path, op: change.baseRev === null ? 'create' : 'update', rev: revOf(file),
                    sha256: hash(file.encoding === 'base64' ? Buffer.from(file.content, 'base64') : Buffer.from(file.content))});
            }
            return {dryRun: !!args.dryRun, files: out};
        }
        throw new Error(`unexpected ${method}`);
    };
    return {files, request, writes, touch: () => { shared++; }};
};

test('short local paths drop the ~id only where no sibling shares the name, and map back', () => {
    const short = shortPaths(['/S~1/A~2/main.js', '/S~1/A~2/造型/idle~x.png', '/S~1/B~3/main.js', '/S~1/B~4/main.js']);
    assert.equal(short.get('/S~1/A~2/main.js'), 'S/A/main.js');
    assert.equal(short.get('/S~1/A~2/造型/idle~x.png'), 'S/A/造型/idle.png');
    assert.equal(short.get('/S~1/B~3/main.js'), 'S/B~3/main.js', 'two sprites named B keep their ids');
    assert.equal(refOfLocal('S/A/造型/idle.png'), '/S/A/造型/idle.png');
    assert.equal(shortPaths(['/S~1/Goal~jW~GqT/main.js']).get('/S~1/Goal~jW~GqT/main.js'), 'S/Goal/main.js', 'an id may contain ~');
    assert.equal(refOfLocal('S/B%3A1/main.js'), '/S/B:1/main.js', 'characters Windows forbids round-trip');
});

test('pull writes one view per costume and sound, skips read-only summaries, and records revisions', async () => {
    const project = fakeProject();
    const dir = temp();
    try {
        const result = await pull(project.request, dir);
        const listed = fs.readdirSync(path.join(dir, '主场景/Hero/造型')).concat(fs.readdirSync(path.join(dir, '主场景/Hero/声音')));
        assert.deepEqual(listed.sort(), ['idle.pixels.txt', 'jump.wav'], 'pixel art as text; a sound without a score as audio');
        assert.ok(!fs.existsSync(path.join(dir, 'project.md')));
        assert.equal(fs.readFileSync(path.join(dir, '主场景/Hero/声音/jump.wav'), 'latin1'), 'RIFFxxxxWAVE');
        assert.equal(result.files, Object.keys(readManifest(dir).files).length);
        assert.equal(readManifest(dir).files['主场景/Hero/main.js'].id, 'blocks:a');
        // a non-empty folder that pull did not make is refused
        const other = temp();
        fs.writeFileSync(path.join(other, 'notes.txt'), 'mine');
        await assert.rejects(pull(project.request, other), {code: 'E_SYNC_DIR'});
        fs.rmSync(other, {recursive: true, force: true});
    } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('push sends only what changed, creates sprites with their costumes, and fills the sprite\'s own main.js', async () => {
    const project = fakeProject();
    const dir = temp();
    try {
        await pull(project.request, dir);
        fs.writeFileSync(path.join(dir, '主场景/Hero/main.js'), 'when.flagclicked(() => { looks.say("hi"); });\n');
        fs.mkdirSync(path.join(dir, '主场景/Coin/造型'), {recursive: true});
        fs.writeFileSync(path.join(dir, '主场景/Coin/sprite.json'), '{"name":"Coin","x":10}');
        fs.writeFileSync(path.join(dir, '主场景/Coin/造型/spin.pixels.txt'), 'P');
        fs.writeFileSync(path.join(dir, '主场景/Coin/main.js'), 'when.flagclicked(() => {});\n');
        const result = await push(project.request, dir);
        assert.equal(result.pushed, true, JSON.stringify(result));
        assert.deepEqual(result.updated, ['主场景/Hero/main.js']);
        assert.deepEqual([...result.created].sort(), ['主场景/Coin/main.js', '主场景/Coin/sprite.json', '主场景/Coin/造型/spin.pixels.txt']);
        const spriteWrite = project.writes.find(change => change.ref === '/主场景/Coin/sprite.json');
        assert.deepEqual(JSON.parse(spriteWrite.content).costumes, [{name: 'spin', pixels: 'P'}], 'costumes go along with the sprite');
        assert.ok(!project.writes.some(change => change.ref.endsWith('spin.pixels.txt')), 'not created a second time');
        const coinMain = [...project.files.values()].find(file => file.path.endsWith('Coin~n1/main.js'));
        assert.equal(coinMain.content, 'when.flagclicked(() => {});\n', 'the auto-created page was overwritten, not duplicated');
        // nothing changed: nothing written
        const before = project.writes.length;
        const again = await push(project.request, dir);
        assert.equal(again.note, 'nothing to push');
        assert.equal(project.writes.length, before);
    } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('a revision that moved without the content changing is not a conflict; a real edit elsewhere is', async () => {
    const project = fakeProject();
    const dir = temp();
    try {
        await pull(project.request, dir);
        project.touch(); // shared variables changed: every block page's revision moves
        fs.writeFileSync(path.join(dir, '主场景/Hero/main.js'), 'when.flagclicked(() => { motion.movesteps(10); });\n');
        assert.equal((await push(project.request, dir)).pushed, true);
        // someone edits the page in the editor
        project.files.get('blocks:a').content = 'when.flagclicked(() => { looks.hide(); });\n';
        fs.writeFileSync(path.join(dir, '主场景/Hero/main.js'), 'when.flagclicked(() => { looks.show(); });\n');
        const refused = await push(project.request, dir);
        assert.equal(refused.pushed, false);
        assert.equal(refused.conflicts[0].file, '主场景/Hero/main.js');
        assert.equal(project.files.get('blocks:a').content, 'when.flagclicked(() => { looks.hide(); });\n', 'nothing was overwritten');
        const forced = await push(project.request, dir, {force: true});
        assert.equal(forced.pushed, true);
        assert.equal(project.files.get('blocks:a').content, 'when.flagclicked(() => { looks.show(); });\n');
    } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('a pull keeps local edits and updates the rest', async () => {
    const project = fakeProject();
    const dir = temp();
    try {
        await pull(project.request, dir);
        fs.writeFileSync(path.join(dir, '主场景/Hero/main.js'), '// mine\n');
        project.files.get('variables:a').content = '{"score":0}';
        const result = await pull(project.request, dir);
        assert.deepEqual(result.keptLocalChanges, ['主场景/Hero/main.js']);
        assert.equal(fs.readFileSync(path.join(dir, '主场景/Hero/main.js'), 'utf8'), '// mine\n');
        assert.equal(fs.readFileSync(path.join(dir, '主场景/Hero/variables.json'), 'utf8'), '{"score":0}');
    } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('one push that declares variables and writes several pages does not conflict with itself', async () => {
    const project = fakeProject();
    const dir = temp();
    try {
        await pull(project.request, dir);
        fs.writeFileSync(path.join(dir, '主场景/Hero/variables.json'), '{"score":0}');
        fs.writeFileSync(path.join(dir, '主场景/Hero/main.js'), 'when.flagclicked(() => { score = 1; });\n');
        fs.writeFileSync(path.join(dir, '主场景/Hero/move.js'), 'when.flagclicked(() => { score = 2; });\n');
        const result = await push(project.request, dir);
        assert.equal(result.pushed, true, JSON.stringify(result));
        assert.equal(project.files.get('blocks:b').content, 'when.flagclicked(() => { score = 2; });\n');
    } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('a rig file written as its value alone is unchanged when the editor holds the same value', async () => {
    const project = fakeProject();
    const dir = temp();
    try {
        await pull(project.request, dir);
        fs.writeFileSync(path.join(dir, '主场景/Hero/装配/@角色/物理.json'), '{"type":"character","on":true}');
        const before = project.writes.length;
        const result = await push(project.request, dir);
        assert.equal(result.note, 'nothing to push', JSON.stringify(result));
        assert.equal(project.writes.length, before);
    } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});

test('pull never overwrites a local file it did not write (left by a push that stopped half-way)', async () => {
    const project = fakeProject();
    const dir = temp();
    try {
        await pull(project.request, dir);
        const manifest = JSON.parse(fs.readFileSync(path.join(dir, '.gandi/sync.json'), 'utf8'));
        delete manifest.files['主场景/Hero/move.js'];
        fs.writeFileSync(path.join(dir, '.gandi/sync.json'), JSON.stringify(manifest));
        fs.writeFileSync(path.join(dir, '主场景/Hero/move.js'), 'when.flagclicked(() => { motion.movesteps(5); });\n');
        const result = await pull(project.request, dir);
        assert.ok(result.keptLocalChanges.includes('主场景/Hero/move.js'));
        assert.equal(fs.readFileSync(path.join(dir, '主场景/Hero/move.js'), 'utf8'), 'when.flagclicked(() => { motion.movesteps(5); });\n');
    } finally { fs.rmSync(dir, {recursive: true, force: true}); }
});
