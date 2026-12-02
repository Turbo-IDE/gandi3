import {Fill, SceneNode, newId} from '../model/doc';
import {IDENTITY} from '../model/geom';
import {t} from '@/i18n';

/**
 * 组件库：把一组图形（或者一整张造型）存下来，往任意造型里复用。
 *
 * 存 localStorage，所以是**全局**的：跨造型、跨角色、跨作品、跨刷新都在，这正是
 * 「素材复用」要的 —— 画好一个齿轮，下一个作品里还能拿出来盖。存回 Scratch 造型时
 * 一切都会拍平，所以这里不做「改组件同步所有实例」的活链接，就是个素材库。
 *
 * 位图存的是 dataURI 而不是解出来的图：ImageBitmap / HTMLImageElement 没法 JSON
 * 序列化，早先的版本因此把位图整个丢掉 —— 结果位图造型存下来是空的。现在存 URI，
 * 用的时候再 hydrate 回来。图片**填充**仍然丢掉：那种填充没有留下源 URI 的地方。
 */

export interface Component {
    name: string;
    nodes: SceneNode[];
}

// 键沿用 paint2.symbols：改名只是界面上的事，已经存过的东西不该因此不见。
const KEY = 'paint2.symbols';

const listeners = new Set<() => void>();
const notify = (): void => listeners.forEach(fn => fn());

const cleanFills = (fills: Fill[]): Fill[] => fills.filter(f => f.kind !== 'image');

/** 把一个节点变成能 JSON 存的版本；存不下的返回 null。 */
const sanitize = (node: SceneNode): SceneNode | null => {
    if (node.kind === 'raster') {
        // 解出来的位图不能序列化，来源 URI 能 —— 没有来源的（比如画布上现改的像素）
        // 就没辙了。
        return node.source?.dataURI
            ? {...node, image: undefined} as unknown as SceneNode
            : null;
    }
    if (node.kind === 'group') {
        const children = node.children.map(sanitize).filter((n): n is SceneNode => n !== null);
        return children.length > 0 ? {...node, children} : null;
    }
    if (node.kind === 'path' || node.kind === 'text') {
        return {
            ...node,
            fills: cleanFills(node.fills),
            strokes: node.strokes.filter(s => s.fill.kind !== 'image')
        };
    }
    return node;
};

export const components = (): Component[] => {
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

const store = (list: Component[]): void => {
    try {
        window.localStorage.setItem(KEY, JSON.stringify(list));
    } catch {
        // 存不下就这次能用、不持久。
    }
    notify();
};

/** 同名的顶掉旧的，所以名字得先让开。 */
const freeName = (wanted: string): string => {
    const taken = new Set(components().map(c => c.name));
    if (!taken.has(wanted)) {
        return wanted;
    }
    for (let n = 2; ; n++) {
        if (!taken.has(`${wanted} ${n}`)) {
            return `${wanted} ${n}`;
        }
    }
};

/** 存一个组件。返回存下来的名字，什么都存不下就是 null。 */
export const addComponent = (name: string, nodes: SceneNode[]): string | null => {
    const clean = nodes.map(sanitize).filter((n): n is SceneNode => n !== null);
    if (clean.length === 0) {
        return null;
    }
    const free = freeName(name);
    store([...components(), {name: free, nodes: clean}]);
    return free;
};

const loadImage = (src: string): Promise<HTMLImageElement> =>
    new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error(t('无法读取图片')));
        image.src = src;
    });

/** 直接把一张图存成组件；位图造型走这条，尺寸得先把图读出来才知道。 */
export const addImageComponent = async (
    name: string, dataURI: string
): Promise<string | null> => {
    const image = await loadImage(dataURI);
    return addComponent(name, [{
        kind: 'raster',
        id: newId(),
        transform: IDENTITY,
        image,
        width: image.naturalWidth,
        height: image.naturalHeight,
        source: {dataURI}
    }]);
};

export const removeComponent = (name: string): void => {
    store(components().filter(c => c.name !== name));
};

export const renameComponent = (name: string, next: string): void => {
    if (!next || next === name) {
        return;
    }
    const free = freeName(next);
    store(components().map(c => (c.name === name ? {...c, name: free} : c)));
};

/**
 * 把存下来的节点变回能画的节点：位图节点的 image 重新解出来。
 *
 * 存的时候只留了 dataURI，渲染要的是解码好的图，所以用之前得先过这一道。解不出来的
 * 直接丢掉 —— 一个画不出来的节点留在文档里只会变成看不见又选得中的东西。
 */
export const hydrate = async (nodes: SceneNode[]): Promise<SceneNode[]> => {
    const one = async (node: SceneNode): Promise<SceneNode | null> => {
        if (node.kind === 'raster') {
            const uri = node.source?.dataURI;
            if (!uri) {
                return null;
            }
            try {
                return {...node, image: await loadImage(uri)};
            } catch {
                return null;
            }
        }
        if (node.kind === 'group') {
            const children = (await Promise.all(node.children.map(one)))
                .filter((n): n is SceneNode => n !== null);
            return children.length > 0 ? {...node, children} : null;
        }
        return node;
    };
    return (await Promise.all(nodes.map(one))).filter((n): n is SceneNode => n !== null);
};

export const onComponentsChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/*
 * 别的标签页改了组件库，这边也要跟上 —— 「全局共享」要是只在本页成立，在另一个
 * 标签页里存的组件得刷新才看得见，那就不像一个库。
 */
window.addEventListener('storage', e => {
    if (e.key === KEY) {
        notify();
    }
});
