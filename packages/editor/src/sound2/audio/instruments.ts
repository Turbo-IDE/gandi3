/*
 * 出厂的 21 个乐器和 18 个打击乐 —— 和 music 积木同一套采样、同一套算法。
 *
 * 这里**一个音色都不自己发明**：乐器表、采样点、releaseTime、挑采样点的规则，
 * 全部照抄 scratch-vm 的 `src/extensions/scratch3_music/index.js`。同一个工程里
 * 「用积木弹」和「在编谱器里弹」必须是一个声音，不然用户会以为编辑器坏了。
 *
 * 发声本身交给 audio/sampler.ts：出厂乐器不过是一份音区表来自 INSTRUMENT_INFO
 * 的采样器（设计文档 §4.2）。
 *
 * ── 音色资源是怎么拿到的 ──────────────────────────────────────────────
 *
 * 两条路，按顺序试，都不额外引入任何音色库：
 *
 * 1. **VM 已经解码好的那份**。music 扩展一加载就把 39 个乐器采样和 18 个鼓采样
 *    全 fetch + decodeAudioData 了，结果挂在 `runtime.ext_music` 上
 *    （`_instrumentPlayerArrays[乐器][采样]` / `_drumPlayers[鼓]`，每个是
 *    scratch-audio 的 SoundPlayer，`.buffer` 就是 AudioBuffer）。工程用了音乐
 *    积木时这份现成的就在内存里，直接拿来用 —— 零下载、零解码，而且和积木听到
 *    的是**同一个 AudioBuffer 对象**。
 *
 * 2. **自己 fetch + 解码**。music 扩展是按需加载的，大多数工程根本没加载它，
 *    所以要有自己的路。mp3 文件就在同级 scratch-vm 检出里，用 Vite 的
 *    `import.meta.glob` 在编译期把它们收成一张「路径 → URL」表：开发时走
 *    `/@fs`（vite.config.ts 的 `server.fs.allow` 已经放行了 scratch-vm），
 *    打包时和 VM 自己 `require` 的是同一批文件，Rollup 按文件去重，不会多出
 *    一份拷贝。表是编译期就有的，mp3 本身仍然是用到才下载。
 *
 * 没有走「import VM 的 manifest.js」那条路：那是一个 CommonJS 文件，别名
 * `scratch-vm` 只指到 `src/index.js` 一个文件、带不出子路径，而用相对路径 import
 * 又会在开发服务器上按 ESM 解析、`module.exports` 直接炸。
 *
 * 解码结果按文件路径缓存在模块级：同一个乐器开几条轨、来回切音色，都只解码一次。
 */

import {engine} from '@/vm/engine';
import {findLoop} from '../model/dsp/loopFinder';
import {ctx} from './context';
import {createSampler} from './sampler';
import {gmPlayer} from './soundfont';
import type {
    BuiltinInstrumentInfo,
    FilterSettings,
    Frame,
    InstrumentPlayer,
    Midi,
    SamplerPatch,
    Zone
} from '../model/types';
import {t, tm} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * 21 个出厂乐器，照抄 scratch-vm 的 `INSTRUMENT_INFO`。
 *
 * `name` 取的是 scratch-l10n 的简体中文译名，去掉了前面的序号 —— 序号在
 * `index` 里，要显示成「1 · 钢琴」由界面自己拼。
 *
 * `releaseTime` 是松键之后音量降到零要多久。VM 里有几个乐器没写这个字段，
 * `_playNote` 对它们用 0.01，这里就直接写 0.01，免得每处都要判一次 undefined。
 *
 * `samples` 是有采样的音高。钢琴有 8 个采样点，贝斯 2 个，大提琴 3 个，
 * 其余大多只有一个 C4。
 */
