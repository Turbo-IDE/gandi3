import {Fill, Stroke} from '../model/doc';
import {GraphicStyle} from '../model/commands';

/**
 * 图形样式库:把一整套外观(填充/描边/效果/透明度/混合)存成命名样式,一键套到别的
 * 图形上。存 localStorage,跨造型、跨刷新都在。
 *
 * 图片填充带的是 ImageBitmap,没法 JSON 序列化,存的时候丢掉 —— 样式管的是颜色和
 * 效果,不是某张具体的图。
 */

export interface NamedStyle extends GraphicStyle {
    name: string;
}

const KEY = 'paint2.styles';

const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach(fn => fn());

const serialisableFill = (f: Fill): boolean => f.kind !== 'image';
const cleanStrokes = (strokes: Stroke[]): Stroke[] =>
    strokes.filter(s => serialisableFill(s.fill));

export const styles = (): NamedStyle[] => {
    try {
        const raw = window.localStorage.getItem(KEY);
        if (raw) {
            const parsed = JSON.parse(raw);
            if (Array.isArray(parsed)) {
                return parsed;
            }
        }
    } catch {
        // 坏数据当没有。
    }
    return [];
};

const store = (list: NamedStyle[]): void => {
    try {
        window.localStorage.setItem(KEY, JSON.stringify(list));
    } catch {
        // 存不下就这次能用、不持久。
    }
    notify();
};

export const addStyle = (name: string, style: GraphicStyle): void => {
    const clean: NamedStyle = {
        name,
        fills: style.fills.filter(serialisableFill),
        strokes: cleanStrokes(style.strokes),
        effects: style.effects,
        opacity: style.opacity,
        blend: style.blend
    };
    store([...styles().filter(s => s.name !== name), clean]);
};

export const removeStyle = (name: string): void => {
    store(styles().filter(s => s.name !== name));
};

export const onStylesChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};
