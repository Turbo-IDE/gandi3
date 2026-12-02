/*
 * GM 音色库 —— 128 个乐器 + 完整鼓组，用一份 SoundFont 发声。
 *
 * 这是"能真正作曲"的那一档：贝斯、鼓、吉他、弦乐、铜管齐全，而不是 21 个
 * Scratch 采样（那 21 个仍然在 audio/instruments.ts 里，是这里的兜底）。
 *
 * ── 为什么是两条发声路径 ────────────────────────────────────────────────
 *
 * 引擎是 SpessaSynth（Apache-2.0）。它有两个包，这里两个都用，各管一头：
 *
 *   1. **实时** —— `spessasynth_lib` 的 `WorkletSynthesizer`：合成跑在
 *      AudioWorklet 里，不占主线程，音符按 `{time}` 排进引擎自己的事件队列，
 *      采样级准确。这是实时播放和试听走的路。
 *
 *   2. **离线渲染 / 兜底** —— `spessasynth_core` 的 `SpessaSynthProcessor`：
 *      一个纯 JavaScript 的合成器，`process(left, right)` 同步把音频写进
 *      Float32Array，跟 Web Audio 一点关系都没有。**离线渲染必须走它。**
 *
 * 第 2 条不是为了图省事，是因为第 1 条在 `OfflineAudioContext` 上不可靠，
 * 有两个各自独立的致命问题：
 *
 *   - `spessasynth_lib` 自己的 JSDoc 就写着 "Chromium seems to ignore worklet
 *     messages for OfflineAudioContext" —— 靠 `port.postMessage` 把音符送进
 *     worklet 这条路，在离线上下文里 Chromium 会丢消息，症状正是"导出来是一
 *     片静音"；
 *   - `synth.isReady` 和 `addSoundBank()` 都要等 worklet **回一条消息**，而
 *     worklet 只在音频线程跑起来时才处理消息。`audio/render.ts` 是
 *     `await player.whenReady()` 之后才 `startRendering()` 的，等一个必须先
 *     渲染才会兑现的 Promise —— 那是死锁，不是慢。
 *
 * 所以 `whenReady()` **只等音色库字节到手**，绝不等 worklet 握手。
 *
 * 离线那条路是"逐音符烤成采样"：拿 `SpessaSynthProcessor` 把
 * (乐器, 音高, 力度, 时长) 渲染成一个 AudioBuffer，缓存起来，再用一个普通的
 * `AudioBufferSourceNode` 排到 `when`。节点全部从 `destination.context` 建，
 * 满足 CONTRACTS.md 那条硬约束；而且同一条路在实时上下文上也能用 —— worklet
 * 还没起来、或者浏览器根本没有 AudioWorklet 时，实时发声就退到它，
 * **不会有任何一个音变成静音**。
 *
 * ── 加载策略 ────────────────────────────────────────────────────────────
 *
 * 懒加载：进编辑器什么都不做，第一次真的要发一个 GM 音才开始拉。
 * 缓存：下载完整份存 IndexedDB，第二次打开不发网络请求。
 * 降级：拉不到就退回 21 个 Scratch 采样，并把状态广播出去让 UI 说清楚。
 * **静默变哑是最糟的失败方式，这个文件里没有任何一条路会那样。**
 */

import type {BasicSoundBank, MIDIController, SpessaSynthProcessor} from 'spessasynth_core';
import type {WorkletSynthesizer} from 'spessasynth_lib';
import processorUrl from 'spessasynth_lib/dist/spessasynth_processor.min.js?url';
import type {
    AutomationKind, InstrumentPlayer, Midi, Seconds, Unit, Voice, VoiceFactory
} from '../model/types';
import {t, tm} from '@/i18n';
import {assetUrl} from '@/embed/assetBase';

/*
 * 两个引擎包都是**动态 import** 的，上面那两行是纯类型导入（编译后不剩东西）。
 *
 * 合成引擎连着音色库解析器有 630 KB，一个没打开过音频编辑器的人不该为它买单
 * ——「进编辑器不加载」这条要求，指的不只是那十几兆音色，也包括引擎本身。
 * `?url` 那一行不算，它只把一个字符串编进来，402 KB 的 worklet 是独立产物，
 * `addModule()` 时才下载。
 */
type CoreModule = typeof import('spessasynth_core');

/** 合成引擎本体，第一次真的要发声时才 import 进来。 */
let core: CoreModule | null = null;

/* MIDI 控制器号。写字面量是为了不用 import 引擎的常量表（那会把整包拉进来）。 */
const CC_VOLUME: MIDIController = 7;
const CC_EXPRESSION: MIDIController = 11;
const CC_REVERB: MIDIController = 91;
const CC_CHORUS: MIDIController = 93;
const CC_MODULATION: MIDIController = 1;
const CC_BREATH: MIDIController = 2;

/**
 * 一个合成器上能用的通道数。
 *
 * `SpessaSynthProcessor` 建出来就是 16 条，`createMIDIChannel()` 还能往上加，
 * 但**加出来的通道不是好的**：实测第 17 条起音量断崖下跌，第 16 条 0.135、
 * 第 17 条 0.045、第 21 条 0.0037、第 25 条 0.0021 —— 一路衰减到听不见。原来
 * 那 16 条不受影响（长到 25 条之后回头听通道 0 仍是 0.1489），所以坏的是新
 * 建的通道本身，不是全局增益。
 *
 * 实时那条路还有一层更硬的理由：`connectChannel` 内部是
 * `worklet.connect(node, ch % 16 + 1)`，第 17 条和第 1 条共用一个输出口，两轨
 * 的声音会混在一起、跟着错的推子走。
 *
 * 两条路因此都是 16 条封顶、超了就淘汰最久没用的那条。
 */
const MIDI_CHANNELS = 16;
/* Bank select。实时合成器上挂多个库时靠它选是哪一个，见 Realtime.offsets。 */
const CC_BANK_MSB: MIDIController = 0;
const CC_BANK_LSB: MIDIController = 32;

/* ======================================================================
 * 1. GM 乐器表
 *
 * 名字用中文，因为整个 sound2 的文案都是中文；英文名一起留着，一是搜索框里
 * 打 "bass" 也要能搜到，二是 SoundFont 里的 preset 名是英文，对不上号的时候
 * 有个东西可以对照。
 * ==================================================================== */

/** 16 个 GM 类别，每类 8 个乐器，顺序就是 program 的顺序。 */
export interface GmCategory {
    /** 类别序号，0~15。 */
    index: number;
    name: string;
    /** 这一类的第一个 program。 */
    from: number;
    /** 这一类的最后一个 program（闭区间）。 */
    to: number;
}

/** 一个 GM 乐器。 */
export interface GmInstrumentInfo {
    /** GM 编号 0~127。界面上显示成 `program + 1`，GM 规范是从 1 数的。 */
    program: number;
    name: string;
    /** 英文原名，搜索和对照 SoundFont preset 用。 */
    en: string;
    /** 所属类别，= `program >> 3`。 */
    category: number;
}

const CATEGORY_NAMES = [
    tm('钢琴'), tm('色彩打击'), tm('风琴'), tm('吉他'), tm('贝斯'), tm('弦乐'), tm('合奏'), tm('铜管'),
    tm('簧管'), tm('笛管'), tm('合成主音'), tm('合成柔音'), tm('合成效果'), tm('民族'), tm('打击'), tm('音效')
];

const GM_NAMES_CN = [
    /* 0 钢琴 */
    tm('大钢琴'), tm('明亮钢琴'), tm('电钢琴'), tm('酒吧钢琴'), tm('柔和电钢琴'), tm('加粗电钢琴'), tm('大键琴'), tm('击弦古钢琴'),
    /* 8 色彩打击 */
    tm('钢片琴'), tm('钟琴'), tm('八音盒'), tm('颤音琴'), tm('马林巴琴'), tm('木琴'), tm('管钟'), tm('扬琴'),
    /* 16 风琴 */
    tm('击杆风琴'), tm('打击式风琴'), tm('摇滚风琴'), tm('教堂管风琴'), tm('簧风琴'), tm('手风琴'), tm('口琴'), tm('探戈手风琴'),
    /* 24 吉他 */
    tm('尼龙弦吉他'), tm('钢弦吉他'), tm('爵士电吉他'), tm('清音电吉他'), tm('闷音电吉他'), tm('加驱动电吉他'),
    tm('失真电吉他'), tm('吉他泛音'),
    /* 32 贝斯 */
    tm('原声贝斯'), tm('指弹电贝斯'), tm('拨片电贝斯'), tm('无品贝斯'), tm('掌击贝斯 1'), tm('掌击贝斯 2'),
    tm('合成贝斯 1'), tm('合成贝斯 2'),
    /* 40 弦乐 */
    tm('小提琴'), tm('中提琴'), tm('大提琴'), tm('低音提琴'), tm('颤弓弦乐'), tm('拨弦弦乐'), tm('竖琴'), tm('定音鼓'),
    /* 48 合奏 */
    tm('弦乐合奏 1'), tm('弦乐合奏 2'), tm('合成弦乐 1'), tm('合成弦乐 2'), tm('人声「啊」'), tm('人声「哦」'),
    tm('合成人声'), tm('管弦乐齐奏'),
    /* 56 铜管 */
    tm('小号'), tm('长号'), tm('大号'), tm('弱音小号'), tm('圆号'), tm('铜管组'), tm('合成铜管 1'), tm('合成铜管 2'),
    /* 64 簧管 */
    tm('高音萨克斯'), tm('中音萨克斯'), tm('次中音萨克斯'), tm('上低音萨克斯'), tm('双簧管'), tm('英国管'),
    tm('巴松管'), tm('单簧管'),
    /* 72 笛管 */
    tm('短笛'), tm('长笛'), tm('竖笛'), tm('排箫'), tm('吹瓶'), tm('尺八'), tm('口哨'), tm('陶笛'),
    /* 80 合成主音 */
    tm('方波主音'), tm('锯齿波主音'), tm('汽笛风琴主音'), tm('吹管主音'), tm('电吉他主音'), tm('人声主音'),
    tm('五度主音'), tm('贝斯加主音'),
    /* 88 合成柔音 */
    tm('新世纪柔音'), tm('温暖柔音'), tm('多音色柔音'), tm('空间人声柔音'), tm('玻璃弓弦柔音'), tm('金属柔音'),
    tm('光环柔音'), tm('扫弦柔音'),
    /* 96 合成效果 */
    tm('雨声'), tm('音轨'), tm('水晶'), tm('大气'), tm('明亮'), tm('小妖精'), tm('回声'), tm('科幻'),
    /* 104 民族 */
    tm('西塔琴'), tm('班卓琴'), tm('三味线'), tm('十三弦筝'), tm('卡林巴'), tm('风笛'), tm('民族提琴'), tm('唢呐'),
    /* 112 打击 */
    tm('叮当铃'), tm('阿哥哥'), tm('钢鼓'), tm('木鱼'), tm('太鼓'), tm('通通鼓'), tm('合成鼓'), tm('反向镲'),
    /* 120 音效 */
    tm('吉他换把杂音'), tm('呼吸声'), tm('海浪'), tm('鸟鸣'), tm('电话铃'), tm('直升机'), tm('掌声'), tm('枪声')
];

const GM_NAMES_EN = [
    'Acoustic Grand Piano', 'Bright Acoustic Piano', 'Electric Grand Piano', 'Honky-tonk Piano',
    'Electric Piano 1', 'Electric Piano 2', 'Harpsichord', 'Clavi',
    'Celesta', 'Glockenspiel', 'Music Box', 'Vibraphone', 'Marimba', 'Xylophone',
    'Tubular Bells', 'Dulcimer',
    'Drawbar Organ', 'Percussive Organ', 'Rock Organ', 'Church Organ', 'Reed Organ',
    'Accordion', 'Harmonica', 'Tango Accordion',
    'Acoustic Guitar (nylon)', 'Acoustic Guitar (steel)', 'Electric Guitar (jazz)',
    'Electric Guitar (clean)', 'Electric Guitar (muted)', 'Overdriven Guitar',
    'Distortion Guitar', 'Guitar Harmonics',
    'Acoustic Bass', 'Electric Bass (finger)', 'Electric Bass (pick)', 'Fretless Bass',
    'Slap Bass 1', 'Slap Bass 2', 'Synth Bass 1', 'Synth Bass 2',
    'Violin', 'Viola', 'Cello', 'Contrabass', 'Tremolo Strings', 'Pizzicato Strings',
    'Orchestral Harp', 'Timpani',
    'String Ensemble 1', 'String Ensemble 2', 'Synth Strings 1', 'Synth Strings 2',
    'Choir Aahs', 'Voice Oohs', 'Synth Voice', 'Orchestra Hit',
    'Trumpet', 'Trombone', 'Tuba', 'Muted Trumpet', 'French Horn', 'Brass Section',
    'Synth Brass 1', 'Synth Brass 2',
    'Soprano Sax', 'Alto Sax', 'Tenor Sax', 'Baritone Sax', 'Oboe', 'English Horn',
    'Bassoon', 'Clarinet',
    'Piccolo', 'Flute', 'Recorder', 'Pan Flute', 'Blown Bottle', 'Shakuhachi',
    'Whistle', 'Ocarina',
    'Lead 1 (square)', 'Lead 2 (sawtooth)', 'Lead 3 (calliope)', 'Lead 4 (chiff)',
    'Lead 5 (charang)', 'Lead 6 (voice)', 'Lead 7 (fifths)', 'Lead 8 (bass + lead)',
    'Pad 1 (new age)', 'Pad 2 (warm)', 'Pad 3 (polysynth)', 'Pad 4 (choir)',
    'Pad 5 (bowed)', 'Pad 6 (metallic)', 'Pad 7 (halo)', 'Pad 8 (sweep)',
    'FX 1 (rain)', 'FX 2 (soundtrack)', 'FX 3 (crystal)', 'FX 4 (atmosphere)',
    'FX 5 (brightness)', 'FX 6 (goblins)', 'FX 7 (echoes)', 'FX 8 (sci-fi)',
    'Sitar', 'Banjo', 'Shamisen', 'Koto', 'Kalimba', 'Bag pipe', 'Fiddle', 'Shanai',
    'Tinkle Bell', 'Agogo', 'Steel Drums', 'Woodblock', 'Taiko Drum', 'Melodic Tom',
    'Synth Drum', 'Reverse Cymbal',
    'Guitar Fret Noise', 'Breath Noise', 'Seashore', 'Bird Tweet', 'Telephone Ring',
    'Helicopter', 'Applause', 'Gunshot'
];

/** 16 个 GM 类别。乐器选择器按这个分组。 */
export const GM_CATEGORIES: GmCategory[] = CATEGORY_NAMES.map((name, index) => ({
    index,
    name,
    from: index * 8,
    to: (index * 8) + 7
}));

/** 128 个 GM 乐器，按 program 升序，下标就是 program。 */
export const GM_INSTRUMENTS: GmInstrumentInfo[] = GM_NAMES_CN.map((name, program) => ({
    program,
    name,
    en: GM_NAMES_EN[program],
    category: program >> 3
}));

/**
 * 常见的 GM / GS 鼓组，`program` 是打击乐通道上的 program 号。
 *
 * 鼓组**不是第 17 个类别**，它是另一个维度：`Instrument` 里 `drums: true` 时
 * `program` 选的是哪一套鼓，而 `Note.pitch` 选的是哪一件打击乐器
 * （见 `GM_DRUM_KEYS`）。音色库里没有的鼓组会自动落回 0 号标准鼓组。
 */
