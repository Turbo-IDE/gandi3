import React from 'react';
import {engine} from '@/vm/engine';
import {addModule} from '@/vm/sprites';
import {
    baseName, createFolder, folderStyleOf, joinPath, moveItem, renameFolder, setFolderStyle
} from '@/vm/tree';
import {
    addBackdropFromLibrary, addCostumeFromLibrary, addSoundFromLibrary, addSpriteFromLibrary,
    BACKDROPS, COSTUMES, SOUNDS, SPRITES, type LibraryItem
} from '@/libraries';
import LibraryPicker from '@/libraries/LibraryPicker';
import AssetStoreModal, {StoreKind} from '@/ui/AssetStoreModal';
import {addAssetInto} from '@/files/assets';
import ContextMenu from '@/ui/ContextMenu';
import NameDialog from '@/ui/NameDialog';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import FolderDialog from '../sprites/FolderDialog';
import MoveToDialog from '../sprites/MoveToDialog';
import {remapOpenFolders} from '../sprites/treeOpen';
import SceneScopeDialog from '../sprites/SceneScopeDialog';
import {transferCodes} from '../sprites/treeOps';
import {transfer} from '../sprites/treeMove';
import {placeToContainer} from '../sprites/treePlace';
import {keyOf, requestFocus} from '../sprites/treeSelection';
import type {Explorer} from './useExplorer';

/**
 * 角色栏弹出来的东西：右键菜单、几个对话框、素材库选择器，和藏着的那一个文件选择框。
 * 都不在树里，状态在 useExplorer，这里只负责在该出现的时候画出来。
 */

const FileInput: React.FC<{
    inputRef: React.RefObject<HTMLInputElement>;
    onFiles: (files: File[]) => void;
}> = ({inputRef, onFiles}) => (
    <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        onChange={e => {
            const picked = [...(e.target.files ?? [])];
            e.target.value = '';
            onFiles(picked);
        }}
    />
);

