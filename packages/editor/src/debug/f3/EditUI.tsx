/**
 * F3 调试信息的编辑模式（React 那一半）：
 *
 * - 顶上一条：页签（悬停出 ×、右键菜单、双击改名、拖动排序、「＋」新建）、撤销 / 重做、「完成」。
 * - 右边常驻的一块（停靠在舞台右侧，叠加层的右栏给它让位）：「数据源」「这一行」「外观」三页。
 *   数据源每项一个勾选框 —— 勾上加到当前页、取消从当前页拿掉，连着勾面板不关；任何一项（或 Shift / Ctrl
 *   多选的几项）都能直接拖进左栏或右栏，落点由叠加层画插入线（overlay 的 dropAt）。
 *
 * 叠加层本身是手写 DOM（overlay.ts）。这几块挂在 body 上的一个根里，位置贴着舞台算（舞台全屏时也盖得住：
 * 层级 410，全屏舞台是 400）。画中画窗口里不画（React 根在主窗口）。
 */
import React, {useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {t, tm} from '@/i18n';
import {ColourSwatch} from '@/ui/ColourPicker';
import {toast} from '@/ui/toast';
import {onThemeApplied} from '@/themes/apply';
import {onState, setState, state, stateVersion} from './state';
import {
    addPage, addRow, canAddPage, canRedo, canUndo, currentPage, duplicatePage, embedInProject, insertRows, layoutDoc,
    layoutVersion, movePage, onLayout, redoLayout, removePage, removeRows, renamePage, resetPage, restorePage,
    setEmbedInProject, setFrameChart, setPage, undoLayout, updateRow, DOTS, type Page, type Row
} from './layout';
import {
    effectiveLook, GROUP_TEXT, isOverridden, lookCustomised, onLook, readTheme, resetLook, setLook, setLookStyle,
    STYLE_TEXT, THEMED, type Grouping, type LookStyle, type LookValues
} from './look';
import {listChoices, noteOf, type Choice} from './sources';
import {describeDrop, dropAt, endDrop, flash, overlayRoot} from './overlay';
import {showRowInDataPanel, sourceOfRow} from './dataLink';
import {refsOnPage, removeRefFromPage} from './rowRefs';
import {readable} from '@/ui/keymap';
import {toggleKeysList} from './index';
import {displayName} from '@/vm/displayName';
import {invalidateExpr, type RowExpr} from './expr';

const subscribeAll = (fn: () => void): (() => void) => {
    const offs = [onState(fn), onLayout(fn), onLook(fn), onThemeApplied(fn)];
    return () => offs.forEach(off => off());
};
let snap = 0;
const snapshot = (): number => stateVersion() * 1e6 + layoutVersion() * 1e3 + (snap % 1000);
const useF3 = (): void => {
    useSyncExternalStore(fn => subscribeAll(() => {
        snap++;
        fn();
    }), snapshot);
};

/** 舞台此刻在屏幕上的位置（每帧量一次，舞台挪了弹层跟着挪）。 */
const useStageRect = (active: boolean): DOMRect | null => {
    const [rect, setRect] = useState<DOMRect | null>(null);
    useEffect(() => {
        if (!active) return undefined;
        let raf = 0;
        let last = '';
        const loop = (): void => {
            const root = overlayRoot();
            const r = root && root.ownerDocument === document ? root.getBoundingClientRect() : null;
            const sig = r ? `${r.left}|${r.top}|${r.width}|${r.height}` : '';
            if (sig !== last) {
                last = sig;
                setRect(r);
            }
            raf = requestAnimationFrame(loop);
        };
        loop();
        return () => cancelAnimationFrame(raf);
    }, [active]);
    return rect;
};

const Seg = <T extends string>({value, options, onChange}: {value: T; options: [T, string][]; onChange: (v: T) => void}): React.ReactElement => (
    <span className="f3e-seg">
        {options.map(([v, label]) => (
            <button key={v} type="button" className={v === value ? 'is-on' : ''} onClick={() => onChange(v)}>{label}</button>
        ))}
    </span>
);

/** 贴着指针的小菜单（页签右键用）。点外面、按 Esc 关。 */
const MenuPop: React.FC<{x: number; y: number; items: {label: string; run: () => void; danger?: boolean; disabled?: boolean}[]; onClose: () => void}> = ({x, y, items, onClose}) => {
    useEffect(() => {
        const off = (e: Event): void => {
            if (!(e.target as HTMLElement).closest?.('.f3e-menu')) onClose();
        };
        const key = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') onClose();
        };
        window.addEventListener('pointerdown', off, true);
        window.addEventListener('keydown', key);
        return () => {
            window.removeEventListener('pointerdown', off, true);
            window.removeEventListener('keydown', key);
        };
    }, [onClose]);
    return (
        <div className="f3e-menu" style={{left: x, top: y}}>
            {items.map(item => (
                <button key={item.label} type="button" disabled={item.disabled} className={item.danger ? 'is-danger' : ''}
                    onClick={() => {
                        onClose();
                        item.run();
                    }}>{item.label}</button>
            ))}
        </div>
    );
};

