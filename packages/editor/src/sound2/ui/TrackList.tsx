/*
 * 左边那一列轨道（设计文档 §2.2、§7.7）。
 *
 * 外壳把它放进 `.s2-float.is-lane` —— 一块浮在画布上的卡片。这个文件负责往
 * 里面填 layout.css 已经定好的三段：`.s2-lane-head` / `.s2-lane-body` /
 * `.s2-lane-foot`，**不自己画卡片**。
 *
 * 第一版这里是"一轨一个带边框的圆角盒子，下面一千像素空白"。这一版是一张
 * 紧凑的列表：一轨一行，行与行之间一条发丝线，当前轨用底色 + 左边一条轨道
 * 色竖条标出来。音量和声像默认不露（UI-SPEC §4 折叠优先），只有当前轨展开
 * 才有 —— 一屏可见的可点控件要压在十二个以内，八条轨道十六根滑块直接就爆了。
 *
 * **乐器选择在这里**（第三轮改的）。原来它只在右栏的「属性」页，理由是"同一个
 * 东西两个入口，用户不知道该信哪个"；但这一版换成了完整的 GM 音色库，"这一轨
 * 用什么乐器"变成了编曲时每分钟都要看一眼的信息，藏在另一个面板里等于没有。
 * 所以轨道头上直接写乐器名，点一下开 {@link InstrumentPicker}（128 个中文名 +
 * 16 个分类 + 搜索）。右键菜单里那条"编辑音色"仍然通往音色形态，那是**改音色
 * 参数**，和"换一个乐器"不是一件事。
 *
 * 选择器是导出的：编曲台（`ui/ArrangeView.tsx`）的轨道头用的是同一个，两处各写
 * 一份下拉迟早会走散成两套乐器分类。它的样式在 `css/arrange.css` 里，所以这个
 * 文件两份 CSS 都要 import。
 *
 * 轨道级的改动一律走 model/score.ts：那边会夹住音量声像的值域、复制时深拷贝
 * 音色、排序也在那边。这里再写一遍就是两份会走散的规则。音符相关的一律不在
 * 这个文件里。
 */

import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import type {Instrument, Score, Track} from '../model/types';
import {
    addTrack, duplicateTrack, removeTrack, reorderTracks, updateTrack
} from '../model/score';
import {BUILTIN, scratchPresets} from '../audio/instruments';
import {
    GM_CATEGORIES, GM_DRUM_KITS, GM_INSTRUMENTS, SOUNDFONT_SOURCES, bankPresets,
    gmName, hasPreset, listUserBanks, loadPinnedBank, pinnedBankState, searchGm,
    soundfontSource,
    subscribePinnedBanks, subscribeSoundfont, type BankPreset, type UserBank
} from '../audio/soundfont';
import {previewNote} from '../audio/transport';
import {
    listInstruments, onLibraryChange, type LibraryInstrument, type PlayMode
} from '../audio/instrumentLibrary';
import {trackColour, usePalette} from '../render/palette';
import {Btn, Empty, Select, Slider} from './bits';
import {Icon, type IconName} from './icons';
import './css/tracks.css';
import './css/arrange.css';
import {t as i18nT, tm} from '@/i18n';

export interface TrackListProps {
    score: Score;
    /** 一切改动都从这里出去。 */
    onScore: (score: Score) => void;
    /** 当前轨道。高亮的那一条，卷帘编的也是它，也只有它展开混音。 */
    selectedId: string | null;
    onSelect: (trackId: string) => void;
    /** [编辑音色] —— 由外壳切到音色形态，这里只报一声。 */
    onEditInstrument?: (trackId: string) => void;
}

/* ======================================================================
 * 乐器：名字、图标、选择器
 * ==================================================================== */

/**
 * 一个音源写出来叫什么。
 *
 * 全中文，编曲台的轨道头和这里用的是同一份 —— 两处各写一份映射，改起来一定
 * 会漏掉一处，而漏掉的表现是"同一轨在两个地方叫不同的名字"。
 *
 * @param instrument 轨道上的音源
 * @returns 一个短名字；GM 编号越界时退回 `GM 12` 这种，不返回空串
 */
export const instrumentName = (instrument: Instrument): string => {
    switch (instrument.type) {
    case 'gm': {
        /*
         * 变体音色要报**库里写的那个名字**。
         *
         * 按 GM 编号查的话，尤克里里（bank 8 program 24）会显示成"尼龙弦吉他"
         * —— 那是同一个 program 上标准那一档的名字。用户明明选了尤克里里，
         * 轨道头却写着别的乐器，这比不显示还糟。
         */
        const variant = instrument.variant ?? 0;
        if (variant && !instrument.drums) {
            const from = instrument.bank ?? soundfontSource().id;
            const hit = bankPresets(from)?.find(
                p => p.program === instrument.program && p.variant === variant && !p.drums);
            if (hit) {
                return i18nT(hit.name);
            }
        }
        return i18nT(gmName(instrument.program, instrument.drums));
    }
    case 'builtin':
        return BUILTIN[instrument.index]
            ? i18nT(BUILTIN[instrument.index].name)
            : i18nT('出厂音色 {p}', {p: instrument.index + 1});
    case 'drums':
        return i18nT('出厂鼓组');
    case 'synth':
        return i18nT('合成器');
    case 'sampler':
        return instrument.patch.drumKit ? i18nT('自制鼓组') : i18nT('采样器');
    default:
        return i18nT('音色');
    }
};

/**
 * 这条轨钉的是哪个音色库，写成一句人话。没钉就返回空串。
 *
 * 库可能已经不在了（换了台机器、或者用户把自己传的那份删了）—— 那要**说出来**，
 * 而不是显示一个 `user:mtewt54h` 这样的 id。发声那边会自动回落到默认库，
 * 但用户得知道为什么听起来变了。
 */
