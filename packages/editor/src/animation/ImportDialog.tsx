import React, {useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {createRoot} from 'react-dom/client';
import {NumberField, Segmented, Select} from '@/paint2/ui/bits';
import {Switch} from '@/paint2/ui/kit';
import {canEdit} from '@/collab/session';
import {toast} from '@/ui/toast';
import {t, tm} from '@/i18n';
import type {GifDocument} from '@/files/gifFrames';
import {docFor, type LoopMode} from './model';
import {aseDocOf, parseAseFile, renderAseSheet} from './aseFile';
import {
    asepriteCanvas, asepriteClips, baseNameOf, blankCells, cleanName, gifClip, importAseprite, importGif, importSheet,
    loadAseprite, loadGif, loadImage, sheetClips, sheetGrid, placeAseFrame,
    type AseDoc, type ClipPlan, type GridSpec, type ImportContext, type ImportKind, type Pivot
} from './importers';
import '@/paint2/ui/paint2.css';
import './import.css';

/**
 * 动画页的「导入」：选文件 → 设置对话框 → 交给 importers.ts 加造型、建片段。
 *
 * 对话框在 React 树外面开（同 ui/askChoice），portal 到 body：动画页在装配编辑器里，
 * 留在调用方子树里的话 `position: fixed` 会被祖先的 `container-type` 关进面板。层级用设置对话框那一档（300）。
 */

export type {ImportKind} from './importers';

const LOOPS: Array<{value: LoopMode; label: string}> = [
    {value: 'loop', label: tm('循环')},
    {value: 'pingpong', label: tm('来回')},
    {value: 'once', label: tm('播一次')},
    {value: 'hold', label: tm('停在最后一帧')}
];
const LOOP_NAME: Record<LoopMode, string> = {loop: tm('循环'), pingpong: tm('来回'), once: tm('播一次'), hold: tm('停在最后一帧')};
const TITLES: Record<ImportKind, string> = {sheet: tm('导入精灵图'), aseprite: tm('导入 Aseprite 动画'), gif: tm('导入 GIF')};
/** 外观组下拉里「不放进外观组」那一项的值：用户打不出来的字符，不会和外观组名撞。 */
const ROOT = '\u0000root';

type Source =
    | {kind: 'sheet'; image: ImageBitmap | HTMLCanvasElement; name: string}
    | {kind: 'aseprite'; doc: AseDoc; image: ImageBitmap | HTMLCanvasElement | null; name: string}
    | {kind: 'gif'; gif: GifDocument; name: string};

const isImage = (f: File): boolean => /^image\//.test(f.type) || /\.(png|jpe?g|webp|bmp|gif)$/i.test(f.name);
const isJson = (f: File): boolean => /\.json$/i.test(f.name) || f.type === 'application/json';
const isAseFile = (f: File): boolean => /\.(aseprite|ase)$/i.test(f.name);

const pickFiles = (accept: string, multiple: boolean): Promise<File[]> => new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    document.body.append(input);
    let settled = false;
    const finish = (files: File[]): void => {
        if (!settled) {
            settled = true;
            input.remove();
            resolve(files);
        }
    };
    input.addEventListener('change', () => finish([...(input.files ?? [])]));
    input.addEventListener('cancel', () => finish([]));
    input.click();
});

/** Aseprite 的图片：按 json 里 meta.image 的文件名对，对不上而只选了一张图就用那一张。 */
const matchImage = (doc: AseDoc, images: File[]): File | null => {
    const want = doc.image.split(/[\\/]/).pop()?.toLowerCase() ?? '';
    return images.find(f => f.name.toLowerCase() === want) ?? (images.length === 1 ? images[0] : null);
};

/** 精灵图的切法先猜一个：一条横排的方块帧最常见。 */
const guessGrid = (w: number, h: number): GridSpec => {
    if (h > 0 && w % h === 0 && w / h <= 64) {
        return {by: 'count', cols: w / h, rows: 1, frameW: h, frameH: h, margin: 0, spacing: 0};
    }
    if (w > 0 && h % w === 0 && h / w <= 64) {
        return {by: 'count', cols: 1, rows: h / w, frameW: w, frameH: w, margin: 0, spacing: 0};
    }
    return {by: 'count', cols: 4, rows: 1, frameW: Math.floor(w / 4), frameH: h, margin: 0, spacing: 0};
};

