import React, {useEffect, useRef, useState} from 'react';
import {useDock} from './DockContext';
import {
    addLayout,
    exportLayout,
    freeName,
    loadLayouts,
    moveLayout,
    MAX_LAYOUTS,
    NamedLayout,
    onLayoutsChanged,
    parseLayoutFile,
    presetLocked,
    removeLayout,
    renameLayout,
    replaceLayout,
    saveAll
} from './layouts';
import {PRESETS} from './presets';
import {applyToolboxState, readToolboxState} from './toolboxState';
import {setUserLock} from './userLock';
import LayoutThumb from './LayoutThumb';
import {stepLayout} from './layoutSwitch';
import {comboFor, readable} from '@/ui/keymap';
import {toast} from '@/ui/toast';
import {LuArrowUpRight, LuLayoutDashboard, LuLock, LuLockOpen} from 'react-icons/lu';
import {shareToWorkshop, workshopListURL} from '@/ui/workshop';
import {renderLayoutSnapshot} from './layoutSnapshot';
import {listenTouchDown} from '@/ui/touchDown';
import {useGrabSort} from '@/ui/useGrabSort';
import './layout-bar.css';
import {t} from '@/i18n';

/**
 * Named layouts, after the 2024 Gandi 3.0 design.
 *
 * A dock this free needs a way back: a layout dragged into a mess had no way
 * of being undone, which made rearranging things feel risky rather than
 * inviting.  So there is always the editor's own to return to, and any
 * arrangement worth keeping can be saved under a name and switched between --
 * one for building, one for drawing, one per person sharing a machine.
 *
 * The ones at the top are the editor's own, from dock/presets; the ones below
 * are this browser's.  A layout can be written out to a file and read back,
 * which is how one made here becomes one everybody gets: export it, and paste
 * it into dock/presets.
 *
 * Nothing is reported here.  What happened is said by the editor's own
 * messages (ui/toast), the same way everywhere, rather than by a line of text
 * left sitting in this menu.
 */