export const GM_DRUM_KITS: {program: number; name: string}[] = [
    {program: 0, name: tm('标准鼓组')},
    {program: 8, name: tm('房间鼓组')},
    {program: 16, name: tm('强力鼓组')},
    {program: 24, name: tm('电子鼓组')},
    {program: 25, name: tm('TR-808 鼓组')},
    {program: 32, name: tm('爵士鼓组')},
    {program: 40, name: tm('刷子鼓组')},
    {program: 48, name: tm('交响鼓组')}
];

/**
 * GM 打击乐键位表，35~81。鼓轨的 `Note.pitch` 存的就是这里的 `pitch`。
 *
 * 注意这和 `audio/instruments.ts` 的 `DRUMS`（Scratch 的 18 个鼓，编号 1~18）
 * **不是一套编号**。走 GM 鼓组的轨道用这张表，走 `{type: 'drums'}` 的老鼓轨
 * 用那张表 —— 两者互不换算，因为 Scratch 那 18 个里有一半 GM 里没有对应件。
 */
export const GM_DRUM_KEYS: {pitch: Midi; name: string}[] = [
    {pitch: 35, name: tm('低音大鼓')}, {pitch: 36, name: tm('低音鼓')},
    {pitch: 37, name: tm('敲鼓边')}, {pitch: 38, name: tm('军鼓')},
    {pitch: 39, name: tm('击掌')}, {pitch: 40, name: tm('电子军鼓')},
    {pitch: 41, name: tm('低音落地嗵鼓')}, {pitch: 42, name: tm('闭击踩镲')},
    {pitch: 43, name: tm('高音落地嗵鼓')}, {pitch: 44, name: tm('脚踏踩镲')},
    {pitch: 45, name: tm('低音嗵鼓')}, {pitch: 46, name: tm('开击踩镲')},
    {pitch: 47, name: tm('中低嗵鼓')}, {pitch: 48, name: tm('中高嗵鼓')},
    {pitch: 49, name: tm('碎音镲 1')}, {pitch: 50, name: tm('高音嗵鼓')},
    {pitch: 51, name: tm('叮叮镲 1')}, {pitch: 52, name: tm('中国镲')},
    {pitch: 53, name: tm('叮叮镲心')}, {pitch: 54, name: tm('铃鼓')},
    {pitch: 55, name: tm('泼溅镲')}, {pitch: 56, name: tm('牛铃')},
    {pitch: 57, name: tm('碎音镲 2')}, {pitch: 58, name: tm('颤音器')},
    {pitch: 59, name: tm('叮叮镲 2')}, {pitch: 60, name: tm('高音邦戈鼓')},
    {pitch: 61, name: tm('低音邦戈鼓')}, {pitch: 62, name: tm('闷击高音康加鼓')},
    {pitch: 63, name: tm('高音康加鼓')}, {pitch: 64, name: tm('低音康加鼓')},
    {pitch: 65, name: tm('高音天巴鼓')}, {pitch: 66, name: tm('低音天巴鼓')},
    {pitch: 67, name: tm('高音阿哥哥')}, {pitch: 68, name: tm('低音阿哥哥')},
    {pitch: 69, name: tm('卡巴萨')}, {pitch: 70, name: tm('沙锤')},
    {pitch: 71, name: tm('短哨')}, {pitch: 72, name: tm('长哨')},
    {pitch: 73, name: tm('短刮瓜')}, {pitch: 74, name: tm('长刮瓜')},
    {pitch: 75, name: tm('响棒')}, {pitch: 76, name: tm('高音木鱼')},
    {pitch: 77, name: tm('低音木鱼')}, {pitch: 78, name: tm('闷击卡呼阿')},
    {pitch: 79, name: tm('开击卡呼阿')}, {pitch: 80, name: tm('闷击三角铁')},
    {pitch: 81, name: tm('开击三角铁')}
];

/**
 * 一个 GM 乐器的显示名。
 *
 * @param program GM 编号 0~127；超出范围会绕回去，不抛异常 —— 音色号是从
 *                MIDI 文件和积木那边进来的，坏数据不该让界面白屏。
 * @param drums 走打击乐通道时为真，返回的是鼓组名。
 */
export const gmName = (program: number, drums = false): string => {
    const at = ((Math.round(program) % 128) + 128) % 128;
    if (drums) {
        return GM_DRUM_KITS.find(k => k.program === at)?.name ?? t('鼓组 {at}', {at});
    }
    return GM_INSTRUMENTS[at].name;
};

/**
 * 搜乐器。中文名、英文名、类别名、编号（按 GM 习惯从 1 数）都能搜。
 *
 * @param query 搜索词；空串返回全部 128 个，顺序不变。
 */
export const searchGm = (query: string): GmInstrumentInfo[] => {
    const q = query.trim().toLowerCase();
    if (!q) {
        return GM_INSTRUMENTS;
    }
    return GM_INSTRUMENTS.filter(i =>
        i.name.toLowerCase().includes(q) ||
        i.en.toLowerCase().includes(q) ||
        CATEGORY_NAMES[i.category].includes(q) ||
        String(i.program + 1) === q);
};

/* ======================================================================
 * 2. 音色库来源
 * ==================================================================== */

/** 一份可下载的音色库。 */
export interface SoundfontSource {
    id: string;
    name: string;
    /** 说给人听的一句话，设置面板直接显示。 */
    hint: string;
    url: string;
    /**
     * 解压后的字节数。
     *
     * 用它当进度条的分母，而不是 `Content-Length` —— CDN 是 brotli 压缩传的，
     * 响应头里的是压缩后的大小，拿它做分母进度会冲到 140%。
     */
    bytes: number;
    /** 授权，界面上要能看到。 */
    licence: string;
    /**
     * 这一项**不是音色库**，而是"不用音色库"。
     *
     * 选中它时 `bank` 一直是 null，于是 `gmPlayer` 走兜底那条路，也就是 Scratch
     * 音乐扩展的 21 个采样。用户明确要过这个选项：老工程里的曲子就是这个音色，
     * 要对味儿得有得选。
     */
    builtin?: boolean;
    /**
     * 采样是未经有损压缩的 PCM。
     *
     * 选中这样一份库时，无损打击乐补丁**不下载** —— 库里的鼓本来就是无损的，
     * 再叠一层是白花 21.7 MB。
     */
    lossless?: boolean;
    /**
     * 用户自己传进来的。
     *
     * `url` 不是能 fetch 的地址，是 IndexedDB 里的键（`user:` 开头），字节只在
     * 本机。删掉就真没了 —— 所以加载失败时**不许**像下载来的那样清缓存重试。
     */
    user?: boolean;
}

/**
 * 出厂的几个音色库，按顺序试。
 *
 * 都托管在 jsDelivr 上的 `@librescore/sf3`（MIT）里 —— 那个包把 `.sf3` 改名成
 * `.wasm` 是为了让 CDN 走 brotli，内容是原样的 SoundFont，`RIFF....sfbk` 开头。
 * 选它而不是 MuseScore 官方 FTP，唯一的原因是官方那份**没有 CORS 头**，
 * 浏览器里 `fetch` 直接被拦。
 *
 * 默认用 FluidR3Mono 而不是规格书里写的 MuseScore_General：两者都是完整的
 * 128 个 GM 乐器 + 30 多套鼓组，但前者 14.5 MB（传输 10.5 MB），后者 40 MB
 * （传输 34 MB，本身就是 ogg 压缩过的，brotli 再压几乎不动）。差三倍多的
 * 下载量换不来对应的音质差距，何况这是一个"点开就要能出声"的编辑器。
 * 要那份大的，`setSoundfontSource('musescore')`。
 */
export const SOUNDFONT_SOURCES: SoundfontSource[] = [
    {
        id: 'fluid',
        name: 'FluidR3 Mono GM',
        hint: tm('128 个乐器 + 35 套鼓组，体积约为默认的一半'),
        url: 'https://cdn.jsdelivr.net/npm/@librescore/sf3@0.8.0/FluidR3Mono_GM.sf3.wasm',
        bytes: 14563174,
        licence: 'MIT'
    },
    {
        id: 'musescore',
        name: 'MuseScore General Lite',
        hint: tm('MuseScore 使用的音色库，弦乐和铜管更厚实'),
        url: 'https://cdn.jsdelivr.net/npm/@librescore/sf3@0.8.0/MuseScore_General_Lite.sf3.wasm',
        bytes: 39978561,
        licence: 'MIT'
    },
    {
        /*
         * 上面那个 MuseScore 的**无损原版**。
         *
         * 同一套音色，区别只有一个：`.sf3` 的采样过了 ogg vorbis，这一份没有。
         * 205 MB 的 PCM 压成 38 MB，代价是（逐采样对比、扣掉增益和时移之后）
         *
         *   | 内容                   | 信噪比    |
         *   |-----------------------|----------|
         *   | 弦乐、钢琴、管乐这类持续音 | 33–44 dB |
         *   | 军鼓边击、铃鼓、钹       | 17–19 dB |
         *
         * 想靠"提高编码质量重压一遍"把这个差距补上是**不行的** —— 逐档标定过，
         * MuseScore 用的已经是 libvorbis q8（我们自己 q8 编出来是 38 MB / 中位
         * 35.8 dB，和它逐个采样都对得上）。再往上体积就逼近 PCM 了。所以要真的
         * 干净，只有整份 PCM 这一条路。
         *
         * 200 MB 值不值：第一次下完存 IndexedDB，之后不再发网络请求。传输时走
         * gzip（167 MB，PCM 能压掉 22%）。默认**不选它** —— 默认那一项要保证
         * "点开就能出声"，而这一份在慢一点的网上要下几分钟。
         *
         * 版本比上面那份 Lite 旧一点（v0.2 对 v0.2.1，311 个预设对 309 个）：
         * 官方 FTP 上只有 v0.2 的 sf2，而 v0.2.1 只有 sf3。差的两个预设是变体
         * bank 里的，不影响 128 个 GM 音色和 37 套鼓组。
         */
        id: 'musescore-hq',
        name: tm('MuseScore General 无损'),
        hint: tm('音色与 Lite 相同，采样未压缩。鼓和镲更干净，下载耗时较长'),
        // 自己域名下。官方 FTP 没有 CORS 头，浏览器 fetch 拿不到。
        url: '/soundfonts/musescore-general.sf2',
        bytes: 215614036,
        licence: 'MIT',
        lossless: true
    },
    {
        id: 'tim',
        name: 'TimGM6mb',
        hint: tm('音质一般，适合网络较差时使用'),
        url: 'https://cdn.jsdelivr.net/npm/@librescore/sf3@0.8.0/TimGM6mb.sf3.wasm',
        bytes: 3944324,
        licence: 'MIT'
    },
    {
        /*
         * 不下载任何东西，直接用 audio/instruments.ts 里那 21 个 Scratch 采样。
         *
         * 它不是"降级"，是一个正经选项：老工程和 music 积木用的就是这套音色，
         * 想让新写的曲子和它们听起来是一路的，就选这个。代价是只有 21 个乐器，
         * GM 的 128 个会按最接近的落过去，鼓也只有 18 件。
         */
        id: 'scratch',
        name: tm('Scratch 音乐扩展'),
        hint: tm('无需下载，音色与 music 积木相同'),
        url: '',
        bytes: 0,
        licence: 'Scratch Foundation（BSD-3-Clause）',
        builtin: true
    }
];

/**
 * 当前选中的来源；换一个要重新下载，所以只在设置里换。
 *
 * 默认用 MuseScore General Lite —— 它比 FluidR3Mono 大一倍多（40 MB vs 14.5 MB），
 * 但弦乐、铜管、木管厚得多，钢琴也更实。按 id 找而不是写下标：这一排以后再插一项
 * 的话，下标默认会悄悄指到别人身上。
 */
const DEFAULT_SOURCE_ID = 'musescore';

let source: SoundfontSource =
    SOUNDFONT_SOURCES.find(s => s.id === DEFAULT_SOURCE_ID) ?? SOUNDFONT_SOURCES[0];

/**
 * 记住用户选了哪一个，下次打开还是它。
 *
 * 用 localStorage 而不是 IndexedDB：这个值要在**模块刚加载时同步读到**，
 * 好让第一次发声就用对的库；IndexedDB 是异步的，那中间会有一小段用着默认库
 * 的窗口。存的只是一个 id，几十个字节。
 */
const CHOICE_KEY = 'sound2.soundfont';

const rememberChoice = (id: string): void => {
    try {
        localStorage.setItem(CHOICE_KEY, id);
    } catch {
        /* 隐私模式或者存满了。记不住只是下次要重选一次，不值得报错。 */
    }
};

const savedChoice = (): string | null => {
    try {
        return localStorage.getItem(CHOICE_KEY);
    } catch {
        return null;
    }
};

/*
 * 出厂那几个可以当场认出来，用户自己传的要读 IndexedDB。
 *
 * 所以分两步：出厂的在这里同步定下来，用户的由 `restoreChoice()` 补 ——
 * 而 `loadSoundfont` 会先等它，所以不会出现"第一个音用错了库"。
 */
{
    const saved = savedChoice();
    const hit = saved && SOUNDFONT_SOURCES.find(s => s.id === saved);
    if (hit) {
        source = hit;
    }
}

/** 恢复"用户自己传的那一份"的选择。只跑一次。 */
let restoring: Promise<void> | null = null;

const restoreChoice = (): Promise<void> => {
    if (restoring) {
        return restoring;
    }
    restoring = (async (): Promise<void> => {
        const saved = savedChoice();
        if (!saved?.startsWith(USER_PREFIX) || source.id === saved) {
            return;
        }
        const found = (await listUserBanks()).find(b => b.id === saved);
        if (found) {
            setSoundfontSource(userBankSource(found));
        } else {
            // 传的那份被删了（或者换了台机器）。回到默认，并且**把记录抹掉** ——
            // 留着的话每次打开都要白查一次 IndexedDB。
            rememberChoice(DEFAULT_SOURCE_ID);
        }
    })();
    return restoring;
};

/**
 * 换一个音色库。
 *
 * 已经加载好的那份会被丢掉，下一次发声重新加载（IndexedDB 里有就不重下）。
 * `id` 不认识就什么都不做。
 *
 * @param id `SOUNDFONT_SOURCES` 里的 id，或者一个 `{...}` 自定义来源
 *           —— 部署在国内时最该做的事是把 sf3 放到自己的域名下，
 *           传一个 `{id: 'local', url: '/soundfonts/gm.sf3', ...}` 进来。
 */
export const setSoundfontSource = (id: string | SoundfontSource): void => {
    const next = typeof id === 'string' ? SOUNDFONT_SOURCES.find(s => s.id === id) : id;
    if (!next || next.url === source.url) {
        return;
    }
    source = next;
    rememberChoice(next.id);
    generation++;          // 在飞的那一轮就此作废
    resetEngines();
    bank = null;
    bankBytes = null;
    loading = null;
    /*
     * 换到无损底库时把补丁放掉。留着不会出错（采样一模一样），但那是 21.7 MB
     * 白占的内存。换回有损底库时 `loadSoundfont` 会把它再拉回来。
     *
     * 状态**当场**就改掉，不等 `loadPercussionHq` 去发现 —— 那要等两百兆下完，
     * 中间这一两分钟里界面会一直写着"稍后补下来 21.7 MB"，而那是假的。
     */
    if (next.lossless) {
        patchBank = null;
        patchBytes = null;
        patchLoading = null;
    }
    if (next.lossless || patchState.status === 'redundant') {
        publishPatch({status: patchRest(), progress: 0, reason: undefined});
    }
    // 换来源等于"用户自己动手了"，冷却立刻作废，下一次发声就重试。
    failedAt = 0;
    publish({status: 'idle', progress: 0, loaded: 0, total: next.bytes, fromCache: false});
};