const token = (name: string, fallback: string): string =>
    getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

/** 预览：图按整数倍放大（像素画不糊）、放不下就缩，上面画切分的框；不要的格子压暗。 */
const SheetPreview: React.FC<{
    image: CanvasImageSource & {width: number; height: number};
    cells: Array<{x: number; y: number; w: number; h: number; on: boolean}>;
}> = ({image, cells}) => {
    const box = useRef<HTMLDivElement>(null);
    const canvas = useRef<HTMLCanvasElement>(null);
    const [size, setSize] = useState({w: 360, h: 260});
    useLayoutEffect(() => {
        const el = box.current;
        if (!el) {
            return undefined;
        }
        const ro = new ResizeObserver(() => setSize({w: Math.max(80, el.clientWidth), h: Math.max(80, el.clientHeight)}));
        ro.observe(el);
        return () => ro.disconnect();
    }, []);
    useEffect(() => {
        const c = canvas.current;
        if (!c) {
            return;
        }
        const fit = Math.min(size.w / image.width, size.h / image.height);
        const scale = fit >= 1 ? Math.floor(fit) : fit;
        const w = Math.max(1, Math.round(image.width * scale));
        const h = Math.max(1, Math.round(image.height * scale));
        const dpr = window.devicePixelRatio || 1;
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
        c.style.width = `${w}px`;
        c.style.height = `${h}px`;
        const ctx = c.getContext('2d');
        if (!ctx) {
            return;
        }
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.imageSmoothingEnabled = scale < 1;
        ctx.clearRect(0, 0, w, h);
        ctx.drawImage(image, 0, 0, w, h);
        const accent = token('--g-accent', '#4c97ff');
        ctx.lineWidth = 1;
        for (const r of cells) {
            const x = Math.round(r.x * scale) + 0.5;
            const y = Math.round(r.y * scale) + 0.5;
            const cw = Math.max(1, Math.round(r.w * scale) - 1);
            const ch = Math.max(1, Math.round(r.h * scale) - 1);
            if (!r.on) {
                ctx.fillStyle = 'rgb(0 0 0 / 45%)';
                ctx.fillRect(x - 0.5, y - 0.5, cw + 1, ch + 1);
            }
            ctx.strokeStyle = accent;
            ctx.globalAlpha = r.on ? 0.9 : 0.35;
            ctx.strokeRect(x, y, cw, ch);
            ctx.globalAlpha = 1;
        }
    }, [image, cells, size]);
    return (
        <div className="anim-imp-preview" ref={box}>
            <canvas ref={canvas} />
        </div>
    );
};

const Row: React.FC<{label: string; children: React.ReactNode}> = ({label, children}) => (
    <div className="anim-imp-row">
        <span className="anim-imp-label">{label}</span>
        <div className="anim-imp-control">{children}</div>
    </div>
);

const NameInput: React.FC<{value: string; onChange: (v: string) => void}> = ({value, onChange}) => (
    <input className="anim-imp-input" value={value} spellCheck={false} onChange={e => onChange(e.target.value)} />
);

const ClipList: React.FC<{clips: ClipPlan[]}> = ({clips}) => (
    <div className="anim-imp-clips">
        {clips.map((c, i) => (
            <div key={`${c.name}:${i}`} className="anim-imp-clip">
                <span className="anim-imp-clip-name">{c.name}</span>
                <span className="anim-imp-clip-meta">
                    {t('{n} 帧', {n: c.frames.length})} · {t('{fps} 帧/秒', {fps: c.fps})} · {t(LOOP_NAME[c.loop])}
                </span>
            </div>
        ))}
    </div>
);

