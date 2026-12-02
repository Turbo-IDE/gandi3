const test = require('tap').test;
const Sound = require('../../src/blocks/scratch3_sound');

/* 一个够用的假声音库：真的 SoundBank 按 soundId 存唯一一个播放器，这里照搬这个形状。 */
const fakePlayer = id => {
    const player = {
        id,
        isPlaying: true,
        stopped: false,
        disposed: false,
        _resolve: null,
        take () {
            const taken = fakePlayer(id + '-taken');
            taken.isPlaying = true;
            this.isPlaying = false;
            return taken;
        },
        stop () {
            this.stopped = true;
            this.isPlaying = false;
            if (this._resolve) {
                this._resolve();
            }
        },
        dispose () {
            this.disposed = true;
        },
        finished () {
            return new Promise(resolve => {
                this._resolve = resolve;
            });
        }
    };
    return player;
};

const fakeBank = (soundId, target) => ({
    soundPlayers: {[soundId]: fakePlayer(soundId)},
    playerTargets: new Map([[soundId, target]])
});

const make = () => new Sound({targets: [], on: () => {}});

test('同一个声音换个角色播，原来那份被摘出来接着响', t => {
    const a = {id: 'a'};
    const b = {id: 'b'};
    const blocks = make();
    const bank = fakeBank('snd', a);
    const before = bank.soundPlayers.snd;

    blocks._detachOverlapping(bank, b, 'snd');

    t.equal(before.isPlaying, false, '库里那个播放器让出来了，等下给 b 用');
    t.equal(before.stopped, false, '不是被掐掉的');
    t.equal(blocks._countDetached(), 1, '摘出来一个声部');
    const [taken] = blocks._detachedPlayers.get(a);
    t.equal(taken.isPlaying, true, '摘出来那份还在响');
    t.end();
});

test('同一个角色再播一次仍然是从头开始', t => {
    const a = {id: 'a'};
    const blocks = make();
    const bank = fakeBank('snd', a);

    blocks._detachOverlapping(bank, a, 'snd');

    t.equal(blocks._countDetached(), 0, '不摘 —— 重复执行里播同一个声音不会堆出几十个声部');
    t.equal(bank.soundPlayers.snd.isPlaying, true);
    t.end();
});

test('没在响的声音不用摘', t => {
    const a = {id: 'a'};
    const b = {id: 'b'};
    const blocks = make();
    const bank = fakeBank('snd', a);
    bank.soundPlayers.snd.isPlaying = false;

    blocks._detachOverlapping(bank, b, 'snd');

    t.equal(blocks._countDetached(), 0);
    t.end();
});

test('声部数到顶之后先停最早的', async t => {
    const blocks = make();
    const max = Sound.MAX_DETACHED_PLAYERS;
    const owners = [];
    let oldest = null;
    for (let i = 0; i <= max; i++) {
        const owner = {id: 'owner' + i};
        owners.push(owner);
        blocks._detachOverlapping(fakeBank('snd', owner), {id: 'next' + i}, 'snd');
        if (i === 0) {
            [oldest] = blocks._detachedPlayers.get(owner);
        }
    }
    t.equal(oldest.stopped, true, '最早那个被停掉了');
    // 清出名单是在 finished() 的回调里做的，等一拍再看
    await Promise.resolve();
    t.equal(blocks._detachedPlayers.has(owners[0]), false, '也从名单里清掉了');
    t.equal(oldest.disposed, true, '音频节点释放了');
    t.ok(blocks._countDetached() <= max, '总数压在上限内：' + blocks._countDetached());
});

test('停止全部会把摘出来的声部一起停掉', t => {
    const a = {id: 'a'};
    const blocks = make();
    const bank = fakeBank('snd', a);
    blocks._detachOverlapping(bank, {id: 'b'}, 'snd');
    const [taken] = blocks._detachedPlayers.get(a);

    blocks.stopAllSounds();

    t.equal(taken.stopped, true, '摘出来那份也停了，不然按停止按钮还在响');
    t.end();
});

test('停某个角色的声音，只停它自己摘出来的那些', t => {
    const a = {id: 'a', sprite: {}};
    const c = {id: 'c', sprite: {}};
    const blocks = make();
    blocks._detachOverlapping(fakeBank('snd', a), {id: 'b'}, 'snd');
    blocks._detachOverlapping(fakeBank('other', c), {id: 'd'}, 'other');
    const [fromA] = blocks._detachedPlayers.get(a);
    const [fromC] = blocks._detachedPlayers.get(c);

    blocks._stopAllSoundsForTarget(a);

    t.equal(fromA.stopped, true);
    t.equal(fromC.stopped, false, '别的角色的声部不受影响');
    t.end();
});
