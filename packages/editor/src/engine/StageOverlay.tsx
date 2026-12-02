import React, {useEffect, useMemo, useReducer, useState} from 'react';
import {engine} from '@/vm/engine';
import {useTargets} from '@/vm/useTargets';
import {costumeKey} from '@/vm/tree';
import {makeGizmo} from './gizmo';
import * as reg from './registry';
import * as objects from './objects';
import {stats} from './stats';
import {localOnStage} from './stageMath';
import {isPlainView, viewKey, viewOfDrawable, type View} from '@/stage/viewProjection';
import type {StageLayerContext} from './types';
import {modeOf, showWhileRunning, useLayerModes} from './OverlayBar';
import './engine.css';

/**
 * 舞台上的叠加层：碰撞体轮廓、光照半径、挂点十字这些辅助线。
 *
 * 一个扩展一层。每层画不画、画给谁由舞台控制条上的「舞台辅助线」决定（见 OverlayBar）：
 * 关 / 选中（正在编辑的角色和它的克隆体）/ 全部；没设过的按层自己报的 `defaultOn`。
 * 按下绿旗默认全部不画 —— 作者要看的是作品；勾了「运行时也显示」就接着画，调碰撞要的就是这个。
 *
 * 画在一个 <svg> 上，坐标是舞台坐标：原点在中心，x 向右，**y 向下**（就是屏幕的方向，
 * 舞台的 y 取个负号）。层的 draw 按这个约定画，文字才不会倒过来。`scale` 是舞台面板
 * 告诉我们的显示缩放，手柄大小按它反向补偿。每个 target 带一个 `place(lx, ly)`：
 * 物体本地坐标 → 舞台坐标（y 向上），和运行时同一个公式，含 rotationStyle。
 *
 * 要改东西去装配编辑器；舞台上只看，不拖。
 */

const useRunning = (): boolean => {
    const [running, setRunning] = useState(false);
    useEffect(() => {
        const rt = engine.vm?.runtime;
        if (!rt) {
            return undefined;
        }
        const on = (): void => setRunning(true);
        const off = (): void => setRunning(false);
        rt.on('PROJECT_RUN_START', on);
        rt.on('PROJECT_RUN_STOP', off);
        return () => {
            rt.off('PROJECT_RUN_START', on);
            rt.off('PROJECT_RUN_STOP', off);
        };
    }, []);
    return running;
};

type Target = Record<string, unknown>;
// 渲染器的私有字段（投影矩阵、drawable 表），没有类型
type Renderer = any; // eslint-disable-line @typescript-eslint/no-explicit-any

const nativeOf = (rt: {renderer?: Renderer; stageWidth?: unknown; stageHeight?: unknown}): number[] =>
    rt.renderer?.getNativeSize?.() ?? [Number(rt.stageWidth) || 480, Number(rt.stageHeight) || 360];

/**
 * 叠加层的 viewBox 是舞台的原生尺寸、原点在中心、y 向下；层按舞台坐标画（y 取负）。
 * 这张仿射把「层画的坐标」对到「相机之后画面上的位置」（同样用 viewBox 单位），
 * 套在这一组角色画的东西外面。没开相机时就是单位阵。
 */
const svgMatrixOf = (view: View, native: number[]): number[] => {
    const [w, h] = native;
    // 层的 (gx, gy) = 舞台 (x, -y)；画面 u、v 是 0..1，viewBox 坐标 = u·w − w/2、v·h − h/2
    return [w * view.a, h * view.d, -w * view.b, -h * view.e, w * view.c - w / 2, h * view.f - h / 2];
};

const originalOf = (t: Target): Target => (t.isOriginal === false ? ((t.sprite as {clones?: Target[]})?.clones?.[0] ?? t) : t);
const hasStore = (t: Target): boolean => Boolean((originalOf(t).extensionStorage as Record<string, unknown> | undefined)?.[objects.STORE_KEY]);