const pageName = (p: Page): string => (p.builtin ? t(p.name) : p.name);

/* ---- 顶上那条：页签、撤销、完成 ---------------------------------------------- */

const Banner: React.FC<{rect: DOMRect; dock: number}> = ({rect, dock}) => {
    const doc = layoutDoc();
    const page = currentPage();
    const [renaming, setRenaming] = useState<string | null>(null);
    const [confirm, setConfirm] = useState<{id: string; x: number; y: number} | null>(null);
    const [menu, setMenu] = useState<{id: string; x: number; y: number} | null>(null);
    const [drag, setDrag] = useState<{id: string; to: number} | null>(null);
    const tabs = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        if (!confirm) return undefined;
        const key = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') setConfirm(null);
        };
        window.addEventListener('keydown', key);
        return () => window.removeEventListener('keydown', key);
    }, [confirm]);

    const askDelete = (p: Page, el: HTMLElement): void => {
        const r = el.getBoundingClientRect();
        setConfirm({id: p.id, x: r.left, y: r.bottom + 6});
    };
    const doDelete = (id: string): void => {
        const name = pageName(doc.pages.find(p => p.id === id) as Page);
        const gone = removePage(id);
        setConfirm(null);
        if (gone) {
            toast.info(t('已删除「{name}」', {name}), {action: {label: t('撤销'), run: () => restorePage(gone.page, gone.index)}});
        }
    };
    const copyName = (p: Page): string => t('{name} 副本', {name: pageName(p)});

    /* 页签拖动排序：按下不立刻拖，挪过 4 像素才算；落点按各页签的中线算 */
    const startTabDrag = (e: React.PointerEvent, p: Page): void => {
        if (e.button !== 0 || renaming) return;
        const x0 = e.clientX;
        let moving = false;
        let to = -1;
        const move = (ev: PointerEvent): void => {
            if (!moving && Math.abs(ev.clientX - x0) < 4) return;
            moving = true;
            const els = Array.from(tabs.current?.querySelectorAll('[data-page]') ?? []) as HTMLElement[];
            to = els.length;
            for (let i = 0; i < els.length; i++) {
                const r = els[i].getBoundingClientRect();
                if (ev.clientX < r.left + r.width / 2) {
                    to = i;
                    break;
                }
            }
            setDrag({id: p.id, to});
        };
        const up = (): void => {
            window.removeEventListener('pointermove', move, true);
            window.removeEventListener('pointerup', up, true);
            setDrag(null);
            if (moving && to >= 0) {
                const from = doc.pages.findIndex(x => x.id === p.id);
                movePage(p.id, to > from ? to - 1 : to);
            }
        };
        window.addEventListener('pointermove', move, true);
        window.addEventListener('pointerup', up, true);
    };

    const menuPage = menu ? doc.pages.find(p => p.id === menu.id) : null;
    // 菜单和确认框不能放在 banner 里面：banner 带 transform，里面 position: fixed 的东西会以它为准、跑偏
    return (
        <>
        <div className="f3e-banner" style={{left: rect.left + (rect.width - dock) / 2, top: rect.top + 8}}>
            <span className="f3e-pages" ref={tabs}>
                {doc.pages.map((p, i) => (renaming === p.id ? (
                    <input
                        key={p.id}
                        autoFocus
                        className="f3e-rename"
                        defaultValue={pageName(p)}
                        onFocus={e => e.target.select()}
                        onBlur={e => {
                            const v = e.target.value.trim();
                            if (v && v !== pageName(p)) renamePage(p.id, v);
                            setRenaming(null);
                        }}
                        onKeyDown={e => {
                            e.stopPropagation();
                            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                            if (e.key === 'Escape') setRenaming(null);
                        }}
                    />
                ) : (
                    <span
                        key={p.id}
                        data-page={p.id}
                        className={`f3e-tab${p.id === page.id ? ' is-on' : ''}${drag?.id === p.id ? ' is-dragging' : ''}${drag && drag.to === i ? ' is-drop-before' : ''}${drag && drag.to === doc.pages.length && i === doc.pages.length - 1 ? ' is-drop-after' : ''}`}
                        title={i < 4 ? `${readable('f3')} + ${i + 1}` : undefined}
                        onPointerDown={e => startTabDrag(e, p)}
                        onClick={() => setPage(p.id)}
                        onDoubleClick={() => setRenaming(p.id)}
                        onContextMenu={e => {
                            e.preventDefault();
                            setMenu({id: p.id, x: e.clientX, y: e.clientY});
                        }}
                    >
                        {pageName(p)}
                        {!p.builtin ? (
                            <button type="button" className="f3e-tabx" title={t('删除这一页')}
                                onPointerDown={e => e.stopPropagation()}
                                onClick={e => {
                                    e.stopPropagation();
                                    askDelete(p, e.currentTarget.parentElement as HTMLElement);
                                }}>×</button>
                        ) : null}
                    </span>
                )))}
                <button type="button" className="f3e-plus" title={canAddPage() ? t('新建一页') : t('最多 6 页自定义页')} disabled={!canAddPage()}
                    onClick={() => {
                        const n = doc.pages.filter(p => !p.builtin).length + 1;
                        const made = addPage(t('自定义 {n}', {n}));
                        if (made) setRenaming(made.id);
                    }}>＋</button>
            </span>
            <span className="f3e-sep" />
            <button type="button" className={`f3e-icon${state.keys ? ' is-on' : ''}`} title={t('快捷键')} onClick={toggleKeysList}>?</button>
            <button type="button" className="f3e-icon" title={`${t('撤销')}（Ctrl + Z）`} disabled={!canUndo()} onClick={() => undoLayout()}>↶</button>
            <button type="button" className="f3e-icon" title={`${t('重做')}（Ctrl + Y）`} disabled={!canRedo()} onClick={() => redoLayout()}>↷</button>
            <button type="button" className="f3e-btn is-primary" onClick={() => setState({edit: false, panel: null, selected: null, sel: []})}>{t('完成')}</button>
        </div>
            {confirm ? (
                <div className="f3e-confirm" style={{left: confirm.x, top: confirm.y}}>
                    <span>{t('删除「{name}」这一页？', {name: pageName(doc.pages.find(p => p.id === confirm.id) as Page)})}</span>
                    <button type="button" className="f3e-btn is-danger" autoFocus onClick={() => doDelete(confirm.id)}>{t('删除')}</button>
                    <button type="button" className="f3e-btn" onClick={() => setConfirm(null)}>{t('取消')}</button>
                </div>
            ) : null}
            {menu && menuPage ? (
                <MenuPop x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
                    {label: t('重命名'), run: () => setRenaming(menuPage.id)},
                    {label: t('复制此页'), disabled: !canAddPage(), run: () => {
                        duplicatePage(menuPage.id, copyName(menuPage));
                    }},
                    menuPage.builtin ?
                        {label: t('恢复默认'), run: () => resetPage(menuPage.id)} :
                        {label: t('删除'), danger: true, run: () => {
                            const el = tabs.current?.querySelector(`[data-page="${menuPage.id}"]`) as HTMLElement | null;
                            if (el) askDelete(menuPage, el);
                        }}
                ]} />
            ) : null}
        </>
    );
};

