import React, {useState} from 'react';
import {LuChevronLeft, LuChevronRight, LuEye, LuEyeOff, LuPlus} from 'react-icons/lu';
import {t} from '@/i18n';
import * as m from './data';
import {useEffectThumb} from './thumbs';

/**
 * 左栏：这是谁的页，它的造型（按文件夹），以及选中的那一层上的灯和粒子。
 *
 * 角色那一层：头一行是角色，下面是造型树（「所有造型」→ 文件夹 → 造型，和碰撞页同一棵），再下面是树上
 * 选中那一层的清单 —— 先是它自己的，再灰着列「跟着上一层」的，行尾写着属于哪一层。
 * 场景那一层：头一行是场景，下面是摆在场景里的灯和粒子，再下面是各角色身上的（双击进到那个角色）。
 *
 * 和碰撞页一样是固定的一栏，不浮在画布上。
 */

export interface ListRow {
    ref: m.ItemRef;
    name: string;
    /** 灯的颜色；发射器是效果 id。 */
    colour?: string;
    effect?: string;
    on: boolean;
    /** 灰字：属于哪一层（跟着上一层的）、主人名（场景里「角色身上的」）。 */
    sub?: string;
    /** 跟着上一层的：整行调灰一档。 */
    inherited?: boolean;
    /** 看着的这一帧单独改过它。 */
    framed?: boolean;
    /** 效果被删掉了。 */
    missing?: boolean;
}

const Mini: React.FC<{effect: string}> = ({effect}) => {
    const url = useEffectThumb(effect);
    return <span className="fx-mini" style={url ? {backgroundImage: `url("${url}")`} : undefined} />;
};

const ItemRow: React.FC<{
    row: ListRow;
    selected: boolean;
    readOnly: boolean;
    renaming: boolean;
    carried?: boolean;
    onSelect: () => void;
    onEnter?: () => void;
    onToggle: () => void;
    onRename: (name: string | null) => void;
    onStartRename: () => void;
    onMenu: (at: {x: number; y: number}) => void;
}> = ({row, selected, readOnly, renaming, carried, onSelect, onEnter, onToggle, onRename, onStartRename, onMenu}) => (
    <div
        className={`fx-row${selected ? ' is-on' : ''}${row.on ? '' : ' is-hidden'}${row.inherited ? ' is-inherited' : ''}`}
        role="button"
        tabIndex={0}
        data-item={`${row.ref.kind}:${row.ref.id}`}
        onClick={onSelect}
        onDoubleClick={() => (carried ? onEnter?.() : (readOnly ? undefined : onStartRename()))}
        onKeyDown={e => {
            if (e.key === 'Enter' && !renaming) {
                onSelect();
            }
        }}
        onContextMenu={e => {
            e.preventDefault();
            onSelect();
            onMenu({x: e.clientX, y: e.clientY});
        }}
    >
        {row.ref.kind === 'light' ?
            <span className="fx-dot" style={row.on ? {background: row.colour} : undefined} /> :
            <Mini effect={row.effect ?? ''} />}
        {renaming ? (
            <input
                className="p2-layer-rename"
                autoFocus
                defaultValue={row.name}
                onClick={e => e.stopPropagation()}
                onFocus={e => e.currentTarget.select()}
                onBlur={e => onRename(e.currentTarget.value)}
                onKeyDown={e => {
                    e.stopPropagation();
                    if (e.key === 'Enter') {
                        e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                        onRename(null);
                    }
                }}
            />
        ) : <span className="fx-row-name">{row.name}</span>}
        {row.framed ? <span className="fx-row-flag" title={t('当前帧有覆盖值')}>{t('帧覆盖')}</span> : null}
        {row.missing ? <span className="fx-row-sub is-warn">{t('效果已丢失')}</span> : null}
        {row.sub ? <span className="fx-row-sub">{row.sub}</span> : null}
        {carried ? null : (
            <button
                type="button"
                className={`fx-row-eye${row.on ? '' : ' is-active'}`}
                title={row.on ? t('禁用') : t('启用')}
                disabled={readOnly}
                onClick={e => {
                    e.stopPropagation();
                    onToggle();
                }}
            >{row.on ? <LuEye size={13} /> : <LuEyeOff size={13} />}</button>
        )}
    </div>
);

