const test = require('tap').test;
const EventEmitter = require('events');
const SoundBank = require('scratch-audio/src/SoundBank');
const makeTestVM = require('../fixtures/make-test-vm');

/*
 * 声音标签（原版增强，反馈 #602）：给声音打标签，按标签设音量、停止 / 暂停 / 继续。
 *
 * 测试 VM 没有音频引擎，这里给角色换上 scratch-audio 真的 SoundBank，播放器和效果链
 * 是假的：效果链照抄 EffectChain.setEffectsFromTarget 的读法，把最后一次设下的音量记下来，
 * 就能看到「角色音量 × 标签音量」有没有落到效果链上。
 */

class FakePlayer extends EventEmitter {
    constructor (id) {
        super();
        this.id = id;
        this.isPlaying = false;
        this.outputNode = {playbackRate: {value: 1}};
        this.buffer = {duration: 2};
        this.stops = 0;
    }
    play () {
        this.isPlaying = true;
        this.emit('play');
    }
    stop () {
        if (!this.isPlaying) return;
        this.isPlaying = false;
        this.stops++;
        this.emit('stop');
    }
    connect () {}
    setPlaybackRate (value) {
        this.playbackRate = value;
    }
    finished () {
        return new Promise(resolve => this.once('stop', resolve));
    }
}

class FakeChain {
    constructor () {
        this.values = {};
    }
    clone () {
        return new FakeChain();
    }
    addSoundPlayer () {}
    setEffectsFromTarget (target) {
        for (const name of ['pitch', 'pan', 'volume']) {
            if ('soundEffects' in target && name in target.soundEffects) {
                this.values[name] = target.soundEffects[name];
            } else if (name in target) {
                this.values[name] = target[name];
            }
        }
    }
}

const text = value => [1, [10, String(value)]];
const soundMenu = (blocks, parent, name, opcode = 'sound_sounds_menu') => {
    const id = `menu_${Object.keys(blocks).length}`;
    blocks[id] = {opcode, next: null, parent, inputs: {}, fields: {SOUND_MENU: [name, null]}, shadow: true, topLevel: false};
    return [1, id];
};

/**
 * 一个角色，两个声音（音乐、跳），脚本由调用方用 script(blocks) 搭。
 * @param {Function} script 往 blocks 里加积木，返回第一块的 id。
 * @returns {object} project.json。
 */
const project = (script = null) => {
    const blocks = {};
    if (script) {
        const first = script(blocks);
        blocks.flag = {opcode: 'event_whenflagclicked', next: first, parent: null, inputs: {}, fields: {}, shadow: false, topLevel: true, x: 0, y: 0};
        blocks[first].parent = 'flag';
    }
    const costume = {assetId: 'cd21514d0531fdffb22204e0ec5ed84a', name: 'b', md5ext: 'cd21514d0531fdffb22204e0ec5ed84a.svg', dataFormat: 'svg', rotationCenterX: 240, rotationCenterY: 180};
    const sound = (name, extra = {}) => Object.assign({assetId: '83c36d806dc92327b9e7049a565c6bff', name, dataFormat: 'wav', format: '', rate: 48000, sampleCount: 40682, md5ext: '83c36d806dc92327b9e7049a565c6bff.wav'}, extra);
    return {
        targets: [{
            isStage: true, name: 'Stage', variables: {varOut: ['out', '']}, lists: {}, broadcasts: {}, blocks: {}, comments: {},
            currentCostume: 0, costumes: [costume], sounds: [], volume: 100, layerOrder: 0, tempo: 60,
            videoTransparency: 50, videoState: 'on', textToSpeechLanguage: null
        }, {
            isStage: false, name: 'S', variables: {}, lists: {}, broadcasts: {}, blocks, comments: {},
            currentCostume: 0, costumes: [costume], sounds: [sound('音乐', {tags: ['BGM']}), sound('跳')],
            volume: 80, layerOrder: 1, visible: true, x: 0, y: 0, size: 100, direction: 90, draggable: false, rotationStyle: 'all around'
        }],
        monitors: [],
        extensions: [],
        meta: {semver: '3.0.0', vm: '0.2.0', agent: ''}
    };
};

