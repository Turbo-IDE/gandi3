/*
 * 乐谱的增删改：全部是纯函数，拿旧的返回新的。
 *
 * 为什么坚持不原地改（设计文档 D6）：撤销栈存的是命令不是快照，命令的
 * `apply` 必须能在任意时刻拿旧文档重放一遍；只要有一个函数偷偷改了传进来
 * 的 Score，重放就会踩到已经被改过的数据，撤销从此不可信。而且卷帘、轨道
 * 列表、检查器都靠引用相等来决定要不要重画，原地改会让它们全部漏更新。
 *
 * 代价是每次编辑都要重建一条路径上的对象（Score → Track → Region → Note[]）。
 * 这是有意的：没被碰到的轨道、片段和音符**保持原来的对象**，React 的 memo 和
 * 绘制层的缓存就都还能命中，代价只有一个数组的浅拷贝。
 *
 * ## 两级模型（ARRANGE-SPEC §1）
 *
 * 一条轨道装的不是音符，是**片段**（`Region`）；音符装在片段里，而且
 * `Note.start` 是**相对片段开头**的。绝对时间只有一个来源：`flattenTrack()`。
 * 它一处包办三件事 —— 相对转绝对、`repeat` 展开、超出 `length` 的裁剪。
 * 播放、离线渲染、导出积木、导出 MIDI 四处**必须**都走它（ARRANGE-SPEC 铁律 2）：
 * 四处各写一遍循环，就一定有一处忘了 repeat，而症状是"导出的和听到的不一样"，
 * 那是最难查的一类 bug。
 *
 * ## 谁认 trackId、谁认 regionId
 *
 * 片段 id 在**整份乐谱里唯一**，所以片段级和音符级的函数一律**只收 regionId**，
 * 不再收 trackId —— 两个 id 同时传就有对不上的机会（编曲台里片段是可以跨轨拖
 * 的，UI 手上那份 trackId 随时可能是旧的）。只有"要新建一个东西、必须指定它落在
 * 哪"的 `addRegion` / `addTrack` 才收 trackId。
 */

import type {
    Automation, AutomationKind, AutomationPoint, Beats, Bus, Effect, FlatNote, Instrument,
    Marker, MasterSettings, Midi, Note, Region, RegionAudio, Score, Seconds, Track, Unit
} from './types';
import {
    barToBeats, beatsPerBar, beatsToBar, beatsToSeconds, meterAt, secondsToBeats,
    tempoSegments
} from './time';
import {t as i18nT} from '@/i18n';

/* ======================================================================
 * id
 * ==================================================================== */

let seq = 0;

/**
 * 短 id 生成器。
 *
 * 自己写而不引 nanoid：整个 sound2 除 React 外零新增依赖（契约 §0.5），
 * 而这里对 id 的要求只有"同一份文档里不重复"，不需要密码学强度。
 * 计数器保证同一次会话内不撞，随机后缀保证两份文档合并（复制粘贴、导入
 * MIDI）时不撞。
 *
 * @param prefix 一个字母的前缀，方便在调试器里一眼看出这是音符、片段还是轨道
 * @returns 形如 `'n3k7f2'` 的字符串
 */
// 随机段 10 位：协作里几个人同时写同一首曲子，计数器各自从 0 数起（见 paint2 的 newId）。
export const newId = (prefix = 'n'): string =>
    `${prefix}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 7)}${Math.random().toString(36).slice(2, 7)}`;

/* ======================================================================
 * 值域
 * ==================================================================== */

/** 音符最短时值：1/16 拍 = 六十四分音符。再短的音在任何采样率下都只是"咔"。 */
export const MIN_NOTE_LENGTH: Beats = 1 / 16;

/** 片段最短长度：1/4 拍。再短的片段在编曲台上只有几个像素宽，点不着也拖不动。 */
export const MIN_REGION_LENGTH: Beats = 1 / 4;

/** 比这更小的拍差当成零。浮点算出来的拍位置末尾总带着一串 0.0000001。 */
const EPS: Beats = 1e-9;

const clampPitch = (p: Midi): Midi => Math.min(127, Math.max(0, Math.round(p)));

const clampVelocity = (v: number): number => Math.min(127, Math.max(1, Math.round(v)));

const clampUnit = (v: number): Unit => Math.min(1, Math.max(0, v));

/** 按 start 升序。绘制、五线谱分小节、导出积木都假设音符是有序的。 */
const byStart = (a: Note, b: Note): number => (a.start - b.start) || (a.pitch - b.pitch);

/** 按 at 升序。types.ts 上写着 `Track.regions` 是有序的，改过 at 就要重排。 */
const byAt = (a: Region, b: Region): number => a.at - b.at;

const idSet = (ids: Iterable<string>): Set<string> =>
    (ids instanceof Set ? ids : new Set(ids));

/* ======================================================================
 * 小节
 * ==================================================================== */

/** 第 at 拍所在那一小节有几拍。新建片段的默认长度、编曲台吸附都要它。 */
const barBeatsAt = (score: Score, at: Beats): Beats =>
    beatsPerBar(meterAt(score.meter, beatsToBar(score.meter, Math.max(0, at)).bar));

/**
 * 向上取整到小节线。
 *
 * 正好压在小节线上就别再多算一小节；浮点算出来的 at+length 很少是整数，
 * 所以留一点容差。
 */
const ceilToBar = (score: Score, beats: Beats): Beats => {
    if (beats <= 0) {
        return 0;
    }
    const {bar, beat} = beatsToBar(score.meter, beats);
    return beat < 1e-6 ? beats : barToBeats(score.meter, bar + 1);
};

/* ======================================================================
 * 内部：定点换对象
 * ==================================================================== */

/**
 * 只在真的动过的时候才换掉 notes 数组。
 *
 * 框选了 200 个音符但只拖动了其中 3 个是常态，剩下 197 个保持原对象，
 * 卷帘那边的按音符缓存就不用作废。
 */
const patchNotes = (region: Region, map: (n: Note) => Note, resort: boolean): Region => {
    let changed = false;
    const notes = region.notes.map(n => {
        const next = map(n);
        if (next !== n) {
            changed = true;
        }
        return next;
    });
    if (!changed) {
        return region;
    }
    if (resort) {
        notes.sort(byStart);
    }
    return {...region, notes};
};

/** 换掉某一轨，别的轨道保持原对象。找不到就原样返回。 */
const patchTrack = (score: Score, trackId: string, map: (t: Track) => Track): Score => {
    let changed = false;
    const tracks = score.tracks.map(t => {
        if (t.id !== trackId) {
            return t;
        }
        const next = map(t);
        if (next !== t) {
            changed = true;
        }
        return next;
    });
    return changed ? {...score, tracks} : score;
};

/**
 * 换掉某个片段，别的片段和轨道保持原对象。
 *
 * `map` 不许改 `at` —— 改了顺序就乱了，而这里不重排。要挪位置走 `moveRegions`。
 */
const patchRegion = (score: Score, regionId: string, map: (r: Region) => Region): Score => {
    let changed = false;
    const tracks = score.tracks.map(track => {
        let hit = false;
        const regions = track.regions.map(r => {
            if (r.id !== regionId) {
                return r;
            }
            const next = map(r);
            if (next !== r) {
                hit = true;
            }
            return next;
        });
        if (!hit) {
            return track;
        }
        changed = true;
        return {...track, regions};
    });
    return changed ? {...score, tracks} : score;
};

/* ======================================================================
 * 建立
 * ==================================================================== */

/**
 * 一个空片段。
 *
 * @param at     在轨道时间线上从第几拍开始
 * @param length 长度，拍；不短于 `MIN_REGION_LENGTH`
 * @param notes  片段里的音符，`start` 相对片段开头；会被复制并排序
 */
export const newRegion = (at: Beats, length: Beats, notes: Note[] = []): Region => ({
    id: newId('r'),
    at: Math.max(0, at),
    length: Math.max(MIN_REGION_LENGTH, length),
    notes: [...notes].sort(byStart)
});