/* ======================================================================
 * 3. 状态广播
 * ==================================================================== */

export type SoundfontStatus =
    /** 还没开始加载。进编辑器时就是这个。 */
    | 'idle'
    /** 正在下载 / 解析。 */
    | 'loading'
    /** 音色库在手上，GM 乐器是真的。 */
    | 'ready'
    /** 加载失败，正在用 21 个 Scratch 采样顶着。 */
    | 'fallback';

export interface SoundfontState {
    status: SoundfontStatus;
    /** 0~1。只有 `loading` 时有意义。 */
    progress: Unit;
    /** 已经拿到的字节数。 */
    loaded: number;
    /** 总字节数。 */
    total: number;
    /** 音色库名字，UI 上显示"正在用 XXX"。 */
    name: string;
    /** 这一次是不是直接从 IndexedDB 拿的（没发网络请求）。 */
    fromCache: boolean;
    /** 降级原因。`status` 是 `fallback` 时一定有，直接显示给用户看。 */
    reason?: string;
}

let state: SoundfontState = {
    status: 'idle',
    progress: 0,
    loaded: 0,
    total: source.bytes,
    name: source.name,
    fromCache: false
};

const listeners = new Set<(s: SoundfontState) => void>();

const publish = (patch: Partial<SoundfontState>): void => {
    state = {...state, ...patch, name: patch.name ?? source.name};
    for (const fn of [...listeners]) {
        try {
            fn(state);
        } catch (error) {
            // 一个订阅者抛异常不该让别的订阅者收不到，也不该让加载流程断掉。
            console.warn('[sound2] 音色库状态订阅者抛异常', error);
        }
    }
};

/** 当前状态。UI 第一次渲染时拿它，之后靠 `subscribeSoundfont`。 */
export const soundfontState = (): SoundfontState => state;

/**
 * 订阅音色库状态。
 *
 * 订阅的一瞬间会先收到一次当前状态，所以 UI 不用自己再调一次
 * `soundfontState()`。返回退订函数。
 */
export const subscribeSoundfont = (fn: (s: SoundfontState) => void): (() => void) => {
    listeners.add(fn);
    try {
        fn(state);
    } catch (error) {
        console.warn('[sound2] 音色库状态订阅者抛异常', error);
    }
    return () => {
        listeners.delete(fn);
    };
};

/** 现在用的是哪一个音色库。设置面板拿它显示选中项。 */
export const soundfontSource = (): SoundfontSource => source;

/** 当前默认音色库的 id。判断这个变体有没有时的默认对象。 */
export const defaultBankId = (): string => source.id;

/* ======================================================================
 * 4. IndexedDB 缓存
 *
 * 十几兆的东西不该每次打开编辑器都重下。用 IndexedDB 不用 Cache Storage，
 * 是因为后者在 http:// 的开发服务器上不一定可用，而 IndexedDB 到处都有。
 * ==================================================================== */

const DB_NAME = 'sound2-gm';
/** 下载来的音色库，键是 URL。可以随时清空重下。 */
const DB_STORE = 'soundfonts';
/**
 * 用户自己传进来的音色库，键是 `user:...` 的 id。
 *
 * **必须和上面那个分开。** 那个是缓存，`clearSoundfontCache()` 会整个 clear ——
 * 而且它在"音色库文件读不懂"的时候会被自动调用（那份缓存可能是下到一半的）。
 * 两者放一个 store 里的话，某次下载坏掉就会连带把用户自己传的东西全删了，
 * 而那些东西**没有别的地方能再拿到**。
 */
const USER_STORE = 'userbanks';
const DB_VERSION = 2;

const openDb = (): Promise<IDBDatabase | null> => new Promise(done => {
    if (typeof indexedDB === 'undefined') {
        done(null);
        return;
    }
    let request: IDBOpenDBRequest;
    try {
        request = indexedDB.open(DB_NAME, DB_VERSION);
    } catch {
        // 隐私模式下 open 会直接抛。没有缓存不是错误，重下一遍就是了。
        done(null);
        return;
    }
    // 按"缺哪个建哪个"写，而不是按版本号分支：这样 1→2 升级和全新创建走的是
    // 同一段代码，不会出现"新用户有两个 store、老用户只有一个"。
    request.onupgradeneeded = () => {
        for (const name of [DB_STORE, USER_STORE]) {
            if (!request.result.objectStoreNames.contains(name)) {
                request.result.createObjectStore(name);
            }
        }
    };
    request.onsuccess = () => done(request.result);
    request.onerror = () => done(null);
    request.onblocked = () => done(null);
});

const cacheGet = async (key: string): Promise<ArrayBuffer | null> => {
    const db = await openDb();
    if (!db) {
        return null;
    }
    return new Promise(done => {
        try {
            const request = db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).get(key);
            request.onsuccess = () => {
                const value: unknown = request.result;
                done(value instanceof ArrayBuffer ? value : null);
                db.close();
            };
            request.onerror = () => {
                done(null);
                db.close();
            };
        } catch {
            done(null);
            db.close();
        }
    });
};

const cachePut = async (key: string, bytes: ArrayBuffer): Promise<void> => {
    const db = await openDb();
    if (!db) {
        return;
    }
    await new Promise<void>(done => {
        try {
            const tx = db.transaction(DB_STORE, 'readwrite');
            tx.objectStore(DB_STORE).put(bytes, key);
            tx.oncomplete = () => done();
            // 存不下（配额满）不是错误：这一次照样能用，只是下次还要重下。
            tx.onerror = () => done();
            tx.onabort = () => done();
        } catch {
            done();
        }
    });
    db.close();
};

/**
 * 清掉**下载缓存**。设置面板里"清除缓存"用。
 *
 * 用户自己传的那些在另一个 store 里，不受影响 —— 见 `USER_STORE` 的注释。
 */
export const clearSoundfontCache = async (): Promise<void> => {
    const db = await openDb();
    if (!db) {
        return;
    }
    await new Promise<void>(done => {
        try {
            const tx = db.transaction(DB_STORE, 'readwrite');
            tx.objectStore(DB_STORE).clear();
            tx.oncomplete = () => done();
            tx.onerror = () => done();
            tx.onabort = () => done();
        } catch {
            done();
        }
    });
    db.close();
};

/* ======================================================================
 * 4b. 自己传进来的音色库
 *
 * 存在 IndexedDB 的 `userbanks` 里，元数据和字节存在同一条记录上 —— 分两条
 * 会出现"有元数据没字节"的中间态，而那正好长得像"文件坏了"。
 * ==================================================================== */

/**
 * 音色库里的一个音色。
 *
 * 这是**从库里读出来的**，不是 GM 那张写死的 128 个名字的表。两者差得很远：
 * 默认库有 311 个预设，其中 145 个落在变体 bank 上（尤克里里、教堂钟、
 * 意大利手风琴、整套管风琴的表情控制版），按 GM 表列的话它们一个都出不来。
 */
export interface BankPreset {
    program: number;
    /** MIDI bank MSB。0 是标准那一档，别的是变体。 */
    variant: number;
    drums: boolean;
    /** 库里写的原名，多半是英文。 */
    name: string;
}

/** 一份用户自己传进来的音色库。字节不在这里，在 IndexedDB 里。 */
export interface UserBank {
    /** `user:` 开头。它同时也是 `SoundfontSource.id` 和 `.url`。 */
    id: string;
    /** 显示用的名字。默认取文件名，可以改。 */
    name: string;
    /** 原始文件名，改过名字之后还想知道它本来是什么。 */
    fileName: string;
    bytes: number;
    addedAt: number;
    /** 解析出来的预设数，加进来的时候数一次就存着。 */
    presets: number;
    /** 鼓组预设数。一个没有会在界面上提示，那多半是拿错文件了。 */
    drumKits: number;
    /** 采样全是未压缩 PCM。决定要不要叠无损打击乐补丁。 */
    lossless: boolean;
    /**
     * 库里有哪些音色。加进来的时候数一次就存着。
     *
     * 存它是为了**不用把库加载进内存就能列出乐器**：用户在乐器选择器里翻看
     * 一个 200 MB 的库时，不该为了看一眼名字先把它解析出来。老记录里没有这
     * 一项（这个字段是后加的），那时候退回 GM 那张表。
     */
    presetList?: BankPreset[];
}

/** IndexedDB 里存的那条记录。 */
interface UserBankRecord extends UserBank {
    data: ArrayBuffer;
}

const USER_PREFIX = 'user:';

/**
 * 一次 IndexedDB 事务。
 *
 * 用户传的东西**出了错要能报出来**，所以不像 `cachePut` 那样默默吞掉 ——
 * 传了两百兆结果配额满了，用户必须知道，否则他看到的是"传完了但列表里没有"。
 */
const userTx = <T>(
    mode: IDBTransactionMode,
    run: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> => openDb().then(db => {
    if (!db) {
        throw new Error(t('当前浏览器不允许使用 IndexedDB（可能处于隐私模式），无法保存自有音色库'));
    }
    return new Promise<T>((resolve, reject) => {
        let request: IDBRequest<T>;
        try {
            const tx = db.transaction(USER_STORE, mode);
            request = run(tx.objectStore(USER_STORE));
        } catch (error) {
            db.close();
            reject(error instanceof Error ? error : new Error(String(error)));
            return;
        }
        request.onsuccess = () => {
            resolve(request.result);
            db.close();
        };
        request.onerror = () => {
            const why = request.error;
            db.close();
            reject(new Error(
                why?.name === 'QuotaExceededError'
                    ? t('站点存储空间不足，请删除一项后再上传')
                    : (why?.message ?? t('写入 IndexedDB 失败'))
            ));
        };
    });
});

const stripData = (r: UserBankRecord): UserBank => {
    const {data: _data, ...meta} = r;
    return meta;
};

/**
 * 上一次列出来的用户库，按 id 存着。
 *
 * `bankPresets` 是**同步**的（界面渲染的时候要用），而 IndexedDB 是异步的 ——
 * 所以每次 `listUserBanks` 顺手把结果记在这儿。没列过就查不到，那就退回 GM 表，
 * 不是错误：编辑器一打开就会列一次。
 */
const userBankCache = new Map<string, UserBank>();

/** 列出所有自己传的音色库，按加进来的时间倒序（新的在前）。 */
export const listUserBanks = async (): Promise<UserBank[]> => {
    try {
        const all = await userTx<UserBankRecord[]>('readonly', s => s.getAll());
        const list = all.map(stripData).sort((a, b) => b.addedAt - a.addedAt);
        userBankCache.clear();
        for (const b of list) {
            userBankCache.set(b.id, b);
        }
        return list;
    } catch {
        // 列不出来就当没有。不弹错：进编辑器时就会调一次，那时候不该有弹窗。
        return [];
    }
};

/** 把一份用户音色库变成可以喂给 `setSoundfontSource` 的来源。 */
export const userBankSource = (b: UserBank): SoundfontSource => ({
    id: b.id,
    name: b.name,
    hint: t('{presets} 个音色', {presets: b.presets})
        + `${b.drumKits ? t('，{drumKits} 套鼓组', {drumKits: b.drumKits}) : t('，没有鼓组')}`
        + `${b.lossless ? t('，采样未压缩') : ''}`,
    url: b.id,
    bytes: b.bytes,
    licence: t('自有文件，仅保存在本机'),
    user: true,
    lossless: b.lossless
});

/**
 * 加一份自己的音色库。
 *
 * **先解析再存。** 存下来之后才发现读不懂的话，那条坏记录会一直待在列表里，
 * 每次选中都失败一次；而解析一遍的代价（几百毫秒）只在加进来的时候付一次。
 * 顺便把预设数、鼓组数、是不是无损数出来存着，界面上要显示，而重新数一遍
 * 又要把整个文件解析一次。
 *
 * @param file 用户选的文件。`.sf2` / `.sf3` / `.dls` 都行 —— 解析器自己认
 *             RIFF 头，不看扩展名。
 * @throws 解析不了、或者存不下时抛，消息可以直接显示给用户。
 */
export const addUserBank = async (file: File): Promise<UserBank> => {
    const data = await file.arrayBuffer();
    if (data.byteLength < 64) {
        throw new Error(t('文件过小，不是有效的音色库'));
    }
    if (!core) {
        core = await import('spessasynth_core');
    }
    // sf3 的采样是 ogg 压的，解码器是异步就绪的。不等它，下面数 isCompressed
    // 的时候会读到还没解出来的采样。
    await core.BasicSoundBank.isSF3DecoderReady;

    let parsed: BasicSoundBank;
    try {
        // 给一份拷贝：解析器可能把 buffer 拿走，而下面还要把原件存进去。
        parsed = core.SoundBankLoader.fromArrayBuffer(data.slice(0));
    } catch (error) {
        throw new Error(t('无法解析此文件（{p}）。', {p: describe(error)})
            + t('需要 SoundFont（.sf2 / .sf3）或 DLS 文件。'));
    }
    const presets = parsed.presets ?? [];
    if (!presets.length) {
        throw new Error(t('文件中没有任何预设，无法使用'));
    }
    /*
     * 全部先算成**数字**，再去 destroy。
     *
     * `destroySoundBank()` 是就地清空的：它把 `presets` / `samples` 那几个数组
     * 自己 length = 0 掉。之前这里存的是 `presets.length`，而那一行在 destroy
     * 之后 —— 于是界面上写着"0 预设 · 9 鼓组"（鼓组数早就算成数字了所以是对的），
     * 一眼就知道不可能，但不知道为什么。
     */
    const presetCount = presets.length;
    const drumKits = presets.filter(p => p.isGMGSDrum || p.bankMSB === 128).length;
    const presetList: BankPreset[] = presets.map(p => ({
        program: p.program,
        variant: p.isGMGSDrum || p.bankMSB === 128 ? 0 : p.bankMSB,
        drums: p.isGMGSDrum || p.bankMSB === 128,
        name: p.name
    }));
    const samples = parsed.samples ?? [];
    const lossless = samples.length > 0 && samples.every(s => !s.isCompressed);
    const name = (parsed.soundBankInfo?.name || '').trim()
        || file.name.replace(/\.(sf2|sf3|dls|sfogg)$/i, '');
    try {
        parsed.destroySoundBank?.();
    } catch {
        /* 只是想早点把内存还回去，失败了交给 GC。 */
    }

    const record: UserBankRecord = {
        id: `${USER_PREFIX}${Date.now().toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`,
        name: name.slice(0, 60),
        fileName: file.name,
        bytes: data.byteLength,
        addedAt: Date.now(),
        presets: presetCount,
        drumKits,
        lossless,
        presetList,
        data
    };
    await userTx('readwrite', s => s.put(record, record.id));
    return stripData(record);
};

/**
 * 删掉一份。
 *
 * 正在用着的那一份被删了就切回默认 —— 不切的话 `bank` 还在内存里能响，但
 * 刷新之后就变成"选中了一个不存在的东西"，那种状态最难查。
 */
export const removeUserBank = async (id: string): Promise<void> => {
    await userTx('readwrite', s => s.delete(id));
    if (source.id === id) {
        setSoundfontSource(DEFAULT_SOURCE_ID);
    }
};

/** 改个名字。列表里全叫 "MuseScore General" 就没法选了。 */
export const renameUserBank = async (id: string, name: string): Promise<void> => {
    const trimmed = name.trim().slice(0, 60);
    if (!trimmed) {
        return;
    }
    const record = await userTx<UserBankRecord | undefined>('readonly', s => s.get(id));
    if (!record) {
        return;
    }
    await userTx('readwrite', s => s.put({...record, name: trimmed}, id));
    if (source.id === id) {
        source = {...source, name: trimmed};
        publish({});
    }
};

/* ======================================================================
 * 5. 下载 + 解析
 * ==================================================================== */

/** 解析好的音色库；`null` 表示还没加载或者加载失败。 */
let bank: BasicSoundBank | null = null;
/** 原始字节，实时那条路要给 worklet 送一份拷贝。 */
let bankBytes: ArrayBuffer | null = null;
/** 正在进行的加载，避免十条轨同时触发十次下载。 */
let loading: Promise<boolean> | null = null;
/** 上一次失败的时刻。失败之后要等一会儿才重试，见 `RETRY_COOLDOWN`。 */
let failedAt = 0;

/**
 * 失败之后多久才肯再试一次，毫秒。
 *
 * 不加这个的话：CDN 挂了，十条轨各自 `whenReady()`，就是十次十四兆的下载
 * 一起超时 —— 用户什么都没干，网卡先被打满。三十秒足够覆盖"一次操作里的
 * 一串调用"，又短到用户把 Wi-Fi 连回来之后不用等。
 */
const RETRY_COOLDOWN = 30000;

/**
 * 下载一份音色库，边下边报进度。失败抛异常，由调用方转成降级。
 *
 * 进度往哪儿报由调用方决定，这里不直接 `publish` —— 底库和打击乐补丁各有各的
 * 进度条，两份同时在飞的时候写同一条会互相盖，看起来就是进度来回抽。调用方还
 * 要负责判断这一轮**过期了没有**，过期的下载一个字都不该往外报。
 */
const download = async (
    from: {url: string; bytes: number},
    report: (loaded: number, total: number) => void
): Promise<ArrayBuffer> => {
    // url 同时是缓存的键，保持原样；只在下载时换成包内的真地址。
    const response = await fetch(assetUrl(from.url), {credentials: 'omit'});
    if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
    }
    const body = response.body;
    if (!body) {
        // 没有 ReadableStream（很老的浏览器）就整块拿，只是没有进度。
        return response.arrayBuffer();
    }
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let loaded = 0;
    for (;;) {
        const {done, value} = await reader.read();
        if (done) {
            break;
        }
        chunks.push(value);
        loaded += value.byteLength;
        // 分母用来源表里写死的解压后大小；真下多了就把分母抬上去，
        // 进度条宁可走得慢一点，也不能冲过 100% 再跳回来。
        report(loaded, Math.max(from.bytes, loaded));
    }
    const out = new Uint8Array(loaded);
    let at = 0;
    for (const chunk of chunks) {
        out.set(chunk, at);
        at += chunk.byteLength;
    }
    return out.buffer;
};

