/*
 * 标准 MIDI 文件（.mid）→ sound2 的 Score。
 *
 * 这是"导入"这一侧：拖一个 .mid 进来，轨道、乐器、音符、变速点、拍号、调号
 * 全部落进我们的数据模型（设计文档 §7.6）。反过来那一侧在 io/midiOut.ts。
 *
 * 三件事值得先说清楚，因为它们决定了这份代码为什么长这样：
 *
 * 1. **running status**。MIDI 文件里连续同类型的事件会省掉状态字节（一串同通道
 *    的音符只写一次 0x9n），这不是异常而是常态。不处理的话，第二个音符的音高
 *    字节会被当成状态字节，之后整条轨道全是垃圾。
 *
 * 2. **一个 MTrk 里可以有多个通道**（format 0 更是所有东西挤在一条轨里），所以
 *    我们按 (MTrk 序号, 通道号) 分组，一组一条 Track，而不是一个 MTrk 一条。
 *
 * 3. **时间单位**。MIDI 的 division 是"一个四分音符多少 tick"，而我们的 Beats
 *    正好就是四分音符，所以 `beats = ticks / division`，没有别的换算。变速点
 *    只影响秒数，不影响拍数 —— 这正是 model/time.ts 那套东西成立的前提。
 *
 * 4. **片段**。我们的轨道里装的是片段不是音符（ARRANGE-SPEC §1），而 MIDI 里
 *    没有片段这个概念。所以**一条 MIDI 轨 = 一个片段**，从第一个音符所在的那条
 *    小节线开始，长到盖住最后一个音符。不去猜乐句边界自动切分：切错的地方用户
 *    得一个个拖回来，比"一整块"还麻烦。想分段，进编曲台自己切（`splitRegion`）。
 */

import {barToBeats, beatsToBar} from '../model/time';
import {defaultBankId, gmName, hasPreset} from '../audio/soundfont';
import {DEFAULT_BEND_RANGE, automationRest, defaultTrackEffects} from '../model/score';
import type {
    Automation, AutomationKind, AutomationPoint, Beats, Instrument, KeyChange, MeterChange,
    Note, Region, Score, TempoChange, Track
} from '../model/types';
import {t as i18nT, tm} from '@/i18n';

/* ======================================================================
 * GM 映射表
 * ==================================================================== */

/** 打击乐通道。MIDI 规范里是第 10 通道，从 0 数就是 9。 */
const DRUM_CHANNEL = 9;

/* ======================================================================
 * 字节流
 * ==================================================================== */

interface Cursor {
    readonly data: Uint8Array;
    at: number;
}

const byte = (c: Cursor): number => {
    if (c.at >= c.data.length) {
        throw new Error(i18nT('MIDI 文件在读取完成前已结束'));
    }
    return c.data[c.at++];
};

const uint16 = (c: Cursor): number => (byte(c) << 8) | byte(c);

// 位移到 32 位会变成负数，所以最高一段用乘法。
const uint32 = (c: Cursor): number =>
    (byte(c) * 0x1000000) + (byte(c) << 16) + (byte(c) << 8) + byte(c);

/**
 * 变长量（variable-length quantity）：每字节 7 位数据，最高位是"还有下一字节"。
 *
 * 上限卡 4 字节 —— MIDI 规范就是这么规定的，不卡的话一段坏数据能把这里变成
 * 死循环。
 */
const varLen = (c: Cursor): number => {
    let value = 0;
    for (let i = 0; i < 4; i++) {
        const b = byte(c);
        value = (value << 7) | (b & 0x7f);
        if ((b & 0x80) === 0) {
            return value;
        }
    }
    throw new Error(i18nT('MIDI 数据已损坏：变长量超过 4 字节'));
};

/*
 * MIDI 文件里的文本**没有编码字段**。规范只说 ASCII，而现实中的文件里塞的是
 * 作者本地代码页的字节：日本做的曲子是 Shift-JIS，国内的是 GBK，欧洲的是
 * windows-1252。一律按 UTF-8 解的话，非 ASCII 的轨道名就是一串问号方块。
 *
 * 顺序是「UTF-8 严格解 → 解不通再挨个猜」。猜的时候判据不是"能不能解"
 * （windows-1252 任何字节都能解，永远成功），而是**解出来的字长什么样**：
 * 替换字符和控制字符扣分，汉字假名和可打印 ASCII 加分。
 */
const TEXT_ENCODINGS = ['shift_jis', 'gbk', 'big5', 'windows-1252'];

/** 一段解码结果有多"像话"。越大越像。 */
const textScore = (s: string): number => {
    let score = 0;
    for (const ch of s) {
        const code = ch.codePointAt(0) ?? 0;
        if (code === 0xfffd) {
            score -= 12;              // 替换字符：解错了才会出现，罚重一点
        } else if (code < 0x20) {
            score -= 4;               // 控制字符：填充，或者解错
        } else if (code < 0x7f) {
            score += 2;               // 可打印 ASCII
        } else if (
            (code >= 0x3040 && code <= 0x30ff) ||   // 平假名 / 片假名
            (code >= 0x4e00 && code <= 0x9fff) ||   // 汉字
            (code >= 0xac00 && code <= 0xd7af)      // 谚文
        ) {
            score += 3;
        } else if (code >= 0xe000 && code <= 0xf8ff) {
            score -= 8;               // 私用区：几乎一定是解错了
        }
    }
    return score;
};

/** 猜编码解一段字节。全 ASCII 时直接走 UTF-8，省掉后面几次解码。 */
const decodeBytes = (slice: Uint8Array): string => {
    let ascii = true;
    for (let i = 0; i < slice.length; i++) {
        if (slice[i] >= 0x80) {
            ascii = false;
            break;
        }
    }
    if (ascii) {
        return new TextDecoder('utf-8').decode(slice);
    }
    /*
     * **UTF-8 严格解得通就是 UTF-8，不再比分。**
     *
     * 多字节 UTF-8 的字节结构很严（前导字节决定后面跟几个 10xxxxxx），一段
     * Shift-JIS 或 GBK 的字节碰巧凑成合法 UTF-8 的概率极低。反过来却常有：
     * UTF-8 的「小号」六个字节按 Shift-JIS 能解成三个汉字「蟆丞捷」，按"汉字
     * 多就是对"的打分法反而赢了 —— 这正是上一版踩的坑。
     */
    try {
        return new TextDecoder('utf-8', {fatal: true}).decode(slice);
    } catch {
        /* 不是合法 UTF-8，往下猜。 */
    }
    let best = '';
    let bestScore = -Infinity;
    for (const enc of TEXT_ENCODINGS) {
        let out: string;
        try {
            out = new TextDecoder(enc).decode(slice);
        } catch {
            continue;                 // 这个浏览器不认这种编码
        }
        const score = textScore(out);
        if (score > bestScore) {
            bestScore = score;
            best = out;
        }
    }
    return best;
};

const text = (c: Cursor, n: number): string => {
    const slice = c.data.subarray(c.at, c.at + n);
    c.at += n;
    // 控制字符（有些软件在轨道名里塞 \0 填充）会让界面上出现看不见的空格。
    return decodeBytes(slice).replace(/[\u0000-\u001f]/g, '').trim();
};

/* ======================================================================
 * 事件收集
 * ==================================================================== */

