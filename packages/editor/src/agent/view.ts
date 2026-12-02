/**
 * view：按文件出图，给 AI 看「真实的样子」（设计稿 §7.3）。
 *
 * | 文件             | 参数                                   | 出什么                          |
 * |------------------|----------------------------------------|---------------------------------|
 * | 积木页 .js       | 无 / script（顶层积木 id）/ area       | 真实渲染的积木（离屏 Blockly）   |
 * | 造型 .svg/.png/.pixels.txt | scale、background            | 造型预览；位图放大不平滑         |
 * | 装配 *.json      | costume                                | 造型叠上碰撞框、光源、发射区     |
 * | 声音 .wav/.score.json | from、to（秒）                     | 波形                            |
 * | sprite.json / 无 ref | width、height                      | 舞台此刻的画面                  |
 *
 * 都在后台画：不切用户的工作区、不开面板。返回 PNG / JPEG 的 data URL 和图里是什么（尺寸、范围）。
 */
import {engine} from '@/vm/engine';
import {BLOCKS_MEDIA, loadBlockly} from '@/blocks/loadBlockly';
import {blocklyColours} from '@/blocks/colours';
import {preparePlaceholders} from '@/blocks/placeholders';
import {FileError, type VirtualFiles} from './virtualFiles';
import {waveformBins} from './waveform';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface ViewResult {
    image: string;
    width: number;
    height: number;
    /** 这张图画的是什么，给模型对照用 */
    describes: Record<string, unknown>;
}

const MAX_SIDE = 1600;

/** 把一段 SVG 画到 canvas 上转成 PNG */
const rasterize = async (svg: string, width: number, height: number, background?: string,
    smooth = true): Promise<string> => {
    const scale = Math.min(1, MAX_SIDE / Math.max(width, height));
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const url = URL.createObjectURL(new Blob([svg], {type: 'image/svg+xml'}));
    try {
        const image = new Image();
        image.decoding = 'async';
        await new Promise<void>((resolve, reject) => {
            image.onload = () => resolve();
            image.onerror = () => reject(new FileError('E_VIEW', 'Could not render the picture'));
            image.src = url;
        });
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d')!;
        ctx.imageSmoothingEnabled = smooth;
        if (background) {
            ctx.fillStyle = background;
            ctx.fillRect(0, 0, w, h);
        }
        ctx.drawImage(image, 0, 0, w, h);
        return canvas.toDataURL('image/png');
    } finally {
        URL.revokeObjectURL(url);
    }
};

/* ------------------------------ 舞台 ------------------------------ */

export type StageCaptureSurface = 'renderer';

/** Actual canvas capability, not a claim to serialize arbitrary DOM/iframes. Safe for background use too. */
export const stageCaptureCapabilities = (runner: 'background' | 'host-stage' = 'host-stage') => ({
    runner, defaultSurface: 'renderer',
    surfaces: [{id: 'renderer', supported: true,
        included: ['backdrop', 'sprites and clones', 'pen', 'say/think bubbles (renderer text drawables)',
            'extension visuals rendered into the stage WebGL canvas'],
        excluded: ['variable/list monitors (DOM)', 'extension HTML/iframe overlays (DOM)',
            'extension separate canvas overlays', 'question/input UI', 'editor chrome', 'editor gizmos/selection overlays']}],
    unsupportedSurfaces: [{id: 'host-composited', supported: false,
        reason: 'No DOM compositor is implemented; use a real browser screenshot to verify monitors and HTML overlays'}],
    note: 'renderer is not a complete player/editor screenshot; host-stage selects the VM, not additional DOM layers'
});

export const stageCaptureDescription = (runner: 'background' | 'host-stage' = 'host-stage') => {
    const capabilities = stageCaptureCapabilities(runner);
    const surface = capabilities.surfaces[0];
    return {kind: 'stage', runner, surface: 'renderer', capture: 'renderer-only', includesUI: false,
        included: surface.included, excluded: surface.excluded, excludes: surface.excluded,
        bubbles: 'included: renderer text drawables', extensionOverlays: 'canvas-only; DOM/separate canvases excluded', capabilities};
};

