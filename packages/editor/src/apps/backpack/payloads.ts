/**
 * 背包里的东西和作品里的东西互相转换。
 *
 * 格式照 Scratch / Gandi 2 的背包（scratch-gui 的 *-payload.js、Gandi 2 的 backpack-api.js），
 * 几个编辑器存进去的东西都能拿出来：
 *   角色   .sprite3（application/zip）
 *   造型   原图（svg / png / jpg / gif）
 *   声音   原音频（wav / mp3）
 *   脚本   VM 积木对象数组的 JSON（vm.shareBlocksToTarget 收的就是它）
 * 缩略图一律是 PNG。
 */
import type {BackpackEntry, BackpackKind, BackpackUpload} from '@/client/mode';
import {engine, targetById} from '@/vm/engine';
import {displayName} from '@/vm/displayName';
import {uploadCostume, uploadSound, uploadSprite} from '@/vm/upload';
import {t} from '@/i18n';
import {claim, rootFileId} from '@/files/codeFiles';
import {currentFileOf} from '@/files/currentFile';
import {notifySourcesChanged} from '@/blocks/dynamicCategories';
import {backpackBytes} from './dnd';
import {isSourceReadOnly} from '@/client/sourcePolicy';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const THUMB_W = 160;
const THUMB_H = 120;

// 造型的格式。视频造型（mp4 / webm）原样存取，缩略图用海报帧（encodeDataURI 给的就是）。
const IMAGE_MIME: Record<string, string> = {
    svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
    mp4: 'video/mp4', webm: 'video/webm'
};
const SOUND_MIME: Record<string, string> = {wav: 'audio/x-wav', mp3: 'audio/mp3'};

const canvasBlob = (canvas: HTMLCanvasElement): Promise<Blob> =>
    new Promise((resolve, reject) => canvas.toBlob(b => (b ? resolve(b) : reject(new Error('toBlob'))), 'image/png'));

const newCanvas = (): [HTMLCanvasElement, CanvasRenderingContext2D] => {
    const canvas = document.createElement('canvas');
    canvas.width = THUMB_W;
    canvas.height = THUMB_H;
    return [canvas, canvas.getContext('2d') as CanvasRenderingContext2D];
};

/** 一张图缩进缩略图里（留边、居中、等比）。 */
const imageThumb = async (src: string): Promise<Blob> => {
    const img = new Image();
    img.src = src;
    await img.decode().catch(() => undefined);
    const [canvas, ctx] = newCanvas();
    const w = img.naturalWidth || 1;
    const h = img.naturalHeight || 1;
    const k = Math.min((THUMB_W - 16) / w, (THUMB_H - 16) / h, 4);
    // 像素画放大时别糊
    ctx.imageSmoothingEnabled = k < 1;
    ctx.drawImage(img, (THUMB_W - w * k) / 2, (THUMB_H - h * k) / 2, w * k, h * k);
    return canvasBlob(canvas);
};

/** 声音的缩略图：按响度画一排竖条。解不出来就画一排等高的。 */
const soundThumb = async (bytes: ArrayBuffer): Promise<Blob> => {
    const bars = 28;
    let peaks: number[] = new Array(bars).fill(0.35);
    try {
        const ctx = new OfflineAudioContext(1, 1, 44100);
        const buffer = await ctx.decodeAudioData(bytes.slice(0));
        const data = buffer.getChannelData(0);
        const step = Math.max(1, Math.floor(data.length / bars));
        peaks = peaks.map((_, i) => {
            let max = 0;
            for (let j = i * step; j < Math.min(data.length, (i + 1) * step); j += 64) {
                max = Math.max(max, Math.abs(data[j]));
            }
            return max;
        });
        const top = Math.max(...peaks, 0.01);
        peaks = peaks.map(p => Math.max(0.08, p / top));
    } catch {
        // 解不出来照样给一张图
    }
    const [canvas, ctx] = newCanvas();
    ctx.fillStyle = '#46d6a8';
    const gap = 2;
    const w = (THUMB_W - 32 - gap * (bars - 1)) / bars;
    peaks.forEach((p, i) => {
        const h = Math.round(p * (THUMB_H - 40));
        ctx.beginPath();
        ctx.roundRect(16 + i * (w + gap), (THUMB_H - h) / 2, w, h, w / 2);
        ctx.fill();
    });
    return canvasBlob(canvas);
};

// 积木类别色（原版的那一套），脚本缩略图上一行一块
const CATEGORY_COLOURS: Record<string, string> = {
    motion: '#4c97ff', looks: '#9966ff', sound: '#cf63cf', event: '#ffbf00', control: '#ffab19',
    sensing: '#5cb1d6', operator: '#59c059', data: '#ff8c1a', procedures: '#ff6680'
};