/** 一个还在 tick 单位上的音符。end 会在遇到 note off 时被改写。 */
interface RawNote {
    track: number;
    channel: number;
    pitch: number;
    velocity: number;
    start: number;
    end: number;
    /** 这个音符发声时该通道的 GM 音色号。 */
    program: number;
    /**
     * 这个音符发声时该通道选的**变体**（bank select MSB，CC0）。
     *
     * 0 是标准那一档。音色库普遍在变体 bank 上另放一批音色（MuseScore 的
     * 尤克里里在 bank 8 program 24），`Instrument.variant` 就是它。
     */
    variant: number;
}

interface Parsed {
    notes: RawNote[];
    tempos: {tick: number; bpm: number}[];
    meters: {tick: number; num: number; den: number}[];
    keys: {tick: number; sf: number; minor: boolean}[];
    names: Map<number, string>;
    /**
     * 每个 (MTrk, 通道) 的混音状态，从控制器消息里攒出来的。
     *
     * 只收**整条轨道说得通**的那几个：音量、表情、声像、混响发送量。它们在
     * 我们的模型里对应 `Track.volume` / `Track.pan` / 效果链上那个混响的干湿比，
     * 是真的能落地的。曲子中途拉推子、摇声像这种自动化没有地方放，取**第一个值**
     * （多数文件在开头设一次就不动了）。
     */
    mix: Map<string, {
        volume?: number; expression?: number; pan?: number; reverb?: number;
    }>;
    /**
     * 每个 (MTrk, 通道) 的演奏曲线，还在 tick 单位上。
     *
     * 弯音、揉弦、表情、触后这些**逐点变化**的东西归这里，`mix` 只管开头设一次
     * 就不动的静态值。同一个 CC11 两边都会看到：值从头到尾没变过的进 `mix`
     * （折进 `Track.volume`），变过的进这里（变成一条 `Automation`）。
     */
    curves: Map<string, Map<AutomationKind, {tick: number; value: number}[]>>;
    /** 每个 (MTrk, 通道) 从 RPN 0 读到的弯音范围，半音。没写就没有这一项。 */
    bendRange: Map<string, number>;
    /**
     * 读到了但模型里没地方放的东西，只用来给 `parseMidiWithReport` 交代。
     *
     * `unknown` 是**具体哪几个控制器号** —— 只报一个数字的话用户没法判断要不要
     * 在意。"2 条没对应参数"可能是两条无关紧要的复位，也可能是整条滤波器扫频。
     */
    ignored: {controllers: number; dangling: number; unknown: Set<number>};
}

/* 认得的控制器号。别的都归到"没地方放"里去。 */
const CC_MODULATION = 1;
const CC_DATA_MSB = 6;
const CC_VOLUME = 7;
const CC_PAN = 10;
const CC_EXPRESSION = 11;
const CC_DATA_LSB = 38;
const CC_SUSTAIN = 64;
const CC_REVERB = 91;
const CC_BANK_MSB = 0;
const CC_BANK_LSB = 32;
const CC_RESET = 121;

/**
 * 常见控制器的中文名，只给**没导入**的那些报错用。
 *
 * 不求全 —— 认得的那些根本走不到这张表；这里只是让"CC74"变成"亮度"，好让
 * 用户一眼看出跳过的是不是要紧的东西。表里没有的原样写号。
 */
const CC_NAMES: Record<number, string> = {
    2: tm('气息'), 4: tm('脚踏'), 5: tm('滑音时间'), 8: tm('平衡'), 65: tm('滑音开关'), 66: tm('保持'),
    67: tm('弱音踏板'), 68: tm('连奏'), 71: tm('共鸣'), 72: tm('释音时间'), 73: tm('起音时间'),
    74: tm('亮度'), 75: tm('衰减时间'), 76: tm('颤音速率'), 77: tm('颤音深度'), 78: tm('颤音延迟'),
    84: tm('滑音起始音'), 92: tm('颤音发送'), 93: tm('合唱发送'), 94: tm('延迟发送'), 95: tm('相位发送'),
    98: 'NRPN LSB', 99: 'NRPN MSB', 120: tm('全部静音'), 123: tm('全部音符关'),
    126: tm('单音模式'), 127: tm('复音模式')
};
const CC_RPN_LSB = 100;
const CC_RPN_MSB = 101;

/**
 * 记一个控制点。
 *
 * 和前一个点值相同就不记 —— MIDI 里连续发同一个值极常见（弯音回中之后
 * 每隔几 tick 再发一个 8192），全记下来一条曲线能有上万个点，而它们对
 * 插值结果没有任何影响。真正的抽稀在 `thinCurve` 里，这里只是先把最廉价
 * 的一类去掉，免得解析阶段就吃掉几十兆内存。
 */
const pushCurve = (
    out: Parsed, key: string, kind: AutomationKind, tick: number, value: number
): void => {
    let byKind = out.curves.get(key);
    if (!byKind) {
        byKind = new Map();
        out.curves.set(key, byKind);
    }
    const points = byKind.get(kind);
    if (!points) {
        byKind.set(kind, [{tick, value}]);
        return;
    }
    const last = points[points.length - 1];
    // 同一时刻改主意了（同 tick 连发两个值）：改写而不是追加。
    if (last.tick === tick) {
        last.value = value;
        return;
    }
    const prev = points.length >= 2 ? points[points.length - 2] : undefined;
    if (last.value === value && prev?.value === value) {
        /*
         * 已经是一段平的了，把这一段的**末端**往后拉，而不是再追加一个点。
         *
         * 不能直接丢掉：一段"保持"必须留下起点和终点两个点，否则后面一个
         * 突变会从这段的起点开始插值 —— 本该是十个 tick 内的急转，变成横跨
         * 整段保持的缓慢滑音。
         */
        last.tick = tick;
        return;
    }
    points.push({tick, value});
};

/**
 * 读一条 MTrk。
 *
 * `endAt` 是这个 chunk 声明的结束位置 —— 一律以它为准，不以"读到 end of track
 * 事件"为准，因为有的文件在 end of track 后面还塞了填充字节。
 */
