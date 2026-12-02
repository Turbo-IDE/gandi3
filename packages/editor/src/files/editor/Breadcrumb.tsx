import React from 'react';
import {engine} from '@/vm/engine';
import {t} from '@/i18n';
import type {GandiFile} from '../gandiFiles';
import FileIcon from '../FileIcon';
import {displayName} from '@/vm/displayName';

/**
 * 编辑器顶上的路径条：角色 › 文件夹 › 文件名。
 *
 * 每一段都可以点，点了通过 `onReveal` 告诉外面（外面决定是在树里展开定位还是别的）；这一层不认识树。
 * 没接 `onReveal` 时只是普通文字。
 */

export interface RevealTarget {
    /** 点的是哪一段：角色（或根目录）、文件夹、文件本身。 */
    kind: 'owner' | 'folder' | 'file';
    /** 角色 id，空字符串 = 根目录。 */
    ownerId: string;
    /** 文件夹路径（owner 段为空；folder 段是到这一级的完整路径）。 */
    folder: string;
    fileId: string;
}

interface Crumb {
    label: string;
    target: RevealTarget;
}

const ownerName = (owner: string): string => {
    if (!owner) {
        return t('舞台');
    }
    const rt = engine.vm.runtime;
    const target = rt?.scenes?.getTargetInAnyScene?.(owner) ?? rt?.getTargetById?.(owner);
    if (!target) {
        return t('舞台');
    }
    return target.isStage ? t('舞台') : displayName(target.getName(), true);
};

export const crumbsOf = (file: GandiFile): Crumb[] => {
    const out: Crumb[] = [{
        label: ownerName(file.owner),
        target: {kind: 'owner', ownerId: file.owner, folder: '', fileId: file.id}
    }];
    const parts = file.folder ? file.folder.split('/').filter(Boolean) : [];
    parts.forEach((part, i) => {
        out.push({
            label: part,
            target: {kind: 'folder', ownerId: file.owner, folder: parts.slice(0, i + 1).join('/'), fileId: file.id}
        });
    });
    out.push({
        label: file.fileName,
        target: {kind: 'file', ownerId: file.owner, folder: file.folder, fileId: file.id}
    });
    return out;
};

const Breadcrumb: React.FC<{
    file: GandiFile | null;
    onReveal?: (target: RevealTarget) => void;
}> = ({file, onReveal}) => {
    if (!file) {
        return <span className="fe-crumbs is-empty">{t('没有打开的文件')}</span>;
    }
    const crumbs = crumbsOf(file);
    return (
        <nav className="fe-crumbs" title={file.path} aria-label={t('文件路径')}>
            <span className="fe-crumb-icon">
                <FileIcon ext={file.dataFormat} fileName={file.fileName} kind={file.kind} />
            </span>
            {crumbs.map((crumb, i) => {
                const last = i === crumbs.length - 1;
                return (
                    <React.Fragment key={`${i}:${crumb.label}`}>
                        {i > 0 ? <span className="fe-crumb-sep" aria-hidden>›</span> : null}
                        {onReveal ? (
                            <button
                                type="button"
                                className={`fe-crumb${last ? ' is-file' : ''}`}
                                onClick={() => onReveal(crumb.target)}
                            >{crumb.label}</button>
                        ) : (
                            <span className={`fe-crumb${last ? ' is-file' : ''}`}>{crumb.label}</span>
                        )}
                    </React.Fragment>
                );
            })}
        </nav>
    );
};

export default Breadcrumb;
