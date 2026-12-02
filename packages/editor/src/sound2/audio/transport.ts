/*
 * 走带：把一份乐谱变成按时响起来的声音。
 *
 * 核心是 Web Audio 那个经典的 **lookahead 调度器**（设计文档 §4.1）：
 * `setInterval` 每 25 毫秒醒一次，把未来 100 毫秒内该响的音符全部按**绝对
 * 时刻**排进去。绝不用 `setTimeout` 到点了才触发发声 —— 定时器回调排在主
 * 线程的任务队列里，Blockly 一重排就迟到十几毫秒，而这十几毫秒是听得出来的。
 * 排进去的音符由音频线程自己在准确的采样点上起振，主线程卡住也不影响。
 *
 * 两条时间线要分清楚：
 *   - **排音符**用调度游标 `cursor`（已经排到第几拍），它跑在声音前面 100ms；
 *   - **画播放头**用 `ctx().currentTime` 反推，它是"现在听到的是第几拍"。
 * 把这两个混成一个，播放头就会比声音早 100 毫秒，循环时尤其明显。
 *
 * 位置换算一律走 `model/time.ts`，这里不自己写一遍拍↔秒 —— 变速点的积分
 * 写两遍就会有两种结果。同理，"这一轨到底有哪些音符、在第几拍"一律走
 * `model/score.ts` 的 `flattenTrack()`：轨道里装的是片段，音符的 start 是相对
 * 片段开头的，还要展开 `repeat`、裁掉超出片段的部分。这里自己写一遍循环，
 * 就会出现"听到的和导出的不一样"（ARRANGE-SPEC 铁律 2）。
 *
 * ## 两种模式
 *
 * 走带有**乐谱**和**采样**两副面孔，由 `setAudio` 切换：
 *
 *   - 没设 audio —— 乐谱模式，就是上面那套 lookahead 调度器，位置和时长按**拍**；
 *   - 设了 audio —— 采样模式，整段音频交给一个 `AudioBufferSourceNode`
 *     一次放完，位置和时长按**秒**（`TransportState` 的单位本来就是"跟着在放
 *     什么走"，见 types.ts 的注释）。
 *
 * 采样模式没有调度器可言：一个节点，`start(when, offset)` 一次就交给音频线程了。
 * 但播放头仍然**只从 `ctx().currentTime` 反推**（`audioPositionNow`）—— 主线程数
 * 出来的位置在长音频上几分钟就能飘出一格。
 *
 * 传进来的 `AudioBuffer` 一个采样都不拷：一段 204 秒的立体声是九百万个 float，
 * 拷一次是 70MB 和一次可感知的卡顿，而 `AudioBufferSourceNode` 本来就只要一个引用。
 */

import type {
    Automation, Beats, Effect, FlatNote, Instrument, InstrumentPlayer, Midi, Note, Region,
    Score, Seconds, Track, TransportListener, TransportState, Voice
} from '../model/types';
import {applySwing, beatSpanToSeconds, beatsToBar, beatsToSeconds, secondsToBeats, tempoSegments} from '../model/time';
import type {TempoSegment} from '../model/time';
import {
    audioRegions, busesOf, flattenAutomation, flattenTrack, masterOf, scoreLength, soloedTracks
} from '../model/score';
import {createTrackBus, instrumentKey, playerFor} from './graph';
import {playAudioRegion} from './audioclip';
import {
    applyVoiceCurves, panParamOf, scheduleChannelCurve, scheduleMixCurves, scheduleParamCurve,
    volumeParamOf
} from './automation';
import type {TrackBus} from './graph';
import type {Meter} from './master';
import {ctx, master, masterChain, resume} from './context';
import {setEffectBpm} from './effects';

/** 一次电平读数。`Meter.read()` 的返回值，单独起个名字是因为它出现在公开接口上。 */
export type MeterRead = ReturnType<Meter['read']>;

/** 读不到表时给的读数。没在播、或者那一轨被静音掉了都会走到它。 */
const SILENT_LEVEL: MeterRead = {peak: 0, rms: 0};

/** 调度器多久醒一次。25ms 是这套做法的传统值：够密，又不至于每秒烧 40 次空转。 */
const TICK_MS = 25;
/** 每次醒来往前排多远。必须明显大于 TICK_MS，主线程偶尔卡一帧才不会漏音。 */
const AHEAD: Seconds = 0.1;

/**
 * 同一时刻最多让多少个声部响。
 *
 * 96：真实的编曲极少超过三四十个同时发声（十几条轨各按一个和弦也就四五十），
 * 而 Rush E 那类音符墙能在一秒里排出几百个。留出三倍余量，既不会误伤正常
 * 曲子，又能挡住把浏览器压垮的那种密度。
 */
const MAX_VOICES = 96;
/** 起播时把时间原点放在稍晚一点，免得第一批音符的时刻已经是过去（会被立刻挤着响完）。 */
const START_LEAD: Seconds = 0.06;
/** 走完的音留一会儿再从表里删，免得刚 release 完就被当成垃圾扫掉。 */
const VOICE_KEEP: Seconds = 0.2;
/** 比这更短的循环区当成没设：一圈几毫秒只会把调度器卷进死循环。 */
const MIN_LOOP: Beats = 0.125;
/** 试听一个音按多久。 */
const PREVIEW: Seconds = 0.45;
/** 采样模式的起播提前量。这里只排一个节点，不用像乐谱那样给调度器留余量。 */
const AUDIO_LEAD: Seconds = 0.02;
/** 手停采样时的淡出。直接 `stop()` 会在波形被切断的地方留一声"啪"。 */
const AUDIO_FADE: Seconds = 0.01;
/** 停在离末尾这么近的地方，再按播放算"再放一遍"而不是"放剩下的零点几秒"。 */
const AUDIO_END_EPS: Seconds = 0.01;

const SILENT_SCORE: Score = {
    bpm: 60,
    tempoMap: [],
    meter: [{bar: 0, num: 4, den: 4}],
    key: [{bar: 0, tonic: 0, mode: 'major'}],
    swing: 0,
    tracks: [],
    loop: null
};

