import {engine} from '@/vm/engine';
import {t} from '@/i18n';
import {allowTakeOut} from '@/client/sourcePolicy';

/**
 * 把角色的造型当动画帧,录成一段 WebM 下载下来。
 *
 * 每帧按旋转中心对到舞台中心(跟角色在舞台上出现的方式一致),铺到一张 480×360
 * 的画布上,用 canvas.captureStream 手动逐帧喂给 MediaRecorder。用 WebM 是因为
 * 它是浏览器原生的,不用带 GIF 编码库;帧率跟时间轴一致。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const STAGE_W = 480;
const STAGE_H = 360;

const sleep = (ms: number): Promise<void> => new Promise(res => window.setTimeout(res, ms));

const download = (blob: Blob, name: string): void => {
    if (!allowTakeOut()) {
        return;
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};

/**
 * 一帧：图、旋转中心，以及把图摆到舞台上要用的两样换算。
 *
 * 旋转中心是造型自己的坐标：位图是像素（高清位图一像素只有舞台半格），矢量是 SVG 用户
 * 坐标 —— 而 `<img>` 画出来的原点是 viewBox 的左上角，不是用户坐标的 (0, 0)。跟洋葱皮
 * 一样，两样都不带的话，viewBox 不从原点起的矢量会画偏、高清位图会画成两倍大。
 */
interface Frame {
    img: HTMLImageElement;
    rcx: number;
    rcy: number;
    /** bitmapResolution；矢量是 1。 */
    res: number;
    /** 矢量的 viewBox 原点；位图是 (0, 0)。 */
    ox: number;
    oy: number;
}

const viewBoxOrigin = (r: Any): [number, number] => {
    try {
        const text: string = r.asset?.decodeText?.() ?? '';
        const m = /<svg[^>]*\sviewBox\s*=\s*["']\s*([^"']+?)\s*["']/i.exec(text);
        const nums = m ? m[1].split(/[\s,]+/).map(Number) : [];
        if (nums.length === 4 && nums.every(Number.isFinite)) {
            return [nums[0], nums[1]];
        }
    } catch {
        // 读不出就当从原点起。
    }
    return [0, 0];
};

const loadFrames = async (records: Any[]): Promise<Frame[]> => {
    const frames = await Promise.all(records.map(async r => {
        if (!r.asset) {
            return null;
        }
        const img = new Image();
        img.src = r.asset.encodeDataURI();
        try {
            await img.decode();
        } catch {
            // 解码不了(极少)就跳过这帧,别卡住整段导出。
            return null;
        }
        const vector = r.dataFormat === 'svg';
        const [ox, oy] = vector ? viewBoxOrigin(r) : [0, 0];
        return {
            img, rcx: r.rotationCenterX ?? 0, rcy: r.rotationCenterY ?? 0,
            res: vector ? 1 : (r.bitmapResolution ?? 1), ox, oy
        };
    }));
    return frames.filter((f): f is Frame => f !== null);
};

export const canRecord = (): boolean =>
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function';

/**
 * 录一段。
 *
 * `indices` 是要录哪几张（造型在角色里的下标，按给的顺序录）—— 造型条现在是
 * 按文件夹分层的，导出的该是**当时看得见的那一列**，而不是整个角色。不给就还
 * 是全部。
 */
export const exportAnimation = async (
    targetId: string, fps: number, indices?: number[]
): Promise<boolean> => {
    if (!canRecord()) {
        return false;
    }
    const target = engine.vm.runtime.getTargetById(targetId) as Any;
    const all: Any[] = target?.getCostumes?.() ?? [];
    const records = indices ? indices.map(i => all[i]).filter(Boolean) : all;
    if (records.length < 2) {
        return false;
    }
    const frames = await loadFrames(records);
    if (frames.length < 2) {
        return false;
    }

    const canvas = document.createElement('canvas');
    canvas.width = STAGE_W;
    canvas.height = STAGE_H;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        return false;
    }

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const stream = (canvas as any).captureStream(0);
    const track = stream.getVideoTracks()[0];
    const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';
    const recorder = new MediaRecorder(stream, {mimeType: mime});
    const chunks: BlobPart[] = [];
    recorder.ondataavailable = e => {
        if (e.data.size > 0) {
            chunks.push(e.data);
        }
    };
    const stopped = new Promise<void>(res => {
        recorder.onstop = () => res();
    });

    const step = 1000 / Math.max(1, Math.min(60, fps));
    recorder.start();
    for (const frame of frames) {
        ctx.clearRect(0, 0, STAGE_W, STAGE_H);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, STAGE_W, STAGE_H);
        // 旋转中心对到舞台中心：图的左上角在 (中心 − (旋转中心 − 原点) / 分辨率)，尺寸也按分辨率折。
        const k = 1 / frame.res;
        ctx.drawImage(
            frame.img,
            (STAGE_W / 2) - ((frame.rcx - frame.ox) * k),
            (STAGE_H / 2) - ((frame.rcy - frame.oy) * k),
            frame.img.naturalWidth * k,
            frame.img.naturalHeight * k
        );
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (track as any).requestFrame?.();
        // eslint-disable-next-line no-await-in-loop
        await sleep(step);
    }
    recorder.stop();
    await stopped;

    download(new Blob(chunks, {type: 'video/webm'}), `${target.getName?.() ?? t('动画')}.webm`);
    return true;
};