/** 脚本的缩略图：顶上几块积木，一块一条色带，按嵌套缩进。 */
const scriptThumb = (blocks: Any[]): Promise<Blob> => {
    const byId = new Map<string, Any>(blocks.map(b => [b.id, b]));
    const rows: Array<{colour: string; depth: number}> = [];
    const walk = (id: string | null | undefined, depth: number): void => {
        let cur = id ? byId.get(id) : null;
        while (cur && rows.length < 7) {
            const prefix = String(cur.opcode).split('_')[0];
            rows.push({colour: CATEGORY_COLOURS[prefix] ?? '#0fbd8c', depth});
            const inner = cur.inputs?.SUBSTACK?.block;
            if (inner) {
                walk(inner, depth + 1);
            }
            cur = cur.next ? byId.get(cur.next) : null;
        }
    };
    const top = blocks.find(b => b.topLevel) ?? blocks[0];
    walk(top?.id, 0);
    const [canvas, ctx] = newCanvas();
    const h = 11;
    const total = rows.length * (h + 4) - 4;
    rows.forEach((row, i) => {
        ctx.fillStyle = row.colour;
        ctx.beginPath();
        ctx.roundRect(22 + row.depth * 12, (THUMB_H - total) / 2 + i * (h + 4), 70 + ((i * 37) % 40), h, 3);
        ctx.fill();
    });
    return canvasBlob(canvas);
};

/** 角色：.sprite3，缩略图是它现在穿的造型。 */
export const spriteUpload = async (targetId: string): Promise<BackpackUpload> => {
    if (isSourceReadOnly()) {
        throw new Error(t('这个作品只开放查看源码，不能保存到本机或导出'));
    }
    const target = targetById(targetId);
    if (!target || target.isStage) {
        throw new Error(t('找不到这个角色'));
    }
    const body: Blob = await engine.vm.exportSprite(targetId);
    const costume = target.getCostumes?.()[target.currentCostume];
    const thumbnail = costume?.asset ? await imageThumb(costume.asset.encodeDataURI()) : await scriptThumb([]);
    return {
        kind: 'sprite', name: displayName(target.sprite?.name ?? target.getName?.(), true),
        mime: 'application/zip', body: new Blob([body], {type: 'application/zip'}), thumbnail
    };
};

export const costumeUpload = async (targetId: string, index: number): Promise<BackpackUpload> => {
    const costume = targetById(targetId)?.getCostumes?.()[index];
    if (!costume?.asset) {
        throw new Error(t('找不到这个造型'));
    }
    const format = String(costume.dataFormat || costume.asset.dataFormat || 'png').toLowerCase();
    const mime = IMAGE_MIME[format] ?? 'image/png';
    return {
        kind: 'costume', name: displayName(costume.name), mime,
        body: new Blob([costume.asset.data], {type: mime}),
        thumbnail: await imageThumb(costume.asset.encodeDataURI())
    };
};

export const soundUpload = async (targetId: string, index: number): Promise<BackpackUpload> => {
    const sound = targetById(targetId)?.sprite?.sounds?.[index];
    if (!sound?.asset) {
        throw new Error(t('找不到这个声音'));
    }
    const format = String(sound.dataFormat || sound.asset.dataFormat || 'wav').toLowerCase();
    const mime = SOUND_MIME[format] ?? 'audio/x-wav';
    const data: Uint8Array = sound.asset.data;
    const bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    return {
        kind: 'sound', name: displayName(sound.name), mime,
        body: new Blob([bytes], {type: mime}), thumbnail: await soundThumb(bytes)
    };
};

/** 一串积木（VM 的积木对象数组，BLOCK_DRAG_END 给的就是它）。 */
export const scriptUpload = async (blocks: Any[], name: string): Promise<BackpackUpload> => ({
    kind: 'script', name, mime: 'application/json',
    body: new Blob([JSON.stringify(blocks)], {type: 'application/json'}),
    thumbnail: await scriptThumb(blocks)
});

