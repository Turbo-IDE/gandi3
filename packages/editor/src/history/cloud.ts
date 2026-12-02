/*
 * 版本历史里宿主那两类：云端版本、发布记录（GandiClientBridge.history）。
 *
 * 列表按需拉（面板打开、作品文档变了），拉一页 50 个就够：再往前的版本少有人翻。
 * 云端版本只手动传（「存到云端」）：每个都是一份完整的作品文件，定期自动传对服务端压力太大（2026-11-06 定的）。
 */
import {clientBridge, type HostCloudVersion, type HostHistory, type HostRelease} from '@/client/mode';
import {t} from '@/i18n';

const host = (): HostHistory | null => {
    const h = clientBridge()?.history;
    return h && h.available() ? h : null;
};

export const hasCloud = (): boolean => !!host();
export const hasReleases = (): boolean => !!host()?.listReleases;

interface CloudState {
    cloud: HostCloudVersion[];
    releases: HostRelease[];
    loading: boolean;
    error: string | null;
    loaded: boolean;
}

let state: CloudState = {cloud: [], releases: [], loading: false, error: null, loaded: false};
const listeners = new Set<() => void>();
const announce = (): void => listeners.forEach(fn => fn());

export const onCloudChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const cloudState = (): CloudState => state;

let inflight: Promise<void> | null = null;
let hooked = false;

/** 重新拉一遍。面板打开时调；正在拉就等同一次。 */
export const refreshCloud = (): Promise<void> => {
    const h = host();
    if (!hooked) {
        hooked = true;
        clientBridge()?.history?.onDocumentChanged?.(() => {
            state = {cloud: [], releases: [], loading: false, error: null, loaded: false};
            announce();
            void refreshCloud();
        });
    }
    if (!h) {
        if (state.loaded || state.cloud.length || state.releases.length) {
            state = {cloud: [], releases: [], loading: false, error: null, loaded: true};
            announce();
        }
        return Promise.resolve();
    }
    if (inflight) return inflight;
    state = {...state, loading: true, error: null};
    announce();
    inflight = (async () => {
        try {
            const [cloud, releases] = await Promise.all([
                h.listCloud(1),
                h.listReleases ? h.listReleases(1) : Promise.resolve({items: [], total: 0})
            ]);
            state = {cloud: cloud.items, releases: releases.items, loading: false, error: null, loaded: true};
        } catch (error) {
            state = {...state, loading: false, loaded: true,
                error: error instanceof Error ? error.message : String(error)};
        } finally {
            inflight = null;
            announce();
        }
    })();
    return inflight;
};

/** 把一份 .sb3 存成云端版本 */
export const saveToCloud = async (sb3: ArrayBuffer, desc: string, auto: boolean, at = Date.now()): Promise<HostCloudVersion> => {
    const h = host();
    if (!h) throw new Error(t('此作品尚未保存到云端，暂无云端版本'));
    const made = await h.saveCloud({sb3, desc: desc || t('自动创建的版本'), auto, at});
    state = {...state, cloud: [made, ...state.cloud.filter(c => c.id !== made.id)]};
    announce();
    return made;
};

export const deleteFromCloud = async (id: string): Promise<void> => {
    const h = host();
    if (!h) return;
    await h.deleteCloud(id);
    state = {...state, cloud: state.cloud.filter(c => c.id !== id)};
    announce();
};

export const cloudBytes = (id: string): Promise<ArrayBuffer> => {
    const h = host();
    if (!h) return Promise.reject(new Error(t('没有云端版本')));
    return h.loadCloud(id);
};

export const releaseBytes = (id: string): Promise<ArrayBuffer> => {
    const h = host();
    if (!h?.loadRelease) return Promise.reject(new Error(t('没有发布记录')));
    return h.loadRelease(id);
};
