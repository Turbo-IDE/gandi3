import React, {useEffect, useRef, useState} from 'react';
import type {Api} from './api';
import {type Any, type Effect, type Layer, iconEffect} from './model';

/**
 * 小图：效果的缩略图、层的小图标、卡片上悬停时真的放起来的预览。全是粒子引擎现画的。
 *
 * 缩略图是异步的（引擎排着队一张张画）。按内容记在这里，同一张不画第二遍；卡片反复开合、列表重排都不闪。
 */

const cache = new Map<string, string>();
const pending = new Map<string, Promise<string | null>>();

const load = (key: string, make: () => Promise<string | null>): Promise<string | null> => {
    const hit = cache.get(key);
    if (hit) {
        return Promise.resolve(hit);
    }
    let job = pending.get(key);
    if (!job) {
        job = make().then(url => {
            pending.delete(key);
            if (url) {
                cache.set(key, url);
                if (cache.size > 300) {
                    cache.delete(cache.keys().next().value as string);
                }
            }
            return url;
        });
        pending.set(key, job);
    }
    return job;
};

/** delay：内容连着变的时候（拖颜色）等它停一下再画，旧图先留着。 */
const useImage = (key: string, make: () => Promise<string | null>, delay = 0): string | null => {
    const [url, setUrl] = useState<string | null>(() => cache.get(key) ?? null);
    useEffect(() => {
        let alive = true;
        const hit = cache.get(key);
        if (hit) {
            setUrl(hit);
            return undefined;
        }
        const go = (): void => void load(key, make).then(u => {
            if (alive && u) {
                setUrl(u);
            }
        });
        const timer = delay > 0 ? setTimeout(go, delay) : null;
        if (!timer) {
            go();
        }
        return () => {
            alive = false;
            if (timer) {
                clearTimeout(timer);
            }
        };
        // make 每次渲染都是新函数，认 key 就够了
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key]);
    return url;
};

/** 整个效果某一刻的样子。内容变了（rev）才重画。 */
export const EffectThumb: React.FC<{api: Api; effect: Effect; size?: number; signature?: string}> = ({api, effect, size = 144, signature}) => {
    const url = useImage(`e:${effect.id}:${signature ?? effect.rev}:${size}`, () => api.thumbnail(effect, size));
    return url ? <img src={url} alt="" draggable={false} /> : null;
};

/** 这一层的一颗粒子，放大了画：样子加上颜色。 */
export const LayerIcon: React.FC<{api: Api; layer: Partial<Layer>; size?: number}> = ({api, layer, size = 52}) => {
    const key = `i:${iconEffect(layer).id}:${size}`;
    const url = useImage(key, () => api.layerIcon(layer, size), 160);
    return <span className="ped-thumb">{url ? <img src={url} alt="" draggable={false} /> : null}</span>;
};

/** 任意一个临时效果的缩略图（卡片上演示用）。key 是它的身份。 */
export const DemoThumb: React.FC<{api: Api; id: string; make: () => Effect; size?: number}> = ({api, id, make, size = 144}) => {
    const url = useImage(`d:${id}:${size}`, () => api.thumbnail(make(), size));
    return url ? <img src={url} alt="" draggable={false} /> : null;
};

/** 鼠标停在哪张卡上，就在那张卡里真的放这个效果。 */
export const Live: React.FC<{controller: Any; api?: Api; effect: Effect}> = ({controller, effect}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const canvas = ref.current;
        if (!canvas || !controller?.createPreview) {
            return undefined;
        }
        let p: Any;
        try {
            p = controller.createPreview(canvas);
            const w = canvas.clientWidth || 72, h = canvas.clientHeight || 72;
            p.resize(w, h, Math.min(2, window.devicePixelRatio || 1));
            p.setBackdrop('dark');
            p.setEffect(effect, {restart: true});
            const first = effect.layers.find(l => l.id === effect.main) ?? effect.layers[0];
            const reach = Math.max(40, ...effect.layers.map(l => Math.max(
                Math.abs(Number(l.x) || 0) + Number((l.shape as Any)?.type && (l.shape as Any).type !== 'point' ? (l.shape as Any).width ?? 0 : 0) / 2,
                Math.abs(Number(l.y) || 0) + Math.abs((l.speed as number[])?.[1] ?? 0) * Math.min((l.life as number[])?.[1] ?? 1, 1.5) * 0.8,
                (l.size as number[])?.[1] ?? 0)));
            p.view(Math.min(2, Math.min(w, h) / (Math.min(reach, 170) * 2.2)), Number(first?.x) || 0, Number(first?.y) || 0);
        } catch {
            return undefined;
        }
        let raf = 0;
        const loop = (now: number): void => {
            raf = requestAnimationFrame(loop);
            p.frame(now);
        };
        raf = requestAnimationFrame(loop);
        return () => {
            cancelAnimationFrame(raf);
            p.dispose();
        };
    }, [controller, effect]);
    return <canvas ref={ref} aria-hidden="true" />;
};
