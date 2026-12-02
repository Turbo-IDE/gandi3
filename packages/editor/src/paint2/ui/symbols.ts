import {Fill, SceneNode} from '../model/doc';

/**
 * 元件库:把一组图形存成命名「元件」,以后往任意造型里盖章复用。
 *
 * 存 localStorage,跨造型、跨刷新都在。位图和图片填充带的是 ImageBitmap,没法 JSON
 * 序列化,存的时候丢掉 —— v1 的元件只收矢量(路径/文字/组)。存回 Scratch 造型时
 * 一切都会拍平,所以这里不做「改元件同步所有实例」的活链接,就是个可复用素材库。
 */

export interface NamedSymbol {
    name: string;
    nodes: SceneNode[];
}

const KEY = 'paint2.symbols';

const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach(fn => fn());

const cleanFills = (fills: Fill[]): Fill[] => fills.filter(f => f.kind !== 'image');

/** 把一个节点变成能 JSON 存的版本;位图节点返回 null(整个丢掉)。 */
const sanitize = (node: SceneNode): SceneNode | null => {
    if (node.kind === 'raster') {
        return null;
    }
    if (node.kind === 'group') {
        const children = node.children.map(sanitize).filter((n): n is SceneNode => n !== null);
        return children.length > 0 ? {...node, children} : null;
    }
    if (node.kind === 'path' || node.kind === 'text') {
        return {...node, fills: cleanFills(node.fills), strokes: node.strokes.filter(s => s.fill.kind !== 'image')};
    }
    return node;
};

export const symbols = (): NamedSymbol[] => {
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

const store = (list: NamedSymbol[]): void => {
    try {
        window.localStorage.setItem(KEY, JSON.stringify(list));
    } catch {
        // 存不下就这次能用、不持久。
    }
    notify();
};

/** 存一个元件;传进来的是选中的节点,里面的位图会被丢掉。返回能不能存下。 */
export const addSymbol = (name: string, nodes: SceneNode[]): boolean => {
    const clean = nodes.map(sanitize).filter((n): n is SceneNode => n !== null);
    if (clean.length === 0) {
        return false;
    }
    store([...symbols().filter(s => s.name !== name), {name, nodes: clean}]);
    return true;
};

export const removeSymbol = (name: string): void => {
    store(symbols().filter(s => s.name !== name));
};

export const onSymbolsChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};
