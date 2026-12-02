/**
 * 动画的导入：精灵图、Aseprite（导出的 sprite sheet，或由 aseFile.ts 直接读 .aseprite 合成的）、GIF。
 *
 * 三种来源最后走同一条路：先把每一帧画成一张同样大小的画布、编成 PNG，再一次性加成这个角色的位图造型
 * （造型列表上的一步，造型窗口里撤得回来），最后把片段的帧率、循环方式、每帧时长写进物体那一层的
 * `data.animation`。
 *
 * 造型的摆法是照 VM 的识别规则（scratch-vm/src/engine/animation/detect.js）定的，导入完不用再手动建片段：
 *  - 物体（或选中的外观组）下面每个片段一个文件夹，文件夹名就是片段名 —— 「子文件夹整个算一个片段，按造型顺序」；
 *  - 造型名 `片段名1 片段名2 …`，搬出文件夹也照样认得出（片段名本身以数字结尾时写成 `片段名2_1`，免得数字连在一起）；
 *  - 物体有外观组、却没选外观组时，造型放在物体根下：VM 在有外观组时只看外观组文件夹，这时候片段是只存在于存档里的，
 *    帧写在第一个外观组那一键下（`framesFor` 找不到本组就借第一个有帧的外观组，不看 ''）。
 *
 * 文件里的前半截是纯函数（网格、Aseprite 数据、时长换算），`__tests__/importers.test.mjs` 测它们；
 * 后半截要浏览器和 VM。
 */

import {engine} from '@/vm/engine';
import {storeAsset, type VmAsset} from '@/vm/upload';
import {costumeKey, folderFromEngine, notifyTreeChanged} from '@/vm/tree';
import {decodeGif, type GifDocument} from '@/files/gifFrames';
import {canEdit} from '@/collab/session';
import {foldersOf} from '@/engine/objects';
import {costumeChange} from '@/paint/costumeHistory';
import {t} from '@/i18n';
import {docFor, writeClips, type AnimDoc, type Clip, type ClipWrite, type Frame, type LoopMode} from './model';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

export type ImportKind = 'sheet' | 'aseprite' | 'gif';
/** 旋转中心放在哪：像素画角色一般站在地上，默认底边中点。 */
export type Pivot = 'bottom' | 'center';

export interface ImportContext {
    target: Any;
    /** 物体 id，即物体文件夹在引擎存档里的写法（`a//b`）；默认物体是 ''。 */
    objectId: string;
    /** 导入到哪个文件夹（相对物体）：是外观组就导入到那个外观组下，否则所有帧都放进这一个文件夹。 */
    folder?: string;
}

export interface Rect {
    x: number;
    y: number;
    w: number;
    h: number;
}

/** 导入前的一个片段：帧是来源里的第几帧（精灵图的第几格、Aseprite 的第几帧、GIF 的第几帧）。 */
export interface ClipPlan {
    name: string;
    fps: number;
    loop: LoopMode;
    frames: Array<{src: number; d: number}>;
}

/* ================================================================== 纯函数 */

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const int = (v: unknown, fallback: number): number => {
    const n = Math.floor(Number(v));
    return Number.isFinite(n) ? n : fallback;
};

/**
 * 每帧的毫秒数 → 片段帧率和每帧相对时长。帧率取 1000 / 最短的那帧（夹到 1–60，留两位小数），
 * 每帧时长按这个帧率折成拍数、取到 0.5 的倍数。帧率被夹住时（帧比 1/60 秒还短、或比 1 秒还长）
 * 拍数仍按真实帧率算，整段的时长不走样。
 */
export const timingOf = (ms: readonly number[]): {fps: number; d: number[]} => {
    const valid = ms.map(v => (Number.isFinite(v) && v > 0 ? v : 100));
    if (valid.length === 0) {
        return {fps: 10, d: []};
    }
    const shortest = Math.min(...valid);
    const fps = clamp(Math.round((1000 / shortest) * 100) / 100, 1, 60);
    const d = valid.map(v => Math.max(0.5, Math.round((v * fps / 1000) * 2) / 2));
    return {fps, d};
};

