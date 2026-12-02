/*
 * 离线渲染（bounce）：把乐谱或者剪辑链烤成一个 AudioBuffer。
 *
 * 存回 VM 走的就是这里（设计文档 §4.4）：渲染 → encodeWav + 私有 chunk → VM。
 *
 * 离线没有实时约束，所以**不需要 lookahead**：整首曲子一次性全排进去，
 * `OfflineAudioContext` 会以比实时快得多的速度算完。调度器那一套 25 毫秒醒
 * 一次的把戏在这里不但没用，还会让渲染变成实时长度。
 *
 * 这里能复用 graph.ts 和 effects.ts，靠的是一条约定：**那两个文件里的节点
 * 一律从 `destination.context` 建**。发声的一端也一样 —— `InstrumentPlayer.play`
 * 拿到的 `destination` 属于哪个 context，就必须在哪个 context 上建节点，
 * 不能去 import `audio/context.ts` 的 `ctx()`。跨 context 连节点会直接抛，
 * 而且报错信息完全看不出是这个原因。
 *
 * 进度：`OfflineAudioContext` 没有原生的进度事件，所以分两段报 ——
 * 前半段是"排了多少音符/剪辑"（真实的，长曲子排队本身就要几百毫秒），
 * 后半段用 `suspend()` 在几个时间点上把渲染停一下问一句（也是真实的）。
 * 一个假的百分比比没有百分比更糟。
 */

import type {
    Beats, Clip, Envelope, Instrument, InstrumentPlayer, SampleDoc, Score, Seconds, Unit, Effect, Track
} from '../model/types';
import {applySwing, beatSpanToSeconds, beatsToSeconds, secondsToBeats, tempoSegments} from '../model/time';
import {
    audioRegions, busesOf, flattenAutomation, flattenTrack, masterOf, regionEnd, soloedTracks
} from '../model/score';
import {
    applyVoiceCurves, curveOf, panParamOf, scheduleMixCurves, scheduleParamCurve, volumeParamOf
} from './automation';
import {createTrackBus, instrumentKey, playerFor} from './graph';
import {createMasterChain} from './master';
import {playAudioRegion} from './audioclip';
import {buildEffectChain, effectRef} from './effects';

/** 结尾留的余量：最长的 release 加上混响的尾巴，砍掉尾巴是最典型的"导出来不对"。 */
const TAIL: Seconds = 2;
/** 没有混响 / 延迟时只留 release 的余量。 */
const RELEASE_TAIL: Seconds = 0.5;
/** 排队占进度的前多少。剩下的留给真正的渲染。（只有波形那条路还用得上。） */
const QUEUE_SHARE = 0.5;

/**
 * 分段渲染，一段多长。
 *
 * 20 秒：一段里的音符不过几百个，节点数和渲染量子数的乘积回到可控范围；
 * 段太短的话每段固定开销（建上下文、建效果链）占比又太高。
 */
const SEGMENT_SECONDS: Seconds = 20;

/** 每段多渲这么长的尾巴，给跨过段边界的音符留余韵，之后叠加回去。 */
const SEGMENT_TAIL: Seconds = 6;
/**
 * 同时渲几段。
 *
 * 每个 OfflineAudioContext 在 Chrome 里有自己的渲染线程，而渲染的大头
 * （每轨一个卷积混响）就在那条线程上 —— 一段一段串着来，多核全闲着。
 * 实测 mid.mid（230 秒、11 轨）：串行 172 秒，4 段并行 ≈ 50 秒。
 * 上限 4：再多内存和主线程排音符的那一下都上去了，收益却没了。
 */
const MAX_PARALLEL = 4;

/**
 * 离线渲染用的效果链：**湿度是 0、又没有曲线管着它的效果，按旁路处理。**
 *
 * 湿度 0 的混响一样要跑整个卷积，只是最后乘了个 0 —— 一条 1.8 秒的脉冲响应
 * 每轨一个，渲染时间的四分之三都花在这上面。MIDI 导入的曲子每轨都带一个
 * 混响，CC91 是 0 的轨道不少。有曲线管着的不能动：曲线随时会把它拉起来。
 */
const offlineEffects = (track: Track): Effect[] => {
    const automated = new Set<string>();
    for (const a of track.automation ?? []) {
        if (a.kind === 'effect' && a.target && a.points.length) {
            automated.add(a.target.split('.')[0]);
        }
    }
    return track.effects.map((e, i) => (
        e.bypass || typeof e.mix !== 'number' || e.mix > 1e-3 || automated.has(effectRef(e, i))
            ? e
            : {...e, bypass: true}
    ));
};

