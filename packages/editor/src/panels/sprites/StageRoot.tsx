import React from 'react';
import type {Peer} from '@/collab/presence';
import {t} from '@/i18n';
import type {TargetSummary} from '@/vm/useTargets';
import Presence from './Presence';
import {keyOf, type SelView} from './treeSelection';

/**
 * 舞台：整棵树唯一的顶层行，角色、角色文件夹、文件夹、积木页、代码文件都是它的子节点。
 *
 * 它是纯文件夹行，同时是三件事：点一下选中舞台（编辑目标）并展开 / 收起整棵树、舞台根的落点
 * （根目录文件、角色、积木页、造型、声音都能落在上面）。舞台自己的积木页是它下面的一个普通积木页行。
 * 三种事件（点、拖、右键）各走各的回调，这里只管画；子行由面板拼好递进来，
 * 因为它们要用面板里的状态（展开表、选中、拖放钩子），搬进来只会多一层传参。
 *
 * 行的 `data-key` 是 `sprite:<舞台id>`、`data-drop` 是 `sprite:<舞台id>`；
 * 舞台行不能拖，也没有眼睛按钮；「＋」悬停才出现（和行尾的 ⋮ 同一处）。
 */

export interface StageRootProps {
    stage: TargetSummary;
    /** 子行是不是画出来（折叠、搜索都算进来）。 */
    open: boolean;
    /** 当前背景名，写在名字右边。 */
    backdropName: string;
    /** 编辑目标是不是舞台。 */
    editing: boolean;
    /** 工作区正显示舞台自己那一页（它没有自己的行）：名字用强调色。 */
    rootOpen: boolean;
    /** 积木块被拖在它上面（见 blocks/shareToSprite）。 */
    shareHover: boolean;
    sel: SelView;
    peers: Peer[];
    /** 实心头像：正好在舞台自己那一页上的人。 */
    here: number[];
    /** 半透明头像：舞台折叠时树里任何位置的人。 */
    inside: number[];
    onToggle: () => void;
    /** 点了这一行（`detail` 是连点的第几下，双击的第二下不再翻转展开状态）。 */
    onOpen: (detail: number) => void;
    onMenu: (e: React.MouseEvent) => void;
    onNew: (e: React.MouseEvent) => void;
    onDragOver: (e: React.DragEvent) => void;
    onDrop: (e: React.DragEvent) => void;
    children: React.ReactNode;
}

const StageRoot: React.FC<StageRootProps> = ({
    stage, open, backdropName, editing, rootOpen, shareHover, sel, peers, here, inside,
    onToggle, onOpen, onMenu, onNew, onDragOver, onDrop, children
}) => {
    const key = keyOf.sprite(stage.id);
    return (
        <>
            <div
                // 积木脚本拖到这一行上由 Blockly 自己落，靠这个属性找到行。
                data-share-target={stage.id}
                data-drop={`sprite:${stage.id}`}
                className={`sx-row is-sprite is-stage-root${editing ? ' is-selected' : ''}${
                    rootOpen ? ' is-open' : ''}${shareHover ? ' is-drop' : ''}${sel.cls(key)}`}
                {...sel.attrs(key, 1, open)}
                onClick={e => sel.click(e, key, () => onOpen(e.detail))}
                onContextMenu={onMenu}
                onDragOver={onDragOver}
                onDrop={onDrop}
                title={t('舞台')}
            >
                <span
                    className={`sx-chevron${open ? ' is-turned' : ''}`}
                    title={open ? t('收起') : t('展开')}
                    onDoubleClick={e => e.stopPropagation()}
                    onClick={e => {
                        e.stopPropagation();
                        onToggle();
                    }}
                />
                <span className="sx-thumb">
                    {stage.costumeUrl ? <img src={stage.costumeUrl} alt="" draggable={false} /> : null}
                </span>
                <span className="sx-name">{t('舞台')}</span>
                <span className="sx-note" title={backdropName}>{backdropName}</span>
                <Presence peers={peers} ids={here} />
                <Presence peers={peers} ids={inside} inside />
                <span className="sx-actions">
                    <button
                        type="button"
                        className="sx-action"
                        onDoubleClick={e => e.stopPropagation()}
                        title={t('新建')}
                        onClick={e => {
                            e.stopPropagation();
                            onNew(e);
                        }}
                    >＋</button>
                    <button
                        type="button"
                        className="sx-action"
                        onDoubleClick={e => e.stopPropagation()}
                        title={t('更多')}
                        onClick={e => {
                            e.stopPropagation();
                            onMenu(e);
                        }}
                    >⋮</button>
                </span>
            </div>
            {open ? children : null}
        </>
    );
};

export default StageRoot;