export const BUILTIN: BuiltinInstrumentInfo[] = [
    {index: 0, name: tm('钢琴'), dirName: '1-piano', releaseTime: 0.5,
        samples: [24, 36, 48, 60, 72, 84, 96, 108]},
    {index: 1, name: tm('电钢琴'), dirName: '2-electric-piano', releaseTime: 0.5, samples: [60]},
    {index: 2, name: tm('风琴'), dirName: '3-organ', releaseTime: 0.5, samples: [60]},
    {index: 3, name: tm('吉他'), dirName: '4-guitar', releaseTime: 0.5, samples: [60]},
    {index: 4, name: tm('电吉他'), dirName: '5-electric-guitar', releaseTime: 0.5, samples: [60]},
    {index: 5, name: tm('贝斯'), dirName: '6-bass', releaseTime: 0.25, samples: [36, 48]},
    {index: 6, name: tm('拨弦'), dirName: '7-pizzicato', releaseTime: 0.25, samples: [60]},
    {index: 7, name: tm('大提琴'), dirName: '8-cello', releaseTime: 0.1, samples: [36, 48, 60]},
    {index: 8, name: tm('长号'), dirName: '9-trombone', releaseTime: 0.01, samples: [36, 48, 60]},
    {index: 9, name: tm('单簧管'), dirName: '10-clarinet', releaseTime: 0.01, samples: [48, 60]},
    {index: 10, name: tm('萨克斯管'), dirName: '11-saxophone', releaseTime: 0.01, samples: [36, 60, 84]},
    {index: 11, name: tm('长笛'), dirName: '12-flute', releaseTime: 0.01, samples: [60, 72]},
    {index: 12, name: tm('木长笛'), dirName: '13-wooden-flute', releaseTime: 0.01, samples: [60, 72]},
    {index: 13, name: tm('巴松管'), dirName: '14-bassoon', releaseTime: 0.01, samples: [36, 48, 60]},
    {index: 14, name: tm('唱诗班'), dirName: '15-choir', releaseTime: 0.25, samples: [48, 60, 72]},
    {index: 15, name: tm('颤音琴'), dirName: '16-vibraphone', releaseTime: 0.5, samples: [60, 72]},
    {index: 16, name: tm('八音盒'), dirName: '17-music-box', releaseTime: 0.25, samples: [60]},
    {index: 17, name: tm('钢鼓'), dirName: '18-steel-drum', releaseTime: 0.5, samples: [60]},
    {index: 18, name: tm('马林巴琴'), dirName: '19-marimba', releaseTime: 0.01, samples: [60]},
    {index: 19, name: tm('合成主音'), dirName: '20-synth-lead', releaseTime: 0.1, samples: [60]},
    {index: 20, name: tm('合成柔音'), dirName: '21-synth-pad', releaseTime: 0.25, samples: [60]}
];

/**
 * 18 个打击乐，照抄 scratch-vm 的 `DRUM_INFO`。
 *
 * `index` 是 **1~18**，和 `Note.pitch` 在鼓轨里存的编号、和 music 积木的鼓号
 * 一致（VM 内部数组是 0 开始的，那是它的私事）。`file` 是 assets/drums 下面的
 * 文件名，带扩展名。
 */
export const DRUMS: {index: number; name: string; file: string}[] = [
    {index: 1, name: tm('小军鼓'), file: '1-snare.mp3'},
    {index: 2, name: tm('低音鼓'), file: '2-bass-drum.mp3'},
    {index: 3, name: tm('敲鼓边'), file: '3-side-stick.mp3'},
    {index: 4, name: tm('碎音钹'), file: '4-crash-cymbal.mp3'},
    {index: 5, name: tm('开击踩镲'), file: '5-open-hi-hat.mp3'},
    {index: 6, name: tm('闭击踩镲'), file: '6-closed-hi-hat.mp3'},
    {index: 7, name: tm('铃鼓'), file: '7-tambourine.mp3'},
    {index: 8, name: tm('手掌'), file: '8-hand-clap.mp3'},
    {index: 9, name: tm('音棒'), file: '9-claves.mp3'},
    {index: 10, name: tm('木鱼'), file: '10-wood-block.mp3'},
    {index: 11, name: tm('牛铃'), file: '11-cowbell.mp3'},
    {index: 12, name: tm('三角铁'), file: '12-triangle.mp3'},
    {index: 13, name: tm('邦戈鼓'), file: '13-bongo.mp3'},
    {index: 14, name: tm('康加鼓'), file: '14-conga.mp3'},
    {index: 15, name: tm('卡巴萨'), file: '15-cabasa.mp3'},
    {index: 16, name: tm('刮瓜'), file: '16-guiro.mp3'},
    {index: 17, name: tm('颤音器'), file: '17-vibraslap.mp3'},
    {index: 18, name: tm('锯加鼓'), file: '18-cuica.mp3'}
];