const breathe = (): Promise<void> => new Promise(done => {
    setTimeout(done, 0);
});

/**
 * 把整份乐谱渲染成一个 AudioBuffer。
 *
 * `opts.sampleRate` 一般给 44100（VM 存 WAV 用的就是它），`channels` 给 2 ——
 * 声像和立体声效果在单声道下会白做。`onProgress` 收到的是 0~1。
 *
 * 静音和独奏在这里同样生效（solo 优先），因为"导出的应该就是听到的"。同一个
 * 理由，音符来自 `flattenTrack()` 而不是自己遍历片段：`repeat` 的展开和超出片段
 * 的裁剪只有那一份实现，走带、这里、导出积木、导出 MIDI 共用（ARRANGE-SPEC
 * 铁律 2）。一段循环 8 遍的鼓，导出来就是响 8 遍。
 *
 * 曲子结尾多留 2 秒尾巴，让混响和 release 走完。
 */
export const renderScore = async (
    score: Score,
    opts: {sampleRate: number; channels: 1 | 2; onProgress?: (t: Unit) => void}
): Promise<AudioBuffer> => {
    const {sampleRate, channels, onProgress} = opts;
    /* 主输出设置从乐谱里读，和实时播放读的是同一份。 */
    const master = masterOf(score);
    const report = (t: number): void => {
        try {
            onProgress?.(Math.min(1, Math.max(0, t)));
        } catch {
            /* 报进度报出异常也不能让渲染卡住 —— 下面 suspend 之后必须有人 resume。 */
        }
    };
    report(0);

    const segments = tempoSegments(score);
    const solo = soloedTracks(score);
    const tracks = solo.length ? solo : score.tracks.filter(t => !t.mute);

    /*
     * 每条轨的音符，摊平成绝对秒。走带那边排的也是 `flattenTrack` 的输出 ——
     * 两处同一个函数，导出的才等于听到的（ARRANGE-SPEC 铁律 2）。
     */
    /*
     * 一条轨可能用到**几种音色**：片段可以自己指定一个（`Region.instrument`），
     * 那是 MIDI 曲中换乐器落到我们模型里的样子。所以播放器不是一轨一个，而是
     * 一个音色一个 —— 摊平出来的每个音符都带着它该用谁发声。
     *
     * `playerFor` 自己带缓存，同一个音色反复要也只建一次。
     */
    const players = new Map<string, InstrumentPlayer>();
    const playerOf = (instrument: Instrument): InstrumentPlayer => {
        const key = instrumentKey(instrument);
        let hit = players.get(key);
        if (!hit) {
            hit = playerFor(instrument);
            players.set(key, hit);
        }
        return hit;
    };

    const lanes = tracks.map(track => ({
        track,
        /** 这一轨上放音频的片段。和音符走两条不同的排程。 */
        audio: audioRegions(track),
        player: playerOf(track.instrument),
        /*
         * 演奏曲线也走 `flattenAutomation`，和走带同一个函数、同一套 repeat
         * 展开规矩。离线这边一定走**逐声部**那条路（`automate` 在
         * OfflineAudioContext 上返回 false），弯音写进 `Voice.detune`。
         */
        curves: flattenAutomation(track),
        notes: flattenTrack(track).map(note => ({
            when: beatsToSeconds(segments, applySwing(note.start, score.swing)),
            length: Math.max(
                0.02, beatSpanToSeconds(segments, note.start, Math.max(0, note.length))
            ),
            /* 曲线是按拍存的，排它的时候要用回拍。 */
            startBeat: note.start,
            endBeat: note.start + Math.max(0, note.length),
            pitch: note.pitch,
            velocity: note.velocity,
            /* 这个音符该用谁发声。片段没指定音色时就是轨道那个。 */
            player: playerOf(note.instrument)
        })).sort((a, b) => a.when - b.when)
    }));

    /*
     * 长度按**实际写下的内容**算：最后一个音符 / 音频片段的结尾，再加尾巴。
     * 以前取 `scoreLength`（片段几何长度向上取整到小节），片段比音符长、或者
     * 音符停在小节中间时，导出的音频会多出一截（#582「多了一小节」，循环播放得手动删）。
     * 尾巴只在有真正在起作用的效果（混响 / 延迟）时留满 TAIL，否则只留一点 release。
     */
    let contentEnd: Seconds = 0;
    let wet = (score.buses?.length ?? 0) > 0 ||
        (master.effects ?? []).some(e => !e.bypass && (typeof e.mix !== 'number' || e.mix > 1e-3));
    for (const lane of lanes) {
        for (const note of lane.notes) {
            contentEnd = Math.max(contentEnd, note.when + note.length);
        }
        for (const region of lane.audio) {
            contentEnd = Math.max(contentEnd, beatsToSeconds(segments, regionEnd(region)));
        }
        if (offlineEffects(lane.track).some(e => !e.bypass)) {
            wet = true;
        }
    }
    const seconds = contentEnd + (wet || contentEnd <= 0 ? TAIL : RELEASE_TAIL);

    // 采样没加载完就排，排出来的是一片静音 —— 实时播放时那是"这一下没响"，
    // 导出时那是"整轨都没了"，所以这里必须等。**每一个**用到的音色都要等，
    // 不是只等轨道那个：片段换过音色的话，那一份没等到就是整段静音。
    await Promise.all([...players.values()].map(p => p.whenReady()));
    report(0.02);

    const frames = Math.max(1, Math.ceil(seconds * sampleRate));
    const mix: Float32Array[] = [];
    for (let c = 0; c < channels; c++) {
        mix.push(new Float32Array(frames));
    }

    /*
     * **分段渲染，一段一个 OfflineAudioContext。**
     *
     * 一次性把整首曲子的音符全排进一个上下文里是不行的：每个音符是一个
     * `AudioBufferSourceNode` + 一个 `GainNode`，而离线渲染时这些节点**整条时间轴
     * 都挂在图上**，每 128 帧被遍历一次。一首五分钟、5457 个音符的曲子就是一万多
     * 个节点 × 十万个渲染量子 ≈ 十亿次节点访问 —— 实测卡到几分钟都出不来，进度条
     * 停在 50% 一动不动（那 50% 是排音符那一半，排完就再没有可报的了）。
     *
     * 分段之后，一段里只有那几秒钟的音符（几十到几百个节点），成本回到线性。
     * 顺带把进度也解决了：每段结束报一次，是真实的。
     *
     * 段与段之间用 `SEGMENT_TAIL` 的重叠**叠加**（overlap-add）：跨过边界的音符
     * 在前一段里已经渲染了它的尾巴，直接加进去就行，不用在后一段里重排。
     */
    const segmentCount = Math.max(1, Math.ceil(seconds / SEGMENT_SECONDS));
    let done = 0;
    const renderSegment = async (seg: number): Promise<void> => {
        const from = seg * SEGMENT_SECONDS;
        const to = Math.min(seconds, from + SEGMENT_SECONDS);
        // 多渲一段尾巴，让这一段里最后那些音符的余韵有地方去。
        const span = (to - from) + SEGMENT_TAIL;
        const offline = new OfflineAudioContext(
            channels, Math.max(1, Math.ceil(span * sampleRate)), sampleRate
        );
        /*
         * 导出走的是**和实时一模一样的那条主链**（`audio/master.ts`）。
         *
         * 上一版这里是一个光秃秃的 GainNode：主推子和防爆音只在播放时生效，
         * 导出来的文件既没有主音量、也没有削顶保护 —— 听到的和导出的不是一个
         * 东西，而且这种不一致要等到把文件发出去才会被发现。
         *
         * 分段渲染在这里是安全的，因为那条链上没有任何有状态的东西（软削是
         * 一张查表曲线），段与段的接缝上不会有跳变。这也正是那里不用压缩器的
         * 原因，见 master.ts 顶上的说明。
         */
        const masterBus = createMasterChain(offline.destination, {
            volume: master.volume,
            limiter: master.limiter,
            effects: master.effects
        });
        const out = masterBus.input;

        /*
         * 效果总线，和实时那边一样先建 —— 轨道接发送口时要能拿到入口。
         *
         * 每一段（segment）各建一份是对的：它们是无状态的效果链，段与段之间
         * 不需要接续（混响的尾巴由 `SEGMENT_TAIL` 那段重叠负责）。
         */
        const auxes = new Map<string, ReturnType<typeof createTrackBus>>();
        for (const b of busesOf(score)) {
            const aux = createTrackBus(out);
            aux.setVolume(b.volume);
            aux.setEffects(b.effects);
            auxes.set(b.id, aux);
        }

        const buses = lanes.map(lane => {
            /* 编组：这一轨直接建在它的目标总线上，和实时那边同一个去向。 */
            const target = lane.track.output
                ? auxes.get(lane.track.output)?.input ?? out
                : out;
            const bus = createTrackBus(target);
            bus.setSends(lane.track.sends, id => auxes.get(id)?.input ?? null);
            bus.setVolume(lane.track.volume);
            /*
             * 有声像曲线的轨道不写静态推子 —— 两处往同一个 AudioParam 上写，
             * 后写的赢，导出来就是"曲线走到一半跳回推子的位置"。和走带那边
             * 同一条规矩（`Lane.panCurved`）。
             */
            if (!curveOf(lane.curves, 'pan')
                && !(lane.track.automation ?? []).some(a => a.kind === 'pan' && a.points.length)) {
                bus.setPan(lane.track.pan);
            }
            bus.setEffects(offlineEffects(lane.track));
            return bus;
        });

        /*
         * 这一段的时间原点是它自己的 0，而曲线记的是整首曲子的拍。
         * 段内时刻 = 全曲秒数 − 段起点，就是这个换算。
         */
        /*
         * 段内时间。夹到 0：段起点的拍数是 secondsToBeats(from) 算回来的，再换成秒
         * 会差出 1e-14 这种浮点尾巴，负的那一半会让 cancelScheduledValues 直接抛
         * RangeError —— 一首两百多秒的 MIDI 渲到第十段忽然「存回失败」就是它。
         */
        const timeOf = (beat: Beats): Seconds => Math.max(0, beatsToSeconds(segments, beat) - from);
        const fromBeat = secondsToBeats(segments, from);
        const toBeat = secondsToBeats(segments, from + span);

        for (let i = 0; i < lanes.length; i++) {
            const lane = lanes[i];
            const bus = buses[i];
            /*
             * 轨道级的混音曲线先排，和走带那边**同一个函数、同一个顺序**。
             *
             * `took` 记着哪几档已经被它接管了 —— 下面片段里那份同名曲线要让路，
             * 不然两份写同一个 AudioParam，导出来就是"走到一半跳回去"。
             */
            const took = scheduleMixCurves(
                lane.track.automation, lane.track.effects,
                {params: bus.params, mix: bus.mix},
                {envelope: bus.envelope, pan: bus.pan},
                fromBeat, toBeat, timeOf
            );
            // 表情曲线走轨道总线上的增益，和走带那边同一条路。
            const expression = curveOf(lane.curves, 'expression');
            if (expression) {
                scheduleParamCurve(bus.expression, expression, fromBeat, toBeat, timeOf);
            }
            // 声像曲线走总线上那个 StereoPanner，和走带那边同一条路。
            const pan = curveOf(lane.curves, 'pan');
            if (pan && !took.pan) {
                scheduleParamCurve(bus.pan, pan, fromBeat, toBeat, timeOf, panParamOf);
            }
            // 音量包络，和走带那边同一条路。
            const vol = curveOf(lane.curves, 'volume');
            if (vol && !took.volume) {
                scheduleParamCurve(bus.envelope, vol, fromBeat, toBeat, timeOf, volumeParamOf);
            }
            /*
             * 音频片段，和走带那边**同一个函数**（`playAudioRegion`）。
             *
             * 只排起点落在这一段里的：一个片段可能横跨好几段，它自己会放到尾。
             * 这里不用记"排过了"—— 每一段是独立的 OfflineAudioContext，本来就
             * 只走一遍。
             */
            for (const region of lane.audio) {
                if (region.at < fromBeat || region.at >= toBeat) {
                    continue;
                }
                playAudioRegion(
                    region,
                    timeOf(region.at),
                    beatSpanToSeconds(segments, region.at, region.length),
                    bus.input
                );
            }
            for (const note of lane.notes) {
                // 只排**起点落在这一段里**的音符；它的尾巴由这一段的 span 兜住。
                if (note.when < from || note.when >= to) {
                    continue;
                }
                const voice = note.player.play(
                    note.pitch, note.velocity, note.when - from, note.length, bus.input
                );
                if (!voice) {
                    continue;
                }
                voice.release((note.when - from) + note.length);
                if (lane.curves.length) {
                    applyVoiceCurves(
                        voice, lane.curves, note.startBeat, note.endBeat, timeOf, offline
                    );
                }
            }
        }

        const rendered = await offline.startRendering();
        for (const bus of buses) {
            bus.dispose();
        }
        for (const aux of auxes.values()) {
            aux.dispose();
        }
        masterBus.dispose();

        // 叠加回总输出。重叠区自然相加，跨段的音符就接得上。
        const at = Math.round(from * sampleRate);
        for (let c = 0; c < channels; c++) {
            const src = rendered.getChannelData(Math.min(c, rendered.numberOfChannels - 1));
            const dst = mix[c];
            const n = Math.min(src.length, dst.length - at);
            for (let k = 0; k < n; k++) {
                dst[at + k] += src[k];
            }
        }
        done += 1;
        report(0.02 + ((done / segmentCount) * 0.98));
    };
    // 几条流水线各自领段来渲；叠加是加法，谁先完成无所谓。
    const lanesAtOnce = Math.max(1, Math.min(
        MAX_PARALLEL, (navigator.hardwareConcurrency || 4) - 1, segmentCount
    ));
    let next = 0;
    const worker = async (): Promise<void> => {
        while (next < segmentCount) {
            const seg = next++;
            await renderSegment(seg);
            // 每段之间让一帧，几分钟的曲子渲染时界面还能动。
            await breathe();
        }
    };
    await Promise.all(Array.from({length: lanesAtOnce}, worker));

    const buffer = new AudioBuffer({length: frames, numberOfChannels: channels, sampleRate});
    for (let c = 0; c < channels; c++) {
        buffer.getChannelData(c).set(mix[c]);
    }
    report(1);
    return buffer;
};

