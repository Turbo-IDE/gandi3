import React, {useRef, useState} from 'react';
import {LuAnchor, LuChevronDown, LuCornerDownRight, LuEye, LuEyeOff, LuMapPin, LuPlus} from 'react-icons/lu';
import {TextRow} from '@/engine/TextRow';
import {popRect} from '@/ui/AnchorPop';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import type {Api} from './api';
import type {Selection} from './ctx';
import {type Any, type Effect, type KidWhen, LIMITS, fmt, parentsOf, treeOrder} from './model';
import {EffectPop, KID_WHEN, LayerPop, type PopAt} from './pops';
import {EffectThumb, LayerIcon} from './thumbs';
import {t} from '@/i18n';

/**
 * 左卡片：这个效果由什么组成。从上到下：效果（点开换一个）→ 层（一棵树，被生出来的层缩进挂在生它的那层下面）
 * → 参数（对外的旋钮）→ 放到角色上。
 */

export interface LeftOps {
    select: (sel: Selection) => void;
    setHidden: (ids: string[]) => void;
    addLayer: (from: string | null) => void;
    duplicateLayer: (id: string) => void;
    removeLayer: (id: string) => void;
    renameLayer: (id: string, name: string) => void;
    reorderLayer: (id: string, before: string) => void;
    shiftLayer: (id: string, by: number) => void;
    setMain: (id: string) => void;
    addKid: (parentId: string, when: KidWhen) => void;
    addParam: () => void;
    removeParam: (id: string) => void;
    openEffect: (id: string | null) => void;
    renameEffect: (name: string) => void;
    duplicateEffect: () => void;
    deleteEffect: () => void;
    place: (() => void) | null;
    /** 「放到…」那颗钮上写谁。 */
    placeLabel: string;
    menu: (at: {x: number; y: number}, items: ContextMenuItem[]) => void;
}

export const layerMenu = (effect: Effect, id: string, ops: LeftOps, rename: () => void): ContextMenuItem[] => {
    const i = effect.layers.findIndex(l => l.id === id);
    const full = effect.layers.length >= LIMITS.layers;
    return [
        {label: t('重命名'), onClick: rename},
        {label: t('复制图层'), disabled: full, onClick: () => ops.duplicateLayer(id)},
        {label: t('添加子粒子'), disabled: full, children: KID_WHEN.map(k => ({label: t(k.card), onClick: () => ops.addKid(id, k.when)}))},
        {label: t('上移一层'), border: true, disabled: i >= effect.layers.length - 1, onClick: () => ops.shiftLayer(id, 1)},
        {label: t('下移一层'), disabled: i <= 0, onClick: () => ops.shiftLayer(id, -1)},
        {label: t('设为定位层'), disabled: effect.main === id || effect.layers.length < 2, onClick: () => ops.setMain(id)},
        {label: t('删除'), dangerous: true, disabled: effect.layers.length <= 1, onClick: () => ops.removeLayer(id)}
    ];
};