/**
 * 一条空轨道。
 *
 * 不带任何片段 —— 需要"新轨道进去就有东西可以双击"的，用 `addTrack`，
 * 它会补一个空片段。
 *
 * @param name       轨道名，UI 上可改
 * @param colour     配色序号，实际取色时对 `palette().track.length` 取模
 * @param instrument 音源；默认 GM 0 号大钢琴。**不是**出厂那 21 个采样 ——
 *                   音色库拉不到时 `gmPlayer` 自己会退回出厂钢琴，所以默认给
 *                   GM 只有更好没有更差，而离线时的降级提示也只有走 GM 才有。
 */
/**
 * 新轨道默认挂一点混响。
 *
 * **不是装饰，是让它听起来正常。** GM 音色库里的采样是按"外面有混响"配的
 * （合成器自己那一级混响我们关掉了 —— 见 `audio/soundfont.ts`，理由是每个音
 * 各带一份混响和整轨过一次混响听起来不一样，实时和导出会对不上）。全干的 GM
 * 钢琴又薄又贴脸，就是那种"廉价 MIDI"的味道。
 *
 * 参数照 `audio/effects.ts` 里 reverb 的默认值写死在这儿，而不是 import 那边的
 * `defaultEffect()` —— model 层不该反过来依赖 audio 层。两处对不上时以那边为准，
 * 这里只是一个初始值。
 */
const DEFAULT_REVERB: Effect = {
    kind: 'reverb',
    bypass: false,
    /* 比 audio 层默认的 0.25 淡一点：这是**每条轨都有**的底噪级别的空间感。 */
    mix: 0.16,
    params: {size: 1.8, damp: 0.4, predelay: 20}
};

/** `send` 取 0 时的混响湿度上限。GM 的混响发送量推满也不该湿成一片。 */
const MAX_REVERB_MIX = 0.34;

/**
 * 一条新轨道的效果链。
 *
 * 抽出来是因为**导入的轨道也要走这里**。以前 `newTrack` 挂默认混响、而
 * `io/midiIn.ts` 和 `io/blocksIn.ts` 建的轨道 `effects: []` —— 于是"新建一首"
 * 的钢琴有空间感，"导入一个 MIDI" 的钢琴全干，同一个音色库听起来像两个东西。
 * 那正是上面那段注释里说的"廉价 MIDI"的味道，而它只发生在导入的曲子上。
 *
 * @param send MIDI 的 CC91（混响发送量）归一化到 0~1。文件里没有就不传，
 *             按默认值给 —— **不是给 0**：没写 CC91 的文件占绝大多数，
 *             那是"没说"，不是"要求全干"。
 */
export const defaultTrackEffects = (send?: number): Effect[] => {
    const reverb: Effect = {...DEFAULT_REVERB, params: {...DEFAULT_REVERB.params}};
    if (send !== undefined) {
        reverb.mix = Math.max(0, Math.min(1, send)) * MAX_REVERB_MIX;
    }
    return [reverb];
};

export const newTrack = (
    name = i18nT('钢琴'), colour = 0, instrument: Instrument = {type: 'gm', program: 0}
): Track => ({
    id: newId('t'),
    name,
    instrument,
    regions: [],
    volume: 0.8,
    pan: 0,
    mute: false,
    solo: false,
    effects: defaultTrackEffects(),
    colour
});

/** 新建轨道时默认给几小节的空片段。四小节是一个乐句，也是最常见的循环长度。 */
const DEFAULT_REGION_BARS = 4;

/**
 * 一份能直接用的空乐谱：120 BPM、4/4、C 大调、一条钢琴轨 + 一个四小节的空片段。
 *
 * 那个空片段不是装饰：编曲台上的音符是画在片段里的，一个片段都没有的话，
 * 新建乐曲进去是彻底空白的一片，连双击进片段编辑器的入口都没有。
 *
 * `meter` 和 `key` 各带一条 bar 0 的条目 —— types.ts 上写着"至少有一条"，
 * time.ts 和 scale.ts 都靠它兜底，新建的乐谱必须自己满足这个前提。
 */
export const emptyScore = (): Score => {
    const meter = [{bar: 0, num: 4, den: 4}];
    const track = newTrack();
    return {
        bpm: 120,
        tempoMap: [],
        meter,
        key: [{bar: 0, tonic: 0, mode: 'major'}],
        swing: 0,
        tracks: [{...track, regions: [newRegion(0, barToBeats(meter, DEFAULT_REGION_BARS))]}],
        loop: null,
        master: {...MASTER_DEFAULT}
    };
};

/**
 * 把一份乐谱切成"只剩这一条轨"的样子，供分轨导出用。
 *
 * 三处刻意的取舍：
 *
 * 1. **清掉这一轨的静音和独奏**。分轨导出是"把每一条单独导出来"，用户
 *    在混音时随手按下的 M/S 不该让某几条导出来是一片静音 —— 那是他要花很久
 *    才会发现的一种坏。
 * 2. **总线留着**。这一轨往混响总线送的量还在，所以导出来的分轨自带它那份
 *    空间感 —— 拿到别的软件里再叠起来，听感和这里一致。
 * 3. **主输出的效果和防爆音去掉**，主推子留着。母带那一档的处理只该在总和上
 *    做一次；每条分轨各过一遍，加起来就不是原来的混音了。推子留着是为了各轨
 *    之间的相对音量还对得上。
 */
export const soloScore = (score: Score, trackId: string): Score | null => {
    const track = score.tracks.find(t => t.id === trackId);
    if (!track) {
        return null;
    }
    return {
        ...score,
        tracks: [{...track, mute: false, solo: false}],
        master: {...masterOf(score), limiter: false, effects: undefined}
    };
};

/* ======================================================================
 * 标记（段落）
 * ==================================================================== */

/** 这份乐谱上的标记，按位置升序。老工程没有这个字段，一律当空数组。 */
export const markersOf = (score: Score): Marker[] => score.markers ?? [];

/** 按 at 升序。画标尺、找上一个/下一个都假设它是有序的。 */
const byMarker = (a: Marker, b: Marker): number => a.at - b.at;

/**
 * 加一个标记。
 *
 * 同一个位置已经有标记就不再加一个 —— 两个重叠的旗子在标尺上是分不开的，
 * 而用户按两下"加标记"多半是手滑，不是真要两个。
 */
export const addMarker = (score: Score, at: Beats, name?: string): Score => {
    const list = markersOf(score);
    const where = Math.max(0, at);
    if (list.some(m => Math.abs(m.at - where) < EPS)) {
        return score;
    }
    const made: Marker = {
        id: newId('mk'),
        at: where,
        name: name ?? i18nT('段落 {p}', {p: list.length + 1})
    };
    return {...score, markers: [...list, made].sort(byMarker)};
};

/** 改一个标记（改名或者挪位置）。挪了要重新排序。 */
export const updateMarker = (
    score: Score, markerId: string, patch: Partial<Omit<Marker, 'id'>>
): Score => {
    const next = markersOf(score).map(m => (m.id === markerId
        ? {...m, ...patch, at: Math.max(0, patch.at ?? m.at)}
        : m));
    return {...score, markers: next.sort(byMarker)};
};

export const removeMarker = (score: Score, markerId: string): Score => {
    const next = markersOf(score).filter(m => m.id !== markerId);
    return {...score, markers: next.length ? next : undefined};
};

/**
 * 一个标记管辖的那一段：从它自己到**下一个标记**，没有下一个就到曲子末尾。
 *
 * 双击标记循环这一段走的就是它。返回 null 表示这个标记不存在了。
 */
