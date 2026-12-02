import {useSyncExternalStore} from 'react';
import {fileDock} from './followView';
import {getFileById, readFileBytes} from './gandiFiles';
import {mediaKindOf} from './mediaTypes';
import {t} from '@/i18n';
import {toast} from '@/ui/toast';
import {parseMidiWithReport} from '@/sound2/io/midiIn';
import {panelId} from '@/panels/registry';
import {registerPanelCloseGuard} from '@/dock/closeGuard';
import {preflightMedia} from './mediaPreflight';
import {engine} from '@/vm/engine';
import {costumeSourceId, readMediaBytes} from './mediaSource';

/** One active file per existing editor window. The role's own costumes/sounds stay in the VM. */
type MediaSource = {id: string; revision: number} | null;
let image: MediaSource = null;
let audio: MediaSource = null;
let video: MediaSource = null;
const listeners = new Set<() => void>();
const subscribe = (fn: () => void): (() => void) => { listeners.add(fn); return () => listeners.delete(fn); };
const publish = (): void => listeners.forEach(fn => fn());
export const onMediaSourceChanged = subscribe;

export const imageSource = (): MediaSource => image;
export const audioSource = (): MediaSource => audio;
export const videoSource = (): MediaSource => video;
export const useImageSource = (): MediaSource => useSyncExternalStore(subscribe, imageSource);
export const useAudioSource = (): MediaSource => useSyncExternalStore(subscribe, audioSource);
export const useVideoSource = (): MediaSource => useSyncExternalStore(subscribe, videoSource);

export type AudioMode = 'preview' | 'edit';
let audioMode: AudioMode = 'edit';
let audioModeGuard: ((mode: AudioMode) => Promise<boolean>) | undefined;
export const getAudioMode = (): AudioMode => audioMode;
export const useAudioMode = (): AudioMode => useSyncExternalStore(subscribe, getAudioMode);
export const registerAudioModeGuard = (guard: (mode: AudioMode) => Promise<boolean>): (() => void) => {
    audioModeGuard = guard;
    return () => { if (audioModeGuard === guard) audioModeGuard = undefined; };
};
let audioModeRequest = 0;
export const setAudioMode = async (mode: AudioMode): Promise<boolean> => {
    const request = ++audioModeRequest;
    if (mode === audioMode) return true;
    const source = audio;
    if (audioModeGuard && !await audioModeGuard(mode)) return false;
    if (audio !== source || request !== audioModeRequest) return false;
    audioMode = mode;
    publish();
    return true;
};

type MediaKind = 'image' | 'audio' | 'video';
const dirtyReaders: Partial<Record<MediaKind, () => boolean>> = {};
const externalRevisions = {image: 0, audio: 0, video: 0};
const loadedBytes = new Map<MediaKind, Uint8Array>();
export const registerMediaDirty = (kind: MediaKind, reader: () => boolean): (() => void) => {
    dirtyReaders[kind] = reader;
    return () => { if (dirtyReaders[kind] === reader) delete dirtyReaders[kind]; };
};
export const mediaExternalRevision = (kind: MediaKind): number => externalRevisions[kind];
export const useMediaExternalRevision = (kind: MediaKind): number =>
    useSyncExternalStore(subscribe, () => mediaExternalRevision(kind));
export const clearMediaExternalRevision = (kind: MediaKind): void => {
    externalRevisions[kind] = 0;
    const source = kind === 'image' ? image : kind === 'audio' ? audio : video;
    const bytes = source && readMediaBytes(source.id);
    if (bytes) loadedBytes.set(kind, bytes);
    publish();
};
let remoteWired = false;
const wireRemoteMedia = (): void => {
    if (remoteWired) return;
    remoteWired = true;
    engine.vm.runtime.on('GANDI_ASSET_UPDATE_FROM_SERVER', () => {
        for (const kind of ['image', 'audio', 'video'] as const) {
            const source = kind === 'image' ? image : kind === 'audio' ? audio : video;
            if (!source) continue;
            const bytes = readMediaBytes(source.id);
            if (!bytes || bytes === loadedBytes.get(kind)) continue;
            loadedBytes.set(kind, bytes);
            if (dirtyReaders[kind]?.()) {
                ++externalRevisions[kind];
            } else {
                externalRevisions[kind] = 0;
                const refreshed = {...source, revision: source.revision + 1};
                if (kind === 'image') image = refreshed;
                if (kind === 'audio') audio = refreshed;
                if (kind === 'video') video = refreshed;
            }
        }
        publish();
    });
};

/** Why we are asking: a switch keeps the tab, closing it throws the edits away. */
export type MediaLeave = 'switch' | 'close';

/**
 * Register before switching files; return false to keep the current unsaved document open.
 * The same guard answers both "open another file" and "close this panel" (see dock/closeGuard).
 */
const canLeave: Partial<Record<'image' | 'audio' | 'video', (why: MediaLeave) => boolean>> = {};
export const registerMediaLeaveGuard = (
    kind: 'image' | 'audio' | 'video', guard: (why: MediaLeave) => boolean
): (() => void) => {
    canLeave[kind] = guard;
    return () => { if (canLeave[kind] === guard) delete canLeave[kind]; };
};

/** Clear only when the user returns to a role asset; never delete or convert a file. */
export const clearMediaSource = (kind: 'image' | 'audio' | 'video'): void => {
    if (canLeave[kind] && !canLeave[kind]('switch')) return;
    ++openRequests[kind];
    if (kind === 'image') image = null;
    if (kind === 'audio') audio = null;
    if (kind === 'video') video = null;
    publish();
};

