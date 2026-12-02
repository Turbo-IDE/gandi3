/**
 * 创意工坊（gandi.kuke.ink/community）：「获取更多」的链接，和把主题 / 布局交给工坊发布页的那段交接。
 *
 * 工坊只下载、不安装（插件是任意代码），所以编辑器这边只有跳转，没有从工坊装东西的路。
 *
 * 分享的交接：点「分享到创意工坊」时开一个发布页窗口（`/community/new?from=editor&kind=…`），
 * 发布页加载好后向 opener 发「准备好了」，带一个它自己生成的随机 nonce；编辑器只认工坊 origin、
 * 只认自己开的那个窗口发来的，回一份表单草稿 —— 文件文本、名字、预览图 —— 目标 origin 写死成工坊。
 * 发布页把它当成用户自己选的文件走一遍同样的检查，声明照样要勾，发布照样要点。
 * 没登录时发布页先把草稿存起来再去登录；万一回来时还没拿到（比如登录页切断了 opener），
 * 编辑器在超时之前对每一次「准备好了」都会再回一份。
 *
 * 开发时用 `VITE_GANDI_WORKSHOP` 指本地工坊（website/feedback-app 的 dev，默认 http://localhost:5176）。
 */

import {toast} from './toast';
import {openWindow} from './openWindow';
import {t} from '@/i18n';

const ORIGIN = (() => {
    const raw = (import.meta.env.VITE_GANDI_WORKSHOP ?? '').trim();
    try {
        return raw ? new URL(raw).origin : 'https://gandi.kuke.ink';
    } catch {
        return 'https://gandi.kuke.ink';
    }
})();

export type WorkshopKind = 'theme' | 'plugin' | 'layout';

/** 工坊列表页，按种类筛好。 */
export const workshopListURL = (kind: WorkshopKind): string =>
    `${ORIGIN}/community/?q=${encodeURIComponent(`type:${kind}`)}`;

/** 新标签页打开工坊列表；不留 opener。 */
export const openWorkshopList = (kind: WorkshopKind): void => {
    window.open(workshopListURL(kind), '_blank', 'noopener,noreferrer');
};

export interface WorkshopDraft {
    kind: 'theme' | 'layout';
    name: string;
    file: {name: string; text: string};
    /** PNG；生成不了就是空的，发布页会请用户自己截一张。 */
    previews: Blob[];
}

const READY = 'gandi-workshop:ready';
const HANDOFF = 'gandi-editor:handoff';
const RECEIVED = 'gandi-workshop:received';
/** 够走一趟登录。 */
const WAIT_MS = 15 * 60 * 1000;

const isNonce = (v: unknown): v is string => typeof v === 'string' && /^[\w-]{16,64}$/.test(v);

/**
 * 开发布页并把草稿交过去。必须在点击里同步调用（否则会被拦截弹窗），
 * 草稿本身可以慢慢准备：`prepare` 在开窗之后才跑。
 */
export const shareToWorkshop = (kind: WorkshopDraft['kind'], prepare: () => Promise<WorkshopDraft>): void => {
    // 不能 noopener：发布页要靠 opener 跟这边说话。工坊是自家站点。
    const win = openWindow(`${ORIGIN}/community/new?from=editor&kind=${kind}`);
    if (!win) {
        toast.warn(t('浏览器拦截了新窗口，请允许本站打开弹出窗口后重试'));
        return;
    }
    const draft = prepare();
    draft.catch((err: Error) => toast.error(t('无法准备分享内容：{message}', {message: err.message})));

    let done = false;
    const stop = (): void => {
        done = true;
        window.removeEventListener('message', onMessage);
        window.clearTimeout(timer);
    };
    const onMessage = (e: MessageEvent): void => {
        if (done || e.origin !== ORIGIN || e.source !== win) {
            return;
        }
        const data = e.data as {type?: unknown; nonce?: unknown} | null;
        if (!data || typeof data !== 'object' || !isNonce(data.nonce)) {
            return;
        }
        if (data.type === RECEIVED) {
            stop();
            return;
        }
        if (data.type !== READY) {
            return;
        }
        const nonce = data.nonce;
        void draft.then(d => {
            if (!done && !win.closed) {
                win.postMessage({type: HANDOFF, nonce, ...d}, ORIGIN);
            }
        }, () => undefined);
    };
    const timer = window.setTimeout(stop, WAIT_MS);
    window.addEventListener('message', onMessage);
};