export interface Transport {
    /**
     * 起播。
     *
     * 位置单位跟着模式走：乐谱模式是拍，采样模式是秒。不传就从上次停下的地方
     * 接着放（采样模式下"暂停再播"靠的就是这个），停在末尾时从头再放一遍。
     */
    play(from?: Beats | Seconds): void;
    /**
     * 暂停。**位置留在停下的地方**，再 `play()` 从这里接着放。
     *
     * 和 `stop` 是两件事，这是走带条上那两个键的全部区别：暂停是"先停一下"，
     * 停止是"这一遍不听了"。上一版暂停键直接调的 `stop`，于是在第 40 小节上
     * 调一个音，每按一次空格就被扔回开头，再拖回来。
     */
    pause(): void;
    /** 停。回到这一段的开头（有循环区就是循环区起点，否则 0）。 */
    stop(): void;
    seek(to: Beats | Seconds): void;
    setScore(score: Score): void;
    /**
     * 采样模式：给它一段音频，走带就放这段，不放乐谱。传 `null` 回到乐谱模式。
     *
     * 设了之后 `state.duration` / `state.position` 一律按**秒**算，`play`、`seek`
     * 收的也是秒。切换会先把正在放的东西停掉（不管在放的是乐谱还是另一段音频）；
     * 传同一个 buffer 进来是空操作，不会打断播放。
     *
     * buffer 直接交给 `AudioBufferSourceNode`，不拷贝，调用方不要在放的时候改它。
     */
    setAudio(buffer: AudioBuffer | null): void;
    subscribe(fn: TransportListener): () => void;
    readonly state: TransportState;
    /**
     * 各轨和主输出此刻的电平。混音台每帧读一次。
     *
     * **不进 `TransportState`、也不走 `subscribe`**：电平一秒变六十次，走订阅
     * 就是每秒六十次 React 重渲染，而它只有混音台那几块画布关心。让关心的人
     * 自己在 rAF 里来取，谁都不看的时候一分钱不花。
     *
     * ⚠️ **返回的对象和那张表是复用的，只在这一帧有效**：拿到之后立刻读完，
     * 别存起来下一帧再用（下一帧它已经被就地改掉了）。这么做是因为它每帧都被
     * 调一次，每次新建就是一秒几十张 Map 的垃圾。
     *
     * 没在播时读到的自然就是 0（分析器上是一片静音），不用特判。
     * 按 id 取：`tracks` 里同时放着**轨道**和**效果总线**的表（两种 id 不会撞）。
     * 静音或者没在 solo 里的轨道压根没有总线，取不到。
     */
    levels(): {master: MeterRead; tracks: ReadonlyMap<string, MeterRead>};
    /** 契约里没有，但 TransportState 有 metronome 这一项，总得有人能打开它。 */
    setMetronome(on: boolean): void;
    /** 同上：有循环区时要不要真的循环。采样模式下循环的是整段。 */
    setLooping(on: boolean): void;
    dispose(): void;
}

/** 一轨在播放时的全部家当。 */
interface Lane {
    instrument: Instrument;
    /** 这个播放器是不是我们独占的。出厂乐器是全局共用的，dispose 它会把别的轨道弄哑。 */
    owned: boolean;
    /** 轨道自己那个音色的播放器。片段没另指定音色时用它。 */
    player: InstrumentPlayer;
    /**
     * 片段自带音色时用到的播放器，按音色缓存。
     *
     * 一条轨可以用到好几种音色（`Region.instrument`，MIDI 曲中换乐器就落成这个）。
     * 键是 `instrumentKey`。这些**都是独占的**，换轨或者停播时要一起 dispose ——
     * 合成器和采样器各自挂着一串 AudioNode，漏掉就是每播一次多留一份。
     */
    extra: Map<string, {player: InstrumentPlayer; owned: boolean}>;
    bus: TrackBus;
    /**
     * 摊平成绝对时间、按 start 排好序的音符，调度时二分查找用。
     *
     * 来自 `flattenTrack`：`repeat` 在这里已经展开、超出片段的已经裁掉，
     * 所以调度器看到的就是一串"第几拍响什么"，和离线渲染、导出看到的一模一样。
     * 每个音符还带着**它该用哪个音色**（片段可以自己指定一个）。
     */
    notes: FlatNote[];
    /**
     * 同一批片段摊平出来的演奏曲线，绝对拍。来自 `flattenAutomation`，
     * `repeat` 和裁剪的规矩和音符完全一样。
     */
    curves: Automation[];
    /**
     * 声像已经被曲线接管了。
     *
     * 接管之后**不许再写静态推子**（`bus.setPan`）—— 两处往同一个 AudioParam
     * 上写，后写的赢，表现是"曲线走到一半突然跳回推子的位置"。
     */
    panCurved: boolean;
    /** 这一轨上放音频的片段，按时间排好。和 `notes` 一样只在片段数组换了时重算。 */
    audio: Region[];
    /**
     * 已经排出去的音频片段：片段 id → 句柄。
     *
     * 记着是为了两件事：**别排第二遍**（走带的窗口是滑动的，同一个片段会在好几
     * 个窗口里被看到），以及停止/跳转时要把还在响的那些掐掉。
     */
    playing: Map<string, {stop(at: number): void; readonly endsAt: number}>;
    /**
     * 弯音和揉弦上一次是**通过 MIDI 通道**排出去的（`player.automate` 认了）。
     *
     * 认了就不要再往每个声部的 `detune` 上写一遍 —— 那是同一份弯音加两次。
     * 离线渲染时没有 worklet，`automate` 返回 false，这里就是 false，
     * 逐声部那条路接管。
     */
    onChannel: boolean;
    /** 上一次同步时的片段数组，用引用比较决定要不要重新摊平 / 重建效果链。 */
    source: Region[] | null;
    effects: Effect[] | null;
    /** 这一轨的混音曲线（效果参数），绝对拍。直接指向 `Track.automation`，不拷。 */
    automation: Automation[] | undefined;
    /** 轨道上那个静态声像值。曲线撤掉之后要把 param 写回它。 */
    staticPan: number;
}

/** 播放头的一段线性区间：从 ctx 时刻 `at` 起，播放头从第 `beat` 拍匀速往前走。 */
interface Pass {
    beat: Beats;
    at: Seconds;
}

/**
 * 建一个走带。
 *
 * 一个编辑器一个就够。用完 `dispose()`，它持有轨道总线和乐器实例，
 * 不释放的话 Web Audio 的节点会一直挂在图上。
 */
