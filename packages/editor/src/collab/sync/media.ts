/**
 * 造型编辑器 / 声音编辑器的实时协作（阶段 2，REQ-PNT-1~3/5、REQ-SND-1~2）。
 *
 * 编辑器打开一张造型（一首曲子）时登记一个"会话"：
 *  - 本地文档一变（不可变文档换了引用），拍平后和上一次对齐的版本比，只把改过的节点
 *    写进 `paint/<costumeId>`（`score/<soundId>`）。
 *  - 文档里别人改了这张，派生出一份新的不可变文档交回编辑器，编辑器照它重画。
 *
 * 画布 / 乐谱的"源"在协作文档里；落进 VM 的 SVG / WAV 由**正在编辑的那个人**生成并
 * 上传（评审 2.4），别人不重新渲染，只拿 md5 —— 这条走的是造型 / 声音记录的 md5ext
 * 同步（sync/engine），不在这里。
 */
import * as Y from 'yjs';
import {Flat, FlatRecord, diffFlat, fisOf, flattenPaint, flattenScore, PaintCodec, same, unflatten, unflattenScore} from '../model/media';
import {LOCAL} from './engine';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface MediaSession {
    /** 编辑器每次文档变了调它（节流由这里做）。 */
    push: (doc: Any) => void;
    /** 关掉编辑器 / 换了造型。 */
    close: () => void;
}

interface Spec {
    doc: Y.Doc;
    root: 'paint' | 'score';
    id: string;
    flatten: (doc: Any, prevFis: Record<string, string>) => {flat: Flat; meta: Any};
    build: (flat: Flat, meta: Any) => Promise<Any> | Any;
    /** 文档里有了别人的新版本：交给编辑器。 */
    onRemote: (doc: Any) => void;
    readOnly: () => boolean;
}

const table = (doc: Y.Doc, root: string, id: string): Y.Map<Any> => {
    const top = doc.getMap<Y.Map<Any>>(root);
    let m = top.get(id);
    if (!m) {
        m = new Y.Map();
        doc.transact(() => top.set(id, m!), LOCAL);
    }
    return m;
};

const readFlat = (m: Y.Map<Any>): {flat: Flat; meta: Any} => {
    const flat: Flat = {};
    let meta: Any = null;
    m.forEach((v, k) => {
        if (k === '_meta') {
            meta = v;
        } else {
            flat[k] = v as FlatRecord;
        }
    });
    return {flat, meta};
};

const open = (spec: Spec, initial: Any): MediaSession => {
    const top = spec.doc.getMap<Y.Map<Any>>(spec.root);
    // Viewing an uninitialized role asset must not create a permission-protected
    // record. Wait for an authorized peer to publish it, then attach normally.
    if (!top.has(spec.id) && spec.readOnly()) {
        let attached: MediaSession | null = null;
        let closed = false;
        let watching = true;
        const stopWatching = (): void => {
            if (watching) {
                watching = false;
                top.unobserve(attach);
            }
        };
        const attach = (): void => {
            if (!closed && !attached && top.has(spec.id)) {
                attached = open(spec, initial);
                stopWatching();
            }
        };
        top.observe(attach);
        return {
            push: next => {
                if (closed || spec.readOnly()) return;
                // Permissions can be granted while this editor remains mounted.
                if (!attached) {
                    stopWatching();
                    attached = open(spec, next);
                }
                attached.push(next);
            },
            close: () => {
                closed = true;
                stopWatching();
                attached?.close();
            }
        };
    }
    const m = table(spec.doc, spec.root, spec.id);
    let base: {flat: Flat; meta: Any};
    const existing = readFlat(m);
    if (existing.meta === null) {
        // 文档里还没有这张的源：本地这份就是第一版
        base = {flat: {}, meta: null};
    } else {
        base = existing;
    }
    let timer = 0;
    let pending: Any = null;
    let closed = false;

    const write = (doc: Any): void => {
        if (spec.readOnly()) {
            return;
        }
        const now = spec.flatten(doc, fisOf(base.flat));
        spec.doc.transact(() => {
            diffFlat(now.flat, base.flat, (id, rec) => m.set(id, rec), id => m.delete(id));
            if (!same(now.meta, base.meta)) {
                m.set('_meta', now.meta);
            }
        }, LOCAL);
        base = now;
    };

    const push = (doc: Any): void => {
        pending = doc;
        if (timer) {
            return;
        }
        // 拖动时每帧一个新文档：80ms 合一次，别人看到的仍是连续的
        timer = window.setTimeout(() => {
            timer = 0;
            if (!closed && pending) {
                write(pending);
                pending = null;
            }
        }, 80);
    };

    let applying = false;
    const onChange = (_e: Any, tr: Y.Transaction): void => {
        if (tr.origin === LOCAL || closed || applying) {
            return;
        }
        applying = true;
        const next = readFlat(m);
        Promise.resolve(spec.build(next.flat, next.meta)).then(doc => {
            applying = false;
            if (closed) {
                return;
            }
            // 本地还有没写出去的改动：先把它写进文档（落在别人的新版本上），再按合并后的样子重建
            if (pending) {
                window.clearTimeout(timer);
                timer = 0;
                const mine = pending;
                pending = null;
                base = next;
                write(mine);
                const merged = readFlat(m);
                base = merged;
                void Promise.resolve(spec.build(merged.flat, merged.meta)).then(d => !closed && spec.onRemote(d));
                return;
            }
            base = next;
            spec.onRemote(doc);
        }, () => {
            applying = false;
        });
    };
    m.observeDeep(onChange);

    if (existing.meta === null) {
        write(initial);
    } else {
        // 文档里有：编辑器应当显示文档里那份（可能比 VM 里的 SVG 新）
        void Promise.resolve(spec.build(existing.flat, existing.meta)).then(doc => !closed && spec.onRemote(doc));
    }

    return {
        push,
        close: () => {
            if (pending) {
                window.clearTimeout(timer);
                write(pending);
                pending = null;
            }
            closed = true;
            m.unobserveDeep(onChange);
        }
    };
};