const parseTrack = (c: Cursor, endAt: number, track: number, out: Parsed): void => {
    let tick = 0;
    let status = 0;
    // 每个通道当前的音色，默认 0（大钢琴）。program change 只影响它之后的音符。
    const programs = new Uint8Array(16);
    /*
     * 每个通道当前选的变体（bank select MSB）。
     *
     * MIDI 规范里 bank select 是**在 program change 之前发**的，两条一起才确定
     * 一个音色。所以这里只记着，真正定音色的是下面那个 0xCn。
     */
    const banks = new Uint8Array(16);
    // key = 通道 * 128 + 音高。同一个键可能同时开着好几个音（叠奏），所以是数组。
    const open = new Map<number, RawNote[]>();
    /*
     * 延音踏板。踩着的时候松键**不结束音符**，要等抬踏板。
     *
     * 这是控制器里唯一能真正落进音符本身的一个：踏板改的是音符的长度，而长度
     * 我们有地方放。不处理的话，用踏板写的钢琴谱导进来会变成一串短促的断奏，
     * 和原曲完全两个东西。
     */
    const held = new Map<number, RawNote[]>();
    const pedal = new Uint8Array(16);
    /* 每个通道当前选中的 RPN 号（MSB<<7 | LSB）。只有 0 号（弯音范围）我们认。 */
    const rpn = new Int16Array(16).fill(-1);

    /** 抬踏板：把这条通道上被踏板拖着的音符统统关掉。 */
    const liftPedal = (channel: number, at: number): void => {
        for (const [key, list] of held) {
            if (Math.floor(key / 128) !== channel) {
                continue;
            }
            for (const note of list) {
                note.end = Math.max(note.start + 1, at);
            }
            held.delete(key);
        }
    };

    while (c.at < endAt) {
        tick += varLen(c);
        let head = byte(c);
        if (head < 0x80) {
            // running status：状态字节被省了，沿用上一条，并且把刚读的这个字节
            // 退回去当数据字节。
            if (status === 0) {
                throw new Error(i18nT('MIDI 数据已损坏：第一条事件缺少状态字节'));
            }
            c.at--;
            head = status;
        }

        if (head === 0xff) {
            status = 0;   // meta 事件会清掉 running status
            const type = byte(c);
            const len = varLen(c);
            const body = c.at;
            switch (type) {
            case 0x03:
                // 轨道名。format 0 里这条描述的是整个文件，我们照样拿来用。
                out.names.set(track, text(c, len));
                break;
            case 0x51: {
                const micros = (byte(c) << 16) | (byte(c) << 8) | byte(c);
                if (micros > 0) {
                    out.tempos.push({tick, bpm: 60000000 / micros});
                }
                break;
            }
            case 0x58: {
                const num = byte(c);
                const den = 1 << byte(c);   // 分母存的是 2 的指数
                if (num > 0 && den > 0) {
                    out.meters.push({tick, num, den});
                }
                break;
            }
            case 0x59: {
                const sf = (byte(c) << 24) >> 24;   // 有符号：-7~7 个升降号
                out.keys.push({tick, sf, minor: byte(c) === 1});
                break;
            }
            default:
                break;
            }
            // 不管上面读了多少，一律按声明的长度跳过：认识的事件也可能比我们
            // 想的长（规范允许），不认识的更不能猜。
            c.at = body + len;
        } else if (head === 0xf0 || head === 0xf7) {
            status = 0;
            /*
             * SysEx：跳过声明的长度。
             *
             * **不能写成 `c.at += varLen(c)`。** JS 的 `+=` 先取左边的旧值，再算
             * 右边 —— 而 `varLen(c)` 会把 `c.at` 往前推。结果是"旧位置 + 长度"，
             * 正好少走了长度字段本身那几个字节，从这一条起整条轨道全部错位：
             * 之后的数据字节被当成状态字节和 delta 读，tick 会累加出天文数字。
             *
             * 实测 One Last Kiss（12 条 SysEx）导进来变成 3236 小节、第一个音落在
             * 第 12475 拍，就是这一行。
             */
            const skip = varLen(c);
            c.at += skip;
        } else {
            status = head;
            const kind = head & 0xf0;
            const channel = head & 0x0f;
            if (kind === 0x90 || kind === 0x80) {
                const pitch = byte(c) & 0x7f;
                const velocity = byte(c) & 0x7f;
                const key = (channel * 128) + pitch;
                // velocity 为 0 的 note on 就是 note off —— running status 能一路
                // 用下去全靠这个约定，真实文件里比 0x8n 还常见。
                if (kind === 0x90 && velocity > 0) {
                    const note: RawNote = {
                        track, channel, pitch, velocity,
                        start: tick, end: tick,
                        program: programs[channel], variant: banks[channel]
                    };
                    const list = open.get(key);
                    if (list) {
                        list.push(note);
                    } else {
                        open.set(key, [note]);
                    }
                    out.notes.push(note);
                } else {
                    const list = open.get(key);
                    const note = list && list.length ? list.shift() : null;
                    if (note) {
                        // 至少留一个 tick：零长音符在卷帘上是看不见也点不着的。
                        note.end = Math.max(tick, note.start + 1);
                        if (pedal[channel]) {
                            /*
                             * 踏板踩着：先按松键的时刻收尾，但把它挂进 `held`。
                             * 抬踏板时再改写成那一刻 —— 中途踏板一直没抬（文件
                             * 结束了）的话，这个值就是它，不会变成一个永远不结束
                             * 的音。
                             */
                            const rest = held.get(key);
                            if (rest) {
                                rest.push(note);
                            } else {
                                held.set(key, [note]);
                            }
                        }
                    }
                }
            } else if (kind === 0xc0) {
                programs[channel] = byte(c) & 0x7f;
            } else if (kind === 0xd0) {
                // 通道触后：整条通道一个值，正好是 'pressure' 曲线的形状。
                pushCurve(out, `${track}:${channel}`, 'pressure', tick, (byte(c) & 0x7f) / 127);
            } else if (kind === 0xb0) {
                const controller = byte(c) & 0x7f;
                const value = byte(c) & 0x7f;
                const key = `${track}:${channel}`;
                const seen = out.mix.get(key) ?? {};
                switch (controller) {
                case CC_MODULATION:
                    pushCurve(out, key, 'modulation', tick, value / 127);
                    break;
                case CC_RPN_MSB:
                    rpn[channel] = (rpn[channel] & 0x7f) | (value << 7);
                    break;
                case CC_RPN_LSB:
                    rpn[channel] = (rpn[channel] & 0x3f80) | value;
                    break;
                case CC_DATA_MSB:
                    /*
                     * RPN 0 是弯音范围，单位半音。只认它一个 —— 别的 RPN
                     * （调音、粗调）在我们的合成器上没有对应的旋钮。
                     *
                     * LSB 是"再加几音分"，我们按半音存曲线，忽略它带来的误差
                     * 最多 1/100 个半音。
                     */
                    if (rpn[channel] === 0) {
                        out.bendRange.set(key, Math.max(1, Math.min(48, value)));
                    }
                    break;
                case CC_DATA_LSB:
                    break;
                case CC_VOLUME:
                    /*
                     * 音量两边都记一份，和表情、声像同一个套路：这里进 `mix`
                     * （第一个值，折进 `Track.volume`），同时进曲线。
                     * `buildTracks` 最后决定用哪一份 —— 全曲没动过就是个静态
                     * 推子，动过就留成曲线。
                     *
                     * 上一版这里写着"曲中拉推子是自动化，模型里没有地方放"——
                     * 现在有了（`AutomationKind` 的 `'volume'`）。
                     */
                    if (seen.volume === undefined) {
                        seen.volume = value;
                        out.mix.set(key, seen);
                    }
                    pushCurve(out, key, 'volume', tick, value / 127);
                    break;
                case CC_EXPRESSION:
                    /*
                     * 表情两边都记一份：这里进 `mix`（第一个值，折进轨道音量），
                     * 同时进曲线。`buildTracks` 最后决定用哪一份 —— 全曲没变过
                     * 就当它是个静态音量，变过就留成曲线并把轨道音量还原成只看
                     * CC7，免得同一份衰减被乘两遍。
                     */
                    if (seen.expression === undefined) {
                        seen.expression = value;
                        out.mix.set(key, seen);
                    }
                    pushCurve(out, key, 'expression', tick, value / 127);
                    break;
                case CC_PAN:
                    /*
                     * 声像两边都记一份，和表情同一个套路：这里进 `mix`（第一个
                     * 值，折进 `Track.pan`），同时进曲线。`buildTracks` 最后决定
                     * 用哪一份 —— 全曲没动过就是个静态推子，动过就留成曲线。
                     *
                     * 上一版只记第一个值，中途摇声像的段落全都丢了。
                     */
                    if (seen.pan === undefined) {
                        seen.pan = value;
                        out.mix.set(key, seen);
                    }
                    pushCurve(out, key, 'pan', tick, value / 127);
                    break;
                case CC_REVERB:
                    /*
                     * 混响发送量。GM 的合成器自己有一级混响，文件用这个控制器
                     * 说"这条轨要多少空间感"；我们把它折成轨道效果链上那个混响
                     * 的干湿比（合成器自带那一级是关掉的，见 audio/soundfont.ts）。
                     *
                     * 和音量声像一样只记第一个值：曲中改混响发送量的文件极少，
                     * 而模型里没有地方放这条自动化。
                     */
                    if (seen.reverb === undefined) {
                        seen.reverb = value;
                        out.mix.set(key, seen);
                    }
                    break;
                case CC_SUSTAIN:
                    // 64 以上算踩下，这是 MIDI 规范里开关类控制器的分界。
                    if (value >= 64) {
                        pedal[channel] = 1;
                    } else if (pedal[channel]) {
                        pedal[channel] = 0;
                        liftPedal(channel, tick);
                    }
                    break;
                case CC_BANK_MSB:
                    /*
                     * Bank select MSB：选**变体音色**。
                     *
                     * GM 只规定了 128 个标准音色，音色库普遍在变体 bank 上另放
                     * 一批（尤克里里、教堂钟、管风琴的表情版…）。上一版没地方放
                     * 它，只能算成"没对应参数"；现在 `Instrument.variant` 就是它。
                     *
                     * 只记不用：MIDI 规范里 bank select 发在 program change 之前，
                     * 两条一起才定一个音色，所以真正落地在下面那个 0xCn。
                     */
                    banks[channel] = value;
                    break;
                case CC_BANK_LSB:
                    /*
                     * Bank select LSB。
                     *
                     * GM2 / GS 用 MSB 选变体、LSB 恒为 0；XG 反过来用 LSB。我们的
                     * `variant` 对应的是 SoundFont 的 bankMSB，所以只认 MSB ——
                     * **但也不算"没对应参数"**：现实中它几乎总是 0，报出来只会让人
                     * 以为丢了东西。真的非零时才计数。
                     */
                    if (value !== 0) {
                        out.ignored.controllers++;
                    }
                    break;
                case CC_RESET:
                    /*
                     * 控制器复位（CC121）：把这条通道的连续控制器打回默认值。
                     *
                     * 老老实实照做 —— 在这一刻给每条曲线补一个静止值的点。多数
                     * 文件把它发在 tick 0 当初始化，那时补的点和默认值一样，等于
                     * 没发生；但曲子中途发的话，不补就是"复位之后揉弦还在抖"。
                     *
                     * 弯音不在这里管：它有自己的 0xEn 消息，而 CC121 对它的影响
                     * 各家实现不一致，宁可不动。
                     */
                    for (const kind of ['modulation', 'expression', 'pressure', 'pan'] as const) {
                        if (out.curves.get(key)?.has(kind)) {
                            pushCurve(out, key, kind, tick, automationRest(kind));
                        }
                    }
                    break;
                default:
                    out.ignored.controllers++;
                    out.ignored.unknown.add(controller);
                    break;
                }
            } else if (kind === 0xe0) {
                /*
                 * 弯音是 14 位的，低 7 位在前。8192 是正中，往两边各 8192/8191。
                 * 除以 8192 存成 −1..1，实际几个半音由 `bendRange` 决定。
                 */
                const lsb = byte(c) & 0x7f;
                const msb = byte(c) & 0x7f;
                const raw = ((msb << 7) | lsb) - 8192;
                pushCurve(out, `${track}:${channel}`, 'bend', tick,
                    Math.max(-1, raw / 8192));
            } else if (kind === 0xa0) {
                /*
                 * 复音触后：每个键各有各的压力值，而我们的曲线是**整条通道**
                 * 一条。按通道合成一条，取当前这一下的值 —— 真的按键分开表现
                 * 触后的文件极少，而合成器那一侧也只吃通道压力。
                 */
                c.at += 1;
                pushCurve(out, `${track}:${channel}`, 'pressure', tick, (byte(c) & 0x7f) / 127);
            } else {
                // 0xf1~0xf6 这些实时消息不该出现在文件里。碰上了说明这条轨道
                // 已经对不齐了，丢掉剩下的部分而不是丢掉整个文件。
                break;
            }
        }
    }

    // 收尾：没等到 note off 的音符按轨道结束时刻关掉。
    for (const list of open.values()) {
        for (const note of list) {
            note.end = Math.max(tick, note.start + 1);
            out.ignored.dangling++;
        }
    }
};