export const viewStage = (width = engine.stageWidth, height = engine.stageHeight, format: 'png' | 'jpeg' = 'png',
    surface: StageCaptureSurface = 'renderer'): ViewResult => {
    if (surface !== 'renderer') throw new FileError('E_CAPTURE_SURFACE', 'Only the renderer surface is implemented',
        undefined, {capabilities: stageCaptureCapabilities()});
    const renderer = engine.vm.runtime.renderer;
    if (!renderer) throw new FileError('E_NO_STAGE', 'The stage has not been shown yet; open the stage panel first');
    if (![width, height].every(Number.isFinite)) throw new FileError('E_VIEW', 'Stage dimensions must be finite numbers');
    const w = Math.min(Math.max(Math.round(width), 60), 960);
    const h = Math.min(Math.max(Math.round(height), 45), 720);
    const url = engine.captureStage?.(w, h, format);
    if (!url) throw new FileError('E_NO_STAGE', 'Could not capture the stage');
    return {image: url, width: w, height: h, describes: stageCaptureDescription()};
};

/* ------------------------------ 积木页 ------------------------------ */

let blockStage: {div: HTMLDivElement; ws: Any} | null = null;

/** 一块离屏的只读工作区：真用 Blockly 画积木（和编辑器里一模一样），画完拷出 SVG */
const blockWorkspace = async (): Promise<{Blockly: Any; ws: Any}> => {
    const Blockly = await loadBlockly();
    if (!blockStage) {
        const div = document.createElement('div');
        div.style.cssText = 'position:fixed;left:-6000px;top:0;width:1200px;height:900px;pointer-events:none;';
        document.body.appendChild(div);
        const wasMain = Blockly.mainWorkspace;
        const ws = Blockly.inject(div, {toolbox: null, trashcan: false, scrollbars: false, readOnly: true, media: BLOCKS_MEDIA,
            colours: blocklyColours(), zoom: {controls: false, wheel: false, startScale: 1}});
        // 注入会把它设成主工作区；它不在屏幕上，别抢了键盘和「关掉打开的菜单」
        Blockly.mainWorkspace = wasMain;
        // 仅摘掉这个隐藏工作区的文字层；全局禁用会拖慢用户的主工作区。
        if (Blockly.TextLayer) {
            for (const key of Object.keys(ws)) {
                if (ws[key] instanceof Blockly.TextLayer) {
                    ws[key].dispose?.();
                    ws[key] = null;
                }
            }
        }
        blockStage = {div, ws};
    }
    return {Blockly, ws: blockStage.ws};
};

/** 积木库把字画在一层 canvas 上、把 SVG 里的 <text> 藏起来：拷出去的 SVG 要把字放回来 */
const restoreText = (root: Element): void => {
    for (const text of root.querySelectorAll('text')) {
        (text as SVGElement).style.removeProperty('display');
        text.removeAttribute('display');
        if ((text as SVGElement).style.visibility === 'hidden') (text as SVGElement).style.removeProperty('visibility');
    }
};

/** 页面里 Blockly 注入的样式：拷出去的 SVG 是个独立文档，要把规则带上才有颜色、字体 */
let cssCache: {key: string; css: string} | null = null;
const blocklyCss = (): string => {
    // 主题色写在根元素的行内样式里（--g-*），独立文档里也要有
    const root = document.documentElement.getAttribute('style') ?? '';
    if (cssCache?.key === root) return cssCache.css;
    const rules: string[] = [];
    for (const sheet of [...document.styleSheets]) {
        let list: CSSRuleList;
        try { list = sheet.cssRules; } catch { continue; }
        for (const rule of [...list]) {
            // 只要画积木用得到的：Blockly 自己注入的那份（选择器以 .blockly / .scratchCategory 开头的）
            if (rule instanceof CSSStyleRule && /^\s*\.(blockly|scratch)/i.test(rule.selectorText)) rules.push(rule.cssText);
        }
    }
    // 放进 CDATA：样式里会有 `<`、`&`（content、属性选择器），直接写进 XML 整张图就解析不了
    const css = `<![CDATA[svg{${root}}\n${rules.join('\n').replace(/]]>/g, ']] >')}]]>`;
    cssCache = {key: root, css};
    return css;
};

const idsOnPage = (target: Any, pageId: string): string[] => {
    const pages = target.codeFiles;
    const first = pages?.files?.slice().sort((a: Any, b: Any) => a.order - b.order)[0]?.id;
    return Object.values(target.blocks._blocks as Record<string, Any>)
        .filter(block => block.topLevel && !block.shadow && (pages?.assign?.[block.id] ?? first ?? pageId) === pageId)
        .map(block => block.id);
};

