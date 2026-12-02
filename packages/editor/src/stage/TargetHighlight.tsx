import React, {useEffect, useState} from 'react';
import {engine, targetById} from '@/vm/engine';
import {onHighlightTarget} from './highlightEvents';
import './target-highlight.css';

/** 框在舞台上停多久（毫秒）：够眼睛找过去，又不至于挡着看角色本身。 */
const SHOW_MS = 1000;

interface Box {
    /** 每次点选换一个，同一个角色连点两下也从头再闪一遍。 */
    key: number;
    left: number;
    top: number;
    width: number;
    height: number;
    still: boolean;
}

/** 关了动效（系统「减少动态效果」或主题的动效倍数近 0）时框不淡入淡出，原样出现再消失。 */
const motionOff = (): boolean => {
    try {
        if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
            return true;
        }
    } catch {
        // 没有 matchMedia 就当动效开着。
    }
    const m = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--g-motion'));
    return Number.isFinite(m) && m < 0.1;
};

/**
 * 角色在舞台上的外框，按舞台的百分比算。
 *
 * 用百分比而不是像素：舞台叠加层跟着 `.stage-stack` 缩放（窗口、浮窗、全屏），框只在
 * 点的那一刻量一次，之后舞台怎么变它都还贴着。坐标换算和 StagePanel 的 dropAt 一样：
 * 舞台中心是原点、y 向上。
 */
const boxOf = (targetId: string): Omit<Box, 'key' | 'still'> | null => {
    const target = targetById(targetId);
    const runtime = engine.vm.runtime;
    const renderer = engine.vm.renderer;
    if (!target || target.isStage || !renderer || typeof target.drawableID !== 'number') {
        return null;
    }
    // 多场景：只有正在舞台上演的那个场景里的角色看得见，别的场景的角色没有地方可指。
    if (runtime.scenes && !runtime.scenes.isForeground(target)) {
        return null;
    }
    let b: {left: number; right: number; top: number; bottom: number} | null = null;
    try {
        b = renderer.getBounds(target.drawableID);
    } catch {
        // 皮肤还没加载好（刚加的角色）时渲染器量不出来，不闪就是了。
        return null;
    }
    const [w, h]: [number, number] = renderer.getNativeSize?.() ?? [engine.stageWidth, engine.stageHeight];
    if (!b || !w || !h) {
        return null;
    }
    // 跑出舞台的部分裁掉：框画到舞台外面会盖住别的面板。
    const left = Math.max(0, (b.left + (w / 2)) / w);
    const right = Math.min(1, (b.right + (w / 2)) / w);
    const top = Math.max(0, ((h / 2) - b.top) / h);
    const bottom = Math.min(1, ((h / 2) - b.bottom) / h);
    if (right <= left || bottom <= top) {
        return null;
    }
    return {left: left * 100, top: top * 100, width: (right - left) * 100, height: (bottom - top) * 100};
};

/**
 * 角色栏点选角色时，舞台上它的位置闪一下框（原版 Scratch 的 target highlight）。
 *
 * 只是一块 DOM 叠在画布上，不进渲染器：不多画一帧，作品跑着也不影响帧率。
 */
const TargetHighlight = (): React.ReactElement | null => {
    const [box, setBox] = useState<Box | null>(null);

    useEffect(() => {
        let timer = 0;
        let seq = 0;
        const off = onHighlightTarget(targetId => {
            const at = boxOf(targetId);
            window.clearTimeout(timer);
            if (!at) {
                setBox(null);
                return;
            }
            seq += 1;
            setBox({...at, key: seq, still: motionOff()});
            timer = window.setTimeout(() => setBox(null), SHOW_MS);
        });
        return () => {
            off();
            window.clearTimeout(timer);
        };
    }, []);

    if (!box) {
        return null;
    }
    return (
        <div
            key={box.key}
            className={`stage-target-highlight${box.still ? ' is-still' : ''}`}
            style={{
                left: `${box.left}%`,
                top: `${box.top}%`,
                width: `${box.width}%`,
                height: `${box.height}%`
            }}
        />
    );
};

export default TargetHighlight;