/** 装好作品，给角色换上假的声音库。 */
const load = async (json, compiled) => {
    const vm = makeTestVM();
    vm.setCompilerOptions({enabled: compiled});
    await vm.loadProject(JSON.stringify(json));
    const sprite = vm.runtime.targets.find(target => !target.isStage);
    const bank = new SoundBank(null, new FakeChain());
    sprite.sprite.sounds.forEach((sound, index) => {
        sound.soundId = `snd${index}`;
        bank.addSoundPlayer(new FakePlayer(sound.soundId));
    });
    sprite.sprite.soundBank = bank;
    return {vm, sprite, bank, sound: vm.runtime.ext_scratch3_sound};
};

const step = (vm, n = 6) => {
    for (let i = 0; i < n; i++) vm.runtime._step();
};

test('存档往返：标签存在声音上，没有标签的声音不写这个字段', async t => {
    const {vm} = await load(project(), false);
    const saved = JSON.parse(vm.toJSON()).targets[1].sounds;
    t.same(saved[0].tags, ['BGM']);
    t.notOk('tags' in saved[1]);
    const again = makeTestVM();
    await again.loadProject(JSON.stringify(JSON.parse(vm.toJSON())));
    t.same(again.runtime.targets[1].sprite.sounds[0].tags, ['BGM']);
});

test('读档时丢掉坏的标签', async t => {
    const json = project();
    json.targets[1].sounds[1].tags = ['', 3, '  ', '音效'];
    const vm = makeTestVM();
    await vm.loadProject(JSON.stringify(json));
    t.same(vm.runtime.targets[1].sprite.sounds[1].tags, ['音效']);
});