export const viewBlocks = async (target: Any, pageId: string, options: {script?: string;
    area?: {x: number; y: number; width: number; height: number}; scale?: number}): Promise<ViewResult> => {
    const {Blockly, ws} = await blockWorkspace();
    const roots = idsOnPage(target, pageId);
    const wanted = options.script ? roots.filter(id => id === options.script) : roots;
    if (options.script && !wanted.length) {
        throw new FileError('E_VIEW', `No top-level script ${options.script} on this page; use a block id from project_outline`);
    }
    Blockly.Events.disable();
    try {
        ws.clear();
        for (const id of wanted) {
            // VM 分段序列化避免 next 链把 XML 嵌套撑过浏览器解析深度。
            const pieces: string[] = typeof target.blocks.blockToXMLPieces === 'function'
                ? target.blocks.blockToXMLPieces(id, target.comments, 200)
                : [target.blocks.blockToXML(id, target.comments)];
            let below: Any = null;
            for (const xml of pieces.slice().reverse()) {
                if (!xml) continue;
                const dom = Blockly.Xml.textToDom(`<xml>${xml}</xml>`);
                if (dom.querySelector?.('parsererror')) throw new FileError('E_VIEW', 'Script XML exceeds rendering limits');
                preparePlaceholders(Blockly, dom);
                const ids = Blockly.Xml.domToWorkspace(dom, ws);
                const root = ws.getBlockById(ids[0]);
                if (!root) throw new FileError('E_VIEW', 'Could not render a script segment');
                if (below) {
                    let tail = root;
                    while (tail.getNextBlock()) tail = tail.getNextBlock();
                    if (!tail.nextConnection || !below.previousConnection) {
                        throw new FileError('E_VIEW', 'Could not join script segments');
                    }
                    tail.nextConnection.connect(below.previousConnection);
                }
                below = root;
            }
        }
    } finally {
        Blockly.Events.enable();
    }
    const canvas: SVGGElement | null = ws.getCanvas?.() ?? null;
    if (!canvas || !wanted.length) {
        return {image: await rasterize('<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60"><text x="10" y="35" font-size="14">(empty page)</text></svg>', 200, 60, '#ffffff'),
            width: 200, height: 60, describes: {kind: 'blocks', scripts: 0}};
    }
    // 范围：整页 / 一段脚本 = 积木的包围盒；area = 工作区坐标里的那一块
    const box = canvas.getBBox();
    const pad = 16;
    const region = options.area ?? {x: box.x - pad, y: box.y - pad, width: box.width + pad * 2, height: box.height + pad * 2};
    const requestedScale = options.scale ?? 1;
    if (![region.x, region.y, region.width, region.height, requestedScale].every(Number.isFinite) ||
        region.width <= 0 || region.height <= 0 || requestedScale <= 0) {
        throw new FileError('E_VIEW', 'Area dimensions and scale must be positive finite numbers');
    }
    // 元数据和实际输出的像素大小一致，不报告被栅格化上限裁小前的尺寸。
    const scale = Math.min(requestedScale, MAX_SIDE / Math.max(region.width, region.height));
    const clone = canvas.cloneNode(true) as SVGGElement;
    clone.removeAttribute('transform');
    restoreText(clone);
    const defs = ws.getParentSvg?.()?.querySelector('defs')?.outerHTML ?? '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ` +
        `class="blocklySvg" width="${region.width * scale}" height="${region.height * scale}" ` +
        `viewBox="${region.x} ${region.y} ${region.width} ${region.height}">` +
        `<style>${blocklyCss()}</style>${defs}${new XMLSerializer().serializeToString(clone)}</svg>`;
    const image = await rasterize(svg, region.width * scale, region.height * scale, '#ffffff');
    const scripts = wanted.map(id => {
        const block = ws.getBlockById(id);
        const xy = block?.getRelativeToSurfaceXY?.();
        return {id, opcode: block?.type, x: xy ? Math.round(xy.x) : null, y: xy ? Math.round(xy.y) : null};
    });
    Blockly.Events.disable();
    try { ws.clear(); } finally { Blockly.Events.enable(); }
    return {image, width: Math.round(region.width * scale), height: Math.round(region.height * scale),
        describes: {kind: 'blocks', region, scripts}};
};

/* ------------------------------ 造型 ------------------------------ */