export const createTransport = (): Transport => {
    let score = SILENT_SCORE;
    let segments: TempoSegment[] = tempoSegments(SILENT_SCORE);
    let duration: Beats = 0;

    let playing = false;
    let metronome = false;
    /*
     * 循环默认**关**。
     *
     * 默认开着的话，按一下播放那段声音就一直绕回去放 —— 在一个声音编辑器里，
     * "试听一下"是最常用的动作，它应该放一遍就停。想循环的人自己按那个键。
     */
    let loopEnabled = false;
    /** 没在播的时候播放头停在哪（乐谱模式，拍）。 */
    let idle: Beats = 0;

    /* ---- 采样模式 ----
     * 位置分两套变量而不是复用 `idle`：一个存拍一个存秒，混一起迟早会有人把
     * 拍数当秒念出来（走带条上就是这么显示的）。 */

    /** 设了就是采样模式，乐谱整个让位。 */
    let audio: AudioBuffer | null = null;
    let source: AudioBufferSourceNode | null = null;
    /** 只为淡出而存在：手停时直接 stop 会咔一声。 */
    let sourceGain: GainNode | null = null;
    /** 本圈的时间原点：ctx 的 audioAt 时刻，播放头正好在音频的第 audioFrom 秒。 */
    let audioFrom: Seconds = 0;
    let audioAt: Seconds = 0;
    /** 没在播的时候播放头停在哪（采样模式，秒）。 */
    let idleSec: Seconds = 0;

    let timer: ReturnType<typeof setInterval> | null = null;
    let raf = 0;

    /* 本圈的时间原点：第 anchorBeat 拍正好落在 ctx 的 anchorTime 时刻。 */
    let anchorBeat: Beats = 0;
    let anchorTime: Seconds = 0;
    /** 已经排到第几拍（不含）。 */
    let cursor: Beats = 0;

    /** 上一次给主链设过的效果表。引用比较，别每次同步都重建整条链。 */
    let masterEffects: Effect[] | undefined;

    /** `levels()` 复用的那张表和那个返回对象。见它自己的注释。 */
    const levelMap = new Map<string, MeterRead>();
    const levelOut: {master: MeterRead; tracks: ReadonlyMap<string, MeterRead>} = {
        master: SILENT_LEVEL, tracks: levelMap
    };

    const passes: Pass[] = [];
    const lanes = new Map<string, Lane>();
    /**
     * 效果总线：id → 一条没有乐器的轨道总线。
     *
     * 直接复用 `createTrackBus` —— 一条总线在音频图上就是"效果链 → 推子 →
     * 主输出"，和轨道总线一模一样，只是没人往它的 `input` 上发音符，改成几条
     * 轨道的发送口往里灌。另写一套只会让"总线上的效果"和"轨道上的效果"两处
     * 各修一遍 bug。
     */
    const buses = new Map<string, {bus: TrackBus; effects: Effect[] | null}>();
    const voices: Voice[] = [];
    const listeners = new Set<TransportListener>();

    /* ---------------- 时间换算 ---------------- */

    const secAt = (beat: Beats): Seconds => beatsToSeconds(segments, beat);
    /** 第 beat 拍在 ctx 时间轴上的绝对时刻（本圈内）。 */
    const timeOf = (beat: Beats): Seconds => anchorTime + secAt(beat) - secAt(anchorBeat);
    /** ctx 的某个时刻是第几拍（本圈内）。 */
    const beatAtTime = (at: Seconds): Beats =>
        secondsToBeats(segments, secAt(anchorBeat) + (at - anchorTime));

    /** 当前生效的循环区；没设、关掉了、或者短得离谱都算没有。 */
    const loopSpan = (): {from: Beats; to: Beats} | null => {
        const loop = score.loop;
        if (!loopEnabled || !loop || loop.to - loop.from < MIN_LOOP) {
            return null;
        }
        return loop;
    };

    /**
     * 现在听到的是第几拍。
     *
     * 用 passes 而不是当前的 anchor：调度器在绕回循环点之前 100 毫秒就把
     * anchor 挪走了，跟着它走的播放头会提前一段跳回去。passes 记的是"什么
     * 时刻起播放头在哪"，按 ctx 的当前时刻挑那一段，才是真正听到的位置。
     */
    const beatPositionNow = (): Beats => {
        if (!playing || !passes.length) {
            return idle;
        }
        const now = ctx().currentTime;
        let pass = passes[0];
        for (const entry of passes) {
            if (entry.at <= now) {
                pass = entry;
            } else {
                break;
            }
        }
        if (now <= pass.at) {
            return pass.beat;
        }
        const beat = secondsToBeats(segments, secAt(pass.beat) + (now - pass.at));
        const loop = loopSpan();
        return loop ? Math.min(beat, loop.to) : Math.min(beat, duration);
    };

    /* ---------------- 采样 ---------------- */

    const audioLength = (): Seconds => (audio ? audio.duration : 0);

    /**
     * 现在放到第几秒。
     *
     * 同样是从 `ctx().currentTime` 反推 —— 音频线程按采样点走，主线程数出来的
     * 位置在一段三分半的音乐上足够飘出肉眼可见的距离。
     *
     * 循环时的绕回自己算：`AudioBufferSourceNode` 从第 `audioFrom` 秒起播、
     * 循环整段，所以先走 `len - audioFrom` 到末尾，之后每 `len` 秒一圈。
     */
    const audioPositionNow = (): Seconds => {
        const len = audioLength();
        if (!playing || !source || len <= 0) {
            return Math.min(Math.max(0, idleSec), len);
        }
        const elapsed = ctx().currentTime - audioAt;
        // 起播时刻还没到（提前量那几十毫秒），播放头就该停在起点。
        if (elapsed <= 0) {
            return audioFrom;
        }
        const first = len - audioFrom;
        if (elapsed < first) {
            return audioFrom + elapsed;
        }
        return source.loop ? (elapsed - first) % len : len;
    };

    /** 现在播放头在哪。单位跟着模式走：采样是秒，乐谱是拍。 */
    const positionNow = (): number => (audio ? audioPositionNow() : beatPositionNow());

    /**
     * 拆掉正在响的那个源。
     *
     * `fade` 为真时给一小段淡出再停（手动停、跳转、换模式用）；为假时立刻停 ——
     * 只有已经自然放完的情况才用得上，那时波形本来就在零附近。
     *
     * 先把 `source` 置空再停：`onended` 靠"我还是不是当前的源"来区分"自然放完"
     * 和"被停掉"，顺序反了就会把手动停当成放完，播放头跳到末尾。
     */
    const stopSource = (fade: boolean): void => {
        const node = source;
        const gain = sourceGain;
        source = null;
        sourceGain = null;
        if (!node) {
            return;
        }
        const now = ctx().currentTime;
        try {
            if (fade && gain) {
                gain.gain.cancelScheduledValues(now);
                gain.gain.setValueAtTime(gain.gain.value, now);
                gain.gain.linearRampToValueAtTime(0, now + AUDIO_FADE);
                node.stop(now + AUDIO_FADE * 2);
            } else {
                node.stop();
            }
        } catch {
            /* 已经停过或者还没 start 过，都不是错误。节点由 onended 断开。 */
        }
    };

    /* ---------------- 轨道 ---------------- */

    /**
     * 该响的轨道。solo 优先于 mute：只要有一轨 solo，别的一律不响。
     *
     * 后面那个 filter 是双保险 —— `soloedTracks` 现在自己就带"没人 solo 就
     * 返回没被静音的"这层回退，但从名字上读不出来，它哪天回到字面意思，
     * 这里也不会突然变成"全部一起响"。
     */
    const activeTracks = (): Track[] => {
        const solo = soloedTracks(score);
        return solo.length ? solo : score.tracks.filter(t => !t.mute);
    };

    const owns = (instrument: Instrument): boolean =>
        instrument.type === 'synth' || instrument.type === 'sampler';

    const dropLane = (lane: Lane): void => {
        if (lane.owned) {
            lane.player.dispose();
        }
        for (const e of lane.extra.values()) {
            if (e.owned) {
                e.player.dispose();
            }
        }
        lane.extra.clear();
        lane.bus.dispose();
    };

    /**
     * 一个音符该用哪个播放器。
     *
     * 片段没指定音色时（绝大多数情况）就是轨道那个，一次 Map 查找都省了。
     */
    const playerOfNote = (lane: Lane, instrument: Instrument): InstrumentPlayer => {
        if (instrument === lane.instrument) {
            return lane.player;
        }
        const key = instrumentKey(instrument);
        if (key === instrumentKey(lane.instrument)) {
            return lane.player;
        }
        let hit = lane.extra.get(key);
        if (!hit) {
            hit = {player: playerFor(instrument), owned: owns(instrument)};
            lane.extra.set(key, hit);
        }
        return hit.player;
    };

    /**
     * 让 lanes 跟上乐谱。
     *
     * 只在**引用变了**的时候才重排音符、重建效果链：编辑器每改一个字都会送一份
     * 新乐谱进来，每次重建一遍卷积混响的话，拖滑块会卡成幻灯片。
     */
    const syncLanes = (): void => {
        /*
         * 主输出跟着乐谱走。放在这里而不是只在开播时设一次：主推子是拖着听的，
         * 拖一下就要立刻听见，而 `syncLanes` 正是每次乐谱变化都会跑的那个入口。
         */
        const m = masterOf(score);
        const chain = masterChain();
        chain.setVolume(m.volume);
        chain.setLimiter(m.limiter);
        /* 引用比较：效果表没换对象就不重建链，不然拖一下推子就要重生成脉冲。 */
        if (masterEffects !== m.effects) {
            masterEffects = m.effects;
            chain.setEffects(m.effects ?? []);
        }

        /* 先同步总线：轨道接发送口时要能拿到它们的入口。 */
        const wantBuses = busesOf(score);
        const keepBuses = new Set(wantBuses.map(b => b.id));
        for (const [id, held] of buses) {
            if (!keepBuses.has(id)) {
                held.bus.dispose();
                buses.delete(id);
            }
        }
        for (const b of wantBuses) {
            let held = buses.get(b.id);
            if (!held) {
                held = {bus: createTrackBus(master(), {meter: true}), effects: null};
                buses.set(b.id, held);
            }
            if (held.effects !== b.effects) {
                held.effects = b.effects;
                held.bus.setEffects(b.effects);
            }
            held.bus.setVolume(b.volume);
        }
        const busInput = (id: string): AudioNode | null => buses.get(id)?.bus.input ?? null;

        const keep = new Set<string>();
        for (const track of activeTracks()) {
            keep.add(track.id);
            let lane = lanes.get(track.id);
            if (!lane) {
                lane = {
                    instrument: track.instrument,
                    owned: owns(track.instrument),
                    player: playerFor(track.instrument),
                    extra: new Map(),
                    bus: createTrackBus(master(), {meter: true}),
                    notes: [],
                    curves: [],
                    panCurved: false,
                    audio: [],
                    playing: new Map(),
                    onChannel: false,
                    source: null,
                    effects: null,
                    automation: undefined,
                    staticPan: 0
                };
                lanes.set(track.id, lane);
            } else if (lane.instrument !== track.instrument) {
                if (lane.owned) {
                    lane.player.dispose();
                }
                lane.instrument = track.instrument;
                lane.owned = owns(track.instrument);
                lane.player = playerFor(track.instrument);
                // 片段级那些是按旧轨道音色比出来的，换了轨道音色要重算一遍：
                // 原来和轨道音色相同因而没进表的，现在可能要进表了。
                for (const e of lane.extra.values()) {
                    if (e.owned) {
                        e.player.dispose();
                    }
                }
                lane.extra.clear();
                /*
                 * **摊平出来的音符也作废。**
                 *
                 * 每个 `FlatNote` 身上带着它该用哪个音色发声（片段可以自己指定，
                 * 没指定就是轨道的）。而下面那个"片段数组换了才重新摊平"的判断
                 * 对这件事是瞎的 —— 改轨道乐器**不动片段数组**，于是音符全都还
                 * 带着旧乐器，`playerOfNote` 照着旧乐器又建了一个播放器出来。
                 *
                 * 表现就是：轨道头上的名字变了、片段上的名字也跟着变了（那两处
                 * 是直接读乐谱的），**只有声音还是旧的**。
                 */
                lane.source = null;
            }
            // 片段数组换了才重新摊平：编辑器每改一个字都会送一份新乐谱进来，
            // 而 model/score.ts 的纯函数只在真的动过时才换掉这个数组。
            if (lane.source !== track.regions) {
                lane.source = track.regions;
                lane.notes = flattenTrack(track);
                lane.curves = flattenAutomation(track);
                lane.audio = audioRegions(track);
                /*
                 * 边播边改时，**被改过的那些音频片段要掐掉**。
                 *
                 * 判据是对象身份：model/score.ts 的纯函数只在真的动过时才换掉
                 * 片段对象，所以"还是同一个对象"就等于"这一块没被碰过"，让它
                 * 接着放；换了对象（挪了位置、改了淡入）就停掉，让它按新的样子
                 * 重排。不掐的话，拖走的那一块会留在原地继续响。
                 */
                if (lane.playing.size) {
                    const alive = new Set(lane.audio);
                    const byId = new Map(lane.audio.map(r => [r.id, r]));
                    const now = ctx().currentTime;
                    for (const [id, clip] of lane.playing) {
                        const region = byId.get(id);
                        if (!region || !alive.has(region)) {
                            clip.stop(now);
                            lane.playing.delete(id);
                        }
                    }
                }
            }
            if (lane.effects !== track.effects) {
                lane.effects = track.effects;
                lane.bus.setEffects(track.effects);
            }
            lane.automation = track.automation;
            lane.staticPan = track.pan;
            /*
             * 输出去向：指到编组总线上，或者回主输出。
             *
             * 每次同步都设一遍是幂等的（`setOutput` 认出同一个节点就直接返回），
             * 而它必须在总线同步**之后**跑 —— 新建的总线要先存在，这一轨才接得上。
             */
            lane.bus.setOutput(busInput(track.output ?? '') ?? master());
            lane.bus.setSends(track.sends, busInput);
            lane.bus.setVolume(track.volume);
            // 有声像曲线的轨道不写静态值，理由见 `Lane.panCurved`。
            if (!lane.panCurved) {
                lane.bus.setPan(track.pan);
            }
            // 该不该响已经在 activeTracks 里筛过了，总线上不用再静音一次。
            lane.bus.setMuted(false);
        }
        for (const [id, lane] of lanes) {
            if (!keep.has(id)) {
                dropLane(lane);
                lanes.delete(id);
            }
        }
    };

    /* ---------------- 调度 ---------------- */

    /** 第一个 start 不小于 beat 的音符。音符表可以上万，别线性扫。 */
    const lowerBound = (notes: Note[], beat: Beats): number => {
        let lo = 0;
        let hi = notes.length;
        while (lo < hi) {
            const mid = (lo + hi) >> 1;
            if (notes[mid].start < beat) {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        return lo;
    };

    /** 一声节拍器：一个方波加一个极短的包络，重音高一点、响一点。 */
    const click = (when: Seconds, accent: boolean): void => {
        const ac = ctx();
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.type = 'square';
        osc.frequency.value = accent ? 1800 : 1200;
        // 指数斜坡到不了 0，所以从一个极小值起、也落回极小值。
        gain.gain.setValueAtTime(0.0001, when);
        gain.gain.exponentialRampToValueAtTime(accent ? 0.3 : 0.16, when + 0.002);
        gain.gain.exponentialRampToValueAtTime(0.0001, when + 0.045);
        osc.connect(gain);
        gain.connect(master());
        osc.start(when);
        osc.stop(when + 0.06);
        // 不断开的话，一分钟的节拍器会在图上留下一百多组死节点。
        osc.onended = () => {
            osc.disconnect();
            gain.disconnect();
        };
    };

    /**
     * 把 [from, to) 这段拍子里的东西全排进去。
     *
     * 摇摆在这里发生：只挪起始时刻，音符数据一个字节都不动 —— 摇摆是演奏
     * 方式不是记谱（model/time.ts 的 applySwing 上面写着同一句话）。
     */
    /** `at` 这一刻还在响的声部有几个。 */
    const liveVoices = (at: Seconds): number => {
        let n = 0;
        for (const voice of voices) {
            if (voice.endsAt > at) {
                n++;
            }
        }
        return n;
    };

    /**
     * 把 [from, to) 这段拍子里的演奏曲线排出去。
     *
     * 表情走轨道总线上那个增益，别的先试 MIDI 通道消息；接不下的记在
     * `lane.onChannel` 上，排音符时改走逐声部的 `Voice.detune`。
     */
    const scheduleCurves = (lane: Lane, from: Beats, to: Beats): void => {
        let onChannel = false;
        /*
         * **先排轨道级的混音曲线，再排片段里的演奏曲线。**
         *
         * 顺序不是随意的：音量和声像两边都可能有（片段里那份是 MIDI 的 CC7/CC10
         * 导进来的，轨道上这份是用户在编曲台画的），而它们写的是同一个
         * AudioParam。谁后写谁赢，所以**先写轨道的，再让片段的那份自己跳过** ——
         * `took` 记的就是"这一档已经被轨道接管了"。
         *
         * 用户画的优先于导进来的：他画的时候看得见自己在画什么，而 MIDI 里那条
         * 是文件自带的、多半他都不知道存在。
         */
        const took = scheduleMixCurves(
            lane.automation, lane.effects ?? [],
            {params: lane.bus.params, mix: lane.bus.mix},
            {envelope: lane.bus.envelope, pan: lane.bus.pan},
            from, to, timeOf
        );
        if (took.pan) {
            lane.panCurved = true;
        }
        for (const curve of lane.curves) {
            if (curve.kind === 'expression') {
                scheduleParamCurve(lane.bus.expression, curve, from, to, timeOf);
                continue;
            }
            /*
             * 声像走总线上那个 StereoPanner，和表情一条路。
             *
             * **不走 MIDI 通道消息**：CC10 在合成器里是通道级的，而我们一条轨
             * 可能同时占着好几条通道（片段各用各的音色），发过去只有一部分声部
             * 会跟着动。总线只有一个，谁都逃不掉。
             */
            if (curve.kind === 'pan') {
                if (!took.pan) {
                    scheduleParamCurve(lane.bus.pan, curve, from, to, timeOf, panParamOf);
                    took.pan = true;
                }
                continue;
            }
            // 音量包络走总线上那个专门的增益，和推子串在一起自然相乘。
            if (curve.kind === 'volume') {
                if (!took.volume) {
                    scheduleParamCurve(
                        lane.bus.envelope, curve, from, to, timeOf, volumeParamOf);
                    took.volume = true;
                }
                continue;
            }
            if (scheduleChannelCurve(lane.player, lane.bus.input, curve, from, to, timeOf)) {
                onChannel = true;
            }
        }
        lane.onChannel = onChannel;

        /*
         * 两边都没管音量/声像的话，把它们钉回原位。
         *
         * 理由和 `scheduleMixCurves` 里那段一样：AudioParam 会停在曲线最后一个
         * 点上，删掉曲线之后不复位就是"那一轨永远哑着"。这两档判断得放在**两个
         * 来源都排完之后** —— 轨道级和片段级都可能管着它们。
         */
        const now = timeOf(from);
        if (!took.volume) {
            lane.bus.envelope.cancelScheduledValues(now);
            lane.bus.envelope.setValueAtTime(1, now);
        }
        lane.panCurved = took.pan;
        if (!took.pan) {
            lane.bus.pan.cancelScheduledValues(now);
            lane.bus.pan.setValueAtTime(lane.staticPan, now);
        }
    };

    /**
     * 这一窗是不是起播之后的**第一窗**。
     *
     * 只有第一窗要管"播放头正落在某段音频中间"这件事 —— 之后的窗口都是顺着
     * 往前走的，不会再有"起点在过去但还没放"的片段。
     */
    let firstWindow = false;

    const scheduleRange = (from: Beats, to: Beats): void => {
        for (const lane of lanes.values()) {
            /*
             * 两份数据任意一份有东西就要排。
             *
             * 这道门原来只看 `lane.curves`（片段摊平出来的演奏曲线）。混音曲线
             * 是后来加的、挂在轨道上的另一份数据 —— 漏进这个判断的结果是：一条
             * 只画了效果曲线、没有任何演奏曲线的轨道，整个 `scheduleCurves`
             * 一次都不进，曲线画得再漂亮也一点声音都不变。
             */
            if (lane.curves.length || lane.automation?.length) {
                scheduleCurves(lane, from, to);
            }
            /*
             * 音频片段：起点落在这一窗里的就放出去。
             *
             * 和音符不同，一个音频片段可能横跨好几个窗口 —— 所以按**起点**判断，
             * 并且记在 `lane.playing` 里防止下一窗又排一遍。它自己会放到尾，
             * 不需要每窗续命。
             */
            for (const region of lane.audio) {
                if (lane.playing.has(region.id)) {
                    continue;
                }
                const end = region.at + region.length;
                /*
                 * 起点落在这一窗里 → 从头放。
                 *
                 * 但**第一窗还要管"播放头正落在某一段中间"**：从曲子中间起播
                 * 时，一段三分钟的音频起点在过去，按起点判断的话它整段都不响
                 * ——用户报的"不能中途开始播，直接没声音"就是这个。这时候要
                 * 从它的第几秒接上。
                 */
                const inside = firstWindow && region.at < from && end > from;
                if (!inside && (region.at < from || region.at >= to)) {
                    continue;
                }
                const startBeat = inside ? from : region.at;
                const when = timeOf(startBeat);
                const seconds = beatSpanToSeconds(segments, startBeat, end - startBeat);
                const into = inside
                    ? beatSpanToSeconds(segments, region.at, from - region.at)
                    : 0;
                const voice = playAudioRegion(region, when, seconds, lane.bus.input, into);
                if (voice) {
                    lane.playing.set(region.id, voice);
                }
            }
            const notes = lane.notes;
            for (let i = lowerBound(notes, from); i < notes.length && notes[i].start < to; i++) {
                const note = notes[i];
                const when = timeOf(applySwing(note.start, score.swing));
                const length = Math.max(
                    0.02, beatSpanToSeconds(segments, note.start, Math.max(0, note.length))
                );
                /*
                 * 复音上限。
                 *
                 * 上一版没有任何上限，窗口里有多少音就发多少 —— Rush E 那种
                 * 一秒几十个音、十几条轨一起砸的曲子会瞬间堆出上千个声部，
                 * 合成器和 Web Audio 一起被压垮，表现就是"炸掉、放不出来"。
                 *
                 * 超了就抢占**最快结束的那个**：它本来就快没了，掐掉它听感损失
                 * 最小；掐最老的那个反而可能是一个正撑着的长音。
                 */
                if (liveVoices(when) >= MAX_VOICES) {
                    let victim = -1;
                    let soonest = Infinity;
                    for (let v = 0; v < voices.length; v++) {
                        const ends = voices[v].endsAt;
                        if (ends > when && ends < soonest) {
                            soonest = ends;
                            victim = v;
                        }
                    }
                    if (victim >= 0) {
                        voices[victim].steal(when);
                        voices.splice(victim, 1);
                    }
                }
                const voice = playerOfNote(lane, note.instrument).play(
                    note.pitch, note.velocity, when, length, lane.bus.input
                );
                if (voice) {
                    // 松键由调度器发，乐器不需要自己算时长 —— 它只要知道计划多长，
                    // 好决定要不要循环采样。
                    voice.release(when + length);
                    // 通道消息没接下（离线、合成器、采样器）才逐声部补弯音和揉弦。
                    if (!lane.onChannel && lane.curves.length) {
                        applyVoiceCurves(
                            voice, lane.curves, note.start, note.start + note.length,
                            timeOf, ctx()
                        );
                    }
                    voices.push(voice);
                }
            }
        }
        if (metronome) {
            for (let beat = Math.ceil(from - 1e-9); beat < to; beat++) {
                click(timeOf(beat), beatsToBar(score.meter, beat).beat < 1e-6);
            }
        }
    };

    const tick = (): void => {
        const now = ctx().currentTime;

        // 播放头已经走过的那些段留一个就够了。
        while (passes.length > 1 && passes[1].at <= now) {
            passes.shift();
        }
        for (let i = voices.length - 1; i >= 0; i--) {
            if (voices[i].endsAt < now - VOICE_KEEP) {
                voices.splice(i, 1);
            }
        }

        const horizon = now + AHEAD;
        const loop = loopSpan();
        // 循环区比一次前瞻还短时，一轮里要绕好几圈；guard 只是防呆。
        for (let guard = 0; guard < 64; guard++) {
            const limit = loop ? loop.to : Infinity;
            const to = Math.min(beatAtTime(horizon), limit);
            if (to > cursor) {
                scheduleRange(cursor, to);
                cursor = to;
            }
            if (!loop || cursor < limit - 1e-6) {
                break;
            }
            // 绕回去：时间原点挪到循环尾那一刻，游标跟着回到循环头。
            const wrapAt = timeOf(limit);
            anchorTime = wrapAt;
            anchorBeat = loop.from;
            cursor = loop.from;
            passes.push({beat: loop.from, at: wrapAt});
        }

        if (!loop && cursor >= duration && now >= timeOf(duration)) {
            finish();
        }
    };

    /* ---------------- 播放头广播 ---------------- */

    const snapshot = (): TransportState => ({
        playing,
        recording: false,
        position: positionNow(),
        // 单位跟着模式走：采样按秒，乐谱按拍。走带条读的就是这两个数。
        duration: audio ? audioLength() : duration,
        // 采样模式没有"循环区设了没"这一说，整段就是循环区。
        looping: audio ? loopEnabled : !!loopSpan(),
        metronome
    });

    const emit = (): void => {
        const state = snapshot();
        for (const fn of listeners) {
            fn(state);
        }
    };

    /** 播放头是画出来的，所以按帧广播；调度器 25ms 一次的节奏跟屏幕没关系。 */
    const frame = (): void => {
        if (!playing) {
            return;
        }
        emit();
        raf = requestAnimationFrame(frame);
    };

    /* ---------------- 起停 ---------------- */

    const halt = (steal: boolean): void => {
        if (timer !== null) {
            clearInterval(timer);
            timer = null;
        }
        if (raf) {
            cancelAnimationFrame(raf);
            raf = 0;
        }
        if (audio) {
            // 位置要在停之前算：算法看的是 `playing` 和还活着的那个源。
            const stopAt = audioPositionNow();
            stopSource(steal);
            playing = false;
            idleSec = stopAt;
            return;
        }
        const at = beatPositionNow();
        const now = ctx().currentTime;
        if (steal) {
            for (const voice of voices) {
                voice.steal(now);
            }
        }
        /*
         * 音频片段一律掐掉，**不管 steal**。
         *
         * `steal` 为假的意思是"让最后一个和弦自己散掉"，那对乐器音是对的：
         * 一个钢琴音的余韵一秒就没了。而一段音频可能有三分钟 —— 停止之后
         * 还在放三分钟不叫余韵，叫没停下来。
         *
         * 排出去的记录也要清掉，不然重新播放时这些片段会被当成"已经排过了"
         * 而整段消失。
         */
        for (const lane of lanes.values()) {
            for (const clip of lane.playing.values()) {
                clip.stop(now);
            }
            lane.playing.clear();
        }
        voices.length = 0;
        passes.length = 0;
        playing = false;
        idle = at;
    };

    /** 自然放完：不掐正在响的音，让最后一个和弦自己散掉。 */
    const finish = (): void => {
        halt(false);
        idle = duration;
        emit();
    };

    /**
     * 采样自然放完。
     *
     * 播放头停在末尾而不是跳回 0 —— 跳回去的话，"放完了"和"从没放过"在界面上
     * 长得一模一样。想再听一遍，`play()` 那边会认出这是末尾并从头起。
     */
    const finishAudio = (): void => {
        if (raf) {
            cancelAnimationFrame(raf);
            raf = 0;
        }
        playing = false;
        idleSec = audioLength();
        emit();
    };

    /**
     * 放一段音频。
     *
     * 每次起播都新建一个 `AudioBufferSourceNode` —— 这类节点是一次性的，
     * 停过就不能再 start。buffer 只是挂上去，没有任何拷贝。
     */
    const startAudio = (from?: Seconds): void => {
        void resume();
        const buffer = audio;
        if (!buffer) {
            return;
        }
        if (playing) {
            halt(true);
        }
        const len = buffer.duration;
        let at = from ?? idleSec;
        if (!Number.isFinite(at)) {
            at = 0;
        }
        at = Math.min(Math.max(0, at), len);
        // 上一遍已经放到底了：这时候按播放是"再放一遍"，不是"放剩下的 0 秒"。
        if (from === undefined && at >= len - AUDIO_END_EPS) {
            at = 0;
        }

        const ac = ctx();
        const gain = ac.createGain();
        gain.gain.value = 1;
        gain.connect(master());
        const node = ac.createBufferSource();
        node.buffer = buffer;
        // loopStart/loopEnd 都留 0，那就是"整段循环"。
        node.loop = loopEnabled;
        node.connect(gain);
        node.onended = (): void => {
            // 不断开的话，每按一次播放都会在图上留一对死节点。
            node.disconnect();
            gain.disconnect();
            if (node === source) {
                source = null;
                sourceGain = null;
                finishAudio();
            }
        };
        const when = ac.currentTime + AUDIO_LEAD;
        node.start(when, at);

        source = node;
        sourceGain = gain;
        audioFrom = at;
        audioAt = when;
        playing = true;
        raf = requestAnimationFrame(frame);
        emit();
    };

    const startScore = (fromBeat?: Beats): void => {
        void resume();
        if (playing) {
            halt(true);
        }
        let from = Math.max(0, fromBeat ?? idle);
        /*
         * 上一遍放完了，播放头停在末尾：再按播放是"再听一遍"。
         *
         * 不回零而回**这一段的开头**（有循环区就是循环区起点），和停止键同一个
         * 说法。以前暂停键调的是停止，播放头永远不会停在末尾，所以这条从来没
         * 被走到过 —— 暂停一分家它就成了主路径。
         */
        if (fromBeat === undefined && duration > 0 && from >= duration - 1e-6) {
            from = loopSpan()?.from ?? 0;
        }
        syncLanes();

        anchorBeat = from;
        anchorTime = ctx().currentTime + START_LEAD;
        cursor = from;
        passes.length = 0;
        passes.push({beat: from, at: anchorTime});
        playing = true;

        // 先排一批再等定时器：不然开头 25 毫秒是空的，听起来像慢了半拍。
        firstWindow = true;
        tick();
        firstWindow = false;
        timer = setInterval(tick, TICK_MS);
        raf = requestAnimationFrame(frame);
        emit();
    };

    /** 起播。收的数按模式解释：采样是秒，乐谱是拍。 */
    const start = (from?: number): void => {
        if (audio) {
            startAudio(from);
        } else {
            startScore(from);
        }
    };

    return {
        play: start,
        /**
         * 暂停 = 掐掉声音，位置**留在原地**。
         *
         * `halt(true)` 而不是 `halt(false)`：按下暂停就该安静，不是"再响一秒"。
         * steal 是一次极短的淡出，不会咔一声。
         *
         * 没在放的时候按是空操作 —— 那时候唯一还剩的语义是"回到开头"，而那是
         * 停止键的事。
         */
        pause: () => {
            if (!playing) {
                return;
            }
            halt(true);
            emit();
        },
        /**
         * 停止 = 掐掉声音**并回到开头**。
         *
         * "开头"是**你正在听的那一段的开头**：设了循环区就回到循环区的起点，
         * 没设就回到 0。在第 5~8 小节上开着循环反复听的时候，按停止跳回第 1
         * 小节等于每次都要再拖一次播放头回来。
         *
         * 没在放的时候按也算数（回到开头），不是空操作 —— 播完一遍之后播放头
         * 停在末尾，这时候按停止最该发生的事就是倒回去。
         */
        stop: () => {
            const home = loopSpan()?.from ?? 0;
            if (playing) {
                halt(true);
            }
            if (audio) {
                idleSec = secAt(home);
            } else {
                idle = home;
            }
            emit();
        },
        seek: to => {
            const at = Math.max(0, to);
            if (audio) {
                if (playing) {
                    // 已经排出去的那个源放的是旧位置，只能换一个新的。
                    startAudio(Math.min(at, audioLength()));
                } else {
                    idleSec = Math.min(at, audioLength());
                    emit();
                }
                return;
            }
            if (playing) {
                // 跳转就是"从新位置重新起播"：已经排进去的音必须掐掉，
                // 它们排的是旧时间线上的时刻。
                halt(true);
                startScore(at);
            } else {
                idle = at;
                emit();
            }
        },
        setScore: next => {
            // 采样模式下换乐谱不该让正在放的那段音频继续跑：这一下多半是
            // "换了个文档"，声音跟着旧文档走会莫名其妙。
            if (audio && playing) {
                halt(true);
            }
            score = next;
            segments = tempoSegments(next);
            duration = Math.max(0, scoreLength(next));
            setEffectBpm(next.bpm);
            syncLanes();
            emit();
        },
        setAudio: buffer => {
            // 同一段音频重复设是空操作：调用方多半是个每次渲染都跑一遍的 effect，
            // 在这里重启播放的话，播着播着自己就断了。
            if (audio === buffer) {
                return;
            }
            // 换模式先把手上在放的东西停干净 —— 不管在放的是乐谱还是另一段音频。
            if (playing) {
                halt(true);
            }
            audio = buffer;
            idleSec = 0;
            audioFrom = 0;
            audioAt = 0;
            emit();
        },
        subscribe: fn => {
            listeners.add(fn);
            fn(snapshot());
            return () => {
                listeners.delete(fn);
            };
        },
        get state() {
            return snapshot();
        },
        levels: () => {
            /*
             * **复用同一张表和同一批读数对象。**
             *
             * 这个函数每帧被调一次，十七条轨就是每帧新建一张 Map 加十七个
             * `{peak, rms}` —— 一秒钟三十次，全是要 GC 收的垃圾，而调用方拿到
             * 之后立刻就读完了。契约上写清楚：**返回的东西只在这一帧有效**。
             */
            const tracks = levelMap;
            tracks.clear();
            for (const [id, lane] of lanes) {
                const read = lane.bus.meter?.read();
                if (read) {
                    tracks.set(id, read);
                }
            }
            /* 总线的表也放进同一张表里，键是总线 id —— 轨道 id 和总线 id 不会撞。 */
            for (const [id, held] of buses) {
                const read = held.bus.meter?.read();
                if (read) {
                    tracks.set(id, read);
                }
            }
            levelOut.master = masterChain().meter?.read() ?? SILENT_LEVEL;
            levelOut.tracks = tracks;
            return levelOut;
        },
        setMetronome: on => {
            metronome = on;
            emit();
        },
        setLooping: on => {
            loopEnabled = on;
            if (audio && playing && source) {
                /*
                 * 播到一半改循环要重新对一次原点：位置算法假定整段播放期间
                 * `loop` 没变过，不重对的话，关掉循环的那一刻播放头会瞬移。
                 */
                audioFrom = audioPositionNow();
                audioAt = ctx().currentTime;
                source.loop = on;
            }
            emit();
        },
        dispose: () => {
            halt(true);
            audio = null;
            for (const lane of lanes.values()) {
                dropLane(lane);
            }
            lanes.clear();
            /* 总线也要收：它们各挂着一条效果链和一个电平表，漏了就一直留在图上。 */
            for (const held of buses.values()) {
                held.bus.dispose();
            }
            buses.clear();
            listeners.clear();
        }
    };
};

/* ======================================================================
 * 试听
 *
 * 键盘要能"按住延音、松开才停"（设计文档 §7.6：那是大部分人唯一会用的
 * 弹奏方式），所以试听不能只是 fire-and-forget。这里维护一张"还按着的音"
 * 的表，按 (乐器, 音高) 唯一 —— 键盘的自动重复一秒能来三十次，不去重的话
 * 一个键就能堆出三十个声部。
 * ==================================================================== */

/** 按住不放的兜底上限。调用方忘了松键（组件卸载、窗口失焦、抛异常）也不会响到关页面。 */
const MAX_HOLD: Seconds = 30;

interface Held {
    voice: Voice;
    guard: ReturnType<typeof setTimeout>;
}

const held = new Map<string, Held>();

/*
 * 所有还可能在响的试听音，包括已经松开、不在 `held` 里的。
 *
 * 不变调的采样器（乐器工坊的「单击」「切片」、鼓组）松键不停 —— 整段采样
 * 放完为止，而它一松键就离开了 `held`。只扫 `held` 的话，关掉工坊时那段长
 * 采样还会一直放下去（#367）。`previewAllOff(true)` 连这里的一起掐掉。
 */
const ringing = new Set<Voice>();


/*
 * 试听只留最近用过的那一个乐器实例。
 *
 * `playerFor` 对合成器和采样器**每次都新建一个**（出厂乐器才有缓存），照着
 * 弹键盘就是一次按键一个播放器，节点只增不减。试听面板同时只对着一个音色，
 * 所以这里存一个、换的时候把旧的放掉。
 */
let previewKey = '';
let previewPlayer: InstrumentPlayer | null = null;
let previewOwned = false;

const previewPlayerFor = (instrument: Instrument): InstrumentPlayer => {
    const key = instrumentKey(instrument);
    if (previewPlayer && previewKey === key) {
        return previewPlayer;
    }
    // 换音色之前先把还按着的音掐掉：它们属于马上要被 dispose 的那个播放器。
    previewAllOff(true);
    if (previewOwned) {
        previewPlayer?.dispose();
    }
    previewPlayer = playerFor(instrument);
    previewOwned = instrument.type === 'synth' || instrument.type === 'sampler';
    previewKey = key;
    return previewPlayer;
};

/**
 * 停掉一个还按着的音。
 *
 * `hard` 为真时是 `steal`（立刻掐掉，带一点淡出）—— 重复按下同一个键时用，
 * 让新的那一下干干净净地接上；为假时是 `release`，走音色自己的 release 段，
 * 那才是"松开琴键"该有的声音。
 */
const stopHeld = (key: string, hard: boolean): void => {
    const entry = held.get(key);
    if (!entry) {
        return;
    }
    held.delete(key);
    clearTimeout(entry.guard);
    const now = ctx().currentTime;
    if (hard) {
        entry.voice.steal(now);
    } else {
        entry.voice.release(now);
    }
};

/**
 * 试听一个音。
 *
 * `duration` 有三种用法：
 *   - **不传** —— 响 450 毫秒自己停。卷帘点音符、和弦面板试听、音色列表
 *     翻页都是这个，也是这个函数一直以来的行为，老调用方不用改；
 *   - **给一个秒数** —— 响那么久自己停；
 *   - **给 `null`** —— 不排松键，一直响到调用方松手（`previewNoteOff`、
 *     或者对返回的 `Voice` 调 `release()`）。屏幕键盘和电脑键盘用这个。
 *
 * 走 `master()` 而不是某条轨道总线 —— 试听不该被那一轨的效果和推子影响，
 * 它回答的是"这个音色是什么声音"。
 *
 * 同一个 (乐器, 音高) 重复按下会先把上一个掐掉，不会堆声部。
 *
 * 返回正在响的那个 `Voice`；乐器的采样还没加载完时返回 `null`（这一下会在
 * 加载完之后补响，仍然可以用 `previewNoteOff` 松掉，只是拿不到句柄）。
 * 调用方可以安全忽略返回值。
 */
export const previewNote = (
    instrument: Instrument,
    pitch: Midi,
    velocity = 100,
    duration: Seconds | null = PREVIEW
): Voice | null => {
    void resume();
    const player = previewPlayerFor(instrument);
    const key = `${previewKey}|${pitch}`;
    stopHeld(key, true);

    const fire = (): Voice | null => {
        const ac = ctx();
        // 加一点点提前量：正好等于 currentTime 的时刻已经排不进当前的渲染量子了。
        const when = ac.currentTime + 0.02;
        // 按住不放的，把上限当成计划时长报给乐器 —— 采样器据此决定要不要循环，
        // 不然一个管风琴按住了也只响到采样放完。
        const voice = player.play(pitch, velocity, when, duration ?? MAX_HOLD, master());
        if (!voice) {
            return null;
        }
        for (const v of ringing) {
            if (v.endsAt <= ac.currentTime) {
                ringing.delete(v);
            }
        }
        ringing.add(voice);
        if (duration !== null) {
            voice.release(when + duration);
            return voice;
        }
        held.set(key, {
            voice,
            guard: setTimeout(() => stopHeld(key, false), MAX_HOLD * 1000)
        });
        return voice;
    };

    if (player.ready) {
        return fire();
    }
    // 采样还在下载：等加载完补响一下，而不是干脆不响。这一下拿不到句柄，
    // 但它照样进 held 表，所以松键、换音色、兜底超时都还管得着它。
    void player.whenReady().then(() => {
        if (previewPlayer === player) {
            fire();
        }
    });
    return null;
};

/** 按下：一直响到 `previewNoteOff`。等于 `previewNote(instrument, pitch, velocity, null)`。 */
export const previewNoteOn = (
    instrument: Instrument, pitch: Midi, velocity = 100
): Voice | null => previewNote(instrument, pitch, velocity, null);

/**
 * 松开：按 (乐器, 音高) 找那个还按着的音，走它的 release 段。
 *
 * 收的是乐器和音高而不是 `previewNoteOn` 返回的 `Voice`，为的是两件事：
 * 键盘的 keydown / keyup 本来就都知道音高、不用再存一份句柄；以及乐器还在
 * 加载时按下的那一下返回的是 `null`，拿句柄的写法会漏掉它、让它一直响到
 * 兜底超时。没找到对应的音就什么都不做，重复调用是安全的。
 */
export const previewNoteOff = (instrument: Instrument, pitch: Midi): void => {
    stopHeld(`${instrumentKey(instrument)}|${pitch}`, false);
};

/**
 * 松开全部。组件卸载、窗口失焦、切换形态时调一下。
 *
 * `hard` 为真时是立刻掐掉而不是自然松开，换音色或者关面板时用。
 */
export const previewAllOff = (hard = false): void => {
    for (const key of [...held.keys()]) {
        stopHeld(key, hard);
    }
    if (hard) {
        const now = ctx().currentTime;
        for (const voice of ringing) {
            voice.steal(now);
        }
        ringing.clear();
    }
};
