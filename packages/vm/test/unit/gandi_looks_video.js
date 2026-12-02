/**
 * 「原版增强」里视频积木（外观 · 视频）的原语：每个角色给自己开一份播放器（渲染器的
 * createMediaInstance），各放各的；声音接进音频引擎；放完按造型名发帽子。
 * 渲染器和音频引擎用假的，真播放器只能在浏览器里验。
 */
const test = require('tap').test;
const EventEmitter = require('events');
const Looks = require('../../src/blocks/scratch3_looks');

const makeRenderer = () => {
    let nextId = 100;
    const skins = {};
    const renderer = {
        skins,
        destroyed: [],
        controls: [],
        createMediaInstance (baseId) {
            if (!skins[baseId]) return null;
            const id = nextId++;
            skins[id] = {time: 0, duration: 10, playing: true, ended: false, loop: true, rate: 1, base: baseId,
                video: {muted: true}};
            return id;
        },
        mediaSkinElement: id => (skins[id] ? skins[id].video : null),
        mediaSkinControl (id, op, value) {
            renderer.controls.push([id, op, value]);
            const s = skins[id];
            if (!s) return false;
            if (op === 'restart') Object.assign(s, {time: 0, playing: true, ended: false});
            if (op === 'pause') s.playing = false;
            if (op === 'resume') s.playing = true;
            if (op === 'stop') Object.assign(s, {time: 0, playing: false, ended: false});
            if (op === 'seek') s.time = value;
            if (op === 'rate') s.rate = value;
            if (op === 'loop') s.loop = value;
            return true;
        },
        mediaSkinInfo: id => (skins[id] ? Object.assign({}, skins[id], {playing: skins[id].playing && !skins[id].ended}) : null),
        destroySkin (id) {
            renderer.destroyed.push(id);
            delete skins[id];
        }
    };
    return renderer;
};

const makeAudio = () => {
    const gains = [];
    return {
        gains,
        audioContext: {
            createMediaElementSource: () => ({connect () {}, disconnect () {}}),
            createGain: () => {
                const gain = {gain: {value: 0}, connect () {}, disconnect () {}};
                gains.push(gain);
                return gain;
            }
        },
        getInputNode: () => ({})
    };
};

/** 和 RenderedTarget._costumeSkinId 一样：穿着的造型有自己那份就穿自己那份。 */
const makeTarget = (renderer, costumes, current = 0) => {
    const target = {
        renderer,
        drawableID: 1,
        currentCostume: current,
        volume: 100,
        videoInstances: null,
        worn: [],
        state: {},
        getCustomState (key) {
            return this.state[key];
        },
        setCustomState (key, value) {
            this.state[key] = value;
        },
        getCostumes: () => costumes,
        getCostumeIndexByName: name => costumes.findIndex(c => c.name === name),
        _costumeSkinId () {
            const costume = costumes[this.currentCostume];
            const own = costume && this.videoInstances ? this.videoInstances.get(costume) : null;
            return own ? own.skinId : costume && costume.skinId;
        },
        setCostume (index) {
            this.currentCostume = index;
            this.worn.push(this._costumeSkinId());
        }
    };
    return target;
};

const setup = () => {
    const renderer = makeRenderer();
    renderer.skins[7] = {time: 0, duration: 10, playing: true, ended: false, loop: true, rate: 1};
    renderer.skins[8] = {time: 0, duration: 4, playing: true, ended: false, loop: true, rate: 1};
    const costumes = [
        {name: '封面', dataFormat: 'png', skinId: 5},
        {name: '片头', dataFormat: 'mp4', skinId: 7},
        {name: '片尾', dataFormat: 'webm', skinId: 8}
    ];
    const runtime = new EventEmitter();
    runtime.targets = [];
    runtime.renderer = renderer;
    runtime.audioEngine = makeAudio();
    const hats = [];
    runtime.startHats = (opcode, fields, target) => hats.push([opcode, fields.VIDEO, target]);
    const looks = new Looks(runtime);
    const target = makeTarget(renderer, costumes);
    return {renderer, costumes, runtime, hats, looks, target, util: {target}};
};