export const viewCostume = async (costume: Any, options: {scale?: number; background?: string}): Promise<ViewResult> => {
    const format = String(costume.dataFormat).toLowerCase();
    const bitmap = format !== 'svg';
    const resolution = bitmap ? costume.bitmapResolution || 1 : 1;
    const bytes: Uint8Array = costume.asset.data;
    const [w0, h0] = costume.size ?? [0, 0];
    let width: number;
    let height: number;
    let inner: string;
    if (bitmap) {
        const blobUrl = await new Promise<string>(resolve => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.readAsDataURL(new Blob([bytes as BlobPart], {type: `image/${format}`}));
        });
        const image = new Image();
        await new Promise(resolve => { image.onload = resolve; image.src = blobUrl; });
        // 按舞台单位画：分辨率 2 的位图，两个图像像素是一个单位（旋转中心、装配坐标都按单位算）
        width = image.naturalWidth / resolution;
        height = image.naturalHeight / resolution;
        inner = `<image href="${blobUrl}" width="${width}" height="${height}" preserveAspectRatio="none" style="image-rendering:pixelated"/>`;
    } else {
        const text = new TextDecoder().decode(bytes);
        const size = /viewBox="([-\d.\s]+)"/.exec(text)?.[1]?.trim().split(/\s+/).map(Number);
        width = size?.[2] ?? w0 ?? 100;
        height = size?.[3] ?? h0 ?? 100;
        inner = `<image href="data:image/svg+xml;base64,${btoa(unescape(encodeURIComponent(text)))}" width="${width}" height="${height}"/>`;
    }
    // 位图小的放大看（像素画一格变成几格），矢量按原尺寸
    const scale = options.scale ?? (bitmap ? Math.max(1, Math.floor(256 / Math.max(width, height))) : 1);
    // 像素画放大时不平滑：<image> 的 pixelated 在栅格化 SVG 时不一定生效，靠 canvas 的 imageSmoothingEnabled
    const cx = costume.rotationCenterX / resolution;
    const cy = costume.rotationCenterY / resolution;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width * scale}" height="${height * scale}" viewBox="0 0 ${width} ${height}">` +
        `${inner}<g stroke="#e0412f" stroke-width="${1 / scale}"><line x1="${cx - 4}" y1="${cy}" x2="${cx + 4}" y2="${cy}"/>` +
        `<line x1="${cx}" y1="${cy - 4}" x2="${cx}" y2="${cy + 4}"/></g></svg>`;
    const image = await rasterize(svg, width * scale, height * scale, options.background ?? '#ffffff', !bitmap);
    return {image, width: width * scale, height: height * scale, describes: {kind: 'costume', name: costume.name,
        format, size: [width, height], pixels: [width, height], unit: 'stage units', scale, rotationCenter: [cx, cy],
        note: 'red cross = rotation center'}};
};

/* ------------------------------ 装配叠图 ------------------------------ */

/**
 * 碰撞框、光源范围、发射区叠在造型上。装配数据用的是造型本地坐标：原点在旋转中心、**y 向下**
 * （见各扩展默认值表里 dx / dy 的注释），和 SVG 的方向一致，直接加到旋转中心上。
 */