export const markerSpan = (
    score: Score, markerId: string
): {from: Beats; to: Beats} | null => {
    const list = markersOf(score);
    const i = list.findIndex(m => m.id === markerId);
    if (i < 0) {
        return null;
    }
    const from = list[i].at;
    const to = i + 1 < list.length ? list[i + 1].at : Math.max(from + 1, scoreLength(score));
    return to > from ? {from, to} : null;
};

/* ======================================================================
 * 效果总线（aux）
 * ==================================================================== */

/** 这份乐谱上的总线。老工程没有这个字段，一律当空数组。 */
export const busesOf = (score: Score): Bus[] => score.buses ?? [];

/**
 * 加一条总线。
 *
 * 新总线**默认挂一个混响**，因为"几条轨共用一份混响"就是绝大多数人建总线的
 * 唯一理由 —— 建完还要自己去加个效果才有用的话，这个按钮就等于没做完。
 * 湿度推满：总线上的效果永远是全湿的，干声本来就从轨道自己那条路过去了，
 * 总线上再混一份干声就是同一个声音重叠两次（会梳状滤波，听起来发空）。
 */
export const addBus = (score: Score, name?: string): Score => {
    const list = busesOf(score);
    return {
        ...score,
        buses: [...list, {
            id: newId('bus'),
            name: name ?? i18nT('总线 {p}', {p: list.length + 1}),
            volume: 0.8,
            effects: [{
                id: newId('fx'),
                kind: 'reverb',
                bypass: false,
                mix: 1,
                params: {size: 2.2, damp: 0.4, predelay: 20}
            }]
        }]
    };
};

/** 改一条总线。 */
export const updateBus = (score: Score, busId: string, patch: Partial<Bus>): Score => ({
    ...score,
    buses: busesOf(score).map(b => (b.id === busId ? {...b, ...patch} : b))
});

/**
 * 删一条总线，**连带把各轨对它的发送量和输出指向一起清掉**。
 *
 * 不清的话 `Track.sends` 里会留下一个指向不存在的总线的键。它不会响（发送时
 * 查不到目标），但会一直跟着工程存下去，而且下次建的总线万一撞到同一个 id
 * 就会莫名其妙地有发送量。
 */
export const removeBus = (score: Score, busId: string): Score => ({
    ...score,
    buses: busesOf(score).filter(b => b.id !== busId),
    tracks: score.tracks.map(t => {
        const hitSend = t.sends && busId in t.sends;
        const hitOut = t.output === busId;
        if (!hitSend && !hitOut) {
            return t;
        }
        const made: Track = {...t};
        if (hitSend) {
            const sends = {...t.sends};
            delete sends[busId];
            made.sends = Object.keys(sends).length ? sends : undefined;
        }
        /* 输出指着它的那些轨回到主输出 —— 删一条总线不该让几条轨哑掉。 */
        if (hitOut) {
            delete made.output;
        }
        return made;
    })
});

/**
 * 改一条轨的输出去向。`null` = 回到主输出。
 *
 * 不校验那条总线存不存在：乐谱是可以先写好再补总线的（导入、撤销重放都会
 * 出现这种中间态），而播放那边指不到就回落主输出，不会哑。
 */
export const setTrackOutput = (
    score: Score, trackId: string, busId: string | null
): Score => patchTrack(score, trackId, track => {
    const made: Track = {...track};
    if (busId) {
        made.output = busId;
    } else {
        delete made.output;
    }
    return made;
});

/** 改一条轨往某条总线发多少。0 就把这一项删掉，不留一堆零。 */
export const setSend = (
    score: Score, trackId: string, busId: string, amount: Unit
): Score => patchTrack(score, trackId, track => {
    const v = clampUnit(amount);
    const sends = {...track.sends};
    if (v <= 0) {
        delete sends[busId];
    } else {
        sends[busId] = v;
    }
    return {...track, sends: Object.keys(sends).length ? sends : undefined};
});

/** 主输出没设过时是什么样：推子满格、防爆音开着。 */
export const MASTER_DEFAULT: MasterSettings = {volume: 1, limiter: true};

/**
 * 读一份乐谱的主输出设置。
 *
 * 老工程里没有 `master` 字段，一律走默认值。所有要用到主输出的地方都走这个
 * 函数，不许各自写一遍 `score.master ?? {...}` —— 默认值散在几处，改一次就
 * 会漏一处。
 */
export const masterOf = (score: Score): MasterSettings => score.master ?? MASTER_DEFAULT;

/** 改主输出设置。 */
export const setMaster = (score: Score, patch: Partial<MasterSettings>): Score =>
    ({...score, master: {...masterOf(score), ...patch}});

/* ======================================================================
 * 摊平：整个模型唯一的"绝对时间"出口
 * ==================================================================== */

/** 规整过的重复次数：至少 1，取整，坏数据（NaN / Infinity）当 1。 */
export const regionRepeat = (region: Region): number => {
    const n = Math.floor(region.repeat ?? 1);
    return Number.isFinite(n) && n > 1 ? n : 1;
};

/** 片段在轨道时间线上占到第几拍（含全部重复）。 */
export const regionEnd = (region: Region): Beats =>
    region.at + (region.length * regionRepeat(region));

/**
 * 一条轨道摊平成**绝对时间**的音符。
 *
 * 三件事在这里一次做完，别处不许再做一遍（ARRANGE-SPEC 铁律 1、2）：
 *
 * 1. **相对 → 绝对**：`note.start` 加上片段在时间线上的位置；
 * 2. **`repeat` 展开**：重复 8 遍就摊出 8 份，数据里仍然只有一份；
 * 3. **超出 `length` 的裁剪**：跨越片段尾巴的音符**截短到边界**，不是丢掉 ——
 *    把片段拖短，音符该是"被切短"，不是"整个消失"；起点已经在片段外面的
 *    音符才真的不发声（数据仍然留在 `region.notes` 里，拖长就回来了）。
 *
 * 摊出来的音符 id 形如 `r1k2:n7ab@3`（片段 id : 原音符 id @ 第几圈），保证
 * 唯一：同一个音符展开 8 遍要有 8 个不同的 id，而两个片段共用同一批音符对象
 * （复制粘贴音符时很常见）也不会撞。想拿回原来的音符 id，切 `@` 前面的
 * 最后一段即可。
 *
 * @param track 轨道；`regions` 不必有序
 * @returns 按 start 升序的新数组，全是新对象，改它不会碰到乐谱
 */
export const instrumentOf = (track: Track, region: Region): Instrument =>
    region.instrument ?? track.instrument;

/**
 * 这个音源有没有自己的可调参数。
 *
 * 只有合成器和自制采样带 `patch` —— 出厂乐器、GM、打击乐的音色全在采样里，
 * 没有一个旋钮可以转。界面上「能不能进音色页」「要不要给『编辑音色』这一项」
 * 问的都是这一件事，所以答案只有这一处。
 */
export const hasPatch = (instrument: Instrument | null | undefined): boolean =>
    instrument?.type === 'synth' || instrument?.type === 'sampler';

/** 这条轨上一共用到几种音色。用来判断要不要在界面上把音色画到片段上。 */
export const trackInstruments = (track: Track): Instrument[] => {
    const out: Instrument[] = [track.instrument];
    for (const region of track.regions) {
        if (region.instrument) {
            out.push(region.instrument);
        }
    }
    return out;
};

/**
 * 这一轨上所有放着音频的片段，按时间排好。
 *
 * 摊平音符那条路（`flattenTrack`）**跳过**它们 —— 音频片段没有音符，走的是
 * 另一条排程：直接在它开始的那一刻放一个 AudioBufferSourceNode。
 */
export const audioRegions = (track: Track): Region[] =>
    track.regions.filter(r => r.audio).sort(byAt);

