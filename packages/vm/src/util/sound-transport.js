/**
 * 声音的暂停、继续、从第几秒开始播放。
 *
 * scratch-audio 的 SoundPlayer 只会「从头播」和「停」。它装在 node_modules 里，一次
 * npm install 就会把改动冲掉，所以这些能力写在 VM 这一侧，直接操作 SoundPlayer
 * 实例。
 *
 * **暂停是把 source 的播放速率压成 0，不是把它停掉。** 停掉会让 SoundPlayer 发出
 * 'stop'，「播放声音直到播完」等的就是这个事件 —— 暂停一下脚本就往下走了。速率为 0
 * 的 AudioBufferSourceNode 停在原地不前进，'ended' 不会来，等待的脚本继续等；继续
 * 时把速率还回去，从停下的地方接着放，不用自己算播到了哪。
 *
 * 暂停期间音调特效还可能在变（setPlaybackRate），所以给每个用到的播放器套一层：
 * 暂停着的时候只记下新速率，不写到节点上。
 */

/** 播放器上记「暂停着」的字段名。 */
const PAUSED = '_gandiPaused';

/**
 * 给播放器装上「暂停时不把速率写到节点上」的那一层。装过就不再装。
 * @param {SoundPlayer} player 播放器。
 */
const track = function (player) {
    if (player._gandiTracked) return;
    player._gandiTracked = true;
    player[PAUSED] = false;
    const setPlaybackRate = player.setPlaybackRate;
    player.setPlaybackRate = function (value) {
        if (!this[PAUSED]) {
            return setPlaybackRate.call(this, value);
        }
        this.playbackRate = value;
    };
    // 停了（自然播完、被停掉、被新的一次播放顶掉）就不再算暂停着
    player.on('stop', () => {
        player[PAUSED] = false;
    });
    player.on('play', () => {
        player[PAUSED] = false;
    });
};

/**
 * 暂停。没在播或者已经暂停的什么都不做。
 * @param {SoundPlayer} player 播放器。
 */
const pause = function (player) {
    if (!player || !player.isPlaying || player[PAUSED] || !player.outputNode) return;
    track(player);
    player[PAUSED] = true;
    player.outputNode.playbackRate.value = 0;
};

/**
 * 继续。没暂停的什么都不做。
 * @param {SoundPlayer} player 播放器。
 */
const resume = function (player) {
    if (!player || !player[PAUSED]) return;
    player[PAUSED] = false;
    if (player.outputNode) {
        player.outputNode.playbackRate.value = player.playbackRate;
    }
};

/**
 * 在响，并且没有暂停。
 * @param {SoundPlayer} player 播放器。
 * @returns {boolean} 正在出声。
 */
const isAudible = function (player) {
    return !!player && player.isPlaying && !player[PAUSED];
};

/**
 * 从 offset 秒开始播。照着 SoundPlayer.play() 的流程走一遍，只是把 start() 换成
 * start(0, offset)。调用方负责先连好效果链（SoundBank.playSound 做的那几步）。
 * @param {SoundPlayer} player 播放器。
 * @param {number} offset 从第几秒开始，已经夹在 [0, 时长) 里。
 */
const playFrom = function (player, offset) {
    track(player);
    if (player.isPlaying) {
        player.stop();
    }
    if (player.initialized) {
        player._createSource();
    } else {
        player.initialize();
    }
    player.outputNode.start(0, offset);
    player.isPlaying = true;
    const {currentTime, DECAY_DURATION} = player.audioEngine;
    player.startingUntil = currentTime + DECAY_DURATION;
    player.emit('play');
};

module.exports = {
    track,
    pause,
    resume,
    isAudible,
    playFrom
};
