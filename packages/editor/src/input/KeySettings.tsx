/**
 * 键位设置页：积木「打开键位设置」弹出来，盖在舞台上（编辑器的舞台和播放器都有）。
 *
 * 照多数游戏的设置页：一行一个动作，键盘鼠标、手柄各一列，点一格就录新键（走 VM 的 listen，
 * 和积木「等待玩家按一个新键」是同一条路：冲突时交换、Esc 取消、5 秒没按自动取消）。
 * 开着时 VM 的动作一律当没按（setSuspended），角色不会跟着设置页里的按键乱动。
 * 改完的键怎么存由 VM 管：内置自动保存，或者作品自己在「当键位改变」里存。
 */
import React, {useEffect, useState} from 'react';
import {t, tm} from '@/i18n';
import {engine} from '@/vm/engine';
import {inputRuntime, lang, useInputRevision, type Binding, type Config, type Device} from './model';
import './stage-input.css';

const COLUMNS: {device: Device; label: string}[] = [
    {device: 'key', label: tm('键盘鼠标')},
    {device: 'pad', label: tm('手柄')}
];

const labelOf = (b: Binding | undefined, config: Config): string => {
    const rt = inputRuntime();
    if (!rt || !b) return '';
    return rt.lib.labelOfBinding(b, {
        lang: lang(),
        brand: rt.brand,
        touchLabel: id => config.touch.find(x => x.id === id)?.label ?? ''
    });
};

