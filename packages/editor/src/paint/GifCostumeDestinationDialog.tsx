import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {engine, targetById} from '@/vm/engine';
import {useTargets} from '@/vm/useTargets';
import {holdProblem, listFolders} from '@/vm/tree';
import {canEdit} from '@/collab/session';
import {t} from '@/i18n';
import '@/ui/name-dialog.css';
import LocationTree from '@/panels/sprites/LocationTree';
import './gif-costume-destination.css';

export interface GifCostumeDestination {targetId: string; folder: string}

/** Choose a concrete container and existing folder; root means root, not the VM's default folder. */
const GifCostumeDestinationDialog: React.FC<{
    initialTargetId: string; onConfirm: (place: GifCostumeDestination) => void; onCancel: () => void;
}> = ({initialTargetId, onConfirm, onCancel}) => {
    const [targetId, setTargetId] = useState(initialTargetId);
    const [folder, setFolder] = useState('');
    const [, refresh] = useState(0);
    const first = useRef<HTMLDivElement>(null);
    useEffect(() => {
        first.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
        // Targets/folders may be removed by another collaborator while this chooser is open.
        const timer = window.setInterval(() => refresh(value => value + 1), 250);
        return () => window.clearInterval(timer);
    }, []);
    const {targets: summaries} = useTargets();
    const runtime = engine.vm.runtime;
    const targets = (runtime.targets ?? [])
        .filter((target: {isOriginal?: boolean}) => target.isOriginal !== false);
    const target = targets.some((item: {id: string}) => item.id === targetId) ? targetById(targetId) : null;
    const folders = target ? listFolders(targetId) : [];
    const problem = !canEdit('edit.costumes') ? t('没有编辑造型的权限') :
        !target ? t('角色已不存在') : folder && !folders.includes(folder) ? t('文件夹已不存在') :
            holdProblem(targetId, folder, 'costume');
    const submit = (): void => { if (!problem) onConfirm({targetId, folder}); };
    return createPortal(<div className="name-dialog-backdrop" onMouseDown={onCancel}>
        <div className="name-dialog gif-costume-destination" role="dialog" aria-modal="true" aria-label={t('选择图片创建位置')}
            onMouseDown={event => event.stopPropagation()}
            onKeyDown={event => { if (event.key === 'Escape') onCancel(); }}>
            <div className="name-dialog-head">{t('选择图片创建位置')}</div>
            <div ref={first}>
                <LocationTree targets={targets.map((item: {id: string; isStage: boolean; getName: () => string}) => ({
                    id: item.id, isStage: item.isStage, getName: () => item.getName(),
                    costumeUrl: summaries.find(summary => summary.id === item.id)?.costumeUrl ?? undefined
                }))} targetId={targetId} folder={folder}
                    onSelect={(id, path) => { setTargetId(id); setFolder(path); }} />
            </div>
            {problem ? <div className="name-dialog-label" role="alert">{problem}</div> : null}
            <div className="name-dialog-foot">
                <button type="button" className="is-ghost" onClick={onCancel}>{t('取消')}</button>
                <button type="button" className="is-primary" disabled={!!problem} onClick={submit}>{t('创建图片')}</button>
            </div>
        </div>
    </div>, document.body);
};
export default GifCostumeDestinationDialog;
