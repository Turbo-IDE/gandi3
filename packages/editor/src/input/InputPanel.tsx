/**
 * 「输入」面板：动作、按键组、触屏控件。三栏停靠（左边列表、中间选中的那一项、右边试一试），栏间一条线，不浮。
 *
 * 规则在 VM（runtime.input），这里只读写配置（model.ts）。录键在 recorder.ts，触屏控件那一页在 TouchView.tsx。
 * 作品没装输入扩展时整块是「启用输入系统」那一页：没装时 VM 不读键盘、手柄，配了也不起作用。
 * 积木里存的是动作 id，所以改名不影响积木；删动作之前说一句有几块积木在用。
 * 动作只有一种（按键，力度 0–1），没有类型可选；摇杆按方向绑（「左摇杆 ↑」），触屏摇杆的方向在触屏控件页绑。
 * 面板自己有一摞撤销（Ctrl+Z / Ctrl+Shift+Z），不进工作区的撤销栈。
 */
import React, {useEffect, useLayoutEffect, useRef, useState} from 'react';
import {t, tm} from '@/i18n';
import {AnchorPop, popRect, type PopRect} from '@/ui/AnchorPop';
import ContextMenu, {type ContextMenuItem, type ContextMenuState} from '@/ui/ContextMenu';
import {Select, Toggle} from '@/ui/SettingsControls';
import {fromTextInput, isDeleteKey, isRenameKey} from '@/ui/listKeys';
import {openSettings} from '@/ui/openSettings';
import '@/ui/settings.css';
import {
    bare, canRedo, canUndo, capsOf, conflictsOf, deviceOf, enableInput, inputRuntime, isEnabled, labelOf, newId, redo,
    blockTextOf, resetToDefault, undo, uniqueName, usagesOf, useInputConfig, writeConfig, type UsageRef,
    type Action, type Bind, type Binding, type Config, type Device, type Group, type How, type Peek
} from './model';
import {record} from './recorder';
import TouchView from './TouchView';
import {NumberBox} from './controls';
import {DIR_LABEL, DIRS} from './dirs';
import {
    ActionIcon, DeviceIcon, GroupIcon, IconArrow, IconFlag, IconMore, IconPlus, IconRedo, IconStop, IconUndo, MoveIcon, TouchIcon
} from './icons';
import {engine} from '@/vm/engine';
import {displayName} from '@/vm/displayName';
import {useDockOptional} from '@/dock/DockContext';
import {jumpToBlock} from '@/search/jump';
import {fileLabel, fileOfBlock, isRootFile} from '@/files/codeFiles';
import './input.css';

/** 积木改了（拖进 / 删掉输入积木）时重画，「用到它的积木」跟着变。合并成一帧一次。 */
const useInputRevisionOnBlocks = (): void => {
    const [, setN] = useState(0);
    useEffect(() => {
        let raf = 0;
        const bump = (): void => {
            if (raf) return;
            raf = requestAnimationFrame(() => {
                raf = 0;
                setN(n => n + 1);
            });
        };
        const vm = engine.vm as unknown as {on: (e: string, f: () => void) => void; off: (e: string, f: () => void) => void};
        vm.on('TARGET_BLOCKS_CHANGED', bump);
        vm.on('PROJECT_LOADED', bump);
        return () => {
            cancelAnimationFrame(raf);
            vm.off('TARGET_BLOCKS_CHANGED', bump);
            vm.off('PROJECT_LOADED', bump);
        };
    }, []);
};

// ------------------------------------------------------------------ 选中（模块级：切页签再回来还在）

type Sel = {kind: 'action' | 'group'; id: string} | {kind: 'touch'};
let lastSel: Sel | null = null;
let lastTouch: string | null = null;

const DEVICES: Device[] = ['key', 'pad', 'touch'];
const DEVICE_LABEL: Record<Device, string> = {key: tm('键盘鼠标'), pad: tm('手柄', '输入'), touch: tm('触屏')};
const HOW_LABEL: Record<How, string> = {
    press: tm('按下'), release: tm('松开'), hold: tm('长按'), tap: tm('轻点'), double: tm('双击'), repeat: tm('连发')
};
const HOW_HINT: Record<How, string> = {
    press: tm('按下那一刻触发'),
    release: tm('松开那一刻触发'),
    hold: tm('按住满一段时间才触发'),
    tap: tm('很快按下又松开，在松开时触发'),
    double: tm('一小段时间里按两次'),
    repeat: tm('按住期间每隔一段时间触发一次')
};

const same = (a: Sel | null, b: Sel): boolean => Boolean(a && a.kind === b.kind &&
    (!('id' in a) || !('id' in b) || a.id === b.id));

// ------------------------------------------------------------------ 面板

const InputPanel: React.FC = () => {
    const config = useInputConfig();
    const root = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(1000);

    useLayoutEffect(() => {
        const el = root.current;
        if (!el) return undefined;
        const ro = new ResizeObserver(() => setWidth(el.clientWidth));
        ro.observe(el);
        return () => ro.disconnect();
    }, []);

    let body: React.ReactNode;
    if (!config) {
        body = <div className="gip-empty">{t('这个版本的运行时没有输入系统')}</div>;
    } else if (!isEnabled()) {
        body = <EnableView config={config} />;
    } else {
        body = <Editor config={config} width={width} />;
    }
    return <div ref={root} className="gip">{body}</div>;
};

// ------------------------------------------------------------------ 没启用