const LayoutBar: React.FC = () => {
    const dock = useDock();
    const [layouts, setLayouts] = useState<NamedLayout[]>([]);
    const [current, setCurrent] = useState<string | null>(null);
    const [menuOpen, setMenuOpen] = useState(false);
    /** 菜单里正在原地改名的那一套布局。 */
    const [renamingId, setRenamingId] = useState<string | null>(null);
    const [modal, setModal] = useState<
        | {kind: 'rename'; layout: NamedLayout; value: string}
        | {kind: 'import'; value: string}
        | null
    >(null);
    const file = useRef<HTMLInputElement>(null);
    const root = useRef<HTMLDivElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const modalRef = useRef<HTMLDivElement>(null);

    /*
     * 点外面才关，跟文件菜单一样。
     *
     * 之前用的是 onMouseLeave —— 但这是个点击打开的菜单，鼠标一移开就消失完全
     * 不对：菜单在触发器下方，指针从触发器挪到菜单的路上会经过一小段既不属于
     * 触发器也不属于菜单的空隙，那一瞬 mouseleave 就触发，菜单当场没了。点击菜
     * 单本就该点外面才关。
     */
    useEffect(() => {
        if (!menuOpen) {
            return;
        }
        const close = (e: MouseEvent): void => {
            if (!root.current?.contains(e.target as Node)) {
                setMenuOpen(false);
            }
        };
        /*
         * Esc 收起来。
         *
         * 跟文件菜单同一笔账：设置页答应过「Esc：关掉眼前这一层」，主题菜单和场景
         * 胶囊都做到了，这张单子从前只认鼠标。收完把焦点还给触发器。
         */
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                setMenuOpen(false);
                trigger.current?.focus();
            }
        };
        /*
         * 捕获阶段监听。
         *
         * 冒泡阶段的话，点进 Blockly 工作区关不掉 —— Blockly 在自己的 mousedown
         * 上 stopPropagation，事件到不了 window。捕获阶段在它拦截之前就先跑了。
         */
        window.addEventListener('mousedown', close, true);
        const offTouch = listenTouchDown(close);
        window.addEventListener('keydown', onKey);
        return () => {
            window.removeEventListener('mousedown', close, true);
            offTouch();
            window.removeEventListener('keydown', onKey);
        };
    }, [menuOpen]);

    useEffect(() => {
        if (!modal) {
            return;
        }
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                setModal(null);
            }
        };
        window.addEventListener('keydown', onKey);
        window.setTimeout(() => modalRef.current?.querySelector<HTMLElement>('input, textarea')?.focus(), 0);
        return () => window.removeEventListener('keydown', onKey);
    }, [modal]);

    useEffect(() => {
        const pull = (): void => {
            const stored = loadLayouts();
            setLayouts(stored.layouts);
            setCurrent(stored.current);
        };
        pull();
        // Ctrl + ← / →、在触发器上滑动（dock/layoutSwitch）也会换布局，换完这里要跟着改名字。
        return onLayoutsChanged(pull);
    }, []);

    const commit = (next: NamedLayout[], nextCurrent: string | null): void => {
        setLayouts(next);
        setCurrent(nextCurrent);
        saveAll(next, nextCurrent);
    };

    /*
     * 显示用的名字。内置布局的名字是 tm 标记的中文，在这里翻；用户自己存的布局
     * 查不到键，t() 原样返回。
     */
    const currentName = t(PRESETS.find(p => p.id === current)?.name ??
        layouts.find(l => l.id === current)?.name ??
        PRESETS[0].name);

    /*
     * 触屏：在「布局：×××」上左右滑就切（自己存的那几套之间，和 Ctrl + ← / → 一样），点一下照样弹菜单。
     * 滑过的那一下不能再当成点击把菜单打开。
     */
    const swipe = useRef<{id: number; x: number; y: number; done: boolean} | null>(null);
    const swiped = useRef(false);
    const onSwipeDown = (e: React.PointerEvent): void => {
        swiped.current = false;
        swipe.current = e.pointerType === 'mouse' ? null : {id: e.pointerId, x: e.clientX, y: e.clientY, done: false};
    };
    const onSwipeMove = (e: React.PointerEvent): void => {
        const s = swipe.current;
        if (!s || s.id !== e.pointerId || s.done) {
            return;
        }
        const dx = e.clientX - s.x;
        const dy = e.clientY - s.y;
        if (Math.abs(dx) >= 36 && Math.abs(dx) > Math.abs(dy) * 1.5) {
            // 往左滑看下一套，往右滑回上一套（跟翻页一个方向）
            s.done = true;
            swiped.current = true;
            setMenuOpen(false);
            stepLayout(dock, dx < 0 ? 1 : -1);
        }
    };
    const onSwipeEnd = (): void => {
        swipe.current = null;
    };

    /** 菜单里哪一套是 Ctrl + ← / → 的下一站：在那一行右边写上键位 */
    const at = layouts.findIndex(l => l.id === current);
    const nextIndex = layouts.length < 2 ? -1 : (at < 0 ? 0 : (at + 1) % layouts.length);
    const prevIndex = layouts.length < 3 ? -1 : (at < 0 ? layouts.length - 1 : (at - 1 + layouts.length) % layouts.length);
    const keyHint = (i: number): string | null => {
        const id = i === nextIndex ? 'layout.next' : i === prevIndex ? 'layout.prev' : null;
        const combo = id ? comboFor(id) : '';
        return combo ? readable(combo).split(' + ').join('+') : null;
    };

    // 自己存的几套可以拖着换顺序（Ctrl + ← / → 也按这个顺序走）。
    const sort = useGrabSort((id, onto) => commit(moveLayout(layouts, id, onto), current));

    const use = (layout: NamedLayout): void => {
        dock.applyLayout(layout.layout);
        // 积木栏跟着布局走：内置还是独立、靠哪边、摆法。老存档没有就不动。
        if (layout.toolbox) {
            applyToolboxState(layout.toolbox);
        }
        commit(layouts, layout.id);
        setMenuOpen(false);
    };

    const usePreset = (id: string): void => {
        const preset = PRESETS.find(p => p.id === id);
        if (!preset) {
            return;
        }
        // 预设写在源码里，锁没锁记在这台浏览器上（见 layouts.ts 的 presetLocked）
        dock.applyLayout(presetLocked(id) ? {...preset.layout, locked: true} : preset.layout, {preset: true});
        applyToolboxState(preset.toolbox);
        commit(layouts, id);
        setMenuOpen(false);
    };

    const saveCurrent = (): void => {
        try {
            // Saving over the one in use, rather than making a second copy of
            // it, is what "save" means when a layout is already chosen.  A
            // preset is the editor's, not this browser's, so saving while one
            // is in use makes a layout of your own instead of changing it.
            if (current && layouts.some(l => l.id === current)) {
                commit(replaceLayout(layouts, current, dock.layout, readToolboxState()), current);
                toast.success(t('已保存到「{currentName}」', {currentName}));
                return;
            }
            const next = addLayout(layouts, freeName(layouts), dock.layout, readToolboxState());
            const made = next[next.length - 1];
            commit(next, made.id);
            toast.success(t('已保存布局「{name}」', {name: made.name}));
        } catch (err) {
            toast.error((err as Error).message);
        }
    };

    const saveAsNew = (): void => {
        try {
            const next = addLayout(layouts, freeName(layouts), dock.layout, readToolboxState());
            const made = next[next.length - 1];
            commit(next, made.id);
            setMenuOpen(false);
            toast.success(t('已另存为「{name}」', {name: made.name}));
        } catch (err) {
            toast.error((err as Error).message);
        }
    };

    const rename = (layout: NamedLayout): void => setRenamingId(layout.id);

    const finishRename = (layout: NamedLayout, name: string | null): void => {
        setRenamingId(null);
        const next = name?.trim();
        if (next && next !== layout.name) {
            commit(renameLayout(layouts, layout.id, next), current);
        }
    };

    const submitModal = (): void => {
        if (!modal) {
            return;
        }
        if (modal.kind === 'rename') {
            if (modal.value && modal.value !== modal.layout.name) {
                commit(renameLayout(layouts, modal.layout.id, modal.value), current);
            }
            setModal(null);
            return;
        }
        if (modal.value) {
            importFrom(modal.value, t('粘贴'));
            setModal(null);
        }
    };

    const remove = (layout: NamedLayout): void => {
        // eslint-disable-next-line no-alert
        if (!window.confirm(t('删除布局「{name}」？', {name: layout.name}))) {
            return;
        }
        commit(
            removeLayout(layouts, layout.id),
            current === layout.id ? null : current
        );
        toast.info(`已删除布局「${layout.name}」`);
    };

    /**
     * Write the arrangement out.
     *
     * Both ways at once: a file to keep or send, and the same text on the
     * clipboard, because the usual next step is pasting it into
     * dock/presets.ts so everyone who opens the editor gets it.
     */
    const exportCurrent = async (): Promise<void> => {
        setMenuOpen(false);
        try {
            const {text, dropped} = exportLayout(dock.layout, currentName, readToolboxState());
            const blob = new Blob([text], {type: 'application/json'});
            const url = URL.createObjectURL(blob);
            const link = document.createElement('a');
            link.href = url;
            link.download = `${currentName}.gandi-layout.json`;
            document.body.appendChild(link);
            link.click();
            window.setTimeout(() => {
                link.remove();
                URL.revokeObjectURL(url);
            }, 10000);
            let copied = false;
            try {
                await navigator.clipboard.writeText(text);
                copied = true;
            } catch {
                // No clipboard permission; the file is the real answer anyway.
            }
            toast.success(copied ? t('已保存文件，并已复制到剪贴板') : t('已保存文件'));
            if (dropped.length > 0) {
                toast.info(`去掉了 ${dropped.length} 个只属于本作品的面板`);
            }
        } catch (err) {
            toast.error((err as Error).message);
        }
    };

    /**
     * Hand the arrangement to the Workshop's share page, as the same file the
     * export writes, with a drawing of it as the preview.  The window has to be
     * opened inside the click, so the file is written first (it is synchronous)
     * and only the drawing waits.
     */
    const shareCurrent = (): void => {
        setMenuOpen(false);
        let exported: {text: string; dropped: string[]};
        try {
            exported = exportLayout(dock.layout, currentName, readToolboxState());
        } catch (err) {
            toast.error((err as Error).message);
            return;
        }
        const name = currentName;
        shareToWorkshop('layout', async () => {
            const preview = await renderLayoutSnapshot().catch(() => null);
            return {
                kind: 'layout',
                name,
                file: {name: `${name}.gandi-layout.json`, text: exported.text},
                previews: preview ? [preview] : []
            };
        });
    };

    const importFrom = (text: string, source: string): void => {
        try {
            const {name, layout, toolbox} = parseLayoutFile(text);
            const next = addLayout(layouts, freeName(layouts, name), layout, toolbox);
            const made = next[next.length - 1];
            commit(next, made.id);
            dock.applyLayout(layout);
            if (toolbox) {
                applyToolboxState(toolbox);
            }
            setMenuOpen(false);
            toast.success(t('已从{source}导入「{name}」', {source, name: made.name}));
        } catch (err) {
            toast.error((err as Error).message);
        }
    };

    const importFromFile = (files: FileList | null): void => {
        const chosen = files?.[0];
        if (!chosen) {
            return;
        }
        chosen.text()
            .then(text => importFrom(text, t('文件')))
            .catch((err: Error) => toast.error(err.message));
    };

    const importFromClipboard = async (): Promise<void> => {
        try {
            const text = await navigator.clipboard.readText();
            if (!text.trim()) {
                toast.warn('剪贴板是空的');
                return;
            }
            importFrom(text, t('剪贴板'));
        } catch {
            // Reading the clipboard needs permission the browser may refuse.
            setMenuOpen(false);
            setModal({kind: 'import', value: ''});
        }
    };

    return (
        <div
            className="layout-bar"
            ref={root}
        >
            {/* 布局锁：锁着时亮起来。见 userLock.ts。跟随别人时布局是对方的，按不动。 */}
            <button
                type="button"
                className={`layout-lock app-icon-btn${dock.locked ? ' is-locked' : ''}`}
                title={dock.locked ? t('解锁布局') : t('锁定布局')}
                aria-label={dock.locked ? t('解锁布局') : t('锁定布局')}
                aria-pressed={dock.locked}
                disabled={dock.followLocked}
                onClick={() => setUserLock(dock)}
            >
                {dock.locked ? <LuLock /> : <LuLockOpen />}
            </button>
            <button
                ref={trigger}
                type="button"
                className={`app-action${menuOpen ? ' is-on' : ''}`}
                title={t('布局：{currentName}', {currentName})}
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                onPointerDown={onSwipeDown}
                onPointerMove={onSwipeMove}
                onPointerUp={onSwipeEnd}
                onPointerCancel={onSwipeEnd}
                onClick={() => {
                    if (swiped.current) {
                        swiped.current = false;
                        return;
                    }
                    setMenuOpen(!menuOpen);
                }}
            >
                <span className="layout-icon" aria-hidden="true"><LuLayoutDashboard /></span>
                {/* 平时不显示，只在顶栏收起来的「⋯」卡片里写出来，见 ui/app-bar.css。 */}
                <span className="layout-name">{t('布局：{currentName}', {currentName})}</span>
                <svg className="layout-caret" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                    <path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
            </button>

            <input
                ref={file}
                type="file"
                accept=".json,application/json"
                style={{display: 'none'}}
                onChange={e => {
                    importFromFile(e.target.files);
                    e.target.value = '';
                }}
            />

            {menuOpen ? (
                <div className="layout-menu">
                    {PRESETS.map(preset => (
                        <button
                            type="button"
                            key={preset.id}
                            className={`layout-pick${
                                // Nothing chosen means the default, which is
                                // the first preset.
                                current === preset.id ||
                                    (current === null && preset === PRESETS[0]) ?
                                    ' is-current' : ''}`}
                            onClick={() => usePreset(preset.id)}
                        >
                            <LayoutThumb layout={preset.layout} />
                            {/* 内置布局的名字是 tm 标记的；用户存的布局查不到键，原样返回。 */}
                            <span className="layout-pick-name">{t(preset.name)}</span>
                        </button>
                    ))}

                    {layouts.length > 0 ? <div className="layout-sep" /> : null}
                    {layouts.map((l, i) => (
                        <div
                            key={l.id}
                            data-sort-id={l.id}
                            className={`layout-row${l.id === sort.dropId ? ' is-drop' : ''}${l.id === sort.dragId ? ' is-dragging' : ''}`}
                        >
                            {renamingId === l.id ? (
                                <input
                                    className="layout-rename"
                                    autoFocus
                                    defaultValue={l.name}
                                    aria-label={t('布局名字')}
                                    onFocus={e => e.currentTarget.select()}
                                    onBlur={e => finishRename(l, e.currentTarget.value)}
                                    onKeyDown={e => {
                                        e.stopPropagation();
                                        // 输入法选词的那一下回车不是确认。
                                        if (e.nativeEvent.isComposing || e.keyCode === 229) {
                                            return;
                                        }
                                        if (e.key === 'Enter') {
                                            e.currentTarget.blur();
                                        } else if (e.key === 'Escape') {
                                            // 先清掉再失焦：失焦那次提交看到的已经是「不在改名」。
                                            e.currentTarget.value = l.name;
                                            e.currentTarget.blur();
                                        }
                                    }}
                                />
                            ) : (
                            <button
                                type="button"
                                className={`layout-pick${l.id === current ? ' is-current' : ''}`}
                                onPointerDown={e => sort.press(e, l.id)}
                                onClickCapture={sort.swallowClick}
                                onClick={() => use(l)}
                            >
                                <LayoutThumb layout={l.layout} />
                                <span className="layout-pick-name">{l.name}</span>
                                {keyHint(i) ? <span className="layout-pick-key">{keyHint(i)}</span> : null}
                            </button>
                            )}
                            <button
                                type="button"
                                className="layout-mini"
                                title={t('重命名')}
                                onClick={() => rename(l)}
                            >{t('改名')}</button>
                            <button
                                type="button"
                                className="layout-mini is-danger"
                                title={t('删除')}
                                onClick={() => remove(l)}
                            >{t('删除')}</button>
                        </div>
                    ))}

                    <div className="layout-sep" />
                    <button
                        type="button"
                        className="layout-check"
                        role="menuitemcheckbox"
                        aria-checked={dock.locked}
                        disabled={dock.followLocked}
                        onClick={() => {
                            setUserLock(dock);
                            setMenuOpen(false);
                        }}
                    >
                        <span>{t('锁定布局')}</span>
                        {dock.locked ? (
                            <svg viewBox="0 0 12 12" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                                <path d="M2.5 6.3l2.3 2.2 4.7-5" />
                            </svg>
                        ) : null}
                    </button>
                    <button type="button" onClick={saveCurrent}>
                        {current && layouts.some(l => l.id === current) ?
                            t('保存到「{currentName}」', {currentName}) :
                            t('保存当前布局')}
                    </button>
                    <button type="button" onClick={saveAsNew}>
                        {t('另存为新布局（{length}/{MAX_LAYOUTS}）', {length: layouts.length, MAX_LAYOUTS})}
                    </button>


                    <div className="layout-sep" />
                    <button
                        type="button"
                        title={t('保存为文件并同时复制到剪贴板。如需将其设为所有人的默认布局，请粘贴到 src/dock/presets.ts')}
                        onClick={() => void exportCurrent()}
                    >{t('导出当前布局…')}</button>
                    <button type="button" onClick={() => file.current?.click()}>
                        {t('从文件导入…')}
                    </button>
                    <button type="button" onClick={() => void importFromClipboard()}>
                        {t('从剪贴板导入')}
                    </button>

                    <div className="layout-sep" />
                    <button type="button" onClick={shareCurrent}>{t('分享到创意工坊…')}</button>
                    <a
                        className="layout-link"
                        href={workshopListURL('layout')}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={() => setMenuOpen(false)}
                    >
                        {t('获取更多布局')}
                        <LuArrowUpRight aria-hidden="true" />
                    </a>
                </div>
            ) : null}

            {modal ? (
                <div className="layout-modal-backdrop" role="presentation" onMouseDown={e => {
                    if (e.target === e.currentTarget) {
                        setModal(null);
                    }
                }}>
                    <div
                        ref={modalRef}
                        className="layout-modal"
                        role="dialog"
                        aria-modal="true"
                        aria-labelledby="layout-modal-title"
                        onMouseDown={e => e.stopPropagation()}
                    >
                        <h2 id="layout-modal-title">
                            {modal.kind === 'rename' ? t('布局名字') : t('把布局的 JSON 贴在这里')}
                        </h2>
                        {modal.kind === 'rename' ? (
                            <input
                                value={modal.value}
                                aria-label={t('布局名字')}
                                onChange={e => setModal({...modal, value: e.target.value})}
                                onKeyDown={e => {
                                    // 输入法选词的那一下回车不是确认。
                                    if (e.nativeEvent.isComposing || e.keyCode === 229) {
                                        return;
                                    }
                                    if (e.key === 'Enter') {
                                        e.preventDefault();
                                        submitModal();
                                    }
                                }}
                            />
                        ) : (
                            <textarea
                                value={modal.value}
                                aria-label={t('把布局的 JSON 贴在这里')}
                                rows={8}
                                onChange={e => setModal({...modal, value: e.target.value})}
                            />
                        )}
                        <div className="layout-modal-actions">
                            <button type="button" onClick={() => setModal(null)}>{t('取消')}</button>
                            <button type="button" className="is-primary" disabled={!modal.value} onClick={submitModal}>
                                {t('确定')}
                            </button>
                        </div>
                    </div>
                </div>
            ) : null}
        </div>
    );
};

export default LayoutBar;
