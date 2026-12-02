import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {t, tm} from '@/i18n';

/**
 * 方向转盘：一个能拖的圆盘，外加三颗「旋转方式」按钮。
 *
 * 值得单开一个文件，是因为它和信息栏那排数字框是两种完全不同的输入：数字框是
 * 「打字 / 左右拖」，转盘是「按住转」。两边唯一的共同点是都往 VM 写同一个
 * `direction`。
 */

/** VM 认的三种旋转方式（见 scratch-vm 的 RenderedTarget.ROTATION_STYLE_*）。 */
export const ROTATION_ALL_AROUND = 'all around';
export const ROTATION_LEFT_RIGHT = 'left-right';
export const ROTATION_NONE = 'don\'t rotate';

/**
 * 把任意角度收进 VM 存的那个区间。
 *
 * 照抄 scratch-vm `MathUtil.wrapClamp(n, -179, 180)`：不照抄的话，转盘上显示的
 * 数和 VM 回声回来的数会差一圈，松手时画面要跳一下。
 *
 * @param n 任意角度
 * @returns (-179, 180] 之间的等价角度
 */
export const wrapDirection = (n: number): number =>
    n - (Math.floor((n + 179) / 360) * 360);

/** 转盘上一格：按住 Shift 吸附到 15°，正好是钟面那些刻度。 */
const SNAP_DEG = 15;

const R = 47;
const HANDLE_R = 9.5;
const CENTER = 62;
const SIZE = CENTER * 2;

/**
 * 从 0°（正上方）到当前角度的扇形弧面路径。
 *
 * 与积木方向盘（FieldAngle）一致：正角度顺时针扫，负角度逆时针扫。
 */
const gaugePath = (deg: number): string => {
    const d = wrapDirection(deg);
    if (d === 0) {
        return '';
    }
    const rad = (d - 90) * Math.PI / 180;
    const x = CENTER + (Math.cos(rad) * R);
    const y = CENTER + (Math.sin(rad) * R);
    const sweep = d > 0 ? 1 : 0;
    return `M ${CENTER} ${CENTER} L ${CENTER} ${CENTER - R} A ${R} ${R} 0 0 ${sweep} ${x} ${y} Z`;
};

const STYLES: {id: string; label: string; icon: React.ReactNode}[] = [
    {
        id: ROTATION_ALL_AROUND,
        label: tm('任意旋转'),
        icon: (
            <>
                <path
                    d="M14 9.5a5 5 0 1 1-5-5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                />
                <path
                    d="M8.5 2 12.5 4.5 8.5 7z"
                    fill="currentColor"
                />
            </>
        )
    },
    {
        id: ROTATION_LEFT_RIGHT,
        label: tm('左右翻转'),
        icon: (
            <path
                // 照原版：中间一条竖线，两边两个对着的三角，一实一空。
                d="M9 2.5v13M7 5.5v7L2.5 9zM11 5.5v7L15.5 9z"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.4"
                strokeLinecap="round"
                strokeLinejoin="round"
            />
        )
    },
    {
        id: ROTATION_NONE,
        label: tm('不旋转'),
        icon: (
            <>
                <path
                    d="M14 9.5a5 5 0 1 1-5-5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                />
                <path
                    d="M8.5 2 12.5 4.5 8.5 7z"
                    fill="currentColor"
                />
                <path
                    d="M3 15 15 3"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                />
            </>
        )
    }
];

interface Props {
    /** 挂在哪个元素下面（信息栏里的「方向」那一格）。 */
    anchor: DOMRect;
    /** 方向字段容器：点在里面（例如在方向输入框里改光标）不算点到别处。 */
    anchorEl?: HTMLElement | null;
    /** VM 此刻的方向。 */
    direction: number;
    /** VM 此刻的旋转方式。 */
    rotationStyle: string;
    /** 转的过程中每一步都调，好让舞台上的角色跟着转。 */
    onChange: (direction: number) => void;
    onStyle: (style: string) => void;
    onClose: () => void;
}