/**
 * 保证音色库在手上。
 *
 * **这个函数不会 reject。** 拉不到就把状态切成 `fallback` 并返回 false ——
 * 调用方据此改用 21 个 Scratch 采样。反复调用是安全的：加载中会拿到同一个
 * Promise，加载失败之后再调会重试一次（用户可能刚把网连上）。
 *
 * @returns 音色库能不能用。
 */
/**
 * 音色库的"代次"。每换一次来源就 +1。
 *
 * 在飞的下载**没法取消**（`fetch` 的 reader 已经在读了），但可以让它交卷时发现
 * 自己已经过期。没有这个的话：切 A→B，A 下完照样把 `bank` 写成 A，把 B 覆盖掉，
 * 而且照样广播自己的进度 —— 表现就是"进度条抽风"和"换了音色库还是旧音色"。
 */
let generation = 0;

export const loadSoundfont = async (): Promise<boolean> => {
    /*
     * 先把"上次选的是自己传的那份"这件事落实。
     *
     * 放在这里而不是让 UI 自己调：发声这条路不一定经过 UI（工程一打开就播），
     * 而在这儿等一次的代价是一次 IndexedDB 读，几毫秒。不等的话第一个音会用
     * 默认库发出来，然后突然换成用户选的那份 —— 听感上就是"第一个音不对"。
     */
    await restoreChoice();
    if (bank) {
        return true;
    }
    if (loading) {
        return loading;
    }
    if (failedAt && Date.now() - failedAt < RETRY_COOLDOWN) {
        return false;
    }
    const from = source;
    if (from.builtin) {
        /*
         * 选的是"不用音色库"。立刻广播一条状态就完 —— 不下载、不解析，
         * `bank` 保持 null，`gmPlayer` 自然走兜底那条路。
         */
        publish({
            status: 'fallback', progress: 1, loaded: 0, total: 0, fromCache: false,
            reason: t('正在使用 Scratch 内置的 21 个采样')
        });
        return false;
    }
    const mine = generation;
    /** 这一轮还算不算数。过期了就别碰全局状态。 */
    const current = (): boolean => mine === generation;
    loading = (async (): Promise<boolean> => {
        if (!current()) {
            return false;
        }
        publish({
            status: 'loading', progress: 0, loaded: 0, total: from.bytes, fromCache: false
        });
        let bytes: ArrayBuffer | null = null;
        let fromCache = false;
        if (from.user) {
            /*
             * 自己传的：字节只在 IndexedDB 里，没有可以 fetch 的地址。
             * 读不到就是**真的没了**（被删了、或者浏览器清了站点数据），
             * 没有"重试一次"这回事，所以直接走降级并把话说清楚。
             */
            try {
                const record = await userTx<UserBankRecord | undefined>(
                    'readonly', s => s.get(from.url));
                bytes = record?.data ?? null;
            } catch {
                bytes = null;
            }
            fromCache = true;
            if (!bytes) {
                loading = null;
                if (current()) {
                    failedAt = Date.now();
                    publish({
                        status: 'fallback',
                        progress: 0,
                        reason: t('找不到「{name}」，请重新上传', {name: from.name})
                    });
                }
                return false;
            }
        }
        if (!bytes) {
            try {
                bytes = await cacheGet(from.url);
                fromCache = bytes !== null;
            } catch {
                bytes = null;
            }
        }
        if (!bytes) {
            try {
                bytes = await download(from, (loaded, total) => {
                    if (current()) {
                        publish({
                            status: 'loading', loaded, total,
                            progress: loaded / total, fromCache: false
                        });
                    }
                });
            } catch (error) {
                if (!current()) {
                    return false;      // 已经换了别的库，这一轮的失败不该报出去
                }
                loading = null;
                failedAt = Date.now();
                publish({
                    status: 'fallback',
                    progress: 0,
                    reason: t('下载失败（{p}），已改用基础音色', {p: describe(error)})
                });
                return false;
            }
            // 存缓存失败也无所谓，这一次已经能用了。
            void cachePut(from.url, bytes.slice(0)).catch(() => undefined);
        }
        try {
            if (!core) {
                core = await import('spessasynth_core');
            }
            // SF3 的采样是 ogg vorbis 压的，解码器**是异步就绪的**（一个全局
            // Promise）。不等它，第一个音的采样会解不出来 —— 症状是控制台一行
            // "Vorbis decoder not ready"，然后那个音是**静音的**，而后面的音
            // 又都正常。这是最难查的一类 bug，所以在这里一次性等掉。
            await core.BasicSoundBank.isSF3DecoderReady;
            // 解析是同步的，14 MB 大概 80~100 ms —— 让一帧过去，免得点下第一个
            // 音符时界面卡一下不知道在干嘛。
            await new Promise(done => setTimeout(done, 0));
            if (!current()) {
                return false;          // 解析期间被换掉了，这一份不要了
            }
            bank = core.SoundBankLoader.fromArrayBuffer(bytes.slice(0));
            bankBytes = bytes;
        } catch (error) {
            if (!current()) {
                return false;
            }
            loading = null;
            failedAt = Date.now();
            bank = null;
            bankBytes = null;
            /*
             * 缓存里那份可能是坏的（下到一半就断网了那种），扔掉它，不然重试
             * 会一直从缓存里读同一份坏文件，永远好不了。
             *
             * **自己传的那份不能这么处理**：它没有"重下一遍"这条退路，清掉就
             * 真没了。何况它加进来的时候已经完整解析过一次，走到这里说明是
             * 别的问题（内存不够之类），删掉解决不了。
             */
            if (!from.user) {
                void clearSoundfontCache().catch(() => undefined);
            }
            publish({
                status: 'fallback',
                progress: 0,
                reason: from.user
                    ? t('无法读取「{name}」（{p}），已改用基础音色', {name: from.name, p: describe(error)})
                    : t('无法解析文件（{p}），已改用基础音色', {p: describe(error)})
            });
            return false;
        }
        failedAt = 0;
        loading = null;
        publish({
            status: 'ready', progress: 1, loaded: bytes.byteLength,
            total: bytes.byteLength, fromCache, reason: undefined
        });
        /*
         * 底库到手之后才去拿无损打击乐，而且**不等它**。
         *
         * 编辑器"能出声"的时间点因此完全不变，鼓过一会儿自己从有损换成无损。
         * 反过来（一起等）的话第一次进来要等 60 MB，为了鼓干净一点不值得。
         */
        void loadPercussionHq();
        return true;
    })();
    return loading;
};

const describe = (error: unknown): string =>
    (error instanceof Error ? error.message : String(error));

/* ======================================================================
 * 5a. 钉住的库：一条轨道可以不用默认库
 *
 * 专业软件里每条轨道挂自己的乐器插件 —— 吉他一个库、钢琴一个库。我们做不到
 * 那个规模，但"这条轨用哪个音色库"这一层是能给的，而且是把一个几十兆的专用
 * 吉他库用起来的唯一办法：GM 库把 205 MB 摊到 128 个乐器上，平均一个 1.2 MB。
 *
 * 默认库仍然走上面那一整套（进度广播、失败降级、无损打击乐补丁）。这里只管
 * **额外**被钉住的那些，逻辑要简单得多：拿到字节、解析、存着，失败就当没钉过。
 * ==================================================================== */

export type PinnedStatus = 'idle' | 'loading' | 'ready' | 'failed';

interface PinnedBank {
    id: string;
    source: SoundfontSource;
    status: PinnedStatus;
    /** 解析好的库。`status` 是 `ready` 时一定有。 */
    bank: BasicSoundBank | null;
    /** 原始字节，实时那条路要给 worklet 送一份拷贝。 */
    bytes: ArrayBuffer | null;
    progress: Unit;
    reason?: string;
}

const pinned = new Map<string, PinnedBank>();
const pinnedLoading = new Map<string, Promise<void>>();
const pinnedListeners = new Set<() => void>();

const notifyPinned = (): void => {
    for (const fn of [...pinnedListeners]) {
        try {
            fn();
        } catch (error) {
            console.warn('[sound2] 钉住的库状态订阅者抛异常', error);
        }
    }
};

/** 订阅"钉住的库"的状态变化。UI 拿它刷新乐器选择器上的加载指示。 */
export const subscribePinnedBanks = (fn: () => void): (() => void) => {
    pinnedListeners.add(fn);
    return () => {
        pinnedListeners.delete(fn);
    };
};

/** 一个库现在什么状态。不认识的 id 返回 idle。 */
export const pinnedBankState = (id: string): {status: PinnedStatus; progress: Unit; reason?: string} => {
    /*
     * "不用音色库"那一档永远是就绪的。
     *
     * 它的全局状态是 `fallback` —— 那个字段的意思是"没用上音色库"，对别的来源
     * 是失败，对这一档是**它本来就该有的样子**。照着翻译的话界面上会写一个红色的
     * "加载失败"，而其实一切正常。
     */
    const from = SOUNDFONT_SOURCES.find(s => s.id === id);
    if (from?.builtin) {
        return {status: 'ready', progress: 1};
    }
    if (id === source.id) {
        // 默认库不走这套，把它的状态翻译过来，好让 UI 一视同仁。
        return {
            status: state.status === 'ready'
                ? 'ready'
                : state.status === 'loading' ? 'loading'
                    : state.status === 'fallback' ? 'failed' : 'idle',
            progress: state.progress,
            reason: state.reason
        };
    }
    const hit = pinned.get(id);
    return hit
        ? {status: hit.status, progress: hit.progress, reason: hit.reason}
        : {status: 'idle', progress: 0};
};

/** 按 id 找来源：出厂那几个，或者用户自己传的。 */
const sourceById = async (id: string): Promise<SoundfontSource | null> => {
    const builtin = SOUNDFONT_SOURCES.find(s => s.id === id);
    if (builtin) {
        return builtin;
    }
    if (!id.startsWith(USER_PREFIX)) {
        return null;
    }
    const mine = (await listUserBanks()).find(b => b.id === id);
    return mine ? userBankSource(mine) : null;
};

/**
 * 把一个被钉住的库弄到手。
 *
 * **不会 reject**：拉不到就记成 `failed`，发声那边自动回落到默认库。反复调用
 * 安全，同一个 id 共用一次加载。
 */
export const loadPinnedBank = (id: string): Promise<void> => {
    if (!id || id === source.id) {
        return loadSoundfont().then(() => undefined);
    }
    const have = pinned.get(id);
    if (have?.status === 'ready') {
        return Promise.resolve();
    }
    const flying = pinnedLoading.get(id);
    if (flying) {
        return flying;
    }
    const run = (async (): Promise<void> => {
        const from = await sourceById(id);
        if (!from || from.builtin) {
            // 找不到（换了台机器、或者用户把它删了），或者是"不用音色库"那一项。
            pinned.set(id, {
                id, source: from ?? ({id} as SoundfontSource), status: 'failed',
                bank: null, bytes: null, progress: 0,
                reason: from ? t('此项不是音色库') : t('本机已找不到此音色库')
            });
            pinnedLoading.delete(id);
            notifyPinned();
            return;
        }
        const entry: PinnedBank = {
            id, source: from, status: 'loading', bank: null, bytes: null, progress: 0
        };
        pinned.set(id, entry);
        notifyPinned();

        let bytes: ArrayBuffer | null = null;
        try {
            if (from.user) {
                const record = await userTx<UserBankRecord | undefined>(
                    'readonly', s => s.get(from.url));
                bytes = record?.data ?? null;
            } else {
                bytes = await cacheGet(from.url);
                if (!bytes) {
                    bytes = await download(from, (loaded, total) => {
                        entry.progress = loaded / total;
                        notifyPinned();
                    });
                    void cachePut(from.url, bytes.slice(0)).catch(() => undefined);
                }
            }
        } catch (error) {
            bytes = null;
            entry.reason = describe(error);
        }
        if (!bytes) {
            entry.status = 'failed';
            entry.reason ??= t('未收到文件');
            pinnedLoading.delete(id);
            notifyPinned();
            return;
        }
        try {
            if (!core) {
                core = await import('spessasynth_core');
            }
            await core.BasicSoundBank.isSF3DecoderReady;
            entry.bank = core.SoundBankLoader.fromArrayBuffer(bytes.slice(0));
            entry.bytes = bytes;
            entry.status = 'ready';
            entry.progress = 1;
            entry.reason = undefined;
        } catch (error) {
            entry.status = 'failed';
            entry.reason = describe(error);
        }
        pinnedLoading.delete(id);
        notifyPinned();
    })();
    pinnedLoading.set(id, run);
    return run;
};