/** 文件名后缀：先看地址，再按种类猜。 */
const extOf = (entry: BackpackEntry): string => {
    const fromUrl = /\.([a-z0-9]+)(?:[?#].*)?$/i.exec(entry.body ?? '')?.[1]?.toLowerCase();
    if (fromUrl) {
        return fromUrl;
    }
    return {sprite: 'sprite3', costume: 'png', sound: 'wav', script: 'json', folder: ''}[entry.kind];
};

/** 看内容认格式：地址不一定带后缀（宿主给的可能是不带后缀的地址），按内容认最稳。 */
const sniff = (bytes: ArrayBuffer): string | null => {
    const b = new Uint8Array(bytes.slice(0, 16));
    const head = String.fromCharCode(...b);
    if (b[0] === 0x89 && head.slice(1, 4) === 'PNG') return 'png';
    if (b[0] === 0xff && b[1] === 0xd8) return 'jpg';
    if (head.startsWith('GIF8')) return 'gif';
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'webm';
    if (head.slice(4, 8) === 'ftyp') return 'mp4';
    if (head.startsWith('RIFF')) return 'wav';
    if (head.startsWith('ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return 'mp3';
    if (/^\s*</.test(head)) return 'svg';
    return null;
};

const fileOf = async (entry: BackpackEntry): Promise<File> => {
    const bytes = await backpackBytes(entry);
    const ext = entry.kind === 'sprite' ? 'sprite3' : (sniff(bytes) ?? extOf(entry));
    const type = IMAGE_MIME[ext] ?? SOUND_MIME[ext] ?? '';
    return new File([bytes], `${entry.name || 'untitled'}.${ext}`, {type});
};

/** 现在在编辑的角色（舞台也算：造型就是背景）。 */
export const editingTargetId = (): string | null => engine.vm.editingTarget?.id ?? null;

/**
 * 把背包里的一件东西放进作品。
 * 角色加成新角色；造型、声音加给 targetId（不给就是正在编辑的那个）；脚本放进 targetId 的代码里。
 * 返回落到了谁身上，给调用方提示用。
 */
export interface PutOptions {
    targetId?: string | null;
    /** 脚本落在工作区的哪儿（工作区坐标）。 */
    at?: {x: number; y: number};
    /** 脚本放进哪一页；不给就是这个角色正在看的那页。 */
    page?: string | null;
}

export const putIntoProject = async (entry: BackpackEntry, options: PutOptions = {}): Promise<string> => {
    const kind = entry.kind as BackpackKind;
    if (kind === 'sprite') {
        await uploadSprite(await fileOf(entry));
        return entry.name;
    }
    const targetId = options.targetId ?? editingTargetId();
    const target = targetById(targetId);
    if (!target || !targetId) {
        throw new Error(t('请先选择角色'));
    }
    const who = target.isStage ? t('舞台') : displayName(target.sprite?.name, true);
    if (kind === 'costume') {
        await uploadCostume(await fileOf(entry), targetId);
        return who;
    }
    if (kind === 'sound') {
        await uploadSound(await fileOf(entry), targetId);
        return who;
    }
    const text = new TextDecoder().decode(await backpackBytes(entry));
    const parsed = JSON.parse(text);
    const pageId = options.page || currentFileOf(targetId) || rootFileId(targetId);
    // 兼容 Gandi 2 旧版代码框（{id, title, blocks: string[], blockElements: Record<id, Block>, x, y, ...}）（反馈 #728）
    const isFrame = parsed && !Array.isArray(parsed) && typeof parsed === 'object' &&
        parsed.blockElements && typeof parsed.blockElements === 'object';
    if (isFrame) {
        const frame = JSON.parse(JSON.stringify(parsed));
        if (options.at) {
            const dx = options.at.x - (Number(frame.x) || 0);
            const dy = options.at.y - (Number(frame.y) || 0);
            frame.x = options.at.x;
            frame.y = options.at.y;
            for (const block of Object.values(frame.blockElements as Record<string, Any>)) {
                if (block && block.topLevel) {
                    block.x = (Number(block.x) || 0) + dx;
                    block.y = (Number(block.y) || 0) + dy;
                }
            }
        }
        const added: {frameId?: string; blockIdMap?: Record<string, string>} | undefined =
            await engine.vm.shareFrameToTarget(frame, targetId);
        const ids = [
            ...(added?.frameId ? [added.frameId] : []),
            ...Object.values(added?.blockIdMap ?? {})
        ];
        if (ids.length) {
            claim(targetId, pageId, ids);
        }
        notifySourcesChanged();
        return who;
    }
    // Scratch 存的是数组；有的版本包一层 {blocks}
    const blocks: Any[] = Array.isArray(parsed) ? parsed : parsed?.blocks;
    if (!Array.isArray(blocks) || !blocks.length) {
        throw new Error(t('此脚本为空'));
    }
    if (options.at) {
        for (const block of blocks) {
            if (block.topLevel) {
                block.x = options.at.x;
                block.y = options.at.y;
                break;
            }
        }
    }
    const idMap: Record<string, string> | undefined = await engine.vm.shareBlocksToTarget(blocks, targetId);
    // 不登记到页上的脚本哪一页都不在（见 blocks/shareToSprite），规则照它：落点那页 → 正在看的 → 第一页
    const ids = idMap ? Object.values(idMap) : [];
    if (ids.length) {
        claim(targetId, pageId, ids);
    }
    notifySourcesChanged();
    return who;
};
