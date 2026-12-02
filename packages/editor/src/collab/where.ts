/**
 * "我在哪"：给跳转 / 跟随用的位置快照（REQ-PRE-2/3）。
 *
 * 发出去的是能在别人那边还原的东西 —— 全是 id，不是下标，不是屏幕坐标：
 *  - 正在编辑的角色、它当前的积木页；
 *  - 造型 / 声音编辑器开着哪一张（按条目 id，别人那边的下标可能不同）；
 *  - 焦点在哪个画面上（collab/surfaces 的 key），以及那个画面视口中心的文档坐标和缩放；
 *  - 布局（只在有人跟随我时才发：布局 JSON 不小，平时没人要）。
 */
import {engine} from '@/vm/engine';
import {currentFileOf, onCurrentFileChanged} from '@/files/currentFile';
import {currentAsset, onCurrentAssetChanged} from '@/files/currentAsset';
import {fileDock, isShown, followerFileId, getWhereFile, onWhereFileChanged} from '@/files/followView';
import {imageSource, audioSource, videoSource, onMediaSourceChanged, getAudioMode} from '@/files/mediaOpen';
import {allSurfaces, surfaceAt} from './surfaces';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface Where {
    /** 编辑器所在场景；同一个跨场景角色也可能出现在多个场景里。 */
    scene?: string | null;
    target: string | null;
    page: string | null;
    costume: string | null;
    sound: string | null;
    /**
     * 我这个窗口里开着的代码文件（Gandi 文件 id）：焦点在哪个文件视图里就是哪个，没有焦点记录时取
     * 屏幕上看得见的（先跟随窗口，再工作区那一组里钉住的标签）。没开文件时是 null。
     */
    file?: string | null;
    /** Explicit media editor destination; absent for ordinary file preview/text. */
    mediaEditor?: 'image' | 'audio' | 'video' | null;
    /** Audio preview/editor destination only; playback state is intentionally local. */
    audioMode?: 'preview' | 'edit';
    /** 跟随窗口里正预览的文件（在看积木就是 null）：别人跟随我时，他的跟随窗口也要换成这个。 */
    follower?: string | null;
    /** 最后一次指针停留的画面 */
    focus: string | null;
    /** 焦点画面视口中心（文档坐标）和缩放比（屏幕像素 / 文档单位） */
    view: {x: number; y: number; scale: number} | null;
    /** 焦点画面自己定义的视口状态（有 getViewState 的画面才有） */
    viewState?: unknown;
    /**
     * 编辑器自己的"在哪一页"：声音编辑器是在列表还是编辑器里、开着哪个片段的钢琴卷帘。
     * 按编辑器分（'sound' …），值由编辑器自己定义。
     */
    pages: Record<string, unknown>;
}

const idAt = (list: Any[] | undefined, index: number): string | null => {
    const item = list?.[index];
    return item?.id ? String(item.id) : null;
};

let focus: string | null = null;
let focusedFileHost: HTMLElement | null = null;

const mediaWhere = (): {fileId: string; kind: 'image' | 'audio' | 'video'} | null => {
    const dock = fileDock();
    if (!dock) return null;
    const candidates = [
        {kind: 'image' as const, panel: 'costumes', source: imageSource(), selector: '.paint-panel'},
        {kind: 'audio' as const, panel: 'sounds', source: audioSource(), selector: '.s2-shell'},
        {kind: 'video' as const, panel: 'video', source: videoSource(), selector: '.video-editor'}
    ].filter(entry => entry.source && isShown(dock.layout, entry.panel));
    if (focusedFileHost?.isConnected && focusedFileHost.getClientRects().length) {
        const match = candidates.find(entry => focusedFileHost?.matches(entry.selector) &&
            focusedFileHost.dataset.fileId === entry.source?.id);
        return match?.source ? {fileId: match.source.id, kind: match.kind} : null;
    }
    const match = candidates[0];
    return match?.source ? {fileId: match.source.id, kind: match.kind} : null;
};

/* ---- 编辑器内部的页（列表 / 编辑器 / 某个片段），发出去给跟随用 ---- */

const pages: Record<string, unknown> = {};
const pageListeners = new Set<() => void>();
const pageAppliers = new Map<string, (state: unknown) => void>();

/** 编辑器报告自己现在在哪一页（每次变都报）。 */
export const reportEditorPage = (editor: string, state: unknown): void => {
    if (JSON.stringify(pages[editor]) === JSON.stringify(state)) {
        return;
    }
    pages[editor] = state;
    pageListeners.forEach(fn => fn());
};