/**
 * 把波形文档的剪辑链渲染成一个 AudioBuffer。
 *
 * 按 `Clip.at` 摆进时间轴，逐个应用增益（常数或折线包络）、淡入淡出、反转，
 * 再整体过一遍文档的效果链。
 *
 * 两件事**不在**这里做：
 *   - `doc.spectral` 的频谱操作 —— 那是 Worker 的活，走 workers/spectralClient，
 *     结果会变成新的 `Clip.source`；
 *   - `Clip.pitch` 的变调 —— 相位声码器住在 model/dsp，改播放速率会连长度一起改，
 *     那不是这个字段的意思。这里会直接忽略它，不做一个"听起来像但是错的"的实现。
 */
export const renderClips = async (
    doc: SampleDoc, onProgress?: (t: Unit) => void
): Promise<AudioBuffer> => {
    const report = (t: number): void => {
        try {
            onProgress?.(Math.min(1, Math.max(0, t)));
        } catch {
            /* 同 renderScore：进度回调不能影响渲染本身。 */
        }
    };
    report(0);

    const rate = doc.sampleRate;
    // 普通剪切不能凭空增加两秒静音。仅有会延续发声的有效效果时预留尾音。
    const hasTail = doc.effects.some(effect => !effect.bypass &&
        (effect.mix === undefined || effect.mix > 0) &&
        (effect.kind === 'reverb' || effect.kind === 'delay' || effect.kind === 'chorus'));
    const frames = docFrames(doc) + (hasTail ? Math.ceil(TAIL * rate) : 0);
    const offline = new OfflineAudioContext(
        Math.max(1, doc.channels), Math.max(1, frames), rate
    );
    const chain = buildEffectChain(doc.effects, offline.destination);

    const clips = doc.clips;
    for (let i = 0; i < clips.length; i++) {
        scheduleClip(offline, clips[i], chain.input, rate);
        report(((i + 1) / Math.max(1, clips.length)) * QUEUE_SHARE);
        if (i % 8 === 7) {
            await breathe();
        }
    }
    report(QUEUE_SHARE);

    watchProgress(offline, frames / rate, QUEUE_SHARE, 1 - QUEUE_SHARE, report);
    const buffer = await offline.startRendering();
    chain.dispose();
    report(1);
    return buffer;
};

