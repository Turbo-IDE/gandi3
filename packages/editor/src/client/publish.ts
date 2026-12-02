import {clientBridge} from './mode';
import {t} from '@/i18n';

// 编辑器只提供快照。登录、表单、上传及提交事务均由宿主实现。
export const openHostPublish = async (project: {
    title: string;
    snapshot: () => Promise<Blob>;
    cover?: () => string | null;
}): Promise<void> => {
    const host = clientBridge();
    if (!host?.openPublishDialog) throw new Error(t('当前宿主不支持发布'));
    await host.preparePublishDialog?.({title: project.title});
    const cover = project.cover?.() || null;
    const blob = await project.snapshot();
    const result = await host.openPublishDialog({title: project.title,
        sb3: await blob.arrayBuffer(), cover});
    if (!result.opened) throw new Error(t('无法打开发布对话框'));
};

// 点发布按钮：宿主同时支持发布和导出时先问一句；只支持一种就直接走那一种。
export const openHostPublishOrExport = async (project: {
    title: string;
    snapshot: () => Promise<Blob>;
    cover?: () => string | null;
}): Promise<{canceled: boolean}> => {
    const host = clientBridge();
    const canPublish = Boolean(host?.openPublishDialog);
    const canExport = Boolean(host?.exportProject);
    if (!canPublish && !canExport) throw new Error(t('当前宿主不支持发布'));
    let way = canPublish ? 'publish' : 'export';
    if (canPublish && canExport) {
        const {askChoice} = await import('@/ui/askChoice');
        way = await askChoice(t('发布作品'), t('发布到社区，还是导出为可独立运行的文件？'), [
            {key: 'publish', label: t('发布到社区'), primary: true},
            {key: 'export', label: t('导出文件')},
            {key: 'cancel', label: t('取消')}
        ], 'cancel');
        if (way === 'cancel') return {canceled: true};
    }
    if (way === 'publish') {
        await openHostPublish(project);
        return {canceled: false};
    }
    // 导出：设置界面在编辑器里（跟着主题走），打包由宿主做。
    const {openExportDialog} = await import('@/ui/openExportDialog');
    return openExportDialog(host!.exportProject!, project);
};