/**
 * 舞台上有引擎数据的角色此刻的位置签名。targetsUpdate 一秒来二十次，多半什么都没动
 * （别的角色在动、或只是有人喊了一声）；签名没变就不重画。
 */
const motionKey = (rt: {targets: Target[]; renderer?: Renderer}): string => {
    const renderer = rt.renderer;
    const native = nativeOf(rt);
    // 相机扩展挪、缩、转视野时角色坐标一个不变，变的是投影矩阵：签名里要带上它
    let key = `${native.join('x')}@${viewKey(viewOfDrawable(renderer, null, native))};`;
    for (const t of rt.targets) {
        if (t.isStage || t.visible === false || !hasStore(t)) {
            continue;
        }
        // size2d 也要算进来：角色被非等比拉伸时挂件的位置跟着变，只看 size 会画在旧地方
        const two = Array.isArray(t.size2d) ? t.size2d.join(',') : '';
        const fixed = renderer?._allDrawables?.[t.drawableID as number]?.customizedProjection;
        key += `${t.id}|${t.x}|${t.y}|${t.direction}|${t.size}|${two}|${t.currentCostume}|${t.rotationStyle}` +
            `${fixed ? `|${viewKey(viewOfDrawable(renderer, {customizedProjection: fixed}, native))}` : ''};`;
    }
    return key;
};

/**
 * 什么时候重画：有引擎数据的角色动了、物体上的挂件改了（改的那个角色得在台上）。
 * 不用每帧转 —— 之前一直 requestAnimationFrame 重算全部叠加层，编辑器闲着也在烧 CPU。
 * 一帧里来多次也只重画一次。
 */
const useRedrawOn = (active: boolean): number => {
    const [tick, bump] = useReducer((n: number) => n + 1, 0);
    useEffect(() => {
        if (!active) {
            return undefined;
        }
        const rt = engine.vm?.runtime as {targets: Target[]; on: (ev: string, fn: () => void) => void; off: (ev: string, fn: () => void) => void} | undefined;
        if (!rt) {
            return undefined;
        }
        let queued = 0;
        const poke = (): void => {
            if (queued) {
                return;
            }
            queued = window.requestAnimationFrame(() => {
                queued = 0;
                bump();
            });
        };
        let last = motionKey(rt);
        const onTargets = (): void => {
            const now = motionKey(rt);
            if (now === last) {
                return;
            }
            last = now;
            poke();
        };
        const onStage = (spriteId: string): boolean => rt.targets.some(t => (originalOf(t).id as string) === spriteId);
        /*
         * 每一帧对一次签名。`targetsUpdate` 只有 vm 发、runtime 上从来没有，以前接在 runtime
         * 上等于没接：角色动了、缩了，叠加层还停在上一次画的地方。而且它只为本体发，克隆体
         * 动了也不发。AFTER_EXECUTE 每帧都有（停着的时候帧循环也在转），签名没变就不重画。
         */
        rt.on('AFTER_EXECUTE', onTargets);
        const off = objects.onChange(c => (
            c.kind === 'change' ? onStage(c.addr.spriteId) : c.kind !== 'select'
        ), () => {
            // 数据变了签名不变，下一次 targetsUpdate 才不会被当成没动
            last = motionKey(rt);
            poke();
        });
        poke();
        return () => {
            rt.off('AFTER_EXECUTE', onTargets);
            off();
            if (queued) {
                window.cancelAnimationFrame(queued);
            }
        };
    }, [active]);
    return tick;
};

const costumeOf = (t: Target): string => {
    const c = (t.sprite as {costumes: Array<{name: string; folder?: string}>})?.costumes?.[t.currentCostume as number];
    // 引擎数据按造型全名记，造型在文件夹里时短名取不到这一张自己的那一层
    return c ? costumeKey(c) : '';
};