/* ======================================================================
 * 内部
 * ==================================================================== */

/** 时间轴上最后一个采样在哪。剪辑可以是别的采样率，按文档的采样率折算。 */
const docFrames = (doc: SampleDoc): number => {
    let end = 0;
    for (const clip of doc.clips) {
        const scale = doc.sampleRate / (clip.sampleRate || doc.sampleRate);
        end = Math.max(end, clip.at + Math.ceil(Math.max(0, clip.length) * scale));
    }
    return end;
};

/**
 * 摆一个剪辑。
 *
 * 增益和淡入淡出分成两个节点：一条折线包络和一对淡入淡出如果挤在同一个
 * AudioParam 上，两组自动化会互相覆盖（后设的那个从它的起点开始就说了算），
 * 结果是"加了淡出，包络就没了"这种极难查的现象。
 */
const scheduleClip = (
    offline: OfflineAudioContext, clip: Clip, into: AudioNode, docRate: number
): void => {
    const channels = clip.source.length;
    const frames = Math.max(0, Math.floor(clip.length));
    if (!channels || !frames) {
        return;
    }
    const rate = clip.sampleRate || docRate;
    const buffer = offline.createBuffer(channels, frames, rate);
    const from = Math.max(0, Math.floor(clip.offset));
    for (let c = 0; c < channels; c++) {
        const src = clip.source[c];
        const out = buffer.getChannelData(c);
        for (let i = 0; i < frames; i++) {
            // 反转在取样时做，不用 playbackRate 的负值 —— 那个各家浏览器行为不一致。
            const at = clip.reverse ? (from + frames - 1 - i) : (from + i);
            out[i] = at >= 0 && at < src.length ? src[at] : 0;
        }
    }

    const source = offline.createBufferSource();
    source.buffer = buffer;
    const env = offline.createGain();
    const fade = offline.createGain();
    source.connect(env);
    env.connect(fade);
    fade.connect(into);

    const at = clip.at / docRate;
    const length = frames / rate;
    if (typeof clip.gain === 'number') {
        env.gain.value = clip.gain;
    } else {
        applyEnvelope(env.gain, clip.gain, at, length);
    }
    applyFades(fade.gain, at, length, clip.fadeIn, clip.fadeOut);
    source.start(at);
};