export interface GridSpec {
    /** 按列数行数切，还是按单帧宽高切。 */
    by: 'count' | 'size';
    cols: number;
    rows: number;
    frameW: number;
    frameH: number;
    /** 图片四周留的边。 */
    margin: number;
    /** 格与格之间的间隔。 */
    spacing: number;
}

export interface Grid {
    cols: number;
    rows: number;
    frameW: number;
    frameH: number;
    /** 一行一行排，左上角起。 */
    cells: Rect[];
}

/** 精灵图怎么切。切不出一格（单帧比图还大、列数太多）时 cells 是空的。 */
export const sheetGrid = (imageW: number, imageH: number, spec: GridSpec): Grid => {
    const margin = Math.max(0, int(spec.margin, 0));
    const spacing = Math.max(0, int(spec.spacing, 0));
    const innerW = imageW - (2 * margin);
    const innerH = imageH - (2 * margin);
    let cols: number;
    let rows: number;
    let frameW: number;
    let frameH: number;
    if (spec.by === 'size') {
        frameW = Math.max(1, int(spec.frameW, 1));
        frameH = Math.max(1, int(spec.frameH, 1));
        cols = Math.max(0, Math.floor((innerW + spacing) / (frameW + spacing)));
        rows = Math.max(0, Math.floor((innerH + spacing) / (frameH + spacing)));
    } else {
        cols = Math.max(1, int(spec.cols, 1));
        rows = Math.max(1, int(spec.rows, 1));
        frameW = Math.floor((innerW - ((cols - 1) * spacing)) / cols);
        frameH = Math.floor((innerH - ((rows - 1) * spacing)) / rows);
        if (frameW < 1 || frameH < 1) {
            return {cols, rows, frameW: Math.max(0, frameW), frameH: Math.max(0, frameH), cells: []};
        }
    }
    const cells: Rect[] = [];
    for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
            cells.push({x: margin + (c * (frameW + spacing)), y: margin + (r * (frameH + spacing)), w: frameW, h: frameH});
        }
    }
    return {cols, rows, frameW, frameH, cells};
};

/**
 * 精灵图的片段：整张一个片段，或每行一个（名字后缀 1、2…）。`keep[i]` 为假的格子（空白格）不要；
 * 一行全空的那一行不出片段，后缀照样按行号排，和图上看到的第几行对得上。
 */
export const sheetClips = (
    grid: Pick<Grid, 'cols' | 'rows'>,
    opts: {name: string; fps: number; loop: LoopMode; byRow: boolean; keep?: readonly boolean[] | null}
): ClipPlan[] => {
    const fps = clamp(Number(opts.fps) || 8, 1, 60);
    const kept = (i: number): boolean => !opts.keep || opts.keep[i] !== false;
    if (!opts.byRow) {
        const frames: ClipPlan['frames'] = [];
        for (let i = 0; i < grid.cols * grid.rows; i++) {
            if (kept(i)) {
                frames.push({src: i, d: 1});
            }
        }
        return frames.length ? [{name: opts.name, fps, loop: opts.loop, frames}] : [];
    }
    const out: ClipPlan[] = [];
    for (let r = 0; r < grid.rows; r++) {
        const frames: ClipPlan['frames'] = [];
        for (let c = 0; c < grid.cols; c++) {
            const i = (r * grid.cols) + c;
            if (kept(i)) {
                frames.push({src: i, d: 1});
            }
        }
        if (frames.length) {
            out.push({name: `${opts.name}${r + 1}`, fps, loop: opts.loop, frames});
        }
    }
    return out;
};

export interface AseFrame {
    name: string;
    /** 在图里的位置；`rotated` 时 w、h 仍是转回来以后的宽高，图里占的是 h × w。 */
    frame: Rect;
    rotated: boolean;
    trimmed: boolean;
    /** 裁掉透明边之后，这一块在原画布里的位置。 */
    spriteSourceSize: Rect;
    /** 原画布大小。 */
    sourceSize: {w: number; h: number};
    duration: number;
}

export interface AseTag {
    name: string;
    from: number;
    to: number;
    direction: string;
    repeat: number;
}

export interface AseDoc {
    /** meta.image：配套的图片文件名。 */
    image: string;
    frames: AseFrame[];
    tags: AseTag[];
}