test('播放某张造型的视频：换成那张、给这个角色开一份、放一遍', t => {
    const {looks, util, target, renderer} = setup();
    looks.playVideo({VIDEO: '片头'}, util);
    t.equal(target.currentCostume, 1);
    const entry = target.videoInstances.get(target.getCostumes()[1]);
    t.ok(entry, '开了自己那份');
    t.not(entry.skinId, 7);
    t.equal(target.worn[target.worn.length - 1], entry.skinId, '穿的是自己那份');
    t.equal(renderer.skins[entry.skinId].loop, false, '放一遍');
    t.equal(renderer.skins[7].loop, true, '共用的那张不动');
    t.equal(renderer.skins[entry.skinId].video.muted, false, '声音接上了');
    looks.loopVideo({VIDEO: 2}, util);
    t.equal(target.currentCostume, 1, '数字是第几张');
    t.equal(renderer.skins[entry.skinId].loop, true);
    t.end();
});

test('不是当前造型：暂停 / 跳转只改那一份，不换造型', t => {
    const {looks, util, target, renderer} = setup();
    looks.seekVideo({VIDEO: '片尾', SECS: '2.5'}, util);
    looks.videoControl({ACTION: 'pause', VIDEO: '片尾'}, util);
    t.equal(target.currentCostume, 0);
    const entry = target.videoInstances.get(target.getCostumes()[2]);
    t.equal(renderer.skins[entry.skinId].time, 2.5);
    t.equal(renderer.skins[entry.skinId].playing, false);
    t.equal(renderer.skins[8].playing, true, '共用的那张照放');
    t.end();
});

test('两个角色各放各的', t => {
    const {looks, target, renderer, costumes} = setup();
    const other = makeTarget(renderer, costumes, 1);
    looks.playVideo({VIDEO: '片头'}, {target});
    looks.playVideo({VIDEO: '片头'}, {target: other});
    looks.videoControl({ACTION: 'pause', VIDEO: '_current_'}, {target});
    const mine = target.videoInstances.get(costumes[1]).skinId;
    const theirs = other.videoInstances.get(costumes[1]).skinId;
    t.not(mine, theirs);
    t.equal(renderer.skins[mine].playing, false);
    t.equal(renderer.skins[theirs].playing, true);
    t.end();
});

test('放完：按造型名和「任意」各发一次帽子，「直到结束」等到了', async t => {
    const {looks, util, target, renderer, runtime, hats} = setup();
    let done = false;
    const waiting = looks.playVideoUntilDone({VIDEO: '片头'}, util).then(() => {
        done = true;
    });
    runtime.emit('BEFORE_EXECUTE');
    t.equal(hats.length, 0);
    const id = target.videoInstances.get(target.getCostumes()[1]).skinId;
    renderer.skins[id].ended = true;
    runtime.emit('BEFORE_EXECUTE');
    runtime.emit('BEFORE_EXECUTE');
    t.same(hats.map(h => [h[0], h[1]]), [['looks_whenvideoends', '片头'], ['looks_whenvideoends', '_any_']],
        '只发一次');
    t.equal(hats[0][2], target);
    await waiting;
    t.ok(done);
    t.end();
});

test('「直到结束」：视频被换下去就不等了', async t => {
    const {looks, util, target, runtime} = setup();
    const waiting = looks.playVideoUntilDone({VIDEO: '片头'}, util);
    target.setCostume(0);
    runtime.emit('BEFORE_EXECUTE');
    await waiting;
    t.pass();
    t.end();
});

test('音量 = 角色音量 × 视频音量', t => {
    const {looks, util, target, runtime} = setup();
    looks.playVideo({VIDEO: '片头'}, util);
    looks.setVideo({VIDEO: '_current_', PROPERTY: 'volume', VALUE: '50'}, util);
    target.volume = 40;
    runtime.emit('BEFORE_EXECUTE');
    t.equal(runtime.audioEngine.gains[0].gain.value, 0.2);
    t.equal(looks.getVideoInfo({VIDEO: '_current_', PROPERTY: 'volume'}, util), 50);
    looks.setVideo({VIDEO: '_current_', PROPERTY: 'speed', VALUE: '150'}, util);
    t.equal(looks.getVideoInfo({VIDEO: '片头', PROPERTY: 'speed'}, util), 150);
    t.end();
});

test('读数：两位小数；换下去的视频不算在放', t => {
    const {looks, util, target, renderer} = setup();
    looks.playVideo({VIDEO: '片头'}, util);
    const id = target.videoInstances.get(target.getCostumes()[1]).skinId;
    renderer.skins[id].time = 3.14159;
    t.equal(looks.getVideoInfo({VIDEO: '片头', PROPERTY: 'time'}, util), 3.14);
    t.equal(looks.getVideoInfo({VIDEO: '片头', PROPERTY: 'duration'}, util), 10);
    t.equal(looks.isVideoPlaying({VIDEO: '片头'}, util), true);
    t.equal(looks.isVideoPlaying({VIDEO: '片尾'}, util), false);
    t.equal(looks.getVideoInfo({VIDEO: '片尾', PROPERTY: 'duration'}, util), 4, '没放过的读共用那张');
    t.notOk(target.videoInstances.has(target.getCostumes()[2]), '读数不开新的');
    t.end();
});