/** 从一份解析好的库里读出音色清单。 */
const presetsOf = (from: BasicSoundBank): BankPreset[] =>
    (from.presets ?? []).map(p => ({
        program: p.program,
        // 鼓组预设内部记在 bank 128 上，那不是"变体"，是另一个维度。
        variant: p.isGMGSDrum || p.bankMSB === 128 ? 0 : p.bankMSB,
        drums: p.isGMGSDrum || p.bankMSB === 128,
        name: p.name
    })).sort((a, b) =>
        (a.drums === b.drums ? 0 : a.drums ? 1 : -1)
        || a.program - b.program
        || a.variant - b.variant);

/** 一个库里的音色清单，已经缓存过的就不重算。 */
const presetCache = new Map<string, BankPreset[]>();

/**
 * 列出一个音色库里**真正有**的音色。
 *
 * 拿不到就返回 null，调用方退回 GM 那张 128 个名字的表 —— 那对出厂的几个库
 * 是准的（实测四个都覆盖了完整的 128 格），只是列不出变体音色。
 *
 * 三个来源，按可靠程度排：已经解析在内存里的库 > 用户传进来时存下的清单 >
 * 没有。**不会**为了列个名字去下载或解析一个库。
 */
export const bankPresets = (id: string): BankPreset[] | null => {
    const cached = presetCache.get(id);
    if (cached) {
        return cached;
    }
    const live = id === source.id ? bank : pinned.get(id)?.bank ?? null;
    if (live) {
        const list = presetsOf(live);
        presetCache.set(id, list);
        return list;
    }
    const stored = userBankCache.get(id)?.presetList;
    if (stored?.length) {
        return stored;
    }
    return null;
};

/**
 * 这个库里有没有这个音色。
 *
 * **给界面判断"要退回默认了"用的。** MIDI 里的 bank select（变体音色）是按写
 * 曲子那个人手上的音源写的 —— 一个 SC-88 的文件会点名要 bank 18 的音色，而
 * 我们默认那份 MuseScore 里没有。合成器碰到这种会自动回落到标准那一档，声音
 * 不会断，但**用户有权知道他听到的不是文件本来要的东西**。
 *
 * 库还没加载好时返回 true（当它有）：那时候什么都还不知道，报"没有"是虚惊。
 *
 * @returns 有没有；库还没加载好时按"有"算
 */
export const hasPreset = (
    bankId: string, program: number, variant = 0, drums = false
): boolean => {
    const list = bankPresets(bankId);
    if (!list) {
        return true;
    }
    return list.some(p =>
        p.program === program && p.drums === drums && (drums || p.variant === variant));
};

/**
 * 一条轨道该用哪个库的哪一份解析结果。
 *
 * `undefined` / 空 / 就是默认库本身 → 默认库。钉住的那个还没就绪或者失败 →
 * **也回落到默认库**，而不是不发声：用户拿到别人的工程时，缺一个本地库不该
 * 让整条轨哑掉。
 *
 * @returns 用哪个 bank，以及它实际对应的 id（缓存键要用这个，不能用请求的 id，
 *          不然回落期间烤出来的采样会被记在钉住的那个 id 名下）。
 */
const resolveBank = (want?: string): {bank: BasicSoundBank | null; id: string} => {
    if (want && want !== source.id) {
        const hit = pinned.get(want);
        if (hit?.status === 'ready' && hit.bank) {
            return {bank: hit.bank, id: want};
        }
        // 还没到货就先顶着默认库，同时把加载踢起来。
        if (!hit || hit.status === 'idle') {
            void loadPinnedBank(want);
        }
    }
    return {bank, id: source.id};
};

/* ======================================================================
 * 5b. 无损打击乐补丁
 *
 * 不是"另一个音色库"，是**叠在底库上面的一层**。合成器的 `soundBankManager`
 * 支持一摞库按优先级找预设：把这一层排在前面，鼓和打击乐命中它，其余全部
 * 落回底库。所以它只多 21.7 MB 下载，不改动别的音色。
 * ==================================================================== */

/**
 * 为什么要这一层。
 *
 * 默认那份 `MuseScore_General_Lite.sf3` 是**同一套音色的有损版**：205 MB 的 PCM
 * 用 ogg vorbis 压成 38 MB。逐采样和无损原版比（对齐增益和时移之后的信噪比）：
 *
 *   | 内容                     | 信噪比    |
 *   |-------------------------|----------|
 *   | 弦乐、钢琴、管乐这类持续音   | 33–44 dB |
 *   | 军鼓边击、铃鼓、钹         | **17–19 dB** |
 *
 * 差别不是随机的。vorbis 是变换编码，噪声型信号没有可以省的谐波结构，同样码率
 * 下误差大一个数量级。17 dB 是误差有信号的 14% —— 那就是"镲发糊、军鼓发沙"。
 *
 * 换更高质量重编码这条路走不通：逐采样标定过，MuseScore **已经用的 q8**
 * （我们自己 q8 编出来是 38 MB / 中位 35.8 dB，和它逐个采样都对得上）。再往上
 * 体积就逼近 PCM 了。所以只能对受伤最重的那部分用 PCM，而那部分恰好很小：
 * 37 套鼓组加 GM 112–119 的打击乐音色，去重之后 238 个采样、21.7 MB。
 * 相比之下整套钢琴一家就 96 MB —— 无损化整个库不现实，无损化打击乐很现实。
 *
 * 文件由 `tools/build-percussion-hq.mjs` 生成，那里有完整的取舍记录。
 */
const PERCUSSION_HQ = {
    name: tm('无损打击乐'),
    /*
     * 自己域名下，不走 CDN。一是国内能拉到，二是 jsDelivr 对 GitHub 上超过
     * 20 MB 的文件直接返回 403，这份正好超。
     */
    url: '/soundfonts/percussion-hq.sf2',
    bytes: 22736026,
    licence: tm('MIT（MuseScore_General 的一部分）')
} as const;

/** 合成器里这一层的 id。两条路（离线、实时）共用，排序时按它认。 */
const PATCH_ID = 'percussion';
const MAIN_ID = 'main';

export type PercussionHqStatus =
    /** 用户关掉了。 */
    | 'off'
    /** 还没开始下。 */
    | 'idle'
    | 'loading'
    | 'ready'
    /** 下载或解析失败，鼓退回底库那份。 */
    | 'failed'
    /** 底库本身就是无损的，这一层是多余的，不下。 */
    | 'redundant';

export interface PercussionHqState {
    status: PercussionHqStatus;
    progress: Unit;
    /** 失败原因，直接显示给用户。 */
    reason?: string;
}

let patchWanted = true;
let patchBank: BasicSoundBank | null = null;
let patchBytes: ArrayBuffer | null = null;
let patchLoading: Promise<void> | null = null;
/**
 * 补丁在"什么都还没开始"时该是什么状态。
 *
 * 有三处要它：初值、换音色库、放掉整个音色库。**必须是一个函数而不是各写各的**
 * —— 上一版就是各写各的，于是 `setSoundfontSource` 刚把状态改成 `redundant`，
 * 紧接着 `disposePlayers → disposeSoundfont` 又无脑写回 `idle`，界面在下载那
 * 两百兆的整个过程里都写着"稍后补下来 21.7 MB"，而那是假的。
 */
const patchRest = (): PercussionHqStatus =>
    (!patchWanted ? 'off' : source.lossless ? 'redundant' : 'idle');

let patchState: PercussionHqState = {status: patchRest(), progress: 0};
const patchListeners = new Set<(s: PercussionHqState) => void>();

const publishPatch = (patch: Partial<PercussionHqState>): void => {
    patchState = {...patchState, ...patch};
    for (const fn of [...patchListeners]) {
        try {
            fn(patchState);
        } catch (error) {
            console.warn('[sound2] 打击乐补丁状态订阅者抛异常', error);
        }
    }
};

export const percussionHqState = (): PercussionHqState => patchState;

/** 订阅补丁状态。订阅时先收一次当前值，返回退订函数。 */
export const subscribePercussionHq = (
    fn: (s: PercussionHqState) => void
): (() => void) => {
    patchListeners.add(fn);
    try {
        fn(patchState);
    } catch (error) {
        console.warn('[sound2] 打击乐补丁状态订阅者抛异常', error);
    }
    return () => {
        patchListeners.delete(fn);
    };
};

/**
 * 把当前该挂的库按优先级挂到一个离线引擎上。
 *
 * 顺序是**显式设的**，不靠 `addSoundBank` 的调用次序 —— 补丁可能比底库先到，
 * 也可能后到，两种次序都得给出同一个结果。
 */
const applyBanks = (proc: SpessaSynthProcessor, which: BasicSoundBank | null,
    withPatch: boolean): void => {
    const manager = proc.soundBankManager;
    if (which) {
        manager.addSoundBank(which, MAIN_ID);
    }
    if (withPatch && patchBank) {
        manager.addSoundBank(patchBank, PATCH_ID);
        manager.priorityOrder = [PATCH_ID, MAIN_ID];
    }
};

/**
 * 这个库该不该叠无损打击乐补丁。
 *
 * 补丁是从 MuseScore 里抠出来的鼓，只对**出厂的有损库**成立。钉了自己传的
 * 吉他库的轨道再叠一层 MuseScore 的鼓毫无意义 —— 用户要的就是那个库自己的
 * 声音；无损库更不用叠，它的鼓本来就是同一份 PCM。
 */
const patchAppliesTo = (id: string): boolean => {
    const from = id === source.id ? source : pinned.get(id)?.source;
    return !!from && !from.user && !from.lossless;
};

/**
 * 补丁到货之后，挂到已经建起来的引擎和合成器上。
 *
 * 引擎是按采样率缓存的，补丁通常比底库晚到，那时候可能已经有引擎在用了。
 * 烤好的采样也要作废：里面的鼓是用底库那份有损采样烤的。
 */
const attachPatch = (): void => {
    if (!patchBank) {
        return;
    }
    for (const engine of engines.values()) {
        if (patchAppliesTo(engine.bankId)) {
            applyBanks(engine.proc, engine.bank, true);
        }
    }
    rendered.clear();
    renderedFrames = 0;
    for (const rt of realtimes.values()) {
        const synth = rt.synth;
        if (!synth || !patchBytes || !patchAppliesTo(rt.bankId)) {
            continue;
        }
        // 和底库一样：addSoundBank 会把 ArrayBuffer transfer 进 worklet，
        // 传原件的话我们手上这份当场变成空的。
        const copy = patchBytes.slice(0);
        void (async (): Promise<void> => {
            try {
                await synth.soundBankManager.addSoundBank(copy, PATCH_ID);
                synth.soundBankManager.priorityOrder = [PATCH_ID, MAIN_ID];
            } catch (error) {
                console.warn('[sound2] 打击乐补丁挂不上实时合成器', error);
            }
        })();
    }
};

/**
 * 把补丁弄到手。
 *
 * **不会 reject，也不会挡住底库。** 底库 ready 之后才在后台开始下这一份：
 * 编辑器该能用的时间点不变，鼓过一会儿自己变干净。拉不到就当没有，底库
 * 里本来就有一套（有损的）鼓。
 */
const loadPercussionHq = (): Promise<void> => {
    if (!patchWanted || patchBank || !bank) {
        return Promise.resolve();
    }
    /*
     * 底库已经是 PCM 的，这一层里的采样和它一模一样 —— 下了也是原地踏步，
     * 白花 21.7 MB。开关状态不动：换回有损底库时它自己会再下。
     */
    if (source.lossless) {
        publishPatch({status: 'redundant', progress: 1, reason: undefined});
        return Promise.resolve();
    }
    if (patchLoading) {
        return patchLoading;
    }
    const mine = generation;
    const current = (): boolean => mine === generation;
    patchLoading = (async (): Promise<void> => {
        publishPatch({status: 'loading', progress: 0, reason: undefined});
        let bytes: ArrayBuffer | null = null;
        try {
            bytes = await cacheGet(PERCUSSION_HQ.url);
        } catch {
            bytes = null;
        }
        if (!bytes) {
            try {
                bytes = await download(PERCUSSION_HQ, (loaded, total) => {
                    if (current() && patchWanted) {
                        publishPatch({status: 'loading', progress: loaded / total});
                    }
                });
            } catch (error) {
                patchLoading = null;
                if (current()) {
                    publishPatch({
                        status: 'failed', progress: 0,
                        reason: t('打击乐补丁下载失败（{p}）', {p: describe(error)})
                    });
                }
                return;
            }
            void cachePut(PERCUSSION_HQ.url, bytes.slice(0)).catch(() => undefined);
        }
        if (!current() || !patchWanted) {
            patchLoading = null;
            return;
        }
        try {
            if (!core) {
                core = await import('spessasynth_core');
            }
            patchBank = core.SoundBankLoader.fromArrayBuffer(bytes.slice(0));
            patchBytes = bytes;
        } catch (error) {
            patchLoading = null;
            // 缓存里那份可能是断网下到一半的，扔掉，不然重试永远读同一份坏文件。
            void cachePut(PERCUSSION_HQ.url, new ArrayBuffer(0)).catch(() => undefined);
            if (current()) {
                publishPatch({
                    status: 'failed', progress: 0,
                    reason: t('无法解析打击乐补丁（{p}）', {p: describe(error)})
                });
            }
            return;
        }
        patchLoading = null;
        attachPatch();
        publishPatch({status: 'ready', progress: 1, reason: undefined});
    })();
    return patchLoading;
};

/** 补丁开着没有。 */
export const percussionHqEnabled = (): boolean => patchWanted;

/**
 * 开关无损打击乐。
 *
 * 关掉是**真的卸下来**，不是留着不用：那 21.7 MB 的采样在合成器里占着内存。
 * 关掉之后烤好的采样也要作废，不然鼓还是补丁那份，看起来像开关没生效。
 */
export const setPercussionHqEnabled = (on: boolean): void => {
    if (on === patchWanted) {
        return;
    }
    patchWanted = on;
    if (on) {
        publishPatch({status: patchRest(), progress: 0, reason: undefined});
        void loadPercussionHq();
        return;
    }
    patchBank = null;
    patchBytes = null;
    patchLoading = null;
    for (const engine of engines.values()) {
        try {
            engine.proc.soundBankManager.deleteSoundBank(PATCH_ID);
        } catch {
            /* 还没挂上就被关了。 */
        }
    }
    rendered.clear();
    renderedFrames = 0;
    for (const rt of realtimes.values()) {
        void rt.synth?.soundBankManager.deleteSoundBank(PATCH_ID)
            .catch(() => undefined);
    }
    publishPatch({status: patchRest(), progress: 0, reason: undefined});
};

/* ======================================================================
 * 6. 离线渲染 / 兜底：把一个音烤成采样
 *
 * `SpessaSynthProcessor` 是纯 JavaScript 的，`process()` 同步把音频写进
 * Float32Array —— 没有 AudioWorklet、没有跨线程消息、和上下文是不是离线
 * 完全无关。离线渲染必须走这里，理由见文件头。
 * ==================================================================== */

