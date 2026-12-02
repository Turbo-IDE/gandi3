const test = require('tap').test;
const {
    renameLegacyEngineIds, renameLegacyEngineIdsInTargets, renameLegacyEngineIdsInBlocks,
    renameLegacyEngineId, renameLegacyEngineOpcode
} = require('../../src/serialization/legacy-engine-ids');

const oldProject = () => ({
    targets: [{
        isStage: true,
        blocks: {
            a: {opcode: 'WitCatPhysics_setVelocity', inputs: {WHO: [1, 'b']}},
            b: {opcode: 'WitCatPhysics_menu_who', fields: {who: ['_myself_', null]}},
            c: {opcode: 'WitCatInterpreter_run'},
            d: [12, '变量', 'id']
        },
        extensionStorage: {'WitCatPhysics': {targetRef: 'r'}, 'gandi3.engine': {scene: {}}}
    }],
    scenes: [{id: 's1'}, {id: 's2', targets: [{blocks: {x: {opcode: 'WitCatLighting_setAmbient'}}}]}],
    monitors: [{id: 'WitCatParticles_count', opcode: 'WitCatParticles_count'}, {id: 'v', opcode: 'data_variable'}],
    extensions: ['WitCatPhysics', 'pen', 'WitCatLighting', 'gandiLighting', 'WitCatInterpreter'],
    extensionURLs: {WitCatPhysics: 'https://x/engine/gandi-physics.js', WitCatInterpreter: 'https://y'},
    extensionStorage: {WitCatParticles: {a: 1}},
    gandi: {
        configs: {
            'witCatParticles': {v: 2},
            'witCatParticles/fire': {v: 2, name: '火'},
            'witcatPhysics': {v: 2},
            'witcatParticles': {assets: {}},
            'gandiPhysics': {v: 2, kept: true}
        },
        wildExtensions: {WitCatLighting: {id: 'WitCatLighting', url: 'u'}}
    }
});

test('老作品里的旧 id 全部换成新的，别的白猫扩展不动', t => {
    const json = oldProject();
    t.equal(renameLegacyEngineIds(json), true);
    const stage = json.targets[0];
    t.equal(stage.blocks.a.opcode, 'gandiPhysics_setVelocity');
    t.equal(stage.blocks.b.opcode, 'gandiPhysics_menu_who');
    t.equal(stage.blocks.c.opcode, 'WitCatInterpreter_run');
    t.same(stage.blocks.d, [12, '变量', 'id']);
    t.same(Object.keys(stage.extensionStorage).sort(), ['gandi3.engine', 'gandiPhysics']);
    t.equal(json.scenes[1].targets[0].blocks.x.opcode, 'gandiLighting_setAmbient');
    t.equal(json.monitors[0].id, 'gandiParticles_count');
    t.equal(json.monitors[0].opcode, 'gandiParticles_count');
    t.equal(json.monitors[1].opcode, 'data_variable');
    t.same(json.extensions, ['gandiPhysics', 'pen', 'gandiLighting', 'WitCatInterpreter']);
    t.same(Object.keys(json.extensionURLs).sort(), ['WitCatInterpreter', 'gandiPhysics']);
    t.same(Object.keys(json.extensionStorage), ['gandiParticles']);
    t.same(Object.keys(json.gandi.configs).sort(), ['gandiParticles', 'gandiParticles/fire', 'gandiPhysics', 'witcatParticles']);
    t.equal(json.gandi.configs.gandiPhysics.kept, true, '新旧两个键都在时留新的');
    t.same(json.gandi.wildExtensions, {gandiLighting: {id: 'gandiLighting', url: 'u'}});
    t.equal(renameLegacyEngineIds(json), false, '换过一遍再换什么都不动');
    t.end();
});

test('单个角色、场景的角色表、积木片段', t => {
    const sprite = {name: '角色', blocks: {a: {opcode: 'WitCatParticles_emit'}}, extensions: ['WitCatParticles']};
    renameLegacyEngineIds(sprite);
    t.equal(sprite.blocks.a.opcode, 'gandiParticles_emit');
    t.same(sprite.extensions, ['gandiParticles']);

    const targets = [{blocks: {a: {opcode: 'WitCatLighting_addLight'}}, extensionStorage: {WitCatLighting: {}}}, null];
    t.equal(renameLegacyEngineIdsInTargets(targets), true);
    t.equal(targets[0].blocks.a.opcode, 'gandiLighting_addLight');
    t.same(Object.keys(targets[0].extensionStorage), ['gandiLighting']);

    const wrapped = {blocks: [{opcode: 'WitCatPhysics_jump'}, {opcode: 'motion_movesteps'}], extensionURLs: {WitCatPhysics: 'u'}};
    renameLegacyEngineIdsInBlocks(wrapped);
    t.equal(wrapped.blocks[0].opcode, 'gandiPhysics_jump');
    t.equal(wrapped.blocks[1].opcode, 'motion_movesteps');
    t.same(wrapped.extensionURLs, {gandiPhysics: 'u'});
    const bare = [{opcode: 'WitCatPhysics_jump'}];
    renameLegacyEngineIdsInBlocks(bare);
    t.equal(bare[0].opcode, 'gandiPhysics_jump');

    t.equal(renameLegacyEngineId('WitCatBBcode'), 'WitCatBBcode');
    t.equal(renameLegacyEngineOpcode('WitCatPhysicsX_a'), 'WitCatPhysicsX_a');
    t.equal(renameLegacyEngineIds(null), false);
    t.end();
});