/**
 * 长音要循环延音的乐器（设计文档 §4.2 的第二行）。
 *
 * 判据是「真实乐器能不能一直拉/吹/唱下去」：管风琴、弓弦、管乐、合唱、合成
 * 长音都能；钢琴、拨弦、颤音琴、八音盒这类一敲就开始衰减的**不能**，硬循环
 * 反而听得出接缝。剩下的一律走自然衰减 —— 宁可短，也不用降 playbackRate 去
 * 拉长，那会变调。
 */
const LOOPING = new Set([2, 7, 8, 9, 10, 11, 12, 13, 14, 19, 20]);

/** 全开的低通 = 没有滤波。出厂乐器不挂滤波，见 sampler.ts 的 `filterIsOpen`。 */
const OPEN_FILTER: FilterSettings = {
    kind: 'lowpass',
    cutoff: 20000,
    resonance: 1,
    envAmount: 0,
    keyTrack: 0
};

/** 起音 5 ms（设计文档 §4.2）。VM 是硬切进去的，5 ms 只为消掉那一下爆音。 */
const ATTACK = 0.005;

/**
 * 编译期收进来的采样 URL 表。
 *
 * 键是相对本文件的路径，值是 Vite 给的 URL。下面按 `assets/` 之后那一段重新
 * 索引，因为 Windows 上这个键里的分隔符是反斜杠。
 */
const ASSET_URLS = import.meta.glob<string>(
    '../../../../vm/src/extensions/scratch3_music/assets/**/*.mp3',
    {query: '?url', import: 'default', eager: true}
);

/** `instruments/1-piano/60.mp3` → URL。 */
const URL_BY_PATH: Record<string, string> = {};
for (const [key, url] of Object.entries(ASSET_URLS)) {
    const at = key.replace(/\\/g, '/').lastIndexOf('/assets/');
    if (at >= 0) {
        URL_BY_PATH[key.replace(/\\/g, '/').slice(at + '/assets/'.length)] = url;
    }
}

/** 解码好的采样，按 `instruments/1-piano/60.mp3` 这样的相对路径存。 */
const decoded = new Map<string, AudioBuffer>();

/** 正在下载的，避免同一个文件被两条轨同时拉两遍。 */
const loading = new Map<string, Promise<AudioBuffer>>();

/** 循环点，一份采样算一次（`findLoop` 是几十毫秒级的活，不能每个音符都算）。 */
const loops = new Map<string, {start: Frame; end: Frame; xfade: Frame} | null>();

/** music 扩展的实例；工程没用音乐积木时是 undefined。 */
const musicExtension = (): Any => (engine.vm as Any)?.runtime?.ext_music ?? null;

/** VM 已经解码好的乐器采样。`_instrumentPlayerArrays` 是它的私有字段，取不到就算了。 */
const vmInstrumentBuffer = (instrument: number, sample: number): AudioBuffer | null =>
    musicExtension()?._instrumentPlayerArrays?.[instrument]?.[sample]?.buffer ?? null;

/** VM 已经解码好的鼓采样。`drum` 是 0 开始的，和 VM 的数组一致。 */
const vmDrumBuffer = (drum: number): AudioBuffer | null =>
    musicExtension()?._drumPlayers?.[drum]?.buffer ?? null;

/**
 * 拿一份采样：VM 手上有就用它的，没有就下载解码。
 *
 * @param path assets 下面的相对路径，比如 `instruments/1-piano/60.mp3`。
 * @param fromVm 去 VM 那边找同一份采样的办法。
 */