/**
 * 一次 `process()` 喂多少帧。**必须是 128。**
 *
 * 这不是性能参数，是**正确性**参数。`SpessaSynthProcessor` 是照着 AudioWorklet
 * 写的：音量包络、调制包络、LFO、控制器平滑，全都是**每调用一次 `process()`
 * 推进一步**，而 AudioWorklet 的一步固定是 128 帧（一个渲染量子）。
 *
 * 上一版这里是 4096，旁边还写着"128 是默认值，太小了，纯粹是函数调用开销"——
 * 那句话是错的。喂 4096 帧一块，等于让包络按 93 毫秒一步走：几毫秒就该走完的
 * 起音被摊平成几十毫秒的斜坡，**每个乐器、每个音色库都一样**。用户报的"所有
 * 乐器都有淡入效果、非常不干净"就是它。
 *
 * 实测（MuseScore 音色库，C4，力度 110，到达峰值一半所需时间）：
 *
 *   | 乐器     | 4096 帧一块 | 128 帧一块 |
 *   |---------|------------|-----------|
 *   | 大钢琴   | 44.4 ms    | 5.6 ms    |
 *   | 尼龙吉他 | 45.9 ms    | 9.4 ms    |
 *   | 合成鼓   | 46.8 ms    | 7.8 ms    |
 *   | 底鼓     | 19.9 ms    | 5.6 ms    |
 *   | 小提琴   | 107 ms     | 56.9 ms   |
 *
 * 小提琴还是慢 —— 那是它**本来**就该慢，音色库里写着的慢起音留住了。修对了的
 * 标志正是"该快的快了、该慢的没变"。
 *
 * 代价：同样烤 40 个音，862 ms → 987 ms，**多 14%**。多出来的全是函数调用
 * 开销（每秒音频多 345 次 `process()`），真正的 DSP 工作量一帧都没变 —— 那句
 * "纯粹是函数调用开销"没说错，错在它值这个价。
 *
 * 顺带解释了这个 bug 为什么难找：**实时那条路（AudioWorklet 合成器）不受影响**，
 * 它跑在真的 worklet 里，量子本来就是 128。只有烤采样这条路会淡入 —— 而它正是
 * 离线渲染（存回工程的那份音频）和音色库刚下完、worklet 还没起来时用的那条。
 */
const QUANTUM = 128;
/** 松键之后最多再渲染这么久，等余音走完。到不了就截断，不能无限等。 */
const RENDER_TAIL: Seconds = 6;
/** 单个音最长烤这么久。按住不放的试听音会被截在这里。 */
const RENDER_HOLD_MAX: Seconds = 12;
/** 时长量化到这个格子上，让不同音符能共用同一份烤好的采样。 */
const RENDER_STEP: Seconds = 0.025;
/**
 * 力度分这么多层。力度层越多，缓存命中率越低。
 *
 * 八层听起来很粗，但它量化的**只有音色**，不是音量 —— 音量那部分由
 * `bufferVoice` 事后补一个增益补回来，见 `velocityBucket`。而音色本来就是
 * 分层的：MuseScore 的大钢琴只有 mf 和 ff 两层采样，八层已经比库本身细。
 */
const RENDER_VEL_STEPS = 8;

/**
 * 一个力度落在哪一层，以及那一层是照哪个力度烤的。
 *
 * 取层的**中点**烤：同一层里的音符共用一份采样，中点的最大误差最小。
 */
const velocityBucket = (velocity: number): {level: number; vel: number} => {
    const level = Math.min(RENDER_VEL_STEPS - 1,
        Math.max(0, Math.floor((velocity / 128) * RENDER_VEL_STEPS)));
    return {
        level,
        vel: Math.min(127, Math.round(((level + 0.5) / RENDER_VEL_STEPS) * 128))
    };
};

/**
 * SF2 默认的力度→音量曲线，近似平方律。
 *
 * 只用来算**两个力度之间的比值**，绝对值不重要 —— 所以不用把 SF2 那条
 * concave 曲线原样实现出来，平方律和它在整个区间上差不到 1 dB。
 */
const velocityGain = (velocity: number): number =>
    (Math.max(1, Math.min(127, velocity)) / 127) ** 2;
/** 缓存上限，按帧数算。8e6 帧的立体声 ≈ 64 MB。 */
const RENDER_CACHE_FRAMES = 8e6;
/** 判定"已经没声了"的门限，用来裁掉尾巴上的静音。 */
const RENDER_SILENCE = 1e-5;

/** 离线引擎上的一条通道。 */
interface EngineChannel {
    ch: number;
    /** 最后一次用到它的时刻，用来挑淘汰谁。 */
    used: number;
}

interface Engine {
    proc: SpessaSynthProcessor;
    /** 这个引擎装的是哪个库。 */
    bankId: string;
    bank: BasicSoundBank;
    /** `program|variant|drums` → 这个引擎上的通道。最多 `MIDI_CHANNELS` 条。 */
    channels: Map<string, EngineChannel>;
    /** 淘汰用的时钟，和实时那边的 `Realtime.clock` 一个意思。 */
    clock: number;
    /** 有没有空转过。刚建的引擎第一次 process() 是静音，见 renderNote。 */
    warm: boolean;
}

/**
 * 引擎表。键是 `采样率|库 id`。
 *
 * 采样率要分，因为离线是 44100 而实时可能是 48000，两边不能混用。
 * **库也要分**，而不是一个引擎挂多个库靠 bank select 选：实测
 * `bankOffset` + CC0 对旋律乐器有效，但**鼓组完全不吃**（CC0 扫 0~127 全都
 * 落回优先级最高的那个库）。一个引擎一个库就没有这些例外，语义是死的。
 *
 * 代价只有 `SpessaSynthProcessor` 本身（声部池 + 通道状态，几百 KB）——
 * 解析好的 `BasicSoundBank` 是**共享的**，采样一个字节都不会重复。
 */
const engines = new Map<string, Engine>();

/** 烤好的采样。键是 `库|program|drums|pitch|力度层|时长格`。 */
const rendered = new Map<string, AudioBuffer>();
let renderedFrames = 0;

const resetEngines = (): void => {
    // 故意不调 destroySynthProcessor()：它会连着把共享的 BasicSoundBank 一起
    // 销毁，别的采样率上的引擎就哑了。引擎本身没有需要手动释放的资源。
    engines.clear();
    rendered.clear();
    renderedFrames = 0;
    /*
     * 实时合成器要**显式销毁**，不能只把引用从表里删掉。
     *
     * 它背后是一个挂在 AudioContext 上的 AudioWorkletNode，还连着各条轨道总线。
     * 只 `realtimes.clear()` 的话那些节点仍然活着、仍然接在图上，而下一次
     * `ensureRealtime` 看到表是空的，**会跳过它自己那段销毁逻辑** —— 于是每换
     * 一次音色库就多留一个合成器，音色库的字节也跟着留着。
     */
    dropRealtimes();
    // 钉住的库跟着一起放掉：换了默认库之后，钉在旧库上的那些引擎已经作废。
    pinned.clear();
    pinnedLoading.clear();
    presetCache.clear();
};

const engineFor = (sampleRate: number, want?: string): Engine | null => {
    const {bank: use, id} = resolveBank(want);
    if (!use || !core) {
        return null;
    }
    const key = `${sampleRate}|${id}`;
    const hit = engines.get(key);
    if (hit) {
        return hit;
    }
    const proc = new core.SpessaSynthProcessor(sampleRate, {
        maxBufferSize: QUANTUM,
        // 混响和合唱由 audio/effects.ts 那条效果链负责。引擎自己再来一层，
        // 一是重复，二是"每个音各带一份混响"和"整轨过一次混响"听起来不一样，
        // 实时和导出就会对不上。
        effectsEnabled: false,
        eventsEnabled: false
    });
    applyBanks(proc, use, patchAppliesTo(id));
    const made: Engine = {
        proc, bankId: id, bank: use, channels: new Map(), clock: 0, warm: false
    };
    engines.set(key, made);
    return made;
};

/**
 * 在离线引擎上给一个乐器要一个通道。
 *
 * 满了就淘汰最久没用过的那条，**不新建**通道 —— 新建的通道声音是坏的，见
 * `MIDI_CHANNELS`。用户在乐器选择器里挨个点着试听，点到第 17 个就开始越来越
 * 小声，就是这里长出来的。
 *
 * 重排通道在这条路上没有任何风险：`renderNote` 每次开头都
 * `stopAllChannels(true)`，一次只烤一个音，烤完才返回，通道上不会有别人的音
 * 还在响。
 */
const engineChannel = (
    engine: Engine, program: number, drums: boolean, variant: number
): number => {
    const key = `${program}|${variant}|${drums ? 1 : 0}`;
    const hit = engine.channels.get(key);
    if (hit) {
        hit.used = ++engine.clock;
        return hit.ch;
    }
    const proc = engine.proc;
    let ch = engine.channels.size;
    if (ch >= MIDI_CHANNELS) {
        let oldestKey: string | null = null;
        let oldest = Infinity;
        for (const [k, slot] of engine.channels) {
            if (slot.used < oldest) {
                oldest = slot.used;
                oldestKey = k;
            }
        }
        const reuse = oldestKey === null ? undefined : engine.channels.get(oldestKey);
        if (!reuse || oldestKey === null) {
            return 0;
        }
        engine.channels.delete(oldestKey);
        ch = reuse.ch;
    }
    setUpChannel(
        drum => proc.midiChannels[ch].setDrums(drum),
        p => proc.programChange(ch, p),
        (cc, v) => proc.controllerChange(ch, cc, v),
        program, drums, variant
    );
    engine.channels.set(key, {ch, used: ++engine.clock});
    return ch;
};

/**
 * 把一个音烤成 AudioBuffer。
 *
 * 松键（noteOff）**烤进采样里**，不靠外面的增益包络去掐 —— 那样钢琴的自然
 * 衰减会被一条直线淡出替掉，实时听到的和导出的就不是一个东西了。代价是
 * 时长要进缓存的键，所以时长量化到 25 ms 一格（听不出来）。
 *
 * @returns 立体声 AudioBuffer；音色库没加载好返回 null。
 */
const renderNote = (
    program: number, drums: boolean, pitch: Midi, velocity: number,
    seconds: Seconds, sampleRate: number, want?: string, variant = 0
): AudioBuffer | null => {
    const engine = engineFor(sampleRate, want);
    if (!engine) {
        return null;
    }
    const hold = Math.min(Math.max(seconds, RENDER_STEP), RENDER_HOLD_MAX);
    const step = Math.max(1, Math.round(hold / RENDER_STEP));
    const {level, vel} = velocityBucket(velocity);
    /*
     * 缓存键用 `engine.bankId` 而不是传进来的 `want`：钉住的库还没下完时
     * `resolveBank` 会先顶默认库，那一段烤出来的采样必须记在**默认库**名下，
     * 不然库到货之后缓存里躺着一堆挂着它名字、实际是别人声音的采样。
     */
    const key = `${engine.bankId}|${program}|${variant}|${drums ? 1 : 0}|${pitch}|${level}|${step}`;
    const cached = rendered.get(key);
    if (cached) {
        return cached;
    }

    const proc = engine.proc;
    const ch = engineChannel(engine, program, drums, variant);
    // 上一个音理论上已经渲染到 voiceCount 归零了，但被 RENDER_TAIL 截断过的
    // 情况下还有残留，不清掉会漏进下一个音的采样里。
    proc.stopAllChannels(true);

    const holdFrames = Math.max(1, Math.round(step * RENDER_STEP * sampleRate));
    const maxFrames = holdFrames + Math.ceil(RENDER_TAIL * sampleRate);
    /*
     * 直接往这两条大数组里按量子写。
     *
     * `process()` 收 `startIndex`，所以不需要中转的小块再 `set()` 拷一遍 ——
     * 一个音要跑几百次量子，省下的是几百次拷贝。它是**叠加**写入（和混响那些
     * 一样），而这两条数组刚 new 出来全是 0，每一段只写一次，所以不用清零。
     */
    const left = new Float32Array(maxFrames);
    const right = new Float32Array(maxFrames);

    /*
     * 先空转几个块把引擎焐热。
     *
     * 刚 `new` 出来的 `SpessaSynthProcessor` **第一次 process() 出来是静音**：
     * 通道刚建、program change 刚投递，它要跑掉几个块才真正把预设挂上。而我们
     * 这里是"一个音烤一个采样"，那个静音会被尾部裁剪削成空 buffer，`renderNote`
     * 于是返回 null，调用方看到的就是**这个音整个不响**。
     *
     * 实测：新建播放器之后的第一个音必哑（峰值 0、`play()` 返回 null），第二个
     * 音开始正常 —— 用户报的"换完音色库敲第一下没声、win 鼓组完全没声"就是它。
     * 空转是同步的、只有两个块（约 8000 帧），代价可以忽略。
     */
    if (!engine.warm) {
        const warmL = new Float32Array(QUANTUM);
        const warmR = new Float32Array(QUANTUM);
        for (let i = 0; i < 64; i++) {
            warmL.fill(0);
            warmR.fill(0);
            proc.process(warmL, warmR, 0, QUANTUM);
        }
        engine.warm = true;
    }

    proc.noteOn(ch, pitch, vel);

    let done = 0;
    let released = false;
    while (done < maxFrames) {
        const n = Math.min(QUANTUM, maxFrames - done);
        if (!released && done + n > holdFrames) {
            proc.noteOff(ch, pitch);
            released = true;
        }
        proc.process(left, right, done, n);
        done += n;
        // 声部全部回收了就没必要继续渲染静音了 —— 一个鼓点只有 200 ms，
        // 傻等 6 秒尾巴是 30 倍的浪费。
        if (released && proc.voiceCount === 0) {
            break;
        }
    }
    proc.stopAllChannels(true);

    let end = done;
    while (end > 1 && Math.abs(left[end - 1]) < RENDER_SILENCE &&
        Math.abs(right[end - 1]) < RENDER_SILENCE) {
        end--;
    }
    const buffer = new AudioBuffer({length: end, numberOfChannels: 2, sampleRate});
    buffer.copyToChannel(left.subarray(0, end), 0);
    buffer.copyToChannel(right.subarray(0, end), 1);

    // 先进先出地丢老的：一次导出里同一个 (音高, 时长) 会反复用到，
    // 而不同的乐器是一批一批出现的，插入顺序天然接近使用顺序。
    renderedFrames += end;
    while (renderedFrames > RENDER_CACHE_FRAMES && rendered.size > 0) {
        const oldest = rendered.keys().next();
        if (oldest.done) {
            break;
        }
        renderedFrames -= rendered.get(oldest.value)?.length ?? 0;
        rendered.delete(oldest.value);
    }
    rendered.set(key, buffer);
    return buffer;
};

/** 抢占淡出时长，和 audio/sampler.ts 一致。 */
const STEAL_FADE: Seconds = 0.01;
/** 提前松键时的淡出时长。烤进采样的那一段 release 已经过不去了，只能淡。 */
const CUT_FADE: Seconds = 0.08;

