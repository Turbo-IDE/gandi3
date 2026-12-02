/*
 * 打击乐的键位表。
 *
 * 从原来的 `ui/DrumGrid.tsx` 搬出来的 —— 鼓不再有自己那张专用的格子脸了，改成
 * 和旋律用**同一个卷帘**（Medly 就是这么做的：一个编辑器，鼓只是把左边那列
 * 音名换成鼓件名）。两套编辑器意味着两套操作习惯：卷帘上会的框选、复制粘贴、
 * Alt 拖复制、右键删，在鼓机上一个都不成立，而用户不会记得自己现在在哪张脸上。
 *
 * 表本身和编辑器无关，所以放在 model 层，卷帘和别的地方都能用。
 */

import {DRUMS} from '../audio/instruments';
import {GM_DRUM_KEYS} from '../audio/soundfont';
import type {Instrument, Midi} from './types';
import {t} from '@/i18n';

/*
 * 有两套键位，**同一个数字在两套里是不同的鼓**。
 *
 * 出厂打击乐（`{type:'drums'}`）的 `Note.pitch` 是 1~18 的 Scratch 鼓号；
 * GM 鼓组（`{type:'gm', drums:true}`）用的是 GM 的 35~81。拿 GM 的音符去查
 * Scratch 的表，画出来是一张名字全错的格子，而且错得很像对的。
 */
export type DrumRole = 'kick' | 'snare' | 'hat' | 'openHat' | 'stick';

export interface DrumKit {
    /** 这套键位里所有的鼓件，按键号升序。行名和行数都从这儿来。 */
    all: {pitch: Midi; name: string}[];
    /** 键号的下界和上界（含）。卷帘的行范围直接用它。 */
    lo: Midi;
    hi: Midi;
    /** 打开时先落在哪一段。整套 GM 有 47 件，一屏铺不下也没必要。 */
    focus: {lo: Midi; hi: Midi};
    /** 角色 → 这套键位里的键号，预设节奏型靠它翻译。 */
    role: Record<DrumRole, Midi>;
}

const kit = (
    all: {pitch: Midi; name: string}[],
    focus: {lo: Midi; hi: Midi},
    role: Record<DrumRole, Midi>
): DrumKit => ({
    all,
    lo: all.length ? all[0].pitch : 0,
    hi: all.length ? all[all.length - 1].pitch : 0,
    focus,
    role
});

export const SCRATCH_KIT: DrumKit = kit(
    DRUMS.map(d => ({pitch: d.index, name: d.name})).sort((a, b) => a.pitch - b.pitch),
    {lo: 1, hi: 18},
    {kick: 2, snare: 1, hat: 6, openHat: 5, stick: 3}
);

export const GM_KIT: DrumKit = kit(
    GM_DRUM_KEYS.map(d => ({pitch: d.pitch, name: d.name})).sort((a, b) => a.pitch - b.pitch),
    // 35~50 是底鼓 / 军鼓 / 踩镲 / 嗵鼓那一段，绝大多数鼓点只用得到这些。
    {lo: 35, hi: 51},
    {kick: 36, snare: 38, hat: 42, openHat: 46, stick: 37}
);

/** 这条轨是不是打击乐（两种都算）。 */
export const isDrumKit = (instrument: Instrument | null | undefined): boolean =>
    !!instrument && (instrument.type === 'drums'
        || (instrument.type === 'gm' && !!instrument.drums));

/** 这条轨该用哪一套键位。不是鼓轨就返回 null。 */
export const drumKitFor = (instrument: Instrument | null | undefined): DrumKit | null => {
    if (!instrument) {
        return null;
    }
    if (instrument.type === 'gm' && instrument.drums) {
        return GM_KIT;
    }
    if (instrument.type === 'drums') {
        return SCRATCH_KIT;
    }
    return null;
};

/** 键号 → 鼓件名。表里没有的返回空串，调用方自己决定要不要退回音名。 */
export const drumName = (kitOf: DrumKit, pitch: number): string => {
    const hit = kitOf.all.find(d => d.pitch === pitch);
    return hit ? t(hit.name) : '';
};
