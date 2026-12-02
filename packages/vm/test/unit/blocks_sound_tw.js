const test = require('tap').test;

const Runtime = require('../../src/engine/runtime');
const Target = require('../../src/engine/target');
const Sprite = require('../../src/sprites/sprite');
const Scratch3SoundBlocks = require('../../src/blocks/scratch3_sound');

test('音效范围', t => {
    const rt = new Runtime();
    const target = new Target(rt);
    const sprite = new Sprite();
    target.sprite = sprite;
    const sound = new Scratch3SoundBlocks(rt);

    // 原版把音高卡在 ±360，这条限制已经去掉
    sound.setEffect({
        EFFECT: 'pitch',
        VALUE: 720
    }, {
        target
    });
    t.equal(sound._getSoundState(target).effects.pitch, 720);

    // 放宽之后仍然有个上限，不是无限
    sound.setEffect({
        EFFECT: 'pitch',
        VALUE: 1e9
    }, {
        target
    });
    t.equal(sound._getSoundState(target).effects.pitch,
        Scratch3SoundBlocks.LARGER_EFFECT_RANGE.pitch.max);

    t.end();
});
