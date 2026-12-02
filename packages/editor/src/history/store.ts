/*
 * 版本历史面板读的那一份：本机版本（restore/store）、云端版本和发布记录（cloud.ts）合成一张表，
 * 新的在前。缩略图按需从 IndexedDB 取成 objectURL，留着复用。
 */
import {useEffect, useState} from 'react';
import {onRestorePointsChanged, restorePoints, restorePointThumb, type RestorePointInfo} from '@/restore/store';
import {cloudState, onCloudChanged} from './cloud';
import {onPreviewChanged, previewBusy, previewing} from './preview';
import type {Version} from './types';

const thumbs = new Map<string, string | null>();
const thumbListeners = new Set<() => void>();

const thumbOf = (id: string): string | undefined => {
    if (thumbs.has(id)) return thumbs.get(id) ?? undefined;
    thumbs.set(id, null);
    void restorePointThumb(id).then(blob => {
        if (!blob) return;
        thumbs.set(id, URL.createObjectURL(blob));
        thumbListeners.forEach(fn => fn());
    }).catch(() => undefined);
    return undefined;
};

const fromLocal = (row: RestorePointInfo): Version => ({
    id: row.id,
    source: 'local',
    kind: row.kind,
    at: row.at,
    // 老还原点的 label 有时是一句说明（「AI：…」），只有手动的才当名字
    name: row.kind === 'manual' ? row.label || undefined : undefined,
    summary: row.summary || row.label || '',
    changes: row.changes ?? [],
    size: row.size,
    thumb: row.hasThumb ? thumbOf(row.id) : undefined,
    starred: row.starred,
    inCloud: !!row.cloudId
});

export const useVersions = (): Version[] => {
    const [, bump] = useState(0);
    useEffect(() => {
        const fn = (): void => bump(n => n + 1);
        const offs = [onRestorePointsChanged(fn), onCloudChanged(fn), onPreviewChanged(fn)];
        thumbListeners.add(fn);
        return () => {
            offs.forEach(off => off());
            thumbListeners.delete(fn);
        };
    }, []);
    const {cloud, releases} = cloudState();
    const list: Version[] = [
        ...restorePoints().map(fromLocal),
        ...cloud.map((c): Version => ({
            id: c.id, source: 'cloud', kind: c.auto ? 'auto' : 'manual', at: c.at,
            name: c.auto ? undefined : c.desc || undefined, summary: c.desc, changes: [], author: c.author
        })),
        ...releases.map((r): Version => ({
            id: r.id, source: 'release', kind: 'release', at: r.at, summary: '',
            release: {version: r.version, notes: r.notes}, changes: []
        }))
    ];
    return list.sort((a, b) => b.at - a.at);
};

export const usePreview = (): ReturnType<typeof previewing> => {
    const [, bump] = useState(0);
    useEffect(() => onPreviewChanged(() => bump(n => n + 1)), []);
    return previewing();
};

export const usePreviewBusy = (): boolean => {
    const [, bump] = useState(0);
    useEffect(() => onPreviewChanged(() => bump(n => n + 1)), []);
    return previewBusy();
};