const EnableView: React.FC<{config: Config}> = ({config}) => {
    const [failed, setFailed] = useState(false);
    return (
        <div className="gip-enable">
            <div className="gip-enable-in">
                <div className="gip-enable-mark"><DeviceIcon device="pad" /></div>
                <h2 className="gip-enable-title">{t('输入系统')}</h2>
                <p className="gip-enable-lead">
                    {t('按动作读取输入：同一套脚本同时支持键盘、鼠标、手柄和触屏，玩家可以在游戏里改键。')}
                </p>
                <div className="gip-enable-actions">
                    <button
                        type="button"
                        className="gip-btn is-primary is-large"
                        onClick={() => setFailed(!enableInput())}
                    >{t('启用输入系统')}</button>
                    {failed ? <span className="gip-enable-error">{t('启用失败')}</span> : null}
                </div>
                <dl className="gip-enable-facts">
                    <dt>{t('积木')}</dt>
                    <dd>{t('积木栏中增加「输入」分类')}</dd>
                    <dt>{t('存档')}</dt>
                    <dd>{t('动作、按键组和绑定随作品保存')}</dd>
                    <dt>{t('兼容')}</dt>
                    <dd>{t('原有的「按下某键」积木不受影响')}</dd>
                </dl>
                <div className="gip-enable-preview" aria-label={t('自带的动作')}>
                    <div className="gip-enable-preview-head">
                        <span>{t('自带的动作')}</span>
                        <span>{t(DEVICE_LABEL.key)}</span>
                        <span>{t(DEVICE_LABEL.pad)}</span>
                    </div>
                    {config.actions.map(a => (
                        <div key={a.id} className="gip-enable-preview-row">
                            <span className="gip-enable-preview-name"><ActionIcon />{a.name}</span>
                            {(['key', 'pad'] as Device[]).map(device => (
                                <span key={device} className="gip-enable-preview-keys">
                                    {config.binds.filter(b => b.action === a.id && deviceOf(b) === device).slice(0, 2)
                                        .map((b, i) => <Caps key={i} bind={b} config={config} />)}
                                </span>
                            ))}
                        </div>
                    ))}
                </div>
            </div>
        </div>
    );
};

// ------------------------------------------------------------------ 三栏

