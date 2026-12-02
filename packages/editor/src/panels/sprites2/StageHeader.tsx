import React from 'react';
import {LuChevronRight, LuEllipsisVertical, LuPlus} from 'react-icons/lu';
import {targetById} from '@/vm/engine';
import {ROOT_PLACE} from '@/files/gandiFiles';
import {t} from '@/i18n';
import {keyOf} from '../sprites/treeSelection';
import {setContainerOpen} from '../sprites/treeOpen';
import {Avatars} from './Row';
import type {Explorer} from './useExplorer';

import {displayName as shownName} from '@/vm/displayName';
/**
 * 舞台：面板的固定标题栏，不是树里的一行。
 *
 * 树的根只有一个，把它画成一行等于让每一行都多缩进一层、还多出一行和别的行抢眼。所以它是标题：
 * 缩略图 +「舞台」+ 当前背景名，右边悬停才出现「＋」「⋮」；单击 = 选中舞台（整条带选中底）并设为编辑目标，
 * 箭头 = 收起 / 展开整棵树。
 *
 * 它仍然是旧逻辑模块眼里的那一行：`data-key` / `data-drop` 都是 `sprite:<舞台 id>`、第 1 层、
 * 可展开，所以键盘（← → 收起展开、↑ 回到它）、拖放（落在它上面 = 放到舞台根）、多选全都照旧。
 * 它放在滚动区里用 sticky 贴顶，而不是放在滚动区外面：落点高亮按 `data-drop` 在列表里找它。
 */
const StageHeader: React.FC<{x: Explorer}> = ({x}) => {
    const {stage, dnd} = x;
    if (!stage) {
        return null;
    }
    const key = keyOf.sprite(stage.id);
    const open = x.stageOpen;
    const vm = targetById(stage.id);
    const backdrop: string = shownName(vm?.getCostumes?.()[vm.currentCostume]?.name ?? '');
    const people = x.presence.get(`t:${stage.id}`) ?? [];
    const here = people.filter(id => !x.peerElsewhere(id, stage.id));
    // 折叠时树里任何位置的人都淡淡地并上来；展开时他们各在自己那一行。
    const inside = open ? [] :
        [...new Set([...x.presence.values()].flat())].filter(id => !here.includes(id));
    const toggle = (): void => {
        setContainerOpen(stage.id, !open);
        x.redraw();
    };
    return (
        <div
            // 底色跟选中走（is-picked），名字的强调色跟工作区走（is-open）；「是编辑目标」本身不画
            className={`sp2-stage${x.isRootOpen(stage.id) ? ' is-open' : ''}${
                x.shareHover === stage.id ? ' is-drop' : ''}${
                x.sel.cls(key)}`}
            {...x.sel.attrs(key, 1, open)}
            // 积木脚本拖到这里由 Blockly 自己落，靠这个属性找到它。
            data-share-target={stage.id}
            data-drop={`sprite:${stage.id}`}
            title={t('舞台')}
            onClick={e => x.sel.click(e, key, () => x.openRow(key, {detail: e.detail}))}
            onContextMenu={e => x.openMenu(e, x.stageMenuItems())}
            onDragOver={e => {
                // 树里拖来的东西落在这里 = 放到舞台根上（造型成了背景，角色移出文件夹）
                if (dnd.flightOver(e, {holds: {containerId: stage.id, folder: ''}, sortable: false})) {
                    return;
                }
                // 角色落在这里 = 移出文件夹；其余的落在舞台根上（代码文件 = 根目录）。
                dnd.allowStage(e, stage.id);
                dnd.overInto(e, stage.id, '');
                if (!open) {
                    dnd.armSprite(stage.id);
                }
            }}
            onDrop={e => {
                if (!dnd.flightDrop(e, {holds: {containerId: stage.id, folder: ''}, sortable: false})) {
                    dnd.dropInto(e, stage.id, '');
                }
            }}
        >
            <span
                className={`sp2-twist${open ? ' is-open' : ''}`}
                title={open ? t('收起') : t('展开')}
                onDoubleClick={e => e.stopPropagation()}
                onClick={e => {
                    e.stopPropagation();
                    toggle();
                }}
            ><LuChevronRight size={14} /></span>
            <span className="sp2-stage-thumb">
                {stage.costumeUrl ? <img src={stage.costumeUrl} alt="" draggable={false} /> : null}
            </span>
            <span className="sp2-stage-name sx-name">{t('舞台')}</span>
            <span className="sp2-stage-note" title={backdrop}>{backdrop}</span>
            <span className="sp2-tail">
                <Avatars peers={x.peers} ids={here} />
                <Avatars peers={x.peers} ids={inside} inside />
                <button
                    type="button"
                    className="sp2-act"
                    title={t('新建')}
                    aria-label={t('新建')}
                    onDoubleClick={e => e.stopPropagation()}
                    onClick={e => x.openMenuUnder(e, x.menus.toolbarNewMenu(ROOT_PLACE, stage.id))}
                ><LuPlus size={14} /></button>
                <button
                    type="button"
                    className="sp2-act"
                    title={t('更多')}
                    aria-label={t('更多')}
                    onDoubleClick={e => e.stopPropagation()}
                    onClick={e => x.openMenuUnder(e, x.stageMenuItems())}
                ><LuEllipsisVertical size={14} /></button>
            </span>
        </div>
    );
};

export default StageHeader;