const sampleBuffer = (path: string, fromVm: () => AudioBuffer | null): Promise<AudioBuffer> => {
    const cached = decoded.get(path);
    if (cached) {
        return Promise.resolve(cached);
    }
    const shared = fromVm();
    if (shared) {
        decoded.set(path, shared);
        return Promise.resolve(shared);
    }
    const already = loading.get(path);
    if (already) {
        return already;
    }
    const url = URL_BY_PATH[path];
    if (!url) {
        return Promise.reject(new Error(t('找不到内置采样 {path}，请确认 scratch-vm 位于同级目录', {path})));
    }
    const job = fetch(url)
        .then(response => response.arrayBuffer())
        .then(bytes => ctx().decodeAudioData(bytes))
        .then(buffer => {
            decoded.set(path, buffer);
            loading.delete(path);
            return buffer;
        })
        .catch(error => {
            loading.delete(path);
            throw error;
        });
    loading.set(path, job);
    return job;
};

/**
 * 一份采样的循环点，算一次缓存住。
 *
 * 把根音换算成赫兹喂给 `findLoop` 当提示 —— 循环长度要是基频周期的整数倍，
 * 知道基频就不用再检测一遍。
 */
const loopFor = (
    path: string, buffer: AudioBuffer, root: Midi
): {start: Frame; end: Frame; xfade: Frame} | null => {
    if (loops.has(path)) {
        return loops.get(path) ?? null;
    }
    let found: {start: Frame; end: Frame; xfade: Frame} | null = null;
    try {
        const hintHz = 440 * Math.pow(2, (root - 69) / 12);
        found = findLoop(buffer.getChannelData(0), buffer.sampleRate, hintHz);
    } catch {
        // 找不到循环点就自然衰减，不是错误 —— 有些采样本来就该衰减。
        found = null;
    }
    loops.set(path, found);
    return found;
};

/**
 * 把 `INSTRUMENT_INFO.samples` 铺成音区表。
 *
 * 边界照抄 `_selectSampleIndexForNote`：它是**倒着找第一个不高于音符的采样点**，
 * 也就是每个采样点管到下一个采样点之前，最低那个再往下一直管到 0。注意这不是
 * 「最近的采样点」—— 钢琴弹 C4 上面的 B4 用的是 C4 的采样，不是 C5 的。
 */
const zonesFor = (info: BuiltinInstrumentInfo): Zone[] =>
    info.samples.map((root, i) => ({
        id: `${info.dirName}/${root}`,
        soundId: `instruments/${info.dirName}/${root}.mp3`,
        name: `${info.name} ${root}`,
        lo: i === 0 ? 0 : root,
        hi: i === info.samples.length - 1 ? 127 : info.samples[i + 1] - 1,
        root,
        velLo: 0,
        velHi: 127,
        start: 0,
        end: 0,
        loop: null,
        gain: 1,
        pan: 0,
        tune: 0
    }));

/**
 * 把一个采样器包上「加载中」的外壳。
 *
 * `createSampler` 自己的 `ready` 是靠轮询 `resolve` 猜的，这里知道确切的加载
 * 完成时刻，就用真的。
 */
const withReady = (player: InstrumentPlayer, ready: Promise<void>): InstrumentPlayer => {
    let loaded = false;
    const settled = ready.then(() => {
        loaded = true;
    }, () => {
        // 加载失败也算"不再加载中"，UI 该停止转圈；发不出声由 play 返回 null 体现。
        loaded = true;
    });
    return {
        play: player.play,
        get ready(): boolean {
            return loaded;
        },
        whenReady: () => settled,
        dispose: player.dispose
    };
};

/**
 * 造一个出厂乐器的播放器（同步版本）。
 *
 * 拿到的一瞬间就能用，只是 `ready` 还是 false、`play()` 还返回 null，采样到齐
 * 之后自己就活了。`audio/graph.ts` 的 `playerFor` 要的是这个形状。
 *
 * @param index 乐器序号 0~20，超出范围按 VM 的 `wrapClamp` 绕回去。
 */
