/*
 * 屏幕钢琴键盘 + 电脑键盘当琴键（设计文档 §7.6），右栏的一个页签。
 *
 * "大部分用户没有 MIDI 键盘，这是他们唯一'弹'的方式" —— 所以手感是这个文件
 * 的全部要求：按下立刻出声（不等 keypress 重复）、松开才停、同时按住好几个
 * 键要同时响。
 *
 * 键位固定用 `KeyboardEvent.code` 而不是 `key`：`code` 是**物理键位**，中文
 * 输入法开着、大写锁定开着、甚至换成德语键盘布局，Z 键还是 Z 键那个位置。
 * 用 `key` 的话输入法一开就全废了。
 *
 * 版式上这是**独占右栏 296px 的一整页**（同时只开一个页签），所以键画得开：
 * 两个八度、132px 高、白键之间有发丝分隔线。电脑键盘映射也从"八度按钮右边
 * 那点缝"挪出来独占整行、一项一行 —— 第一版就是挤在那条缝里被截断的。
 */

import React, {useCallback, useEffect, useRef, useState} from 'react';
import type {Instrument, KeyChange, Midi} from '../model/types';
import {inScale, noteName} from '../model/scale';
import {previewAllOff, previewNoteOff, previewNoteOn} from '../audio/transport';
import {Btn, Hint} from './bits';
import './css/chord.css';
import {t, tm} from '@/i18n';

/* ======================================================================
 * 键位表
 * ==================================================================== */

/**
 * 电脑键盘 → 相对起始音的半音数。
 *
 * 下排 `Z S X D C V G B H N J M` 是一个八度，上排 `Q 2 W 3 E R 5 T 6 Y 7 U`
 * 高八度 —— 两排的黑键都落在上面一行，和真钢琴的手型对得上。
 */
const KEY_MAP: Record<string, number> = {
    KeyZ: 0, KeyS: 1, KeyX: 2, KeyD: 3, KeyC: 4, KeyV: 5,
    KeyG: 6, KeyB: 7, KeyH: 8, KeyN: 9, KeyJ: 10, KeyM: 11,
    KeyQ: 12, Digit2: 13, KeyW: 14, Digit3: 15, KeyE: 16, KeyR: 17,
    Digit5: 18, KeyT: 19, Digit6: 20, KeyY: 21, Digit7: 22, KeyU: 23
};

/**
 * 界面上那三行说明。
 *
 * 写成数据而不是一整句话，是因为 296px 里一整句会折成很难扫的四行；拆成
 * "标签 + 键位串"两列，眼睛一眼就能找到自己要按哪儿。键位串本身照样允许
 * 换行（UI-SPEC 铁律 3），只是排到这个宽度刚好一行装得下。
 */
const KEY_HELP: {label: string; keys: string}[] = [
    {label: tm('下排'), keys: 'Z S X D C V G B H N J M'},
    {label: tm('上排'), keys: 'Q 2 W 3 E R 5 T 6 Y 7 U'},
    {label: tm('换八度'), keys: 'Shift + ↑ ↓'}
];

/** 一个八度里哪些是白键。 */
const WHITE_STEPS = [0, 2, 4, 5, 7, 9, 11];

const isBlack = (pitch: Midi): boolean =>
    !WHITE_STEPS.includes((((pitch % 12) + 12) % 12));

/* ======================================================================
 * 组件
 * ==================================================================== */

export interface KeyboardProps {
    /** 试听用的音源。不给、又没有 onNoteOn 时，键盘只发亮不出声。 */
    instrument?: Instrument;
    /** 画几个八度。默认 2 —— 右栏 296px 正好排得下 15 个白键。 */
    octaves?: number;
    /** 最低那个 C 在第几八度（4 = 中央 C）。给了就是受控的。 */
    octave?: number;
    onOctave?: (octave: number) => void;
    /**
     * 自己接管发声。
     *
     * 不给 `onNoteOn` 就走 `previewNoteOn` / `previewNoteOff`，一样是按下即响、
     * 松开才停。给了就由宿主管声音（录音、MIDI 直通要的是这条）。
     *
     * `onNoteOff` 两种情况下都会调 —— 宿主就算只想"知道松键了"也接得到。
     */
    onNoteOn?: (pitch: Midi, velocity: number) => void;
    onNoteOff?: (pitch: Midi) => void;
    /** 力度。屏幕键盘没有力度感应，给一个固定值。 */
    velocity?: number;
    /** 给了就把调内音的键标出来，和卷帘的音阶高亮对得上。 */
    keySig?: KeyChange;
    /** 关掉电脑键盘映射 —— 比如弹出了一个对话框。默认开。 */
    typing?: boolean;
    /**
     * 不画底下那两段说明（"电脑键盘也能弹" + 按键对照表）。
     *
     * 右栏里那份说明是对的：那儿是常驻面板，第一次用的人需要知道能用电脑键盘。
     * 但在一个只是**顺手试听两下**的地方（乐器工坊），三行按键表比键盘本身还高，
     * 而用户此刻要判断的是"这个音色对不对"，不是"怎么用键盘"。
     */
    bare?: boolean;
}

