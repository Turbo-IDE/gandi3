import React, {useCallback, useEffect, useRef} from 'react';
import {Doc} from '../model/doc';
import {Rect} from '../model/geom';
import {Viewport} from '../render/viewport';

/**
 * 画布两边的标尺。
 *
 * 报的是舞台坐标，不是文档坐标：造型自己那套坐标的原点跟着 SVG 的 viewBox 走，
 * 换一张造型就换一个地方，对人没有意义。舞台坐标的零点是旋转中心 —— 角色摆到舞
 * 台正中时它落在舞台的 (0,0) —— 所以标尺上读到的 120 就是积木里写 `x 设为 120`
 * 的那个 120，这才是用户唯一关心的那套数。位图造型要再除以 bitmapResolution，
 * 因为造型坐标和舞台坐标正好差这个倍数。
 *
 * 画在自己的两张 canvas 上，而不是塞进主画布：主画布那层是「烤」出来缓存的（见
 * Canvas.tsx 的 baked），文档没变就整张贴回去，标尺却要跟着指针每次移动都重画。
 * 混在一起等于每帧都作废那层缓存。
 *
 * 而且整条更新链都不经过 React：view 变了走 useEffect 重画一次，指针移动只在
 * rAF 里重画标尺自己。指针一动就 setState 的话，一次划动会带来几十次整个造型
 * 编辑器的重渲染。
 */

/** 标尺有多厚，CSS 像素。画布靠这个数往里让位（见 paint2.css 的 has-rulers）。 */
export const RULER = 18;

/**
 * 刻度间距：一个随缩放变的「整数」。
 *
 * 1、2、5、10、20、50…… 这样跳，并且要求相邻两条大刻度在屏幕上至少隔开
 * MIN_LABEL_PX —— 标签挨在一起就糊成一片，而缩到很远时也不会去画上万条线。
 */
const MIN_LABEL_PX = 68;

const niceStep = (least: number): number => {
    const power = Math.pow(10, Math.floor(Math.log10(Math.max(least, 1e-9))));
    for (const n of [1, 2, 5]) {
        if (power * n >= least) {
            return power * n;
        }
    }
    return power * 10;
};

/** 刻度值写成字：整数不带小数点，放得很大时才给两位。 */
const label = (value: number, step: number): string => {
    if (step >= 1) {
        return String(Math.round(value));
    }
    const digits = Math.min(3, Math.max(1, Math.ceil(-Math.log10(step))));
    return value.toFixed(digits).replace(/\.?0+$/, '');
};

interface RulerLook {
    ink: string;
    faint: string;
    mark: string;
    band: string;
}

export interface RulersProps {
    doc: Doc;
    view: Viewport;
    /** 选中的东西的包围盒（文档坐标），没选中给 null。 */
    selection: Rect | null;
    on: boolean;
}