export const builtinPlayer = (index: number): InstrumentPlayer => {
    const at = ((Math.round(index) % BUILTIN.length) + BUILTIN.length) % BUILTIN.length;
    const info = BUILTIN[at];
    const buffers = new Map<string, AudioBuffer>();
    const patch: SamplerPatch = {
        zones: zonesFor(info),
        // decay/sustain 是 VM 没有的段：它起音之后一直是满的，直到 release。
        ampEnv: {attack: ATTACK, decay: 0, sustain: 1, release: info.releaseTime},
        filter: OPEN_FILTER,
        glide: 0,
        level: 1,
        drumKit: false
    };
    const ready = Promise.all(info.samples.map((root, i) => {
        const path = `instruments/${info.dirName}/${root}.mp3`;
        return sampleBuffer(path, () => vmInstrumentBuffer(at, i)).then(buffer => {
            buffers.set(path, buffer);
            if (LOOPING.has(at)) {
                // patch 是我们自己的对象，采样器每次发声才读 zones，所以这里补
                // 循环点是安全的：先响的几个音自然衰减，之后的就能延音了。
                patch.zones[i].loop = loopFor(path, buffer, root);
            }
        });
    })).then(() => undefined);
    const sampler = createSampler(patch, id => buffers.get(id) ?? null);
    return withReady(sampler, ready);
};

/**
 * 造一个打击乐播放器（同步版本）。
 *
 * 18 个鼓各占一个键，键号就是 `DRUMS[i].index`（1~18），和 `Note.pitch` 在鼓轨
 * 里的约定一致。鼓组模式不做音高伸缩，而且**不按音符长度掐断** —— music 积木的
 * 「击打 X 0.25 拍」也是整段放完再等拍子的。
 */
export const drumPlayer = (): InstrumentPlayer => {
    const buffers = new Map<string, AudioBuffer>();
    const patch: SamplerPatch = {
        zones: DRUMS.map(drum => ({
            id: `drum-${drum.index}`,
            soundId: `drums/${drum.file}`,
            name: drum.name,
            lo: drum.index,
            hi: drum.index,
            root: drum.index,
            velLo: 0,
            velHi: 127,
            start: 0,
            end: 0,
            loop: null,
            gain: 1,
            pan: 0,
            tune: 0
        })),
        ampEnv: {attack: 0, decay: 0, sustain: 1, release: 0.01},
        filter: OPEN_FILTER,
        glide: 0,
        level: 1,
        drumKit: true
    };
    const ready = Promise.all(DRUMS.map((drum, i) => {
        const path = `drums/${drum.file}`;
        return sampleBuffer(path, () => vmDrumBuffer(i)).then(buffer => {
            buffers.set(path, buffer);
        });
    })).then(() => undefined);
    const sampler = createSampler(patch, id => buffers.get(id) ?? null);
    return withReady(sampler, ready);
};

/**
 * 出厂乐器的播放器。
 *
 * Promise **立刻兑现**，兑现的是一个还在加载采样的播放器 —— 界面要的是「先把
 * 乐器摆上去、旁边转个圈」，而不是等三秒钟什么都没有。等采样真的到齐用
 * `player.whenReady()`，或者盯着 `player.ready`。
 *
 * @param index 乐器序号 0~20。
 */
export const loadBuiltin = (index: number): Promise<InstrumentPlayer> =>
    Promise.resolve(builtinPlayer(index));

/**
 * 打击乐的播放器。语义同 `loadBuiltin`：Promise 立刻兑现，采样在后面到。
 */
export const loadDrums = (): Promise<InstrumentPlayer> => Promise.resolve(drumPlayer());

/* ======================================================================
 * GM 音色库的兜底
 *
 * `audio/soundfont.ts` 负责那 128 个 GM 乐器；这里只负责一件事：**它加载不
 * 出来的时候用哪个出厂乐器顶上**。放在这个文件而不是那个文件，是为了不让
 * soundfont.ts 反过来 import 这里（两边会成环）—— 那边收一个工厂函数，
 * 由这里递进去。
 * ==================================================================== */

/**
 * GM 编号 → 21 个出厂乐器里最接近的那个。
 *
 * 表按 GM 的 16 个类别（每类 8 个）铺开，只在类别里面确实分得开的地方
 * 才细分。挑的原则是**音区和演奏方式**像不像，不是名字像不像：GM 的
 * 「定音鼓」在这 21 个里根本没有对应物，与其硬塞一个钢鼓，不如给大提琴 ——
 * 至少音区是对的，写出来的低音线条还听得出是低音线条。
 *
 * 每一项是 `[GM 起, GM 止（闭区间）, 出厂乐器 index]`。
 */