export const flattenTrack = (track: Track): FlatNote[] => {
    const out: FlatNote[] = [];
    for (const region of track.regions) {
        // 放音频的片段没有音符可摊。
        if (region.audio) {
            continue;
        }
        const instrument = instrumentOf(track, region);
        const span = Math.max(0, region.length);
        if (span <= 0) {
            continue;
        }
        const repeat = regionRepeat(region);
        for (let round = 0; round < repeat; round++) {
            const base = region.at + (round * span);
            for (const note of region.notes) {
                const start = Math.max(0, note.start);
                // 起点就在片段外面：不发声，但数据留着（片段拖长了它还在）。
                if (start >= span - EPS) {
                    continue;
                }
                const length = Math.min(Math.max(0, note.length), span - start);
                if (length <= EPS) {
                    continue;
                }
                out.push({
                    ...note,
                    id: `${region.id}:${note.id}@${round}`,
                    start: base + start,
                    length,
                    instrument
                });
            }
        }
    }
    out.sort(byStart);
    return out;
};

/**
 * 一条轨道摊平成**绝对时间**的演奏曲线。
 *
 * `flattenTrack` 的曲线版，规矩完全一样（ARRANGE-SPEC 铁律 2）：相对转绝对、
 * `repeat` 展开、超出 `length` 的裁掉。播放、离线渲染、导出 MIDI 三处都走它，
 * 不许各写一遍 —— 各写一遍就一定有一处忘了 repeat，而症状是"导出的和听到的
 * 不一样"。
 *
 * 展开重复时**每一圈的边界都补一个点**：不补的话，第 1 圈末尾把轮子推到底、
 * 第 2 圈开头回中，两点之间会插值成一段横跨圈边界的滑音，而原曲里那是一个
 * 瞬间的跳回。
 *
 * 同一档曲线在同一条轨上出现多次（好几个片段各有一条弯音）时合成一条，按
 * 时间接起来；片段之间的空档不补点 —— 那里没有曲线，`automationAt` 会把前一
 * 段的末值一直保持下去，这正是 MIDI 的行为（控制器发过就一直生效）。
 *
 * @returns 每一档一条曲线，点按 at 升序，全是新对象
 */
export const flattenAutomation = (track: Track): Automation[] => {
    const byKind = new Map<AutomationKind, {points: AutomationPoint[]; bendRange?: number}>();
    for (const region of track.regions) {
        const span = Math.max(0, region.length);
        if (span <= 0 || !region.automation?.length) {
            continue;
        }
        const repeat = regionRepeat(region);
        for (const curve of region.automation) {
            let slot = byKind.get(curve.kind);
            if (!slot) {
                slot = {points: [], bendRange: curve.bendRange};
                byKind.set(curve.kind, slot);
            }
            for (let round = 0; round < repeat; round++) {
                const base = region.at + (round * span);
                let wrote = false;
                for (const point of curve.points) {
                    if (point.at < -EPS || point.at > span + EPS) {
                        continue;
                    }
                    slot.points.push({
                        at: base + Math.min(Math.max(0, point.at), span),
                        value: point.value
                    });
                    wrote = true;
                }
                // 这一圈末尾把值钉住，下一圈开头才不会从这里斜着插值过去。
                if (wrote && repeat > 1 && round < repeat - 1) {
                    slot.points.push({
                        at: base + span,
                        value: automationAt(curve, span)
                    });
                }
            }
        }
    }
    const out: Automation[] = [];
    for (const [kind, slot] of byKind) {
        slot.points.sort((a, b) => a.at - b.at);
        if (!slot.points.length) {
            continue;
        }
        out.push(kind === 'bend'
            ? {kind, points: slot.points, bendRange: slot.bendRange ?? DEFAULT_BEND_RANGE}
            : {kind, points: slot.points});
    }
    return out;
};

/* ======================================================================
 * 查询
 * ==================================================================== */

/** `findRegion` 的结果：片段本身，加上它住在哪。 */
export interface RegionRef {
    track: Track;
    region: Region;
    /** 在 `score.tracks` 里的下标。 */
    trackIndex: number;
    /** 在 `track.regions` 里的下标。 */
    index: number;
}

/**
 * 按 id 找一个片段。
 *
 * 片段 id 在整份乐谱里唯一，所以不需要知道它在哪一轨 —— 编曲台里片段是可以
 * 跨轨拖的，UI 手上存的 trackId 随时可能已经过期。
 *
 * @param score 乐谱
 * @param regionId 片段 id
 * @returns 找不到时是 `null`
 */
export const findRegion = (score: Score, regionId: string): RegionRef | null => {
    for (let ti = 0; ti < score.tracks.length; ti++) {
        const track = score.tracks[ti];
        for (let i = 0; i < track.regions.length; i++) {
            if (track.regions[i].id === regionId) {
                return {track, region: track.regions[i], trackIndex: ti, index: i};
            }
        }
    }
    return null;
};

/**
 * 全曲长度：所有片段 `at + length * repeat` 的最大值，向上取整到小节。
 *
 * 取整到小节而不是到片段末尾，是因为这个值同时是走带的总长和循环的默认
 * 终点 —— 停在半个小节上，循环回来的第一拍就不在正拍上了。
 *
 * 注意它算的是**片段的几何长度**，不是音符：一个四小节的空片段照样让曲子
 * 长四小节，这是对的 —— 编曲台上它就摆在那里，走带该走得过去。
 *
 * 一个片段都没有时返回 0。调用方要一个"至少几小节"的可视范围，自己取 max，
 * 这里不替它决定 —— 编曲台想要 8 小节，导出想要 0。
 *
 * @param score 乐谱
 * @returns 拍
 */
export const scoreLength = (score: Score): Beats => {
    let end = 0;
    for (const t of score.tracks) {
        for (const r of t.regions) {
            const stop = regionEnd(r);
            if (stop > end) {
                end = stop;
            }
        }
    }
    return ceilToBar(score, end);
};

/**
 * 实际该发声的轨道。
 *
 * 有任何一轨 solo，就只有 solo 的响（solo 压过 mute —— 一条轨同时被静音和
 * 独奏时，用户最后点的那个是 solo，让它响才符合预期）；一个 solo 都没有，
 * 就是所有没静音的。
 *
 * 播放、离线渲染、导出积木都必须用它，三处各写一遍 filter 就会有一处忘记
 * solo。
 *
 * @param score 乐谱
 * @returns 轨道数组，顺序和 `score.tracks` 一致；可能是空的
 */
export const soloedTracks = (score: Score): Track[] => {
    const solo = score.tracks.filter(t => t.solo);
    return solo.length ? solo : score.tracks.filter(t => !t.mute);
};

/* ======================================================================
 * 片段
 * ==================================================================== */

/**
 * 往一轨里加一个片段。
 *
 * @param score   旧乐谱
 * @param trackId 目标轨道；不存在则原样返回旧乐谱（不抛异常 —— 调用点常常
 *                是一次拖动的收尾，此时轨道可能刚被别的面板删掉）
 * @param region  至少给 `at`；不给 `length` 就是**它落点那一小节的长度**
 *                （编曲台双击空白 = 新建一小节，ARRANGE-SPEC §2.1）；给了 id
 *                就用给的（重做一步操作时要还原 id）
 * @returns 新乐谱
 */
export const addRegion = (
    score: Score, trackId: string,
    region: Partial<Omit<Region, 'id' | 'at'>> & {at: Beats; id?: string}
): Score => patchTrack(score, trackId, track => {
    const at = Math.max(0, region.at);
    const made: Region = {
        id: region.id ?? newId('r'),
        at,
        length: Math.max(MIN_REGION_LENGTH, region.length ?? barBeatsAt(score, at)),
        notes: region.notes ? [...region.notes].sort(byStart) : []
    };
    if (region.name !== undefined) {
        made.name = region.name;
    }
    if (region.repeat !== undefined) {
        made.repeat = Math.max(1, Math.round(region.repeat));
    }
    if (region.colour !== undefined) {
        made.colour = region.colour;
    }
    if (region.audio !== undefined) {
        made.audio = region.audio;
    }
    if (region.instrument !== undefined) {
        made.instrument = region.instrument;
    }
    return {...track, regions: [...track.regions, made].sort(byAt)};
});