const Rulers: React.FC<RulersProps> = ({doc, view, selection, on}) => {
    const holder = useRef<HTMLDivElement>(null);
    const across = useRef<HTMLCanvasElement>(null);
    const down = useRef<HTMLCanvasElement>(null);
    /** 指针在画布里的位置，CSS 像素；null＝不在画布上。 */
    const pointer = useRef<{x: number; y: number} | null>(null);
    const frame = useRef(0);

    /* 每一帧要用到的东西。回调只装一次，所以不能从闭包里拿。 */
    const latest = useRef({doc, view, selection});
    latest.current = {doc, view, selection};

    const paint = useCallback(() => {
        const box = holder.current?.getBoundingClientRect();
        const h = across.current;
        const v = down.current;
        if (!box || !h || !v || box.width < 1 || box.height < 1) {
            return;
        }
        const {doc: now, view: at, selection: picked} = latest.current;
        /*
         * 颜色从 CSS 拿，不在 JS 里写死。
         *
         * 标尺贴在应用的面板上（不是画布上），所以它该跟应用主题走；主题是一套
         * CSS 变量，让 CSS 去解析再读回来，就不用在这儿重新实现一遍主题。
         */
        const css = getComputedStyle(h);
        const look: RulerLook = {
            ink: css.color,
            faint: css.getPropertyValue('--p2-ruler-faint').trim() || css.color,
            mark: css.getPropertyValue('--p2-ruler-mark').trim() || '#ff3ea5',
            band: css.getPropertyValue('--p2-ruler-band').trim() || 'rgba(64,128,255,0.22)'
        };

        const ratio = window.devicePixelRatio || 1;
        const wide = Math.max(1, box.width - RULER);
        const tall = Math.max(1, box.height - RULER);
        const fit = (el: HTMLCanvasElement, w: number, t: number): CanvasRenderingContext2D | null => {
            const pw = Math.round(w * ratio);
            const ph = Math.round(t * ratio);
            if (el.width !== pw || el.height !== ph) {
                el.width = pw;
                el.height = ph;
            }
            const ctx = el.getContext('2d');
            if (ctx) {
                ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
                ctx.clearRect(0, 0, w, t);
            }
            return ctx;
        };

        const zoom = Math.abs(at.matrix.a) || 1;
        const res = now.bitmapResolution ?? 1;
        // 一个舞台单位在屏幕上有多少像素。
        const perUnit = zoom * res;
        const step = niceStep(MIN_LABEL_PX / perUnit);
        // 小刻度：大刻度五等分，密到看不清就不画 —— 那正是「刻度糊成一片」的来源。
        const minor = step / 5;
        const minorPx = minor * perUnit;

        /** 屏幕坐标（画布局部，已经减掉标尺厚度）↔ 舞台单位。 */
        const originX = (now.rotationCentre.x * at.matrix.a) + at.matrix.e;
        const originY = (now.rotationCentre.y * at.matrix.d) + at.matrix.f;

        const one = (
            ctx: CanvasRenderingContext2D, length: number, thick: number,
            origin: number, horizontal: boolean
        ): void => {
            // 横标尺向右为正，竖标尺按 Scratch 舞台坐标系向上为正（#672）
            const toScreen = (u: number): number => (horizontal ? origin + (u * perUnit) : origin - (u * perUnit));
            const toUnit = (px: number): number => (horizontal ? (px - origin) / perUnit : (origin - px) / perUnit);

            /*
             * 选中对象在标尺上的那一段。
             *
             * 画在刻度底下：它是背景信息（「我选的东西占了这一段」），压在刻度上
             * 会把读数盖掉，而读数才是标尺的本职。
             */
            if (picked) {
                const a = horizontal
                    ? (picked.x * at.matrix.a) + at.matrix.e
                    : (picked.y * at.matrix.d) + at.matrix.f;
                const b = horizontal
                    ? ((picked.x + picked.width) * at.matrix.a) + at.matrix.e
                    : ((picked.y + picked.height) * at.matrix.d) + at.matrix.f;
                ctx.fillStyle = look.band;
                if (horizontal) {
                    ctx.fillRect(Math.min(a, b), 0, Math.max(1, Math.abs(b - a)), thick);
                } else {
                    ctx.fillRect(0, Math.min(a, b), thick, Math.max(1, Math.abs(b - a)));
                }
            }

            const loUnit = Math.min(toUnit(0), toUnit(length));
            const hiUnit = Math.max(toUnit(0), toUnit(length));
            const first = Math.floor(loUnit / minor) * minor;
            const last = hiUnit + minor;

            ctx.lineWidth = 1;
            ctx.strokeStyle = look.faint;
            ctx.beginPath();
            if (minorPx >= 5) {
                for (let u = first; u <= last; u += minor) {
                    // 大刻度这一趟不画，下面另画（不然重叠成两像素粗）。
                    if (Math.abs(u % step) < minor * 0.25) {
                        continue;
                    }
                    const at1 = Math.round(toScreen(u)) + 0.5;
                    if (horizontal) {
                        ctx.moveTo(at1, thick - 4);
                        ctx.lineTo(at1, thick);
                    } else {
                        ctx.moveTo(thick - 4, at1);
                        ctx.lineTo(thick, at1);
                    }
                }
            }
            ctx.stroke();

            ctx.strokeStyle = look.ink;
            ctx.fillStyle = look.ink;
            ctx.font = '9px system-ui, -apple-system, sans-serif';
            ctx.textBaseline = 'top';
            ctx.beginPath();
            const firstMajor = Math.floor(loUnit / step) * step;
            for (let u = firstMajor; u <= last; u += step) {
                const p = Math.round(toScreen(u)) + 0.5;
                if (horizontal) {
                    ctx.moveTo(p, thick - 8);
                    ctx.lineTo(p, thick);
                } else {
                    ctx.moveTo(thick - 8, p);
                    ctx.lineTo(thick, p);
                }
            }
            ctx.stroke();
            for (let u = firstMajor; u <= last; u += step) {
                const p = toScreen(u);
                const text = label(u, step);
                if (horizontal) {
                    ctx.textAlign = 'left';
                    ctx.fillText(text, Math.round(p) + 2, 1);
                } else {
                    /*
                     * 竖标尺的数字转 90°。
                     *
                     * 竖着一个字一个字码下来（有些编辑器那么做）在三位数以上就要占
                     * 掉三十多像素高，刻度一密就互相压住；转过来只占字宽。
                     */
                    ctx.save();
                    ctx.translate(1, Math.round(p) + 2);
                    ctx.rotate(Math.PI / 2);
                    ctx.textAlign = 'left';
                    /*
                     * 转过之后基线要用 bottom，不是 top。
                     *
                     * 旋转 90° 之后，局部的 +y 指向屏幕的 -x：还按 top 画，整行字就从
                     * 起点往屏幕左边长出去，正好全落在标尺外面（看到的是一条只有刻度
                     * 没有数字的尺子）。改成 bottom，字身才往 +x 这一侧铺。
                     */
                    ctx.textBaseline = 'bottom';
                    ctx.fillText(text, 0, 0);
                    ctx.restore();
                    ctx.textBaseline = 'top';
                }
            }

            /*
             * 指针指示线。
             *
             * 标尺没有它就只是一把没在量东西的尺子 —— 人真正要的是「我现在这一点
             * 是多少」，而不是「屏幕左边那条线是多少」。
             */
            const here = pointer.current;
            if (here) {
                const p = Math.round(horizontal ? here.x : here.y) + 0.5;
                ctx.strokeStyle = look.mark;
                ctx.beginPath();
                if (horizontal) {
                    ctx.moveTo(p, 0);
                    ctx.lineTo(p, thick);
                } else {
                    ctx.moveTo(0, p);
                    ctx.lineTo(thick, p);
                }
                ctx.stroke();
            }
        };

        const hc = fit(h, wide, RULER);
        const vc = fit(v, RULER, tall);
        /*
         * 两条标尺各自的零点就是画布局部坐标里的零点。
         *
         * 横标尺贴着画布左缘起（CSS 里 left 正好是 RULER），所以它的局部 x 和画布的
         * 局部 x 是同一套数，视口矩阵算出来的屏幕坐标可以直接用，不用再补偏移 ——
         * 这正是为了省掉「标尺和画布差了 18 像素」这类对不齐的老问题。
         */
        if (hc) {
            one(hc, wide, RULER, originX, true);
        }
        if (vc) {
            one(vc, tall, RULER, originY, false);
        }
    }, []);

    /** 下一帧重画一次，一帧内来几次都只画一次。 */
    const invalidate = useCallback(() => {
        if (frame.current) {
            return;
        }
        frame.current = requestAnimationFrame(() => {
            frame.current = 0;
            paint();
        });
    }, [paint]);

    useEffect(() => {
        if (!on) {
            return;
        }
        invalidate();
    }, [on, doc, view, selection, invalidate]);

    useEffect(() => () => {
        if (frame.current) {
            cancelAnimationFrame(frame.current);
        }
    }, []);

    /*
     * 指针位置直接从 DOM 听，不走 React。
     *
     * 听在整块画布区域（自己的父节点）上而不是 Canvas 里：标尺自己是
     * pointer-events:none 的，而画布上还压着工具栏、图层卡片这些浮层，从父节点听
     * 一次就全覆盖了，也不用去改 Canvas 的事件签名。
     */
    useEffect(() => {
        const stage = holder.current?.parentElement;
        if (!stage || !on) {
            return;
        }
        const move = (e: PointerEvent): void => {
            const box = holder.current?.getBoundingClientRect();
            if (!box) {
                return;
            }
            pointer.current = {
                x: e.clientX - box.left - RULER,
                y: e.clientY - box.top - RULER
            };
            invalidate();
        };
        const leave = (): void => {
            pointer.current = null;
            invalidate();
        };
        stage.addEventListener('pointermove', move);
        stage.addEventListener('pointerleave', leave);
        return () => {
            stage.removeEventListener('pointermove', move);
            stage.removeEventListener('pointerleave', leave);
        };
    }, [on, invalidate]);

    useEffect(() => {
        const el = holder.current;
        if (!el || !on) {
            return;
        }
        const observer = new ResizeObserver(() => invalidate());
        observer.observe(el);
        return () => observer.disconnect();
    }, [on, invalidate]);

    if (!on) {
        return null;
    }

    return (
        <div className="p2-rulers" ref={holder} aria-hidden="true">
            {/* 左上角那一小块，把两条标尺的接缝补上。 */}
            <div className="p2-ruler-corner" />
            <canvas className="p2-ruler p2-ruler-h" ref={across} />
            <canvas className="p2-ruler p2-ruler-v" ref={down} />
        </div>
    );
};

export default Rulers;
