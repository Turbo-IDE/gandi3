import React, {useRef, useState} from 'react';
import {LuChevronRight, LuCopy, LuFilePlus2, LuFolderInput, LuMap, LuPlus} from 'react-icons/lu';
import Popover from '@/paint2/ui/Popover';
import ContextMenu, {type ContextMenuState} from '@/ui/ContextMenu';
import {ask} from '@/ui/ask';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import {focusOnClick, itemKeys} from '@/ui/listKeys';
import {manager, type Tilemap, type TilemapStore} from '../api';
import type {HoverInfo} from '../MapView';
import {addMapOp, duplicateMapOp, removeMapOp, reorderMapOp, updateMapOp} from '../ops';
import {update} from '../session';
import {MAP_FILE_TYPES, importMapFiles} from './actions';
import {setPrefs, setUi, type Ui} from './state';
import {MapThumb} from './thumbs';

/**
 * 底部那一条：这个角色的几张地图，对应造型画板的造型条。平时收成一行（名字、张数、右端是鼠标所在
 * 的格子），点开是带缩略图的一排。「＋」再加一张；新的地图角色和导入也从这里进。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface Props {
    spriteId: string;
    target: Any;
    store: TilemapStore;
    map: Tilemap;
    ui: Ui;
    open: boolean;
    hover: HoverInfo | null;
    readOnly: boolean;
    revision: number;
    /** 打开「新建地图」那一屏（新的地图角色、导入）。 */
    onNewMapSprite: () => void;
}

