import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import {LuPackagePlus} from 'react-icons/lu';
import {SceneNode, docBounds, findNode, matrixTo} from '../model/doc';
import {vec} from '../model/geom';
import {draw, paintTheme} from '../render/render';
import {fit} from '../render/viewport';
import {useTheme, useThemeRevision} from '@/theme';
import {Component, addComponent, components, hydrate, onComponentsChanged, removeComponent,
    renameComponent} from './components';
import {Editor} from './useEditor';
import {t} from '@/i18n';

const THUMB = 44;

const Thumb: React.FC<{nodes: SceneNode[]}> = ({nodes}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    const theme = useTheme();
    const rev = useThemeRevision();
    const [ready, setReady] = useState<SceneNode[] | null>(null);
    useEffect(() => {
        let cancelled = false;
        setReady(null);
        hydrate(nodes).then(list => {
            if (!cancelled) setReady(list);
        });
        return () => { cancelled = true; };
    }, [nodes]);
    useEffect(() => {
        const el = ref.current;
        if (!el || !ready) return;
        const doc = {children: ready, rotationCentre: vec(0, 0)};
        const bounds = docBounds(doc);
        const ratio = window.devicePixelRatio || 1;
        el.width = THUMB * ratio;
        el.height = THUMB * ratio;
        const ctx = el.getContext('2d');
        if (!ctx || !bounds) return;
        ctx.clearRect(0, 0, el.width, el.height);
        draw(ctx, {doc, view: fit(bounds, {x: 0, y: 0, width: THUMB, height: THUMB}, 4),
            theme: paintTheme(theme), width: THUMB * ratio, height: THUMB * ratio, ratio,
            showGrid: false, showOrigin: false});
    }, [ready, theme, rev]);
    return <canvas ref={ref} className="p2-comp-thumb" width={THUMB} height={THUMB} />;
};

export const COMPONENT_MIME = 'application/x-paint2-component';

const Tile: React.FC<{item: Component; onStamp: () => void; onMenu: (at: {x: number; y: number}) => void}> = ({item, onStamp, onMenu}) => (
    <button type="button" className="p2-comp" title={t('{name}：拖入画布，或点击插入画布中心', {name: item.name})}
        draggable onDragStart={e => { e.dataTransfer.effectAllowed = 'copy'; e.dataTransfer.setData(COMPONENT_MIME, item.name); }}
        onClick={onStamp} onContextMenu={e => { e.preventDefault(); e.stopPropagation(); onMenu({x: e.clientX, y: e.clientY}); }}>
        <Thumb nodes={item.nodes} /><span className="p2-comp-name">{item.name}</span>
    </button>
);

const RenameDialog: React.FC<{name: string; onCancel: () => void; onRename: (name: string) => void}> = ({name, onCancel, onRename}) => {
    const input = useRef<HTMLInputElement>(null);
    const [value, setValue] = useState(name);
    useEffect(() => {
        input.current?.focus(); input.current?.select();
        const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') onCancel(); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [onCancel]);
    return createPortal(
        <div className="p2-comp-dialog-backdrop" onMouseDown={e => { if (e.target === e.currentTarget) onCancel(); }}>
            <form className="p2-comp-dialog" role="dialog" aria-modal="true" aria-labelledby="p2-comp-dialog-title"
                onSubmit={e => { e.preventDefault(); if (value) onRename(value); }}>
                <h2 id="p2-comp-dialog-title">{t('重命名组件')}</h2>
                <label htmlFor="p2-comp-dialog-input">{t('组件名字')}</label>
                <input ref={input} id="p2-comp-dialog-input" value={value} onChange={e => setValue(e.target.value)} />
                <div className="p2-comp-dialog-actions"><button type="button" onClick={onCancel}>{t('取消')}</button><button type="submit">{t('确定')}</button></div>
            </form>
        </div>, document.body
    );
};

const TileMenu: React.FC<{at: {x: number; y: number}; name: string; onClose: () => void; onRename: () => void; onRemove: () => void}> = ({at, name, onClose, onRename, onRemove}) => {
    const root = useRef<HTMLDivElement>(null);
    const [pos, setPos] = useState(at);
    useLayoutEffect(() => { const box = root.current?.getBoundingClientRect(); if (box) setPos({x: Math.max(8, Math.min(at.x, window.innerWidth - box.width - 8)), y: Math.max(8, Math.min(at.y, window.innerHeight - box.height - 8))}); }, [at]);
    useEffect(() => { const down = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) onClose(); }; const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); }; window.addEventListener('pointerdown', down, true); window.addEventListener('keydown', key, true); return () => { window.removeEventListener('pointerdown', down, true); window.removeEventListener('keydown', key, true); }; }, [onClose]);
    const pick = (fn: () => void) => () => { fn(); onClose(); };
    return createPortal(<div ref={root} className="p2-comp-menu" style={{left: pos.x, top: pos.y}}><div className="p2-comp-menu-name">{name}</div><button type="button" onClick={pick(onRename)}>{t('重命名…')}</button><button type="button" className="is-danger" onClick={pick(onRemove)}>{t('删除')}</button></div>, document.body);
};