/** 用烤好的采样发一个音。实时和离线共用这一条。 */
const bufferVoice = (
    program: number, drums: boolean, pitch: Midi, velocity: number,
    when: Seconds, duration: Seconds, destination: AudioNode,
    want?: string, variant = 0
): Voice | null => {
    const ac = destination.context;
    const buffer = renderNote(
        program, drums, pitch, velocity, duration, ac.sampleRate, want, variant);
    if (!buffer || buffer.length === 0) {
        return null;
    }
    const source = ac.createBufferSource();
    source.buffer = buffer;
    const gain = ac.createGain();
    /*
     * 把力度量化掉的那点音量补回来。
     *
     * 采样是照所在层的中点力度烤的，一层跨 16 个力度值 —— 直接用的话，一条从
     * pp 推到 ff 的渐强会走成八级台阶，而且**实时听到的和导出的还不一样**：
     * 实时那条路走的是真的合成器，力度是连续的。
     *
     * 补的是中点力度和真实力度之间的**比值**。音色仍然是那一层的音色（本来就
     * 该如此，音色库自己就是分层的），变的只有音量，台阶就没了。
     */
    gain.gain.value = velocityGain(velocity) / velocityGain(velocityBucket(velocity).vel);
    source.connect(gain);
    gain.connect(destination);

    let endsAt = when + buffer.duration;
    // 采样里烤进去的松键时刻。早于它松键才要淡出，正好等于它的（走带就是这样）
    // 什么都不用做。
    const bakedOff = when + Math.min(Math.max(duration, RENDER_STEP), RENDER_HOLD_MAX);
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
    source.start(when);
    source.stop(endsAt);

    const fade = (at: Seconds, time: Seconds): void => {
        if (done || at >= endsAt) {
            return;
        }
        gain.gain.cancelScheduledValues(at);
        gain.gain.setValueAtTime(gain.gain.value, at);
        gain.gain.linearRampToValueAtTime(0, at + time);
        endsAt = at + time;
        try {
            source.stop(endsAt);
        } catch {
            // 已经停过的 source 再 stop 会抛；那就是已经结束了，没事。
        }
    };

    return {
        release: (at: Seconds) => {
            if (at < bakedOff - RENDER_STEP) {
                fade(at, CUT_FADE);
            }
        },
        steal: (at: Seconds) => fade(at, STEAL_FADE),
        get endsAt(): Seconds {
            return endsAt;
        },
        /*
         * 烤出来的采样是**定速播放的一段波形**，所以弯音和揉弦只能靠改播放速度
         * 实现 —— `detune` 正好是 AudioBufferSourceNode 自带的、以音分为单位的
         * 那个参数。
         *
         * 副作用是音长会跟着变（升高八度就短一半）。实际用到的弯音多在 ±2 个
         * 半音，长度差不到 12%，而 `source.stop(endsAt)` 卡在原来的时刻上，
         * 听感上只是尾巴稍微短了一点。真正的 SoundFont 合成器（realtime 那条路）
         * 不走这里，它按采样率重算，没有这个问题。
         */
        detune: source.detune
    };
};

/* ======================================================================
 * 7. 实时：AudioWorklet 合成器
 * ==================================================================== */

/** 一条通道被派给了谁。 */
interface Lane {
    ch: number;
    /** 这条通道的音接到哪个节点。换了就要重接。 */
    dest: AudioNode | null;
    /** 最近一次用到的序号，通道不够时按它淘汰。 */
    used: number;
    /** 已经告诉合成器的弯音范围，半音。没设过是 undefined。 */
    bendRange?: number;
}

interface Realtime {
    ac: BaseAudioContext;
    /** 这个合成器装的是哪个库。 */
    bankId: string;
    /** worklet 建起来之前是 null，那段时间实时发声走烤采样那条路。 */
    synth: WorkletSynthesizer | null;
    /** worklet 那边真的能发声了。 */
    ready: boolean;
    /** `program|变体|drums|目的地` → 通道。 */
    lanes: Map<string, Lane>;
    clock: number;
}

/*
 * ## 为什么是"一个库一个合成器"，而不是一个合成器挂多个库
 *
 * `addSoundBank(bank, id, offset)` 的 offset 是**加在库自己的 bankMSB 上**的，
 * 而通道上的 CC0（bank select）**本来就是用来选变体音色的** —— MuseScore 的
 * 尤克里里在 bank 8 program 24，管风琴的表情版在 bank 17。一个合成器挂多个库
 * 时这两件事抢同一个 CC0，实测结果：
 *
 *   - 库 B 挂在 offset 8 → CC0=8 被库 A 自己的 bank 8 抢走，**B 整个够不到**
 *   - 鼓组更彻底：offset 对它完全无效，CC0 扫 0~127 全落回优先级最高的那个库
 *
 * 一个库一个合成器就没有这些例外：CC0 只管变体，库靠引擎分开，鼓也正常。
 * 代价是每个库都要往 worklet 里传一份字节（`addSoundBank` 是 transfer 的）。
 */

/**
 * 同时最多几个实时合成器。
 *
 * 超出的库走烤采样那条路 —— 声音一样对，只是多花点 CPU。卡这个数是因为每个
 * 合成器在 worklet 里都占着一整份采样：默认库 38 MB，再来三个专用库就是
 * 一百多兆。四个是"主音色 + 吉他 + 钢琴 + 鼓"这种真实配置的上限。
 */
const MAX_REALTIME = 4;

/** 实时那边的通道上限。理由见 `MIDI_CHANNELS`。 */
const MAX_LANES = MIDI_CHANNELS;

/**
 * 建合成器之前，音频时钟至少要往前走这么多秒，才算 worklet 作用域真的在渲染。
 * 三十毫秒是量出来的：这台机器上一次设备回调是十毫秒，留三次的余量。
 */
const WORKLET_WARM: Seconds = 0.03;
/** 等作用域热起来最多等这么久（毫秒）。等不到也照常建 —— 宁可晚一点也不能不出声。 */
const WORKLET_WARM_MAX_MS = 1000;
/**
 * 处理器的钟比 ctx 慢过这个数就是坏了，这个合成器得重建。
 *
 * 正常是 0；回执在主线程上排队会让样本偏小几十毫秒，所以门槛留到四分之一秒 ——
 * 真出事的时候这个数是"上下文已经跑了多少秒"，动辄好几秒，不会擦边。
 */
const SKEW_BAD: Seconds = 0.25;

/** 库 id → 实时合成器。全部挂在同一个 AudioContext 上。 */
const realtimes = new Map<string, Realtime>();
/** 哪些上下文已经 addModule 过了。同一个上下文加两次会抛。 */
const moduled = new WeakSet<BaseAudioContext>();
/** 哪些上下文的 worklet 作用域已经确认在渲染了。见 `warmWorkletClock`。 */
const warmed = new WeakSet<BaseAudioContext>();
/** 给 AudioNode 编个号，好把它拼进通道的键里。 */
const nodeIds = new WeakMap<AudioNode, number>();
let nodeSeq = 0;

const nodeId = (node: AudioNode): number => {
    let id = nodeIds.get(node);
    if (id === undefined) {
        id = ++nodeSeq;
        nodeIds.set(node, id);
    }
    return id;
};

/** 一条通道的初始化，实时和离线两个引擎共用同一套动作。 */
const setUpChannel = (
    setDrums: (drums: boolean) => void,
    program: (p: number) => void,
    cc: (controller: MIDIController, value: number) => void,
    programNumber: number,
    drums: boolean,
    /** 用哪个 bank MSB 选音色。离线引擎一个库一个引擎，永远是 0。 */
    bankMsb = 0
): void => {
    // 先定通道类型再选音色：`setDrums` 会切 bank，切完还要重新 programChange。
    setDrums(drums);
    // bank select 要排在 programChange **之前**：选音色的那一刻才读它。
    cc(CC_BANK_MSB, bankMsb);
    cc(CC_BANK_LSB, 0);
    program(((Math.round(programNumber) % 128) + 128) % 128);
    // 通道音量和表情推满：音量是 audio/graph.ts 那条轨道总线的活，
    // 两处各推一次的话，推子拉到一半会变成四分之一。
    cc(CC_VOLUME, 127);
    cc(CC_EXPRESSION, 127);
    /*
     * 呼吸控制器也推满。
     *
     * 库里那些名字带 "Expr." 的变体（MuseScore 的 bank 17/18，Roland 那边的
     * 高位 bank 也一样）是**连续控制乐器**：音量整个挂在 CC2 上，CC2=0 时按
     * 设计就一点声音都没有。这是 MIDI 键盘接了呼吸控制器才有的玩法，而我们
     * 这儿没有那个东西 —— 用户在选择器里点中它只会以为坏了。
     *
     * 量过：这批预设 CC2 从 0 推到 127，峰值差四个数量级（0.00001 → 0.096）；
     * 而常规预设根本没有挂在 CC2 上的调制器，推满对它们毫无影响。
     *
     * 推满不等于放弃动态：CC11 照样压得下去（同一条音 CC11=20 时是 0.0043），
     * 所以表情曲线在这些音色上仍然管用。MIDI 文件自己发的 CC2 也会盖掉这里。
     */
    cc(CC_BREATH, 127);
    // 混响和合唱发送归零，理由同 engineFor。
    cc(CC_REVERB, 0);
    cc(CC_CHORUS, 0);
};

/** 这个库的原始字节，实时那条路要给 worklet 送一份拷贝。 */
const bytesOfBank = (id: string): ArrayBuffer | null =>
    (id === source.id ? bankBytes : pinned.get(id)?.bytes ?? null);

/**
 * 等 AudioWorklet 的全局作用域真的开始渲染，再去建合成器。
 *
 * ## 为什么要等
 *
 * 排音符靠的是 `noteOn(..., {time: 绝对时刻})`，而处理器拿这个时刻去比的是
 * **它自己那只钟**：构造的那一刻读一次 `AudioWorkletGlobalScope.currentTime`
 * 当原点，之后只按渲染过的帧数往前加，再也不跟 `AudioContext.currentTime`
 * 对表（spessasynth 只给 Worker 那条路做了 `timeOffset` 校准，worklet 这条路
 * 它假定两只钟天生一致）。
 *
 * 而作用域那只钟在渲染出第一个量子之前是 **0**：`addModule()` 的 promise 兑现
 * 得比音频线程真正装上 worklet 早，紧接着建出来的处理器读到的就是这个 0。于是
 * 原点比真实时刻早了整整 `ctx.currentTime` 那么多，每个音符都要等处理器的钟追
 * 上来才响 —— 整首曲子**晚这么多**。
 *
 * 量到的数：上下文已经跑了 46.4 秒时打开音乐编辑器，处理器的钟差 −46370 毫秒，
 * 排在一秒后的音符三秒内根本没出声；重建一次合成器之后差 0.0 毫秒、实测起音
 * 误差 1.0 毫秒。这就是"偶发的后置"和"切一下音色库就好了"的全部原因 —— 换库
 * 会 `dropRealtimes()` 重建合成器，那时候作用域早就热了。
 *
 * ## 为什么判据是"音频时钟走了"而不是"睡够多少毫秒"
 *
 * 装 worklet 的那段时间音频线程根本没在渲染，`ctx.currentTime` 是不动的。实测
 * 交错跑 10 轮：不等，10/10 中招；`setTimeout` 睡 20 毫秒，还是 10/10 中招；
 * 等音频时钟真的往前走够（试验里是 20 毫秒，这里留到 `WORKLET_WARM`），0/10。
 * 睡多久都不对，要等的是那只钟。
 *
 * 挂起的上下文一个量子都不会渲染，等也是白等（那会儿也没人在听），直接回去；
 * 万一真等不到，`startRealtime` 里还有一道兜底会把合成器重建一次。
 */
const warmWorkletClock = async (ac: BaseAudioContext): Promise<void> => {
    if (warmed.has(ac) || ac.state !== 'running') {
        return;
    }
    const from = ac.currentTime;
    const until = Date.now() + WORKLET_WARM_MAX_MS;
    while (ac.currentTime - from < WORKLET_WARM && Date.now() < until) {
        await new Promise(done => {
            setTimeout(done, 4);
        });
    }
    if (ac.currentTime - from >= WORKLET_WARM) {
        warmed.add(ac);
    }
};

/**
 * 盯着合成器报回来的时钟，算出它比 `ctx` 慢了多少秒（0 是对的，负数是慢）。
 *
 * worklet 每条回执里都带一个 `currentTime`，那就是处理器自己那只钟。消息排到
 * 主线程要花时间，所以每个样本都偏小（更负）；取**最大**的那个就是延迟最小、
 * 最接近真值的估计。
 *
 * `worklet` 在库里是 protected 的，这里伸手进去只为读一个数、不改任何东西 ——
 * 这只钟对不对是这一整块能不能准时发声的前提，没有别的口子能看到它。
 */
const watchClock = (synth: WorkletSynthesizer, ac: BaseAudioContext): (() => Seconds) => {
    let best = Number.NEGATIVE_INFINITY;
    const port = (synth as unknown as {worklet?: AudioWorkletNode}).worklet?.port;
    port?.addEventListener('message', (event: MessageEvent) => {
        const at = (event.data as {currentTime?: number} | null)?.currentTime;
        if (typeof at === 'number') {
            best = Math.max(best, at - ac.currentTime);
        }
    });
    // 一条回执都没收到就当它是对的：没有证据不等于有罪，重建一次要再解析几十兆。
    return () => (best === Number.NEGATIVE_INFINITY ? 0 : best);
};

/** 建一个装着指定库的实时合成器。失败不抛 —— 发声会自动退到烤采样那条路。 */
const startRealtime = (ac: BaseAudioContext, bankId: string): Realtime => {
    const made: Realtime = {
        ac, bankId, synth: null, ready: false, lanes: new Map(), clock: 0
    };
    const t0 = performance.now();
    void (async (): Promise<void> => {
        try {
            const lib = await import('spessasynth_lib');
            if (!moduled.has(ac)) {
                await ac.audioWorklet.addModule(processorUrl);
                moduled.add(ac);
            }
            const bytes = bytesOfBank(bankId);
            if (!bytes) {
                return;
            }
            /*
             * 最多建两次。
             *
             * `warmWorkletClock` 挡掉的是已知那条路；万一还是拿到一只错的钟
             * （别的引擎、或者等超时了），第二次一定是对的 —— 第一次已经让作用域
             * 渲染了几十兆解析那么久。代价是白解析一遍音色库，只在真出事时付。
             */
            for (let attempt = 0; attempt < 2; attempt++) {
                await warmWorkletClock(ac);
                const synth = new lib.WorkletSynthesizer(ac);
                made.synth = synth;
                const skew = watchClock(synth, ac);
                // addSoundBank 会把 ArrayBuffer **transfer** 进 worklet，
                // 传原件的话我们手上这份当场变成长度 0，离线那条路就废了。
                await synth.soundBankManager.addSoundBank(bytes.slice(0), MAIN_ID);
                // 补丁可能已经在手上（换 AudioContext 重建合成器时就是这样），
                // 那就一起挂上；还没到的话由 attachPatch 补挂。
                if (patchBytes && patchAppliesTo(bankId)) {
                    await synth.soundBankManager.addSoundBank(patchBytes.slice(0), PATCH_ID);
                    synth.soundBankManager.priorityOrder = [PATCH_ID, MAIN_ID];
                }
                await synth.isReady;
                if (realtimes.get(bankId) !== made) {
                    // 这一轮已经作废（换库了、换上下文了），别再往下走。
                    return;
                }
                const off = skew();
                if (off < -SKEW_BAD && attempt === 0) {
                    console.warn(`[sound2] 实时合成器的钟比上下文慢 ${Math.round(-off * 1000)}ms，重建一次`);
                    try {
                        synth.destroy();
                    } catch {
                        /* 还没建起来就拆，没什么可拆的。 */
                    }
                    made.synth = null;
                    continue;
                }
                made.ready = true;
                // 就绪之前发的音都走主线程烤采样，界面会卡；这个数字是查卡顿的第一线索。
                console.info(t('[sound2] 实时合成器就绪 {bankId} {p}ms', {bankId, p: Math.round(performance.now() - t0)})
                    + t(' 时钟差 {p}ms', {p: Math.round(off * 1000)}));
                if (off < -SKEW_BAD) {
                    // 重建过一次还是慢：照常发声（总比没声音强），但这条必须留下来 ——
                    // 上一次这个 bug 没人发现，就是因为它一声不吭。
                    console.warn(`[sound2] 实时合成器的钟仍然慢 ${Math.round(-off * 1000)}ms，声音会整体后置`);
                }
                return;
            }
        } catch (error) {
            // 不改成 fallback 状态：音色库本身是好的，只是 worklet 起不来，
            // 烤采样那条路照样出声，用户不需要知道这件事。
            console.warn('[sound2] GM 实时合成器起不来，退回逐音符渲染', error);
        }
    })();
    return made;
};