export const instrumentBankName = (instrument: Instrument): string => {
    if (instrument.type !== 'gm' || !instrument.bank) {
        return '';
    }
    const id = instrument.bank;
    const builtin = SOUNDFONT_SOURCES.find(s => s.id === id);
    if (builtin) {
        return i18nT('音色库：{name}', {name: i18nT(builtin.name)});
    }
    const state = pinnedBankState(id);
    return state.status === 'failed'
        ? i18nT('此轨道指定的音色库不存在，正在使用默认库')
        : i18nT('音色库：自行上传的版本');
};

/**
 * 这个音源点名要的变体，当前音色库里没有 —— 返回那个变体号；没这回事返回 null。
 *
 * 用来在界面上说明"你听到的不是文件本来要的东西"。**只是提示，不改数据** ——
 * 变体号一直留着，换一个有它的音色库就自己对了。
 */
export const missingVariant = (instrument: Instrument): number | null => {
    if (instrument.type !== 'gm') {
        return null;
    }
    const variant = instrument.variant ?? 0;
    if (!variant || instrument.drums) {
        return null;
    }
    const from = instrument.bank ?? soundfontSource().id;
    return hasPreset(from, instrument.program, variant) ? null : variant;
};

/**
 * 音源类型的图标，13px 那一档。
 *
 * "这一轨是鼓还是旋律"要一眼看得出来 —— 名字可能被起成"节奏 3"，图标不会骗人。
 */
export const instrumentIcon = (instrument: Instrument): IconName => {
    switch (instrument.type) {
    case 'gm':
        return instrument.drums ? 'drum' : 'piano';
    case 'builtin':
        return 'notes';
    case 'drums':
        return 'drum';
    case 'synth':
        return 'knob';
    case 'sampler':
        return instrument.patch.drumKit ? 'drum' : 'wave';
    default:
        return 'notes';
    }
};

/** 左边那一列里"鼓组"占的位置。它不是第 17 个类别，是另一个维度。 */
const DRUM_TAB = -1;
/**
 * 「我的乐器」那一栏 —— 乐器库。
 *
 * 和鼓组一样是负数：它们都不是 GM 的第 N 类，而是另一个维度的东西 ——
 * 一个是打击乐通道，一个是这个角色自己做的采样。
 */
const MINE_TAB = -2;

/** 三档「怎么弹」在列表右边显示成一个小标。 */
const MODE_LABEL: Record<PlayMode, string> = {
    melodic: tm('旋律'),
    oneshot: tm('单击'),
    sliced: tm('切片')
};

/** 下拉里"跟随默认音色库"那一项的值。空串，因为 `Instrument.bank` 不给就是它。 */
const FOLLOW = '';

/**
 * 一条要显示的音色。
 *
 * `cn` 是我们那份 GM 中文名，只有落在标准 128 格（`variant === 0`）上的才有；
 * 变体音色用库里写的原名 —— 「Ukulele」「Drawbar Organ Expr.」这些本来就没有
 * 约定俗成的中文叫法，硬翻反而对不上别处的资料。
 */
interface PickRow {
    program: number;
    variant: number;
    drums: boolean;
    /** 显示出来的名字。 */
    label: string;
    /** 鼠标停上去的补充说明：英文名 / 库里的原名。 */
    hint?: string;
}

/**
 * 把一个库的音色清单整理成可以直接渲染的行。
 *
 * `list` 是 `bankPresets()` 读出来的真实清单；给 null 表示"这个库还没加载、
 * 不知道里面有什么"，那就退回 GM 那张 128 格的表 —— 出厂那几个库实测都覆盖了
 * 完整的 128 格，所以这个退路是准的，只是列不出变体音色。
 */
const rowsOf = (
    bankId: string, list: BankPreset[] | null
): {melodic: PickRow[]; drums: PickRow[]} => {
    /*
     * "不用音色库"那一档要单独来。
     *
     * 它没有 SoundFont 文件可读，`bankPresets` 只能返回 null —— 照着退回 GM 那
     * 128 格的话，界面会列出一百多个乐器而实际只有 21 个采样，点哪个多半都是
     * 同一个声音。用户报的就是这个。
     */
    if (SOUNDFONT_SOURCES.find(s => s.id === bankId)?.builtin) {
        const all = scratchPresets();
        return {
            melodic: all.filter(p => !p.drums).map(p => ({
                program: p.program, variant: 0, drums: false,
                label: i18nT(p.name), hint: i18nT('Scratch 出厂采样')
            })),
            drums: all.filter(p => p.drums).map(p => ({
                program: p.program, variant: 0, drums: true,
                label: i18nT(p.name), hint: i18nT('Scratch 出厂采样')
            }))
        };
    }
    if (!list) {
        return {
            melodic: GM_INSTRUMENTS.map(i => ({
                program: i.program, variant: 0, drums: false, label: i18nT(i.name), hint: i.en
            })),
            drums: GM_DRUM_KITS.map(k => ({
                program: k.program, variant: 0, drums: true, label: i18nT(k.name)
            }))
        };
    }
    const melodic: PickRow[] = [];
    const drums: PickRow[] = [];
    for (const p of list) {
        if (p.drums) {
            drums.push({
                program: p.program, variant: 0, drums: true,
                // 标准那几套有中文名，别的用库里的原名。
                label: i18nT(GM_DRUM_KITS.find(k => k.program === p.program)?.name ?? p.name),
                hint: p.name
            });
            continue;
        }
        const gm = p.variant === 0 ? GM_INSTRUMENTS[p.program] : undefined;
        melodic.push({
            program: p.program, variant: p.variant, drums: false,
            label: gm ? i18nT(gm.name) : p.name,
            hint: gm ? gm.en : i18nT('{name}　变体 {variant}', {name: p.name, variant: p.variant})
        });
    }
    return {melodic, drums};
};

