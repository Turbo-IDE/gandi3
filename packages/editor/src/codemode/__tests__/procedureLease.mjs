// node src/codemode/__tests__/procedureLease.mjs
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
const here = path.dirname(fileURLToPath(import.meta.url));
const host = {targets: []};
globalThis.__procedureLease = host;
const {outputFiles} = await build({entryPoints: [path.resolve(here, '../procedureLease.ts')], bundle: true,
    platform: 'node', format: 'esm', write: false, logLevel: 'silent', plugins: [{name: 'memory-host', setup(builder) {
        builder.onResolve({filter: /^@\//}, args => {
            if (args.path === '@/i18n' || args.path === '@/vm/engine') return {path: args.path, namespace: 'mock'};
            return {path: path.resolve(here, '../../', `${args.path.slice(2)}.ts`)};
        });
        builder.onLoad({filter: /.*/, namespace: 'mock'}, args => ({loader: 'js', contents: args.path === '@/i18n' ?
            'export const t = (s, args) => args ? s.replace("{name}", args.name) : s;' :
            'export const targetById = id => globalThis.__procedureLease.targets.find(t => t.id === id);'}));
        // Re-export REAL surfaces/procLock from the same bundle to test the actual shared ownership slot.
        builder.onLoad({filter: /procedureLease\.ts$/}, async args => {
            const {readFile} = await import('node:fs/promises');
            return {loader: 'ts', contents: await readFile(args.path, 'utf8') +
                '\nexport * from "@/collab/surfaces"; export {procKey} from "@/collab/procLock";'};
        });
    }}]});
const {acquireCodeProcedureLease: acquire, currentProcEdit, reportProcEdit, setCollabActive, setLivePeers,
    procKey, onLocalProcEdit} = await import(`data:text/javascript;base64,${Buffer.from(outputFiles[0].contents).toString('base64')}`);
const clone = value => JSON.parse(JSON.stringify(value));
const block = (id, opcode, parent = null) => ({id, opcode, parent, next: null, fields: {}, inputs: {}});
const definition = (code = 'jump %n', global = false, suffix = '') => ({
    [`root${suffix}`]: {...block(`root${suffix}`, 'procedures_definition'), topLevel: true, next: `body${suffix}`,
        inputs: {custom_block: {block: `proto${suffix}`, shadow: `proto${suffix}`}}},
    [`proto${suffix}`]: {...block(`proto${suffix}`, 'procedures_prototype', `root${suffix}`),
        mutation: {proccode: code, argumentids: '["arg"]', warp: 'false', isglobal: global ? 'true' : 'false', targetid: '["ignored"]'}},
    [`body${suffix}`]: {...block(`body${suffix}`, 'motion_movesteps', `root${suffix}`), fields: {STEPS: {value: 1}}}
});
const reset = () => {
    setCollabActive(true); reportProcEdit(null); setLivePeers([]);
    host.targets = [{id: 'sprite', codeFiles: {files: [{id: 'page'}], assign: {root: 'page'}},
        blocks: {_blocks: definition(), _scripts: ['root']}}];
};
const acquireBlocks = (blocks, topId = 'root', extra = {}) => acquire('sprite', 'page', [{topId, compiled: {blocks}, ...extra}]);
try {
    reset(); const snapshot = JSON.stringify(host.targets); const next = definition(); next.body.fields.STEPS.value = 9;
    let publications = 0; const off = onLocalProcEdit(() => publications++);
    let lease = acquireBlocks(next); assert.equal(lease.ok, true); lease.release();
    assert.equal(publications, 0, 'Body-only never publishes awareness');
    assert.equal(JSON.stringify(host.targets), snapshot, 'Preparation never changes shared VM/page state');
    for (const mutate of [
        b => b.proto.mutation.colour = '#123456', b => b.proto.mutation.warp = false,
        b => b.proto.fields.X = {value: 'x'}, b => b.proto.inputs.arg = {block: 'arg'},
        b => b.root.fields.X = {value: 'x'}, b => b.root.mutation = {future: true}
    ]) {
        const changed = definition(); mutate(changed); lease = acquireBlocks(changed);
        assert.equal(lease.ok, true); assert.equal(currentProcEdit().key, procKey('sprite', 'jump %n'));
        lease.release(); lease.release(); assert.equal(currentProcEdit(), null, 'Safe idempotent release');
    }
    reset(); lease = acquireBlocks(definition('new %n'), null); assert.equal(lease.ok, true);
    const foreign = {key: currentProcEdit().key, at: currentProcEdit().at + 1}; reportProcEdit(foreign);
    lease.release(); assert.strictEqual(currentProcEdit(), foreign, 'Replacement lease belongs to another surface');
    for (const key of ['sprite\0jump %n', 'other\0unrelated']) {
        reset(); const owner = {key, at: 1}; reportProcEdit(owner);
        const changed = definition(); changed.proto.mutation.colour = 'red';
        assert.equal(acquireBlocks(changed).ok, false); assert.strictEqual(currentProcEdit(), owner);
    }
    reset(); setLivePeers([{clientId: 2, name: 'Remote', procEdit: {key: 'sprite\0new %n', at: 1}}]);
    lease = acquireBlocks(definition('new %n'), null); assert.equal(lease.ok, false); assert.match(lease.error, /Remote/);
    assert.equal(currentProcEdit(), null);
    reset(); lease = acquireBlocks({...definition('one', false, '1'), ...definition('two', false, '2')}, null);
    assert.equal(lease.ok, false); assert.equal(currentProcEdit(), null, 'Multikey fails before any claim');
    reset(); lease = acquireBlocks(definition('renamed')); assert.equal(lease.ok, false, 'Rename needs old and new key: fail closed');
    reset(); lease = acquireBlocks(definition('global', true), null); assert.equal(lease.ok, true);
    assert.equal(currentProcEdit().key, 'sprite\0global', 'Global uses owner target, not targetid'); lease.release();
    reset(); lease = acquire('sprite', 'page', [{topId: 'ignored', topIds: ['root'], compiled: {blocks: definition()}}]);
    assert.equal(lease.ok, true); assert.equal(currentProcEdit(), null, 'topIds overrides topId'); lease.release();
    reset(); lease = acquireBlocks({}); assert.equal(lease.ok, true); assert.equal(currentProcEdit().key, 'sprite\0jump %n');
    lease.release(); // applyDelta will still refuse this deletion; lease does not grant migration permission.
    reset(); let collision = null;
    const stopCollision = onLocalProcEdit(() => {
        const current = currentProcEdit();
        if (current && !collision) {collision = {key: current.key, at: current.at + 1}; reportProcEdit(collision);}
    });
    lease = acquireBlocks(definition('collision'), null); assert.equal(lease.ok, false);
    assert.strictEqual(currentProcEdit(), collision, 'Reentrant same-key acquisition does not steal or release ownership');
    stopCollision();
    reset(); setCollabActive(false); const offlineOwner = {key: 'foreign', at: 1}; reportProcEdit(offlineOwner);
    lease = acquire('missing', 'missing', [{compiled: {blocks: {...definition('one'), ...definition('two', false, '2')}}}]);
    assert.equal(lease.ok, true); lease.release(); assert.strictEqual(currentProcEdit(), offlineOwner, 'Missing collab always no-op');
    off(); console.log('procedureLease: body-only, exact metadata, ownership, remote refusal, multikey, globals and offline passed');
} finally {reportProcEdit(null); setLivePeers([]); setCollabActive(false); delete globalThis.__procedureLease;}
