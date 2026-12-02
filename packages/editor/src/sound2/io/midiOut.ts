/*
 * sound2 的 Score → 标准 MIDI 文件（.mid）。
 *
 * 导出这一侧（设计文档 §10.3 的「导出 ▾ → MIDI」）。写的是 **format 1**：
 * 一条"总控轨"放速度、拍号、调号，之后一轨一个 MTrk。这是所有 DAW 都认的
 * 摆法 —— 把变速点分散写在各条轨里，理论上也合法，但很多软件只读第一条轨的
 * tempo，曲子进去就变速了。
 *
 * division 固定 480 ticks/四分音符。480 能整除 2/3/4/5/6/8 的常见细分，
 * 三连音（160）和十六分音符（120）都是整数，不会因为取整而越走越偏。
 *
 * 和 io/midiIn.ts 是一对：`parseMidi(writeMidi(score))` 应该把音高、起点、
 * 时值原样带回来（力度会被限幅到 1~127，其余不变）。
 */

import {barToBeats} from '../model/time';
import {flattenAutomation, flattenTrack} from '../model/score';
import type {AutomationKind, Beats, Instrument, Score, Track} from '../model/types';
import {t as i18nT} from '@/i18n';

/** 每个四分音符多少 tick。 */
const DIVISION = 480;

/**
 * 21 个出厂乐器 → 一个有代表性的 GM 音色号。
 *
 * 这是 io/midiIn.ts 里那张 128 → 21 的表的"反过来"。多对一没法真的反过来，
 * 所以每个乐器挑一个最正的 GM 音色（钢琴挑 Acoustic Grand 而不是 Honky-Tonk）。
 * 挑的每一个都满足 `MIDI_INSTRUMENTS[它] === 这个乐器`，所以来回一趟不会走样。
 */
const BUILTIN_TO_GM: readonly number[] = [
    0,    /* 钢琴 → Acoustic Grand */
    4,    /* 电钢琴 → Electric Piano 1 */
    16,   /* 风琴 → Drawbar Organ */
    24,   /* 吉他 → Nylon String Guitar */
    27,   /* 电吉他 → Electric Clean Guitar */
    33,   /* 贝斯 → Electric Bass (finger) */
    45,   /* 拨弦 → Pizzicato Strings */
    42,   /* 大提琴 → Cello */
    57,   /* 长号 → Trombone */
    71,   /* 单簧管 → Clarinet */
    65,   /* 萨克斯 → Alto Sax */
    73,   /* 长笛 → Flute */
    75,   /* 木笛 → Pan Flute */
    70,   /* 巴松管 → Bassoon */
    52,   /* 合唱 → Choir Aahs */
    11,   /* 颤音琴 → Vibraphone */
    10,   /* 音乐盒 → Music Box */
    114,  /* 钢鼓 → Steel Drums */
    12,   /* 马林巴 → Marimba */
    80,   /* 合成主音 → Lead 1 (square) */
    88    /* 合成铺底 → Pad 1 (new age) */
];

/**
 * 18 个打击乐（编号 1~18）→ GM 打击乐音高。
 *
 * 同样是 VM 那张 47 项的 `MIDI_DRUMS` 的反表，每个挑最标准的那个音高
 * （军鼓挑 38 Acoustic Snare，不挑 40 Electric Snare）。
 */
const DRUM_TO_GM: readonly number[] = [
    38,   /* 1 小军鼓 */
    36,   /* 2 大鼓 */
    37,   /* 3 敲边 */
    49,   /* 4 碎音镲 */
    46,   /* 5 开音踩镲 */
    42,   /* 6 闭音踩镲 */
    54,   /* 7 铃鼓 */
    39,   /* 8 拍手 */
    75,   /* 9 响棒 */
    76,   /* 10 木鱼 */
    56,   /* 11 牛铃 */
    80,   /* 12 三角铁 */
    60,   /* 13 邦戈鼓 */
    63,   /* 14 康加鼓 */
    69,   /* 15 沙锤 */
    73,   /* 16 刮瓜 */
    58,   /* 17 颤音棒 */
    71    /* 18 库伊卡 */
];

/** 打击乐固定走第 10 通道（从 0 数是 9），这是 GM 的硬规定。 */
const DRUM_CHANNEL = 9;

/** 有旋律的轨道能用的通道，9 留给鼓。 */
const MELODIC_CHANNELS: readonly number[] = [0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 11, 12, 13, 14, 15];

/* ======================================================================
 * 字节
 * ==================================================================== */