/* ---- 数据源：勾选、拖进栏里 ---------------------------------------------------- */

type PickTab = Choice['group'];
const TABS: [PickTab, string][] = [['var', tm('变量')], ['sprite', tm('角色属性')], ['perf', tm('性能')], ['system', tm('系统')], ['other', tm('其他')]];

/** 往当前页加几项：有选中的行就跟在它后面，没有就到左栏末尾。返回加出来的行。 */
const addChoices = (list: Choice[], at?: {side: 'l' | 'r'; before: string | null}): Row[] => {
    const rows = list.map(c => ({text: c.template, refs: c.refs, scope: c.group === 'var' ? 'project' as const : undefined}));
    if (at) return insertRows(rows, {beforeId: at.before, side: at.side});
    const page = currentPage();
    const after = state.selected && page.rows.some(r => r.id === state.selected) ? state.selected : null;
    return insertRows(rows, {afterId: after, side: 'l'});
};

const Sources: React.FC = () => {
    const [query, setQuery] = useState('');
    const [tab, setTab] = useState<PickTab>('var');
    const [picked, setPicked] = useState<string[]>([]);
    const [ghost, setGhost] = useState<{x: number; y: number; n: number} | null>(null);
    // 作品改了（加了变量）、页换了，清单跟着重算
    const choices = useMemo(() => listChoices(), [layoutVersion()]); // eslint-disable-line react-hooks/exhaustive-deps
    const q = query.trim().toLowerCase();
    const shown = choices.filter(c => (q ? `${c.label} ${c.template}`.toLowerCase().includes(q) : c.group === tab)).slice(0, 300);
    const onPage = refsOnPage(currentPage());
    const keyOf = (c: Choice): string => `${c.group}:${c.ref}`;

    const toggle = (c: Choice): void => {
        if (onPage.has(c.ref)) {
            removeRefFromPage(c.ref);
        } else {
            const [row] = addChoices([c]);
            // 下一项接着加在它后面，连着勾的几项按勾的顺序排
            if (row) setState({selected: row.id, sel: [row.id]});
        }
    };

    const clickItem = (e: React.MouseEvent, c: Choice): void => {
        const k = keyOf(c);
        if (e.shiftKey && picked.length) {
            // Shift：从上一次点的那一项选到这一项
            const keys = shown.map(keyOf);
            const a = keys.indexOf(picked[picked.length - 1]);
            const b = keys.indexOf(k);
            if (a >= 0 && b >= 0) {
                const range = keys.slice(Math.min(a, b), Math.max(a, b) + 1);
                setPicked([...new Set([...picked, ...range])]);
                return;
            }
        }
        if (e.ctrlKey || e.metaKey) {
            setPicked(picked.includes(k) ? picked.filter(x => x !== k) : [...picked, k]);
        } else {
            setPicked([k]);
        }
    };

    /* 拖进栏里：按下不立刻拖，挪过 4 像素才算；拖的是选中的那几项（按下的那一项不在里面就只拖它） */
    const startDrag = (e: React.PointerEvent, c: Choice): void => {
        if (e.button !== 0 || (e.target as HTMLElement).closest('input')) return;
        const k = keyOf(c);
        const list = picked.includes(k) ? shown.filter(x => picked.includes(keyOf(x))) : [c];
        const x0 = e.clientX;
        const y0 = e.clientY;
        let moving = false;
        let target: {side: 'l' | 'r'; before: string | null} | null = null;
        const move = (ev: PointerEvent): void => {
            if (!moving && Math.hypot(ev.clientX - x0, ev.clientY - y0) < 4) return;
            if (!moving) setState({dropping: true});
            moving = true;
            setGhost({x: ev.clientX, y: ev.clientY, n: list.length});
            target = dropAt(ev.clientX, ev.clientY);
        };
        const up = (): void => {
            window.removeEventListener('pointermove', move, true);
            window.removeEventListener('pointerup', up, true);
            setGhost(null);
            endDrop();
            if (moving) setState({dropping: false});
            if (moving && target) {
                const where = describeDrop(target);
                const made = addChoices(list, target);
                setState({sel: made.map(r => r.id), selected: made[made.length - 1]?.id ?? null});
                flash(t('已加到 {where}', {where}));
            }
        };
        window.addEventListener('pointermove', move, true);
        window.addEventListener('pointerup', up, true);
    };

    const addSpecial = (kind: 'title' | 'gap'): void => {
        const after = state.selected && currentPage().rows.some(r => r.id === state.selected) ? state.selected : null;
        const [row] = insertRows([kind === 'title' ? {kind: 'title', text: t('小标题'), dot: DOTS.perf} : {kind: 'gap', text: ''}], {afterId: after, side: 'l'});
        if (row) setState({selected: row.id, sel: [row.id]});
    };

    return (
        <div className="f3e-sources">
            <input
                className="f3e-search"
                placeholder={t('搜索变量、属性或指标')}
                value={query}
                onChange={e => setQuery(e.target.value)}
                onKeyDown={e => {
                    e.stopPropagation();
                    if (e.key === 'Escape') setQuery('');
                }}
            />
            {!q ? (
                <div className="f3e-tabs">
                    {TABS.map(([id, label]) => (
                        <button key={id} type="button" className={tab === id ? 'is-on' : ''} onClick={() => setTab(id)}>{t(label)}</button>
                    ))}
                </div>
            ) : null}
            <div className="f3e-list">
                {shown.map(c => {
                    const k = keyOf(c);
                    const on = onPage.has(c.ref);
                    return (
                        <div
                            key={k}
                            className={`f3e-item${picked.includes(k) ? ' is-picked' : ''}`}
                            title={noteOf(c.ref)}
                            onPointerDown={e => startDrag(e, c)}
                            onClick={e => clickItem(e, c)}
                        >
                            <input type="checkbox" checked={on} aria-label={on ? t('从这一页移除') : t('加到这一页')}
                                onChange={() => toggle(c)} onClick={e => e.stopPropagation()} />
                            {c.colour ? <i className="f3e-sq" style={{background: c.colour}} /> : null}
                            <span className="f3e-label">{c.label}</span>
                            <span className="f3e-val">{c.detail}</span>
                        </div>
                    );
                })}
                {!shown.length ? <div className="f3e-empty">{t('没有匹配的项')}</div> : null}
            </div>
            <div className="f3e-foot">
                <span>{picked.length > 1 ? t('已选 {n} 项，拖进左栏或右栏', {n: picked.length}) : t('勾选加到这一页；也可以拖进左栏或右栏')}</span>
                <span className="f3e-fill" />
                <button type="button" className="f3e-btn" onClick={() => addSpecial('title')}>{t('小标题')}</button>
                <button type="button" className="f3e-btn" onClick={() => addSpecial('gap')}>{t('空行')}</button>
            </div>
            {ghost ? <div className="f3e-ghost" style={{left: ghost.x + 12, top: ghost.y + 10}}>{ghost.n > 1 ? t('{n} 项', {n: ghost.n}) : t('加一行')}</div> : null}
        </div>
    );
};