const ImportDialog: React.FC<{
    source: Source;
    ctx: ImportContext;
    onClose: (names: string[]) => void;
}> = ({source: initial, ctx, onClose}) => {
    const [source, setSource] = useState(initial);
    const doc = useMemo(() => docFor(ctx.target, ctx.objectId), [ctx]);
    const variants = doc?.variants ?? [];
    const startVariant = ctx.folder && variants.includes(ctx.folder) ? ctx.folder : ROOT;
    const [variant, setVariant] = useState<string>(startVariant);
    const [pivot, setPivot] = useState<Pivot>('bottom');
    const [name, setName] = useState(source.name);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // 精灵图
    const sheetImage = source.kind === 'sheet' ? source.image : null;
    const [grid, setGrid] = useState<GridSpec>(() => (sheetImage ? guessGrid(sheetImage.width, sheetImage.height) :
        {by: 'count', cols: 1, rows: 1, frameW: 1, frameH: 1, margin: 0, spacing: 0}));
    const [fps, setFps] = useState(8);
    const [loop, setLoop] = useState<LoopMode>('loop');
    const [byRow, setByRow] = useState(false);
    const [skipBlank, setSkipBlank] = useState(true);
    const cut = useMemo(() => (sheetImage ? sheetGrid(sheetImage.width, sheetImage.height, grid) : null), [sheetImage, grid]);
    const keep = useMemo(() => (sheetImage && cut && skipBlank ? blankCells(sheetImage, cut.cells) : null), [sheetImage, cut, skipBlank]);
    const setG = (patch: Partial<GridSpec>): void => setGrid(g => {
        const next = {...g, ...patch};
        // 两种切法换着用时，另一种的数跟着现在切出来的样子走，不从一个过时的值起步
        if (sheetImage && patch.by && patch.by !== g.by) {
            const now = sheetGrid(sheetImage.width, sheetImage.height, g);
            return {...next, cols: Math.max(1, now.cols), rows: Math.max(1, now.rows), frameW: Math.max(1, now.frameW), frameH: Math.max(1, now.frameH)};
        }
        return next;
    });

    const clipName = cleanName(name, t('动画'));
    const clips: ClipPlan[] = useMemo(() => {
        if (source.kind === 'sheet') {
            return cut ? sheetClips(cut, {name: clipName, fps, loop, byRow, keep}) : [];
        }
        if (source.kind === 'aseprite') {
            return asepriteClips(source.doc, clipName);
        }
        return [gifClip(source.gif.frames.map(f => f.delayMs), source.gif.repeat, clipName)];
    }, [source, cut, clipName, fps, loop, byRow, keep]);
    const frameCount = clips.reduce((n, c) => n + c.frames.length, 0);
    const frameSize = source.kind === 'sheet' ? (cut ? {w: cut.frameW, h: cut.frameH} : {w: 0, h: 0}) :
        source.kind === 'aseprite' ? asepriteCanvas(source.doc) : {w: source.gif.width, h: source.gif.height};
    const missingImage = source.kind === 'aseprite' && !source.image;
    const canImport = !busy && frameCount > 0 && frameSize.w > 0 && frameSize.h > 0 && !missingImage;

    const pickAseImage = async (): Promise<void> => {
        if (source.kind !== 'aseprite') {
            return;
        }
        const [file] = await pickFiles('image/png,image/*', false);
        if (!file) {
            return;
        }
        try {
            setSource({...source, image: await loadImage(file)});
            setError(null);
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        }
    };

    const run = async (): Promise<void> => {
        if (!canImport) {
            return;
        }
        setBusy(true);
        setError(null);
        const common = {pivot, variant: variant === ROOT ? null : variant};
        try {
            let names: string[] = [];
            if (source.kind === 'sheet') {
                names = await importSheet(ctx, source.image, {...grid, ...common, name: clipName, fps, loop, byRow, skipBlank});
            } else if (source.kind === 'aseprite' && source.image) {
                names = await importAseprite(ctx, source.doc, source.image, {...common, name: clipName});
            } else if (source.kind === 'gif') {
                names = await importGif(ctx, source.gif, {...common, name: clipName});
            }
            toast.success(names.length === 1 ? t('已导入片段「{name}」', {name: names[0]}) : t('已导入 {n} 个片段', {n: names.length}));
            onClose(names);
        } catch (err) {
            setBusy(false);
            setError(err instanceof Error ? err.message : String(err));
        }
    };

    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            // 下拉开着时 Esc 只收下拉
            if (e.key === 'Escape' && !busy && !document.querySelector('.p2-select-menu')) {
                e.preventDefault();
                e.stopPropagation();
                onClose([]);
            }
        };
        // 捕获阶段：装配编辑器和画板的全局键在后面
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [busy, onClose]);

    const previewCells = useMemo(() => {
        if (source.kind === 'sheet') {
            return (cut?.cells ?? []).map((r, i) => ({...r, on: !keep || keep[i] !== false}));
        }
        if (source.kind === 'aseprite') {
            return source.doc.frames.map(f => {
                const p = placeAseFrame(f);
                return {x: p.sx, y: p.sy, w: p.sw, h: p.sh, on: true};
            });
        }
        return [];
    }, [source, cut, keep]);
    const gifFirst = useMemo(() => {
        if (source.kind !== 'gif') {
            return null;
        }
        const c = document.createElement('canvas');
        c.width = source.gif.width;
        c.height = source.gif.height;
        c.getContext('2d')?.putImageData(source.gif.frames[0].image, 0, 0);
        return c;
    }, [source]);
    const previewImage = source.kind === 'sheet' ? source.image : source.kind === 'aseprite' ? source.image : gifFirst;
    const showName = source.kind !== 'aseprite' || source.doc.tags.length === 0;

    return createPortal(
        <div className="anim-imp-backdrop" role="presentation" onMouseDown={e => e.stopPropagation()}>
            <div className="anim-imp" role="dialog" aria-modal="true" aria-label={t(TITLES[source.kind])}>
                <div className="anim-imp-head">{t(TITLES[source.kind])}</div>
                <div className="anim-imp-body">
                    <div className="anim-imp-side">
                        {previewImage ? <SheetPreview image={previewImage} cells={previewCells} /> : (
                            <div className="anim-imp-preview is-empty">
                                <span>{t('找不到图片「{name}」', {name: source.kind === 'aseprite' ? source.doc.image || '—' : '—'})}</span>
                                <button type="button" className="anim-imp-btn" onClick={() => void pickAseImage()}>{t('选择图片…')}</button>
                            </div>
                        )}
                        <div className="anim-imp-summary">
                            {frameCount > 0 ?
                                t('{clips} 个片段，{frames} 帧，每帧 {w}×{h}', {clips: clips.length, frames: frameCount, w: frameSize.w, h: frameSize.h}) :
                                t('按这个设置切不出帧')}
                        </div>
                    </div>
                    <div className="anim-imp-form">
                        {source.kind === 'sheet' ? (
                            <>
                                <Row label={t('切分')}>
                                    <Segmented<GridSpec['by']>
                                        value={grid.by}
                                        options={[{value: 'count', label: t('按行列数')}, {value: 'size', label: t('按单帧尺寸')}]}
                                        onChange={by => setG({by})}
                                    />
                                </Row>
                                {grid.by === 'count' ? (
                                    <Row label={t('列 × 行')}>
                                        <NumberField value={grid.cols} min={1} max={256} onChange={cols => setG({cols})} />
                                        <NumberField value={grid.rows} min={1} max={256} onChange={rows => setG({rows})} />
                                    </Row>
                                ) : (
                                    <Row label={t('单帧宽 × 高')}>
                                        <NumberField value={grid.frameW} min={1} max={4096} onChange={frameW => setG({frameW})} />
                                        <NumberField value={grid.frameH} min={1} max={4096} onChange={frameH => setG({frameH})} />
                                    </Row>
                                )}
                                <Row label={t('边距 / 间隔')}>
                                    <NumberField value={grid.margin} min={0} max={512} onChange={margin => setG({margin})} />
                                    <NumberField value={grid.spacing} min={0} max={512} onChange={spacing => setG({spacing})} />
                                </Row>
                                <Row label={t('跳过空白格')}><Switch on={skipBlank} onChange={setSkipBlank} /></Row>
                                <Row label={t('片段', {_: '动画'})}>
                                    <Segmented<'one' | 'rows'>
                                        value={byRow ? 'rows' : 'one'}
                                        options={[{value: 'one', label: t('整张一个')}, {value: 'rows', label: t('每行一个')}]}
                                        onChange={v => setByRow(v === 'rows')}
                                    />
                                </Row>
                            </>
                        ) : null}
                        {showName ? (
                            <Row label={source.kind === 'sheet' && byRow ? t('片段名前缀') : t('片段名')}>
                                <NameInput value={name} onChange={setName} />
                            </Row>
                        ) : (
                            <Row label={t('片段', {_: '动画'})}><span className="anim-imp-note">{t('按标签分，每个标签一个片段')}</span></Row>
                        )}
                        {source.kind === 'sheet' ? (
                            <>
                                <Row label={t('帧率')}>
                                    <NumberField value={fps} min={1} max={60} suffix={t('帧/秒')} onChange={setFps} />
                                </Row>
                                <Row label={t('播放')}>
                                    <Select<LoopMode> value={loop} options={LOOPS.map(o => ({value: o.value, label: t(o.label)}))} onChange={setLoop} />
                                </Row>
                            </>
                        ) : (
                            <ClipList clips={clips} />
                        )}
                        <Row label={t('旋转中心')}>
                            <Segmented<Pivot>
                                value={pivot}
                                options={[{value: 'bottom', label: t('底边中点')}, {value: 'center', label: t('中心')}]}
                                onChange={setPivot}
                            />
                        </Row>
                        {variants.length ? (
                            <>
                                <Row label={t('外观组')}>
                                    <Select<string>
                                        value={variant}
                                        options={[...variants.map(v => ({value: v, label: v})), {value: ROOT, label: t('不放进外观组')}]}
                                        onChange={setVariant}
                                    />
                                </Row>
                                {variant === ROOT ? (
                                    <div className="anim-imp-note">{t('帧放在物体根下，各外观组共用这一份')}</div>
                                ) : null}
                            </>
                        ) : null}
                    </div>
                </div>
                {error ? <div className="anim-imp-error">{error}</div> : null}
                <div className="anim-imp-foot">
                    <button type="button" className="anim-imp-btn" disabled={busy} onClick={() => onClose([])}>{t('取消')}</button>
                    <button type="button" className="anim-imp-btn is-primary" disabled={!canImport} onClick={() => void run()}>
                        {busy ? t('正在导入…') : t('导入')}
                    </button>
                </div>
            </div>
        </div>,
        document.body
    );
};