const rectOf = (raw: Any, fallback: Rect): Rect => (raw && typeof raw === 'object' ? {
    x: int(raw.x, fallback.x), y: int(raw.y, fallback.y), w: int(raw.w, fallback.w), h: int(raw.h, fallback.h)
} : fallback);

/** 读 Aseprite（也是 TexturePacker 的那种）JSON：frames 是对象（hash）或数组（array）都行。 */
export const parseAseprite = (raw: unknown): AseDoc => {
    const data = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Any;
    const list: Any[] = !data || typeof data !== 'object' ? [] :
        Array.isArray(data.frames) ? data.frames :
            data.frames && typeof data.frames === 'object' ?
                Object.keys(data.frames).map(key => ({filename: key, ...data.frames[key]})) : [];
    const frames: AseFrame[] = [];
    for (const f of list) {
        if (!f || typeof f !== 'object' || !f.frame) {
            continue;
        }
        const frame = rectOf(f.frame, {x: 0, y: 0, w: 0, h: 0});
        if (frame.w < 1 || frame.h < 1) {
            continue;
        }
        const trimmed = Boolean(f.trimmed);
        const sourceSize = f.sourceSize ? {w: Math.max(1, int(f.sourceSize.w, frame.w)), h: Math.max(1, int(f.sourceSize.h, frame.h))} :
            {w: frame.w, h: frame.h};
        frames.push({
            name: String(f.filename ?? ''),
            frame,
            rotated: Boolean(f.rotated),
            trimmed,
            spriteSourceSize: rectOf(f.spriteSourceSize, {x: 0, y: 0, w: frame.w, h: frame.h}),
            sourceSize,
            duration: Number(f.duration) > 0 ? Number(f.duration) : 100
        });
    }
    if (frames.length === 0) {
        throw new Error(t('这不是 Aseprite 导出的 JSON（没有找到帧）'));
    }
    const meta = data.meta && typeof data.meta === 'object' ? data.meta : {};
    const tags: AseTag[] = Array.isArray(meta.frameTags) ? meta.frameTags
        .filter((tag: Any) => tag && typeof tag === 'object')
        .map((tag: Any) => ({
            name: String(tag.name ?? ''),
            from: int(tag.from, 0),
            to: int(tag.to, 0),
            direction: String(tag.direction ?? 'forward'),
            repeat: Math.max(0, int(tag.repeat, 0))
        })) : [];
    return {image: typeof meta.image === 'string' ? meta.image : '', frames, tags};
};

/** 各帧画到多大的画布上：取原画布的最大宽高（正常导出各帧一样大），保证各帧对齐。 */
export const asepriteCanvas = (doc: AseDoc): {w: number; h: number} => ({
    w: Math.max(...doc.frames.map(f => f.sourceSize.w)),
    h: Math.max(...doc.frames.map(f => f.sourceSize.h))
});

/**
 * 一帧从图里哪块取、画到画布哪儿。没裁边的帧原样放在左上角；裁过边的按 spriteSourceSize 放回原处。
 * `rotated` 的帧在图里是顺时针转了 90° 存的（占 h × w），取 (sx, sy, sw, sh) 那块、逆时针转回来，
 * 落在 (dx, dy) 起的 w × h 里（画法见 drawAseFrame）。
 */
export const placeAseFrame = (f: AseFrame): {sx: number; sy: number; sw: number; sh: number; dx: number; dy: number; w: number; h: number; rotated: boolean} => {
    const {x, y, w, h} = f.frame;
    const dx = f.trimmed ? f.spriteSourceSize.x : 0;
    const dy = f.trimmed ? f.spriteSourceSize.y : 0;
    return f.rotated ?
        {sx: x, sy: y, sw: h, sh: w, dx, dy, w, h, rotated: true} :
        {sx: x, sy: y, sw: w, sh: h, dx, dy, w, h, rotated: false};
};

/**
 * Aseprite 的片段：每个标签一个；没有标签就整个是一个片段（名字用 fallbackName）。
 * forward → 正序循环，reverse → 倒序循环，pingpong → 来回，pingpong_reverse → 倒序起的来回；
 * 标签设了「只放一遍」（repeat 1）的正序 / 倒序片段停在最后一帧。
 */