/** 把所有实时合成器拆掉。换库、换上下文、关编辑器都要。 */
const dropRealtimes = (): void => {
    for (const rt of realtimes.values()) {
        try {
            rt.synth?.destroy();
        } catch {
            /* 还没建起来就被拆了，没什么可拆的。 */
        }
    }
    realtimes.clear();
};

/**
 * 要一个装着指定库的实时合成器。
 *
 * 已经满了（`MAX_REALTIME`）就返回 null，那条轨走烤采样 —— 声音一样对。
 */
const ensureRealtime = (ac: BaseAudioContext, bankId: string): Realtime | null => {
    if (!bytesOfBank(bankId)) {
        return null;
    }
    const hit = realtimes.get(bankId);
    if (hit) {
        if (hit.ac === ac) {
            return hit;
        }
        // 换了 AudioContext（工程重载会重建 audioEngine）：旧的那些连着一个
        // 已经没用的上下文，留着只是占内存，而且接在错的图上。
        dropRealtimes();
    }
    if (realtimes.size >= MAX_REALTIME) {
        return null;
    }
    const made = startRealtime(ac, bankId);
    realtimes.set(bankId, made);
    return made;
};

/** 给一个乐器 + 目的地要一条通道，并把它接到目的地上。 */
const laneFor = (
    rt: Realtime, program: number, drums: boolean, destination: AudioNode,
    /** 变体号（MIDI 的 bank MSB）。0 是标准那一档。 */
    variant: number
): Lane | null => {
    const synth = rt.synth;
    if (!synth) {
        return null;
    }
    const key = `${program}|${variant}|${drums ? 1 : 0}|${nodeId(destination)}`;
    const hit = rt.lanes.get(key);
    if (hit) {
        hit.used = ++rt.clock;
        if (hit.dest !== destination) {
            synth.connectChannel(destination, hit.ch);
            hit.dest = destination;
        }
        return hit;
    }
    let ch = rt.lanes.size;
    if (ch >= MAX_LANES) {
        // 淘汰最久没用过的那一条。同时用到 16 个"乐器 × 轨道"组合的工程
        // 现实里不存在，真到了这一步，最老的那条也是最不可能正在响的。
        let oldestKey: string | null = null;
        let oldest = Infinity;
        for (const [k, lane] of rt.lanes) {
            if (lane.used < oldest) {
                oldest = lane.used;
                oldestKey = k;
            }
        }
        if (oldestKey === null) {
            return null;
        }
        const reuse = rt.lanes.get(oldestKey);
        if (!reuse) {
            return null;
        }
        rt.lanes.delete(oldestKey);
        if (reuse.dest) {
            synth.disconnectChannel(reuse.dest, reuse.ch);
        }
        ch = reuse.ch;
    }
    setUpChannel(
        drum => synth.midiChannels[ch]?.setDrums(drum),
        p => synth.programChange(ch, p),
        (controller, value) => synth.controllerChange(ch, controller, value),
        program, drums, variant
    );
    synth.connectChannel(destination, ch);
    const lane: Lane = {ch, dest: destination, used: ++rt.clock};
    rt.lanes.set(key, lane);
    return lane;
};

/** 走 worklet 发一个音。 */
const workletVoice = (
    rt: Realtime, program: number, drums: boolean, pitch: Midi, velocity: number,
    when: Seconds, duration: Seconds, destination: AudioNode, variant: number
): Voice | null => {
    const lane = laneFor(rt, program, drums, destination, variant);
    const synth = rt.synth;
    if (!lane || !synth) {
        return null;
    }
    const vel = Math.max(1, Math.min(127, Math.round(velocity)));
    const off = when + Math.max(duration, 0.01);
    synth.noteOn(lane.ch, pitch, vel, {time: when});
    synth.noteOff(lane.ch, pitch, {time: off});
    // 松键之后音色自己的 release 有多长，引擎里才知道；这里给一个够用的估计，
    // 调度器只拿它判断"这个音大概什么时候可以不用管了"。
    let endsAt = off + 1;

    return {
        release: (at: Seconds) => {
            if (at >= off) {
                return;
            }
            // 同一个音重复发 noteOff 是幂等的，早的那个说了算。
            synth.noteOff(lane.ch, pitch, {time: at});
            endsAt = at + 1;
        },
        steal: (at: Seconds) => {
            // MIDI 没有"立刻掐掉这一个音"的消息，All Sound Off 会把整条通道
            // 一起掐了。这里就走正常松键 —— 重复按同一个键时，SoundFont 合成器
            // 本来就是靠 noteOff + noteOn 重新触发的。
            synth.noteOff(lane.ch, pitch, {time: at});
            endsAt = at + 1;
        },
        get endsAt(): Seconds {
            return endsAt;
        }
    };
};

/* ======================================================================
 * 8. 播放器
 * ==================================================================== */

const isOffline = (ac: BaseAudioContext): boolean =>
    (typeof OfflineAudioContext !== 'undefined' && ac instanceof OfflineAudioContext) ||
    'startRendering' in ac;

/**
 * 一个 GM 乐器的播放器。
 *
 * **拿到的一瞬间就能用**：音色库还没下完时 `ready` 是假、`play()` 走
 * `fallback` 给的兜底播放器（21 个 Scratch 采样里最接近的那个），下完了自动
 * 接管。这是 `audio/graph.ts` 的 `playerFor` 要的形状。
 *
 * 三条发声路径，按上下文自己挑，调用方不用关心：
 *
 *   - 目的地在 `OfflineAudioContext` 上 → 逐音符烤成采样（**必须**，见文件头）；
 *   - 实时、worklet 已经就绪 → AudioWorklet 合成器；
 *   - 实时、worklet 还没就绪或者起不来 → 同样烤采样。第一次按键会多花几十
 *     毫秒渲染，但**一定出声**，这比"前两个音是哑的"好得多。
 *
 * @param program GM 编号 0~127，超范围绕回去。
 * @param drums 走打击乐通道（GM 的 channel 10）。此时 `program` 选的是鼓组，
 *              音高选的是打击乐件，见 `GM_DRUM_KEYS`。
 * @param fallback 音色库加载不出来时用谁顶着。由 `audio/instruments.ts` 提供，
 *                 这样这个文件不用反过来 import 它（会成环）。
 * @param wantBank 这条轨钉住的音色库 id。不给（或者给的就是默认库）就跟着
 *                 默认走 —— 换默认库时这条轨也跟着换，那是绝大多数人要的。
 *                 钉住的那个没下下来 / 在别人机器上不存在时，自动回落到默认库，
 *                 而不是不发声。
 * @param variant 变体号（MIDI bank MSB）。0 或不给是标准那一档。
 */
export const gmPlayer = (
    program: number, drums: boolean, fallback: () => InstrumentPlayer,
    wantBank?: string, variant = 0
): InstrumentPlayer => {
    const at = ((Math.round(program) % 128) + 128) % 128;
    const bankMsb = Math.max(0, Math.min(127, Math.round(variant)));
    let backup: InstrumentPlayer | null = null;

    /*
     * **建播放器的同时就开始加载**，不等第一个音符。
     *
     * 上一版是"第一次真的要发声才开始拉"，听上去省，实际后果是**第一个音必哑**：
     * 那一刻音色库是 null（刚开始下），退到出厂采样，而出厂采样器自己的 mp3
     * 也还没到 —— 两条路都返回 null，那个音就没了。用户报的"敲第一下没声"、
     * "换完音色库鼓组没声"都是它。
     *
     * `playerFor` 是在**排音符之前**建播放器的（切轨道、开编辑器时），所以在这里
     * 起头能给加载留出实打实的时间；真赶不及也只是回到原来的样子，不会更糟。
     */
    void loadSoundfont();
    // 钉住的那份也一起起头，理由同上：等第一个音符再拉，第一个音就是别的音色。
    if (wantBank) {
        void loadPinnedBank(wantBank);
    }
    const primeBackup = (): InstrumentPlayer => {
        if (!backup) {
            backup = fallback();
        }
        return backup;
    };
    // 兜底那份也一起预热：它要下 mp3，比音色库还容易赶不上第一个音。
    primeBackup();

    const useBackup = (): InstrumentPlayer => {
        if (!backup) {
            backup = fallback();
        }
        return backup;
    };

    let started = false;
    const start = (): Promise<boolean> => {
        started = true;
        return loadSoundfont();
    };

    const play: VoiceFactory = (pitch, velocity, when, duration, destination) => {
        /*
         * 判据是**这条轨解析出来的那个库**，不是默认库。
         *
         * 上一版这里写的是 `if (!bank)`，而 `bank` 是默认库那一份。默认库选成
         * 「Scratch 音乐扩展」时它永远是 null —— 于是不管这条轨钉了哪个库，
         * 都在这一行短路成出厂采样，`resolveBank(wantBank)` 后面那一整套根本
         * 走不到。表现就是"换了音源所有声音还是扩展那一套"。
         */
        const use = resolveBank(wantBank);
        if (!use.bank) {
            if (!started) {
                // 第一次真的要发声才开始拉音色库 —— 进编辑器不该白下十几兆。
                void start();
            }
            return useBackup().play(pitch, velocity, when, duration, destination);
        }
        const ac = destination.context;
        if (!isOffline(ac)) {
            const rt = ensureRealtime(ac, use.id);
            if (rt?.ready) {
                const voice = workletVoice(
                    rt, at, drums, pitch, velocity, when, duration, destination, bankMsb
                );
                if (voice) {
                    return voice;
                }
                // 通道要不到（十六条全占着还都在用）时不返回 null —— 那就是
                // 一个音无声无息地丢了，正是最该避免的失败方式。
            }
            // worklet 还没起来：这一下用烤采样顶上，时长按住不放的音要截短，
            // 不然会同步渲染十几秒的音频把界面卡住。
            const baked = bufferVoice(
                at, drums, pitch, velocity, when, Math.min(duration, 1.5), destination,
                wantBank, bankMsb
            );
            if (baked) {
                return baked;
            }
            /*
             * 烤采样也没烤出来：**退到出厂采样，绝不返回 null。**
             *
             * 实测这条路真的会走到：一个 GM 播放器建好之后**第一个音必定是哑的**
             * ——worklet 还在异步启动（`rt.ready` 是假），而离线引擎那边刚建好的
             * `SpessaSynthProcessor` 第一次 `process()` 出来是静音，被尾部静音裁
             * 剪掉之后 `renderNote` 就返回了空。表现是"换完音色库敲第一下没声"，
             * 在鼓上尤其明显（一段鼓点的第一记底鼓消失）。
             *
             * 这个文件头写着"不会有任何一个音变成静音"—— 这一行是那句话的兜底。
             */
            return useBackup().play(pitch, velocity, when, duration, destination);
        }
        const offlineVoice = bufferVoice(
            at, drums, pitch, velocity, when, duration, destination, wantBank, bankMsb);
        // 离线同理：导出时丢一个音比音色差一点严重得多。
        return offlineVoice
            ?? useBackup().play(pitch, velocity, when, duration, destination);
    };

    /**
     * 演奏曲线走 MIDI 通道消息。
     *
     * 只有实时那条路（AudioWorklet 合成器）能接：弯音、揉弦、触后在 SoundFont
     * 里是**通道级**的参数，合成器内部按它们重算每个声部的采样率和 LFO。
     * 离线渲染那边一个音符烤成一段定速波形，通道消息无处可发 —— 返回 false，
     * 让走带改走 `Voice.detune`。
     */
    const automate = (
        kind: AutomationKind, value: number, when: Seconds, destination: AudioNode,
        bendRange = 2
    ): boolean => {
        // 同 play：看的是这条轨的库，不是默认库。
        if (!resolveBank(wantBank).bank || isOffline(destination.context)) {
            return false;
        }
        const rt = ensureRealtime(destination.context, resolveBank(wantBank).id);
        if (!rt?.ready || !rt.synth) {
            return false;
        }
        const lane = laneFor(rt, at, drums, destination, bankMsb);
        if (!lane) {
            return false;
        }
        const synth = rt.synth;
        const cc = Math.max(0, Math.min(127, Math.round(value * 127)));
        switch (kind) {
        case 'bend': {
            // 范围只在变了的时候发：每个控制点都发一次 RPN 是三条消息换一条。
            if (lane.bendRange !== bendRange) {
                synth.pitchWheelRange(lane.ch, bendRange, {time: when});
                lane.bendRange = bendRange;
            }
            const bend = Math.round(8192 + (Math.max(-1, Math.min(1, value)) * 8191));
            synth.pitchWheel(lane.ch, Math.max(0, Math.min(16383, bend)), {time: when});
            return true;
        }
        case 'modulation':
            synth.controllerChange(lane.ch, CC_MODULATION, cc, {time: when});
            return true;
        case 'pressure':
            synth.channelPressure(lane.ch, cc, {time: when});
            return true;
        case 'expression':
            /*
             * 表情**不走这里**，走 audio/graph.ts 轨道总线上那个增益。
             *
             * 那条路对所有乐器都成立（合成器、采样器、出厂采样都在同一条总线
             * 上），而这里只有 GM 音色库能接。两边都发就是同一份衰减乘两遍。
             */
            return false;
        }
        return false;
    };

    return {
        play,
        automate,
        get ready(): boolean {
            return bank ? true : useBackup().ready;
        },
        /**
         * 等到"能发声"。
         *
         * **只等音色库的字节**，绝不等 worklet 握手 —— `audio/render.ts` 是在
         * `startRendering()` 之前 await 这个的，而 worklet 的回执要等音频线程
         * 跑起来才有，在离线上下文（还没开始渲染）和被自动播放策略挂起的实时
         * 上下文上都永远不会来。等它就是死锁。
         */
        whenReady: async () => {
            const ok = await start();
            if (!ok) {
                await useBackup().whenReady();
            }
        },
        dispose: () => {
            backup?.dispose();
            backup = null;
        }
    };
};

/**
 * 把整个 GM 音色库放掉：合成器、烤好的采样、解析出来的音色库本身。
 *
 * 关掉编辑器时调。几十兆的采样常驻内存，对一个不在编辑声音的人是纯浪费。
 * IndexedDB 里的那份**不动** —— 下次打开还要用它免掉一次下载。
 */
export const disposeSoundfont = (): void => {
    dropRealtimes();
    resetEngines();
    bank = null;
    bankBytes = null;
    loading = null;
    failedAt = 0;
    /*
     * 补丁也要放掉。它自己就是 21.7 MB 解析好的采样，留着的话"把整个 GM 音色库
     * 放掉"这句话就是假的。开关状态（`patchWanted`）不动 —— 那是用户的选择，
     * 不该因为关了一次编辑器就被重置。下次进来底库到位时会自己从 IndexedDB
     * 里再读一份，不发网络请求。
     */
    patchBank = null;
    patchBytes = null;
    patchLoading = null;
    publishPatch({status: patchRest(), progress: 0, reason: undefined});
    publish({status: 'idle', progress: 0, loaded: 0, total: source.bytes, fromCache: false});
};