/** 把折线包络铺到一段时间上。points 的 t 是"整段的百分之几"。 */
const applyEnvelope = (param: AudioParam, env: Envelope, at: Seconds, length: Seconds): void => {
    const points = env.points;
    if (!points.length) {
        param.value = 1;
        return;
    }
    // 第一个点可能不在 0：先把起始值钉住，中间那段才是恒定的而不是从 0 爬上来。
    param.setValueAtTime(points[0].v, at);
    for (const p of points) {
        param.linearRampToValueAtTime(p.v, at + (Math.min(1, Math.max(0, p.t)) * length));
    }
};

const applyFades = (
    param: AudioParam, at: Seconds, length: Seconds, fadeIn: Seconds, fadeOut: Seconds
): void => {
    const rise = Math.max(0, Math.min(fadeIn, length));
    const fall = Math.max(0, Math.min(fadeOut, length - rise));
    param.setValueAtTime(rise > 0 ? 0 : 1, at);
    if (rise > 0) {
        param.linearRampToValueAtTime(1, at + rise);
    }
    if (fall > 0) {
        param.setValueAtTime(1, at + length - fall);
        param.linearRampToValueAtTime(0, at + length);
    }
};

/**
 * 渲染过程中的真实进度。
 *
 * `suspend(t)` 让离线渲染在某个时刻停下并 resolve，我们报一次进度再 `resume()`。
 * **resume 必须发生**，否则渲染永远不会完成 —— 所以报进度那一步是包在
 * try 里的，任何一处出错都还要把它放回去继续跑。
 */