/* ---- 这一行 ----------------------------------------------------------------- */

const FMTS: [NonNullable<Row['fmt']>, string][] = [['raw', tm('原样')], ['int', tm('整数')], ['fixed2', tm('2 位小数')], ['group', tm('千分位')]];
const TONES: [string, string][] = [['', tm('不变色')], ['bad', tm('红')], ['warn', tm('黄')], ['ok', tm('绿')]];
const CLONES: [NonNullable<Row['clone']>, string][] = [['original', tm('本体')], ['stats', tm('最小 / 平均 / 最大')], ['pointed', tm('指向的那个')]];

const TextField: React.FC<{value: string; onCommit: (v: string) => void; placeholder?: string; mono?: boolean}> = ({value, onCommit, placeholder, mono}) => {
    const [draft, setDraft] = useState(value);
    useEffect(() => setDraft(value), [value]);
    return (
        <input
            className={`f3e-input${mono ? ' is-mono' : ''}`}
            value={draft}
            placeholder={placeholder}
            onChange={e => setDraft(e.target.value)}
            onBlur={() => draft !== value && onCommit(draft)}
            onKeyDown={e => {
                if (e.key === 'Enter') onCommit(draft);
                if (e.key === 'Escape') {
                    e.stopPropagation();
                    setDraft(value);
                }
            }}
        />
    );
};