/** 读选好的文件，变成对话框要的来源；不是这一种的文件直接报错。 */
const readSource = async (kind: ImportKind, files: File[]): Promise<Source> => {
    if (kind === 'sheet') {
        const file = files.find(isImage) ?? files[0];
        return {kind, image: await loadImage(file), name: baseNameOf(file.name)};
    }
    if (kind === 'gif') {
        const file = files[0];
        return {kind, gif: await loadGif(file), name: baseNameOf(file.name)};
    }
    const ase = files.find(isAseFile);
    if (ase) {
        const file = await parseAseFile(await ase.arrayBuffer());
        return {kind, doc: aseDocOf(file, ase.name), image: renderAseSheet(file), name: baseNameOf(ase.name)};
    }
    const json = files.find(isJson);
    if (!json) {
        throw new Error(t('请选择 .aseprite 文件，或 Aseprite 导出的 JSON（可以和图片一起选）'));
    }
    const doc = await loadAseprite(json);
    const image = matchImage(doc, files.filter(isImage));
    return {kind, doc, image: image ? await loadImage(image) : null, name: baseNameOf(doc.image) || baseNameOf(json.name)};
};

const ACCEPT: Record<ImportKind, string> = {
    sheet: 'image/png,image/jpeg,image/webp,image/bmp',
    aseprite: '.aseprite,.ase,.json,application/json,image/png',
    gif: 'image/gif,.gif'
};

