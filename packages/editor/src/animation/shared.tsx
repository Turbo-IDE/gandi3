import React, {useState} from 'react';
import {LuArrowLeftRight, LuArrowRightToLine, LuRepeat, LuRepeat1} from 'react-icons/lu';
import {t, tm} from '@/i18n';
import type {Clip, Frame, Graph, LoopMode, Machine, Param, ParamType, State, TrackProp} from './model';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type Any = any;

/** 动画页各处共用的小件：名字、表、输入框。 */

export const LOOPS: Array<{value: LoopMode; label: React.ReactNode; title: string}> = [
    {value: 'loop', label: <LuRepeat size={14} />, title: tm('循环')},
    {value: 'pingpong', label: <LuArrowLeftRight size={14} />, title: tm('来回')},
    {value: 'once', label: <LuRepeat1 size={14} />, title: tm('播一次')},
    {value: 'hold', label: <LuArrowRightToLine size={14} />, title: tm('播一次，停在最后一帧')}
];
export const LOOP_NAME: Record<LoopMode, string> = {loop: tm('循环'), pingpong: tm('来回'), once: tm('播一次'), hold: tm('停在最后一帧')};

/** 物理角色交给动画机的读数（physics 扩展 extension.js 的 animationState，键上线后只加不改）。 */
export const PHYSICS_KEYS: Array<{key: string; label: string; type: ParamType}> = [
    {key: 'grounded', label: tm('在地面上'), type: 'bool'},
    {key: 'moving', label: tm('在走'), type: 'bool'},
    {key: 'reversing', label: tm('逆着走'), type: 'bool'},
    {key: 'vx', label: tm('x 速度'), type: 'number'},
    {key: 'vy', label: tm('y 速度'), type: 'number'},
    {key: 'faceX', label: tm('朝向 x'), type: 'number'},
    {key: 'faceY', label: tm('朝向 y'), type: 'number'},
    {key: 'facing', label: tm('朝向'), type: 'number'},
    {key: 'face4', label: tm('四方向朝向'), type: 'number'},
    {key: 'inWater', label: tm('在水里'), type: 'bool'},
    {key: 'climbing', label: tm('在爬梯'), type: 'bool'},
    {key: 'wallSliding', label: tm('在滑墙'), type: 'bool'},
    {key: 'ceiling', label: tm('头碰到东西'), type: 'bool'}
];

/** 按角色位移算的读数（VM manager.js 的 _fallback；不装物理也有）。 */
export const MOTION_KEYS: Array<{key: string; label: string; type: ParamType}> = [
    {key: 'vx', label: tm('x 速度'), type: 'number'},
    {key: 'vy', label: tm('y 速度'), type: 'number'},
    {key: 'speed', label: tm('移动速度'), type: 'number'},
    {key: 'moving', label: tm('在走'), type: 'bool'},
    {key: 'faceX', label: tm('移动方向 x'), type: 'number'},
    {key: 'faceY', label: tm('移动方向 y'), type: 'number'}
];

/** 属性轨道的种类（VM machine.js 的 TRACK_PROPS）：名字、单位、拖动范围、原样值。 */
export const TRACKS: Array<{prop: TrackProp; label: string; unit: string; min: number; max: number; base: number}> = [
    {prop: 'offsetX', label: tm('偏移 x'), unit: '', min: -100, max: 100, base: 0},
    {prop: 'offsetY', label: tm('偏移 y'), unit: '', min: -100, max: 100, base: 0},
    {prop: 'rotation', label: tm('旋转'), unit: '°', min: -180, max: 180, base: 0},
    {prop: 'scaleX', label: tm('缩放 x'), unit: '%', min: 0, max: 200, base: 100},
    {prop: 'scaleY', label: tm('缩放 y'), unit: '%', min: 0, max: 200, base: 100},
    {prop: 'ghost', label: tm('虚像'), unit: '', min: 0, max: 100, base: 0},
    {prop: 'brightness', label: tm('亮度'), unit: '', min: -100, max: 100, base: 0},
    {prop: 'color', label: tm('颜色'), unit: '', min: 0, max: 200, base: 0},
    {prop: 'fisheye', label: tm('鱼眼'), unit: '', min: -100, max: 100, base: 0},
    {prop: 'whirl', label: tm('漩涡'), unit: '', min: -360, max: 360, base: 0},
    {prop: 'pixelate', label: tm('像素化'), unit: '', min: 0, max: 100, base: 0},
    {prop: 'mosaic', label: tm('马赛克'), unit: '', min: 0, max: 100, base: 0},
    {prop: 'visible', label: tm('显示'), unit: '', min: 0, max: 1, base: 1}
];
export const trackInfo = (prop: TrackProp): (typeof TRACKS)[number] => TRACKS.find(x => x.prop === prop) ?? TRACKS[0];