export interface InstrumentPickerProps {
    /** 挂在哪（视口坐标）。调用方通常给按钮的左下角。 */
    at: {x: number; y: number};
    value: Instrument;
    onChange: (instrument: Instrument) => void;
    onClose: () => void;
    /**
     * 打开乐器工坊。不给就不画「做一个新的」。
     *
     * 工坊本身不归选择器管 —— 它要解码音频、要写 IndexedDB、要往作品里加声音，
     * 那些都是外壳的事。这里只负责把入口摆在**该出现的地方**：你正在挑乐器，
     * 发现没有想要的，那一刻才是"自己做一个"的时机。
     */
    onMakeInstrument?: () => void;
    /**
     * 用库里的一件乐器。
     *
     * 要异步是因为它得先把采样落进当前作品（`instrumentLibrary.materialize`），
     * 这样别人打开这个工程也听得到。返回 null 表示落不下去。
     */
    resolveLibrary?: (id: string) => Promise<Instrument | null>;
}

/**
 * 乐器选择器：顶上选音色库，左边分类，右边这一类里的音色。
 *
 * 用固定定位挂在触发它的按钮下面，而不是塞进那一行里 —— 轨道列和编曲台都会
 * 滚动，跟着滚出去就成了半截。
 *
 * 搜索一开始打字就**跨分类**找，不再受左边选中的那一类限制：想找"贝斯"的人
 * 不知道贝斯在第几类，这正是他打字的原因。
 *
 * ## 音色是从库里读的，不是那张写死的 GM 表
 *
 * 上一版列的是 `GM_INSTRUMENTS` 那 128 个中文名，不管选了哪个库都长一样。
 * 实测：默认库有 311 个预设，其中 **145 个**落在变体 bank 上（尤克里里、
 * 教堂钟、意大利手风琴、整套管风琴的表情控制版），Roland GS 有 98 个 ——
 * 按 GM 表列的话它们一个都出不来。鼓组更明显：库里 38 套，表里写死 8 套。
 *
 * 所以这里改成读 `bankPresets()`。库还没加载好时它返回 null，那才退回 GM 表。
 */