const DirectionDial: React.FC<Props> = ({anchor, anchorEl, direction, rotationStyle, onChange, onStyle, onClose}) => {
    const root = useRef<HTMLDivElement>(null);
    const gauge = useRef<SVGPathElement>(null);
    const needle = useRef<SVGGElement>(null);
    const readout = useRef<HTMLSpanElement>(null);
    /** 拖动中手上那个角度；null 表示没在拖，画面听 VM 的。 */
    const held = useRef<number | null>(null);
    /** 打开转盘那一刻的方向 —— Esc 回到这儿。 */
    const opened = useRef(direction);
    const [turning, setTurning] = useState(false);

    /**
     * 直接改 DOM，不走 React。
     *
     * 和监视器拖动同一个理由：pointermove 里 setState 要等调度器，实测每次都晚
     * 一帧，60 帧里帧帧差一拍就是「不跟手」。这里动的只是一个 transform 和一段
     * 文字，自己写最快。
     *
     * @param deg 要画出来的方向
     */
    const paint = (deg: number): void => {
        if (gauge.current) {
            gauge.current.setAttribute('d', gaugePath(deg));
        }
        if (needle.current) {
            needle.current.style.transform = `rotate(${deg - 90}deg)`;
        }
        if (readout.current) {
            readout.current.textContent = `${Math.round(deg)}°`;
        }
    };

    /*
     * 每次重渲染之后、这一帧画出来之前，把手上那个角度盖回去。
     *
     * VM 的回声一秒来二十多次（作品跑着的时候更密），渲染出来的针用的是回声里的
     * 角度；不盖回去，转起来就会被一次次打断。
     */
    useLayoutEffect(() => {
        if (held.current !== null) {
            paint(held.current);
        }
    });

    // 点别处关掉；Esc 回到打开时的角度。
    useEffect(() => {
        const onDown = (e: PointerEvent): void => {
            // 触屏上方向框同时开着数字小键盘（ui/numpad），按小键盘不算点到别处。
            if (!root.current?.contains(e.target as Node) &&
                !(anchorEl && anchorEl.contains(e.target as Node)) &&
                !(e.target instanceof Element && e.target.closest('.g-numpad'))) {
                onClose();
            }
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                e.stopPropagation();
                held.current = null;
                onChange(opened.current);
                onClose();
            }
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('keydown', onKey, true);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('keydown', onKey, true);
        };
    }, [anchorEl, onChange, onClose]);

    const startTurn = (e: React.PointerEvent): void => {
        if (e.button !== 0) {
            return;
        }
        const el = e.currentTarget as SVGSVGElement;
        e.preventDefault();
        const box = el.getBoundingClientRect();
        const cx = box.x + (box.width / 2);
        const cy = box.y + (box.height / 2);
        const angle = (ev: {clientX: number; clientY: number; shiftKey: boolean}): number => {
            // 屏幕上 0° 朝右、顺时针；Scratch 的 90° 朝右，所以差一个 90。
            const raw = (Math.atan2(ev.clientY - cy, ev.clientX - cx) * 180 / Math.PI) + 90;
            const snapped = ev.shiftKey ? Math.round(raw / SNAP_DEG) * SNAP_DEG : raw;
            return wrapDirection(Math.round(snapped));
        };

        el.setPointerCapture(e.pointerId);
        setTurning(true);
        const step = (ev: PointerEvent | React.PointerEvent): void => {
            const next = angle(ev);
            held.current = next;
            paint(next);
            onChange(next);
        };
        const stop = (): void => {
            el.removeEventListener('pointermove', move);
            el.removeEventListener('pointerup', up);
            el.removeEventListener('pointercancel', up);
            setTurning(false);
            // 交还给 React：VM 里那个数已经就是手上这个数了。
            held.current = null;
        };
        const move = (ev: PointerEvent): void => step(ev);
        const up = (): void => stop();
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
        // 按下那一下就该转过去，不必等手指挪动。
        step(e);
    };

    const shown = held.current === null ? direction : held.current;
    const width = 152;
    const height = 216;
    const left = Math.max(8, Math.min(anchor.x, window.innerWidth - width - 8));
    // 这一栏钉在面板底边，转盘通常开在上方；下面塞得下才往下开。
    const room = window.innerHeight - anchor.bottom;
    const place: React.CSSProperties = room > height + 12
        ? {left, top: anchor.bottom + 6}
        : {left, bottom: Math.max(8, window.innerHeight - anchor.y + 6)};

    return createPortal(
        <div ref={root} className="sx-dial" style={place} role="dialog" aria-label={t('方向')}>
            <svg
                className={`sx-dial-face${turning ? ' is-turning' : ''}`}
                width={SIZE}
                height={SIZE}
                viewBox={`0 0 ${SIZE} ${SIZE}`}
                onPointerDown={startTurn}
            >
                <circle className="sx-dial-ring" cx={CENTER} cy={CENTER} r={R} />
                <path ref={gauge} className="sx-dial-gauge" d={gaugePath(shown)} />
                {Array.from({length: 360 / SNAP_DEG}, (_, i) => i * SNAP_DEG).map(deg => {
                    const rad = (deg - 90) * Math.PI / 180;
                    const major = deg % 90 === 0;
                    const outer = R - 1;
                    const inner = outer - (major ? 6 : 3.5);
                    return (
                        <line
                            key={deg}
                            className={`sx-dial-tick${major ? '' : ' is-minor'}`}
                            x1={CENTER + (Math.cos(rad) * inner)}
                            y1={CENTER + (Math.sin(rad) * inner)}
                            x2={CENTER + (Math.cos(rad) * outer)}
                            y2={CENTER + (Math.sin(rad) * outer)}
                        />
                    );
                })}
                <line className="sx-dial-zero" x1={CENTER} y1={CENTER} x2={CENTER} y2={CENTER - R} />
                <g
                    ref={needle}
                    className="sx-dial-needle"
                    style={{transform: `rotate(${shown - 90}deg)`, transformOrigin: `${CENTER}px ${CENTER}px`}}
                >
                    <line className="sx-dial-hand" x1={CENTER} y1={CENTER} x2={CENTER + R} y2={CENTER} />
                    <g className="sx-dial-handle" transform={`translate(${CENTER + R}, ${CENTER})`}>
                        <circle className="sx-dial-handle-glow" cx="0" cy="0" r={HANDLE_R + 2.5} />
                        <circle className="sx-dial-handle-bg" cx="0" cy="0" r={HANDLE_R} />
                        <path
                            className="sx-dial-handle-arrow"
                            d="M-4.2-1.2H.4v-2.3L4.6 0 .4 3.5V1.2h-4.6z"
                        />
                    </g>
                </g>
                <circle className="sx-dial-hub" cx={CENTER} cy={CENTER} r="2.8" />
            </svg>
            <span ref={readout} className="sx-dial-readout">{`${Math.round(shown)}°`}</span>
            <div className="sx-dial-styles">
                {STYLES.map(s => (
                    <button
                        key={s.id}
                        type="button"
                        className={rotationStyle === s.id ? 'is-on' : ''}
                        title={t(s.label)}
                        aria-label={t(s.label)}
                        aria-pressed={rotationStyle === s.id}
                        onClick={() => onStyle(s.id)}
                    >
                        <svg width="18" height="18" viewBox="0 0 18 18">{s.icon}</svg>
                    </button>
                ))}
            </div>
        </div>,
        document.body
    );
};

export default DirectionDial;