export const viewRig = async (costume: Any, overlays: {hulls?: Any[]; lights?: Any[]; emitters?: Any[]},
    options: {scale?: number}): Promise<ViewResult> => {
    const base = await viewCostume(costume, {scale: options.scale ?? 2, background: '#f4f4f8'});
    const {pixels: [width, height], scale, rotationCenter: [cx, cy]} = base.describes as Any;
    const shapes: string[] = [];
    const pt = (x: number, y: number): [number, number] => [cx + x, cy + y];
    for (const hull of overlays.hulls ?? []) {
        if (hull.on === false) continue;
        const dx = Number(hull.dx ?? 0), dy = Number(hull.dy ?? 0);
        const colour = hull.sensor ? '#2f63d8' : '#00a651';
        const [x0, y0] = pt(dx, dy);
        if (hull.source === 'circle') {
            shapes.push(`<circle cx="${x0}" cy="${y0}" r="${Number(hull.radius ?? 30)}" fill="${colour}33" stroke="${colour}"/>`);
        } else if (hull.source === 'polygon' && Array.isArray(hull.polygon) && hull.polygon.length > 2) {
            const points = hull.polygon.map((p: Any) => pt(dx + Number(p[0] ?? p.x), dy + Number(p[1] ?? p.y)).join(',')).join(' ');
            shapes.push(`<polygon points="${points}" fill="${colour}33" stroke="${colour}"/>`);
        } else if (hull.source === 'costume') {
            shapes.push(`<rect x="0" y="0" width="${width}" height="${height}" fill="none" stroke="${colour}" stroke-dasharray="3 2"/>`);
        } else {
            // box / capsule：angle 按度、顺时针（y 向下时 SVG 的 rotate 正好是顺时针）
            const w = Number(hull.width ?? 60), h = Number(hull.height ?? 60);
            const r = hull.source === 'capsule' ? Math.min(w, h) / 2 : 0;
            shapes.push(`<rect x="${x0 - w / 2}" y="${y0 - h / 2}" width="${w}" height="${h}" rx="${r}" ` +
                `transform="rotate(${Number(hull.angle ?? 0)} ${x0} ${y0})" fill="${colour}33" stroke="${colour}"/>`);
        }
    }
    for (const light of overlays.lights ?? []) {
        if (light.on === false) continue;
        const [x, y] = pt(Number(light.dx ?? 0), Number(light.dy ?? 0));
        shapes.push(`<circle cx="${x}" cy="${y}" r="${Number(light.radius ?? 200)}" fill="none" stroke="#e6a100" stroke-dasharray="4 3"/>`,
            `<circle cx="${x}" cy="${y}" r="3" fill="#e6a100"/>`);
    }
    for (const emitter of overlays.emitters ?? []) {
        if (emitter.on === false) continue;
        const [x, y] = pt(Number(emitter.dx ?? 0), Number(emitter.dy ?? 0));
        shapes.push(`<circle cx="${x}" cy="${y}" r="5" fill="none" stroke="#c2185b"/><path d="M${x - 7} ${y}h14M${x} ${y - 7}v14" stroke="#c2185b"/>`);
    }    // 叠图可能伸出造型外：画布扩一圈
    const margin = 40;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${(width + margin * 2) * scale}" height="${(height + margin * 2) * scale}" ` +
        `viewBox="${-margin} ${-margin} ${width + margin * 2} ${height + margin * 2}">` +
        `<image href="${base.image}" width="${width}" height="${height}" style="image-rendering:pixelated"/>` +
        `<g stroke-width="${1 / scale}">${shapes.join('')}</g></svg>`;
    const image = await rasterize(svg, (width + margin * 2) * scale, (height + margin * 2) * scale, '#f4f4f8', false);
    return {image, width: (width + margin * 2) * scale, height: (height + margin * 2) * scale,
        describes: {...base.describes, kind: 'rig', margin, legend: {green: 'collision hull', blue: 'sensor',
            orange: 'light radius', pink: 'particle emitter'}, hulls: overlays.hulls?.length ?? 0,
        lights: overlays.lights?.length ?? 0, emitters: overlays.emitters?.length ?? 0}};
};

/* ------------------------------ 声音 ------------------------------ */