export const InstrumentPicker: React.FC<InstrumentPickerProps> = ({
    at, value, onChange, onClose, onMakeInstrument, resolveLibrary
}) => {
    /* 乐器库。跟着人走不跟着作品走，所以在这儿自己读，不由外面传。 */
    const [mine, setMine] = useState<LibraryInstrument[]>([]);
    useEffect(() => {
        const load = (): void => {
            void listInstruments().then(setMine);
        };
        load();
        return onLibraryChange(load);
    }, []);
    const ref = useRef<HTMLDivElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const [query, setQuery] = useState('');
    const drums = value.type === 'gm' && value.drums === true;
    const program = value.type === 'gm' ? value.program : -1;
    const variant = (value.type === 'gm' ? value.variant : 0) ?? 0;
    /** 这条轨钉的是哪个库；空串 = 跟随默认。 */
    const pinnedTo = (value.type === 'gm' ? value.bank : undefined) ?? FOLLOW;
    /* 打开时落在当前乐器所在的那一类上。类别就是 `program >> 3`，不用查表。 */
    const [family, setFamily] = useState(
        () => (value.type === 'sampler' || value.type === 'synth'
            ? MINE_TAB
            : (drums ? DRUM_TAB : Math.max(0, program >> 3)))
    );

    /* 可选的库：出厂那几个 + 用户自己传的。 */
    const [myBanks, setMyBanks] = useState<UserBank[]>([]);
    useEffect(() => {
        void listUserBanks().then(setMyBanks);
    }, []);

    /*
     * 库的加载状态。列音色要读库里的清单，而库是懒加载的 —— 订阅一下，
     * 库到货了就重列一次，不然用户会一直看着退回来的那张 GM 表。
     */
    const [tick, setTick] = useState(0);
    useEffect(() => subscribePinnedBanks(() => setTick(t => t + 1)), []);
    useEffect(() => subscribeSoundfont(() => setTick(t => t + 1)), []);

    /** 实际生效的库 id：跟随默认时就是默认那个。 */
    const activeBank = pinnedTo === FOLLOW ? soundfontSource().id : pinnedTo;
    useEffect(() => {
        void loadPinnedBank(activeBank);
    }, [activeBank]);

    const {melodic, drums: kits} = useMemo(
        // tick 只是用来在库到货之后重算，本身不参与计算。
        () => rowsOf(activeBank, bankPresets(activeBank)),
        [activeBank, tick]
    );
    const bankState = pinnedBankState(activeBank);

    /**
     * 选中一个音色。
     *
     * **不关闭**，而且当场试听一下。挑乐器这件事的本质是 A/B —— 上一版点一下
     * 就关，想比较"钢琴和电钢琴哪个对"就得开三次关三次，每次还要重新翻到那一类。
     * 关闭交给点外面、Esc、或者底下那个「完成」。
     */
    const pick = useCallback((row: PickRow): void => {
        const next: Instrument = {
            type: 'gm',
            program: row.program,
            ...(row.drums ? {drums: true} : {}),
            ...(pinnedTo === FOLLOW ? {} : {bank: pinnedTo}),
            ...(row.variant ? {variant: row.variant} : {})
        };
        onChange(next);
        // 鼓要敲一个真的有音的键位，C4 在鼓组里多半是空的。
        previewNote(next, row.drums ? 38 : 60, 100);
    }, [onChange, pinnedTo]);

    /**
     * 选一个自制音色。
     *
     * 直接把那份 `Instrument` 整个拿过来 —— 音色本身（采样引用、音区、包络）
     * 存在声音资源里，轨道只是指向同一份定义。所以在音色编辑器里改一下，
     * 用到它的轨道下次发声就跟着变，不用一条条去换。
     */
    const pickMine = useCallback((item: LibraryInstrument): void => {
        if (!resolveLibrary) {
            return;
        }
        void resolveLibrary(item.id).then(inst => {
            if (inst) {
                onChange(inst);
                previewNote(inst, item.mode === 'sliced' ? 36 : 60, 100);
            }
        });
    }, [onChange, resolveLibrary]);

    /**
     * 换库。
     *
     * **音色号和变体号都留着不动。**
     *
     * 变体（MIDI 的 bank select）是这首曲子**点名要的东西** —— 一个 SC-88 的
     * MIDI 会要 bank 18 的音色，而默认那份 MuseScore 里没有。上一版在这里把它
     * 清掉，理由是"换个库那个位置多半是空的"；那是错的，它把最有用的一条路堵死
     * 了：导入时没有对的音源 → 退回标准音色照样能听 → 之后传一个对的音色库进来
     * 、切过去 → 它自己就对了。清掉的话，切过去也永远回不来。
     *
     * 库里没有就退回标准音色**在播放那一刻发生**，数据不动。界面上会说明。
     */
    const switchBank = (id: string): void => {
        void loadPinnedBank(id === FOLLOW ? soundfontSource().id : id);
        const base = value.type === 'gm' ? value : {type: 'gm' as const, program: 0};
        onChange({...base, bank: id === FOLLOW ? undefined : id});
    };

    useEffect(() => {
        const away = (e: MouseEvent): void => {
            if (!ref.current?.contains(e.target as Node)) {
                onClose();
            }
        };
        window.addEventListener('pointerdown', away, true);
        return () => window.removeEventListener('pointerdown', away, true);
    }, [onClose]);

    /*
     * 搜索。
     *
     * 中文名、英文名、库里的原名、GM 编号都认，而且**跨鼓组和旋律一起找** ——
     * 想找"军鼓"的人不知道它是"鼓组"这一栏下面的事。写死 `name.includes(q)`
     * 的话，打 "bass" 或者 "34" 就什么都搜不到，而这两种打法恰恰是从 MIDI
     * 那边过来的人的习惯，所以标准音色那部分仍然借 `searchGm` 的匹配规则。
     */
    const hits = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) {
            return null;
        }
        const gmHit = new Set(searchGm(q).map(i => i.program));
        const match = (r: PickRow): boolean =>
            r.label.toLowerCase().includes(q)
            || (r.hint ?? '').toLowerCase().includes(q)
            || (r.variant === 0 && !r.drums && gmHit.has(r.program));
        return [...melodic.filter(match), ...kits.filter(match)];
    }, [query, melodic, kits]);

    const showDrums = family === DRUM_TAB && !hits;
    /** 右边这一列现在列的是什么。搜索时是命中，否则是当前这一类。 */
    const list = useMemo(() => {
        if (hits) {
            return hits;
        }
        if (family === DRUM_TAB) {
            return kits;
        }
        /*
         * 自制音色那一栏由下面单独一段渲染，这里必须给空数组。
         *
         * 不给的话 `GM_CATEGORIES[-2]` 是 undefined，`inFamily` 就退回**整份
         * 旋律音色表** —— 点「我的乐器」会在自制的下面又列出全部 128 个 GM。
         */
        if (family === MINE_TAB) {
            return [];
        }
        const f = GM_CATEGORIES[family];
        const inFamily = f
            ? melodic.filter(r => r.program >= f.from && r.program <= f.to)
            : melodic;
        return [
            ...inFamily.filter(r => r.variant === 0),
            ...inFamily.filter(r => r.variant !== 0)
        ];
    }, [hits, family, melodic, kits]);
    /** 变体从第几条开始。用来插那条分隔线。 */
    const firstVariant = hits || showDrums ? -1 : list.findIndex(r => r.variant !== 0);

    /*
     * 高亮哪一条。
     *
     * 变体号可能指向一个**这个库里没有的**变体 —— MIDI 里的 bank select 是按
     * 别的音源写的（实测一个 SC-88 风格的文件选了 18 个变体，MuseScore 一个都
     * 没有）。那时候合成器会回落到标准那一档，界面就该跟着高亮标准那一条，
     * 而不是一条都不亮让人以为没选中。
     */
    const shown = melodic.some(r => r.program === program && r.variant === variant)
        ? variant
        : 0;
    const isOn = (r: PickRow): boolean =>
        r.drums === drums && r.program === program && (r.drums || r.variant === shown);

    /*
     * 键盘。
     *
     * 上下在右边这一列里走并且**边走边试听**，回车关掉。这是挑音色最快的走法：
     * 一只手在方向键上，耳朵听过去。左右换分类。
     */
    const move = useCallback((delta: number): void => {
        if (!list.length) {
            return;
        }
        const at = list.findIndex(isOn);
        const next = list[Math.max(0, Math.min(list.length - 1, (at < 0 ? 0 : at + delta)))];
        if (next) {
            pick(next);
        }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [list, pick, drums, program, variant]);

    useEffect(() => {
        const key = (e: KeyboardEvent): void => {
            if (e.key === 'Escape' || e.key === 'Enter') {
                e.preventDefault();
                onClose();
                return;
            }
            if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault();
                move(e.key === 'ArrowDown' ? 1 : -1);
            }
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, [onClose, move]);

    /* 选中项滚进视野。键盘走的时候没有这一条就等于在盲走。 */
    useEffect(() => {
        listRef.current?.querySelector('.is-on')?.scrollIntoView({block: 'nearest'});
    }, [program, variant, drums, family]);

    /* 库选项：跟随默认 + 出厂 + 我的。 */
    const bankOptions = useMemo(() => [
        {value: FOLLOW, label: i18nT('跟随默认（{name}）', {name: i18nT(soundfontSource().name)})},
        ...SOUNDFONT_SOURCES.map(s => ({value: s.id, label: i18nT(s.name), group: i18nT('出厂')})),
        ...myBanks.map(b => ({value: b.id, label: b.name, group: i18nT('我的')}))
    ], [myBanks]);

    const current = list.find(isOn)
        ?? melodic.find(isOn) ?? kits.find(isOn);
    const missing = missingVariant(value);

    return (
        <div className="s2-inst-pick" ref={ref} style={{left: at.x, top: at.y}}>
            {/*
              * 选库排在最上面。
              *
              * 它决定下面列出来的是什么，所以必须在前 —— 反过来的话用户会先挑
              * 好乐器再发现库不对，白挑一遍。默认那一项写着当前默认库的名字，
              * 因为"跟随默认"这四个字本身不告诉人现在跟的是谁。
              */}
            <div className="s2-inst-bank">
                <Select
                    value={pinnedTo}
                    options={bankOptions}
                    onChange={switchBank}
                    className="is-sm"
                    aria-label={i18nT('音色库')}
                />
                {bankState.status === 'loading' ? (
                    <span className="s2-inst-bank-note">
                        {`${Math.round(bankState.progress * 100)}%`}
                    </span>
                ) : bankState.status === 'failed' ? (
                    <span className="s2-inst-bank-note is-warn" title={bankState.reason}>
                        {i18nT('加载失败')}
                    </span>
                ) : null}
            </div>
            <input
                className="s2-input s2-inst-search"
                autoFocus
                placeholder={i18nT('搜索乐器，例如 贝斯')}
                aria-label={i18nT('搜索乐器')}
                value={query}
                onPointerDown={e => e.stopPropagation()}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => {
                    // 编曲台和卷帘都吃键盘，别让删除键穿过去删了片段。
                    e.stopPropagation();
                    if (e.key === 'Escape' || e.key === 'Enter') {
                        onClose();
                    }
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                        e.preventDefault();
                        move(e.key === 'ArrowDown' ? 1 : -1);
                    }
                }}
            />
            {/*
              * 这条轨点名要的变体，当前库里没有。
              *
              * 说清楚三件事：要的是什么、现在实际在响什么、怎么才能听到对的。
              * 最后一条最重要 —— 用户是可以自己传一个音色库进来的，那正是这条
              * 路的出口。
              */}
            {missing !== null ? (
                <div className="s2-inst-warn">
                    {i18nT('此库中没有所需的变体 {missing}，正在使用标准音色。', {missing})}
                    {i18nT('切换到包含该音色的库（可自行上传），即可听到原始音色。')}
                </div>
            ) : null}
            <div className="s2-inst-cols">
                <div className="s2-inst-families">
                    {/*
                      * 「我的乐器」—— 乐器库那一栏。
                      *
                      * **排在最上面**：这一列其余的都是"这个音色库里有什么"，
                      * 只有这一栏是"你自己的东西"。自己的东西排第一，而且它是
                      * 唯一一个空着也要点进去的分类（「做一个新的」在里面）。
                      *
                      * 库空着也画，理由同上 —— 空着的时候恰恰最需要它。
                      */}
                    {onMakeInstrument ? (
                        <button
                            type="button"
                            className={!query && family === MINE_TAB
                                ? 's2-inst-family is-on'
                                : 's2-inst-family'}
                            onClick={() => {
                                setQuery('');
                                setFamily(MINE_TAB);
                            }}
                        >
                            <span>{i18nT('我的乐器')}</span>
                            {/* 一件都没有时不写「0」——右栏那块引导已经把话说全了。 */}
                            {mine.length ? (
                                <span className="s2-inst-count">{mine.length}</span>
                            ) : null}
                        </button>
                    ) : null}
                    {/*
                      * 鼓组。排在 GM 那十六类前面：它是另一个维度，不是第 17 类。
                      */}
                    <button
                        type="button"
                        className={showDrums ? 's2-inst-family is-on' : 's2-inst-family'}
                        disabled={kits.length === 0}
                        onClick={() => {
                            setQuery('');
                            setFamily(DRUM_TAB);
                        }}
                    >
                        <span>{i18nT('鼓组')}</span>
                        <span className="s2-inst-count">{kits.length}</span>
                    </button>
                    {GM_CATEGORIES.map(f => {
                        const n = melodic.filter(
                            r => r.program >= f.from && r.program <= f.to).length;
                        return (
                            <button
                                key={f.name}
                                type="button"
                                className={!query && f.index === family
                                    ? 's2-inst-family is-on'
                                    : 's2-inst-family'}
                                /*
                                 * 这个库里没有这一类 —— 变灰点不动，而不是藏起来。
                                 * 藏起来的话列表会随库变长变短，用户记不住位置；
                                 * 留在原地才看得出"这个库缺这一类"。
                                 */
                                disabled={n === 0}
                                title={n === 0
                                    ? i18nT('{name}：这个库里没有', {name: i18nT(f.name)})
                                    : undefined}
                                onClick={() => {
                                    setQuery('');
                                    setFamily(f.index);
                                }}
                            >
                                <span>{i18nT(f.name)}</span>
                                <span className="s2-inst-count">{n}</span>
                            </button>
                        );
                    })}
                </div>
                <div className="s2-inst-list" ref={listRef}>
                    {/*
                      * 自制音色那一栏走单独一条路：它们不是 GM 预设，没有
                      * program / variant，也不参与上面那套按类别切分的逻辑。
                      */}
                    {!query && family === MINE_TAB ? (
                        <>
                            {/*
                              * 「做一个新的」排在**最上面**。
                              *
                              * 库空着的时候它是这一栏唯一的东西，那正是新用户第
                              * 一次点进来看到的样子 —— 一个空列表加一句"还没有"
                              * 等于死路。有东西之后它还在最上面：来这一栏的人
                              * 多半就是为了做一个。
                              */}
                            {/*
                              * 库空着的时候，右栏**整块居中**摆一个引导，而不是
                              * 左上角挤一个按钮加两行字、下面吊着半屏空白。这一
                              * 栏空着是常态（大多数人还没做过乐器），所以这就是
                              * 它平常的样子，得当正经界面画。
                              */}
                            {mine.length === 0 ? (
                                <div className="s2-inst-blank">
                                    <Icon name="knob" size={26} />
                                    <div className="s2-inst-blank-main">
                                        {i18nT('还没有自制乐器')}
                                    </div>
                                    <div className="s2-inst-blank-tip">
                                        {i18nT('录制声音或拖入音频，即可快速制作为可演奏的乐器。')}
                                    </div>
                                    {onMakeInstrument ? (
                                        <Btn
                                            icon="plus"
                                            variant="primary"
                                            onClick={onMakeInstrument}
                                        >{i18nT('新建')}</Btn>
                                    ) : null}
                                </div>
                            ) : onMakeInstrument ? (
                                <button
                                    type="button"
                                    className="s2-inst-item is-make"
                                    onClick={onMakeInstrument}
                                >
                                    <Icon name="plus" size={13} />
                                    <span className="s2-inst-item-name">{i18nT('新建')}</span>
                                </button>
                            ) : null}
                            {mine.map((item, i) => (
                                <button
                                    key={item.id}
                                    type="button"
                                    className="s2-inst-item"
                                    style={i < 14 ? {animationDelay: `${i * 26}ms`} : undefined}
                                    title={`${item.name} · ${i18nT(MODE_LABEL[item.mode])}`}
                                    onClick={() => pickMine(item)}
                                >
                                    <span className="s2-inst-item-name">{item.name}</span>
                                    <span className="s2-inst-count">
                                        {i18nT(MODE_LABEL[item.mode])}
                                    </span>
                                </button>
                            ))}
                        </>
                    ) : null}
                    {!query && family === MINE_TAB ? null : list.length === 0 ? (
                        <div className="s2-inst-none">
                            {bankState.status === 'loading'
                                ? i18nT('正在加载这个音色库…')
                                : query.trim()
                                    ? i18nT('没有叫这个名字的乐器')
                                    : i18nT('这个库里没有这一类的音色')}
                        </div>
                    ) : null}
                    {list.map((item, i) => (
                        <React.Fragment
                            key={`${item.drums ? 'd' : 'm'}${item.program}-${item.variant}`}
                        >
                            {/*
                              * 变体音色和标准的之间画一条。它们在同一类里，但
                              * "钢琴"和"Mellow Grand Piano"不是一个层级的东西 ——
                              * 后者是库作者额外放的，混在一起会让人以为标准音色
                              * 有两个。
                              */}
                            {i === firstVariant ? (
                                <div className="s2-inst-sep">{i18nT('这个库额外提供的')}</div>
                            ) : null}
                            <button
                                type="button"
                                className={isOn(item) ? 's2-inst-item is-on' : 's2-inst-item'}
                                /*
                                 * 逐条错开一点点入场。26ms × 前 14 条，再多就不错开
                                 * 了 —— 一列四十条各晚 26ms 的话最后一条要一秒后
                                 * 才出现，那不是动效是卡顿。
                                 */
                                style={i < 14 ? {animationDelay: `${i * 26}ms`} : undefined}
                                title={item.hint}
                                onClick={() => pick(item)}
                            >
                                <span className="s2-inst-item-name">{item.label}</span>
                                {isOn(item) ? (
                                    <Icon name="check" size={13} className="s2-inst-tick" />
                                ) : null}
                            </button>
                        </React.Fragment>
                    ))}
                </div>
            </div>
            {/*
              * 底栏：现在选的是谁 + 再听一遍 + 完成。
              *
              * 有它才敢让点击不关闭 —— 不然用户不知道这个浮层怎么收场。
              */}
            <div className="s2-inst-foot">
                <span className="s2-inst-foot-now" title={current?.hint}>
                    {current ? current.label : i18nT('没选中')}
                </span>
                <Btn
                    icon="play"
                    size="sm"
                    title={i18nT('重新试听')}
                    disabled={!current}
                    onClick={() => current && pick(current)}
                />
                <Btn size="sm" variant="primary" onClick={onClose}>{i18nT('完成')}</Btn>
            </div>
        </div>
    );
};