/** 编辑器登记"怎么翻到某一页"：跟随时按对方的页翻过去。返回注销。 */
export const registerEditorPage = (editor: string, apply: (state: unknown) => void): (() => void) => {
    pageAppliers.set(editor, apply);
    /*
     * 跟随中这个编辑器才挂出来（布局刚换成对方的、页签刚切过来）：对方的页早就到了，不会再发一遍，
     * 挂上的这一刻按最近收到的那份翻过去。
     */
    if (pendingPages && editor in pendingPages) {
        const want = pendingPages[editor];
        queueMicrotask(() => pageAppliers.get(editor) === apply && apply(want));
    }
    return () => {
        if (pageAppliers.get(editor) === apply) {
            pageAppliers.delete(editor);
        }
    };
};

/*
 * 跟随结束时要还原的东西（编辑器借来的界面状态，比如画板的侧栏开合）。
 */
const releasers = new Set<() => void>();

/** 登记"跟随结束时还原"，返回注销。 */
export const onFollowEnd = (fn: () => void): (() => void) => {
    releasers.add(fn);
    return () => releasers.delete(fn);
};

/** 跟随结束（follow.ts 调）。 */
export const endFollowBorrowing = (): void => {
    pendingPages = null;
    releasers.forEach(fn => fn());
};

/** 把对方的编辑器页落到本地（跟随 / 跳转时）。 */
/** 跟随中最近收到的对方的编辑器页（给之后才挂出来的编辑器用）；不跟随时是 null。 */
let pendingPages: Record<string, unknown> | null = null;

export const applyEditorPages = (want: Record<string, unknown> | undefined): void => {
    pendingPages = want ? {...want} : pendingPages;
    for (const [editor, state] of Object.entries(want ?? {})) {
        if (JSON.stringify(pages[editor]) !== JSON.stringify(state)) {
            pageAppliers.get(editor)?.(state);
        }
    }
};

/** 指针移到某个画面上就记下来（cursors 调）。 */
export const noteFocus = (clientX: number, clientY: number): void => {
    focusedFileHost = document.elementFromPoint(clientX, clientY)?.closest<HTMLElement>(
        '.paint-panel, .s2-shell, .video-editor, .gf'
    ) ?? null;
    const s = surfaceAt(clientX, clientY);
    if (s) {
        focus = s.key;
    }
};

/** 画面视口中心的文档坐标、缩放。 */
const viewOf = (key: string | null): Where['view'] => {
    if (!key) {
        return null;
    }
    const s = allSurfaces().find(x => x.key === key && x.host.isConnected);
    if (!s) {
        return null;
    }
    const r = s.host.getBoundingClientRect();
    if (!r.width || !r.height) {
        return null;
    }
    const c = s.toDoc(r.left + r.width / 2, r.top + r.height / 2);
    const d = s.toDoc(r.left + r.width / 2 + 100, r.top + r.height / 2);
    if (!c || !d) {
        return null;
    }
    const scale = 100 / Math.max(1e-6, Math.hypot(d.x - c.x, d.y - c.y));
    return {x: Math.round(c.x * 100) / 100, y: Math.round(c.y * 100) / 100, scale: Math.round(scale * 1000) / 1000};
};

const viewStateOf = (key: string | null): unknown => {
    if (!key) {
        return undefined;
    }
    const s = allSurfaces().find(x => x.key === key && x.host.isConnected);
    return s?.getViewState?.();
};

export const readWhere = (): Where => {
    const t = engine.vm.editingTarget;
    const target = t?.id ?? null;
    const media = mediaWhere();
    return {
        scene: engine.vm.getEditingSceneId?.() ?? null,
        target,
        page: target ? currentFileOf(target) || null : null,
        costume: target ? idAt(t.getCostumes?.(), currentAsset(target, 'costume')) : null,
        sound: target ? idAt(t.getSounds?.(), currentAsset(target, 'sound')) : null,
        file: media?.fileId ?? getWhereFile(),
        mediaEditor: media?.kind ?? null,
        audioMode: media?.kind === 'audio' ? getAudioMode() : undefined,
        follower: followerFileId(),
        focus: media ? null : focus,
        view: media ? null : viewOf(focus),
        viewState: media ? undefined : viewStateOf(focus),
        pages: media ? {} : {...pages}
    };
};

/** 位置可能变了的信号（换角色、换页、换造型 / 声音）。 */
export const onWhereChanged = (fn: () => void): (() => void) => {
    pageListeners.add(fn);
    const offs = [onCurrentFileChanged(fn), onCurrentAssetChanged(fn), onWhereFileChanged(fn),
        onMediaSourceChanged(fn), () => pageListeners.delete(fn)];
    engine.vm.on('targetsUpdate', fn);
    engine.vm.on('SCENES_UPDATE', fn);
    return () => {
        offs.forEach(off => off());
        engine.vm.off('targetsUpdate', fn);
        engine.vm.off('SCENES_UPDATE', fn);
    };
};
