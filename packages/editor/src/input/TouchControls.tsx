/**
 * 触屏控件：作品输入配置里的 `touch`（虚拟按钮、摇杆），画在舞台上，按下去报给 VM（`input.setTouch`）。
 *
 * 只在当前设备是触屏时出现：手机、平板一打开就是；桌面上手指一碰舞台也切过去；接上键盘或手柄、
 * 按一下就自动收起（VM 发 GANDI_INPUT_DEVICE）。积木「隐藏触屏控件」也能收起。
 *
 * 位置按舞台坐标记（舞台多大都按比例摆）：`anchor` 是贴着哪个角（tl / tr / bl / br），`x` / `y` 是控件中心
 * 离那个角多远，向右、向下为正。浮动摇杆（`floating`）在它那一块区域里哪里按下就从哪里出现。
 */
import React, {useEffect, useRef, useState} from 'react';
import {engine} from '@/vm/engine';
import {inputRuntime, useInputRevision, type TouchControl} from './model';
import './stage-input.css';

interface Placed extends TouchControl {
    anchor?: string;
    x?: number;
    y?: number;
    size?: number;
    floating?: boolean;
}

const stageSize = (): {w: number; h: number} => {
    const rt = engine.vm.runtime as unknown as {stageWidth?: number; stageHeight?: number};
    return {w: rt.stageWidth || 480, h: rt.stageHeight || 360};
};

/** 控件中心在舞台上的位置（0..1）。 */
const centerOf = (c: Placed): {cx: number; cy: number; d: number; dh: number} => {
    const {w, h} = stageSize();
    const a = c.anchor || 'bl';
    const x = Number(c.x) || 0;
    const y = Number(c.y) || 0;
    const px = a.includes('r') ? w + x : x;
    const py = a.includes('t') ? y : h + y;
    const size = Number(c.size) || 72;
    return {cx: px / w, cy: py / h, d: size / w, dh: size / h};
};

const coarse = (): boolean => typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches;

const TouchControls: React.FC = () => {
    useInputRevision();
    const rt = inputRuntime();
    const layer = useRef<HTMLDivElement>(null);

    // 手机 / 平板：一开始就算触屏。桌面：手指一碰舞台就切过去
    useEffect(() => {
        if (coarse()) inputRuntime()?.setInitialDevice('touch');
        const stage = layer.current?.parentElement;
        if (!stage) return undefined;
        const onDown = (e: PointerEvent): void => {
            if (e.pointerType === 'touch') inputRuntime()?.noteTouch();
        };
        stage.addEventListener('pointerdown', onDown, true);
        return () => stage.removeEventListener('pointerdown', onDown, true);
    }, []);

    // 键位设置页开着（suspended）时收起来，不然露在遮罩下面
    const show = Boolean(rt && rt.active && rt.touchVisible && !rt.suspended && rt.device === 'touch' && rt.config.touch.length);
    return (
        <div ref={layer} className="gtc" aria-hidden={!show}>
            {show && rt ? (rt.config.touch as Placed[]).map(c => (
                c.kind === 'stick' ? <Stick key={c.id} c={c} /> : <Pad key={c.id} c={c} />
            )) : null}
        </div>
    );
};

const Pad: React.FC<{c: Placed}> = ({c}) => {
    const [down, setDown] = useState(false);
    const {cx, cy, d, dh} = centerOf(c);
    const press = (on: boolean): void => {
        setDown(on);
        inputRuntime()?.setTouch(c.id, on ? 1 : 0);
    };
    useEffect(() => () => inputRuntime()?.setTouch(c.id, 0), [c.id]);
    return (
        <button
            type="button"
            className={`gtc-btn${down ? ' is-down' : ''}`}
            style={{left: `${(cx - d / 2) * 100}%`, top: `${(cy - dh / 2) * 100}%`, width: `${d * 100}%`, height: `${dh * 100}%`}}
            onPointerDown={e => {
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                press(true);
            }}
            onPointerUp={() => press(false)}
            onPointerCancel={() => press(false)}
            onLostPointerCapture={() => press(false)}
            onContextMenu={e => e.preventDefault()}
        ><span>{c.label}</span></button>
    );
};

const Stick: React.FC<{c: Placed}> = ({c}) => {
    const {cx, cy, d, dh} = centerOf(c);
    const zone = useRef<HTMLDivElement>(null);
    // 摇杆底座的中心（区域里的比例）和手柄偏了多少（-1..1）
    const [base, setBase] = useState<{x: number; y: number} | null>(null);
    const [knob, setKnob] = useState({x: 0, y: 0});
    const pointer = useRef<number | null>(null);
    useEffect(() => () => inputRuntime()?.setTouch(c.id, {x: 0, y: 0}), [c.id]);

    // 浮动摇杆的区域是控件附近一大块（贴着它那个角），固定的就是控件本身
    const zw = c.floating ? Math.min(0.5, d * 2.6) : d;
    const zh = c.floating ? Math.min(0.7, dh * 2.6) : dh;
    const left = c.floating ? ((c.anchor || 'bl').includes('r') ? 1 - zw : 0) : cx - d / 2;
    const top = c.floating ? ((c.anchor || 'bl').includes('t') ? 0 : 1 - zh) : cy - dh / 2;
    const home = {x: (cx - left) / zw, y: (cy - top) / zh};
    const shown = base ?? home;

    const move = (e: React.PointerEvent, b: {x: number; y: number}): void => {
        const r = zone.current!.getBoundingClientRect();
        const radius = (d / zw) * r.width / 2;
        const dx = (e.clientX - r.left - b.x * r.width) / radius;
        const dy = (e.clientY - r.top - b.y * r.height) / radius;
        const m = Math.hypot(dx, dy);
        const k = m > 1 ? 1 / m : 1;
        setKnob({x: dx * k, y: dy * k});
        inputRuntime()?.setTouch(c.id, {x: dx * k, y: -dy * k});
    };
    const end = (): void => {
        pointer.current = null;
        setBase(null);
        setKnob({x: 0, y: 0});
        inputRuntime()?.setTouch(c.id, {x: 0, y: 0});
    };

    return (
        <div
            ref={zone}
            className={`gtc-zone${c.floating ? ' is-floating' : ''}`}
            style={{left: `${left * 100}%`, top: `${top * 100}%`, width: `${zw * 100}%`, height: `${zh * 100}%`}}
            onPointerDown={e => {
                if (pointer.current !== null) return;
                e.preventDefault();
                e.currentTarget.setPointerCapture(e.pointerId);
                pointer.current = e.pointerId;
                const r = e.currentTarget.getBoundingClientRect();
                const b = c.floating ? {x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height} : home;
                setBase(b);
                move(e, b);
            }}
            onPointerMove={e => {
                if (pointer.current === e.pointerId) move(e, shown);
            }}
            onPointerUp={e => {
                if (pointer.current === e.pointerId) end();
            }}
            onPointerCancel={end}
            onContextMenu={e => e.preventDefault()}
        >
            <div
                className={`gtc-base${base ? ' is-active' : ''}`}
                style={{left: `${shown.x * 100}%`, top: `${shown.y * 100}%`, width: `${(d / zw) * 100}%`, height: `${(dh / zh) * 100}%`}}
            >
                <div className="gtc-knob" style={{transform: `translate(${knob.x * 64}%, ${knob.y * 64}%)`}} />
            </div>
        </div>
    );
};

export default TouchControls;