for (const compiled of [false, true]) {
    const mode = compiled ? '编译' : '解释';

    test(`${mode}：打标签、去标签（不分大小写，不重复）`, async t => {
        const {vm, sprite} = await load(project(blocks => {
            blocks.a = {opcode: 'sound_settag', next: 'b', parent: null, inputs: {TAG: text('音效')}, fields: {ACTION: ['add', null]}, shadow: false, topLevel: false};
            blocks.a.inputs.SOUND_MENU = soundMenu(blocks, 'a', '跳');
            blocks.b = {opcode: 'sound_settag', next: 'c', parent: 'a', inputs: {TAG: text('bgm')}, fields: {ACTION: ['add', null]}, shadow: false, topLevel: false};
            blocks.b.inputs.SOUND_MENU = soundMenu(blocks, 'b', '_all_', 'sound_soundsorall_menu');
            blocks.c = {opcode: 'sound_settag', next: null, parent: 'b', inputs: {TAG: text(' BGM ')}, fields: {ACTION: ['remove', null]}, shadow: false, topLevel: false};
            blocks.c.inputs.SOUND_MENU = soundMenu(blocks, 'c', '音乐');
            return 'a';
        }), compiled);
        vm.greenFlag();
        step(vm);
        const [music, jump] = sprite.sprite.sounds;
        t.notOk('tags' in music, '音乐的 BGM 去掉了，空了就没有这个字段');
        t.same(jump.tags, ['音效', 'bgm'], '「所有声音」也打上了；音乐那时已经有 BGM，没有重复加');
    });

    test(`${mode}：按标签设音量，和角色音量相乘，正在响的声音立刻跟着变`, async t => {
        const {vm, sprite, bank, sound} = await load(project(blocks => {
            blocks.a = {opcode: 'sound_play', next: 'b', parent: null, inputs: {}, fields: {}, shadow: false, topLevel: false};
            blocks.a.inputs.SOUND_MENU = soundMenu(blocks, 'a', '音乐');
            blocks.b = {opcode: 'sound_settagvolume', next: 'c', parent: 'a', inputs: {TAG: text('bgm'), VOLUME: [1, [4, '50']]}, fields: {}, shadow: false, topLevel: false};
            blocks.c = {opcode: 'data_setvariableto', next: null, parent: 'b', fields: {VARIABLE: ['out', 'varOut']}, shadow: false, topLevel: false};
            blocks.d = {opcode: 'sound_tagvolume', next: null, parent: 'c', inputs: {TAG: text('BGM')}, fields: {}, shadow: false, topLevel: false};
            blocks.c.inputs = {VALUE: [3, 'd', [10, '']]};
            return 'a';
        }), compiled);
        vm.greenFlag();
        step(vm);
        t.equal(bank.getSoundEffects('snd0').values.volume, 40, '80 × 50%');
        t.equal(String(vm.runtime.getTargetForStage().variables.varOut.value), '50');
        // 改角色音量：还是乘上去
        sprite.volume = 50;
        sound._syncEffectsForTarget(sprite);
        t.equal(bank.getSoundEffects('snd0').values.volume, 25);
        // 设回 100：等于没有设
        sound._setTagVolume('BGM', 100);
        t.equal(bank.getSoundEffects('snd0').values.volume, 50);
        // 夹在 0–100
        sound._setTagVolume('BGM', -5);
        t.equal(sound._getTagVolume('bgm'), 0);
        sound._changeTagVolume('BGM', 250);
        t.equal(sound._getTagVolume('bgm'), 100);
    });

    test(`${mode}：一个声音有两个标签，两个音量都乘上`, async t => {
        const json = project(blocks => {
            blocks.a = {opcode: 'sound_play', next: 'b', parent: null, inputs: {}, fields: {}, shadow: false, topLevel: false};
            blocks.a.inputs.SOUND_MENU = soundMenu(blocks, 'a', '音乐');
            blocks.b = {opcode: 'sound_settagvolume', next: 'c', parent: 'a', inputs: {TAG: text('BGM'), VOLUME: [1, [4, '50']]}, fields: {}, shadow: false, topLevel: false};
            blocks.c = {opcode: 'sound_changetagvolume', next: null, parent: 'b', inputs: {TAG: text('关卡'), VOLUME: [1, [4, '-50']]}, fields: {}, shadow: false, topLevel: false};
            return 'a';
        });
        json.targets[1].sounds[0].tags = ['BGM', '关卡'];
        const {vm, bank} = await load(json, compiled);
        vm.greenFlag();
        step(vm);
        t.equal(bank.getSoundEffects('snd0').values.volume, 20, '80 × 50% × 50%');
    });

    test(`${mode}：按标签停止、暂停、继续，只动带这个标签的声音`, async t => {
        const {vm, bank, sound} = await load(project(blocks => {
            blocks.a = {opcode: 'sound_play', next: 'b', parent: null, inputs: {}, fields: {}, shadow: false, topLevel: false};
            blocks.a.inputs.SOUND_MENU = soundMenu(blocks, 'a', '音乐');
            blocks.b = {opcode: 'sound_play', next: 'c', parent: 'a', inputs: {}, fields: {}, shadow: false, topLevel: false};
            blocks.b.inputs.SOUND_MENU = soundMenu(blocks, 'b', '跳');
            blocks.c = {opcode: 'sound_tagcontrol', next: null, parent: 'b', inputs: {TAG: text('bgm')}, fields: {ACTION: ['pause', null]}, shadow: false, topLevel: false};
            return 'a';
        }), compiled);
        vm.greenFlag();
        step(vm);
        const music = bank.soundPlayers.snd0;
        const jump = bank.soundPlayers.snd1;
        t.equal(music._gandiPaused, true, '音乐暂停了');
        t.notOk(jump._gandiPaused, '跳没有标签，不动');
        sound._tagControl('BGM', 'resume');
        t.equal(music._gandiPaused, false);
        sound._tagControl('BGM', 'stop');
        t.equal(music.isPlaying, false);
        t.equal(jump.isPlaying, true);
    });
}

test('点绿旗清掉按标签设的音量', async t => {
    const {vm, sound} = await load(project(), false);
    sound._setTagVolume('BGM', 30);
    t.equal(sound._getTagVolume('BGM'), 30);
    vm.greenFlag();
    t.equal(sound._getTagVolume('BGM'), 100);
});

test('编译模式不进兼容层：摘掉解释器的实现照样跑', async t => {
    const json = project(blocks => {
        blocks.a = {opcode: 'sound_settagvolume', next: 'b', parent: null, inputs: {TAG: text('bgm'), VOLUME: [1, [4, '30']]}, fields: {}, shadow: false, topLevel: false};
        blocks.b = {opcode: 'sound_settag', next: null, parent: 'a', inputs: {TAG: text('x')}, fields: {ACTION: ['add', null]}, shadow: false, topLevel: false};
        blocks.b.inputs.SOUND_MENU = soundMenu(blocks, 'b', '跳');
        return 'a';
    });
    const {vm, sprite, sound} = await load(json, true);
    for (const opcode of ['sound_settagvolume', 'sound_settag']) delete vm.runtime._primitives[opcode];
    vm.greenFlag();
    step(vm);
    t.equal(sound._getTagVolume('BGM'), 30);
    t.same(sprite.sprite.sounds[1].tags, ['x']);
});