export const asepriteClips = (doc: AseDoc, fallbackName: string): ClipPlan[] => {
    const last = doc.frames.length - 1;
    const ranges = doc.tags.length ?
        doc.tags.map(tag => ({
            name: tag.name || fallbackName,
            from: clamp(Math.min(tag.from, tag.to), 0, last),
            to: clamp(Math.max(tag.from, tag.to), 0, last),
            direction: tag.direction,
            repeat: tag.repeat
        })) :
        [{name: fallbackName, from: 0, to: last, direction: 'forward', repeat: 0}];
    return ranges.map(r => {
        let order: number[] = [];
        for (let i = r.from; i <= r.to; i++) {
            order.push(i);
        }
        const reverse = r.direction === 'reverse' || r.direction === 'pingpong_reverse';
        const pingpong = r.direction === 'pingpong' || r.direction === 'pingpong_reverse';
        if (reverse) {
            order = order.reverse();
        }
        const timing = timingOf(order.map(i => doc.frames[i].duration));
        const loop: LoopMode = pingpong ? 'pingpong' : (r.repeat === 1 ? 'hold' : 'loop');
        return {name: r.name, fps: timing.fps, loop, frames: order.map((src, k) => ({src, d: timing.d[k]}))};
    });
};

/** GIF 的片段：一帧一格，时长按帧延时；GIF 自己说只放一遍的（没有循环块）停在最后一帧。 */
export const gifClip = (delays: readonly number[], repeat: number, name: string): ClipPlan => {
    const timing = timingOf(delays);
    return {name, fps: timing.fps, loop: repeat === -1 ? 'hold' : 'loop', frames: delays.map((_, src) => ({src, d: timing.d[src]}))};
};

/** 片段名写进作品当文件夹名：`/` 是文件夹分隔符，换掉；首尾空白去掉。 */
export const cleanName = (name: string, fallback: string): string => {
    const s = String(name ?? '').replace(/\/+/g, '-').replace(/\s+/g, ' ').trim();
    return s || fallback;
};

/** 不撞名：`跑`、`跑 2`、`跑 3`…… */
export const uniqueName = (want: string, taken: ReadonlySet<string>): string => {
    if (!taken.has(want)) {
        return want;
    }
    for (let n = 2; ; n++) {
        const next = `${want} ${n}`;
        if (!taken.has(next)) {
            return next;
        }
    }
};

/** 片段里第 n 帧（1 起）的造型名。片段名以数字结尾时加 `_`，不然 `跑2` 的第 1 帧成了 `跑21`，认成「跑」的第 21 帧。 */
export const costumeNameOf = (clip: string, n: number): string => (/\d$/.test(clip) ? `${clip}_${n}` : `${clip}${n}`);

export interface Placement {
    /** 最终的片段名（可能加了后缀避开已有的）。 */
    name: string;
    /** 造型的 folder 字段（`/` 分隔）。 */
    folder: string;
    /** 帧写在片段 frames 的哪一键下。 */
    key: string;
}

/**
 * 每个片段放到哪、叫什么、帧写在哪一键。
 * @param objectFolder 物体文件夹（`/` 分隔，默认物体是 ''）
 * @param variant 选中的外观组（必须是 variants 里的），没有是 null
 * @param base 不是外观组的目标文件夹（相对物体）：给了就所有帧都放进这一个文件夹
 * @param clips 每个片段想叫的名字
 * @param existing 物体现有的片段（名字和各外观组的帧）
 * @param childFolders 放片段文件夹的那一层里已有的子文件夹名
 */
export const planPlacement = (opts: {
    objectFolder: string;
    variants: readonly string[];
    variant: string | null;
    base: string | null;
    clips: readonly string[];
    existing: ReadonlyArray<{name: string; frames: Record<string, unknown[]>}>;
    childFolders: readonly string[];
}): Placement[] => {
    const join = (...parts: string[]): string => parts.filter(Boolean).join('/');
    const v = opts.variant && opts.variants.includes(opts.variant) ? opts.variant : null;
    const key = v ?? opts.variants[0] ?? '';
    const container = join(opts.objectFolder, v ?? '');
    // 导入到外观组时，别的外观组里同名的片段正好是要补的那一份（马里奥「大」的「跑」），可以同名；
    // 这一组已经有帧的才算撞名。
    const taken = new Set(opts.existing
        .filter(c => !v || (c.frames[v]?.length ?? 0) > 0)
        .map(c => c.name));
    for (const f of opts.childFolders) {
        taken.add(f);
    }
    const base = v ? null : (opts.base ? cleanName(opts.base, '') : null);
    return opts.clips.map(want => {
        const name = uniqueName(cleanName(want, 'clip'), taken);
        taken.add(name);
        return {name, folder: base ? join(container, base) : join(container, name), key};
    });
};