/* ======================================================================
 * 拼成 Score
 * ==================================================================== */

let seq = 0;
const noteId = (): string => `m${(seq += 1).toString(36)}`;

/** 抹掉浮点残渣：480 分之一拍的位置换算完会带一串 0.0000000001。 */
const tidy = (beats: number): Beats => Math.round(beats * 1e6) / 1e6;

/**
 * 换乐器切出来的片段最短这么长。
 *
 * 有的文件会在同一个位置连发好几个 program change，中间夹着一两个音符 ——
 * 不给下限的话会切出长度为 0 的片段，那种片段在编曲台上是一条看不见也点不着
 * 的线。1/4 拍和 `model/score.ts` 的 `MIN_REGION_LENGTH` 一致。
 */
const MIN_SEGMENT: Beats = 1 / 4;

/**
 * 向上取整到小节线。
 *
 * 导进来的片段长度用它：末尾停在小节中间的话，编曲台上这一块的右边缘和小节
 * 标尺对不齐，拖着复制一遍就整体错位了。往上取整只会让片段更长，不会裁掉
 * 任何音符。
 */
const ceilBar = (meter: MeterChange[], beats: Beats): Beats => {
    if (beats <= 0) {
        return 0;
    }
    const {bar, beat} = beatsToBar(meter, beats);
    return beat < 1e-6 ? beats : barToBeats(meter, bar + 1);
};

/**
 * 拍号表：把"第几拍变拍号"换算成"第几小节变拍号"。
 *
 * 只能一边走一边数 —— 小节有多长本身就取决于当前拍号，所以没法先建表再查表
 * （model/time.ts 的 beatsToBar 要的正是这张还没建好的表）。
 */
const buildMeters = (events: {beats: number; num: number; den: number}[]): MeterChange[] => {
    const list = [...events].sort((a, b) => a.beats - b.beats);
    const out: MeterChange[] = [{bar: 0, num: 4, den: 4}];
    let bar = 0;
    let atBeat = 0;
    let per = 4;
    for (const e of list) {
        // 拍号在小节中间变是不合法的记谱，四舍五入到最近的小节线。
        const advance = Math.max(0, Math.round((e.beats - atBeat) / per));
        bar += advance;
        atBeat += advance * per;
        per = e.num * (4 / e.den);
        if (out[out.length - 1].bar === bar) {
            out[out.length - 1] = {bar, num: e.num, den: e.den};
        } else {
            out.push({bar, num: e.num, den: e.den});
        }
    }
    return out;
};

/**
 * 调号：升降号数 → 主音音级。
 *
 * 五度圈：每多一个升号主音上行五度（+7 个半音），大调从 C 起、小调从 A 起。
 */
const tonicOf = (sf: number, minor: boolean): number =>
    (((sf * 7) + (minor ? 9 : 0)) % 12 + 12) % 12;