/**
 * 往轨道上放一段音频。
 *
 * 长度按**音频本身的秒数**换算成拍，向上取整到小节 —— 一段两秒的鼓循环放进
 * 120 BPM 的曲子里就是一小节，正好；不取整的话片段边缘落在小节中间，之后想
 * 对齐还得手动拖。
 *
 * @param seconds 音频有多长；拿不到（还没解码）就按一小节给
 */
export const addAudioRegion = (
    score: Score, trackId: string, at: Beats, audio: RegionAudio, seconds: Seconds
): Score => {
    const start = Math.max(0, at);
    const beats = seconds > 0 ? secondsToBeatsAt(score, start, seconds) : barBeatsAt(score, start);
    return addRegion(score, trackId, {
        at: start,
        length: Math.max(MIN_REGION_LENGTH, ceilToBar(score, start + beats) - start),
        audio,
        name: audio.name
    });
};

/**
 * 从第 `at` 拍起的 `seconds` 秒是多少拍。
 *
 * 变速点让这个换算不是一个乘法 —— 一段音频横跨加速点时，后半段占的拍数更多。
 * 走 `model/time.ts` 那套现成的秒↔拍换算，**不自己再写一遍**：播放、导出、
 * 这里三处必须是同一个口径，各写一份一定会走散。
 */
const secondsToBeatsAt = (score: Score, at: Beats, seconds: Seconds): Beats => {
    const segments = tempoSegments(score);
    const from = beatsToSeconds(segments, at);
    return Math.max(0, secondsToBeats(segments, from + seconds) - at);
};

/**
 * 删掉一批片段，可以横跨多条轨道。
 *
 * @param score 旧乐谱
 * @param ids   要删的片段 id；不存在的忽略
 */
export const removeRegions = (score: Score, ids: Iterable<string>): Score => {
    const kill = idSet(ids);
    if (!kill.size) {
        return score;
    }
    let changed = false;
    const tracks = score.tracks.map(t => {
        const regions = t.regions.filter(r => !kill.has(r.id));
        if (regions.length === t.regions.length) {
            return t;
        }
        changed = true;
        return {...t, regions};
    });
    return changed ? {...score, tracks} : score;
};

/**
 * 平移一批片段：改 `at`，还可以整体换轨道。
 *
 * 传的是**增量**不是绝对值，因为调用点是一次拖动：多选拖动时每个片段的落点
 * 各不相同，但位移是同一个。
 *
 * 和 `moveNotes` 不同，这里的夹值是**整体夹**不是逐个夹：把一批片段拖到左
 * 边界或者拖出轨道范围时，它们之间的相对关系必须留着（几条轨的和声挤成一轨
 * 是不可撤销级别的难看）。所以位移会被削到"最靠边的那个正好贴边"为止。
 *
 * 片段之间**允许重叠** —— 编曲台上重叠是合法的摆法（两个循环叠着放），
 * 摊平的时候两边都会响。
 *
 * @param score       旧乐谱
 * @param ids         要动的片段 id
 * @param deltaBeats  横向位移，拍
 * @param deltaTracks 纵向位移，几条轨；正数往下
 */
export const moveRegions = (
    score: Score, ids: Iterable<string>, deltaBeats: Beats, deltaTracks = 0
): Score => {
    const move = idSet(ids);
    if (!move.size || !score.tracks.length) {
        return score;
    }

    let minAt = Infinity;
    let minTrack = Infinity;
    let maxTrack = -Infinity;
    let found = 0;
    for (let ti = 0; ti < score.tracks.length; ti++) {
        for (const r of score.tracks[ti].regions) {
            if (!move.has(r.id)) {
                continue;
            }
            found++;
            minAt = Math.min(minAt, r.at);
            minTrack = Math.min(minTrack, ti);
            maxTrack = Math.max(maxTrack, ti);
        }
    }
    if (!found) {
        return score;
    }

    const shift = Math.max(deltaBeats || 0, -minAt);
    const wanted = Math.round(deltaTracks) || 0;
    const step = Math.min(Math.max(wanted, -minTrack), score.tracks.length - 1 - maxTrack);
    if (Math.abs(shift) < EPS && step === 0) {
        return score;
    }

    const moved: Region[][] = score.tracks.map(() => []);
    for (let ti = 0; ti < score.tracks.length; ti++) {
        for (const r of score.tracks[ti].regions) {
            if (move.has(r.id)) {
                moved[ti + step].push(shift === 0 ? r : {...r, at: Math.max(0, r.at + shift)});
            }
        }
    }
    const tracks = score.tracks.map((t, ti) => {
        const kept = t.regions.filter(r => !move.has(r.id));
        if (!moved[ti].length && kept.length === t.regions.length) {
            return t;
        }
        return {...t, regions: [...kept, ...moved[ti]].sort(byAt)};
    });
    return {...score, tracks};
};

/**
 * 改一个片段的长度（拖右边缘）。
 *
 * 收的是**绝对长度**不是增量：拖边缘的时候 UI 手上是"指针现在对应第几拍"，
 * 换算成增量再加回去，一次拖动里会把浮点误差累积几十次。
 *
 * 拖短**不会丢音符**：超出去的音符留在数据里，只是不发声（`flattenTrack`
 * 负责裁剪），拖长就全回来了 —— 所有正经 DAW 都是这个行为。
 *
 * @param score    旧乐谱
 * @param regionId 片段 id
 * @param length   新长度，拍；不短于 `MIN_REGION_LENGTH`
 */
export const resizeRegion = (score: Score, regionId: string, length: Beats): Score =>
    patchRegion(score, regionId, r => {
        const next = Math.max(MIN_REGION_LENGTH, length);
        return Math.abs(next - r.length) < EPS ? r : {...r, length: next};
    });

/**
 * 在某一拍把片段切成两个。
 *
 * `at` 是**轨道时间线上的绝对拍**（右键菜单"在播放头处分割"手上就是这个数），
 * 不是相对片段开头的。切点必须真的落在片段里面，而且两半都不能短于
 * `MIN_REGION_LENGTH`，否则原样返回。
 *
 * 跨越切点的音符**切成两段**，两边都发声、接起来和原来一样长 —— 丢掉后半段
 * 的话，切一刀会把一个长音变短，那是在改用户的曲子。
 *
 * `repeat > 1` 的片段：切的是第一圈，剩下的 `repeat - 1` 圈会原样落成**第三个
 * 片段**接在后面。这样切完之后 `flattenTrack` 的输出和切之前逐音符一致 ——
 * "分割"不该让一段循环少响几遍。
 *
 * @param score    旧乐谱
 * @param regionId 要切的片段
 * @param at       切在第几拍（绝对）
 * @returns 新乐谱；切不动时原样返回
 */
export const splitRegion = (score: Score, regionId: string, at: Beats): Score => {
    const ref = findRegion(score, regionId);
    if (!ref) {
        return score;
    }
    const {track, region} = ref;
    const cut = at - region.at;
    if (cut < MIN_REGION_LENGTH || region.length - cut < MIN_REGION_LENGTH) {
        return score;
    }

    const left: Region = {...region, id: newId('r'), length: cut, notes: []};
    const right: Region = {
        ...region, id: newId('r'), at: region.at + cut, length: region.length - cut, notes: []
    };
    delete left.repeat;
    delete right.repeat;

    for (const n of region.notes) {
        const start = n.start;
        const end = start + n.length;
        if (start >= cut - EPS) {
            // 整个在右半边（包括起点已经超出 length 的那些"藏着的"音符）。
            right.notes.push({...n, id: newId(), start: start - cut});
        } else if (end <= cut + EPS) {
            left.notes.push({...n, id: newId()});
        } else {
            left.notes.push({...n, id: newId(), length: cut - start});
            right.notes.push({...n, id: newId(), start: 0, length: end - cut});
        }
    }

    const rest: Region[] = [];
    const repeat = regionRepeat(region);
    if (repeat > 1) {
        rest.push({
            ...region,
            id: newId('r'),
            at: region.at + region.length,
            repeat: repeat - 1,
            notes: region.notes.map(n => ({...n, id: newId()}))
        });
    }

    const regions = [
        ...track.regions.filter(r => r.id !== regionId), left, right, ...rest
    ].sort(byAt);
    return patchTrack(score, track.id, t => ({...t, regions}));
};

