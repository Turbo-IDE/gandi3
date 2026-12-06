/**
 * 把当前作品送到 TurboShare（turboshare.org.uk）发布。
 *
 * 和 Turbo-IDE 的 `upload-to-workshop.js` 同一条路子：开一个发布页弹窗，页面加载好后
 * 发「准备好了」，编辑器把打包好的 .sb3、封面和 project.json 递过去。弹窗不能 noopener
 * ——发布页要靠 opener 跟这边说话；信任门是那条「准备好了」消息，目标 origin 用 `*`。
 *
 * 打包走引擎自己的 {@link engine.snapshotProject} / {@link engine.snapshotFiles}，和「保存
 * 到电脑」同一份内容；封面用 {@link engine.captureCover}（拿不到时退回渲染器画布）。
 */

import JSZip from 'jszip';
import {engine} from '@/vm/engine';
import {toast} from './toast';
import {t} from '@/i18n';

const WORKSHOP_UPLOAD_URL = 'https://turboshare.org.uk/#upload';

/** 等发布页「准备好了」这么久；到点撤掉监听，别让它一直挂着。 */
const READY_TIMEOUT_MS = 5 * 60 * 1000;

export interface UploadOptions {
    /** 随作品一起送过去的名字。 */
    projectTitle?: string;
    /** 弹窗成功打开后调用一次。 */
    onOpened?: () => void;
}

/** 封面：引擎按舞台比例拍一张；舞台面板没挂载过时退回渲染器画布。 */
const captureThumbnail = (): string | null => {
    try {
        const cover = engine.captureCover();
        if (cover) {
            return cover;
        }
    } catch {
        // 落到下面的兜底
    }
    try {
        const canvas = engine.vm.renderer?.canvas as HTMLCanvasElement | undefined;
        return canvas ? canvas.toDataURL('image/png') : null;
    } catch {
        return null;
    }
};

/**
 * 从一份 .sb3 里取出 project.json（发布页要的是对象）。
 *
 * 复用 {@link engine.snapshotProject} 那一份打包结果，不再单独跑一遍 snapshotFiles
 * ——同一份作品序列化两次，大作品上等于把打包开销翻倍。
 */
const readProjectJson = async (sb3ArrayBuffer: ArrayBuffer): Promise<unknown> => {
    try {
        const zip = await JSZip.loadAsync(sb3ArrayBuffer);
        const entry = zip.file('project.json');
        if (entry) {
            return JSON.parse(await entry.async('string'));
        }
    } catch (err) {
        console.warn('Could not read project.json:', err);
    }
    return null;
};

/**
 * 打开 TurboShare 发布页并把打包好的作品递过去。
 *
 * 必须在点击里同步调用（否则会被拦截弹窗）——开窗在前，打包在后。
 *
 * @returns true 当作品已经交给弹窗。
 */
export const uploadProjectToWorkshop = async ({projectTitle, onOpened}: UploadOptions = {}): Promise<boolean> => {
    try {
        const popupWidth = 1100;
        const popupHeight = 720;
        const popupLeft = Math.max(0, Math.round((window.screen.availWidth - popupWidth) / 2));
        const popupTop = Math.max(0, Math.round((window.screen.availHeight - popupHeight) / 2));
        const popupFeatures = [
            'popup=1',
            `width=${popupWidth}`,
            `height=${popupHeight}`,
            `left=${popupLeft}`,
            `top=${popupTop}`,
            'resizable=yes',
            'scrollbars=yes'
        ].join(',');
        const workshopTab = window.open(WORKSHOP_UPLOAD_URL, 'mw-turboshare-upload', popupFeatures);

        if (!workshopTab) {
            toast.warn(t('浏览器拦截了新窗口，请允许本站打开弹出窗口后重试'));
            return false;
        }
        onOpened?.();

        const title = projectTitle || t('未命名作品');

        // 打包：.sb3 一份、封面一张；project.json 从同一份 .sb3 里取，不再单独序列化。
        const thumbDataUrl = captureThumbnail();
        const sb3Blob = await engine.snapshotProject();
        const sb3ArrayBuffer = await sb3Blob.arrayBuffer();
        const projectJson = await readProjectJson(sb3ArrayBuffer);

        let hasSent = false;
        let timer = 0;
        const stop = (): void => {
            window.removeEventListener('message', messageListener);
            if (timer) {
                window.clearTimeout(timer);
            }
        };
        const messageListener = (event: MessageEvent): void => {
            if (hasSent) {
                return;
            }
            // 弹窗被关掉/跳走了：撤掉监听，别一直挂着。
            if (workshopTab.closed) {
                stop();
                return;
            }
            if (event.source !== workshopTab) {
                return;
            }
            const data = event.data as {type?: unknown} | null;
            if (!data || data.type !== 'DANV_WORKSHOP_READY') {
                return;
            }
            hasSent = true;
            const payload: Record<string, unknown> = {
                type: 'DANV_IMPORT_PROJECT',
                title,
                sb3Buffer: sb3ArrayBuffer,
                fileName: `${title}.sb3`,
                thumbDataUrl
            };
            if (projectJson) {
                payload.projectJson = projectJson;
            }
            workshopTab.postMessage(payload, '*', [sb3ArrayBuffer]);
            stop();
        };
        window.addEventListener('message', messageListener);
        // 到点还没等到「准备好了」就收摊；用户之后再回来上传会重新开窗、重新挂监听。
        timer = window.setTimeout(stop, READY_TIMEOUT_MS);
        return true;
    } catch (error) {
        console.error('Loi khi xuat file du an:', error);
        toast.error(t('无法打包作品：{message}', {message: (error as Error).message}));
        return false;
    }
};

export default uploadProjectToWorkshop;