/** 表达式行：对谁求值、多久算一次、要不要只在暂停时算。 */
const ExprProps: React.FC<{row: Row}> = ({row}) => {
    const e = row.expr as RowExpr;
    const set = (patch: Partial<RowExpr>): void => {
        updateRow(row.id, {expr: {...e, ...patch}});
        invalidateExpr(e.id);
    };
    const own = e.target.startsWith('@') ? '' : e.target;
    const kind = e.target === '@editing' ? 'editing' : e.target === '@pointed' ? 'pointed' : e.target === '@stage' ? 'stage' : 'self';
    return (
        <>
            <div className="f3e-lbl">{t('积木')}</div>
            <div className="f3e-exprlabel">{e.label}</div>
            <div className="f3e-lbl">{t('对谁求值')}</div>
            <Seg value={kind} options={[
                ['self', own ? displayName(own, true) : t('拖它的角色')], ['editing', t('编辑中的角色')], ['pointed', t('指向的角色')], ['stage', t('舞台')]
            ]} onChange={v => set({target: v === 'editing' ? '@editing' : v === 'pointed' ? '@pointed' : v === 'stage' ? '@stage' : (own || '@editing')})} />
            <div className="f3e-lbl">{t('每秒求值')}</div>
            <Seg value={String(e.rate ?? 4) as '1' | '2' | '4'} options={[['1', '1'], ['2', '2'], ['4', '4']]} onChange={v => set({rate: Number(v) as 1 | 2 | 4})} />
            <label className="f3e-check">
                <input type="checkbox" checked={!!e.pausedOnly} onChange={ev => set({pausedOnly: ev.target.checked})} />
                {t('只在暂停时求值')}
            </label>
            {e.effect ? <div className="f3e-note">{t('这块积木每次刷新都会执行一次')}</div> : null}
        </>
    );
};