/**
 * 复制一个片段，副本接在原片段的**后面**（含重复展开的长度）。
 *
 * 音符全部换新 id：两个片段共用音符 id 的话，摊平出来的绝对音符也会撞，
 * 而卷帘的选中集是按 id 存的。
 *
 * @param score    旧乐谱
 * @param regionId 要复制的片段；不存在则原样返回
 */
export const duplicateRegion = (score: Score, regionId: string): Score => {
    const ref = findRegion(score, regionId);
    if (!ref) {
        return score;
    }
    const {track, region} = ref;
    const copy: Region = {
        ...region,
        id: newId('r'),
        at: regionEnd(region),
        notes: region.notes.map(n => ({...n, id: newId()}))
    };
    const regions = [...track.regions, copy].sort(byAt);
    return patchTrack(score, track.id, t => ({...t, regions}));
};

/**
 * 整个片段换一批音符。
 *
 * 量化、和弦面板铺一串、粘贴一片音符这类操作是**一次算完整段**的，用
 * `moveNotes` 之类逐个音符折叠会生成 n 份中间 Score —— 选中几百个音符按一下
 * 量化就是几百次数组拷贝，卷帘那边跟着重算几百遍。
 *
 * 传进来的数组会被复制并排序，调用方不必自己保证有序，也不必担心之后再改它。
 * `note.start` 一律**相对片段开头**。
 *
 * @param score    乐谱
 * @param regionId 哪个片段
 * @param notes    新的音符表；会被复制，不会被原地改
 * @returns 新乐谱；片段不存在时原样返回
 */
export const setRegionNotes = (score: Score, regionId: string, notes: Note[]): Score =>
    patchRegion(score, regionId, region => {
        const next = [...notes].sort(byStart);
        // 内容一样就别换数组 —— 换了的话卷帘的按片段缓存会白白作废一次。
        if (next.length === region.notes.length &&
            next.every((n, i) => n === region.notes[i])) {
            return region;
        }
        return {...region, notes: next};
    });

/**
 * 设一个片段重复几遍（Alt 拖右边缘拉出来的那个）。
 *
 * 循环是**播放时展开**的，这里只改一个数字，音符一个都不复制 —— 四小节的鼓
 * 循环 64 遍，数据仍然只有那四小节。
 *
 * @param score    乐谱
 * @param regionId 片段 id
 * @param repeat   至少 1；小数会取整
 */
export const setRegionRepeat = (score: Score, regionId: string, repeat: number): Score =>
    patchRegion(score, regionId, r => {
        const n = Math.max(1, Math.round(repeat) || 1);
        if (regionRepeat(r) === n) {
            return r;
        }
        // 标成 Region 才能 delete —— 不标的话推出来的 repeat 是必填的。
        const next: Region = {...r, repeat: n};
        // 1 是默认值，删掉它让序列化里干净一点。
        if (n === 1) {
            delete next.repeat;
        }
        return next;
    });

/**
 * 改片段名。
 *
 * 传空字符串就是**清掉自定义名字**，回到"跟着轨道名 + 序号"（types.ts 里
 * `name` 是可选的，不给才是那个默认行为）。
 *
 * @param score    乐谱
 * @param regionId 片段 id
 * @param name     新名字；首尾空白会去掉
 */
export const setRegionName = (score: Score, regionId: string, name: string): Score =>
    patchRegion(score, regionId, r => {
        const next = name.trim();
        if ((r.name ?? '') === next) {
            return r;
        }
        const made: Region = {...r, name: next};
        if (!next) {
            delete made.name;
        }
        return made;
    });

/**
 * 改片段颜色。
 *
 * 传 `null` 清掉，回到跟着轨道色走。数值是配色序号，取色时对
 * `palette().track.length` 取模，所以给多大都不会越界。
 *
 * @param score    乐谱
 * @param regionId 片段 id
 * @param colour   配色序号，或 `null` 表示跟轨道
 */
/**
 * 让一个片段用自己的音色，或者改回跟着轨道。
 *
 * 传 `null` 清掉。**清掉是删字段而不是写成轨道当前那个音色** —— 写死的话，
 * 以后改轨道音色这一段就跟不上了，而"跟着轨道"正是用户点那个的意思。
 *
 * @param score      乐谱
 * @param regionId   片段 id
 * @param instrument 音色，或 `null` 表示跟着轨道
 */
export const setRegionInstrument = (
    score: Score, regionId: string, instrument: Instrument | null
): Score =>
    patchRegion(score, regionId, r => {
        if (instrument === null) {
            if (r.instrument === undefined) {
                return r;
            }
            const made: Region = {...r};
            delete made.instrument;
            return made;
        }
        // 深拷一份：音色对象里有 patch，共用的话改一处会动到两个地方。
        return {...r, instrument: cloneInstrument(instrument)};
    });

/**
 * 改一个音频片段的裁剪/增益/淡入淡出/速度。
 *
 * 只改传进来的那几项，别的原样留着。不是音频片段就什么都不做 —— 给音符片段
 * 设 `audio` 会让它突然变成一段音频，那不是任何调用方想要的。
 */
/**
 * 改一块音频片段的参数。
 *
 * ⚠️ 这里是**逐字段白名单**（为了顺手把每一项夹进合法范围），所以
 * `RegionAudio` 上加了新字段一定要回来加一条 —— 漏了的话 patch 会被**静默
 * 丢掉**：界面上那个开关翻一下就自己弹回去，不报错，也看不出为什么。
 */
export const setRegionAudio = (
    score: Score, regionId: string, patch: Partial<RegionAudio>
): Score =>
    patchRegion(score, regionId, r => {
        if (!r.audio) {
            return r;
        }
        const next: RegionAudio = {...r.audio};
        if (patch.offset !== undefined) {
            next.offset = Math.max(0, patch.offset);
        }
        if (patch.gain !== undefined) {
            next.gain = clampUnit(patch.gain);
        }
        if (patch.fadeIn !== undefined) {
            next.fadeIn = Math.max(0, patch.fadeIn);
        }
        if (patch.fadeOut !== undefined) {
            next.fadeOut = Math.max(0, patch.fadeOut);
        }
        if (patch.rate !== undefined) {
            // 上下限和 `audio/audioclip.ts` 里那一条一致：低于 0.01 等于停住，
            // 高于 16 已经听不出是什么了，而两者都会让时长算出天文数字。
            next.rate = Math.max(0.01, Math.min(16, patch.rate));
        }
        if (patch.keepPitch !== undefined) {
            next.keepPitch = patch.keepPitch;
        }
        if (patch.name !== undefined) {
            next.name = patch.name;
        }
        return {...r, audio: next};
    });

export const setRegionColour = (score: Score, regionId: string, colour: number | null): Score =>
    patchRegion(score, regionId, r => {
        if (colour === null) {
            if (r.colour === undefined) {
                return r;
            }
            const made: Region = {...r};
            delete made.colour;
            return made;
        }
        const n = Math.max(0, Math.round(colour));
        return r.colour === n ? r : {...r, colour: n};
    });

/* ======================================================================
 * 音符（作用在一个片段上，start 相对片段开头）
 * ==================================================================== */

/**
 * 往一个片段里加一个音符。
 *
 * @param score    旧乐谱
 * @param regionId 目标片段；不存在则原样返回旧乐谱（不抛异常 —— 调用点常常
 *                 是一次拖动的收尾，此时片段可能刚被编曲台删掉）
 * @param note     音符，`start` **相对片段开头**，不带 id；给了 id 就用给的
 *                 （重做一步操作时要还原 id）
 * @returns 新乐谱
 */
