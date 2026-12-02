import React, {useState} from 'react';
import {holdProblem, type TreeItem} from '@/vm/tree';
import {t} from '@/i18n';
import NodeTree from './NodeTree';
import {Guides, type FolderLocationMode} from './TreeRows';
import {displayName} from '@/vm/displayName';

interface LocationTarget {id: string; isStage: boolean; isOriginal?: boolean; getName: () => string; costumeUrl?: string}

/** Read-only location mode of the actual sprite-list NodeTree / FolderRow hierarchy. */
const LocationTree: React.FC<{
    targets: LocationTarget[]; targetId: string; folder: string;
    onSelect: (targetId: string, folder: string) => void;
}> = ({targets, targetId, folder, onSelect}) => {
    const [closed, setClosed] = useState<Set<string>>(() => new Set());
    const key = (id: string, path: string): string => `${id}\u0000${path}`;
    const toggle = (id: string, path: string): void => setClosed(previous => {
        const next = new Set(previous); const at = key(id, path);
        if (next.has(at)) next.delete(at); else next.add(at);
        return next;
    });
    const location: FolderLocationMode = {
        selected: (id, path) => id === targetId && path === folder,
        problem: (id, path) => holdProblem(id, path, 'costume'),
        select: onSelect,
        isOpen: (id, path) => !closed.has(key(id, path)),
        toggle
    };
    const renderTarget = (target: LocationTarget, depth: number): React.ReactNode => {
        const open = location.isOpen(target.id, '');
        const selected = location.selected(target.id, '');
        const label = target.isStage ? t('舞台') : displayName(target.getName(), true);
        return <React.Fragment key={target.id}>
            <div className={`sx-row is-sprite${target.isStage ? ' is-stage' : ''}${selected ? ' is-selected' : ''}`}
                role="treeitem" aria-level={depth + 1} aria-expanded={open} aria-selected={selected}
                tabIndex={0} data-location-target={target.id} data-location-folder="" title={label}
                onClick={() => onSelect(target.id, '')}
                onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(target.id, ''); }
                    if (event.key === 'ArrowRight' && !open || event.key === 'ArrowLeft' && open) { event.preventDefault(); toggle(target.id, ''); }
                }}>
                <Guides depth={depth} />
                <span className={`sx-chevron${open ? ' is-turned' : ''}`} role="button" tabIndex={-1}
                    aria-label={open ? t('收起') : t('展开')}
                    onClick={event => { event.stopPropagation(); toggle(target.id, ''); }} />
                <span className="sx-thumb">{target.costumeUrl ? <img src={target.costumeUrl} alt="" draggable={false} /> : null}</span>
                <span className="sx-name">{label}</span>
            </div>
            {open ? <NodeTree containerId={target.id} depth={depth} location={location}
                renderSprite={(item: TreeItem, at) => {
                    const sprite = targets.find(one => one.id === item.id && !one.isStage);
                    return sprite ? renderTarget(sprite, at) : null;
                }} /> : null}
        </React.Fragment>;
    };
    const stages = targets.filter(target => target.isStage);
    return <div className="gif-location-tree" role="tree" aria-label={t('选择图片创建位置')}>
        {stages.length ? stages.map(stage => renderTarget(stage, 0)) : targets.filter(target => !target.isStage).map(target => renderTarget(target, 0))}
    </div>;
};
export default LocationTree;