const Dialogs: React.FC<{x: Explorer}> = ({x}) => {
    const {moving, scopingTarget, asking, foldering, editingFolder, pickingAsset, storingAsset} = x;
    const stageId = (): string => x.stageRef.current?.id ?? '';
    return (
        <>
            {/* 唯一的文件选择框：工具条的上传按钮和各菜单里的「上传…」都开它 */}
            <FileInput
                inputRef={x.code.fileInput}
                onFiles={files => {
                    // 传到开选择框时记下的位置，按类型分流（见 uploadInto）
                    const at = placeToContainer(x.code.pickPlace());
                    x.dnd.uploadFiles(files, at.containerId, at.folder);
                }}
            />

            {x.menu ? (
                <ContextMenu
                    menu={x.menu}
                    onClose={() => {
                        x.setMenu(null);
                        x.restoreFocus();
                    }}
                />
            ) : null}

            {moving ? (
                <MoveToDialog
                    ids={moving}
                    onPick={place => {
                        x.setMoving(null);
                        transferCodes(moving, place, false);
                        // 落点展开、焦点跟着挪过去的那一行：键盘用户接着还能 Ctrl+Z。
                        const at = placeToContainer(place);
                        x.reveal(at.containerId, at.folder);
                        requestFocus(keyOf.code(moving[0]));
                    }}
                    onCancel={() => {
                        x.setMoving(null);
                        x.restoreFocus();
                    }}
                />
            ) : null}

            {scopingTarget ? (
                <SceneScopeDialog
                    spriteName={x.displayName(scopingTarget)}
                    scenes={x.scenes}
                    currentSceneId={x.currentSceneId}
                    value={scopingTarget.sceneSet}
                    onOk={spec => {
                        x.setScoping(null);
                        x.menus.applyScope(scopingTarget, spec);
                    }}
                    onCancel={() => x.setScoping(null)}
                />
            ) : null}

            {asking ? (
                <NameDialog
                    title={asking.title}
                    label={asking.label}
                    initial={asking.initial}
                    onOk={name => {
                        asking.onOk(name);
                        x.setAsking(null);
                    }}
                    onCancel={() => x.setAsking(null)}
                />
            ) : null}

            {foldering ? (
                <NameDialog
                    title={t('移到角色文件夹')}
                    label={t('文件夹不存在时将自动新建。')}
                    placeholder={t('文件夹名字')}
                    initial={x.targets.find(one => one.id === foldering.id)?.folder ?? ''}
                    okLabel={t('移动')}
                    onOk={folder => {
                        const dest = folder.split('/').map(part => part.trim()).filter(Boolean).join('/');
                        const many = foldering.ids && foldering.ids.length > 1 ? foldering.ids : null;
                        if (many) {
                            // 多选的角色一起搬（一步撤销、搬不动的汇总提示），和拖放同一条路
                            void transfer(many.map(id => ({kind: 'sprite' as const, id})),
                                {containerId: stageId(), folder: dest}, false)
                                .then(() => x.reveal(stageId(), dest));
                            x.setFoldering(null);
                            return;
                        }
                        try {
                            moveItem('sprite', stageId(), foldering.id, dest);
                        } catch (err) {
                            // 那个文件夹放着舞台的背景或声音：对话框留着，换个名字
                            toast.warn((err as Error).message);
                            return;
                        }
                        x.reveal(stageId(), dest);
                        x.setFoldering(null);
                    }}
                    onCancel={() => x.setFoldering(null)}
                />
            ) : null}

            {editingFolder ? (
                <FolderDialog
                    title={editingFolder.path ? t('编辑文件夹') : t('新建文件夹')}
                    label={!editingFolder.path && editingFolder.parent ?
                        t('位于 {parent} 中', {parent: editingFolder.parent}) : undefined}
                    initialName={editingFolder.path ? baseName(editingFolder.path) : ''}
                    initialStyle={editingFolder.path ?
                        folderStyleOf(editingFolder.containerId, editingFolder.path) : undefined}
                    okLabel={editingFolder.path ? t('确定') : t('创建')}
                    onOk={(name, style) => {
                        const {containerId, parent, path} = editingFolder;
                        x.setEditingFolder(null);
                        const wanted = joinPath(parent, name);
                        if (!path) {
                            createFolder(containerId, wanted, style);
                            x.reveal(containerId, parent);
                            return;
                        }
                        const done = wanted === path ? path : renameFolder(containerId, path, wanted);
                        if (done !== path) {
                            remapOpenFolders(containerId, path, done);
                        }
                        setFolderStyle(containerId, done, style);
                    }}
                    onCancel={() => x.setEditingFolder(null)}
                />
            ) : null}

            {x.namingModule ? (
                <NameDialog
                    title={t('新建模块')}
                    label={t('模块是只放代码的角色，只有模块能定义全局积木。')}
                    placeholder={t('模块名字')}
                    okLabel={t('创建')}
                    onOk={name => {
                        x.setNamingModule(false);
                        addModule(name).catch((e: Error) => toast.error(e.message));
                    }}
                    onCancel={() => x.setNamingModule(false)}
                />
            ) : null}

            {pickingAsset ? (
                <LibraryPicker
                    title={t('选择一个{p}', {p: x.menus.noun(pickingAsset.targetId, pickingAsset.kind)})}
                    items={pickingAsset.kind === 'sound' ? SOUNDS :
                        (engine.vm.runtime.getTargetById(pickingAsset.targetId)?.isStage ? BACKDROPS : COSTUMES)}
                    onPick={(item: LibraryItem) => {
                        const {targetId, kind, folder} = pickingAsset;
                        x.setPickingAsset(null);
                        const onStage = Boolean(engine.vm.runtime.getTargetById(targetId)?.isStage);
                        addAssetInto(targetId, kind, folder, () => (kind === 'sound' ?
                            addSoundFromLibrary(item, targetId) :
                            (onStage ? addBackdropFromLibrary(item, targetId) : addCostumeFromLibrary(item, targetId))))
                            .then(() => x.reveal(targetId, folder))
                            .catch((e: Error) => toast.error(e.message));
                    }}
                    onClose={() => x.setPickingAsset(null)}
                />
            ) : null}

            {storingAsset ? (
                <AssetStoreModal
                    kind={(storingAsset.kind === 'sound' ? 'sound' :
                        (engine.vm.runtime.getTargetById(storingAsset.targetId)?.isStage ? 'backdrop' : 'costume')) as StoreKind}
                    targetId={storingAsset.targetId}
                    onClose={() => x.setStoringAsset(null)}
                />
            ) : null}

            {x.picking ? (
                <LibraryPicker
                    title={t('选择一个角色')}
                    items={SPRITES}
                    onPick={(item: LibraryItem) => {
                        x.setPicking(false);
                        addSpriteFromLibrary(item).catch((e: Error) => toast.error(e.message));
                    }}
                    onClose={() => x.setPicking(false)}
                />
            ) : null}
        </>
    );
};

export default Dialogs;