export const ListCard: React.FC<{
    /** 角色那一层给角色，场景那一层是 null。 */
    owner: m.Any | null;
    title: string;
    thumb: string;
    sub?: string;
    /** 场景那一层头一行行尾的眼睛：光照总开关（没装光照就不画）。 */
    sceneOn?: boolean | null;
    onSceneToggle?: () => void;
    /** 角色那一层：造型树。 */
    tree?: React.ReactNode;
    /** 清单那一截的标题（「宝箱上的」「摆在场景里的」）。 */
    listTitle: string;
    /** 清单标题右边的一句小字（「穿这张时亮」）。 */
    listNote?: string;
    lighting: boolean;
    particles: boolean;
    lights: ListRow[];
    emitters: ListRow[];
    /** 跟着上一层的（角色那一层）。 */
    inherited?: ListRow[];
    /** 只有场景那一层有：各角色身上的。 */
    carried?: ListRow[];
    sel: m.Sel;
    readOnly: boolean;
    renaming: m.ItemRef | null;
    onRenaming: (ref: m.ItemRef | null) => void;
    onSelect: (sel: m.Sel) => void;
    onUp: () => void;
    onEnter: (spriteId: string, then: m.ItemRef) => void;
    onAdd: (kind: 'light' | 'emitter', anchor: HTMLElement) => void;
    onToggle: (row: ListRow) => void;
    onRename: (ref: m.ItemRef, name: string) => void;
    onMenu: (at: {x: number; y: number}, sel: m.Sel) => void;
}> = props => {
    const {owner, sel, readOnly, renaming} = props;
    const [carriedOpen, setCarriedOpen] = useState<boolean>(() => {
        try {
            const v = window.localStorage.getItem('gandi3.fx.carried');
            return v === null ? true : v === '1';
        } catch {
            return true;
        }
    });
    const row = (r: ListRow, carried?: boolean): React.ReactElement => (
        <ItemRow
            key={`${r.ref.spriteId}:${r.ref.id}`}
            row={r}
            carried={carried}
            selected={m.sameSel(r.ref, sel)}
            readOnly={readOnly}
            renaming={!carried && Boolean(renaming) && m.sameSel(renaming, r.ref)}
            onSelect={() => props.onSelect(r.ref)}
            onEnter={() => r.ref.spriteId && props.onEnter(r.ref.spriteId, r.ref)}
            onToggle={() => props.onToggle(r)}
            onStartRename={() => props.onRenaming(r.ref)}
            onRename={name => {
                props.onRenaming(null);
                if (name !== null && name.trim() !== r.name) {
                    props.onRename(r.ref, name.trim());
                }
            }}
            onMenu={at => props.onMenu(at, r.ref)}
        />
    );
    const group = (kind: 'light' | 'emitter', title: string, tip: string, rows: ListRow[]): React.ReactElement => (
        <div className="fx-group">
            <div className="fx-group-head">
                <span className="fx-group-title">{title}</span>
                <button type="button" className="fx-group-add" title={tip} aria-label={tip} disabled={readOnly} data-add={kind}
                    onClick={e => props.onAdd(kind, e.currentTarget)}><LuPlus size={14} /></button>
            </div>
            {rows.map(r => row(r))}
            {rows.length === 0 ? <div className="fx-empty">{t('无')}</div> : null}
        </div>
    );
    return (
        <aside className="fx-left">
            <div
                className={`fx-who${sel.kind === 'self' ? ' is-on' : ''}`}
                role="button"
                tabIndex={0}
                onClick={() => props.onSelect({kind: 'self'})}
                onKeyDown={e => e.key === 'Enter' && props.onSelect({kind: 'self'})}
                onContextMenu={e => {
                    e.preventDefault();
                    props.onMenu({x: e.clientX, y: e.clientY}, {kind: 'self'});
                }}
            >
                {owner ? (
                    <button type="button" className="fx-icon fx-up" title={t('返回场景')} aria-label={t('返回场景')} onClick={e => {
                        e.stopPropagation();
                        props.onUp();
                    }}><LuChevronLeft size={15} /></button>
                ) : null}
                <span className={`fx-who-thumb${owner ? '' : ' is-scene'}`} style={props.thumb ? {backgroundImage: `url("${props.thumb}")`} : undefined} />
                <span className="fx-who-name">{props.title}</span>
                {props.sub ? <span className="fx-who-sub">{props.sub}</span> : null}
                {!owner && props.sceneOn !== null && props.sceneOn !== undefined ? (
                    <button type="button" className={`fx-row-eye fx-who-eye${props.sceneOn ? '' : ' is-active'}`} disabled={readOnly}
                        title={props.sceneOn ? t('关闭光照') : t('打开光照')}
                        onClick={e => {
                            e.stopPropagation();
                            props.onSceneToggle?.();
                        }}>{props.sceneOn ? <LuEye size={13} /> : <LuEyeOff size={13} />}</button>
                ) : null}
            </div>
            {props.tree ? (
                <div className="fx-tree">{props.tree}</div>
            ) : null}
            <div className="fx-list">
                <div className="fx-pane-title">
                    <span>{props.listTitle}</span>
                    {props.listNote ? <span className="fx-pane-note">{props.listNote}</span> : null}
                </div>
                {props.lighting ? group('light', t('光源'), t('添加光源'), props.lights) : null}
                {props.particles ? group('emitter', t('粒子发射器'), t('添加粒子发射器'), props.emitters) : null}
                {props.inherited && props.inherited.length ? (
                    <div className="fx-group">
                        <div className="fx-group-head">
                            <span className="fx-group-title">{t('继承')}</span>
                        </div>
                        {props.inherited.map(r => row(r))}
                    </div>
                ) : null}
                {props.carried && props.carried.length ? (
                    <div className="fx-group">
                        <button type="button" className="fx-group-head fx-carried" aria-expanded={carriedOpen} onClick={() => {
                            const next = !carriedOpen;
                            setCarriedOpen(next);
                            try {
                                window.localStorage.setItem('gandi3.fx.carried', next ? '1' : '0');
                            } catch {
                                // 存不了就不记
                            }
                        }}>
                            <span className={`p2-caret${carriedOpen ? ' is-open' : ''}`}><LuChevronRight size={12} /></span>
                            <span className="fx-group-title">{t('角色')}</span>
                            <span className="fx-count">{props.carried.length}</span>
                        </button>
                        {carriedOpen ? props.carried.map(r => row(r, true)) : null}
                    </div>
                ) : null}
            </div>
        </aside>
    );
};