const GM_FALLBACK: [number, number, number][] = [
    [0, 3, 0],      /* 钢琴类 → 钢琴 */
    [4, 5, 1],      /* 电钢琴 → 电钢琴 */
    [6, 7, 0],      /* 大键琴、古钢琴 → 钢琴 */
    [8, 9, 15],     /* 钢片琴、钟琴 → 颤音琴 */
    [10, 10, 16],   /* 八音盒 */
    [11, 11, 15],   /* 颤音琴 */
    [12, 13, 18],   /* 马林巴、木琴 → 马林巴琴 */
    [14, 14, 15],   /* 管钟 → 颤音琴 */
    [15, 15, 18],   /* 扬琴 → 马林巴琴 */
    [16, 23, 2],    /* 整个风琴类（含手风琴、口琴）→ 风琴 */
    [24, 25, 3],    /* 木吉他 → 吉他 */
    [26, 31, 4],    /* 电吉他各种 → 电吉他 */
    [32, 39, 5],    /* 整个贝斯类 → 贝斯 */
    [40, 44, 7],    /* 提琴族 → 大提琴 */
    [45, 46, 6],    /* 拨弦弦乐、竖琴 → 拨弦 */
    [47, 47, 7],    /* 定音鼓 → 大提琴（音区对得上，见上面） */
    [48, 51, 7],    /* 弦乐合奏 → 大提琴 */
    [52, 54, 14],   /* 人声类 → 唱诗班 */
    [55, 55, 7],    /* 管弦乐齐奏 → 大提琴 */
    [56, 63, 8],    /* 整个铜管类 → 长号 */
    [64, 67, 10],   /* 萨克斯 */
    [68, 69, 9],    /* 双簧管、英国管 → 单簧管 */
    [70, 70, 13],   /* 巴松管 */
    [71, 71, 9],    /* 单簧管 */
    [72, 73, 11],   /* 短笛、长笛 → 长笛 */
    [74, 79, 12],   /* 竖笛、排箫、尺八这些 → 木长笛 */
    [80, 87, 19],   /* 合成主音 */
    [88, 103, 20],  /* 合成柔音 + 合成效果 → 合成柔音 */
    [104, 104, 6],  /* 西塔琴 → 拨弦 */
    [105, 105, 3],  /* 班卓琴 → 吉他 */
    [106, 108, 6],  /* 三味线、筝、卡林巴 → 拨弦 */
    [109, 109, 2],  /* 风笛 → 风琴 */
    [110, 110, 7],  /* 民族提琴 → 大提琴 */
    [111, 111, 10], /* 唢呐 → 萨克斯管 */
    [112, 119, 17], /* 打击类 → 钢鼓 */
    [120, 127, 19]  /* 音效类 → 合成主音（没有像的，至少不会静音） */
];

/**
 * Scratch 音乐扩展这一档里**真正有**的音色。
 *
 * 它只有 21 个乐器加一套 18 件的打击乐，而不是 GM 的 128 个。上一版乐器选择器
 * 在选了这一档时照样列 128 个中文名，点进去八成是同一个采样 —— 界面在撒谎。
 *
 * 每一项挑它那一段 GM 区间的**第一个编号**当代表：模型里存的仍然是
 * `{type: 'gm', program}`（这样在几个库之间换来换去不会丢音色号），而
 * `gmToBuiltin` 会把它映回这 21 个里的同一个。
 *
 * 鼓只有一套，program 给 0 —— GM 那 38 套鼓组在这一档里不存在。
 */
export const scratchPresets = (): {
    program: number; variant: number; drums: boolean; name: string;
}[] => {
    const seen = new Map<number, number>();
    for (const [from, , index] of GM_FALLBACK) {
        // 同一个出厂乐器可能被好几段 GM 区间指到（钢琴就有两段），取最靠前那段。
        if (!seen.has(index)) {
            seen.set(index, from);
        }
    }
    const melodic = BUILTIN
        .filter(b => seen.has(b.index))
        .map(b => ({
            program: seen.get(b.index) as number,
            variant: 0,
            drums: false,
            name: b.name
        }))
        .sort((a, b) => a.program - b.program);
    return [...melodic, {program: 0, variant: 0, drums: true, name: t('出厂打击乐（18 件）')}];
};