export const LeftCard: React.FC<{
    api: Api;
    controller: Any;
    effect: Effect;
    /** 没存进控制器的改动也要让效果的小图跟着变。 */
    signature: string;
    selection: Selection;
    layerId: string;
    hidden: string[];
    readOnly: boolean;
    ops: LeftOps;
}> = ({api, controller, effect, signature, selection, layerId, hidden, readOnly, ops}) => {
    const [pop, setPop] = useState<{kind: 'effect' | 'layer'; at: PopAt} | null>(null);
    const [renaming, setRenaming] = useState<string | null>(null);
    const [renamingEffect, setRenamingEffect] = useState(false);
    const [dragId, setDragId] = useState<string | null>(null);
    const [dropId, setDropId] = useState<string | null>(null);
    const dragRef = useRef<string | null>(null);
    const card = useRef<HTMLDivElement>(null);
    const rows = treeOrder(effect);
    const parents = parentsOf(effect);
    const tops = effect.layers.filter(l => !parents.has(l.id)).length;
    const full = effect.layers.length >= LIMITS.layers;
    const current = effect.layers.find(l => l.id === layerId);

    const openPop = (kind: 'effect' | 'layer') => (ev: React.MouseEvent<HTMLElement>): void => {
        const beside = card.current ? popRect(card.current) : null;
        setPop(pop?.kind === kind ? null : {kind, at: {anchor: popRect(ev.currentTarget), beside: kind === 'layer' ? beside : null, opener: ev.currentTarget}});
    };

    return (
        <div className="ped-left-inner" ref={card}>
            {renamingEffect ? (
                <div className="ped-effect is-renaming">
                    <span className="ped-thumb"><EffectThumb api={api} effect={effect} size={56} signature={signature} /></span>
                    <TextRow value={effect.name} autoFocus selectOnFocus ariaLabel={t('效果名称')} className="ped-effect-input"
                        onCommit={v => {
                            setRenamingEffect(false);
                            ops.renameEffect(v);
                        }} />
                </div>
            ) : (
                <button type="button" className={`ped-effect${pop?.kind === 'effect' ? ' is-open' : ''}`} title={t('切换、重命名、复制或删除效果')} onClick={openPop('effect')}
                    onDoubleClick={() => {
                        if (!effect.builtin && !readOnly) {
                            setPop(null);
                            setRenamingEffect(true);
                        }
                    }}>
                    <span className="ped-thumb"><EffectThumb api={api} effect={effect} size={56} signature={signature} /></span>
                    <span className="ped-effect-name">{effect.name}</span>
                    <LuChevronDown size={14} />
                </button>
            )}
            <div className="p2-layers">
                <div className="p2-layers-head">
                    <span className="p2-layers-title">{t('图层')}</span>
                    <button type="button" className="p2-order-btn" data-add="layer" disabled={readOnly || full} title={full ? t('每个效果最多 {n} 个图层', {n: LIMITS.layers}) : t('添加图层')}
                        aria-label={t('添加图层')} onClick={openPop('layer')}><LuPlus size={14} /></button>
                </div>
                <div className="p2-layers-list" role="listbox" aria-label={t('图层')}
                    onDragOver={ev => {
                        if (dragRef.current) {
                            ev.preventDefault();
                        }
                    }}
                    onDrop={ev => {
                        // 拖到列表的空白处 = 放到最后
                        if (dragRef.current && ev.target === ev.currentTarget) {
                            ev.preventDefault();
                            ops.reorderLayer(dragRef.current, '');
                        }
                        dragRef.current = null;
                        setDragId(null);
                        setDropId(null);
                    }}>
                    {rows.map(({layer, depth}) => {
                        const off = hidden.includes(layer.id);
                        const on = selection.kind === 'layer' && layer.id === layerId;
                        return (
                            <div key={layer.id} role="option" aria-selected={on} data-layer={layer.id}
                                className={`p2-layer ped-layer${on ? ' is-on' : ''}${depth ? ' is-kid' : ''}${off ? ' is-hidden' : ''}${dropId === layer.id && dragId && dragId !== layer.id ? ' is-drop-above' : ''}${dragId === layer.id ? ' is-dragging' : ''}`}
                                style={{paddingLeft: 12 + depth * 16}}
                                draggable={!readOnly && renaming !== layer.id}
                                onClick={() => ops.select({kind: 'layer', id: layer.id})}
                                onDoubleClick={() => (readOnly ? undefined : setRenaming(layer.id))}
                                onDragStart={ev => {
                                    dragRef.current = layer.id;
                                    setDragId(layer.id);
                                    ev.dataTransfer.effectAllowed = 'move';
                                    ev.dataTransfer.setData('text/plain', layer.id);
                                }}
                                onDragOver={ev => {
                                    if (dragRef.current) {
                                        ev.preventDefault();
                                        setDropId(layer.id);
                                    }
                                }}
                                onDrop={ev => {
                                    ev.preventDefault();
                                    ev.stopPropagation();
                                    if (dragRef.current) {
                                        ops.reorderLayer(dragRef.current, layer.id);
                                    }
                                    dragRef.current = null;
                                    setDragId(null);
                                    setDropId(null);
                                }}
                                onDragEnd={() => {
                                    dragRef.current = null;
                                    setDragId(null);
                                    setDropId(null);
                                }}
                                onContextMenu={ev => {
                                    ev.preventDefault();
                                    ops.select({kind: 'layer', id: layer.id});
                                    if (!readOnly) {
                                        ops.menu({x: ev.clientX, y: ev.clientY}, layerMenu(effect, layer.id, ops, () => setRenaming(layer.id)));
                                    }
                                }}>
                                {depth ? <span className="ped-kid-mark" aria-hidden="true"><LuCornerDownRight size={12} /></span> : null}
                                <LayerIcon api={api} layer={layer} />
                                {renaming === layer.id ? (
                                    <TextRow value={layer.name} autoFocus selectOnFocus ariaLabel={t('图层名称')} className="ped-layer-input"
                                        onCommit={v => {
                                            setRenaming(null);
                                            ops.renameLayer(layer.id, v);
                                        }} />
                                ) : <span className="p2-layer-name">{layer.name}</span>}
                                {tops > 1 && layer.id === effect.main ? <span className="ped-anchor" title={t('放置到角色上时，位置和方向以此图层为准')}><LuAnchor size={12} /></span> : null}
                                <button type="button" className={`p2-layer-btn${off ? ' is-off' : ''}`} title={off ? t('在预览中显示') : t('在预览中隐藏')} aria-pressed={!off}
                                    onClick={ev => {
                                        ev.stopPropagation();
                                        ops.setHidden(off ? hidden.filter(x => x !== layer.id) : [...hidden, layer.id]);
                                    }}
                                    onDoubleClick={ev => ev.stopPropagation()}>{off ? <LuEyeOff size={14} /> : <LuEye size={14} />}</button>
                            </div>
                        );
                    })}
                </div>
            </div>
            <div className="ped-params">
                <div className="p2-layers-head">
                    <span className="p2-layers-title">{t('参数')}</span>
                    <button type="button" className="p2-order-btn" data-add="param" disabled={readOnly || effect.params.length >= LIMITS.params}
                        title={effect.params.length >= LIMITS.params ? t('每个效果最多 {n} 个参数', {n: LIMITS.params}) : t('添加参数：放置到角色后仍可调整、也可由积木修改的数值。也可在任意数值上右键选择「提升为参数」')}
                        aria-label={t('添加参数')} onClick={ops.addParam}><LuPlus size={14} /></button>
                </div>
                {effect.params.map(p => (
                    <div key={p.id} role="option" aria-selected={selection.kind === 'param' && selection.id === p.id} data-param={p.id} tabIndex={0}
                        className={`p2-layer ped-param${selection.kind === 'param' && selection.id === p.id ? ' is-on' : ''}`}
                        onClick={() => ops.select({kind: 'param', id: p.id})}
                        onKeyDown={ev => {
                            if ((ev.key === 'Delete' || ev.key === 'Backspace') && !readOnly) {
                                ev.preventDefault();
                                ev.stopPropagation();
                                ops.removeParam(p.id);
                            }
                        }}
                        onContextMenu={ev => {
                            ev.preventDefault();
                            ops.select({kind: 'param', id: p.id});
                            if (!readOnly) {
                                ops.menu({x: ev.clientX, y: ev.clientY}, [{label: t('删除'), dangerous: true, onClick: () => ops.removeParam(p.id)}]);
                            }
                        }}>
                        <span className="ped-param-dot" />
                        <span className="p2-layer-name">{p.name}</span>
                        {p.type === 'color' ? <span className="ped-param-chip" style={{background: String(p.default)}} /> :
                            <span className="ped-param-v">{p.type === 'bool' ? (p.default ? t('开') : t('关')) : fmt(Number(p.default))}</span>}
                    </div>
                ))}
            </div>
            {ops.place ? (
                <div className="ped-left-foot">
                    <button type="button" className="p2-text-button ped-place" onClick={ops.place}><LuMapPin size={13} /><span>{ops.placeLabel}</span></button>
                </div>
            ) : null}
            {pop?.kind === 'layer' ? (
                <LayerPop at={pop.at} api={api} controller={controller} onClose={() => setPop(null)} onPick={from => ops.addLayer(from)}
                    duplicate={current ? {name: current.name, disabled: full, onClick: () => ops.duplicateLayer(current.id)} : undefined} />
            ) : null}
            {pop?.kind === 'effect' ? (
                <EffectPop at={pop.at} api={api} controller={controller} current={effect} onClose={() => setPop(null)} onOpen={ops.openEffect}
                    onRename={() => setRenamingEffect(true)} onDuplicate={ops.duplicateEffect} onDelete={ops.deleteEffect} />
            ) : null}
        </div>
    );
};