const RowProps: React.FC<{row: Row}> = ({row}) => {
    const set = (patch: Partial<Row>): void => updateRow(row.id, patch);
    const hasSpriteVar = Object.values(row.refs || {}).some(r => /^var:[^:]+:/.test(r) && !r.startsWith('var::'));
    const insert = (kind: 'title' | 'gap'): void => {
        const r = addRow(kind === 'title' ? {kind: 'title', text: t('小标题'), dot: DOTS.perf} : {kind: 'gap', text: ''}, {afterId: row.id});
        setState({selected: r.id, sel: [r.id]});
    };
    const look = effectiveLook();
    return (
        <div className="f3e-props">
            <div className="f3e-head">{row.kind === 'title' ? t('小标题') : row.kind === 'hero' ? t('大号读数') : row.kind === 'aim' ? t('指向') : t('这一行')}</div>
            {row.kind === 'line' || row.kind === 'note' ? (
                <>
                    <div className="f3e-lbl">{t('内容（花括号里是数据，其余照写）')}</div>
                    <TextField value={row.text} mono onCommit={v => set({text: v})} />
                    <div className="f3e-lbl">{t('数字')}</div>
                    <Seg value={row.fmt || 'raw'} options={FMTS.map(([v, l]) => [v, t(l)])} onChange={v => set({fmt: v})} />
                    <div className="f3e-lbl">{t('变色')}</div>
                    <div className="f3e-row2">
                        <TextField value={row.when || ''} mono placeholder="{hp} <= 1" onCommit={v => set({when: v})} />
                        <Seg value={row.tone || ''} options={TONES.map(([v, l]) => [v, t(l)])} onChange={v => set({tone: (v || undefined) as Row['tone']})} />
                    </div>
                    {hasSpriteVar ? (
                        <>
                            <div className="f3e-lbl">{t('克隆体的私有变量')}</div>
                            <Seg value={row.clone || 'stats'} options={CLONES.map(([v, l]) => [v, t(l)])} onChange={v => set({clone: v})} />
                        </>
                    ) : null}
                </>
            ) : null}
            {row.expr ? <ExprProps row={row} /> : null}
            {row.kind === 'title' ? (
                <>
                    <div className="f3e-lbl">{t('标题')}</div>
                    <TextField value={t(row.text) === row.text ? row.text : t(row.text)} onCommit={v => set({text: v})} />
                    <div className="f3e-lbl">{t('右侧说明')}</div>
                    <TextField value={row.sub ? t(row.sub) : ''} mono onCommit={v => set({sub: v || undefined})} />
                    {row.autoVars !== undefined ? (
                        <label className="f3e-check">
                            <input type="checkbox" checked={row.autoVars !== false} onChange={e => set({autoVars: e.target.checked})} />
                            {t('列出编辑中角色的私有变量')}
                        </label>
                    ) : null}
                    <label className="f3e-check">
                        <input type="checkbox" checked={!!row.minor} onChange={e => set({minor: e.target.checked || undefined})} />
                        {t('舞台较小时收起这一节')}
                    </label>
                </>
            ) : null}
            {row.kind === 'hero' ? (
                <>
                    <div className="f3e-lbl">{t('显示')}</div>
                    <Seg value={look.hero} options={[['fps', t('帧率')], ['frame', t('每步耗时')], ['none', t('不显示')]]} onChange={v => setLook({hero: v})} />
                </>
            ) : null}
            <div className="f3e-lbl">{t('位置')}</div>
            <div className="f3e-row2">
                <Seg value={row.side} options={[['l', t('左栏')], ['r', t('右栏')]]} onChange={v => set({side: v})} />
                {row.kind === 'line' ? (
                    <Seg value={row.as || 'text'} options={[['text', t('文字')], ['chart', t('底部曲线')]]} onChange={v => set({as: v === 'chart' ? 'chart' : undefined})} />
                ) : null}
            </div>
            <div className="f3e-actions">
                {sourceOfRow(row) ? (
                    <button type="button" className="f3e-btn" onClick={() => showRowInDataPanel(row)}>{t('在数据面板中查看')}</button>
                ) : null}
                <button type="button" className="f3e-btn" onClick={() => insert('title')}>{t('插入小标题')}</button>
                <button type="button" className="f3e-btn" onClick={() => insert('gap')}>{t('插入空行')}</button>
                <button type="button" className="f3e-btn is-danger" onClick={() => {
                    removeRows([row.id]);
                    setState({selected: null, sel: []});
                }}>{t('删除')}</button>
            </div>
        </div>
    );
};

/* ---- 外观 ----------------------------------------------------------------- */

const Slider: React.FC<{k: keyof LookValues; label: string; min: number; max: number; step: number; unit: string; scale?: number}> = ({k, label, min, max, step, unit, scale = 1}) => {
    const look = effectiveLook();
    const value = look[k] as number;
    const themed = THEMED.includes(k) && !isOverridden(k) && look.style === 'refined';
    return (
        <div className="f3e-slider">
            <span className="f3e-k">{label}</span>
            <input type="range" min={min} max={max} step={step} value={value} onChange={e => setLook({[k]: Number(e.target.value)} as Partial<LookValues>)} />
            <span className="f3e-vv">{Math.round(value * scale * 10) / 10}{unit}</span>
            {themed ? <span className="f3e-tag">{t('主题')}</span> : <span className="f3e-tag is-empty" />}
        </div>
    );
};