/**
 * 解析一个标准 MIDI 文件。
 *
 * 支持 format 0（全挤在一条 MTrk 里）和 format 1（多条 MTrk 共用一条时间轴）。
 * **format 2 会抛错** —— 它的每条轨是各自独立的一段曲子，没法塞进一个 Score，
 * 而且现实中除了老式音序器几乎见不到。
 *
 * **SMPTE 时间码（division 最高位为 1）也会抛错**：那种文件的 tick 是绝对时间
 * 而不是拍，换算成拍必须整首曲子按变速表积分，而我们的模型里变速点又是按小节
 * 存的，两边互为前提。这类文件基本只出现在影视配乐工具里，不值得为它把整套
 * 时间换算写第二遍。
 *
 * 返回的 Score 里：
 * - 一条 (MTrk, 通道) 组合出一条 Track，通道 9（第 10 通道）单独成鼓轨；
 * - 每条 Track 里是**一个**片段，从 0 拍开始，长到盖住最后一个音符（向上取整
 *   到小节）—— 不自动切分乐句，见文件开头第 4 条；
 * - 乐器按 GM 表落到 21 个出厂乐器之一，鼓轨音高落到 18 个打击乐（表外的丢弃）；
 * - velocity 保持 MIDI 的 0~127；
 * - 变速点和拍号变化会被对齐到最近的小节线（模型里它们是按小节存的）。
 *
 * 想知道解析过程中丢了什么（表外的打击乐、控制器、被对齐的变速点），用
 * `parseMidiWithReport`，它跑的是同一份代码，只是多给一份中文说明。
 *
 * @param bytes 整个 .mid 文件的字节。
 * @returns 一份新的 Score；文件坏了或者不支持时抛 Error（消息是给用户看的中文）。
 */
export const parseMidi = (bytes: ArrayBuffer): Score => parseMidiWithReport(bytes).score;

/**
 * 解析 MIDI 文件，并且交代清楚路上丢了什么。
 *
 * 和 `parseMidi` 是同一件事，多返回一个 `warnings`。导入是有损的（我们只有 21
 * 个乐器、18 个打击乐，变速点只能落在小节线上），界面**应该**把这些显示出来
 * —— 和 `blocksOut` 那边一个道理：可以少，但不能不说。
 *
 * @param bytes 整个 .mid 文件的字节。
 * @returns `score` 是乐谱，`warnings` 是给用户看的中文，没有损失时是空数组。
 *          文件坏了或者不支持时照样抛 Error。
 */
export const parseMidiWithReport = (bytes: ArrayBuffer): {score: Score; warnings: string[]} => {
    const warnings: string[] = [];
    const c: Cursor = {data: new Uint8Array(bytes), at: 0};
    if (c.data.length < 14 || text({data: c.data, at: 0}, 4) !== 'MThd') {
        throw new Error(i18nT('不是标准 MIDI 文件（文件头不是 MThd）'));
    }
    c.at = 4;
    const headLength = uint32(c);
    const format = uint16(c);
    uint16(c);   // 轨道数：不信它，实际有几个 MTrk 就读几个
    const division = uint16(c);
    // 头比 6 字节长的话，多出来的是我们不认识的扩展，跳过。
    c.at += Math.max(0, headLength - 6);

    if (format === 2) {
        throw new Error(i18nT('不支持 format 2 的 MIDI 文件：其每条轨道都是独立的曲子'));
    }
    if ((division & 0x8000) !== 0) {
        throw new Error(i18nT('不支持 SMPTE 时间码的 MIDI 文件，请使用以四分音符为单位的文件'));
    }
    if (division === 0) {
        throw new Error(i18nT('MIDI 文件头已损坏：每拍 0 个 tick'));
    }

    const parsed: Parsed = {
        notes: [], tempos: [], meters: [], keys: [], names: new Map(), mix: new Map(),
        curves: new Map(), bendRange: new Map(),
        ignored: {controllers: 0, dangling: 0, unknown: new Set<number>()}
    };
    let track = 0;
    // 少 8 个字节就摆不下一个 chunk 头了，剩下的是填充。
    while (c.at + 8 <= c.data.length) {
        const type = text(c, 4);
        const length = uint32(c);
        const end = Math.min(c.data.length, c.at + length);
        if (type === 'MTrk') {
            parseTrack(c, end, track, parsed);
            track++;
        }
        // 认识的读完、不认识的整块跳过，都以声明长度为准。
        c.at = end;
    }

    const meter = buildMeters(parsed.meters.map(m => ({...m, beats: m.tick / division})));

    const tempos = [...parsed.tempos].sort((a, b) => a.tick - b.tick);
    const tempoMap: TempoChange[] = [];
    let snapped = 0;
    for (const t of tempos) {
        const beats = t.tick / division;
        const bar = beatsToBar(meter, beats).bar;
        if (Math.abs(barToBeats(meter, bar) - beats) > 1e-6) {
            snapped++;
        }
        const bpm = Math.round(t.bpm * 100) / 100;
        // 同一小节上写了两条（很多导出器会在开头连写两次），后写的赢。
        if (tempoMap.length && tempoMap[tempoMap.length - 1].bar === bar) {
            tempoMap[tempoMap.length - 1] = {bar, bpm};
        } else {
            tempoMap.push({bar, bpm});
        }
    }
    const bpm = tempoMap.length && tempoMap[0].bar === 0 ? tempoMap[0].bpm : 120;

    const key: KeyChange[] = [];
    for (const k of [...parsed.keys].sort((a, b) => a.tick - b.tick)) {
        const bar = beatsToBar(meter, k.tick / division).bar;
        const change: KeyChange = {
            bar, tonic: tonicOf(k.sf, k.minor), mode: k.minor ? 'minor' : 'major'
        };
        if (key.length && key[key.length - 1].bar === bar) {
            key[key.length - 1] = change;
        } else {
            key.push(change);
        }
    }
    if (!key.length || key[0].bar !== 0) {
        key.unshift({bar: 0, tonic: 0, mode: 'major'});
    }

    const tracks = buildTracks(parsed, division, meter, warnings);

    if (snapped > 0) {
        warnings.push(
            i18nT('有 {snapped} 个变速点不在小节线上，已移至最近的小节线。乐谱中的', {snapped}) +
            i18nT('变速点按小节记录，无法在小节中间变速。')
        );
    }
    if (parsed.meters.length > 1) {
        warnings.push(i18nT('拍号变化同样只能位于小节线上，中途换拍号的位置可能与原文件略有偏差。'));
    }
    /*
     * 只报**真的没接住**的那些。
     *
     * 音量、表情、声像落到了轨道上，延音踏板改写进了音符长度，弯音、揉弦、触后
     * 变成了片段上的演奏曲线 —— 上一版把它们一并算进"丢掉了"，是在虚报。
     * 现在剩下的只有我们的合成器上没有对应旋钮的那些控制器（混响深度、合唱
     * 深度、滤波器截止…）。
     */
    if (parsed.ignored.controllers > 0) {
        /*
         * **把控制器号说出来。**
         *
         * 上一版只报一个数字，还硬说是"混响、合唱、滤波器"—— 而实际被跳过的
         * 常常是 bank select 或者控制器复位那种无关紧要的东西。用户看到"有 2 条
         * 没导入"只能干着急，因为他没法判断要不要在意。列出号码就能查、能问。
         */
        const list = [...parsed.ignored.unknown].sort((a, b) => a - b);
        const named = list.map(n => (CC_NAMES[n] ? i18nT(CC_NAMES[n]) : `CC${n}`)).join('、');
        warnings.push(
            i18nT('有 {controllers} 条控制器消息没有导入：{named}。', {controllers: parsed.ignored.controllers, named}) +
            i18nT('这些是音源特有的参数，本合成器没有对应项。') +
            i18nT('音量、声像、延音、弯音、揉弦、触后、混响发送和音色变体已导入。')
        );
    }
    if (parsed.ignored.dangling > 0) {
        warnings.push(
            i18nT('有 {dangling} 个音符直到轨道结束仍未收到「松键」事件，', {dangling: parsed.ignored.dangling}) +
            i18nT('已在轨道末尾将其截止。')
        );
    }
    /*
     * 猜完编码之后还剩替换字符，才是真的没救。
     *
     * `decodeBytes` 已经在 UTF-8 / Shift-JIS / GBK / Big5 / windows-1252 里挑
     * 得分最高的那个了，所以走到这儿的要么是几种编码混在一条名字里，要么是
     * 二进制垃圾。这时候才提醒，而不是一见到非 ASCII 就喊乱码。
     */
    for (const name of parsed.names.values()) {
        if (name.indexOf('�') >= 0) {
            warnings.push(i18nT('部分轨道名的编码无法识别，已显示为乱码，可在轨道列表中修改。'));
            break;
        }
    }

    return {
        score: {
            bpm,
            // 只有一个速度就不必留变速表 —— 契约里"空数组 = 全曲一个速度"。
            tempoMap: tempoMap.length > 1 ? tempoMap : [],
            meter,
            key,
            swing: 0,
            tracks,
            loop: null
        },
        warnings
    };
};

