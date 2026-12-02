import React, {useEffect, useRef, useState} from 'react';
import {
    LuEye, LuEyeOff, LuLayoutGrid, LuLock, LuMapPin, LuPlus, LuSlidersHorizontal, LuSparkles, LuUser
} from 'react-icons/lu';
import Popover from '@/paint2/ui/Popover';
import ContextMenu, {type ContextMenuState} from '@/ui/ContextMenu';
import {ask} from '@/ui/ask';
import {t} from '@/i18n';
import {focusOnClick, fromTextInput, isDeleteKey, isRenameKey} from '@/ui/listKeys';
import {manager, markersOf, type StackRow, type Tilemap, type TileLayer, type TilemapStore, type Tileset} from '../api';
import {addLayerOp, duplicateLayerOp, removeLayerOp, updateLayerOp} from '../ops';
import {update, type Session} from '../session';
import {setUi, type Ui} from './state';

/**
 * 左卡片上半：「图层」。
 *
 * 第一行固定是「标记」——它不参与前后顺序，所以和下面隔一道线。下面是舞台上的前后顺序：这张地图的
 * 图层和别的角色排在同一张表里，上面的在前。别的角色只是参照物（灰的、矮一截），把图层拖到某个
 * 角色的上面就是「排在这个角色前面」，树冠挡住主角就是这么来的。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface Props {
    spriteId: string;
    target: Any;
    store: TilemapStore;
    map: Tilemap;
    /** 选中的那一层（选中的是「标记」时它仍然是上一次的那一层）。 */
    layer: TileLayer | null;
    tileset: Tileset | null;
    session: Session;
    ui: Ui;
    readOnly: boolean;
    revision: number;
}

/** 一串连着的角色超过这么多就把中间的收起来。 */
const SPRITE_RUN = 3;