/**
 * 加好造型以后，每个导入的片段写成什么：顶替哪个片段（按名字识别出来的那份，或外观组里同名的那份），
 * 帧写进哪一键。按名字识别出来的片段里含着这次第一帧的，就是它（文件夹认出来的片段可能装着好几个导入的片段，
 * 第一个顶替它、其余新建）。
 */
export const reconcile = (
    doc: Pick<AnimDoc, 'clips'>,
    list: ReadonlyArray<{name: string; key: string; fps: number; loop: LoopMode; frames: Frame[]}>
): ClipWrite[] => {
    const claimed = new Set<Clip>();
    return list.map(item => {
        const first = item.frames[0]?.costume;
        let base = doc.clips.find(c => c.auto && !claimed.has(c) && first !== undefined &&
            (c.frames[item.key] ?? []).some(f => f.costume === first)) ?? null;
        if (!base) {
            base = doc.clips.find(c => !claimed.has(c) && c.name === item.name) ?? null;
        }
        if (base) {
            claimed.add(base);
        }
        const others = base ? Object.fromEntries(Object.entries(base.frames).filter(([k]) => k !== item.key)) : {};
        return {replaces: base, name: item.name, fps: item.fps, loop: item.loop, frames: {...others, [item.key]: item.frames}};
    });
};

/* ================================================================== 浏览器 */

export type ImageInput = Blob | ArrayBuffer | Uint8Array | ImageBitmap | HTMLCanvasElement;

const blobOf = (data: Blob | ArrayBuffer | Uint8Array, type = ''): Blob =>
    (data instanceof Blob ? data : new Blob([data as BlobPart], {type}));

/** 图片文件解成位图（PNG / JPG / …）。 */
export const loadImage = async (input: ImageInput): Promise<ImageBitmap | HTMLCanvasElement> => {
    if ((typeof ImageBitmap !== 'undefined' && input instanceof ImageBitmap) || input instanceof HTMLCanvasElement) {
        return input;
    }
    try {
        return await createImageBitmap(blobOf(input as Blob | ArrayBuffer | Uint8Array));
    } catch {
        throw new Error(t('图片解不开，换成 PNG 或 JPG 再试'));
    }
};

const bytesOf = async (data: Blob | ArrayBuffer | Uint8Array): Promise<Uint8Array> => {
    if (data instanceof Uint8Array) {
        return data;
    }
    if (data instanceof Blob) {
        return new Uint8Array(await data.arrayBuffer());
    }
    return new Uint8Array(data);
};

export const loadGif = async (input: Blob | ArrayBuffer | Uint8Array | GifDocument): Promise<GifDocument> =>
    ('frames' in (input as Any) && Array.isArray((input as Any).frames) ? input as GifDocument : decodeGif(await bytesOf(input as Blob)));

export const loadAseprite = async (input: string | Blob | ArrayBuffer | Uint8Array | object): Promise<AseDoc> => {
    let raw: unknown = input;
    if (input instanceof Blob) {
        raw = await input.text();
    } else if (input instanceof ArrayBuffer || input instanceof Uint8Array) {
        raw = new TextDecoder().decode(input);
    }
    try {
        return parseAseprite(raw);
    } catch (err) {
        if (err instanceof SyntaxError) {
            throw new Error(t('JSON 解析失败：{message}', {message: err.message}));
        }
        throw err;
    }
};

const canvasOf = (w: number, h: number): HTMLCanvasElement => {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
};

const ctxOf = (c: HTMLCanvasElement): CanvasRenderingContext2D => {
    const ctx = c.getContext('2d', {willReadFrequently: true});
    if (!ctx) {
        throw new Error(t('浏览器无法提供画布'));
    }
    ctx.imageSmoothingEnabled = false;
    return ctx;
};