export const StageOverlay: React.FC<{scale: number}> = ({scale}) => {
    const engineVer = reg.useEngine();
    const running = useRunning();
    const {editingTargetId} = useTargets();
    // 注册表没变就是同一组层：draw 的 useMemo 才能只跟着 tick 走
    const layerVer = useLayerModes();
    const layers = useMemo(() => reg.listStageLayers().filter(l => modeOf(l) !== 'off'), [engineVer, layerVer]);
    const live = layers.length > 0 && (!running || showWhileRunning());
    const tick = useRedrawOn(live);

    const drawn = useMemo(() => {
        if (!live) {
            return null;
        }
        const rt = engine.vm?.runtime;
        if (!rt) {
            return null;
        }
        stats.overlayDraws++;
        const renderer = rt.renderer;
        const native = nativeOf(rt);
        const visible = (rt.targets as Target[]).filter(t => !t.isStage && t.visible !== false);
        const targets: StageLayerContext['targets'] = visible
            .map(t => ({
                targetId: t.id as string,
                object: objects.objectOfTarget(t),
                costume: costumeOf(t),
                x: t.x as number,
                y: t.y as number,
                direction: t.direction as number,
                size: t.size as number,
                rotationStyle: String(t.rotationStyle ?? 'all around'),
                // 克隆体跟着本体算：选中一个角色，它复制出来的那些也是「它」
                selected: originalOf(t).id === editingTargetId,
                place: (lx, ly) => localOnStage(t as {x: number; y: number; direction: number; size: number; rotationStyle: string}, {x: lx, y: ly})
            }));
        /*
         * 按「渲染器画它用哪张投影」分组：相机扩展（G 相机）挪的是 `_projection`，固定在屏幕上的
         * 角色另有 `customizedProjection`。每组单独画、外面套一张矩阵，辅助线才跟着画面走。
         * 没开相机时只有一组、矩阵是单位阵，和以前一样一次画完。
         */
        const groups = new Map<string, {view: View; targets: StageLayerContext['targets'][number][]}>();
        visible.forEach((t, i) => {
            const view = viewOfDrawable(renderer, renderer?._allDrawables?.[t.drawableID as number], native);
            const key = viewKey(view);
            let group = groups.get(key);
            if (!group) {
                group = {view, targets: []};
                groups.set(key, group);
            }
            group.targets.push(targets[i]);
        });
        let out = '';
        for (const {view, targets: inGroup} of groups.values()) {
            const plain = isPlainView(view, native);
            const m = svgMatrixOf(view, native);
            // 线是 non-scaling-stroke，套了相机的矩阵也不会变粗，所以缩放仍按舞台面板给的那个
            const {g, done} = makeGizmo(scale);
            for (const layer of layers) {
                // 「只在选中时」的层：只画选中的那个角色
                const shown = modeOf(layer) === 'selected' ? inGroup.filter(t => t.selected) : inGroup;
                if (shown.length === 0) {
                    continue;
                }
                try {
                    layer.draw(g, {targets: shown});
                } catch (err) {
                    console.error('[engine] 舞台叠加层出错', layer.id, err);
                }
            }
            const svg = done().svg;
            if (!svg) {
                continue;
            }
            out += plain ? svg : `<g transform="matrix(${m.map(v => +v.toFixed(6)).join(' ')})">${svg}</g>`;
        }
        return {svg: out, native};
        // tick 驱动重算
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [live, layers, scale, editingTargetId, tick]);

    if (!live || !drawn) {
        return null;
    }
    // viewBox 跟舞台的原生尺寸走：宽屏舞台（640×360 等）的辅助线不再被裁在中间 480 那一块里
    const [w, h] = drawn.native;
    return (
        <svg className="eng-stage-overlay" viewBox={`${-w / 2} ${-h / 2} ${w} ${h}`} preserveAspectRatio="xMidYMid meet" aria-hidden="true">
            <g dangerouslySetInnerHTML={{__html: drawn.svg}} />
        </svg>
    );
};

export default StageOverlay;