/**
 * 屏幕键盘。
 *
 * 同时按住多个键靠一个 `Set<Midi>`：琴键的高亮、电脑键盘和鼠标三个来源都往
 * 里加，谁都不会把别人按住的音抹掉。
 */
export const Keyboard: React.FC<KeyboardProps> = ({
    instrument, octaves = 2, octave, onOctave, onNoteOn, onNoteOff,
    velocity = 100, keySig, typing = true, bare = false
}) => {
    const [ownOctave, setOwnOctave] = useState(4);
    const [held, setHeld] = useState<Set<Midi>>(() => new Set());
    /*
     * 按住的音同时存一份 ref：keydown/keyup 是同步来的，React 的 state 更新
     * 是排队的，光看 state 会在快速连按时漏判"这个音已经按着了"。
     */
    const heldRef = useRef<Set<Midi>>(new Set());
    /* 事件回调里要读最新的起始音，闭包里那份会是挂监听那一刻的。 */
    const baseRef = useRef(0);

    const current = octave ?? ownOctave;
    const base = (current + 1) * 12;
    baseRef.current = base;

    const shiftOctave = (delta: number): void => {
        const next = Math.min(7, Math.max(0, current + delta));
        if (onOctave) {
            onOctave(next);
        } else {
            setOwnOctave(next);
        }
    };

    const noteOn = useCallback((pitch: Midi): void => {
        if (heldRef.current.has(pitch)) {
            return;
        }
        const next = new Set(heldRef.current);
        next.add(pitch);
        heldRef.current = next;
        setHeld(next);
        if (onNoteOn) {
            onNoteOn(pitch, velocity);
        } else if (instrument) {
            // 引擎自己按音高去重（先 steal 旧的再起新的），这里不用防抖。
            previewNoteOn(instrument, pitch, velocity);
        }
    }, [onNoteOn, instrument, velocity]);

    const noteOff = useCallback((pitch: Midi): void => {
        if (!heldRef.current.has(pitch)) {
            return;
        }
        const next = new Set(heldRef.current);
        next.delete(pitch);
        heldRef.current = next;
        setHeld(next);
        onNoteOff?.(pitch);
        /*
         * 松键按 (乐器, 音高) 报回去，不存 Voice 句柄：采样还在下载时按下的
         * 那一下拿不到句柄，但它会在加载完之后补响 —— 按音高找才关得掉它。
         */
        if (!onNoteOn && instrument) {
            previewNoteOff(instrument, pitch);
        }
    }, [onNoteOff, onNoteOn, instrument]);

    /*
     * 组件被拆掉时不能留一个还在响的音：面板关了、形态切走了，声音得跟着走。
     * 传 true 是立刻掐掉而不是走 release —— 这时候已经没有界面能解释它了。
     */
    useEffect(() => () => previewAllOff(true), []);

    /* ---- 电脑键盘 ---- */

    useEffect(() => {
        if (!typing) {
            return undefined;
        }
        const busy = (): boolean => {
            const el = document.activeElement;
            if (!(el instanceof HTMLElement)) {
                return false;
            }
            const tag = el.tagName;
            return el.isContentEditable ||
                tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
        };

        const down = (e: KeyboardEvent): void => {
            if (e.metaKey || e.ctrlKey || e.altKey || busy()) {
                return;
            }
            if (e.shiftKey && (e.code === 'ArrowUp' || e.code === 'ArrowDown')) {
                e.preventDefault();
                shiftOctave(e.code === 'ArrowUp' ? 1 : -1);
                return;
            }
            const step = KEY_MAP[e.code];
            if (step === undefined) {
                return;
            }
            // 长按会一直发 keydown，第二个开始是"重复"，不该再起一个音。
            if (e.repeat) {
                return;
            }
            e.preventDefault();
            noteOn(baseRef.current + step);
        };

        const up = (e: KeyboardEvent): void => {
            const step = KEY_MAP[e.code];
            if (step !== undefined) {
                noteOff(baseRef.current + step);
            }
        };

        /*
         * 切走的时候把按住的全松掉。不然 Alt+Tab 出去再回来，那个音会一直响
         * 到天荒地老 —— 浏览器不会补发 keyup。
         */
        const blur = (): void => {
            for (const p of heldRef.current) {
                onNoteOff?.(p);
            }
            heldRef.current = new Set();
            setHeld(heldRef.current);
            previewAllOff();
        };

        window.addEventListener('keydown', down);
        window.addEventListener('keyup', up);
        window.addEventListener('blur', blur);
        return () => {
            window.removeEventListener('keydown', down);
            window.removeEventListener('keyup', up);
            window.removeEventListener('blur', blur);
        };
        // shiftOctave 每次渲染都是新的函数，进不了依赖表；它只读 current，
        // 而 current 在表里，所以捕获到的永远是这一轮的那个。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [typing, noteOn, noteOff, onNoteOff, current]);

    /* ---- 画键 ---- */

    const count = (octaves * 12) + 1;
    const whites: Midi[] = [];
    const blacks: {pitch: Midi; before: number}[] = [];
    for (let i = 0; i < count; i++) {
        const pitch = base + i;
        if (isBlack(pitch)) {
            blacks.push({pitch, before: whites.length});
        } else {
            whites.push(pitch);
        }
    }
    const unit = 100 / whites.length;

    const keyClass = (pitch: Midi, black: boolean): string => {
        const cls = [black ? 's2-kb-key is-black' : 's2-kb-key'];
        if (held.has(pitch)) {
            cls.push('is-held');
        }
        if (keySig && inScale(pitch, keySig)) {
            cls.push('is-in-scale');
        }
        return cls.join(' ');
    };

    const bind = (pitch: Midi): React.HTMLAttributes<HTMLDivElement> => ({
        onPointerDown: e => {
            // 捕获指针：手指/鼠标滑出这个键，松开的事件仍然回到这里，
            // 不捕获的话滑出去松手就是一个永远不停的音。
            (e.currentTarget as Element).setPointerCapture(e.pointerId);
            noteOn(pitch);
        },
        onPointerUp: e => {
            const el = e.currentTarget as Element;
            if (el.hasPointerCapture?.(e.pointerId)) {
                el.releasePointerCapture(e.pointerId);
            }
            noteOff(pitch);
        },
        onPointerCancel: () => noteOff(pitch)
    });

    return (
        <div className="s2 s2-kb">
            <div className="s2-kb-head">
                <span className="s2-kb-caption">{t('八度')}</span>
                <div className="s2-kb-oct">
                    <Btn
                        icon="chevron"
                        size="sm"
                        className="s2-kb-down"
                        title={t('降八度（Shift + ↓）')}
                        disabled={current <= 0}
                        onClick={() => shiftOctave(-1)}
                    />
                    {/* 显示的是最低那个 C 在第几八度，也就是键盘最左边那个键。 */}
                    <span className="s2-kb-oct-value">{`C${current}`}</span>
                    <Btn
                        icon="chevron"
                        size="sm"
                        className="s2-kb-up"
                        title={t('升八度（Shift + ↑）')}
                        disabled={current >= 7}
                        onClick={() => shiftOctave(1)}
                    />
                </div>
            </div>

            <div className="s2-kb-keys">
                <div className="s2-kb-whites">
                    {whites.map(pitch => (
                        <div
                            key={pitch}
                            className={keyClass(pitch, false)}
                            style={{width: `${unit}%`}}
                            {...bind(pitch)}
                        >
                            {pitch % 12 === 0 ? (
                                <span className="s2-kb-name">{noteName(pitch, keySig)}</span>
                            ) : null}
                        </div>
                    ))}
                </div>
                {blacks.map(b => (
                    <div
                        key={b.pitch}
                        className={keyClass(b.pitch, true)}
                        style={{left: `${b.before * unit}%`, width: `${unit * 0.62}%`}}
                        {...bind(b.pitch)}
                    />
                ))}
            </div>

            {bare ? null : (
                <>
            <Hint>{t('也可使用电脑键盘演奏：按住按键持续发声，同时按多个键可同时发声。')}</Hint>
            <Hint>
                <div className="s2-kb-map">
                    {KEY_HELP.map(row => (
                        <div key={row.label} className="s2-kb-map-line">
                            <span className="s2-kb-map-label">{t(row.label)}</span>
                            <span className="s2-kb-map-keys">{row.keys}</span>
                        </div>
                    ))}
                </div>
            </Hint>
                </>
            )}
        </div>
    );
};

export default Keyboard;