/** 精灵图里哪些格子是空白的（全透明）。`keep[i]` 为假就是空白。 */
export const blankCells = (image: ImageBitmap | HTMLCanvasElement, cells: readonly Rect[]): boolean[] => {
    if (cells.length === 0) {
        return [];
    }
    const c = canvasOf(image.width, image.height);
    const ctx = ctxOf(c);
    ctx.drawImage(image, 0, 0);
    const all = ctx.getImageData(0, 0, c.width, c.height).data;
    return cells.map(r => {
        for (let y = r.y; y < Math.min(c.height, r.y + r.h); y++) {
            for (let x = r.x; x < Math.min(c.width, r.x + r.w); x++) {
                if (all[(((y * c.width) + x) * 4) + 3] !== 0) {
                    return true;
                }
            }
        }
        return false;
    });
};

const drawAseFrame = (ctx: CanvasRenderingContext2D, sheet: CanvasImageSource, f: AseFrame): void => {
    const p = placeAseFrame(f);
    ctx.save();
    if (p.rotated) {
        // 图里存的是顺时针转过 90° 的（占 h × w）：逆时针转回来，左下角对上 (dx, dy + h)
        ctx.translate(p.dx, p.dy + p.h);
        ctx.rotate(-Math.PI / 2);
        ctx.drawImage(sheet, p.sx, p.sy, p.sw, p.sh, 0, 0, p.sw, p.sh);
    } else {
        ctx.drawImage(sheet, p.sx, p.sy, p.sw, p.sh, p.dx, p.dy, p.w, p.h);
    }
    ctx.restore();
};

const encodePng = (canvas: HTMLCanvasElement): Promise<Uint8Array> => new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
        if (blob) {
            blob.arrayBuffer().then(buf => resolve(new Uint8Array(buf)), reject);
        } else {
            reject(new Error(t('图片编码失败')));
        }
    }, 'image/png');
});

/** 准备好的一次导入：一组片段、各帧的画法、帧多大。 */
interface Prepared {
    width: number;
    height: number;
    clips: ClipPlan[];
    /** 把第 src 帧画进一张 width × height 的空画布。 */
    draw: (ctx: CanvasRenderingContext2D, src: number) => void;
}

export interface CommonOptions {
    /** 旋转中心，默认底边中点。 */
    pivot?: Pivot;
    /** 导入到哪个外观组（必须是物体现有的外观组）；不给就用 ctx.folder（是外观组的话）。 */
    variant?: string | null;
}

/**
 * 从图片切出的一帧怎么存：位图造型的标准是两个像素一个舞台单位。帧不比舞台大时用最近邻放大一倍
 * （像素画不糊，舞台上看到的大小 = 原图像素），比舞台大就原样存（舞台上是一半大），同上传图片的规则。
 */
const scaleFor = (w: number, h: number): number => (w <= engine.stageWidth && h <= engine.stageHeight ? 2 : 1);

const emitChanged = (): void => {
    engine.vm.runtime.emitProjectChanged();
    engine.vm.emitTargetsUpdate?.();
    notifyTreeChanged();
};

/** 物体文件夹下面（或外观组下面）已有的子文件夹名。 */
const childFoldersOf = (target: Any, container: string): string[] => {
    const prefix = container ? `${container.split('/').join('//')}//` : '';
    const out = new Set<string>();
    const add = (path: string): void => {
        if (!prefix || path.startsWith(prefix)) {
            const rest = path.slice(prefix.length);
            if (rest) {
                out.add(rest.split('//')[0]);
            }
        }
    };
    for (const f of foldersOf(target.id)) {
        add(f);
    }
    for (const c of target.getCostumes?.() ?? []) {
        if (c.folder) {
            add(String(c.folder).split('/').join('//'));
        }
    }
    return [...out];
};

/** ctx / 选项里给的外观组：是物体现有的外观组才算。 */
const variantOf = (doc: AnimDoc, ctx: ImportContext, opts: CommonOptions): string | null => {
    const want = opts.variant !== undefined ? opts.variant : (ctx.folder ?? null);
    const v = want === null ? null : cleanName(want.split('//').join('/'), '');
    return v && doc.variants.includes(v) ? v : null;
};