const KeySettings: React.FC = () => {
    useInputRevision();
    const [open, setOpen] = useState(false);
    const [notice, setNotice] = useState('');
    // 刚被交换走的那一行：闪一下，玩家看得到另一个动作的键也变了
    const [swappedId, setSwappedId] = useState<string | null>(null);
    // 一次只显示一种设备：小舞台上放得下，也和多数游戏的设置页一样
    const [device, setDevice] = useState<Device>('key');
    const rt = inputRuntime();

    useEffect(() => {
        const runtime = engine.vm.runtime;
        const show = (): void => {
            setNotice('');
            // 默认打开玩家正在用的那种
            setDevice(inputRuntime()?.device === 'pad' ? 'pad' : 'key');
            setOpen(true);
        };
        runtime.on('GANDI_INPUT_OPEN_SETTINGS', show);
        // 作品停了、换了作品：页面跟着收起
        const hide = (): void => setOpen(false);
        runtime.on('PROJECT_STOP_ALL', hide);
        engine.vm.on('PROJECT_LOADED', hide);
        return () => {
            runtime.off('GANDI_INPUT_OPEN_SETTINGS', show);
            runtime.off('PROJECT_STOP_ALL', hide);
            engine.vm.off('PROJECT_LOADED', hide);
        };
    }, []);

    useEffect(() => {
        if (!open || !rt) return undefined;
        rt.setSuspended(true);
        // 不抢焦点：录键要的键盘事件是舞台那条路送进 VM 的（stage/stageInput.ts 只收焦点在 body 上的键），
        // 设置页拿了焦点，按什么都到不了 VM。点格子时编辑器会把按钮的焦点放掉。
        return () => {
            rt.cancelListen();
            rt.setSuspended(false);
        };
    }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

    // Esc：正在录就交给 VM 取消（它自己认 Esc），没在录才关页面
    useEffect(() => {
        if (!open) return undefined;
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape' && !inputRuntime()?.listening()) setOpen(false);
            // Tab 在设置页里打转，不跑到页面别处（设置页不主动拿焦点，见上面）
            if (e.key === 'Tab') {
                const sheet = document.querySelector('.gks-sheet');
                const items = sheet ? Array.from(sheet.querySelectorAll<HTMLElement>('button:not(:disabled)')) : [];
                if (!items.length) return;
                const i = items.indexOf(document.activeElement as HTMLElement);
                if (i < 0 || (e.shiftKey && i === 0) || (!e.shiftKey && i === items.length - 1)) {
                    e.preventDefault();
                    items[i < 0 ? 0 : (e.shiftKey ? items.length - 1 : 0)].focus();
                }
            }
        };
        window.addEventListener('keydown', onKey, true);
        // 键位设置页盖在舞台上面，stageInput 收不到落在设置页上的鼠标点击；监听键盘鼠标时把鼠标键转给 VM（#643）
        const onPointerDown = (e: PointerEvent): void => {
            const cur = inputRuntime();
            const l = cur?.listening();
            if (!cur || !l || l.device !== 'key') return;
            const target = e.target as Element | null;
            if (e.button === 0) {
                // 点其他交互按钮照常生效；点「鼠标左键」快捷按钮或空白遮罩则录入鼠标左键
                if (target?.closest?.('[data-gks-left]')) {
                    e.preventDefault();
                    e.stopImmediatePropagation();
                    cur.onMouseButton(0, true);
                    cur.onMouseButton(0, false);
                }
                return;
            }
            e.preventDefault();
            e.stopImmediatePropagation();
            cur.onMouseButton(e.button, true);
            cur.onMouseButton(e.button, false);
        };
        const onContext = (e: Event): void => {
            if (inputRuntime()?.listening()?.device === 'key') e.preventDefault();
        };
        window.addEventListener('pointerdown', onPointerDown, true);
        window.addEventListener('contextmenu', onContext, true);
        return () => {
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('pointerdown', onPointerDown, true);
            window.removeEventListener('contextmenu', onContext, true);
        };
    }, [open]);

    if (!open || !rt) return null;
    const config = rt.config;
    const actions = config.actions.filter(a => a.rebind !== false);
    const listening = rt.listening();

    const start = (actionId: string, device: Device): void => {
        if (listening && listening.action === actionId && listening.device === device) {
            rt.cancelListen();
            return;
        }
        // 记下别的动作此刻的键：录完对一遍，交换了谁就说一句
        const before = new Map(config.actions.map(a => [a.id, JSON.stringify(rt.bindsFor(a.id, device))]));
        setNotice('');
        // 页面上有「正在录」的格子，点它或按 Esc 就取消：不限时
        const handle = rt.listen(actionId, device, 0);
        const watch = (): void => {
            if (handle.state === 'waiting') {
                requestAnimationFrame(watch);
                return;
            }
            if (handle.state !== 'done') return;
            const swapped = config.actions.filter(a => a.id !== actionId && before.get(a.id) !== JSON.stringify(rt.bindsFor(a.id, device)));
            if (swapped.length) {
                const other = swapped[0];
                setNotice(t('已与「{name}」交换', {name: other.name}));
                setSwappedId(null);
                requestAnimationFrame(() => {
                    setSwappedId(other.id);
                    document.querySelector(`.gks-row[data-action="${CSS.escape(other.id)}"]`)?.scrollIntoView({block: 'nearest'});
                });
            }
        };
        requestAnimationFrame(watch);
    };

    const cell = (actionId: string, device: Device): React.ReactNode => {
        const here = listening && listening.action === actionId && listening.device === device;
        if (here) {
            return (
                <span className="gks-wait">
                    <span className="gks-dot" />
                    {device === 'pad' ? t('按手柄上的键或推摇杆') : t('按一个键')}
                </span>
            );
        }
        const label = labelOf(rt.bindsFor(actionId, device)[0], config);
        return label ? <span className="gks-key">{label}</span> : <span className="gks-none">{t('未设置')}</span>;
    };

    const changed = Object.keys(rt.overrides).length > 0;
    const others = (a: string): string => {
        // 这一列别的绑定（「↑」之外还有 W）：小字带一下，玩家知道改的只是第一个
        const rest = rt.bindsFor(a, device).slice(1).map(b => labelOf(b, config)).filter(Boolean);
        return rest.length ? t('另有 {keys}', {keys: rest.join('、')}) : '';
    };

    return (
        <div className="gks" role="dialog" aria-modal="true" aria-label={t('键位设置')}>
            <div className="gks-sheet">
                <header className="gks-head">
                    <h2>{t('键位设置')}</h2>
                    <div className="gks-tabs" role="tablist">
                        {COLUMNS.map(c => (
                            <button
                                key={c.device}
                                type="button"
                                role="tab"
                                aria-selected={device === c.device}
                                className={device === c.device ? 'is-on' : ''}
                                onClick={() => {
                                    rt.cancelListen();
                                    setNotice('');
                                    setDevice(c.device);
                                }}
                            >{t(c.label)}</button>
                        ))}
                    </div>
                    <button type="button" className="gks-done" onClick={() => setOpen(false)}>{t('完成')}</button>
                </header>
                <div className="gks-table" role="list">
                    {actions.map(a => {
                        const here = Boolean(listening && listening.action === a.id && listening.device === device);
                        const more = others(a.id);
                        return (
                            <div
                                key={a.id}
                                className={`gks-row${swappedId === a.id ? ' is-swapped' : ''}`}
                                role="listitem"
                                data-action={a.id}
                                onAnimationEnd={() => setSwappedId(null)}
                            >
                                <span className="gks-name">
                                    {a.name}
                                    {more ? <small>{more}</small> : null}
                                </span>
                                <button
                                    type="button"
                                    className={`gks-cell${here ? ' is-listening' : ''}`}
                                    onClick={() => start(a.id, device)}
                                    aria-label={t('改「{name}」的按键', {name: a.name})}
                                >{cell(a.id, device)}</button>
                                <span className="gks-reset-cell">
                                    {rt.overrides[a.id]?.[device] ? (
                                        <button type="button" className="gks-link" onClick={() => rt.resetAction(a.id, device)}>{t('恢复')}</button>
                                    ) : null}
                                </span>
                            </div>
                        );
                    })}
                </div>
                <footer className="gks-foot">
                    <span className="gks-hint" role="status" aria-live="polite">
                        {notice || (listening ? (device === 'pad' ? t('选择键取消') : t('Esc 取消')) : t('点一个键，再按新的'))}
                    </span>
                    {listening && listening.device === 'key' ? (
                        <button type="button" className="gks-link" data-gks-left="">{t('绑定鼠标左键')}</button>
                    ) : null}
                    <button type="button" className="gks-link" disabled={!changed} onClick={() => rt.resetAll()}>{t('全部恢复默认')}</button>
                </footer>
            </div>
        </div>
    );
};

export default KeySettings;