const MapStrip: React.FC<Props> = ({spriteId, target, store, map, ui, open, hover, readOnly, revision, onNewMapSprite}) => {
    const tm = manager();
    const [adding, setAdding] = useState<{x: number; y: number} | null>(null);
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const [renaming, setRenaming] = useState<string | null>(null);
    const [dragIndex, setDragIndex] = useState<number | null>(null);
    const [dropAt, setDropAt] = useState<{index: number; after: boolean} | null>(null);
    const addEl = useRef<HTMLButtonElement>(null);
    const importEl = useRef<HTMLInputElement>(null);

    const go = (item: Tilemap): void => {
        if (item !== map) {
            tm.switchMap(target, item.id);
            update(spriteId, {layerId: null, zoom: 0, selection: null, objectId: null});
            setUi(spriteId, {inspect: ui.inspect?.kind === 'map' ? {kind: 'map', id: item.id} : null});
        }
    };
    const addMap = (): void => {
        setAdding(null);
        const made = addMapOp(spriteId, target, {
            name: t('地图 {n}', {n: store.maps.length + 1}),
            tileWidth: map.tileWidth, tileHeight: map.tileHeight, cols: map.cols, rows: map.rows,
            orientation: map.orientation, layers: [t('地面'), t('摆设')]
        });
        update(spriteId, {layerId: made.layers[0].id, zoom: 0, selection: null, objectId: null});
        setUi(spriteId, {inspect: null});
        setPrefs({stripOpen: true});
    };
    const remove = (item: Tilemap): void => {
        if (store.maps.length <= 1) {
            return;
        }
        ask({
            title: t('删除地图「{name}」？', {name: item.name}),
            body: t('其图层和标记将一并删除。可撤销。'),
            okLabel: t('删除'),
            danger: true
        }).then(ok => {
            if (ok) {
                removeMapOp(spriteId, target, item);
                update(spriteId, {layerId: null, zoom: 0, selection: null, objectId: null});
                setUi(spriteId, {inspect: null});
            }
        }).catch(() => undefined);
    };
    const rename = (item: Tilemap, text: string): void => {
        const name = text.trim();
        // 积木按名字换地图：不能重名
        if (name && name !== item.name && !store.maps.some(other => other.name === name)) {
            updateMapOp(spriteId, target, item, {name});
        }
        setRenaming(null);
    };
    const itemsOf = (item: Tilemap): ContextMenuState['items'] => [
        {
            label: t('设置'),
            onClick: () => {
                go(item);
                setUi(spriteId, {inspect: {kind: 'map', id: item.id}});
            }
        },
        {label: t('重命名'), hint: 'F2', disabled: readOnly, onClick: () => setRenaming(item.id)},
        {
            label: t('复制'), disabled: readOnly,
            onClick: () => {
                const made = duplicateMapOp(spriteId, target, item, t('{name} 副本', {name: item.name}));
                update(spriteId, {layerId: made.layers[0]?.id ?? null, zoom: 0, selection: null, objectId: null});
            }
        },
        {label: t('删除'), dangerous: true, hint: 'Delete', disabled: readOnly || store.maps.length <= 1, onClick: () => remove(item)}
    ];
    /** 地图条的键：F2 改名、Delete 删除（规矩见 ui/listKeys.ts），作用在焦点所在的那一张上。 */
    const onItemKeyDown = (e: React.KeyboardEvent, item: Tilemap): void => itemKeys({
        disabled: readOnly,
        rename: () => setRenaming(item.id),
        remove: () => remove(item)
    })(e);

    const readout = hover ? `${hover.c}, ${hover.r}${hover.tile ? `　${hover.tile}` : ''}　x ${hover.x}  y ${hover.y}` : '';

    return (
        <div className={`p2-timeline tme-maps${open ? '' : ' is-collapsed'}`}>
            <div className="p2-tl-head">
                <button
                    type="button"
                    className="p2-tl-header"
                    title={open ? t('收起') : t('此角色的地图')}
                    aria-expanded={open}
                    onClick={() => setPrefs({stripOpen: !open})}
                    onContextMenu={e => {
                        e.preventDefault();
                        setMenu({x: e.clientX, y: e.clientY, items: itemsOf(map)});
                    }}
                >
                    <LuMap size={15} />
                    <span><b>{map.name}</b></span>
                    <em>{store.maps.length}</em>
                    <span className="tme-readout">{readout}</span>
                    <span className="tme-chev"><LuChevronRight size={16} /></span>
                </button>
                <button
                    ref={addEl}
                    type="button"
                    className="p2-tl-add"
                    title={t('添加地图')}
                    disabled={readOnly}
                    onClick={() => {
                        const box = addEl.current?.getBoundingClientRect();
                        setAdding(adding ? null : {x: (box?.right ?? 0) - 200, y: (box?.top ?? 0) - 4});
                    }}
                ><LuPlus size={16} /></button>
            </div>
            <div className="p2-tl-body">
                {open ? (
                    <div className="tme-maps-track">
                        {store.maps.map((item, idx) => {
                            const isDrop = dropAt?.index === idx && dragIndex !== null && dragIndex !== idx;
                            const dropStyle: React.CSSProperties | undefined = isDrop
                                ? (dropAt.after
                                    ? {boxShadow: 'inset -3px 0 0 var(--g-accent)'}
                                    : {boxShadow: 'inset 3px 0 0 var(--g-accent)'})
                                : undefined;
                            return (
                            <button
                                key={item.id}
                                type="button"
                                className={`tme-map${item === map ? ' is-on' : ''}`}
                                style={dragIndex === idx ? {opacity: 0.45} : dropStyle}
                                data-map-id={item.id}
                                draggable={!readOnly && renaming !== item.id && store.maps.length > 1}
                                onDragStart={e => {
                                    setDragIndex(idx);
                                    e.dataTransfer.effectAllowed = 'move';
                                    e.dataTransfer.setData('text/plain', item.id);
                                }}
                                onDragOver={e => {
                                    if (dragIndex === null || dragIndex === idx) return;
                                    e.preventDefault();
                                    e.dataTransfer.dropEffect = 'move';
                                    const r = e.currentTarget.getBoundingClientRect();
                                    setDropAt({index: idx, after: e.clientX > r.left + r.width / 2});
                                }}
                                onDrop={e => {
                                    e.preventDefault();
                                    if (dragIndex === null) return;
                                    const r = e.currentTarget.getBoundingClientRect();
                                    const after = e.clientX > r.left + r.width / 2;
                                    let to = after ? idx + 1 : idx;
                                    if (dragIndex < to) to -= 1;
                                    if (to !== dragIndex) {
                                        reorderMapOp(spriteId, target, dragIndex, to);
                                    }
                                    setDragIndex(null);
                                    setDropAt(null);
                                }}
                                onDragEnd={() => {
                                    setDragIndex(null);
                                    setDropAt(null);
                                }}
                                onClick={e => {
                                    go(item);
                                    focusOnClick(e);
                                }}
                                onDoubleClick={() => !readOnly && setRenaming(item.id)}
                                onKeyDown={e => onItemKeyDown(e, item)}
                                onContextMenu={e => {
                                    e.preventDefault();
                                    setMenu({x: e.clientX, y: e.clientY, items: itemsOf(item)});
                                }}
                            >
                                <MapThumb store={store} map={item} width={94} height={70} revision={revision} />
                                {renaming === item.id ? (
                                    <input
                                        className="tme-text"
                                        autoFocus
                                        defaultValue={item.name}
                                        onFocus={e => e.currentTarget.select()}
                                        onClick={e => e.stopPropagation()}
                                        onBlur={e => rename(item, e.target.value)}
                                        onKeyDown={e => {
                                            e.stopPropagation();
                                            if (e.key === 'Enter' || e.key === 'Escape') {
                                                if (e.key === 'Escape') {
                                                    e.currentTarget.value = item.name;
                                                }
                                                // 键盘改完名，焦点回到这张地图上
                                                const card = e.currentTarget.closest<HTMLElement>('[data-map-id]');
                                                e.currentTarget.blur();
                                                card?.focus({preventScroll: true});
                                            }
                                        }}
                                    />
                                ) : <span>{item.name}</span>}
                            </button>
                            );
                        })}
                    </div>
                ) : null}
            </div>
            {adding ? (
                <Popover at={adding} title={t('添加地图')} onClose={() => setAdding(null)}>
                    <div className="tme-menu">
                        <button type="button" onClick={addMap} title={t('同一角色、相同网格，可用积木「换成地图」切换')}>
                            <LuCopy size={14} />{t('为此角色添加地图')}
                        </button>
                        <button type="button" onClick={() => {
                            setAdding(null);
                            onNewMapSprite();
                        }}><LuFilePlus2 size={14} />{t('新的地图角色…')}</button>
                        <button type="button"
                            title={t('Tiled：请同时选择 .tmj、其引用的 .tsj 和图片。LDtk：请同时选择 .ldtk 及其引用的图片')}
                            onClick={() => {
                                setAdding(null);
                                importEl.current?.click();
                            }}><LuFolderInput size={14} />{t('导入 Tiled / LDtk 地图…')}</button>
                    </div>
                </Popover>
            ) : null}
            <input
                ref={importEl} type="file" accept={MAP_FILE_TYPES} multiple hidden
                onChange={e => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    if (files.length) {
                        importMapFiles(files).catch(error => toast.error((error as Error).message || t('地图导入失败')));
                    }
                }}
            />
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </div>
    );
};

export default MapStrip;