/** 变长量：每字节 7 位，最高位表示"还有下一字节"。 */
const varLen = (value: number): number[] => {
    let v = Math.max(0, Math.round(value));
    const out: number[] = [v & 0x7f];
    v = Math.floor(v / 128);
    while (v > 0) {
        out.unshift((v & 0x7f) | 0x80);
        v = Math.floor(v / 128);
    }
    return out;
};

const utf8 = (s: string): number[] => Array.from(new TextEncoder().encode(s));

/** `<4 字节类型><4 字节长度><内容>`，MThd 和 MTrk 都是这个结构。 */
const chunk = (type: string, body: number[]): number[] => {
    const n = body.length;
    const out: number[] = [
        type.charCodeAt(0), type.charCodeAt(1), type.charCodeAt(2), type.charCodeAt(3),
        (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff
    ];
    // 一首曲子几十万个字节，push(...body) 会把参数摊到栈上直接爆掉。
    for (let i = 0; i < n; i++) {
        out.push(body[i]);
    }
    return out;
};

const meta = (type: number, data: number[]): number[] => [0xff, type, ...varLen(data.length), ...data];

/**
 * 一条待写的事件。
 *
 * `rank` 决定同一 tick 上谁先写：meta 和音色在最前，接着是 note off，最后才是
 * note on —— 反过来的话，同一个音高连着两个音符时，后一个的 note on 会被前一个
 * 的 note off 立刻掐掉。
 */
interface Ev {
    tick: number;
    rank: number;
    data: number[];
}

const toTrackChunk = (events: Ev[]): number[] => {
    const sorted = [...events].sort((a, b) => (a.tick - b.tick) || (a.rank - b.rank));
    const body: number[] = [];
    let at = 0;
    for (const e of sorted) {
        for (const b of varLen(e.tick - at)) {
            body.push(b);
        }
        for (const b of e.data) {
            body.push(b);
        }
        at = e.tick;
    }
    // end of track，规范要求每条 MTrk 都以它结尾。
    for (const b of [0x00, 0xff, 0x2f, 0x00]) {
        body.push(b);
    }
    return chunk('MTrk', body);
};

/* ======================================================================
 * 乐谱 → 事件
 * ==================================================================== */

/**
 * 主音音级 + 大小调 → 调号的升降号数。
 *
 * 五度圈反查。我们的 ScaleMode 比 MIDI 的"大调/小调"多几种，多出来的按听感
 * 归队：多利亚和布鲁斯记成小调，五声和半音阶记成大调 —— MIDI 的调号只影响
 * 别的软件怎么拼写升降号，记错了不会有人听出来。
 */
const sharpsFor = (tonic: number, minor: boolean): number => {
    for (let sf = -7; sf <= 7; sf++) {
        if (((((sf * 7) + (minor ? 9 : 0)) % 12) + 12) % 12 === tonic) {
            return sf;
        }
    }
    return 0;
};

/** 总控轨：速度、拍号、调号。写在 format 1 的第一条 MTrk 里。 */
const conductorTrack = (score: Score): number[] => {
    const events: Ev[] = [{tick: 0, rank: 0, data: meta(0x03, utf8(i18nT('总控')))}];

    const tempos = score.tempoMap.length ? score.tempoMap : [{bar: 0, bpm: score.bpm}];
    for (const t of tempos) {
        const micros = Math.max(1, Math.round(60000000 / Math.max(1, t.bpm)));
        events.push({
            tick: Math.round(barToBeats(score.meter, t.bar) * DIVISION),
            rank: 0,
            data: meta(0x51, [(micros >> 16) & 0xff, (micros >> 8) & 0xff, micros & 0xff])
        });
    }

    const meters = score.meter.length ? score.meter : [{bar: 0, num: 4, den: 4}];
    for (const m of meters) {
        // 分母存 2 的指数；后两个字节是节拍器和三十二分音符数，用规范的默认值。
        const den = Math.max(0, Math.round(Math.log2(Math.max(1, m.den))));
        events.push({
            tick: Math.round(barToBeats(score.meter, m.bar) * DIVISION),
            rank: 0,
            data: meta(0x58, [m.num, den, 24, 8])
        });
    }

    for (const k of score.key) {
        const minor = k.mode === 'minor' || k.mode === 'dorian' || k.mode === 'blues';
        events.push({
            tick: Math.round(barToBeats(score.meter, k.bar) * DIVISION),
            rank: 0,
            data: meta(0x59, [sharpsFor(k.tonic, minor) & 0xff, minor ? 1 : 0])
        });
    }

    return toTrackChunk(events);
};

/**
 * 这条轨是打击乐吗（两种鼓都算）。
 *
 * 打击乐要走 MIDI 的第 10 通道，而且不写 program change —— 通道 10 上的
 * program 选的是"哪一套鼓组"，不是"哪个乐器"。
 */
export const isDrumTrack = (track: Track): boolean =>
    track.instrument.type === 'drums'
    || (track.instrument.type === 'gm' && track.instrument.drums === true);

/**
 * 这条轨该写哪个 GM 音色号。
 *
 * `gm` 轨直接就是它自己的 program —— 128 个音色一一对应，这是最不该丢信息的
 * 一条路。出厂乐器走那张 21 → 128 的反表。合成器和采样器在 MIDI 里没有对应物，
 * 落到大钢琴。
 */
const programOf = (inst: Instrument): number => {
    if (inst.type === 'gm') {
        return inst.program & 0x7f;
    }
    if (inst.type === 'builtin') {
        return (BUILTIN_TO_GM[inst.index] ?? 0) & 0x7f;
    }
    return 0;
};

/** 一条乐谱轨 → 一个 MTrk。 */
const noteTrack = (track: Track, channel: number): number[] => {
    const drums = isDrumTrack(track);
    const events: Ev[] = [{tick: 0, rank: 0, data: meta(0x03, utf8(track.name))}];

    /*
     * 音量和声像写成控制器。
     *
     * `io/midiIn.ts` 读的就是这两个（CC7 / CC10），不写的话一进一出音量全变成
     * 满、声像全归中 —— 一首混好的曲子导出去再导回来就散了。
     *
     * 表情（CC11）这里不写，交给 `writeCurves` —— 有表情曲线的轨道，进来时
     * `volume` 就只装了 CC7（曲线单独存着），出去时两边各写各的正好对上；
     * 没有曲线的轨道进来时 CC7 × CC11 合成了一个 `volume`，出去全记在 CC7 上
     * 就够，再拆回两个是凭空编数。
     */
    /*
     * 静态音量只在**没有音量曲线**时写，理由同下面的声像：两条 CC7 落在同一个
     * tick、rank 也一样，谁在后面全看排序是否稳定。
     */
    if (!flattenAutomation(track).some(c => c.kind === 'volume')) {
        events.push({
            tick: 0, rank: 0,
            data: [0xb0 | channel, 7,
                Math.max(0, Math.min(127, Math.round(track.volume * 127)))]
        });
    }
    /*
     * 静态声像只在**没有声像曲线**时写。
     *
     * 两个都写的话，两条 CC10 落在同一个 tick、rank 也一样，谁在后面全看排序
     * 是否稳定 —— 那就是"导出去的曲子声像有时对有时不对"。
     */
    if (!flattenAutomation(track).some(c => c.kind === 'pan')) {
        events.push({
            tick: 0, rank: 0,
            // 声像 -1~1 → 0~127，64 是正中。和读进来时那个 (v-64)/63 是一对。
            data: [0xb0 | channel, 10,
                Math.max(0, Math.min(127, Math.round(64 + (track.pan * 63))))]
        });
    }

    if (!drums) {
        // The importer stores CC0 (bank MSB) as gm.variant. Reset to bank 0 too,
        // so a later standard/builtin region cannot inherit a previous variant.
        const variant = track.instrument.type === 'gm' ? (track.instrument.variant ?? 0) & 0x7f : 0;
        events.push({tick: 0, rank: 0, data: [0xb0 | channel, 0, variant]});
        events.push({tick: 0, rank: 0, data: [0xc0 | channel, programOf(track.instrument)]});
    } else if (track.instrument.type === 'gm') {
        /*
         * GM 鼓组：通道 10 上的 program change 选的是鼓组（0 标准、8 房间、
         * 16 强力…）。不写的话对面一律用标准鼓组，电子鼓那套就丢了。
         */
        events.push({
            tick: 0, rank: 0,
            data: [0xc0 | channel, track.instrument.program & 0x7f]
        });
    }

    /*
     * 同一音高的两个音符重叠着写出去，读的人是分不清哪个 note off 关的是哪一个的
     * —— MIDI 的 note off 只说音高，不说身份。这里**照原样写**，不去截短：截短是
     * 在改用户的曲子，而重叠本身是合法的、别的软件也这么写。代价是这种音符再读
     * 回来时两个的时值可能互换（起点和音高不受影响），实测在 Windows 自带的三个
     * MIDI 文件里占 0~2%。
     */
    /*
     * 音符走 `flattenTrack()`：轨道里装的是片段，音符的 start 是相对片段开头的，
     * 而且 `repeat` 要展开成实打实的音符 —— MIDI 文件里没有"这一段重复 8 遍"这种
     * 东西，循环 8 遍就得写 8 遍。播放、离线渲染、导出积木用的是同一个函数，所以
     * 导出的 .mid 和听到的一致（ARRANGE-SPEC 铁律 2）。
     */
    /*
     * 曲中换乐器。
     *
     * 片段可以自己指定音色（`Region.instrument`，MIDI 曲中换乐器就是这么导进来
     * 的），所以 program change **不能只在 0 tick 写一次** —— 那样导出去的文件
     * 里后半段会用错的音色，而它本来就是从一个这样的文件读进来的。
     *
     * 走摊平之后的音符：每个音符都带着它该用的音色，音色和上一个不一样就在它
     * 之前补一条 0xCn。`rank: 0` 保证它排在同一 tick 的 note on 前面。
     */
    let lastProgram = programOf(track.instrument);
    let lastVariant = track.instrument.type === 'gm' ? (track.instrument.variant ?? 0) & 0x7f : 0;
    for (const note of flattenTrack(track)) {
        const inst = note.instrument;
        if ((!drums && (inst.type === 'gm' || inst.type === 'builtin')) ||
            (drums && (inst.type === 'drums' || (inst.type === 'gm' && inst.drums)))) {
            const want = programOf(inst);
            const variant = !drums && inst.type === 'gm' ? (inst.variant ?? 0) & 0x7f : 0;
            if (want !== lastProgram || variant !== lastVariant) {
                const tick = Math.max(0, Math.round(note.start * DIVISION));
                if (!drums) events.push({tick, rank: 0, data: [0xb0 | channel, 0, variant]});
                events.push({tick, rank: 0, data: [0xc0 | channel, want]});
                lastProgram = want;
                lastVariant = variant;
            }
        }
        /*
         * 两种鼓的 `pitch` 含义不一样，只有出厂那套要翻译。
         *
         * 出厂打击乐存的是 1~18 的 Scratch 鼓号，要过一遍 `DRUM_TO_GM`；
         * GM 鼓组存的**已经是 GM 键号**（35~81），再翻一次就全错位了 ——
         * 底鼓 36 会被当成 18 号鼓越界，落到表尾去。
         */
        const pitch = drums && inst.type === 'drums'
            ? DRUM_TO_GM[Math.min(18, Math.max(1, Math.round(note.pitch))) - 1]
            : Math.min(127, Math.max(0, Math.round(note.pitch)));
        const velocity = Math.min(127, Math.max(1, Math.round(note.velocity)));
        const on = Math.max(0, Math.round(note.start * DIVISION));
        // 至少 1 tick：零长音符在别的软件里会被当成没关掉的挂音。
        const off = Math.max(on + 1, Math.round((note.start + note.length) * DIVISION));
        events.push({tick: on, rank: 2, data: [0x90 | channel, pitch, velocity]});
        events.push({tick: off, rank: 1, data: [0x80 | channel, pitch, 0x40]});
    }

    writeCurves(events, track, channel);
    return toTrackChunk(events);
};

/**
 * 演奏曲线 → 弯音、CC、触后消息。
 *
 * 曲线在我们这里是**折线**，在 MIDI 里是一串阶跃值，所以每一段都要补出中间点
 * ——不补的话一段一秒的滑音在别的软件里就是"咔"一下跳过去。按 tick 补，
 * `CURVE_TICKS` 一个点，这个密度和多数 DAW 导出来的差不多。
 *
 * 弯音范围写成 RPN 0（一组 CC101/100/6），只在开头写一次。不写的话对面按默认
 * ±2 半音解释，一条 ±12 的滑音会缩成六分之一。
 */
const writeCurves = (events: Ev[], track: Track, channel: number): void => {
    for (const curve of flattenAutomation(track)) {
        const points = curve.points;
        if (!points.length) {
            continue;
        }
        if (curve.kind === 'bend') {
            const range = Math.max(1, Math.min(48, Math.round(curve.bendRange ?? 2)));
            events.push({tick: 0, rank: 0, data: [0xb0 | channel, 101, 0]});
            events.push({tick: 0, rank: 0, data: [0xb0 | channel, 100, 0]});
            events.push({tick: 0, rank: 0, data: [0xb0 | channel, 6, range]});
        }
        let prev = points[0];
        emitCurvePoint(events, curve.kind, channel, prev.at, prev.value);
        for (let i = 1; i < points.length; i++) {
            const point = points[i];
            const span = point.at - prev.at;
            const steps = span > 0 && Math.abs(point.value - prev.value) > 1 / 256
                ? Math.min(CURVE_MAX_STEPS, Math.max(1, Math.ceil((span * DIVISION) / CURVE_TICKS)))
                : 1;
            for (let k = 1; k <= steps; k++) {
                const f = k / steps;
                emitCurvePoint(
                    events, curve.kind, channel,
                    prev.at + (span * f), prev.value + ((point.value - prev.value) * f)
                );
            }
            prev = point;
        }
    }
};

/** 补点的间隔，tick。480 分度下 24 tick = 1/20 拍。 */
const CURVE_TICKS = 24;

/** 一段折线最多补多少个点。防的是一条横跨整首曲子的缓慢渐变写出几万条消息。 */
const CURVE_MAX_STEPS = 512;

/** 一个控制点写成一条消息。`rank: 0` 让它排在同 tick 的音符前面。 */
const emitCurvePoint = (
    events: Ev[], kind: AutomationKind, channel: number, at: Beats, value: number
): void => {
    const tick = Math.max(0, Math.round(at * DIVISION));
    const cc = Math.max(0, Math.min(127, Math.round(value * 127)));
    switch (kind) {
    case 'bend': {
        // 14 位，低 7 位在前，8192 是正中。和 io/midiIn.ts 那个 /8192 是一对。
        const raw = Math.max(0, Math.min(16383, Math.round(8192 + (value * 8191))));
        events.push({tick, rank: 0, data: [0xe0 | channel, raw & 0x7f, (raw >> 7) & 0x7f]});
        break;
    }
    case 'modulation':
        events.push({tick, rank: 0, data: [0xb0 | channel, 1, cc]});
        break;
    case 'expression':
        events.push({tick, rank: 0, data: [0xb0 | channel, 11, cc]});
        break;
    case 'pressure':
        events.push({tick, rank: 0, data: [0xd0 | channel, cc]});
        break;
    case 'pan':
        // 曲线是 0~1（0.5 居中），CC10 是 0~127（64 居中）—— 同一套刻度，
        // 上面那个 `cc` 直接就是要写的值，不用再折算一次。
        events.push({tick, rank: 0, data: [0xb0 | channel, 10, cc]});
        break;
    case 'volume':
        events.push({tick, rank: 0, data: [0xb0 | channel, 7, cc]});
        break;
    }
};

/**
 * 把一份乐谱写成标准 MIDI 文件的字节。
 *
 * format 1、division 480。第一条 MTrk 是总控轨（速度/拍号/调号），之后每条
 * `Score.tracks` 一条 MTrk，各带轨道名和音色（program change）。
 *
 * 通道分配：鼓轨一律第 10 通道（GM 的规定），其余轨按顺序占 0~8、10~15，超过
 * 15 条轨就从头绕回去 —— 绕回去的两条轨会共用一个通道的音色，是这个格式本身
 * 的上限，不是这里偷懒。
 *
 * 力度会被限到 1~127（0 在 MIDI 里等于关音），音高限到 0~127。除此之外音高、
 * 起点、时值都按 1/480 拍取整原样保留。
 *
 * 片段会被 `flattenTrack()` 摊平：`repeat` 展开成真的音符，超出片段长度的音符
 * 按边界截短（和听到的一致）。所以来回一趟（导出再导入）之后，片段结构会变成
 * "一轨一个从 0 开始的大片段" —— 音乐一样，编曲台上的分块没了。
 *
 * @param score 要导出的乐谱。静音/独奏状态不影响导出 —— 导出的是曲子，不是当前
 *              听到的那个混音。
 * @returns 可以直接存成 .mid 的字节。
 */
export const writeMidi = (score: Score): Uint8Array => {
    const tracks = score.tracks;
    const chunks: number[][] = [conductorTrack(score)];
    let melodic = 0;
    for (const track of tracks) {
        const channel = isDrumTrack(track)
            ? DRUM_CHANNEL
            : MELODIC_CHANNELS[melodic++ % MELODIC_CHANNELS.length];
        chunks.push(noteTrack(track, channel));
    }

    const count = chunks.length;
    const header = chunk('MThd', [
        0x00, 0x01,                                   /* format 1 */
        (count >> 8) & 0xff, count & 0xff,            /* 轨道数（含总控轨） */
        (DIVISION >> 8) & 0xff, DIVISION & 0xff
    ]);

    let size = header.length;
    for (const c of chunks) {
        size += c.length;
    }
    const out = new Uint8Array(size);
    out.set(header, 0);
    let at = header.length;
    for (const c of chunks) {
        out.set(c, at);
        at += c.length;
    }
    return out;
};