const ACCENTS = ['#62d0ff', '#5ee0a8', '#b9a2ff', '#ffc65c'];

export const LookPanel: React.FC<{embedded?: boolean}> = ({embedded}) => {
    useF3();
    const look = effectiveLook();
    const theme = readTheme();
    const page = currentPage();
    const style = look.style;
    return (
        <>
            <div className="f3e-head">
                {t('调试信息的外观')}
                <span className="f3e-state">{lookCustomised() ? t('自定义') : t('跟随主题')}</span>
            </div>
            <div className="f3e-lbl">{t('样式')}</div>
            <Seg value={style} options={(Object.keys(STYLE_TEXT) as LookStyle[]).map(s => [s, t(STYLE_TEXT[s])])} onChange={setLookStyle} />
            <div className="f3e-lbl">{t('底')}</div>
            <div className="f3e-slider">
                <span className="f3e-k">{t('分组')}</span>
                <Seg value={look.group} options={(Object.keys(GROUP_TEXT) as Grouping[]).map(g => [g, t(GROUP_TEXT[g])])} onChange={v => setLook({group: v})} />
            </div>
            <Slider k="radius" label={t('圆角')} min={0} max={20} step={0.5} unit=" px" />
            <Slider k="opacity" label={t('不透明度')} min={0} max={1} step={0.01} unit="%" scale={100} />
            <Slider k="blur" label={t('毛玻璃')} min={0} max={30} step={0.5} unit=" px" />
            <div className="f3e-slider">
                <span className="f3e-k">{t('描边')}</span>
                <Seg value={look.border ? 'on' : 'off'} options={[['on', t('细线')], ['off', t('无')]]} onChange={v => setLook({border: v === 'on'})} />
            </div>
            <div className="f3e-lbl">{t('文字')}</div>
            <Slider k="size" label={t('字号')} min={0.7} max={1.6} step={0.05} unit="%" scale={100} />
            <div className="f3e-slider">
                <span className="f3e-k">{t('数字字体')}</span>
                <Seg value={look.numFont} options={[['mono', t('等宽')], ['ui', t('界面字体')]]} onChange={v => setLook({numFont: v})} />
            </div>
            <div className="f3e-slider">
                <span className="f3e-k">{t('强调色')}</span>
                <span className="f3e-swatches">
                    <button type="button" title={t('跟随主题')} className={`f3e-sw${!look.accent ? ' is-on' : ''}`}
                        style={{background: theme.accent}} onClick={() => setLook({accent: ''})} />
                    {ACCENTS.map(c => (
                        <button key={c} type="button" className={`f3e-sw${look.accent === c ? ' is-on' : ''}`} style={{background: c}} onClick={() => setLook({accent: c})} />
                    ))}
                    <ColourSwatch value={look.accent || theme.accent} title={t('自定义')} onChange={v => setLook({accent: v})} />
                </span>
                {!look.accent ? <span className="f3e-tag">{t('主题')}</span> : null}
            </div>
            <div className="f3e-lbl">{t('布局')}</div>
            <Slider k="margin" label={t('边距')} min={0} max={40} step={1} unit=" px" />
            <div className="f3e-slider">
                <span className="f3e-k">{t('栏宽')}</span>
                <Seg value={look.colWidth} options={[['auto', t('自动')], ['narrow', t('窄')], ['wide', t('宽')]]} onChange={v => setLook({colWidth: v})} />
            </div>
            <div className="f3e-slider">
                <span className="f3e-k">{t('大号读数')}</span>
                <Seg value={look.hero} options={[['fps', t('帧率')], ['frame', t('每步耗时')], ['none', t('不显示')]]} onChange={v => setLook({hero: v})} />
            </div>
            {!embedded ? (
                <>
                    <div className="f3e-lbl">{t('这一页')}</div>
                    <label className="f3e-check">
                        <input type="checkbox" checked={page.frameChart} onChange={e => setFrameChart(e.target.checked)} />
                        {t('底部显示帧耗时柱状图')}
                    </label>
                    <label className="f3e-check">
                        <input type="checkbox" checked={embedInProject()} onChange={e => setEmbedInProject(e.target.checked)} />
                        {t('作品的调试信息随作品保存')}
                    </label>
                </>
            ) : null}
            <div className="f3e-actions">
                <button type="button" className="f3e-btn" disabled={!lookCustomised()} onClick={resetLook}>{t('恢复跟随主题')}</button>
                {!embedded && page.builtin ? <button type="button" className="f3e-btn" onClick={() => resetPage()}>{t('恢复本页默认内容')}</button> : null}
                {!embedded && !page.builtin ? <button type="button" className="f3e-btn is-danger" onClick={() => removePage(page.id)}>{t('删除本页')}</button> : null}
            </div>
        </>
    );
};