/**
 * GM 编号对应哪个出厂乐器。
 *
 * @param program GM 编号 0~127，超范围绕回去。
 * @returns 出厂乐器 index，0~20。
 */
export const gmToBuiltin = (program: number): number => {
    const at = ((Math.round(program) % 128) + 128) % 128;
    for (const [from, to, index] of GM_FALLBACK) {
        if (at >= from && at <= to) {
            return index;
        }
    }
    return 0;
};

/**
 * GM 音色库用不了的时候顶上的那个播放器。
 *
 * 鼓组走 `drumPlayer()`。注意两边的键位编号**对不上** —— GM 鼓组用 35~81
 * （`GM_DRUM_KEYS`），Scratch 的 18 个鼓用 1~18。所以这里不是简单地把
 * `drumPlayer()` 交出去，而是把音高映射一层，不然整条鼓轨会一声不响。
 */
const gmFallbackPlayer = (program: number, drums: boolean): InstrumentPlayer => {
    if (!drums) {
        return builtinPlayer(gmToBuiltin(program));
    }
    const inner = drumPlayer();
    return {
        play: (pitch, velocity, when, duration, destination) =>
            inner.play(gmDrumToScratch(pitch), velocity, when, duration, destination),
        get ready(): boolean {
            return inner.ready;
        },
        whenReady: inner.whenReady,
        dispose: inner.dispose
    };
};

/**
 * GM 打击乐键位（35~81）→ Scratch 的 18 个鼓（1~18）。
 *
 * 对不上的键位归到最接近的那一件：GM 有五个嗵鼓，Scratch 一个都没有，全归
 * 康加鼓；GM 的三种镲片归碎音钹。**不许返回 0** —— 那个编号在鼓组里没有音区，
 * 会变成一声不响。
 */
const gmDrumToScratch = (pitch: Midi): number => {
    switch (pitch) {
        case 35: case 36: return 2;   /* 低音鼓 */
        case 37: return 3;            /* 敲鼓边 */
        case 38: case 40: return 1;   /* 小军鼓 */
        case 39: return 8;            /* 手掌 */
        case 42: case 44: return 6;   /* 闭击踩镲 */
        case 46: return 5;            /* 开击踩镲 */
        case 49: case 52: case 55: case 57: return 4;   /* 碎音钹 */
        case 51: case 53: case 59: return 4;            /* 叮叮镲也归碎音钹 */
        case 54: return 7;            /* 铃铛 */
        case 56: return 11;           /* 牛铃 */
        case 58: return 17;           /* 颤音器 */
        case 60: case 61: return 13;  /* 邦戈鼓 */
        case 69: return 15;           /* 卡巴萨 */
        case 70: return 15;           /* 沙锤 → 卡巴萨 */
        case 73: case 74: return 16;  /* 刮瓜 */
        case 75: return 9;            /* 响棒 → 音棒 */
        case 76: case 77: return 10;  /* 木鱼 */
        case 80: case 81: return 12;  /* 三角铁 */
        case 78: case 79: return 18;  /* 卡呼阿 → 锯加鼓 */
        default: return 14;           /* 嗵鼓和其余一律康加鼓 */
    }
};

/**
 * 一个 GM 乐器的播放器（同步版本）。
 *
 * 音色库是**懒加载**的：拿到播放器不会触发下载，第一次真的要发声才拉。
 * 拉不到就自动用 `gmFallbackPlayer` 顶着，并通过
 * `audio/soundfont.ts` 的 `subscribeSoundfont` 告诉界面。
 *
 * @param program GM 编号 0~127。
 * @param drums 走打击乐通道；此时 `program` 选的是鼓组。
 * @param bank 钉住的音色库 id，不给就跟着默认库。
 */
export const gmInstrumentPlayer = (
    program: number, drums = false, bank?: string, variant = 0
): InstrumentPlayer =>
    gmPlayer(program, drums, () => gmFallbackPlayer(program, drums), bank, variant);

/**
 * GM 乐器的播放器。语义同 `loadBuiltin`：Promise 立刻兑现，音色库在后面到。
 */
export const loadGm = (
    program: number, drums = false, bank?: string, variant = 0
): Promise<InstrumentPlayer> =>
    Promise.resolve(gmInstrumentPlayer(program, drums, bank, variant));
