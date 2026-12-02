import {useEffect, useState} from 'react';
import * as m from './data';

/**
 * 卡片上的小图从哪来。
 *
 *  - 粒子效果：粒子扩展的静帧（`controller.thumbnail(id, size)`，它自己按 id 和版本缓存）。这里再记一层
 *    「上一次拿到的图」，换卡片时不闪。
 *  - 灯的预设、场景风格：光照扩展随包带的图（`model.presets[i].thumb` / `model.styles[i].thumb`）；
 *    没有就用颜色画一团渐变兜底（见 Picker.tsx / ScenePanel.tsx）。
 */

const SIZE = 144;
const cache = new Map<string, string>();
const waiting = new Map<string, Promise<string>>();

const load = (id: string): Promise<string> => {
    const c = m.particles();
    if (!id || typeof c?.thumbnail !== 'function') {
        return Promise.resolve('');
    }
    const hit = waiting.get(id);
    if (hit) {
        return hit;
    }
    const job = Promise.resolve()
        .then(() => c.thumbnail(id, SIZE))
        .then((url: unknown) => {
            const text = typeof url === 'string' ? url : '';
            if (text) {
                cache.set(id, text);
            }
            return text;
        }, () => '')
        .finally(() => waiting.delete(id));
    waiting.set(id, job);
    return job;
};

/** 一个效果的小图；还没画出来（或粒子扩展画不出来）时是空串。 */
export const useEffectThumb = (id: string): string => {
    const [url, setUrl] = useState<string>(() => cache.get(id) ?? '');
    useEffect(() => {
        let alive = true;
        setUrl(cache.get(id) ?? '');
        void load(id).then(next => {
            if (alive && next) {
                setUrl(next);
            }
        });
        return () => {
            alive = false;
        };
    }, [id]);
    return url;
};

/** 灯的预设没带图时的兜底：按它的颜色画一团光。 */
export const glowOf = (colour: string, spot: boolean): string => (spot ?
    `conic-gradient(from 60deg at 12% 50%, transparent 0deg, ${colour} 12deg, ${colour} 48deg, transparent 60deg), #0e1016` :
    `radial-gradient(circle at 50% 50%, ${colour} 0%, color-mix(in srgb, ${colour} 55%, transparent) 32%, transparent 70%), #0e1016`);