const DEFAULT_H = 190;
const MIN_H = 34;

const ComponentsPanel: React.FC<{editor: Editor; onStamp: (item: Component) => void}> = ({editor, onStamp}) => {
    const [list, setList] = useState(components);
    useEffect(() => onComponentsChanged(() => setList(components())), []);
    const some = editor.selection.length > 0;
    const [menu, setMenu] = useState<{x: number; y: number; name: string} | null>(null);
    const [rename, setRename] = useState<string | null>(null);
    const [height, setHeight] = useState(() => { const saved = Number(window.localStorage.getItem('paint2.compsHeight')); return Number.isFinite(saved) && saved >= MIN_H ? saved : DEFAULT_H; });
    const root = useRef<HTMLDivElement>(null);
    const onGrab = (e: React.PointerEvent): void => { e.preventDefault(); const top = root.current?.getBoundingClientRect().top ?? 0; const card = root.current?.parentElement?.getBoundingClientRect(); const max = Math.max(MIN_H, (card ? card.bottom - top : 600) - 120); let last = height; const move = (ev: PointerEvent) => { last = Math.round(Math.min(max, Math.max(MIN_H, ev.clientY - top))); setHeight(last); }; const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.localStorage.setItem('paint2.compsHeight', String(last)); }; window.addEventListener('pointermove', move); window.addEventListener('pointerup', up); };
    const save = (): void => { const nodes = some ? editor.selection.map(id => { const node = findNode(editor.doc, id); return node ? {...node, transform: matrixTo(editor.doc, id)} : null; }).filter((n): n is SceneNode => !!n) : editor.doc.children; const name = addComponent(t('组件 {p}', {p: components().length + 1}), nodes); editor.say(name ? t('已存为「{name}」', {name}) : t('无法将当前内容保存为组件')); };
    return <div className="p2-comps" ref={root} style={{height}}><div className="p2-comps-head"><span className="p2-comps-title">{t('组件')}</span><button type="button" className="p2-comps-add" title={some ? t('将所选图形存为组件') : t('将整张造型存为组件')} onMouseDown={e => e.preventDefault()} onClick={save}><LuPackagePlus size={14} /></button></div>{list.length === 0 ? <div className="p2-hint p2-hint-tight">{t('已保存的组件可拖入画布重复使用。组件库在本机的所有作品间共享。')}</div> : <div className="p2-comps-grid">{list.map(item => <Tile key={item.name} item={item} onStamp={() => onStamp(item)} onMenu={at => setMenu({...at, name: item.name})} />)}</div>}<div className="p2-comps-grip" title={t('拖动调整高度')} onPointerDown={onGrab} />{menu ? <TileMenu at={menu} name={menu.name} onClose={() => setMenu(null)} onRename={() => setRename(menu.name)} onRemove={() => removeComponent(menu.name)} /> : null}{rename ? <RenameDialog name={rename} onCancel={() => setRename(null)} onRename={next => { renameComponent(rename, next); setRename(null); }} /> : null}</div>;
};

export default ComponentsPanel;