/**
 * 曲线抽稀的容差。
 *
 * 值域是 0..1 或 −1..1，而 MIDI 自己的分辨率是 7 位（1/127），弯音是 14 位但
 * 实际写进文件的很少细过 1/1000。1/512 比人耳能分辨的细，也比源数据本身细。
 */
const CURVE_TOLERANCE = 1 / 512;

/**
 * 一条曲线最多留多少个点。
 *
 * 超了就把容差翻倍再抽一遍。上限的意义不是"节省内存"（几千个点也就几十 KB），
 * 是**卷帘要画它**：一条一万个点的曲线每帧都要走一遍，滚动就掉帧了。
 */
const CURVE_MAX_POINTS = 1500;

/**
 * 去掉落在前后两点连线上的中间点。
 *
 * MIDI 里的弯音多数是"每 5 tick 发一个值"的等速滑音，一段几十个点的直线用
 * 两个点就能一模一样地表示。这一步之后曲线的**采样结果不变**（误差不超过
 * `tol`），点数常能降一个数量级。
 *
 * 单遍贪心，不是 Douglas–Peucker：后者要递归，而且在"长直线 + 局部抖动"这种
 * 典型形状上并不更好。首尾两点一定保留。
 */
const thinCurve = (points: AutomationPoint[], tol: number): AutomationPoint[] => {
    if (points.length <= 2) {
        return points;
    }
    const kept: AutomationPoint[] = [points[0]];
    for (let i = 1; i < points.length - 1; i++) {
        const a = kept[kept.length - 1];
        const b = points[i];
        const c = points[i + 1];
        const span = c.at - a.at;
        const guess = span <= 0
            ? a.value
            : a.value + (((b.at - a.at) / span) * (c.value - a.value));
        if (Math.abs(guess - b.value) > tol) {
            kept.push(b);
        }
    }
    kept.push(points[points.length - 1]);
    return kept;
};

/**
 * 相邻两个控制点隔多远，就算"这中间什么都没发生"。
 *
 * 音序器画一条平滑的弯音时，消息是**密集**的（480 分度下每隔几个到十几个 tick
 * 一条，也就是百分之几拍）。间隔到了 1/16 拍还没有新消息，那就不是在画曲线，
 * 是"设了一个值然后放着不动"。
 */
const HOLD_GAP: Beats = 1 / 16;

/**
 * 保持之后那一下跳变，给多长的过渡。
 *
 * 不做成真正的瞬间跳变：弯音瞬间跳几个半音会"啪"一声。1/64 拍在 150 BPM 下是
 * 2.5 毫秒，听不出是斜坡，但足够躲开爆音。
 */
const HOLD_EDGE: Beats = 1 / 64;

/**
 * 把 MIDI 的**阶跃保持**语义，具体化成我们这套线性插值曲线上的形状。
 *
 * 这是导入这一侧最容易错的一件事。MIDI 的控制器是"发一个值，一直保持到下一条
 * 消息"；而 `Automation` 是折线，两点之间**线性插值**。直接把消息当控制点，
 * 一段"弯上去 → 停 90 秒 → 弹回来"就变成了一条横跨 90 秒的缓慢滑音。
 *
 * 实测「初音ミクの消失」的方波主音：428 个弯音点里有 **47 处**这样的跳变，
 * 最长的一处跨 **228 拍**（约 90 秒）。宝可梦那个文件里最长 144 拍。这就是
 * 用户报的"导入之后曲线有问题"。
 *
 * 做法是在每个"隔得远、而且值变了"的跳变前面补一个**保持点**：曲线先平着走到
 * 跳变前 `HOLD_EDGE` 处，再在那一小段里跳过去。补出来的点会被后面的 `thinCurve`
 * 认成拐点留下来（它不在前后两点的连线上），不会被抽掉。
 *
 * 另外补第一条消息**之前**那一段：控制器在收到第一条消息之前停在它的**默认值**
 * 上（弯音居中、表情满），不是停在第一条消息的值上。不补的话，一首曲子第 300 拍
 * 才第一次写弯音，前面 300 拍会被整体弯下去。
 */
const holdSteps = (points: AutomationPoint[], rest: number): AutomationPoint[] => {
    if (!points.length) {
        return points;
    }
    const out: AutomationPoint[] = [];
    if (points[0].at > HOLD_EDGE && Math.abs(points[0].value - rest) > 1e-6) {
        out.push({at: 0, value: rest});
    }
    for (const point of points) {
        const prev = out[out.length - 1];
        if (prev
            && point.at - prev.at > HOLD_GAP
            && Math.abs(point.value - prev.value) > 1e-6) {
            out.push({at: Math.max(prev.at, point.at - HOLD_EDGE), value: prev.value});
        }
        out.push(point);
    }
    return out;
};

/**
 * tick 上的原始点 → 片段坐标上的曲线点。
 *
 * `at` 是片段起点（拍）。片段开头之前的点不能直接丢：丢了的话片段一开始的
 * 弯音就从静止值起步，而原文件可能是在前一小节就已经把轮子推到底了。改成
 * **在 0 拍补一个插值出来的点**，听感上和原文件一致。
 */
