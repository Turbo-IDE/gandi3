import React, {useEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {engine, targetById} from '@/vm/engine';
import {deleteCostume, deleteSound, renameCostume, renameSound} from '@/vm/sprites';
import {uploadCostume, uploadSound} from '@/vm/upload';
import ActionMenu from '@/ui/ActionMenu';
import LibraryPicker from '@/libraries/LibraryPicker';
import AssetStoreModal, {StoreKind} from '@/ui/AssetStoreModal';
import RecordModal from '@/sound/RecordModal';
import {
    addBackdropFromLibrary,
    addCostumeFromLibrary,
    addRandomBackdrop,
    addRandomCostume,
    addRandomSound,
    addSoundFromLibrary,
    BACKDROPS,
    COSTUMES,
    LibraryItem,
    SOUNDS
} from '@/libraries';
import uploadIcon from '@/ui/icons/am-file-upload.svg';
import surpriseIcon from '@/ui/icons/am-surprise.svg';
import paintIcon from '@/ui/icons/am-paint.svg';
import searchIcon from '@/ui/icons/am-search.svg';
import backdropIcon from '@/ui/icons/am-backdrop.svg';
import recordIcon from '@/ui/icons/am-record.svg';
import deleteBadge from '@/ui/icons/delete-badge.svg';
import soundIcon from '@/ui/icons/sound.svg';
import storeIcon from '@/ui/icons/am-store.svg';
import {toast} from '@/ui/toast';
import './panels.css';
import {t} from '@/i18n';

/**
 * The column of costumes or sounds that runs down the side of their editor.
 *
 * Costumes and sounds are edited where they are listed -- clicking one selects
 * it and the editor beside shows it -- rather than in a separate panel opened
 * from a preview.  This is the list half of that.
 *
 * It is also where a costume or sound is dragged from to give it to another
 * sprite, which is the thing this editor can do that Scratch cannot: the drag
 * carries the source sprite as well as the index, because the VM's sharing
 * calls read from whichever sprite is being edited unless told otherwise, and
 * with two lists on screen that is the wrong sprite half the time.
 */

const MIME = 'application/x-gandi-asset';

const ACCEPT = {
    costume: 'image/svg+xml,image/png,image/jpeg,image/bmp,image/gif',
    sound: 'audio/mpeg,audio/mp3,audio/wav,audio/x-wav'
};

interface Payload {
    kind: 'costume' | 'sound';
    fromTargetId: string;
    index: number;
    name: string;
}

export interface StripItem {
    index: number;
    name: string;
    url?: string | null;
    sub?: string;
}

const AssetStrip: React.FC<{
    kind: 'costume' | 'sound';
    targetId: string;
    items: StripItem[];
    selected: number;
    onSelect: (index: number) => void;
    /** Drawing a new costume, which only the costume list offers. */
    onCreate?: () => void;
}> = ({kind, targetId, items, selected, onSelect, onCreate}) => {
    const file = useRef<HTMLInputElement>(null);
    const [dropping, setDropping] = useState(false);
    const [picking, setPicking] = useState(false);
    const [recording, setRecording] = useState(false);
    const [storing, setStoring] = useState(false);
    const [renaming, setRenaming] = useState<{index: number; current: string} | null>(null);
    const renameInput = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (renaming) {
            renameInput.current?.focus();
            renameInput.current?.select();
        }
    }, [renaming]);

    const isStage = !!targetById(targetId)?.isStage;
    const noun = kind === 'sound' ? t('声音') : isStage ? t('背景') : t('造型');

    const add = (chosen: File[]): void => {
        if (chosen.length === 0) {
            return;
        }
        const upload = kind === 'costume' ? uploadCostume : uploadSound;
        chosen
            .reduce(
                (chain, f) => chain.then(() => upload(f, targetId).then(() => undefined)),
                Promise.resolve()
            )
            .catch((err: Error) => toast.error(err.message));
    };

    const rename = (index: number, current: string): void => {
        setRenaming({index, current});
    };

    const commitRename = (): void => {
        if (!renaming) {
            return;
        }
        const next = renameInput.current?.value ?? '';
        const {index, current} = renaming;
        setRenaming(null);
        if (!next || next === current) {
            return;
        }
        if (kind === 'costume') {
            renameCostume(targetId, index, next);
        } else {
            renameSound(targetId, index, next);
        }
    };

    const remove = (index: number, name: string): void => {
        // eslint-disable-next-line no-alert
        if (!window.confirm(t('删除{noun}「{name}」？', {noun, name}))) {
            return;
        }
        if (kind === 'costume') {
            deleteCostume(targetId, index);
        } else {
            deleteSound(targetId, index);
        }
    };

    return (
        <div
            className={`asset-strip${dropping ? ' is-dropping' : ''}`}
            onDragOver={e => {
                if (e.dataTransfer.types.includes(MIME) ||
                    e.dataTransfer.types.includes('Files')) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'copy';
                    setDropping(true);
                }
            }}
            onDragLeave={() => setDropping(false)}
            onDrop={e => {
                e.preventDefault();
                setDropping(false);
                const raw = e.dataTransfer.getData(MIME);
                if (raw) {
                    const payload = JSON.parse(raw) as Payload;
                    if (payload.kind !== kind || payload.fromTargetId === targetId) {
                        return;
                    }
                    if (kind === 'costume') {
                        engine.vm.shareCostumeToTarget(
                            payload.index, targetId, payload.fromTargetId
                        );
                    } else {
                        engine.vm.shareSoundToTarget(
                            payload.index, targetId, payload.fromTargetId
                        );
                    }
                    return;
                }
                add([...(e.dataTransfer.files ?? [])]);
            }}
        >
            <div className="asset-strip-list">
                {items.map((item, n) => {
                    const on = item.index === selected;
                    return (
                        <div
                            key={`${item.index}-${item.name}`}
                            className={`asset-tile${on ? ' is-selected' : ''}`}
                            draggable
                            onClick={() => onSelect(item.index)}
                            onDoubleClick={() => rename(item.index, item.name)}
                            onDragStart={e => {
                                const payload: Payload = {
                                    kind,
                                    fromTargetId: targetId,
                                    index: item.index,
                                    name: item.name
                                };
                                e.dataTransfer.setData(MIME, JSON.stringify(payload));
                                // What kind, in a type of its own, so the
                                // explorer can tell while the drag is in
                                // flight -- see its assetType.
                                e.dataTransfer.setData(`${MIME}-${kind}`, '1');
                                e.dataTransfer.effectAllowed = 'copy';
                            }}
                            title={item.name}
                        >
                            <span className="asset-tile-no">{n + 1}</span>
                            {on ? (
                                <img
                                    className="asset-tile-delete"
                                    src={deleteBadge}
                                    alt={t('删除')}
                                    title={t('删除')}
                                    onClick={e => {
                                        e.stopPropagation();
                                        remove(item.index, item.name);
                                    }}
                                />
                            ) : null}
                            <div className="asset-tile-art">
                                {kind === 'costume' && item.url ? (
                                    <img src={item.url} alt="" />
                                ) : (
                                    <img className="asset-tile-note" src={soundIcon} alt="" />
                                )}
                            </div>
                            <div className="asset-tile-name">{item.name}</div>
                            {item.sub ? <div className="asset-tile-sub">{item.sub}</div> : null}
                        </div>
                    );
                })}
            </div>

            <div className="asset-add">
                <ActionMenu
                    size={40}
                    icon={kind === 'costume' ? (isStage ? backdropIcon : searchIcon) : searchIcon}
                    title={t('从库中选择{noun}', {noun})}
                    onClick={() => setPicking(true)}
                    items={[
                        {
                            title: t('上传{noun}', {noun}),
                            icon: uploadIcon,
                            onClick: () => file.current?.click()
                        },
                        {
                            title: t('随机{noun}', {noun}),
                            icon: surpriseIcon,
                            onClick: () => {
                                const random = kind === 'sound' ? addRandomSound
                                    : isStage ? addRandomBackdrop : addRandomCostume;
                                random(targetId).catch((e: Error) => toast.error(e.message));
                            }
                        },
                        ...(kind === 'costume' ? [{
                            title: t('画一个{noun}', {noun}),
                            icon: paintIcon,
                            onClick: () => onCreate?.()
                        }] : [{
                            title: t('录制声音'),
                            icon: recordIcon,
                            onClick: () => setRecording(true)
                        }]),
                        {
                            title: t('从库中选择{noun}', {noun}),
                            icon: searchIcon,
                            onClick: () => setPicking(true)
                        },
                        {
                            title: t('Assets 商店'),
                            icon: storeIcon,
                            onClick: () => setStoring(true)
                        }
                    ]}
                />
                <input
                    ref={file}
                    type="file"
                    accept={ACCEPT[kind]}
                    multiple
                    hidden
                    onChange={e => {
                        const chosen = [...(e.target.files ?? [])];
                        e.target.value = '';
                        add(chosen);
                    }}
                />
            </div>

            {recording ? (
                <RecordModal targetId={targetId} onClose={() => setRecording(false)} />
            ) : null}

            {storing ? (
                <AssetStoreModal
                    kind={(kind === 'sound' ? 'sound' : isStage ? 'backdrop' : 'costume') as StoreKind}
                    targetId={targetId}
                    onClose={() => setStoring(false)}
                />
            ) : null}

            {renaming ? createPortal(
                <div
                    className="asset-rename-backdrop"
                    role="presentation"
                    onMouseDown={() => setRenaming(null)}
                >
                    <div
                        className="asset-rename-dialog"
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="asset-rename-title"
                        onMouseDown={e => e.stopPropagation()}
                    >
                        <div id="asset-rename-title" className="asset-rename-title">
                            {t('{noun}名字', {noun})}
                        </div>
                        <input
                            ref={renameInput}
                            aria-label={t('{noun}名字', {noun})}
                            defaultValue={renaming.current}
                            onKeyDown={e => {
                                if (e.key === 'Enter') {
                                    e.preventDefault();
                                    commitRename();
                                } else if (e.key === 'Escape') {
                                    e.preventDefault();
                                    setRenaming(null);
                                }
                            }}
                        />
                        <div className="asset-rename-actions">
                            <button type="button" onClick={() => setRenaming(null)}>{t('取消')}</button>
                            <button type="button" className="is-primary" onClick={commitRename}>
                                {t('确定')}
                            </button>
                        </div>
                    </div>
                </div>,
                document.body
            ) : null}

            {picking ? (
                <LibraryPicker
                    title={t('选择一个{noun}', {noun})}
                    items={kind === 'sound' ? SOUNDS : isStage ? BACKDROPS : COSTUMES}
                    showThumbnails={kind !== 'sound'}
                    onPick={(item: LibraryItem) => {
                        setPicking(false);
                        const add = kind === 'sound' ? addSoundFromLibrary
                            : isStage ? addBackdropFromLibrary : addCostumeFromLibrary;
                        add(item, targetId).catch((e: Error) => toast.error(e.message));
                    }}
                    onClose={() => setPicking(false)}
                />
            ) : null}
        </div>
    );
};

export default AssetStrip;
