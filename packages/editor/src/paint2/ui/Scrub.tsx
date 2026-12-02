import React from 'react';

/**
 * 一颗把标签、进度和数字揉进同一个胶囊里的数值控件。
 *
 * 原来位图选项行是「原生 range 滑杆 + 独立数字框」：滑杆是浏览器默认长相（只设
 * 了 accent-color），又胖又跟周围的控件不是一套；数字框还跟自己的滑杆离着老远，
 * 看不出是同一个值。这里按 Blender / Figma 那套做：一个胶囊，左边是名字、右边是
 * 数字，底下一条比槽亮一档的中性进度说明现在在量程的哪儿 —— 它只是个刻度，不值
 * 一个颜色。
 *
 * 三种操作，各有各的用场：
 *
 * - **横着拖**（整个胶囊都能拖）：大概调一下。按住 Shift 是精调，按住 Alt 十倍。
 * - **点数字**（或者双击胶囊）：要一个准数时直接打字，回车 / 失焦落，Esc 撤销。
 * - 拖的时候捕获指针，手甩出胶囊外面也照样跟着，触摸屏上顺带把页面的滚动/缩放
 *   压住（touch-action: none）。
 */

const clampTo = (n: number, min: number, max: number): number => Math.max(min, Math.min(max, n));

export const Scrub: React.FC<{
    label: string;
    value: number;
    min: number;
    max: number;
    onChange: (value: number) => void;
    suffix?: string;
    /** 拖一像素改多少（线性时）。 */
    scale?: number;
    /**
     * 按对数走。
     *
     * 笔尖大小是 1..400：线性的话前一半全是没人用的粗笔，而 1 到 10 之间根本停不
     * 住。对数下拖动是按比例缩放，两头都好调。
     */
    log?: boolean;
    title?: string;
}> = ({label, value, min, max, onChange, suffix, scale = 0.5, log = false, title}) => {
    const [text, setText] = React.useState<string | null>(null);
    const [scrubbing, setScrubbing] = React.useState(false);
    const drag = React.useRef<{from: number; base: number; moved: boolean; onValue: boolean} | null>(null);
    const input = React.useRef<HTMLInputElement>(null);

    /* 进度条的占比：对数量程下按对数画，不然 1..400 的笔尖一路到 200 都还贴着左边。 */
    const fraction = log
        ? Math.log(Math.max(1, value) / Math.max(1, min)) / Math.log(Math.max(2, max) / Math.max(1, min))
        : (value - min) / Math.max(1, max - min);

    const commit = (raw: string): void => {
        setText(null);
        const parsed = Number(raw);
        if (Number.isFinite(parsed)) {
            onChange(clampTo(parsed, min, max));
        }
    };

    const startTyping = (): void => {
        setText(String(Math.round(value)));
        // 值要等这一帧渲染出 input 才能选中。
        window.setTimeout(() => {
            input.current?.focus();
            input.current?.select();
        }, 0);
    };

    const typing = text !== null;

    return (
        <div
            className={`p2-scrub${scrubbing ? ' is-scrub' : ''}${typing ? ' is-typing' : ''}`}
            title={title}
            onPointerDown={e => {
                if (typing) {
                    return;
                }
                e.preventDefault();
                drag.current = {
                    from: e.clientX,
                    base: value,
                    moved: false,
                    onValue: (e.target as HTMLElement).classList.contains('p2-scrub-value')
                };
                (e.currentTarget as Element).setPointerCapture?.(e.pointerId);
            }}
            onPointerMove={e => {
                const d = drag.current;
                if (!d) {
                    return;
                }
                const dx = e.clientX - d.from;
                if (!d.moved && Math.abs(dx) < 3) {
                    return;
                }
                if (!d.moved) {
                    d.moved = true;
                    setScrubbing(true);
                }
                const speed = e.shiftKey ? 0.15 : e.altKey ? 4 : 1;
                const next = log
                    // 对数量程按比例走：拖同样远，大数改得多、小数改得少。
                    ? d.base * Math.exp(dx * 0.012 * speed)
                    : d.base + (dx * scale * speed);
                onChange(clampTo(Math.round(next), min, max));
            }}
            onPointerUp={e => {
                const d = drag.current;
                drag.current = null;
                (e.currentTarget as Element).releasePointerCapture?.(e.pointerId);
                if (!d) {
                    return;
                }
                if (d.moved) {
                    setScrubbing(false);
                } else if (d.onValue) {
                    // 没拖动、又点在数字上 = 要打字。
                    startTyping();
                }
            }}
            onDoubleClick={() => {
                if (!typing) {
                    startTyping();
                }
            }}
        >
            <div className="p2-scrub-fill" style={{width: `${clampTo(fraction, 0, 1) * 100}%`}} />
            <span className="p2-scrub-label">{label}</span>
            {typing ? (
                <input
                    ref={input}
                    className="p2-scrub-input"
                    type="text"
                    inputMode="decimal"
                    value={text ?? ''}
                    onChange={e => setText(e.target.value)}
                    onBlur={e => commit(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === 'Enter') {
                            commit((e.target as HTMLInputElement).value);
                        } else if (e.key === 'Escape') {
                            setText(null);
                        }
                        // 画布的快捷键（[ ] X D 之类）不该在打字时触发。
                        e.stopPropagation();
                    }}
                />
            ) : (
                <span className="p2-scrub-value">
                    {Math.round(value)}{suffix ?? ''}
                </span>
            )}
        </div>
    );
};

export default Scrub;