const shiftCurve = (
    raw: {tick: number; value: number}[], division: number, at: Beats, length: Beats
): AutomationPoint[] => {
    const points: AutomationPoint[] = raw.map(p => ({at: tidy((p.tick / division) - at), value: p.value}));
    const out: AutomationPoint[] = [];
    for (let i = 0; i < points.length; i++) {
        const p = points[i];
        if (p.at < 0) {
            const next = points[i + 1];
            // 最后一个负点，或者下一个点还在片段外：把它压到 0 拍。
            if (!next || next.at <= 0) {
                continue;
            }
            const span = next.at - p.at;
            out.push({
                at: 0,
                value: p.value + (((0 - p.at) / span) * (next.value - p.value))
            });
            continue;
        }
        if (p.at > length) {
            // 第一个超出片段的点还是要留：它决定片段末尾那一段怎么插值。
            out.push({at: tidy(length), value: p.value});
            break;
        }
        out.push(p);
    }
    // 上一步可能在 0 拍留下两个点（补的那个 + 原本就在 0 拍的）。
    return out.filter((p, i) => i === 0 || p.at > out[i - 1].at);
};

/**
 * 把一个 (MTrk, 通道) 上攒到的控制点变成片段上的演奏曲线。
 *
 * 全程没变过静止值的曲线直接不生成 —— 一条从头到尾都是 0 的弯音曲线在播放上
 * 等于没有，留着只会让卷帘的自动化面板上多出一条骗人的空轨。
 */
const buildAutomation = (
    parsed: Parsed, key: string, division: number, at: Beats, length: Beats
): Automation[] => {
    const byKind = parsed.curves.get(key);
    if (!byKind) {
        return [];
    }
    const out: Automation[] = [];
    for (const [kind, raw] of byKind) {
        const rest = automationRest(kind);
        if (raw.every(p => p.value === rest)) {
            continue;
        }
        let points = shiftCurve(raw, division, at, length);
        let tol = CURVE_TOLERANCE;
        points = thinCurve(points, tol);
        while (points.length > CURVE_MAX_POINTS && tol < 0.25) {
            tol *= 2;
            points = thinCurve(points, tol);
        }
        /*
         * 补保持点放在**抽稀之后**。
         *
         * 反过来的话它们会被抽掉一部分：抽稀的判据是"这个点在不在前后两点的
         * 连线上"，而它比较的是**上一个保留下来的点**，一段密集数据被抽掉之后
         * 那条参考线整个变了，刚补上的保持点就可能落回线上。保持点是结构不是
         * 采样，本来就不该参与抽稀。
         */
        points = holdSteps(points, rest);
        /*
         * 裁到片段里之后可能什么都没剩下，或者剩下的是一条**恒定在静止值**的
         * 直线 —— 那等于没有这条曲线。
         *
         * 上面那次 `raw.every` 检查的是**裁剪之前**的点：一条只在片段外面变化过
         * 的表情曲线，裁进来就成了恒定 1.0。留着它有两个后果：演奏曲线那一栏上
         * 多一个骗人的小圆点；更要紧的是 `buildTracks` 看见"有表情曲线"就不再把
         * CC11 折进 `Track.volume`，于是这条轨**比原文件响**。
         */
        if (!points.length
            || points.every(p => Math.abs(p.value - rest) < 1e-6)) {
            continue;
        }
        out.push(kind === 'bend'
            ? {kind, points, bendRange: parsed.bendRange.get(key) ?? DEFAULT_BEND_RANGE}
            : {kind, points});
    }
    return out;
};

/**
 * 按 (MTrk, 通道) 分组，一组一条 Track；通道中途换乐器就在那里**切一刀分片段**。
 *
 * ## 曲中换乐器
 *
 * MIDI 允许给同一条通道中途换乐器（0xCn program change），而且很常见：一条
 * "主旋律"通道前半段钢琴、后半段弦乐。上一版整条通道只能有一个乐器 —— 取的是
 * **第一个音符**那个，换乐器之后的所有音符都用错的音色发声，导出去也回不来。
 *
 * 现在落成**片段级音色**（`Region.instrument`）：轨道数不变，换一次乐器就多一个
 * 片段，第一段跟着轨道音色，后面几段各自写自己的。理由见 `types.ts` 里
 * `Region.instrument` 那段 —— 一句话是"片段就是一段连续的时间，而 program change
 * 的语义正是从某一刻起生效"。
 *
 * 切点取**下一段第一个音符的起点**。跨过切点还没放完的音符（前一段的长音还在
 * 响）会让前一个片段稍微伸过去一点，两个片段有一小段重叠 —— 那是对的，那个音
 * 确实还在响，而且 MIDI 里它也保持着开始时的音色。
 *
 * 丢掉的打击乐记进 warnings。
 */
