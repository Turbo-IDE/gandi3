/*
 * 预览一个旧版本：当前作品先在内存里收好，那个版本载进编辑器给人看；「回到当前」把收好的那份
 * 原样放回去，「还原到此版本」把收好的那份存成「还原前」版本、留下正在看的这一份。
 *
 * 预览期间（previewing() 为真）：不自动存版本（restore/store 的 setHistorySuspended）、不保存作品
 * （App 的保存入口问 previewing()）、协作房间里不让开始。作品身份不变（keepProjectIdentityOnce），
 * CLI 的绑定接着能用。
 */
import {engine} from '@/vm/engine';
import {t} from '@/i18n';
import {toast} from '@/ui/toast';
import {getCollabState} from '@/collab/session';
import {createOperation, keepProjectIdentityOnce} from '@/agent/operation';
import {makeZip} from '@/library/zip';
import {loadedExtensions, reinstallExtensions, restorePointBytes, restorePointExtensions, saveFilesAsVersion,
    setHistorySuspended} from '@/restore/store';
import {cloudBytes, releaseBytes} from './cloud';
import {diffProjects, projectInfo} from './local';
import type {TargetChange, Version} from './types';

interface Stash {
    files: Record<string, Uint8Array>;
    extensions: Record<string, string>;
    thumb: Blob | null;
    dirty: boolean;
}

interface Previewing {
    version: Version;
    /** 和当前作品相比（从当前到这个版本） */
    changes: TargetChange[];
}

let stash: Stash | null = null;
let current: Previewing | null = null;
let busy = false;
const listeners = new Set<() => void>();
const announce = (): void => listeners.forEach(fn => fn());

export const onPreviewChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const previewing = (): Previewing | null => current;
export const previewBusy = (): boolean => busy;

/** App 交过来的「有没有没存的改动」，回到当前时照原样放回去 */
let dirtyHooks: {isDirty: () => boolean; reset: () => void} | null = null;
export const setPreviewDirtyHooks = (hooks: {isDirty: () => boolean; reset: () => void}): void => {
    dirtyHooks = hooks;
};

const stageThumb = async (): Promise<Blob | null> => {
    const url = engine.captureStage?.(160, 120);
    return url ? (await fetch(url)).blob() : null;
};

/** 一个版本的 .sb3 字节，从它来的地方取 */
export const bytesOf = (v: Version): Promise<ArrayBuffer> => {
    if (v.source === 'cloud') return cloudBytes(v.id);
    if (v.source === 'release') return releaseBytes(v.id);
    return restorePointBytes(v.id);
};

const copyFiles = (files: Record<string, Uint8Array>): Record<string, Uint8Array> =>
    Object.fromEntries(Object.entries(files).map(([name, bytes]) => [name, bytes.slice()]));

const load = async (bytes: ArrayBuffer, extensions?: Record<string, string>): Promise<void> => {
    keepProjectIdentityOnce();
    await engine.loadProject(bytes);
    if (extensions) {
        const context = createOperation();
        try {
            await reinstallExtensions(extensions, context, () => context.check());
        } finally {
            context.dispose();
        }
    }
};

const run = async (work: () => Promise<void>): Promise<void> => {
    if (busy) return;
    busy = true;
    announce();
    try {
        await work();
    } finally {
        busy = false;
        announce();
    }
};

export const startPreview = (version: Version): Promise<void> => run(async () => {
    if (getCollabState().room || getCollabState().joining) {
        toast.warn(t('协作中无法预览旧版本（预览会同步给所有人）。拥有「导入 / 回退整个作品」权限的成员可直接还原整个房间'));
        return;
    }
    let replaced = false;
    try {
        if (!stash) {
            const files = copyFiles(await engine.snapshotFiles());
            stash = {files, extensions: loadedExtensions(), thumb: await stageThumb(), dirty: dirtyHooks?.isDirty() ?? true};
        }
        const bytes = await bytesOf(version);
        setHistorySuspended(true);
        const extensions = version.source === 'local' ? await restorePointExtensions(version.id) : undefined;
        replaced = true;
        await load(bytes, extensions);
        const before = projectInfo(new TextDecoder().decode(stash.files['project.json']));
        const after = projectInfo(engine.vm.toJSON());
        current = {version, changes: diffProjects(before, after)};
    } catch (error) {
        toast.error(t('无法打开此版本：{message}', {message: error instanceof Error ? error.message : String(error)}));
        // 已经换掉了作品就换回来；还没换（取字节就失败了）就当没开始过
        if (replaced) await backToCurrent();
        else if (!current) {
            stash = null;
            setHistorySuspended(false);
        }
    }
});

const backToCurrent = async (): Promise<void> => {
    const saved = stash;
    if (!saved) return;
    const zip = await makeZip(Object.entries(saved.files).map(([path, bytes]) => ({path, bytes})));
    await load(await zip.arrayBuffer(), saved.extensions);
    stash = null;
    current = null;
    setHistorySuspended(false);
    // 装载会让作品看起来「改过了」：原来没改动就照原样标回已保存，原来有改动就接着算改动
    if (saved.dirty) engine.vm.runtime.emitProjectChanged();
    else dirtyHooks?.reset();
};

export const endPreview = (): Promise<void> => run(async () => {
    try {
        await backToCurrent();
    } catch (error) {
        toast.error(t('无法返回当前作品：{message}', {message: error instanceof Error ? error.message : String(error)}));
    }
});

/** 留下正在预览的这一份：收起来的当前作品存成「还原前」 */
export const confirmPreview = (): Promise<void> => run(async () => {
    const saved = stash;
    const shown = current;
    if (!saved || !shown) return;
    try {
        await saveFilesAsVersion('before-restore', t('还原到「{label}」之前', {label: titleOf(shown.version)}),
            saved.files, saved.extensions, saved.thumb, shown.version.source === 'local' ? [shown.version.id] : []);
    } catch (error) {
        // 存不下「还原前」就不还原：不然当前作品就真丢了
        toast.error(t('无法先保存当前作品，未执行还原：{message}', {message: error instanceof Error ? error.message : String(error)}));
        return;
    }
    stash = null;
    current = null;
    setHistorySuspended(false);
    // 换成了另一份内容：要存回去
    engine.vm.runtime.emitProjectChanged();
    toast.success(t('已还原到 {name}', {name: titleOf(shown.version)}));
});

export const titleOf = (v: Version): string =>
    v.name || (v.release ? t('发布 {version}', {version: v.release.version}) : v.summary);