let opened = false;

/** 弹出选文件 → 设置对话框 → 把帧加成这个角色的造型（放进一个新文件夹）并建好片段。完成后回调新片段的名字列表；取消回调 []。 */
export const startImport = (kind: ImportKind, ctx: ImportContext, done: (clipNames: string[]) => void): void => {
    if (!canEdit('edit.costumes') || !canEdit('edit.sprites')) {
        toast.warn(t('没有编辑权限，不能导入动画'));
        done([]);
        return;
    }
    if (opened) {
        done([]);
        return;
    }
    opened = true;
    void (async () => {
        const files = await pickFiles(ACCEPT[kind], kind === 'aseprite');
        if (files.length === 0) {
            opened = false;
            done([]);
            return;
        }
        let source: Source;
        try {
            source = await readSource(kind, files);
        } catch (err) {
            opened = false;
            toast.error(err instanceof Error ? err.message : String(err));
            done([]);
            return;
        }
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);
        let closed = false;
        const close = (names: string[]): void => {
            if (closed) {
                return;
            }
            closed = true;
            // 先让这次点击的事件跑完再拆树
            setTimeout(() => {
                root.unmount();
                host.remove();
                opened = false;
            }, 0);
            done(names);
        };
        root.render(<ImportDialog source={source} ctx={ctx} onClose={close} />);
    })();
};