/**
 * Closing the window a media file is edited in throws away everything not saved yet.
 *
 * Only the following windows the files are actually opened into are guarded: a pinned
 * per-sprite window never holds a file source, and video is read-only so it has nothing
 * to lose (no guard is ever registered for it).
 */
registerPanelCloseGuard(panel => {
    const kind = panel === 'costumes' ? 'image' : panel === 'sounds' ? 'audio' : null;
    if (!kind) return true;
    if (canLeave[kind] && !canLeave[kind]('close')) return false;
    ++openRequests[kind];
    return true;
});

const openRequests = {image: 0, audio: 0, video: 0};

/**
 * 把角色的一张 GIF 造型当成「正在改的图片文件」打开：跟随的那块造型窗口就地进入帧编辑。
 *
 * 不换窗口、不做解码预检（它已经是一张在舞台上放着的造型）。手里还有没保存的别的文件时
 * 先问一句（和换文件同一个守卫）。返回有没有进去。
 */
export const openCostumeMedia = (targetId: string, costumeId: string): boolean => {
    const id = costumeSourceId(targetId, costumeId);
    if (image?.id === id) return true;
    const bytes = readMediaBytes(id);
    if (!bytes) return false;
    if (image && canLeave.image && !canLeave.image('switch')) return false;
    ++openRequests.image;
    loadedBytes.set('image', bytes);
    externalRevisions.image = 0;
    image = {id, revision: (image?.revision ?? 0) + 1};
    publish();
    return true;
};

/** 来源自己没了（造型被删、被拆开）：不问，直接退回角色的造型。 */
export const dropMediaSource = (kind: 'image' | 'audio' | 'video'): void => {
    ++openRequests[kind];
    if (kind === 'image') image = null;
    if (kind === 'audio') audio = null;
    if (kind === 'video') video = null;
    publish();
};

export const openMediaInEditor = async (
    fileId: string, kind: 'image' | 'audio' | 'video',
    options: {audioMode?: AudioMode; onUnsupported?: () => void} = {}
): Promise<void> => {
    wireRemoteMedia();
    const request = ++openRequests[kind];
    const dock = fileDock();
    if (!dock) {
        toast.warn(t('编辑器尚未就绪'));
        return;
    }
    const panel = kind === 'video' ? 'video' : panelId(kind === 'image' ? 'costumes' : 'sounds');
    const current = kind === 'image' ? image : kind === 'audio' ? audio : video;
    // Reopening the current source only focuses it; a revision reset would discard dirty edits.
    if (current?.id === fileId) {
        if (kind === 'audio') {
            const ext = getFileById(fileId)?.dataFormat.toLowerCase();
            if (!await setAudioMode(ext === 'mid' || ext === 'midi' ? 'edit' : options.audioMode ?? 'edit')) return;
            if (request !== openRequests[kind]) return;
        }
        dock.openBeside(panel, 'blocks');
        return;
    }
    const file = getFileById(fileId);
    const bytes = readFileBytes(fileId);
    if (!file || !bytes) {
        toast.warn(t('无法读取此文件'));
        return;
    }
    const ext = file.dataFormat.toLowerCase();
    if ((kind === 'image' && mediaKindOf(ext) !== 'image') ||
        (kind === 'audio' && mediaKindOf(ext) !== 'audio' && ext !== 'mid' && ext !== 'midi') ||
        (kind === 'video' && mediaKindOf(ext) !== 'video')) {
        toast.warn(t('不支持的文件格式'));
        options.onUnsupported?.();
        return;
    }
    if (kind === 'audio' && (ext === 'mid' || ext === 'midi')) {
        try {
            const parsed = parseMidiWithReport(bytes.buffer.slice(bytes.byteOffset,
                bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
            if (!parsed.score.tracks.length) throw new Error(t('没有可编辑的轨道'));
        } catch (error) {
            toast.warn(`MIDI 文件无法解析：${error instanceof Error ? error.message : String(error)}`);
            return;
        }
    }
    if (!(kind === 'audio' && (ext === 'mid' || ext === 'midi'))) {
        try {
            await preflightMedia(bytes, ext, kind);
        } catch {
            if (request === openRequests[kind]) {
                toast.warn(t('不支持的文件格式'));
                options.onUnsupported?.();
            }
            return;
        }
    }
    // A newer click or a changed/deleted asset must not be replaced by this stale decode.
    if (request !== openRequests[kind] || readFileBytes(fileId) !== bytes) return;
    const previous = kind === 'image' ? image : kind === 'audio' ? audio : video;
    if (previous?.id !== fileId && canLeave[kind] && !canLeave[kind]('switch')) return;
    loadedBytes.set(kind, bytes);
    externalRevisions[kind] = 0;
    const source = {id: fileId, revision: (previous?.revision ?? 0) + 1};
    if (kind === 'image') image = source;
    if (kind === 'audio') {
        audio = source;
        audioMode = ext === 'mid' || ext === 'midi' ? 'edit' : options.audioMode ?? 'edit';
    }
    if (kind === 'video') video = source;
    publish();
    // Existing costumes/sounds windows, not additional media panel kinds.
    // Reuse the following window. A pinned role-specific window is unaffected.
    dock.openBeside(panel, 'blocks');
};