const Editor: React.FC<{config: Config; width: number}> = ({config, width}) => {
    const [sel, setSelRaw] = useState<Sel | null>(lastSel);
    const [touchSel, setTouchSelRaw] = useState<string | null>(lastTouch);
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    /** 正在问「删不删」的那一项（Delete 键和菜单都走这里）。 */
    const [asking, setAsking] = useState<string | null>(null);
    /** 改名：标题里的名字框拿焦点（F2、菜单「重命名」、新建之后）。是哪一项的 id，用过就清掉。 */
    const [renaming, setRenaming] = useState<string | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const setSel = (s: Sel | null): void => {
        lastSel = s;
        setSelRaw(s);
        setAsking(null);
    };
    const setTouchSel = (id: string | null): void => {
        lastTouch = id;
        setTouchSelRaw(id);
    };

    // 选中的那一项没了（删了、撤销了、换了作品）就落回第一个动作
    let current = sel;
    if (current?.kind === 'action' || current?.kind === 'group') {
        const id = current.id;
        const list: {id: string}[] = current.kind === 'action' ? config.actions : config.groups;
        if (!list.some(x => x.id === id)) current = null;
    }
    if (!current && config.actions.length) current = {kind: 'action', id: config.actions[0].id};

    const groupsByPriority = config.groups.slice().sort((a, b) => b.priority - a.priority);
    // 只有一个组时左栏不列「按键组」：新建在「…」菜单里，有两个以上才用得着在组之间切
    const showGroups = config.groups.length > 1;
    const order: Sel[] = [
        ...config.actions.map(a => ({kind: 'action' as const, id: a.id})),
        ...(showGroups ? groupsByPriority.map(g => ({kind: 'group' as const, id: g.id})) : []),
        {kind: 'touch'}
    ];

    const addAction = (): void => {
        const id = newId('a', config.actions.map(a => a.id));
        writeConfig(c => {
            c.actions.push({id, name: uniqueName(t('新动作'), c.actions.map(a => a.name))});
        });
        setSel({kind: 'action', id});
        setRenaming(id);
    };
    const duplicateAction = (action: Action): void => {
        const id = newId('a', config.actions.map(a => a.id));
        writeConfig(c => {
            c.actions.push({...action, id, name: uniqueName(action.name, c.actions.map(a => a.name))});
            for (const b of c.binds.filter(x => x.action === action.id)) c.binds.push({...b, action: id});
        });
        setSel({kind: 'action', id});
    };
    const addGroup = (): void => {
        const id = newId('g', config.groups.map(g => g.id));
        const top = Math.max(0, ...config.groups.map(g => g.priority));
        writeConfig(c => {
            c.groups.push({id, name: uniqueName(t('新按键组'), c.groups.map(g => g.name)), priority: top + 10, on: false, consume: false});
        });
        setSel({kind: 'group', id});
        setRenaming(id);
    };
    const menuAt = (e: React.MouseEvent, items: ContextMenuItem[]): void => {
        e.preventDefault();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        setMenu(e.type === 'contextmenu' ? {x: e.clientX, y: e.clientY, items} : {x: r.left, y: r.bottom + 4, items});
    };
    const itemMenu = (s: Sel): ContextMenuItem[] => {
        if (s.kind === 'touch') return [];
        const rename = {label: t('重命名'), hint: 'F2', onClick: () => {
            setSel(s);
            setRenaming(s.id);
        }};
        if (s.kind === 'action') {
            const a = config.actions.find(x => x.id === s.id);
            return [
                rename,
                {label: t('复制'), hint: 'Ctrl+D', onClick: () => a && duplicateAction(a)},
                {label: t('删除…'), hint: 'Delete', dangerous: true, border: true, onClick: () => {
                    setSel(s);
                    setAsking(s.id);
                }}
            ];
        }
        const last = config.groups.length <= 1;
        return [
            rename,
            {label: last ? t('至少要留一个按键组') : t('删除…'), hint: last ? undefined : 'Delete', dangerous: !last,
                disabled: last, border: true, onClick: () => {
                    setSel(s);
                    setAsking(s.id);
                }}
        ];
    };
    const panelMenu = (e: React.MouseEvent): void => {
        const rt = inputRuntime();
        menuAt(e, [
            {label: t('撤销'), hint: 'Ctrl+Z', disabled: !canUndo(), onClick: () => undo()},
            {label: t('重做'), hint: 'Ctrl+Shift+Z', disabled: !canRedo(), onClick: () => redo()},
            {label: t('新建按键组'), border: true, onClick: addGroup},
            {label: t('恢复自带的动作…'), border: true, disabled: !rt?.customized, onClick: () => setAsking('__reset__')},
            {label: t('作品设置…'), onClick: () => openSettings('project')}
        ]);
    };

    const onKeyDown = (e: React.KeyboardEvent): void => {
        if (fromTextInput(e)) return;
        const mod = e.ctrlKey || e.metaKey;
        const key = e.key.toLowerCase();
        if (mod && key === 'z') {
            e.preventDefault();
            if (e.shiftKey) redo();
            else undo();
            return;
        }
        if (mod && key === 'y') {
            e.preventDefault();
            redo();
            return;
        }
        if (mod && key === 'd' && current?.kind === 'action') {
            e.preventDefault();
            const a = config.actions.find(x => x.id === (current as {id: string}).id);
            if (a) duplicateAction(a);
            return;
        }
        // 下面这几个只在左栏里：中间的表单有自己的键
        if (!(e.target as Element).closest?.('.gip-nav')) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            const i = order.findIndex(x => same(current, x));
            const next = order[Math.max(0, Math.min(order.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
            setSel(next);
            requestAnimationFrame(() => listRef.current?.querySelector<HTMLElement>('.is-selected')?.focus());
            return;
        }
        if (isDeleteKey(e) && (current?.kind === 'action' || current?.kind === 'group')) {
            e.preventDefault();
            setAsking(current.id);
            return;
        }
        if (isRenameKey(e) && (current?.kind === 'action' || current?.kind === 'group')) {
            e.preventDefault();
            setRenaming(current.id);
        }
    };

    const item = (s: Sel, icon: React.ReactNode, name: string, meta: React.ReactNode, key: string): React.ReactNode => {
        const on = same(current, s);
        return (
            <button
                key={key}
                type="button"
                className={`gip-item${on ? ' is-selected' : ''}`}
                aria-current={on ? 'true' : undefined}
                onClick={() => setSel(s)}
                onContextMenu={s.kind === 'touch' ? undefined : e => menuAt(e, itemMenu(s))}
            >
                <span className="gip-item-icon">{icon}</span>
                <span className="gip-item-name">{name}</span>
                {meta ? <span className="gip-item-meta">{meta}</span> : null}
            </button>
        );
    };

    const showTest = width >= 860;
    const narrow = width < 560;

    let center: React.ReactNode;
    if (asking === '__reset__') {
        center = (
            <ResetView onDone={() => setAsking(null)} />
        );
    } else if (current?.kind === 'action') {
        center = (
            <ActionView
                config={config}
                action={config.actions.find(a => a.id === (current as {id: string}).id)!}
                asking={asking === (current as {id: string}).id}
                onAsk={on => setAsking(on ? (current as {id: string}).id : null)}
                onMenu={e => menuAt(e, itemMenu(current!))}
                renaming={renaming === (current as {id: string}).id}
                onRenamed={() => setRenaming(null)}
            />
        );
    } else if (current?.kind === 'group') {
        center = (
            <GroupView
                config={config}
                group={config.groups.find(g => g.id === (current as {id: string}).id)!}
                asking={asking === (current as {id: string}).id}
                onAsk={on => setAsking(on ? (current as {id: string}).id : null)}
                onMenu={e => menuAt(e, itemMenu(current!))}
                onSelect={setSel}
                renaming={renaming === (current as {id: string}).id}
                onRenamed={() => setRenaming(null)}
            />
        );
    } else if (current?.kind === 'touch') {
        center = <TouchView config={config} selected={touchSel} onSelect={setTouchSel} />;
    } else {
        center = (
            <div className="gip-empty">
                <button type="button" className="gip-btn is-primary" onClick={addAction}><IconPlus />{t('新动作')}</button>
            </div>
        );
    }

    return (
        <div
            className={`gip-grid${showTest ? ' has-test' : ''}${narrow ? ' is-narrow' : ''}`}
            onKeyDown={onKeyDown}
        >
            <nav className="gip-nav" aria-label={t('动作和按键组')}>
                <div className="gip-bar">
                    <button type="button" className="gip-icon" title={`${t('撤销')}  Ctrl + Z`} aria-label={t('撤销')}
                        disabled={!canUndo()} onClick={() => undo()}><IconUndo /></button>
                    <button type="button" className="gip-icon" title={`${t('重做')}  Ctrl + Shift + Z`} aria-label={t('重做')}
                        disabled={!canRedo()} onClick={() => redo()}><IconRedo /></button>
                    <span className="gip-gap" />
                    <button type="button" className="gip-icon" title={t('更多')} aria-label={t('更多')} onClick={panelMenu}><IconMore /></button>
                </div>
                <div className="gip-scroll" ref={listRef}>
                    <div className="gip-lhead">
                        <span>{t('动作', {_: '输入'})}</span>
                        <button type="button" className="gip-icon is-small" title={t('新动作')} aria-label={t('新动作')} onClick={addAction}>
                            <IconPlus />
                        </button>
                    </div>
                    {config.actions.map(a => item({kind: 'action', id: a.id}, <ActionIcon />, a.name,
                        a.rebind === false ? <span className="gip-tag">{t('固定', {_: '输入'})}</span> : null, a.id))}
                    {showGroups ? (
                        <>
                            <div className="gip-lhead">
                                <span>{t('按键组')}</span>
                                <button type="button" className="gip-icon is-small" title={t('新按键组')} aria-label={t('新按键组')} onClick={addGroup}>
                                    <IconPlus />
                                </button>
                            </div>
                            {groupsByPriority.map(g => item({kind: 'group', id: g.id}, <GroupIcon />, g.name,
                                <span className="gip-num-meta">{g.priority}</span>, g.id))}
                        </>
                    ) : null}
                    <div className="gip-lhead"><span>{t('触屏')}</span></div>
                    {item({kind: 'touch'}, <TouchIcon />, t('触屏控件'),
                        config.touch.length ? <span className="gip-num-meta">{config.touch.length}</span> : null, 'touch')}
                </div>
            </nav>
            <section className="gip-main">{center}</section>
            {showTest ? <TestColumn config={config} selected={current?.kind === 'action' ? current.id : null} /> : null}
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </div>
    );
};

// ------------------------------------------------------------------ 共用的小件

/** 一条绑定画成键帽：组合键之间一个「+」，四键方向挨着，手柄按钮是圆的。 */
const Caps: React.FC<{bind: Binding; config: Config}> = ({bind, config}) => {
    const {caps, join, round} = capsOf(bind, config);
    return (
        <span className="gip-caps">
            {caps.map((c, i) => (
                <React.Fragment key={i}>
                    {i && join ? <span className="gip-caps-join">{join}</span> : null}
                    <kbd className={`gip-cap${round && c.length <= 2 ? ' is-round' : ''}${c.length > 3 ? ' is-wide' : ''}`}>{c}</kbd>
                </React.Fragment>
            ))}
        </span>
    );
};

/** 标题里的名字：看起来是字，点进去就能改，回车 / 失焦提交，Esc 放弃。 */
const NameField: React.FC<{value: string; label: string; focus: boolean; onFocused: () => void; onCommit: (v: string) => void}> = ({value, label, focus, onFocused, onCommit}) => {
    const [draft, setDraft] = useState(value);
    const ref = useRef<HTMLInputElement>(null);
    useEffect(() => setDraft(value), [value]);
    useEffect(() => {
        if (!focus) return;
        // 等这一轮点击（新建按钮、菜单项）的焦点处理完再拿，不然被 stageInput 的 blur 摘掉
        const id = window.setTimeout(() => {
            ref.current?.focus();
            ref.current?.select();
            onFocused();
        }, 0);
        return () => window.clearTimeout(id);
    }, [focus]); // eslint-disable-line react-hooks/exhaustive-deps
    const commit = (): void => {
        const v = draft.trim();
        if (v && v !== value) onCommit(v);
        else setDraft(value);
    };
    return (
        <input
            ref={ref}
            className="gip-name"
            value={draft}
            aria-label={label}
            spellCheck={false}
            size={Math.max(4, Array.from(draft).length + 1)}
            onChange={e => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={e => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                if (e.key === 'Escape') {
                    setDraft(value);
                    requestAnimationFrame(() => (e.target as HTMLInputElement).blur());
                }
                e.stopPropagation();
            }}
        />
    );
};

const Row: React.FC<{label: string; hint?: string; children: React.ReactNode}> = ({label, hint, children}) => (
    <div className="gip-row">
        <div className="gip-row-label">
            <span>{label}</span>
            {hint ? <small>{hint}</small> : null}
        </div>
        <div className="gip-row-control">{children}</div>
    </div>
);

/** 要先确认的操作：一条贴在标题下面的横条，不弹窗。 */
const Confirm: React.FC<{text: string; action: string; danger?: boolean; onYes: () => void; onNo: () => void}> = ({text, action, danger = true, onYes, onNo}) => {
    const yes = useRef<HTMLButtonElement>(null);
    useEffect(() => {
        yes.current?.focus();
    }, []);
    return (
        <div
            className={`gip-confirm${danger ? ' is-danger' : ''}`}
            role="alertdialog"
            aria-label={text}
            onKeyDown={e => {
                if (e.key === 'Escape') {
                    e.stopPropagation();
                    onNo();
                }
            }}
        >
            <span>{text}</span>
            <button type="button" className="gip-btn" onClick={onNo}>{t('取消')}</button>
            <button ref={yes} type="button" className={`gip-btn${danger ? ' is-danger' : ' is-primary'}`} onClick={onYes}>{action}</button>
        </div>
    );
};

const Head: React.FC<{icon: React.ReactNode; children: React.ReactNode; onMenu?: (e: React.MouseEvent) => void}> = ({icon, children, onMenu}) => (
    <header className="gip-head">
        <span className="gip-head-icon">{icon}</span>
        {children}
        {onMenu ? (
            <button type="button" className="gip-icon gip-head-more" title={t('更多')} aria-label={t('更多')} onClick={onMenu}><IconMore /></button>
        ) : null}
    </header>
);

const ResetView: React.FC<{onDone: () => void}> = ({onDone}) => (
    <>
        <Head icon={<IconUndo />}><h3 className="gip-title">{t('恢复自带的动作')}</h3></Head>
        <div className="gip-body">
            <Confirm
                text={t('换回新作品自带的五个动作？你建的动作、按键组和绑定都会去掉。')}
                action={t('恢复')}
                onYes={() => {
                    resetToDefault();
                    onDone();
                }}
                onNo={onDone}
            />
        </div>
    </>
);

// ------------------------------------------------------------------ 动作

const ActionView: React.FC<{
    config: Config; action: Action; asking: boolean; onAsk: (on: boolean) => void;
    onMenu: (e: React.MouseEvent) => void; renaming: boolean; onRenamed: () => void;
}> = ({config, action, asking, onAsk, onMenu, renaming, onRenamed}) => {
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    // 作者刚选了「在其他按键组里绑定」、还没录键的组：只在界面上多一块，不往配置里写空东西
    const [extra, setExtra] = useState<string[]>([]);
    useEffect(() => {
        setExtra([]);
    }, [action.id]);

    const binds = config.binds.map((b, index) => ({b, index})).filter(x => x.b.action === action.id);
    // 有这个动作绑定的组；一个都没有时给优先级最低的那个组（新动作也要有地方加）。
    // 一开始就开着的组排前面：作者先看到的是平时生效的那一套
    const lowest = config.groups.reduce((m, g) => (g.priority < m.priority ? g : m), config.groups[0]);
    const groups = config.groups.slice()
        .sort((a, b) => (Number(b.on) - Number(a.on)) || (b.priority - a.priority))
        .filter(g => binds.some(x => x.b.group === g.id) || extra.includes(g.id) || (!binds.length && g === lowest));
    const others = config.groups.filter(g => !groups.includes(g));

    const update = (fn: (a: Action) => void): void => writeConfig(c => {
        const a = c.actions.find(x => x.id === action.id);
        if (a) fn(a);
    });
    const remove = (): void => {
        onAsk(false);
        writeConfig(c => {
            c.actions = c.actions.filter(a => a.id !== action.id);
            c.binds = c.binds.filter(b => b.action !== action.id);
        });
    };
    const dock = useDockOptional();
    useInputRevisionOnBlocks();
    const refs = usagesOf(action.id);
    const uses = refs.length;
    /** 积木页名：角色只有一页时不写（就是角色本身）。 */
    const pageName = (r: UsageRef): string => {
        const fileId = fileOfBlock(r.targetId, r.topId);
        return isRootFile(r.targetId, fileId) ? '' : fileLabel(r.targetId, fileId);
    };

    return (
        <>
            <Head icon={<ActionIcon />} onMenu={onMenu}>
                <NameField value={action.name} label={t('动作名字')} focus={renaming} onFocused={onRenamed} onCommit={name => update(a => { a.name = name; })} />
                <span className="gip-gap" />
                {MOVE_DIRS.includes(action.id) ? <span className="gip-tag" title={t('「移动输入」积木由上、下、左、右四个动作合成')}>{t('移动输入')}</span> : null}
            </Head>
            <div className="gip-body">
                {asking ? (
                    <Confirm
                        text={uses ?
                            t('删除「{name}」？有 {n} 块积木在用它，删除后它们不再响应。', {name: action.name, n: uses}) :
                            t('删除「{name}」？', {name: action.name})}
                        action={t('删除')}
                        onYes={remove}
                        onNo={() => onAsk(false)}
                    />
                ) : null}
                <section className="gip-sec">
                    <h4 className="gip-sec-title">{t('绑定')}</h4>
                    {groups.map(g => (
                        <div key={g.id} className="gip-table">
                            {config.groups.length > 1 ? (
                                <div className="gip-table-head">
                                    <GroupIcon />
                                    <span>{g.name}</span>
                                    {!g.on ? <span className="gip-tag">{t('一开始关闭')}</span> : null}
                                    {g.consume ? <span className="gip-tag">{t('吃掉输入')}</span> : null}
                                </div>
                            ) : null}
                            {DEVICES.map(device => (
                                <DeviceRow
                                    key={device}
                                    config={config}
                                    action={action}
                                    group={g}
                                    device={device}
                                    binds={binds.filter(x => x.b.group === g.id && deviceOf(x.b) === device)}
                                />
                            ))}
                        </div>
                    ))}
                    {others.length ? (
                        <button
                            type="button"
                            className="gip-btn is-quiet gip-addgroup"
                            onClick={e => {
                                const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
                                setMenu({x: r.left, y: r.bottom + 4, items: others.map(g => ({
                                    label: g.name,
                                    icon: <GroupIcon />,
                                    onClick: () => setExtra(list => list.concat(g.id))
                                }))});
                            }}
                        ><IconPlus />{t('在其他按键组里绑定')}</button>
                    ) : null}
                </section>

                <section className="gip-sec">
                    <h4 className="gip-sec-title">{t('设置')}</h4>
                    <Row label={t('缓冲')} hint={t('「刚按下」保留多久，提前一点按也算数')}>
                        <NumberBox value={Number(action.buffer ?? 0)} min={0} max={2} step={0.05} suffix={t('秒')} label={t('缓冲')}
                            onCommit={v => update(a => { a.buffer = v; })} />
                    </Row>
                    <Row label={t('玩家可改')} hint={t('出现在键位设置里')}>
                        <Toggle on={action.rebind !== false} onChange={on => update(a => { a.rebind = on; })} />
                    </Row>
                </section>

                <section className="gip-sec">
                    <h4 className="gip-sec-title">{t('用到它的积木')}{refs.length ? <small>{refs.length}</small> : null}</h4>
                    {refs.length ? (
                        <div className="gip-table">
                            {refs.map(r => (
                                <button
                                    key={`${r.targetId}:${r.blockId}`}
                                    type="button"
                                    className="gip-ref"
                                    title={t('跳到这块积木')}
                                    onClick={() => {
                                        if (dock) void jumpToBlock(r.targetId, r.blockId, fileOfBlock(r.targetId, r.topId), dock);
                                    }}
                                >
                                    <span className="gip-ref-where">
                                        {r.isStage ? t('舞台') : displayName(r.targetName, true)}
                                        {pageName(r) ? <small>{pageName(r)}</small> : null}
                                    </span>
                                    <span className="gip-ref-block">{blockTextOf(r.opcode, r.via ?? action.name)}</span>
                                    <span className="gip-ref-go" aria-hidden="true"><IconArrow /></span>
                                </button>
                            ))}
                        </div>
                    ) : <p className="gip-none">{t('没有积木用到它')}</p>}
                </section>
            </div>
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </>
    );
};

// ------------------------------------------------------------------ 一个组里一列设备的绑定

const DeviceRow: React.FC<{
    config: Config; action: Action; group: Group; device: Device; binds: {b: Bind; index: number}[];
}> = ({config, action, group, device, binds}) => {
    const [recording, setRecording] = useState<{replace: number | null} | null>(null);
    const [pop, setPop] = useState<{index: number; rect: PopRect; el: Element} | null>(null);
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const stopRef = useRef<(() => void) | null>(null);
    const addRef = useRef<HTMLButtonElement>(null);
    useEffect(() => () => stopRef.current?.(), []);

    // 触屏这一行只选按钮；摇杆按方向绑，在触屏控件页里选（这里也列出来，选了就是那个方向）
    const touchOptions = config.touch.filter(c => c.kind === 'button');
    const stickOptions = config.touch.filter(c => c.kind === 'stick');
    const rt = inputRuntime();

    const put = (b: Binding, replace: number | null): void => writeConfig(c => {
        const next: Bind = {...b, action: action.id, group: group.id};
        // 同一列里已经有一模一样的就不再加一条
        if (c.binds.some((x, i) => i !== replace && x.action === action.id && x.group === group.id &&
            JSON.stringify(bare(x)) === JSON.stringify(bare(next)))) {
            if (replace !== null) c.binds.splice(replace, 1);
            return;
        }
        if (replace !== null && c.binds[replace]) {
            const old = c.binds[replace];
            // 换键时保留触发方式
            if (old.how && next.input) {
                next.how = old.how;
                next.time = old.time;
            }
            c.binds[replace] = next;
        } else {
            c.binds.push(next);
        }
    });
    const finish = (): void => {
        stopRef.current = null;
        setRecording(null);
        // 录完焦点回到加号上，接着按 Enter 能再录一个
        requestAnimationFrame(() => addRef.current?.focus());
    };
    const start = (replace: number | null): void => {
        setPop(null);
        if (device === 'touch') return;
        stopRef.current?.();
        setRecording({replace});
        stopRef.current = record({
            device,
            onDone: b => {
                finish();
                put(b, replace);
            },
            onCancel: finish
        });
    };
    const cancel = (): void => {
        stopRef.current?.();
        finish();
    };
    const addTouch = (e: React.MouseEvent): void => {
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        const stickName = (c: {id: string; label?: string}): string => c.label || t('摇杆');
        const items = [
            ...touchOptions.map(c => ({label: c.label || c.id, onClick: () => put({input: `touch:${c.id}`}, null)})),
            ...stickOptions.map((c, i) => ({
                label: stickName(c), border: i === 0 && touchOptions.length > 0,
                children: DIRS.map(d => ({label: t('推向{dir}', {dir: t(DIR_LABEL[d])}), onClick: () => put({input: `touch:${c.id}.${d}`}, null)}))
            }))
        ];
        setMenu({x: r.left, y: r.bottom + 4, items: items.length ? items : [{label: t('还没有触屏控件'), disabled: true}]});
    };
    const remove = (index: number): void => {
        setPop(null);
        writeConfig(c => { c.binds.splice(index, 1); });
    };
    const setHow = (index: number, v: How): void => writeConfig(c => {
        const b = c.binds[index];
        if (!b) return;
        if (v === 'press') {
            delete b.how;
            delete b.time;
        } else {
            b.time = b.how === v && b.time ? b.time : DEFAULT_TIME[v];
            b.how = v;
        }
    });
    const chipMenu = (e: React.MouseEvent, index: number, b: Bind): void => {
        e.preventDefault();
        const single = !rt?.lib.isAnalog(b.input);
        setMenu({x: e.clientX, y: e.clientY, items: [
            ...(single ? [{label: t('触发方式'), children: HOWS.map(h => ({
                label: t(HOW_LABEL[h]),
                hint: (b.how ?? 'press') === h ? '✓' : undefined,
                onClick: () => setHow(index, h)
            }))}] : []),
            ...(device !== 'touch' ? [{label: t('重新录'), hint: 'Enter', onClick: () => start(index)}] : []),
            {label: t('删除'), hint: 'Delete', dangerous: true, border: true, onClick: () => remove(index)}
        ]});
    };

    const prompt = device === 'pad' ? t('按手柄上的键，或把摇杆推向一个方向') : t('按下按键或鼠标按钮');

    return (
        <div className={`gip-drow${recording ? ' is-recording' : ''}`}>
            <div className="gip-drow-label"><DeviceIcon device={device} /><span>{t(DEVICE_LABEL[device])}</span></div>
            {recording ? (
                <div className="gip-rec" data-rec-keep="" role="status" aria-live="polite">
                    <span className="gip-rec-dot" />
                    <span className="gip-rec-text">{prompt}</span>
                    <span className="gip-gap" />
                    {device === 'key' ? (
                        <>
                            <button type="button" className="gip-rec-opt" data-rec-left="">{t('鼠标左键')}</button>
                            <button type="button" className="gip-rec-opt" data-rec-esc="">{t('录入 Esc')}</button>
                        </>
                    ) : null}
                    <button type="button" className="gip-rec-cancel" onClick={cancel}>
                        {t('取消')}<kbd className="gip-cap is-mini">Esc</kbd>
                    </button>
                </div>
            ) : (
                <div className="gip-chips">
                    {binds.map(({b, index}) => {
                        const clash = conflictsOf(config, b);
                        return (
                            <span key={index} className="gip-bind-wrap">
                                <button
                                    type="button"
                                    className={`gip-bind${clash.length ? ' is-clash' : ''}`}
                                    aria-label={t('{key}，点击修改', {key: labelOf(b, config)})}
                                    title={clash.length ? t('与「{names}」共用', {names: clash.join('、')}) : undefined}
                                    onClick={e => setPop({index, rect: popRect(e.currentTarget), el: e.currentTarget})}
                                    onContextMenu={e => chipMenu(e, index, b)}
                                    onKeyDown={e => {
                                        if (isDeleteKey(e)) {
                                            e.preventDefault();
                                            e.stopPropagation();
                                            remove(index);
                                        }
                                    }}
                                >
                                    <Caps bind={b} config={config} />
                                    {b.how && b.how !== 'press' ? <span className="gip-bind-how">{t(HOW_LABEL[b.how])}</span> : null}
                                </button>
                                {clash.length ? <span className="gip-clash">{t('与「{names}」共用', {names: clash.join('、')})}</span> : null}
                            </span>
                        );
                    })}
                    <button
                        ref={addRef}
                        type="button"
                        className="gip-add"
                        title={device === 'touch' ? t('选一个触屏控件') : t('录一个键')}
                        aria-label={t('添加 {device} 绑定', {device: t(DEVICE_LABEL[device])})}
                        onClick={device === 'touch' ? addTouch : () => start(null)}
                    ><IconPlus />{binds.length ? null : <span>{device === 'touch' ? t('选择控件') : t('录制')}</span>}</button>
                </div>
            )}
            {pop && config.binds[pop.index] ? (
                <BindPop
                    bind={config.binds[pop.index]}
                    config={config}
                    rect={pop.rect}
                    opener={pop.el}
                    canRerecord={device !== 'touch'}
                    onClose={() => setPop(null)}
                    onRerecord={() => start(pop.index)}
                    onHow={v => setHow(pop.index, v)}
                    onTime={v => writeConfig(c => {
                        const b = c.binds[pop.index];
                        if (b) b.time = v;
                    })}
                    onRemove={() => remove(pop.index)}
                />
            ) : null}
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </div>
    );
};

const HOWS: How[] = ['press', 'release', 'hold', 'tap', 'double', 'repeat'];
const DEFAULT_TIME: Record<string, number> = {hold: 0.4, tap: 0.25, double: 0.3, repeat: 0.15};

/** 点一个键：触发方式、重新录、删掉（删了能 Ctrl+Z 撤回，不再多问一句）。 */
const BindPop: React.FC<{
    bind: Bind; config: Config; rect: PopRect; opener: Element; canRerecord: boolean;
    onClose: () => void; onRerecord: () => void; onRemove: () => void; onHow: (v: How) => void; onTime: (v: number) => void;
}> = ({bind, config, rect, opener, canRerecord, onClose, onRerecord, onRemove, onHow, onTime}) => {
    const how: How = bind.how ?? 'press';
    // 触发方式只对单键 / 组合键有意义：摇杆、扳机是连续的值
    const single = !inputRuntime()?.lib.isAnalog(bind.input);
    return (
        <AnchorPop anchor={rect} label={t('绑定')} opener={opener} onClose={onClose} width={248} className="gip-pop">
            <div className="gip-pop-key"><Caps bind={bind} config={config} /></div>
            {single ? (
                <div className="gip-pop-sec">
                    <div className="gip-pop-label">{t('触发方式')}</div>
                    <Select
                        value={how}
                        options={HOWS.map(v => ({value: v, label: t(HOW_LABEL[v]), hint: t(HOW_HINT[v])}))}
                        onChange={onHow}
                    />
                    {how !== 'press' && how !== 'release' ? (
                        <div className="gip-pop-time">
                            <span>{how === 'repeat' ? t('间隔') : how === 'hold' ? t('按住') : t('时限')}</span>
                            <NumberBox value={Number(bind.time ?? DEFAULT_TIME[how])} min={0.05} max={10} step={0.05} suffix={t('秒')}
                                label={t('时间')} onCommit={onTime} />
                        </div>
                    ) : null}
                </div>
            ) : null}
            <div className="gip-pop-actions">
                {canRerecord ? <button type="button" className="gip-btn" onClick={onRerecord}>{t('重新录')}</button> : null}
                <span className="gip-gap" />
                <button type="button" className="gip-btn is-danger-text" onClick={onRemove}>{t('删除')}</button>
            </div>
        </AnchorPop>
    );
};

// ------------------------------------------------------------------ 按键组

const GroupView: React.FC<{
    config: Config; group: Group; asking: boolean; onAsk: (on: boolean) => void;
    onMenu: (e: React.MouseEvent) => void; onSelect: (s: Sel) => void; renaming: boolean; onRenamed: () => void;
}> = ({config, group, asking, onAsk, onMenu, onSelect, renaming, onRenamed}) => {
    const update = (fn: (g: Group) => void): void => writeConfig(c => {
        const g = c.groups.find(x => x.id === group.id);
        if (g) fn(g);
    });
    const last = config.groups.length <= 1;
    const remove = (): void => {
        onAsk(false);
        if (last) return;
        writeConfig(c => {
            c.groups = c.groups.filter(g => g.id !== group.id);
            c.binds = c.binds.filter(b => b.group !== group.id);
        });
    };
    const binds = config.binds.filter(b => b.group === group.id);
    const byAction = config.actions.map(a => ({a, list: binds.filter(b => b.action === a.id)})).filter(x => x.list.length);
    return (
        <>
            <Head icon={<GroupIcon />} onMenu={onMenu}>
                <NameField value={group.name} label={t('按键组名字')} focus={renaming} onFocused={onRenamed} onCommit={name => update(g => { g.name = name; })} />
                <span className="gip-gap" />
            </Head>
            <div className="gip-body">
                {asking && !last ? (
                    <Confirm
                        text={t('删除「{name}」和它里面的 {n} 条绑定？', {name: group.name, n: binds.length})}
                        action={t('删除')}
                        onYes={remove}
                        onNo={() => onAsk(false)}
                    />
                ) : null}
                <section className="gip-sec">
                    <h4 className="gip-sec-title">{t('设置')}</h4>
                    <Row label={t('优先级')} hint={t('同一个键，开着的组里优先级高的那个说了算')}>
                        <NumberBox value={group.priority} min={-999} max={999} step={1} label={t('优先级')} onCommit={v => update(g => { g.priority = v; })} />
                    </Row>
                    <Row label={t('一开始启用')} hint={t('积木「启用按键组」可以在运行中开关')}>
                        <Toggle on={group.on} onChange={on => update(g => { g.on = on; })} />
                    </Row>
                    <Row label={t('吃掉输入')} hint={t('开着时，优先级更低的组收不到任何输入')}>
                        <Toggle on={group.consume} onChange={on => update(g => { g.consume = on; })} />
                    </Row>
                </section>
                <section className="gip-sec">
                    <h4 className="gip-sec-title">{t('组里的绑定')}</h4>
                    {byAction.length ? (
                        <div className="gip-table">
                            {byAction.map(({a, list}) => (
                                <button key={a.id} type="button" className="gip-summary" onClick={() => onSelect({kind: 'action', id: a.id})}>
                                    <span className="gip-summary-name"><ActionIcon />{a.name}</span>
                                    <span className="gip-summary-keys">
                                        {list.map((b, i) => <Caps key={i} bind={b} config={config} />)}
                                    </span>
                                </button>
                            ))}
                        </div>
                    ) : <p className="gip-none">{t('没有绑定')}</p>}
                </section>
            </div>
        </>
    );
};

// ------------------------------------------------------------------ 试一试

const MOVE_DIRS = ['up', 'down', 'left', 'right'];

/** 键盘按键送进 VM：和舞台那条路（stage/stageInput.ts）一样带 code，输入系统按物理位置认键。 */
const postKey = (e: React.KeyboardEvent, isDown: boolean): void => engine.vm.postIOData('keyboard', {
    key: e.key, keyCode: e.keyCode, code: e.code, isDown
});

/**
 * 右栏：每个动作此刻的值。手柄随时能试；键盘要先点一下这一栏（拿到焦点后按键直接送进作品，
 * 不再触发编辑器的快捷键），Esc 或点别处交还。
 */
const TestColumn: React.FC<{config: Config; selected: string | null}> = ({config, selected}) => {
    const [peek, setPeek] = useState<Peek>({actions: [], move: {x: 0, y: 0}});
    const [device, setDevice] = useState('key');
    const [listening, setListening] = useState(false);
    const zone = useRef<HTMLDivElement>(null);
    const down = useRef(new Set<string>());
    useEffect(() => {
        const rt = inputRuntime();
        if (!rt) return undefined;
        let raf = 0;
        let last = '';
        const tick = (): void => {
            const p = rt.peek();
            const sig = JSON.stringify(p) + rt.device;
            if (sig !== last) {
                last = sig;
                setPeek(p);
                setDevice(rt.device);
            }
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, []);
    const release = (): void => {
        for (const code of down.current) engine.vm.postIOData('keyboard', {key: '', keyCode: 0, code, isDown: false});
        down.current.clear();
    };
    const byId = new Map(peek.actions.map(p => [p.id, p]));
    const hasMove = MOVE_DIRS.some(id => config.actions.some(a => a.id === id));
    const running = engine.vm.runtime.threads.length > 0;
    return (
        <aside className="gip-test" aria-label={t('试一试')}>
            <div className="gip-bar">
                <span className="gip-bar-title">{t('试一试')}</span>
                <span className="gip-gap" />
                <button type="button" className="gip-icon" title={t('运行')} aria-label={t('运行')} onClick={() => engine.greenFlag()}><IconFlag /></button>
                <button type="button" className="gip-icon" title={t('停止')} aria-label={t('停止')} disabled={!running} onClick={() => engine.stopAll()}><IconStop /></button>
            </div>
            <div
                ref={zone}
                className={`gip-test-zone${listening ? ' is-listening' : ''}`}
                tabIndex={0}
                role="application"
                aria-label={t('键盘测试区')}
                onFocus={() => setListening(true)}
                onBlur={() => {
                    setListening(false);
                    release();
                }}
                onKeyDown={e => {
                    if (e.key === 'Tab') return;
                    e.preventDefault();
                    e.stopPropagation();
                    if (e.key === 'Escape' && !e.repeat) {
                        zone.current?.blur();
                        return;
                    }
                    if (e.repeat) return;
                    down.current.add(e.code);
                    postKey(e, true);
                }}
                onKeyUp={e => {
                    e.preventDefault();
                    e.stopPropagation();
                    down.current.delete(e.code);
                    postKey(e, false);
                }}
            >
                <DeviceIcon device="key" />
                <span>{listening ? t('正在接收键盘') : t('用键盘测试')}</span>
                {listening ? <><span className="gip-test-live" /><kbd className="gip-cap is-mini">Esc</kbd></> : null}
            </div>
            <div className="gip-test-device">
                <span>{t('当前设备')}</span>
                <span className="gip-test-device-v"><DeviceIcon device={device as Device} />{t(DEVICE_LABEL[device as Device] ?? DEVICE_LABEL.key)}</span>
            </div>
            <div className="gip-test-list">
                {hasMove ? (
                    <div className="gip-test-row gip-test-move" data-row="move">
                        <span className="gip-test-name"><span className="gip-test-move-t"><MoveIcon />{t('移动输入')}</span><small>{t('上下左右合成')}</small></span>
                        <span className="gip-test-xy"><b>x</b> {fmt(peek.move.x)}<br /><b>y</b> {fmt(peek.move.y)}</span>
                        <span className="gip-meter-pad" aria-hidden="true">
                            <span className="gip-meter-dot" style={{left: `${50 + (peek.move.x * 42)}%`, top: `${50 - (peek.move.y * 42)}%`}} />
                        </span>
                    </div>
                ) : null}
                {config.actions.map(a => {
                    const p = byId.get(a.id);
                    return (
                        <div key={a.id} data-action={a.id} className={`gip-test-row${a.id === selected ? ' is-selected' : ''}${p?.held ? ' is-held' : ''}`}>
                            <span className="gip-test-name"><ActionIcon />{a.name}</span>
                            <Meter strength={p?.strength ?? 0} held={Boolean(p?.held)} />
                        </div>
                    );
                })}
            </div>
        </aside>
    );
};

/** 两位小数，负号用减号，不带 -0。 */
const fmt = (v: number): string => (Math.abs(v) < 0.005 ? '0.00' : v.toFixed(2).replace('-', '−'));

/** 一个动作的力度条（中间刻线是按住的线）和按住 / 松开。 */
const Meter: React.FC<{strength: number; held: boolean}> = ({strength, held}) => {
    const v = Math.max(0, Math.min(1, strength));
    return (
        <span className="gip-meter-val">
            <span className="gip-meter-track" title={t('力度 {v}', {v: v.toFixed(2)})}>
                <span className="gip-meter-fill" style={{width: `${v * 100}%`}} />
            </span>
            <span className="gip-meter-num">{v.toFixed(2)}</span>
            <span className={`gip-meter-btn${held ? ' is-on' : ''}`}>{held ? t('按住') : t('松开')}</span>
        </span>
    );
};

export default InputPanel;