export const addNote = (
    score: Score, regionId: string, note: Omit<Note, 'id'> & {id?: string}
): Score => patchRegion(score, regionId, region => {
    const made: Note = {
        ...note,
        id: note.id ?? newId(),
        start: Math.max(0, note.start),
        length: Math.max(MIN_NOTE_LENGTH, note.length),
        pitch: clampPitch(note.pitch),
        velocity: clampVelocity(note.velocity)
    };
    const notes = [...region.notes, made];
    notes.sort(byStart);
    return {...region, notes};
});

/**
 * 一次加一批音符（和弦、走向、量化后的录音都是一批来的）。
 *
 * 比循环调用 `addNote` 少排 n-1 次序，也少建 n-1 个中间 Score。
 *
 * @param score    旧乐谱
 * @param regionId 目标片段
 * @param notes    音符，`start` 相对片段开头；缺 id 的补一个
 */
export const addNotes = (
    score: Score, regionId: string, notes: (Omit<Note, 'id'> & {id?: string})[]
): Score => {
    if (!notes.length) {
        return score;
    }
    return patchRegion(score, regionId, region => {
        const made = notes.map((n): Note => ({
            ...n,
            id: n.id ?? newId(),
            start: Math.max(0, n.start),
            length: Math.max(MIN_NOTE_LENGTH, n.length),
            pitch: clampPitch(n.pitch),
            velocity: clampVelocity(n.velocity)
        }));
        const next = [...region.notes, ...made];
        next.sort(byStart);
        return {...region, notes: next};
    });
};

/**
 * 删掉一批音符。
 *
 * @param score    旧乐谱
 * @param regionId 目标片段
 * @param ids      要删的音符 id；不在这个片段里的忽略
 */
export const removeNotes = (score: Score, regionId: string, ids: Iterable<string>): Score => {
    const kill = idSet(ids);
    if (!kill.size) {
        return score;
    }
    return patchRegion(score, regionId, region => {
        const notes = region.notes.filter(n => !kill.has(n.id));
        return notes.length === region.notes.length ? region : {...region, notes};
    });
};

/**
 * 平移一批音符：改 start 和 pitch。
 *
 * 传的是**增量**不是绝对值，因为调用点是一次拖动：多选拖动时每个音符的落点
 * 各不相同，但位移是同一个。
 *
 * start 会被夹在 0 以上、pitch 夹在 0~127；夹的是每个音符各自的值，所以一批
 * 音符拖到片段左边界时会"挤在一起"而不是整体停住。真要保持相对关系，调用方
 * 先算好能走多远再传（卷帘知道选区的左边界，这里不知道）。
 *
 * **右边界不夹** —— 超出 `region.length` 的音符是合法状态（数据留着、不发声），
 * 把片段拖长它们就回来了。
 *
 * @param score      旧乐谱
 * @param regionId   目标片段
 * @param ids        要动的音符 id
 * @param deltaBeats 横向位移，拍
 * @param deltaPitch 纵向位移，半音
 */
export const moveNotes = (
    score: Score, regionId: string, ids: Iterable<string>,
    deltaBeats: Beats, deltaPitch: number
): Score => {
    const move = idSet(ids);
    if (!move.size || (deltaBeats === 0 && deltaPitch === 0)) {
        return score;
    }
    return patchRegion(score, regionId, region => patchNotes(region, n => {
        if (!move.has(n.id)) {
            return n;
        }
        const start = Math.max(0, n.start + deltaBeats);
        const pitch = clampPitch(n.pitch + deltaPitch);
        return (start === n.start && pitch === n.pitch) ? n : {...n, start, pitch};
    }, deltaBeats !== 0));
};

/**
 * 改一批音符的时值。
 *
 * @param score       旧乐谱
 * @param regionId    目标片段
 * @param ids         要改的音符 id
 * @param deltaLength 时值增量，拍；结果不短于 `MIN_NOTE_LENGTH`
 */
export const resizeNotes = (
    score: Score, regionId: string, ids: Iterable<string>, deltaLength: Beats
): Score => {
    const grow = idSet(ids);
    if (!grow.size || deltaLength === 0) {
        return score;
    }
    return patchRegion(score, regionId, region => patchNotes(region, n => {
        if (!grow.has(n.id)) {
            return n;
        }
        const length = Math.max(MIN_NOTE_LENGTH, n.length + deltaLength);
        return length === n.length ? n : {...n, length};
    }, false));
};

/**
 * 设一批音符的力度。
 *
 * @param score    旧乐谱
 * @param regionId 目标片段
 * @param ids      要改的音符 id
 * @param velocity 0~127；下限是 1 而不是 0 —— 力度 0 在 MIDI 里等于"松键"，
 *                 存进音符会变成一个不响的音，用户只会以为编辑器坏了
 */
export const setVelocity = (
    score: Score, regionId: string, ids: Iterable<string>, velocity: number
): Score => {
    const hit = idSet(ids);
    if (!hit.size) {
        return score;
    }
    const v = clampVelocity(velocity);
    return patchRegion(score, regionId, region => patchNotes(region, n =>
        (!hit.has(n.id) || n.velocity === v) ? n : {...n, velocity: v}, false));
};

/* ======================================================================
 * 轨道
 * ==================================================================== */

/**
 * 加一条轨道，接在最后。
 *
 * 默认带**一个四小节的空片段** —— 和 `emptyScore` 同一个理由：新轨道进去
 * 空空如也的话，用户没有可以双击进片段编辑器的东西。真的想要一条干净的轨，
 * 显式传 `{regions: []}`。
 *
 * @param score 旧乐谱
 * @param patch 想覆盖的字段；不给 colour 就按现有轨道数递增，
 *              这样新轨道的颜色天然和邻居不同
 */
export const addTrack = (score: Score, patch?: Partial<Omit<Track, 'id'>>): Score => {
    const base = newTrack(
        patch?.name ?? i18nT('音轨 {p}', {p: score.tracks.length + 1}),
        patch?.colour ?? score.tracks.length,
        patch?.instrument
    );
    const made: Track = {...base, ...patch, id: base.id};
    if (!patch?.regions) {
        made.regions = [newRegion(0, barToBeats(score.meter, DEFAULT_REGION_BARS))];
    }
    return {...score, tracks: [...score.tracks, made]};
};

/**
 * 删一条轨道。
 *
 * 删到一条不剩是允许的 —— 空乐谱是合法状态，UI 该显示"加一条轨道"而不是
 * 被这里拦住。
 *
 * @param score   旧乐谱
 * @param trackId 要删的轨道
 */
export const removeTrack = (score: Score, trackId: string): Score => {
    const tracks = score.tracks.filter(t => t.id !== trackId);
    return tracks.length === score.tracks.length ? score : {...score, tracks};
};

/**
 * 改一条轨道的属性（改名、换音色、音量、声像、静音、独奏、效果、配色）。
 *
 * 不能用它改 `regions` —— 类型上挡掉了。片段走上面那几个函数，它们会顺手
 * 排序和夹值域。
 *
 * @param score   旧乐谱
 * @param trackId 目标轨道
 * @param patch   要覆盖的字段
 */
export const updateTrack = (
    score: Score, trackId: string, patch: Partial<Omit<Track, 'id' | 'regions'>>
): Score => patchTrack(score, trackId, t => {
    const next: Track = {...t, ...patch};
    if (patch.volume !== undefined) {
        next.volume = clampUnit(patch.volume);
    }
    if (patch.pan !== undefined) {
        next.pan = Math.min(1, Math.max(-1, patch.pan));
    }
    return next;
});

