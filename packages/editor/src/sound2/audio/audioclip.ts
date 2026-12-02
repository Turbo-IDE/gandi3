/*
 * 音频片段的排程：把 `Region.audio` 在正确的时刻放出来。
 *
 * 实时走带和离线渲染**共用这一个函数**。两处各写一遍的话，一定有一处忘了淡入
 * 淡出或者速率，而症状是"导出的和听到的不一样" —— 这个代码库里最难查的一类
 * bug（ARRANGE-SPEC 铁律 2）。
 *
 * ## 时间怎么算
 *
 * 片段的 `at` 和 `length` 是**拍**，而音频是秒。变速点让这两者不是简单相乘，
 * 所以起点和终点各换算一次，中间那段的秒数由调用方给的 `timeOf` 决定。
 * 换句话说：**片段跟着拍号和速度走，音频本身不做变速** —— 曲子改了 BPM，
 * 一段人声不会跟着变调，它只是从别的时刻开始放。这也是所有编曲软件在
 * 「不开时间拉伸」时的行为。
 */

import type {Beats, Region, Seconds, Unit} from '../model/types';
import {audioBufferOf} from './graph';
import {stretchedBuffer} from './stretch';

/** 淡入淡出至少这么长，防止零长度的斜坡在某些浏览器上被当成"立刻跳变"而爆音。 */
const MIN_FADE: Seconds = 0.002;

export interface AudioClipVoice {
    /** 停掉它（带一小段淡出，不然是"咔"）。 */
    stop(at: Seconds): void;
    /** 自然结束的时刻。 */
    readonly endsAt: Seconds;
}

/**
 * 把一个音频片段排到 `destination` 上。
 *
 * @param region   片段，必须带 `audio`
 * @param when     它开始的那一刻（destination 所在上下文的时间轴）
 * @param seconds  这个片段占多少秒（由片段长度和速度算出来）
 * @returns 排上了返回一个句柄；音频找不到、或者时长为零，返回 null
 */
export const playAudioRegion = (
    region: Region, when: Seconds, seconds: Seconds, destination: AudioNode,
    /**
     * 从这个片段的**第几秒**开始放，而不是从头。
     *
     * 从曲子中间起播时用：播放头落在一段三分钟的音频中间，那一段必须从对应
     * 的位置接上，而不是"起点在过去所以整段不放"。不给就是 0。
     */
    into: Seconds = 0
): AudioClipVoice | null => {
    const spec = region.audio;
    if (!spec || seconds <= 0) {
        return null;
    }
    const raw = audioBufferOf(spec.soundId);
    if (!raw) {
        return null;
    }
    const ac = destination.context;
    const want = Math.max(0.01, Math.min(16, spec.rate ?? 1));
    /*
     * 变速不变调：先离线把音频拉伸好，再**按原速放**。
     *
     * 拉伸和播放速率是两条互斥的路 —— 拉完再改速率等于变速两次。所以拿到拉伸
     * 结果之后 `rate` 就回到 1；拿不到（比例≈1、或者这一档不需要拉）就走原来
     * 那条改采样率的路。
     */
    const stretched = spec.keepPitch
        ? stretchedBuffer(spec.soundId, raw, want, ac)
        : null;
    const buffer = stretched ?? raw;
    const rate = stretched ? 1 : want;
    /*
     * 从音频的哪一秒开始读。
     *
     * `spec.offset` 是片段自己裁掉的开头；`into` 是"播放头已经走进这个片段
     * 多少秒"。速率不是 1 时，走进去 2 秒对应的音频要多读 `2 × rate` 秒。
     */
    const offset = Math.max(0, Math.min(
        buffer.duration, (spec.offset ?? 0) + (Math.max(0, into) * rate)));

    /*
     * 真正能放多久：片段给的秒数、和**音频自己剩下的长度**，取小的那个。
     *
     * 片段被拖得比音频还长是常事（用户就是想让后面留白），这时候不能按片段
     * 的长度去 stop —— `AudioBufferSourceNode` 早就自己停了，再 stop 一次会抛。
     */
    const left = (buffer.duration - offset) / rate;
    const span = Math.min(seconds, left);
    if (span <= 0) {
        return null;
    }

    const source = ac.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;

    const gain = ac.createGain();
    const level = Math.max(0, Math.min(1, spec.gain ?? 1));
    source.connect(gain);
    gain.connect(destination);

    /*
     * 淡入淡出。
     *
     * 夹在 span 的一半以内：一段 0.5 秒的片段配 2 秒的淡入，两条斜坡会交叉，
     * 结果是中间最响两头没有 —— 而用户要的是"轻轻进来"。
     */
    const half = span / 2;
    /*
     * 从中间接上时不补淡入：那条淡入属于片段的开头，而开头已经过去了。
     * 补的话每次从中间起播都会听到一次莫名其妙的渐强。
     */
    const half2 = into > 0.001 ? 0 : half;
    const fadeIn = Math.min(Math.max(spec.fadeIn ?? 0, 0), half2);
    const fadeOut = Math.min(Math.max(spec.fadeOut ?? 0, 0), half);
    const g = gain.gain;
    if (fadeIn > MIN_FADE) {
        g.setValueAtTime(0, when);
        g.linearRampToValueAtTime(level, when + fadeIn);
    } else {
        g.setValueAtTime(level, when);
    }
    if (fadeOut > MIN_FADE) {
        g.setValueAtTime(level, when + span - fadeOut);
        g.linearRampToValueAtTime(0, when + span);
    }

    let endsAt = when + span;
    let done = false;
    const cleanup = (): void => {
        if (done) {
            return;
        }
        done = true;
        source.onended = null;
        source.disconnect();
        gain.disconnect();
    };
    source.onended = cleanup;
    source.start(when, offset);
    source.stop(endsAt);

    return {
        stop: (at: Seconds): void => {
            if (done || at >= endsAt) {
                return;
            }
            // 掐掉之前补一小段淡出，不然是"咔"。
            g.cancelScheduledValues(at);
            g.setValueAtTime(g.value, at);
            g.linearRampToValueAtTime(0, at + 0.01);
            endsAt = at + 0.01;
            try {
                source.stop(endsAt);
            } catch {
                /* 已经停过的 source 再 stop 会抛；那就是已经结束了。 */
            }
        },
        get endsAt(): Seconds {
            return endsAt;
        }
    };
};

/** 一个音频片段在时间线上占多少拍。给排程判断"这一窗要不要放它"用。 */
export const audioRegionSpan = (region: Region): Beats => Math.max(0, region.length);

/** 增益的默认值。新建音频片段和读老数据时都用它。 */
export const DEFAULT_AUDIO_GAIN: Unit = 1;