test('克隆体照本体当时的样子抄一份', t => {
    const {looks, util, target, renderer, costumes} = setup();
    looks.playVideo({VIDEO: '片头'}, util);
    const from = target.videoInstances.get(costumes[1]);
    renderer.skins[from.skinId].time = 6;
    looks.videoControl({ACTION: 'pause', VIDEO: '片头'}, util);
    looks.setVideo({VIDEO: '片头', PROPERTY: 'volume', VALUE: 30}, util);
    const clone = makeTarget(renderer, costumes, 1);
    looks._cloneVideos(clone, target);
    const entry = clone.videoInstances.get(costumes[1]);
    t.not(entry.skinId, from.skinId);
    t.equal(renderer.skins[entry.skinId].time, 6);
    t.equal(renderer.skins[entry.skinId].playing, false);
    t.equal(renderer.skins[entry.skinId].loop, false);
    t.equal(entry.volume, 30);
    t.equal(clone.worn[clone.worn.length - 1], entry.skinId);
    t.end();
});

test('停止：收掉自己那几份，穿回共用那张；删掉的角色只收不换', t => {
    const {looks, util, target, renderer, runtime, costumes} = setup();
    looks.playVideo({VIDEO: '片头'}, util);
    const id = target.videoInstances.get(costumes[1]).skinId;
    runtime.emit('PROJECT_STOP_ALL');
    t.equal(target.videoInstances, null);
    t.same(renderer.destroyed, [id]);
    t.equal(target.worn[target.worn.length - 1], 7);
    looks.playVideo({VIDEO: '片头'}, util);
    const worn = target.worn.length;
    runtime.emit('targetWasRemoved', target);
    t.equal(target.videoInstances, null);
    t.equal(target.worn.length, worn);
    t.end();
});

test('不是视频的造型、没有渲染器：什么都不做，读数是 0 / 假', t => {
    const {looks, util, target, runtime} = setup();
    t.doesNotThrow(() => {
        looks.playVideo({VIDEO: '封面'}, util);
        looks.videoControl({ACTION: 'stop', VIDEO: '_current_'}, util);
    });
    t.equal(target.videoInstances, null);
    t.equal(looks.getVideoInfo({VIDEO: '_current_', PROPERTY: 'time'}, util), 0);
    t.equal(looks.isVideoPlaying({VIDEO: '没有这张'}, util), false);
    t.equal(looks.playVideoUntilDone({VIDEO: '封面'}, util), undefined, '不等');
    runtime.renderer = null;
    t.doesNotThrow(() => looks.playVideo({VIDEO: '片头'}, util));
    t.equal(looks.getVideoInfo({VIDEO: '片头', PROPERTY: 'duration'}, util), 0);
    t.end();
});

test('第一版的积木照样能跑，走的也是自己那份', t => {
    const {looks, util, target, renderer, costumes} = setup();
    target.currentCostume = 1;
    looks.videoPause({}, util);
    const entry = target.videoInstances.get(costumes[1]);
    t.equal(renderer.skins[entry.skinId].playing, false);
    t.equal(renderer.skins[7].playing, true);
    t.equal(looks.isLegacyVideoPlaying({}, util), false);
    looks.videoSeek({SECS: '1.234'}, util);
    t.equal(looks.getVideoTime({}, util), 1.23);
    t.end();
});

test('原语表和帽子表', t => {
    const {looks} = setup();
    const prims = looks.getPrimitives();
    for (const op of ['playvideo', 'playvideountildone', 'loopvideo', 'videocontrol', 'seekvideo', 'setvideo',
        'videoinfo', 'videoisplaying', 'videoplay', 'videopause', 'videoresume', 'videoseek', 'videospeed',
        'videoloop', 'videotime', 'videoduration', 'videoplaying', 'whenvideoended']) {
        t.type(prims[`looks_${op}`], 'function', op);
    }
    t.same(looks.getHats().looks_whenvideoends, {restartExistingThreads: false});
    t.same(looks.getHats().looks_whenvideoended, {restartExistingThreads: false, edgeActivated: true});
    t.end();
});