const buildTracks = (
    parsed: Parsed, division: number, meter: MeterChange[], warnings: string[]
): Track[] => {
    const groups = new Map<string, RawNote[]>();
    for (const note of parsed.notes) {
        const key = `${note.track}:${note.channel}`;
        const list = groups.get(key);
        if (list) {
            list.push(note);
        } else {
            groups.set(key, [note]);
        }
    }

    // 一条 MTrk 拆出好几个通道时，光用轨道名会出现几条同名轨，加上通道号区分。
    const perTrack = new Map<number, number>();
    for (const list of groups.values()) {
        const t = list[0].track;
        perTrack.set(t, (perTrack.get(t) ?? 0) + 1);
    }

    const tracks: Track[] = [];
    let emptied = 0;
    let switched = 0;
    for (const [key, list] of groups) {
        const first = list[0];
        const drums = first.channel === DRUM_CHANNEL;

        /* 音符按起点排好，切段和算片段范围都依赖这个顺序。 */
        const sorted = [...list].sort((a, b) => a.start - b.start);
        const gm = (raw: RawNote): Instrument => ({
            type: 'gm',
            program: raw.program & 0x7f,
            ...(drums ? {drums: true} : {}),
            /*
             * 变体号（bank select MSB）。鼓通道上它选的是鼓组变体，而鼓组本来
             * 就靠 program 选，两套会打架 —— 所以鼓不带变体。
             */
            ...(!drums && raw.variant ? {variant: raw.variant & 0x7f} : {})
        });

        /*
         * 切段：相邻两个音符的 program 不一样就开一段新的。
         *
         * 直接用**音符自己记着的 program**（发声那一刻该通道选的那个），而不是
         * 回头去扫 program change 事件 —— 那些事件可能落在两个音符中间、也可能
         * 一连发好几个最后又换回来，按音符看到的结果才是真正会响出来的东西。
         */
        const segments: RawNote[][] = [];
        for (const raw of sorted) {
            const last = segments[segments.length - 1];
            const same = last
                && (last[0].program & 0x7f) === (raw.program & 0x7f)
                && (last[0].variant & 0x7f) === (raw.variant & 0x7f);
            if (same) {
                last.push(raw);
            } else {
                segments.push([raw]);
            }
        }
        if (segments.length > 1) {
            switched++;
        }

        /*
         * 直接用 GM 音色，**不再压成 21 个出厂乐器**。
         *
         * 上一版走的是 `GM_TO_BUILTIN`：128 → 21 是多对一，进来一趟「失真电吉他」
         * 和「尼龙弦吉他」就变成同一个音色，再导出去就回不来了。现在音色库本身
         * 就有 128 个 GM 乐器，一一对应，这条路上不该再丢东西。
         *
         * 鼓也一样：GM 鼓组的键号（35~81）原样留着，不再折进 18 个 Scratch 鼓号
         * ——那张表覆盖不到的键位以前是**直接丢掉音符**的。
         */
        const instrument = gm(first);

        /*
         * 第一段从**它第一个音符所在的那条小节线**开始，不是从 0 拍。
         *
         * 很多 MIDI 有一到两小节的前置空白（数拍子的引子，或者别的声部先进）。
         * 片段一律从 0 拍起的话，编曲台上每条轨前面都挂着一段空片段，看着像是
         * 导错了 —— 用户反馈的"导入后前面会有空白"就是这个。
         *
         * 对齐到小节线而不是第一个音符本身，是为了让片段仍然踩在格子上 ——
         * 落在小节中间的片段，进去之后每一根小节线都是歪的。后面几段的起点由
         * 换乐器的位置定，**不再对齐小节** —— 硬对齐会把切点挪到前一段某些
         * 音符的前面去，那些音符就跟着换了音色。
         */
        const regions: Region[] = [];
        segments.forEach((seg, index) => {
            const rawStart = seg[0].start / division;
            const at = index === 0
                ? barToBeats(meter, beatsToBar(meter, tidy(rawStart)).bar)
                : tidy(rawStart);

            const notes: Note[] = [];
            let end = at;
            for (const raw of seg) {
                const start = tidy(raw.start / division);
                const length = tidy((raw.end - raw.start) / division);
                notes.push({
                    id: noteId(),
                    start: start - at,
                    length,
                    pitch: raw.pitch,
                    velocity: raw.velocity
                });
                end = Math.max(end, start + length);
            }
            if (!notes.length) {
                return;
            }
            notes.sort((a, b) => a.start - b.start);

            /*
             * 长度：铺到下一段开头。
             *
             * 最后一段没有"下一段"，向上取整到小节 —— 那是这条轨的收尾，留一个
             * 齐整的边比留一个半截的边好看。中间几段**不取整**：取整会盖住下一段
             * 的开头，那一段的音符就落在两个片段里了。
             *
             * 前一段的长音跨过了切点时（`end` 比下一段起点还晚），片段跟着伸过去
             * ——宁可让两个片段有一小段重叠，也不能把还在响的音掐掉。
             */
            const next = segments[index + 1];
            const bound = next ? tidy(next[0].start / division) : null;
            const length = bound === null
                ? Math.max(ceilBar(meter, end - at), 1)
                : Math.max(bound - at, end - at, MIN_SEGMENT);

            const automation = buildAutomation(parsed, key, division, at, length);
            regions.push({
                id: `r${key.replace(':', '-')}-${index}`,
                at,
                length,
                notes,
                ...(automation.length ? {automation} : {}),
                /*
                 * 第一段跟着轨道音色（不写），后面几段写自己的。
                 *
                 * 第一段也写的话，改轨道音色就改不动它了 —— 而"改这条轨的音色"
                 * 是用户最常做的事，得留着。
                 */
                ...(index === 0 ? {} : {instrument: gm(seg[0])})
            });
        });

        if (!regions.length) {
            emptied++;   // 整条轨的打击乐全落在表外，就当它不存在
            continue;
        }

        const named = parsed.names.get(first.track);
        const many = (perTrack.get(first.track) ?? 1) > 1;
        // 名字用 GM 那 128 个的中文名；鼓轨用鼓组名。
        const fallback = drums
            ? gmName(first.program, true)
            : gmName(first.program);
        const name = named
            ? (many ? i18nT('{named} · 通道 {p}', {named, p: first.channel + 1}) : named)
            : fallback;

        /*
         * 把控制器里的音量和声像落到轨道上。
         *
         * 音量 = CC7 × CC11：MIDI 里这两个是**相乘**的（一个是推子、一个是
         * 表情踏板），只取其中一个会让本来很轻的声部回来变成满音量。两个都没有
         * 就是 1（满），因为"没写"在 MIDI 里的意思就是默认值 100/127 往上。
         *
         * 声像 64 是正中，往两边各 63。除以 63 而不是 64，是为了让极左极右
         * （0 和 127）正好落在 ±1 上。
         */
        const mix = parsed.mix.get(key) ?? {};
        /*
         * 表情变成曲线之后就**不能再折进轨道音量**，否则同一份衰减乘两遍，
         * 一段渐弱会弱到听不见。曲线存在时轨道音量只看 CC7。
         */
        /*
         * 变成曲线的那些就不能再折进轨道音量，否则同一份衰减乘两遍 ——
         * 一段渐弱会弱到听不见。
         *
         * 音量和表情各自判断：只有 CC11 变过时，轨道音量仍然要吃 CC7 的静态值。
         */
        const has = (kind: AutomationKind): boolean =>
            regions.some(r => r.automation?.some(a => a.kind === kind));
        const volCurved = has('volume');
        const expCurved = has('expression');
        const volume = (volCurved ? 1 : ((mix.volume ?? 127) / 127)) *
            (expCurved ? 1 : ((mix.expression ?? 127) / 127));
        /*
         * 声像变成曲线之后，静态推子归零（居中）。
         *
         * 声像不是增益，两处叠加没有物理意义 —— 播放那边看到曲线就不写静态值
         * 了（`Lane.panCurved`），这里把推子留在中间是为了"关掉曲线之后回到
         * 一个中性的位置"，而不是突然跳到曲子开头那一下的声像。
         */
        const panned = regions.some(r => r.automation?.some(a => a.kind === 'pan'));
        const pan = panned || mix.pan === undefined
            ? 0
            : Math.max(-1, Math.min(1, (mix.pan - 64) / 63));

        tracks.push({
            id: `t${key.replace(':', '-')}`,
            name,
            instrument,
            regions,
            volume,
            pan,
            mute: false,
            solo: false,
            /*
             * 导入的轨道也要有混响。全干的 GM 就是"廉价 MIDI"的味道，
             * 理由和取值见 `model/score.ts` 的 `defaultTrackEffects`。
             * 文件里写了 CC91 就按它，没写就按默认。
             */
            effects: defaultTrackEffects(
                mix.reverb === undefined ? undefined : mix.reverb / 127),
            colour: tracks.length
        });
    }

    if (emptied > 0) {
        warnings.push(i18nT('有 {emptied} 条轨道的音符均无法对应，整条轨道未导入。', {emptied}));
    }
    if (switched > 0) {
        warnings.push(
            i18nT('有 {switched} 条轨道在曲中更换过乐器，已按更换位置切分为多个片段。', {switched})
        );
    }
    /*
     * 变体音色当前库里没有。
     *
     * **不改数据，只是说一声。** 变体号（MIDI 的 bank select）是这首曲子点名要
     * 的东西 —— 一个 SC-88 的文件会要 bank 18 的音色，而默认那份 MuseScore 里
     * 没有。播放时合成器自己回落到标准音色，声音不会断；而用户只要传一个带那些
     * 变体的音色库进来、切过去，它就自己对了。所以这条提示的重点是**指出那条
     * 出路**，不是报错。
     */
    const wanted = new Set<number>();
    let missing = 0;
    for (const t of tracks) {
        const list = [t.instrument, ...t.regions.map(r => r.instrument)];
        for (const i of list) {
            if (!i || i.type !== 'gm' || i.drums) {
                continue;
            }
            const v = i.variant ?? 0;
            if (v && !hasPreset(defaultBankId(), i.program, v)) {
                missing++;
                wanted.add(v);
            }
        }
    }
    if (missing > 0) {
        warnings.push(
            i18nT('有 {missing} 处变体音色在当前音色库中不存在（bank {p}），播放时已退回标准音色。', {missing, p: [...wanted].sort((a, b) => a - b).join('、')})
            + i18nT('变体已保留，更换为包含这些变体的音色库（可自行上传）即可还原原有音色。')
        );
    }
    return tracks;
};