/* ======================================================================
 * 右键菜单
 * ==================================================================== */

interface MenuState {
    trackId: string;
    x: number;
    y: number;
}

/**
 * 轨道的右键菜单：复制、改颜色、编辑音色、删除。
 *
 * 用固定定位挂在指针位置上，而不是塞进那一行里 —— 轨道列会滚动，菜单跟着
 * 滚出去就成了半截。
 *
 * @param at 指针位置和目标轨道
 * @param colours 八个可选的轨道色，已经是解析好的颜色串（来自 palette()）
 */
const TrackMenu: React.FC<{
    at: MenuState;
    colours: string[];
    onClose: () => void;
    onDuplicate: () => void;
    onDelete: () => void;
    onColour: (colour: number) => void;
    onEditInstrument?: () => void;
}> = ({at, colours, onClose, onDuplicate, onDelete, onColour, onEditInstrument}) => {
    const ref = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const away = (e: MouseEvent): void => {
            if (!ref.current?.contains(e.target as Node)) {
                onClose();
            }
        };
        const key = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                onClose();
            }
        };
        // 捕获阶段：不然点在别的行上会先把那一行选中再关菜单。
        window.addEventListener('pointerdown', away, true);
        window.addEventListener('keydown', key);
        return () => {
            window.removeEventListener('pointerdown', away, true);
            window.removeEventListener('keydown', key);
        };
    }, [onClose]);

    return (
        <div className="s2-trk-menu" ref={ref} style={{left: at.x, top: at.y}}>
            <Btn
                icon="copy" size="sm" className="s2-trk-menu-item"
                onClick={() => {
                    onDuplicate();
                    onClose();
                }}
            >
                {i18nT('复制轨道')}
            </Btn>
            {onEditInstrument ? (
                <Btn
                    icon="knob" size="sm" className="s2-trk-menu-item"
                    onClick={() => {
                        onEditInstrument();
                        onClose();
                    }}
                >
                    {i18nT('编辑音色')}
                </Btn>
            ) : null}
            <div className="s2-trk-swatches">
                {colours.map((colour, i) => (
                    <Btn
                        key={colour}
                        size="sm"
                        className="s2-trk-swatch"
                        style={{background: colour}}
                        title={i18nT('颜色 {p}', {p: i + 1})}
                        onClick={() => {
                            onColour(i);
                            onClose();
                        }}
                    />
                ))}
            </div>
            <Btn
                icon="trash" size="sm" variant="danger" className="s2-trk-menu-item"
                onClick={() => {
                    onDelete();
                    onClose();
                }}
            >
                {i18nT('删除轨道')}
            </Btn>
        </div>
    );
};

