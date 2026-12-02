/**
 * 资源库里没有任何造型 / 声音引用的素材。数据来自 library/useLibrary 的快照
 * （VM 的资源库自己算引用数），这里只是把「未使用」筛出来，每条素材一条。
 */
import {t, tm} from '@/i18n';
import {getLibrarySnapshot, refreshLibrary} from '@/library/useLibrary';
import type {LintFinding, LintRule} from '../types';

export const unusedAssets: LintRule = {
    id: 'unused-asset',
    name: tm('未使用的素材'),
    description: tm('资源库中没有角色使用的造型和声音'),
    severity: 'hint',
    run: () => {
        const out: LintFinding[] = [];
        let snapshot;
        try {
            refreshLibrary();
            snapshot = getLibrarySnapshot();
        } catch {
            return out;
        }
        if (!snapshot.available) {
            return out;
        }
        for (const entry of snapshot.entries) {
            if ((entry.type !== 'image' && entry.type !== 'sound') || entry.uses !== 0) {
                continue;
            }
            const kind = entry.type === 'image' ? t('图片') : t('声音');
            out.push({
                id: `unused-asset:${entry.id}`,
                rule: 'unused-asset',
                severity: 'hint',
                targetId: '',
                targetName: t('资源库'),
                sceneName: '',
                title: t('没有角色使用{kind}「{name}」', {kind, name: entry.name}),
                advice: t('不影响运行，但会增大作品文件。可在资源库中删除，或拖给需要它的角色。'),
                entryId: entry.id
            });
        }
        return out;
    }
};