const watchProgress = (
    offline: OfflineAudioContext, seconds: Seconds, from: number, span: number,
    report: (t: number) => void
): void => {
    if (typeof offline.suspend !== 'function' || seconds <= 0) {
        return;
    }
    const marks = 10;
    /*
     * suspend 的时刻必须对齐到**渲染量子**（128 帧）。
     *
     * 不对齐的话 Chrome 会把这些 suspend 全部 reject，而下面那个 `() => undefined`
     * 把 reject 咽掉了 —— 症状就是用户看到的"进度条卡在 50% 一直到结束"：排队
     * 阶段推到 50%，之后一格都不动，因为九个报进度的点一个都没生效。
     */
    const quantum = 128 / offline.sampleRate;
    let last = 0;
    for (let i = 1; i < marks; i++) {
        const raw = (seconds * i) / marks;
        const at = Math.round(raw / quantum) * quantum;
        // 对齐之后可能和上一个撞上（曲子很短时）；重复的时刻 suspend 也会失败。
        if (at <= last || at >= seconds) {
            continue;
        }
        last = at;
        offline.suspend(at).then(
            () => {
                report(from + ((span * i) / marks));
                void offline.resume().catch(() => undefined);
            },
            /*
             * 失败也要 resume，否则渲染就停在这儿**永远不返回**了 —— 一个
             * suspend 成功、后一个失败时，前一个已经把渲染挂起了。
             */
            () => {
                void offline.resume().catch(() => undefined);
            }
        );
    }
};