/* ---- 造型 -------------------------------------------------------------- */

const imageCache = new Map<string, Promise<HTMLImageElement>>();
const decodeImage = (uri: string): Promise<HTMLImageElement> => {
    let p = imageCache.get(uri);
    if (!p) {
        p = new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = reject;
            img.src = uri;
        });
        imageCache.set(uri, p);
        if (imageCache.size > 200) {
            imageCache.delete(imageCache.keys().next().value!);
        }
    }
    return p;
};

const paintCodec: PaintCodec = {
    encodeImage: (node: Any): string | null => {
        const img = node.image;
        try {
            if (img instanceof HTMLCanvasElement) {
                return img.toDataURL('image/png');
            }
            const c = document.createElement('canvas');
            c.width = node.width;
            c.height = node.height;
            c.getContext('2d')!.drawImage(img, 0, 0);
            return c.toDataURL('image/png');
        } catch {
            return null;
        }
    }
};

export const openPaint = (doc: Y.Doc, costumeId: string, initial: Any, onRemote: (d: Any) => void,
    readOnly: () => boolean): MediaSession => open({
    doc,
    root: 'paint',
    id: costumeId,
    flatten: (d, fis) => flattenPaint(d, paintCodec, fis),
    build: async (flat, meta) => {
        // 先把位图都解码好，再同步地搭树
        const images = new Map<string, HTMLImageElement>();
        await Promise.all(Object.entries(flat).map(async ([id, rec]) => {
            if (rec.v?.kind === 'raster' && rec.v.dataURI) {
                images.set(id, await decodeImage(rec.v.dataURI));
            }
        }));
        const children = unflatten<Any>(flat, (id, v, kids) => {
            const node: Any = {...v};
            if (v.kind === 'raster') {
                node.image = images.get(id) ?? null;
                node.source = v.dataURI ? {dataURI: v.dataURI} : undefined;
                delete node.dataURI;
            }
            if (kids) {
                node.children = kids;
            }
            return node;
        }, v => v?.kind === 'group');
        const out: Any = {children: children.filter(n => n.kind !== 'raster' || n.image)};
        out.rotationCentre = meta?.rotationCentre ?? {x: 0, y: 0};
        if (meta?.bitmapResolution !== undefined) {
            out.bitmapResolution = meta.bitmapResolution;
        }
        return out;
    },
    onRemote,
    readOnly
}, initial);

/* ---- 乐谱 -------------------------------------------------------------- */

export const openScore = (doc: Y.Doc, soundId: string, initial: Any, onRemote: (score: Any) => void,
    readOnly: () => boolean): MediaSession => open({
    doc,
    root: 'score',
    id: soundId,
    flatten: (score, fis) => flattenScore(score, fis),
    build: (flat, meta) => unflattenScore(meta ?? {}, flat),
    onRemote,
    readOnly
}, initial);