/* ---- 右边那块：数据源 / 这一行 / 外观 ---------------------------------------- */

type DockTab = 'sources' | 'row' | 'look';
const DOCK_W = 300;
const DOCK_STRIP = 30;
/** 舞台比这窄时，右边那块默认收成一条 */
const NARROW_STAGE = 760;

const Selection: React.FC = () => {
    const page = currentPage();
    const rows = state.sel.map(id => page.rows.find(r => r.id === id)).filter(Boolean) as Row[];
    if (rows.length > 1) {
        return (
            <div className="f3e-props">
                <div className="f3e-head">{t('选中 {n} 行', {n: rows.length})}</div>
                <div className="f3e-note">{t('拖动其中一行的把手一起移动；Delete 删除')}</div>
                <div className="f3e-actions">
                    <button type="button" className="f3e-btn is-danger" onClick={() => {
                        removeRows(rows.map(r => r.id));
                        setState({sel: [], selected: null});
                    }}>{t('删除选中的 {n} 行', {n: rows.length})}</button>
                </div>
            </div>
        );
    }
    const row = rows[0] ?? (state.selected ? page.rows.find(r => r.id === state.selected) : undefined);
    if (!row) return <div className="f3e-empty">{t('点选叠加层上的一行来修改它')}</div>;
    return <RowProps key={row.id} row={row} />;
};

const Dock: React.FC<{rect: DOMRect; width: number; collapsed: boolean; onCollapse: (v: boolean) => void}> = ({rect, width, collapsed, onCollapse}) => {
    const [tab, setTab] = useState<DockTab>('sources');
    const lastClick = useRef(state.rowClick);
    // 在叠加层上点了一行：切到「这一行」；右键菜单的「外观」：切到外观
    useEffect(() => {
        if (state.rowClick !== lastClick.current) {
            lastClick.current = state.rowClick;
            if (state.selected) setTab('row');
        }
    });
    useEffect(() => {
        if (state.panel === 'look') {
            setTab('look');
            onCollapse(false);
            setState({panel: null});
        }
    });
    const style = {left: rect.right - width, top: rect.top, height: rect.height, width};
    if (collapsed) {
        return (
            <div className="f3e-dock is-collapsed" style={style}>
                <button type="button" className="f3e-strip" title={t('展开')} onClick={() => onCollapse(false)}>
                    <span>{t('数据源')}</span>
                </button>
            </div>
        );
    }
    return (
        <div className="f3e-dock" style={style} onPointerDown={e => e.stopPropagation()}>
            <div className="f3e-docktabs">
                {([['sources', tm('数据源')], ['row', tm('这一行')], ['look', tm('外观')]] as [DockTab, string][]).map(([id, label]) => (
                    <button key={id} type="button" className={tab === id ? 'is-on' : ''} onClick={() => setTab(id)}>{t(label)}</button>
                ))}
                <span className="f3e-fill" />
                <button type="button" className="f3e-icon" title={t('收起')} onClick={() => onCollapse(true)}>»</button>
            </div>
            <div className="f3e-dockbody">
                {tab === 'sources' ? <Sources /> : tab === 'row' ? <Selection /> : <div className="f3e-props"><LookPanel /></div>}
            </div>
        </div>
    );
};

/* ---- 总装 ----------------------------------------------------------------- */

const EditUI: React.FC = () => {
    useF3();
    const active = state.open && state.edit;
    const rect = useStageRect(active);
    const [collapsed, setCollapsed] = useState<boolean | null>(null);
    const narrow = !!rect && rect.width < NARROW_STAGE;
    const isCollapsed = collapsed ?? narrow;
    const width = isCollapsed ? DOCK_STRIP : Math.min(DOCK_W, Math.max(220, (rect?.width ?? 0) * 0.42));
    // 叠加层的右栏给右边那块让位（展开时把它推到左边；舞台窄、展开时就盖在上面）
    useEffect(() => {
        const root = overlayRoot();
        if (!root) return undefined;
        root.style.setProperty('--f3-dock', active ? `${narrow && !isCollapsed ? DOCK_STRIP : width}px` : '0px');
        return () => root.style.setProperty('--f3-dock', '0px');
    }, [active, width, narrow, isCollapsed]);
    useEffect(() => {
        if (!active) setCollapsed(null);
    }, [active]);
    if (!active || !rect) return null;
    return (
        <div className="f3e">
            <Banner rect={rect} dock={width} />
            <Dock rect={rect} width={width} collapsed={isCollapsed} onCollapse={setCollapsed} />
        </div>
    );
};

export default EditUI;