export const viewSound = async (sound: Any, options: {from?: number; to?: number; width?: number}): Promise<ViewResult> => {
    // 编辑器里声音已经解码过的，从声音播放器拿；没有就现解码一遍原始字节
    const players = engine.vm.runtime.targets.map((target: Any) => target.sprite?.soundBank?.soundPlayers ?? {});
    const player = players.map((bank: Any) => bank[sound.soundId]).find(Boolean);
    const buffer: AudioBuffer | undefined = player?.buffer;
    let channel: Float32Array;
    let rate: number;
    if (buffer) {
        channel = buffer.getChannelData(0);
        rate = buffer.sampleRate;
    } else {
        const context = new OfflineAudioContext(1, 1, 44100);
        const decoded = await context.decodeAudioData((sound.asset.data as Uint8Array).slice().buffer);
        channel = decoded.getChannelData(0);
        rate = decoded.sampleRate;
    }
    const duration = channel.length / rate;
    if (![options.from ?? 0, options.to ?? duration, options.width ?? 800].every(Number.isFinite)) {
        throw new FileError('E_VIEW', 'Sound range and width must be finite numbers');
    }
    const from = Math.max(0, options.from ?? 0);
    const to = Math.min(duration, options.to ?? duration);
    if (from >= to) throw new FileError('E_VIEW', 'Sound range must overlap the recording and have positive duration');
    const width = Math.round(Math.min(Math.max(options.width ?? 800, 100), 1600));
    const height = 160;
    const start = Math.floor(from * rate);
    const end = Math.max(start + 1, Math.floor(to * rate));
    const bins = waveformBins(channel, start, end, width);
    const bars: string[] = [];
    let peak = 0;
    for (let x = 0; x < width; x++) {
        const {min, max} = bins[x];
        if (max < min) continue;
        peak = Math.max(peak, Math.abs(min), Math.abs(max));
        bars.push(`M${x} ${(1 - max) * height / 2}V${(1 - min) * height / 2}`);
    }
    const ticks: string[] = [];
    for (let s = Math.ceil(from); s <= to; s++) {
        const x = ((s - from) / Math.max(to - from, 1e-6)) * width;
        ticks.push(`<path d="M${x} 0V${height}" stroke="#ccc"/><text x="${x + 2}" y="12" font-size="10" fill="#888">${s}s</text>`);
    }
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">` +
        `<rect width="${width}" height="${height}" fill="#fff"/>${ticks.join('')}` +
        `<path d="M0 ${height / 2}H${width}" stroke="#ddd"/><path d="${bars.join('')}" stroke="#2f63d8" stroke-width="1"/></svg>`;
    const image = await rasterize(svg, width, height, '#ffffff');
    return {image, width, height, describes: {kind: 'sound', name: sound.name, duration: Math.round(duration * 1000) / 1000,
        from, to, peak: Math.round(peak * 1000) / 1000, clipping: peak >= 0.999,
        // the waveform is the browser-decoded signal (resampled to its rate): sharp edges overshoot full scale a little
        ...(peak > 1 ? {peakNote: 'peak of the decoded, resampled signal; above 1.0 means the file itself is at or near full scale'} : {})}};
};

/* ------------------------------ 分派 ------------------------------ */

export const viewFile = async (files: VirtualFiles, args: Record<string, Any>): Promise<ViewResult> => {
    if (!args.ref) return viewStage(args.width, args.height, args.format, args.surface);
    const file = await files.read(String(args.ref));
    const vm = engine.vm;
    const [kind] = file.id.split(':');
    if (file.kind === 'blocks') {
        // 角色和页 id 都可能带冒号；使用所有场景的完整目标 id 匹配。
        const targets = vm.runtime.scenes?.allOriginalTargets?.() ?? vm.runtime.targets;
        const target = targets.find((t: Any) => file.id.startsWith(`blocks:${t.id}:`));
        if (!target) throw new FileError('E_VIEW', 'Block page target not found', file.path);
        const page = file.id.slice(`blocks:${target.id}:`.length);
        return viewBlocks(target, page, {script: args.script, area: args.area, scale: args.scale});
    }
    const costumeOf = (prefix: string): Any => {
        for (const target of vm.runtime.scenes?.allOriginalTargets?.() ?? vm.runtime.targets) {
            const head = `${prefix}:${target.id}:`;
            if (!file.id.startsWith(head)) continue;
            const id = file.id.slice(head.length);
            return target.getCostumes().find((c: Any) => c.id === id);
        }
        return null;
    };
    if (kind === 'costume' || kind === 'pixels') {
        const costume = costumeOf(kind);
        if (!costume) throw new FileError('E_VIEW', 'Costume not found', file.path);
        return viewCostume(costume, {scale: args.scale, background: args.background});
    }
    if (kind === 'sound' || kind === 'score') {
        for (const target of vm.runtime.scenes?.allOriginalTargets?.() ?? vm.runtime.targets) {
            const head = `${kind}:${target.id}:`;
            if (!file.id.startsWith(head)) continue;
            const sound = target.getSounds().find((s: Any) => s.id === file.id.slice(head.length));
            if (sound) return viewSound(sound, {from: args.from, to: args.to, width: args.width});
        }
        throw new FileError('E_VIEW', 'Sound not found', file.path);
    }
    if (kind === 'rig') {
        const view = rigViewer?.(file.id, args);
        if (view) return view;
    }
    if (kind === 'sprite') return viewStage(args.width, args.height, args.format, args.surface);
    throw new FileError('E_VIEW', `Nothing to view for ${file.kind} files`, file.path);
};

/** 装配文件的叠图由 rigFiles 提供（它知道那个文件对应哪个物体、哪一层） */
let rigViewer: ((id: string, args: Record<string, Any>) => Promise<ViewResult> | null) | null = null;
export const setRigViewer = (fn: typeof rigViewer): void => {
    rigViewer = fn;
};