const commit = async (ctx: ImportContext, prep: Prepared, opts: CommonOptions): Promise<string[]> => {
    if (!canEdit('edit.costumes') || !canEdit('edit.sprites')) {
        throw new Error(t('没有编辑造型的权限'));
    }
    const target = ctx.target;
    if (!target || target.isStage || !target.sprite) {
        throw new Error(t('选一个角色'));
    }
    const doc = docFor(target, ctx.objectId);
    if (!doc) {
        throw new Error(t('动画需要新版运行时，请刷新页面'));
    }
    if (prep.clips.length === 0 || prep.width < 1 || prep.height < 1) {
        throw new Error(t('没有可以导入的帧'));
    }
    const variant = variantOf(doc, ctx, opts);
    const objectFolder = folderFromEngine(ctx.objectId);
    // ctx.folder 不是外观组才当目标文件夹（它是外观组、而界面上选了「物体根下」时，不能把帧塞进那个外观组）
    const asked = ctx.folder ? cleanName(ctx.folder.split('//').join('/'), '') : '';
    const base = variant || !asked || doc.variants.includes(asked) ? null : asked;
    const container = [objectFolder, variant ?? ''].filter(Boolean).join('/');
    const places = planPlacement({
        objectFolder,
        variants: doc.variants,
        variant,
        base,
        clips: prep.clips.map(c => c.name),
        existing: doc.clips,
        childFolders: base ? [] : childFoldersOf(target, container)
    });

    // 先把帧都编好再动造型列表：编码要一会儿，中途失败不该留下加了一半的造型
    const scale = scaleFor(prep.width, prep.height);
    const pivot = opts.pivot ?? 'bottom';
    const centreX = (prep.width * scale) / 2;
    const centreY = pivot === 'center' ? (prep.height * scale) / 2 : prep.height * scale;
    const encoded = new Map<number, VmAsset>();
    const frame = canvasOf(prep.width, prep.height);
    const big = scale === 1 ? frame : canvasOf(prep.width * scale, prep.height * scale);
    const fctx = ctxOf(frame);
    const bctx = scale === 1 ? fctx : ctxOf(big);
    const assetFor = async (src: number): Promise<VmAsset> => {
        const hit = encoded.get(src);
        if (hit) {
            return hit;
        }
        fctx.clearRect(0, 0, frame.width, frame.height);
        prep.draw(fctx, src);
        if (scale !== 1) {
            bctx.clearRect(0, 0, big.width, big.height);
            bctx.drawImage(frame, 0, 0, big.width, big.height);
        }
        const asset = storeAsset(engine.storage.AssetType.ImageBitmap, 'png', await encodePng(big));
        encoded.set(src, asset);
        return asset;
    };
    const specs: Array<{clip: number; spec: Any}> = [];
    for (let k = 0; k < prep.clips.length; k++) {
        const plan = prep.clips[k];
        for (let i = 0; i < plan.frames.length; i++) {
            // eslint-disable-next-line no-await-in-loop
            const asset = await assetFor(plan.frames[i].src);
            specs.push({clip: k, spec: {
                ...asset,
                name: costumeNameOf(places[k].name, i + 1),
                bitmapResolution: 2,
                rotationCenterX: centreX,
                rotationCenterY: centreY,
                id: crypto.randomUUID(),
                folder: places[k].folder
            }});
        }
    }

    const targetId: string = target.id;
    const wornId: string | undefined = target.getCostumes()[target.currentCostume]?.id;
    await costumeChange(targetId, t('导入动画'), async () => {
        for (const {spec} of specs) {
            // eslint-disable-next-line no-await-in-loop
            await engine.vm.addCostume(spec.md5, spec, targetId);
        }
        // addCostume 每加一张就让角色穿上它：穿回原来那张，舞台上不跳
        const worn = wornId ? target.getCostumeIndexById(wornId) : -1;
        if (worn >= 0) {
            target.setCostume(worn);
        }
        emitChanged();
    });

    const keys = new Map<string, string>();
    for (const c of target.getCostumes()) {
        keys.set(String(c.id), costumeKey(c));
    }
    const list = prep.clips.map((plan, k) => ({
        name: places[k].name,
        key: places[k].key,
        fps: plan.fps,
        loop: plan.loop,
        frames: specs.filter(s => s.clip === k)
            .map((s, i) => ({costume: keys.get(String(s.spec.id)) ?? '', d: plan.frames[i].d}))
            .filter(f => f.costume)
    })).filter(item => item.frames.length);
    const after = docFor(target, ctx.objectId);
    if (!after) {
        return [];
    }
    writeClips(target, ctx.objectId, reconcile(after, list), t('导入动画'));
    return list.map(item => item.name);
};