/* ======================================================================
 * 一行
 * ==================================================================== */

const TrackRow: React.FC<{
    track: Track;
    index: number;
    /** 已经解析好的轨道色。canvas 和 DOM 用同一个来源，两边不会对不上。 */
    colour: string;
    active: boolean;
    /** 有别的轨道独奏时，这一轨其实是听不见的 —— 行要暗下去。 */
    dimmed: boolean;
    onSelect: () => void;
    /** 改不了 notes —— 音符只走 model/score.ts，这里从类型上就挡掉。 */
    onPatch: (patch: Partial<Omit<Track, 'id' | 'notes'>>) => void;
    onMenu: (e: React.MouseEvent) => void;
    /** 点乐器名 —— 开 {@link InstrumentPicker}，位置由外面按按钮的位置算。 */
    onInstrument: (e: React.MouseEvent) => void;
    dnd: {
        dragId: string | null;
        overId: string | null;
        start: (id: string) => void;
        over: (id: string | null) => void;
        drop: (id: string) => void;
    };
}> = ({track, index, colour, active, dimmed, onSelect, onPatch, onMenu, onInstrument, dnd}) => {
    const [renaming, setRenaming] = useState(false);

    const classes = ['s2-trk-row'];
    if (active) {
        classes.push('is-on');
    }
    if (dimmed) {
        classes.push('is-dim');
    }
    if (dnd.overId === track.id && dnd.dragId !== track.id) {
        classes.push('is-drop');
    }

    const label = track.name || i18nT('轨道 {p}', {p: index + 1});

    return (
        <div
            className={classes.join(' ')}
            onPointerDown={onSelect}
            onContextMenu={onMenu}
            onDragOver={e => {
                e.preventDefault();
                dnd.over(track.id);
            }}
            onDragLeave={() => dnd.over(null)}
            onDrop={e => {
                e.preventDefault();
                dnd.drop(track.id);
            }}
        >
            <span className="s2-trk-colour" style={{background: colour}} />

            <div className="s2-trk-stack">
                {/*
                  * 拖动把手只挂在名字这一行上，不挂整行：`draggable` 的元素会
                  * 把里面 <input type=range> 的拖动吞掉，滑块一拖就变成拖轨道。
                  */}
                <div
                    className="s2-trk-line"
                    draggable={!renaming}
                    onDragStart={e => {
                        e.dataTransfer.effectAllowed = 'move';
                        dnd.start(track.id);
                    }}
                >
                    <Icon
                        name={instrumentIcon(track.instrument)}
                        size={13}
                        className="s2-trk-kind"
                    />

                    {renaming ? (
                        <input
                            className="s2-input s2-trk-rename"
                            autoFocus
                            defaultValue={track.name}
                            onPointerDown={e => e.stopPropagation()}
                            onBlur={e => {
                                onPatch({name: e.target.value.trim() || track.name});
                                setRenaming(false);
                            }}
                            onKeyDown={e => {
                                // 卷帘吃方向键和删除键，别让它们穿过去。
                                e.stopPropagation();
                                if (e.key === 'Enter') {
                                    (e.target as HTMLInputElement).blur();
                                }
                                if (e.key === 'Escape') {
                                    setRenaming(false);
                                }
                            }}
                        />
                    ) : (
                        <span
                            className="s2-trk-name"
                            // 名字是用户起的，长度不可控：一行放不下时靠 tooltip
                            // 兜住全名（UI-SPEC 铁律 3 允许的那条出路）。
                            title={i18nT('{label}（双击重命名）', {label})}
                            onDoubleClick={() => setRenaming(true)}
                        >
                            {label}
                        </span>
                    )}

                    <Btn
                        size="sm"
                        className="s2-trk-flag"
                        on={track.mute}
                        variant="danger"
                        title={i18nT('静音')}
                        onClick={e => {
                            e.stopPropagation();
                            onPatch({mute: !track.mute});
                        }}
                    >
                        {'M'}
                    </Btn>
                    <Btn
                        size="sm"
                        className="s2-trk-flag"
                        on={track.solo}
                        title={i18nT('独奏')}
                        onClick={e => {
                            e.stopPropagation();
                            onPatch({solo: !track.solo});
                        }}
                    >
                        {'S'}
                    </Btn>
                </div>

                {/*
                  * 乐器名。它是**信息**，一整轨用什么音色不该藏在另一个面板里；
                  * 顺手让它可点，省掉"换乐器"这个动作的一次面板跳转。一轨一个
                  * 控件，仍然在一屏十二个的预算里。
                  */}
                <button
                    type="button"
                    className="s2-trk-inst"
                    title={i18nT('{p}（点击更换乐器）', {p: instrumentName(track.instrument)})}
                    onPointerDown={e => e.stopPropagation()}
                    onClick={e => {
                        e.stopPropagation();
                        onInstrument(e);
                    }}
                >
                    {instrumentName(track.instrument)}
                </button>

                {/*
                  * 混音只给当前轨。八条轨道同时露两根滑块是十六个控件，
                  * 一屏十二个的预算光这一栏就用光了。
                  */}
                {active && !renaming ? (
                    <div className="s2-trk-mix">
                        <div className="s2-trk-mix-row" title={i18nT('音量')}>
                            <Icon name="volume" size={13} className="s2-trk-mix-icon" />
                            <Slider
                                value={track.volume}
                                min={0}
                                max={1}
                                step={0.01}
                                reset={0.8}
                                aria-label={i18nT('音量')}
                                onChange={v => onPatch({volume: v})}
                            />
                        </div>
                        <div className="s2-trk-mix-row" title={i18nT('声像')}>
                            <Icon name="pan" size={13} className="s2-trk-mix-icon" />
                            <Slider
                                value={track.pan}
                                min={-1}
                                max={1}
                                step={0.01}
                                reset={0}
                                aria-label={i18nT('声像')}
                                onChange={v => onPatch({pan: v})}
                            />
                        </div>
                    </div>
                ) : null}
            </div>
        </div>
    );
};

