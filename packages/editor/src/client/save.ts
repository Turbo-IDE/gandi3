import {clientBridge, type GandiClientBridge} from './mode';
import {t} from '@/i18n';

// 快照在动作发生时才生成；宿主负责文档绑定与保存事务，不由编辑器猜测。
export const saveHostDocument = async (project: {
    title: string;
    snapshot: () => Promise<Blob>;
    cover?: () => string | null;
    auto?: boolean;
}, host: GandiClientBridge | null = clientBridge(),
operationId: () => string = () => crypto.randomUUID()): Promise<{revision: string}> => {
    if (!host?.saveDocument) throw new Error(t('当前宿主不支持保存'));
    const id = operationId();
    const blob = await project.snapshot();
    const bytes = await blob.arrayBuffer();
    let cover: string | null = null;
    // 截图失败不影响保存作品本身。
    try { cover = project.cover?.() || null; } catch { cover = null; }
    const result = await host.saveDocument({title: project.title, bytes, operationId: id, cover,
        ...(project.auto ? {auto: true} : {})});
    if (typeof result?.revision !== 'string') throw new Error(t('宿主未确认保存'));
    return result;
};

export const isSaveShortcut = (event: Pick<KeyboardEvent,
    'key' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey' | 'isComposing'>): boolean =>
    (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
    !event.isComposing && event.key.toLowerCase() === 's';