export const sourceName = (p: Param): string => {
    if (p.source.kind === 'physics') {
        return t('物理');
    }
    if (p.source.kind === 'var') {
        return t('变量');
    }
    if (p.source.kind === 'motion') {
        return t('位移');
    }
    return t('积木');
};

/** 片段在某个外观组里的帧（同 VM detect.js 的 framesFor）。 */
export const framesOf = (clip: Clip | undefined, variant: string, variants: string[]): {frames: Frame[]; fallback: string | null} => {
    if (!clip) {
        return {frames: [], fallback: null};
    }
    if (clip.frames[variant]?.length) {
        return {frames: clip.frames[variant], fallback: null};
    }
    for (const v of variants.length ? variants : ['']) {
        if (clip.frames[v]?.length) {
            return {frames: clip.frames[v], fallback: v};
        }
    }
    if (clip.frames['']?.length) {
        return {frames: clip.frames[''], fallback: null};
    }
    return {frames: [], fallback: null};
};

export const shortName = (full: string): string => full.split('//').pop() ?? full;

export const uniqueName = (base: string, used: string[]): string => {
    if (!used.includes(base)) {
        return base;
    }
    for (let i = 2; ; i++) {
        if (!used.includes(`${base}${i}`)) {
            return `${base}${i}`;
        }
    }
};

export const defaultValues = (m: Machine): Record<string, number | boolean> =>
    Object.fromEntries(m.params.map(p => [p.id, p.type === 'number' ? 0 : p.source.kind === 'physics' && p.source.key === 'grounded']));

/* ---------------- 图：动画机、动画层、子动画机 ---------------- */

/** 正在编辑的是哪一张图：哪一层（'base' 是第一层），以及子动画机一路进去的状态 id。 */
export interface GraphRef {
    layer: string;
    path: string[];
}

export const rootOf = (m: Machine, layer: string): Graph | null =>
    layer === 'base' ? m : (m.layers ?? []).find(l => l.id === layer) ?? null;

/** 按路径往里找子动画机的那张图；路径断了返回 null。 */
export const graphAt = (m: Machine, ref: GraphRef): Graph | null => {
    let g = rootOf(m, ref.layer);
    for (const id of ref.path) {
        const s = g?.states.find(x => x.id === id);
        if (!s || s.kind !== 'machine' || !s.sub) {
            return null;
        }
        g = s.sub;
    }
    return g;
};

/** 改一张图（按路径），返回新的动画机。 */
export const withGraph = (m: Machine, ref: GraphRef, fn: (g: Graph) => Graph): Machine => {
    const patchPath = (g: Graph, path: string[]): Graph => {
        if (path.length === 0) {
            return fn(g);
        }
        const [head, ...rest] = path;
        return {...g, states: g.states.map(s => (s.id === head && s.sub ? {...s, sub: patchPath(s.sub, rest)} : s))};
    };
    if (ref.layer === 'base') {
        return {...m, ...patchPath(m, ref.path)} as Machine;
    }
    return {...m, layers: (m.layers ?? []).map(l => (l.id === ref.layer ? {...l, ...patchPath(l, ref.path)} : l))};
};

/** 一个状态播的片段（给缩略图用：混合空间取第一个点的）。 */
export const clipOfState = (s: State): string => {
    if ((s.kind === 'blend1d' || s.kind === 'blend2d') && s.blend?.points?.length) {
        return s.blend.points[0].clip;
    }
    if (s.kind === 'machine' && s.sub) {
        const e = s.sub.states.find(x => x.id === s.sub?.entry) ?? s.sub.states[0];
        return e ? clipOfState(e) : '';
    }
    return s.clip;
};

/** 改名用的输入框：失焦或回车提交，Esc 放弃。 */
export const NameField: React.FC<{value: string; onCommit: (v: string) => void; disabled?: boolean}> = ({value, onCommit, disabled}) => {
    const [text, setText] = useState<string | null>(null);
    return (
        <input className="anim-input" value={text ?? value} disabled={disabled}
            onChange={e => setText(e.target.value)}
            onBlur={() => {
                if (text !== null && text.trim() && text.trim() !== value) {
                    onCommit(text.trim());
                }
                setText(null);
            }}
            onKeyDown={e => {
                if (e.key === 'Enter') {
                    (e.target as HTMLInputElement).blur();
                } else if (e.key === 'Escape') {
                    setText(null);
                    (e.target as HTMLInputElement).blur();
                }
            }} />
    );
};