export interface SheetOptions extends CommonOptions, GridSpec {
    /** 片段名；按行分时是前缀（后缀 1、2…）。 */
    name: string;
    fps: number;
    loop?: LoopMode;
    /** 每行一个片段。 */
    byRow?: boolean;
    /** 跳过全透明的格子，默认跳过。 */
    skipBlank?: boolean;
}

/** 把一张精灵图切成造型并建好片段。返回新片段的名字。 */
export const importSheet = async (ctx: ImportContext, image: ImageInput, opts: SheetOptions): Promise<string[]> => {
    const bitmap = await loadImage(image);
    const grid = sheetGrid(bitmap.width, bitmap.height, opts);
    if (grid.cells.length === 0) {
        throw new Error(t('按这个设置切不出帧'));
    }
    const keep = opts.skipBlank === false ? null : blankCells(bitmap, grid.cells);
    const clips = sheetClips(grid, {name: cleanName(opts.name, t('动画')), fps: opts.fps, loop: opts.loop ?? 'loop',
        byRow: Boolean(opts.byRow), keep});
    return commit(ctx, {
        width: grid.frameW,
        height: grid.frameH,
        clips,
        draw: (c, src) => {
            const r = grid.cells[src];
            c.drawImage(bitmap, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
        }
    }, opts);
};

export interface AsepriteOptions extends CommonOptions {
    /** 没有标签时整个片段叫什么；不给就用 meta.image 的文件名。 */
    name?: string;
}

/** 文件名去掉目录和扩展名。 */
export const baseNameOf = (path: string): string => String(path ?? '').split(/[\\/]/).pop()?.replace(/\.[^.]+$/, '') ?? '';

/** 导入 Aseprite 导出的 sprite sheet（JSON + 图片）。每个标签一个片段，没有标签就整个一个。 */
export const importAseprite = async (
    ctx: ImportContext,
    json: string | Blob | ArrayBuffer | Uint8Array | object,
    image: ImageInput,
    opts: AsepriteOptions = {}
): Promise<string[]> => {
    const doc = await loadAseprite(json);
    const sheet = await loadImage(image);
    const size = asepriteCanvas(doc);
    const clips = asepriteClips(doc, cleanName(opts.name ?? baseNameOf(doc.image), t('动画')));
    return commit(ctx, {
        width: size.w,
        height: size.h,
        clips,
        draw: (c, src) => drawAseFrame(c, sheet, doc.frames[src])
    }, opts);
};

export interface GifOptions extends CommonOptions {
    name?: string;
}

/** 导入一张 GIF：每帧一张位图造型（帧已按 disposal 合成好，见 files/gifFrames.ts），一个片段。 */
export const importGif = async (
    ctx: ImportContext,
    gif: Blob | ArrayBuffer | Uint8Array | GifDocument,
    opts: GifOptions = {}
): Promise<string[]> => {
    const doc = await loadGif(gif);
    const name = cleanName(opts.name ?? (gif instanceof File ? baseNameOf(gif.name) : ''), t('动画'));
    const clip = gifClip(doc.frames.map(f => f.delayMs), doc.repeat, name);
    const scratch = canvasOf(doc.width, doc.height);
    const sctx = ctxOf(scratch);
    return commit(ctx, {
        width: doc.width,
        height: doc.height,
        clips: [clip],
        draw: (c, src) => {
            // putImageData 不经过变换、直接盖像素；先放进一张草稿再 drawImage
            sctx.putImageData(doc.frames[src].image, 0, 0);
            c.drawImage(scratch, 0, 0);
        }
    }, opts);
};