/**
 * 音色的深拷贝。
 *
 * 走 JSON 是安全的：Instrument 里全是数字、字符串和布尔 —— 采样数据本身
 * **不内嵌**在音色里，只用 soundId 引用工程里的资源（设计文档 D2），所以
 * 这里没有 Float32Array 要担心，也没有函数和循环引用。
 */
const cloneInstrument = (instrument: Instrument): Instrument =>
    JSON.parse(JSON.stringify(instrument)) as Instrument;

const cloneEffects = (effects: Effect[]): Effect[] =>
    effects.map(fx => ({...fx, params: {...fx.params}}));

/**
 * 复制一条轨道，副本紧跟在原轨后面。
 *
 * 片段和音符全部换新 id：两条轨道共用 id 的话，多选跨轨编辑会同时命中两边。
 * 音色和效果也是深拷贝 —— 复制出来的轨道多半是要拿去改音色的，共享一份
 * patch 会让改副本连原轨一起变。
 *
 * @param score   旧乐谱
 * @param trackId 要复制的轨道；不存在则原样返回
 */
export const duplicateTrack = (score: Score, trackId: string): Score => {
    const at = score.tracks.findIndex(t => t.id === trackId);
    if (at < 0) {
        return score;
    }
    const src = score.tracks[at];
    const copy: Track = {
        ...src,
        id: newId('t'),
        name: i18nT('{name} 副本', {name: src.name}),
        regions: src.regions.map(r => ({
            ...r,
            id: newId('r'),
            notes: r.notes.map(n => ({...n, id: newId()}))
        })),
        instrument: cloneInstrument(src.instrument),
        effects: cloneEffects(src.effects),
        colour: src.colour + 1
    };
    const tracks = [...score.tracks];
    tracks.splice(at + 1, 0, copy);
    return {...score, tracks};
};

/**
 * 把拷下来的一条轨道粘进乐谱。
 *
 * 和 {@link duplicateTrack} 的区别是来源不一定还在这份乐谱里（拷完删了原轨、或者
 * 是从另一首曲子拷来的），所以收的是整条轨道而不是 id。名字、配色、音量声像、
 * 静音独奏原样带过来；片段和音符换新 id、音色和效果深拷贝，理由同上。
 *
 * @param score   旧乐谱
 * @param src     拷下来的那条轨道
 * @param afterId 粘在哪条轨下面；不给或找不到就接在最后
 * @returns 新乐谱，和粘出来的那条轨的 id
 */
export const pasteTrack = (
    score: Score, src: Track, afterId?: string | null
): {score: Score; trackId: string} => {
    const copy: Track = {
        ...src,
        id: newId('t'),
        regions: src.regions.map(r => ({
            ...r,
            id: newId('r'),
            notes: r.notes.map(n => ({...n, id: newId()}))
        })),
        instrument: cloneInstrument(src.instrument),
        effects: cloneEffects(src.effects)
    };
    const at = afterId ? score.tracks.findIndex(t => t.id === afterId) : -1;
    const tracks = [...score.tracks];
    tracks.splice(at < 0 ? tracks.length : at + 1, 0, copy);
    return {score: {...score, tracks}, trackId: copy.id};
};

/**
 * 把一轨挪到另一轨的位置上。
 *
 * 轨道顺序只影响显示和混音时的叠放，不影响任何音符，所以这里只搬描述符。
 *
 * @param score 乐谱
 * @param fromId 被拖动的那一轨
 * @param toId 拖到谁的位置上；`fromId` 会插到它原来的位置
 * @returns 新乐谱；两个 id 相同、或有一个找不到时原样返回
 */
export const reorderTracks = (score: Score, fromId: string, toId: string): Score => {
    if (fromId === toId) {
        return score;
    }
    const from = score.tracks.findIndex(t => t.id === fromId);
    const to = score.tracks.findIndex(t => t.id === toId);
    if (from < 0 || to < 0) {
        return score;
    }
    const tracks = [...score.tracks];
    const [moved] = tracks.splice(from, 1);
    tracks.splice(to, 0, moved);
    return {...score, tracks};
};

/* ======================================================================
 * 演奏曲线
 * ==================================================================== */

/** 弯音默认 ±2 个半音。MIDI 规范的默认值，多数文件不显式设。 */
export const DEFAULT_BEND_RANGE = 2;

/** 这条曲线在这一档上的静止值（没有任何点时就是它）。 */
export const automationRest = (kind: AutomationKind): number => {
    switch (kind) {
    case 'expression':
    case 'volume':
        return 1;          // 满音量
    case 'pan':
        return 0.5;        // 正中
    default:
        return 0;
    }
};

/**
 * 取曲线在第 `at` 拍（**相对片段开头**）的值。
 *
 * 点之间线性插值，两端取端点值。空曲线返回静止值 —— 不是 0：表情的静止值是 1
 * （满音量），返回 0 会让整轨哑掉。
 *
 * 用二分而不是从头扫：播放时每个控制点都要问一次，一条几千个点的弯音曲线
 * 线性扫是 O(n²)。
 */
export const automationAt = (curve: Automation, at: Beats): number => {
    const points = curve.points;
    if (!points.length) {
        return automationRest(curve.kind);
    }
    if (at <= points[0].at) {
        return points[0].value;
    }
    const last = points[points.length - 1];
    if (at >= last.at) {
        return last.value;
    }
    let lo = 0;
    let hi = points.length - 1;
    while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (points[mid].at <= at) {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    const a = points[lo];
    const b = points[hi];
    const span = b.at - a.at;
    if (span <= 0) {
        return b.value;
    }
    return a.value + (((at - a.at) / span) * (b.value - a.value));
};

/** 片段上某一档曲线；没有就是 undefined。 */
export const regionAutomation = (
    region: Region, kind: AutomationKind
): Automation | undefined => region.automation?.find(a => a.kind === kind);

/**
 * 换掉片段上某一档曲线。
 *
 * 点数为 0 时把整条删掉而不是留一条空的 —— 空曲线和没有曲线在播放上等价，
 * 留着只会让"这个片段有没有弯音"多一种说法。
 */
/**
 * 改一条轨道上的混音曲线（效果参数）。
 *
 * 和 `setRegionAutomation` 是两件事，别混：那条改的是**片段**里的演奏曲线，
 * 跟着片段走；这条改的是轨道级、绝对拍的混音动作。界线见 `Track.automation`。
 *
 * 同一个 (档位, target) 只留一条 —— 点数为空就把它整条删掉，不留一条空曲线在
 * 那里占位（空曲线和没有曲线在播放时是一回事，但在下拉里会多一个亮着的点）。
 */
export const setTrackAutomation = (
    score: Score, trackId: string, kind: AutomationKind, target: string | undefined,
    points: AutomationPoint[]
): Score => ({
    ...score,
    tracks: score.tracks.map(track => {
        if (track.id !== trackId) {
            return track;
        }
        /* 认的是 (档位, target) 这一对：音量声像没有 target，效果参数才有。 */
        const rest = (track.automation ?? []).filter(
            a => !(a.kind === kind && (a.target ?? undefined) === target)
        );
        const sorted = [...points].sort((a, b) => a.at - b.at);
        const next: Automation[] = sorted.length
            ? [...rest, {kind, points: sorted, ...(target ? {target} : {})}]
            : rest;
        return {...track, automation: next.length ? next : undefined};
    })
});

export const setRegionAutomation = (
    score: Score, regionId: string, kind: AutomationKind, points: AutomationPoint[]
): Score => patchRegion(score, regionId, region => {
    const rest = (region.automation ?? []).filter(a => a.kind !== kind);
    const sorted = [...points].sort((a, b) => a.at - b.at);
    const keep = regionAutomation(region, kind);
    const next: Automation[] = sorted.length
        ? [...rest, {
            kind,
            points: sorted,
            ...(kind === 'bend'
                ? {bendRange: keep?.bendRange ?? DEFAULT_BEND_RANGE}
                : {})
        }]
        : rest;
    return {...region, automation: next.length ? next : undefined};
});