const Layers: React.FC<Props> = ({spriteId, target, store, map, layer, tileset, session, ui, readOnly, revision}) => {
    void revision;
    void session;
    const tm = manager();
    const rows: StackRow[] = tm.stackOf(target);
    const [dragging, setDragging] = useState<TileLayer | null>(null);
    const [dropAt, setDropAt] = useState<number | null>(null);
    const [renaming, setRenaming] = useState<string | null>(null);
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const [adding, setAdding] = useState<{x: number; y: number} | null>(null);
    const [showAll, setShowAll] = useState(false);
    const addEl = useRef<HTMLButtonElement>(null);
    const listEl = useRef<HTMLDivElement>(null);
    /** 表里现在是哪些行、什么顺序（一串 id）。 */
    const order = rows.map(row => (row.layer ? row.layer.id : String(row.target?.id ?? ''))).join(',');

    // 层多、角色多的作品里表是要滚的：选中的那一行不在看得见的范围里就把它滚出来。
    // 地图页签还藏着的时候挂上来是量不到大小的，所以表的大小一变（显示出来了）也再看一次。
    useEffect(() => {
        const list = listEl.current;
        if (!list) {
            return undefined;
        }
        const reveal = (): void => {
            const row = list.querySelector('.tme-layer.is-on');
            const b = list.getBoundingClientRect();
            if (!row || b.height === 0) {
                return;
            }
            const a = row.getBoundingClientRect();
            if (a.top < b.top) {
                list.scrollTop -= b.top - a.top;
            } else if (a.bottom > b.bottom) {
                list.scrollTop += a.bottom - b.bottom;
            }
        };
        reveal();
        const observer = new ResizeObserver(reveal);
        observer.observe(list);
        return () => observer.disconnect();
        // 表里的行换了顺序也算：作品刚载入时角色是陆续到齐的，前后顺序是后补上的（哪几个角色收成一行跟着变）
    }, [layer?.id, ui.markers, showAll, map.id, order]);

    const select = (item: TileLayer): void => {
        update(spriteId, {layerId: item.id});
        setUi(spriteId, {
            markers: false, pickTiles: false,
            // 右卡片开着在看图层：跟到新选中的这一层
            ...(ui.inspect?.kind === 'layer' ? {inspect: {kind: 'layer' as const, id: item.id}} : {})
        });
    };

    const drop = (): void => {
        if (dragging && dropAt !== null && !readOnly) {
            const from = rows.findIndex(row => row.layer === dragging);
            const next = rows.filter(row => row.layer !== dragging);
            // 拿掉自己以后，落点在自己原来位置之下的要往上收一格
            next.splice(dropAt > from ? dropAt - 1 : dropAt, 0, rows[from]);
            tm.arrange(target, map, next);
        }
        setDragging(null);
        setDropAt(null);
    };

    const remove = (item: TileLayer): void => {
        if (map.layers.length <= 1) {
            return;
        }
        removeLayerOp(spriteId, target, map, item);
        if (layer === item) {
            update(spriteId, {layerId: map.layers[0]?.id ?? null});
        }
        if (ui.inspect?.kind === 'layer' && ui.inspect.id === item.id) {
            setUi(spriteId, {inspect: null});
        }
    };

    /** 右键「删除」和 Delete 键共用：画过格子的层先问一句。 */
    const askRemove = (item: TileLayer): void => {
        if (map.layers.length <= 1) {
            return;
        }
        (item.count > 0 ? ask({
            title: t('删除图层「{name}」？', {name: item.name}),
            body: t('图层上已绘制的 {n} 格将一并删除。可撤销。', {n: item.count}),
            okLabel: t('删除'),
            danger: true
        }) : Promise.resolve(true)).then(ok => {
            if (ok) {
                remove(item);
                // 那一行没了：焦点交给现在选中的那一层，接着按键还在图层表里
                requestAnimationFrame(() => {
                    listEl.current?.querySelector<HTMLElement>('.tme-layer.is-on[tabindex]')?.focus({preventScroll: true});
                });
            }
        }).catch(() => undefined);
    };

    /**
     * 图层表的键：F2 改名、Delete 删除（规矩见 ui/listKeys.ts）。只认焦点所在的那一行；
     * 消费掉，地图页根上的键表就不会再拿这个 Delete 去清选区。
     */
    const onListKeyDown = (e: React.KeyboardEvent): void => {
        if (readOnly || fromTextInput(e)) {
            return;
        }
        const row = (e.target as HTMLElement).closest<HTMLElement>('[data-layer-id]');
        const item = row ? map.layers.find(one => one.id === row.dataset.layerId) : null;
        if (!item) {
            return;
        }
        if (isRenameKey(e)) {
            e.preventDefault();
            e.stopPropagation();
            setRenaming(item.id);
        } else if (isDeleteKey(e)) {
            e.preventDefault();
            e.stopPropagation();
            askRemove(item);
        }
    };

    const addTiles = (): void => {
        const made = addLayerOp(spriteId, target, map, t('图层 {n}', {n: map.layers.length + 1}));
        update(spriteId, {layerId: made.id});
        setUi(spriteId, {markers: false});
        setAdding(null);
    };

    /** 加一层照着 `source` 按规则铺的。规则先是空的，左卡片下半马上换成规则。 */
    const addRules = (source: TileLayer): void => {
        const made = addLayerOp(spriteId, target, map, t('图层 {n}', {n: map.layers.length + 1}));
        const ruleset = tm.addRuleset(target, {name: made.name, tilesetId: tileset?.id ?? store.tilesets[0]?.id ?? null});
        tm.updateLayer(target, map, made, {auto: {source: source.id, rules: ruleset.id}, collide: false});
        update(spriteId, {layerId: made.id});
        setUi(spriteId, {markers: false});
        setAdding(null);
    };

    const openMenu = (e: React.MouseEvent, item: TileLayer): void => {
        e.preventDefault();
        if (readOnly) {
            return;
        }
        select(item);
        setMenu({
            x: e.clientX, y: e.clientY,
            items: [
                {label: t('设置'), onClick: () => setUi(spriteId, {inspect: {kind: 'layer', id: item.id}})},
                {label: t('重命名'), hint: 'F2', onClick: () => setRenaming(item.id)},
                {
                    label: t('复制图层'), disabled: Boolean(item.auto),
                    onClick: () => {
                        const made = duplicateLayerOp(spriteId, target, map, item, t('{name} 副本', {name: item.name}));
                        update(spriteId, {layerId: made.id});
                    }
                },
                {
                    label: item.locked ? t('解锁') : t('锁定'), border: true,
                    onClick: () => updateLayerOp(spriteId, target, map, item, {locked: !item.locked})
                },
                {
                    label: item.visible ? t('隐藏') : t('显示'),
                    onClick: () => updateLayerOp(spriteId, target, map, item, {visible: !item.visible})
                },
                {
                    label: t('删除'), dangerous: true, hint: 'Delete', disabled: map.layers.length <= 1,
                    onClick: () => askRemove(item)
                }
            ]
        });
    };

    /* 一串连着的角色只留头尾两个，中间收成一行「还有 N 个角色」。 */
    const hidden = new Set<number>();
    const moreAt = new Map<number, number>();
    if (!showAll) {
        let start = -1;
        for (let i = 0; i <= rows.length; i++) {
            const sprite = i < rows.length && !rows[i].layer;
            if (sprite && start < 0) {
                start = i;
            } else if (!sprite && start >= 0) {
                const length = i - start;
                if (length > SPRITE_RUN) {
                    for (let k = start + 1; k < i - 1; k++) {
                        hidden.add(k);
                    }
                    moreAt.set(start + 1, length - 2);
                }
                start = -1;
            }
        }
    }

    const marks = markersOf(map).length;

    return (
        <div className="p2-layers">
            <div className="p2-layers-head">
                <span className="p2-layers-title">{t('图层')}</span>
                <button
                    ref={addEl}
                    type="button"
                    className="tme-layers-add"
                    title={t('添加图层')}
                    disabled={readOnly}
                    onClick={() => {
                        const box = addEl.current?.getBoundingClientRect();
                        // 只有一层可照着时也给选：规则层要有一层当范围
                        setAdding(adding ? null : {x: box?.left ?? 0, y: box?.bottom ?? 0});
                    }}
                ><LuPlus size={14} /></button>
            </div>
            <div
                ref={listEl}
                className={`p2-layers-list tme-layers-list${readOnly ? ' is-readonly' : ''}`}
                onDragOver={e => e.preventDefault()}
                onDrop={drop}
                onKeyDown={onListKeyDown}
            >
                <div
                    className={`p2-layer tme-layer${ui.markers ? ' is-on' : ''}${ui.hideMarkers ? ' is-hidden' : ''}`}
                    onClick={() => setUi(spriteId, {markers: true, pickTiles: false})}
                >
                    <button
                        type="button"
                        className="p2-layer-btn tme-eye"
                        title={ui.hideMarkers ? t('显示标记') : t('隐藏标记')}
                        onClick={e => {
                            e.stopPropagation();
                            setUi(spriteId, {hideMarkers: !ui.hideMarkers});
                        }}
                    >{ui.hideMarkers ? <LuEyeOff size={14} /> : <LuEye size={14} />}</button>
                    <span className="tme-kind-icon"><LuMapPin size={14} /></span>
                    <span className="p2-layer-name">{t('标记')}</span>
                    {marks ? <span className="tme-count">{marks}</span> : null}
                </div>
                <div className="tme-layers-rule" />
                {rows.map((row, index) => {
                    if (hidden.has(index)) {
                        const n = moreAt.get(index);
                        return n ? (
                            <div
                                key={`more-${index}`}
                                className="p2-layer tme-layer is-sprite is-more"
                                onClick={() => setShowAll(true)}
                            ><span className="p2-layer-name">{t('还有 {n} 个角色', {n})}</span></div>
                        ) : null;
                    }
                    const item = row.layer;
                    const line = dropAt === index ? ' is-drop-above' :
                        (dropAt === index + 1 && index === rows.length - 1 ? ' is-drop-below' : '');
                    const over = (e: React.DragEvent): void => {
                        e.preventDefault();
                        const box = e.currentTarget.getBoundingClientRect();
                        setDropAt(e.clientY < box.top + (box.height / 2) ? index : index + 1);
                    };
                    if (!item) {
                        return (
                            <div key={`s-${row.target.id}`} className={`p2-layer tme-layer is-sprite${line}`} onDragOver={over}>
                                <span className="tme-kind-icon"><LuUser size={13} /></span>
                                <span className="p2-layer-name">{row.target.getName()}</span>
                            </div>
                        );
                    }
                    const on = !ui.markers && item === layer;
                    const inspecting = ui.inspect?.kind === 'layer' && ui.inspect.id === item.id;
                    return (
                        <div
                            key={item.id}
                            className={`p2-layer tme-layer${on ? ' is-on' : ''}${item.visible ? '' : ' is-hidden'}${line}`}
                            data-layer-id={item.id}
                            // 点一下就拿到键盘焦点（F2 / Delete 认焦点所在的那一行）；Tab 只停在选中的那一层
                            tabIndex={on ? 0 : -1}
                            draggable={renaming !== item.id && !readOnly}
                            onDragStart={e => {
                                setDragging(item);
                                e.dataTransfer.effectAllowed = 'move';
                                e.dataTransfer.setData('text/plain', item.name);
                            }}
                            onDragEnd={() => {
                                setDragging(null);
                                setDropAt(null);
                            }}
                            onDragOver={over}
                            onClick={e => {
                                select(item);
                                focusOnClick(e);
                            }}
                            onDoubleClick={() => !readOnly && setRenaming(item.id)}
                            onContextMenu={e => openMenu(e, item)}
                        >
                            <button
                                type="button"
                                className="p2-layer-btn tme-eye"
                                title={item.visible ? t('隐藏') : t('显示')}
                                onClick={e => {
                                    e.stopPropagation();
                                    updateLayerOp(spriteId, target, map, item, {visible: !item.visible});
                                }}
                            >{item.visible ? <LuEye size={14} /> : <LuEyeOff size={14} />}</button>
                            <span className="tme-kind-icon">{item.auto ? <LuSparkles size={14} /> : <LuLayoutGrid size={14} />}</span>
                            {renaming === item.id ? (
                                <input
                                    className="p2-layer-rename"
                                    autoFocus
                                    defaultValue={item.name}
                                    onFocus={e => e.currentTarget.select()}
                                    onClick={e => e.stopPropagation()}
                                    onBlur={e => {
                                        const name = e.target.value.trim();
                                        // 积木按名字点图层：不能重名
                                        if (name && name !== item.name && !map.layers.some(other => other.name === name)) {
                                            updateLayerOp(spriteId, target, map, item, {name});
                                        }
                                        setRenaming(null);
                                    }}
                                    onKeyDown={e => {
                                        e.stopPropagation();
                                        if (e.key === 'Enter' || e.key === 'Escape') {
                                            if (e.key === 'Escape') {
                                                e.currentTarget.value = item.name;
                                            }
                                            // 键盘改完名，焦点回到这一行（不然掉到页面上，接着按键没人接）
                                            const row = e.currentTarget.closest<HTMLElement>('[data-layer-id]');
                                            e.currentTarget.blur();
                                            row?.focus({preventScroll: true});
                                        }
                                    }}
                                />
                            ) : <span className="p2-layer-name">{item.name}</span>}
                            {item.auto ? <span className="tme-badge">{t('规则')}</span> : null}
                            {item.collide ? null : <span className="tme-badge" title={t('不参与碰撞')}>{t('装饰')}</span>}
                            {item.sort === 'row' ? <span className="tme-badge">{t('按行')}</span> : null}
                            {on ? (
                                <button
                                    type="button"
                                    className={`p2-layer-btn tme-set${inspecting ? ' is-on' : ''}`}
                                    title={t('图层设置')}
                                    onClick={e => {
                                        e.stopPropagation();
                                        setUi(spriteId, {inspect: inspecting ? null : {kind: 'layer', id: item.id}});
                                    }}
                                ><LuSlidersHorizontal size={13} /></button>
                            ) : null}
                            <button
                                type="button"
                                className={`p2-layer-btn tme-lock${item.locked ? ' is-locked' : ''}`}
                                title={item.locked ? t('解锁') : t('锁定，禁止绘制')}
                                onClick={e => {
                                    e.stopPropagation();
                                    updateLayerOp(spriteId, target, map, item, {locked: !item.locked});
                                }}
                            ><LuLock size={14} /></button>
                        </div>
                    );
                })}
            </div>
            {adding ? (
                <Popover at={adding} title={t('添加图层')} onClose={() => setAdding(null)}>
                    <div className="tme-menu">
                        <button type="button" onClick={addTiles}><LuLayoutGrid size={14} />{t('瓦片层')}</button>
                        {map.layers.filter(other => !other.auto).map(other => (
                            <button key={other.id} type="button" onClick={() => addRules(other)}
                                title={t('此图层无需手绘：按规则在「{name}」的范围内自动生成（描边、散布花草、补阴影）', {name: other.name})}>
                                <LuSparkles size={14} />{t('规则层：依据「{name}」', {name: other.name})}
                            </button>
                        ))}
                    </div>
                </Popover>
            ) : null}
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </div>
    );
};

export default Layers;