/* ======================================================================
 * 轨道列
 * ==================================================================== */

/**
 * 轨道列。
 *
 * 受控：乐谱和当前轨道都由外面拿着。渲染出来的是 `.s2-lane-head` /
 * `.s2-lane-body` / `.s2-lane-foot` 三段，外面那层浮起来的卡片
 * （`.s2-float.is-lane`）由外壳画。
 *
 * 拖动排序只在顶层之间搬，没有嵌套 —— 轨道本来就是平的一张表。
 */
const TrackList: React.FC<TrackListProps> = ({
    score, onScore, selectedId, onSelect, onEditInstrument
}) => {
    const [dragId, setDragId] = useState<string | null>(null);
    const [overId, setOverId] = useState<string | null>(null);
    const [menu, setMenu] = useState<MenuState | null>(null);
    const [picker, setPicker] = useState<{trackId: string; x: number; y: number} | null>(null);

    const anySolo = score.tracks.some(t => t.solo);
    /*
     * 轨道色只有 palette() 说了算：canvas 上的音符和这里的竖条必须是同一个
     * 颜色，各写一份迟早走散。命中缓存时它就是一次 Map 查找，每次渲染调没问题。
     */
    const pal = usePalette();

    const patch = (id: string, next: Partial<Omit<Track, 'id' | 'notes'>>): void => {
        onScore(updateTrack(score, id, next));
    };

    const add = (): void => {
        // 不指定 colour：addTrack 按现有轨道数递增，trackColour 再取模落进色板。
        const next = addTrack(score);
        onScore(next);
        // 新轨道接在最后，顺手选中它 —— 加完一条马上就能往里画。
        onSelect(next.tracks[next.tracks.length - 1].id);
    };

    const duplicate = (id: string): void => {
        const next = duplicateTrack(score, id);
        const at = next.tracks.findIndex(t => t.id === id);
        onScore(next);
        if (at >= 0 && next.tracks[at + 1]) {
            onSelect(next.tracks[at + 1].id);
        }
    };

    const remove = (id: string): void => {
        const next = removeTrack(score, id);
        onScore(next);
        if (selectedId === id && next.tracks.length) {
            onSelect(next.tracks[0].id);
        }
    };

    const dnd = {
        dragId,
        overId,
        start: (id: string) => setDragId(id),
        over: (id: string | null) => setOverId(id),
        drop: (id: string) => {
            if (dragId) {
                onScore(reorderTracks(score, dragId, id));
            }
            setDragId(null);
            setOverId(null);
        }
    };

    const empty = score.tracks.length === 0;

    return (
        <div className="s2 s2-trk">
            <div className="s2-lane-head">
                <span>{i18nT('轨道')}</span>
                <span className="s2-lane-count">{score.tracks.length}</span>
            </div>

            <div
                className="s2-lane-body s2-trk-list"
                onDragEnd={() => {
                    setDragId(null);
                    setOverId(null);
                }}
            >
                {empty ? (
                    <Empty icon="notes">
                        <div className="s2-empty-text">{i18nT('还没有轨道')}</div>
                        <Btn icon="plus" onClick={add}>{i18nT('加轨道')}</Btn>
                    </Empty>
                ) : score.tracks.map((track, i) => (
                    <TrackRow
                        key={track.id}
                        track={track}
                        index={i}
                        colour={trackColour(pal, track.colour)}
                        active={track.id === selectedId}
                        dimmed={track.mute || (anySolo && !track.solo)}
                        onSelect={() => onSelect(track.id)}
                        onPatch={next => patch(track.id, next)}
                        onMenu={e => {
                            e.preventDefault();
                            onSelect(track.id);
                            setMenu({trackId: track.id, x: e.clientX, y: e.clientY});
                        }}
                        onInstrument={e => {
                            // 挂在按钮的左下角，而不是指针位置：键盘打开时也有个准。
                            const box = (e.currentTarget as Element).getBoundingClientRect();
                            onSelect(track.id);
                            setPicker({trackId: track.id, x: box.left, y: box.bottom + 4});
                        }}
                        dnd={dnd}
                    />
                ))}
            </div>

            {/*
              * 空状态里已经有一个 [＋ 加轨道] 了，底下再来一个一模一样的按钮
              * 只会让人愣一下"这两个有什么区别"。所以有轨道时才画这一段。
              */}
            {empty ? null : (
                <div className="s2-lane-foot">
                    <Btn icon="plus" onClick={add}>{i18nT('加轨道')}</Btn>
                </div>
            )}

            {menu ? (
                <TrackMenu
                    at={menu}
                    colours={pal.track}
                    onClose={() => setMenu(null)}
                    onDuplicate={() => duplicate(menu.trackId)}
                    onDelete={() => remove(menu.trackId)}
                    onColour={colour => patch(menu.trackId, {colour})}
                    onEditInstrument={
                        onEditInstrument ? () => onEditInstrument(menu.trackId) : undefined
                    }
                />
            ) : null}

            {picker ? (
                <InstrumentPicker
                    at={picker}
                    value={score.tracks.find(t => t.id === picker.trackId)?.instrument
                        ?? {type: 'gm', program: 0}}
                    onChange={instrument => patch(picker.trackId, {instrument})}
                    onClose={() => setPicker(null)}
                />
            ) : null}
        </div>
    );
};

export default TrackList;
