import React, {useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {t, tm} from '@/i18n';
import {openSettings} from '@/ui/openSettings';
import {AnchorPop, popRect, type PopRect} from '@/ui/AnchorPop';
import {toast} from '@/ui/toast';
import {engine} from '@/vm/engine';
import {getSettings, useSettings} from '@/settings';
import {isLocalMcpLive, useLocalMcp} from './localMcp';
import {activitySnapshot, onActivity, type ActivityEntry, type ActivityKind} from './activity';
import './aiSettings.css';

/**
 * 顶栏上本机 CLI 的状态。连着时一颗小钮：平时写「CLI」，CLI 正在做事时写它在做什么，刚改完东西时写改了什么。
 * 点开是这一轮 CLI 做过的事（activity.ts），改过的那几条点了跳到那个角色；底下能撤销这一轮。
 * 没连时不占地方。
 */

const VERB: Record<ActivityKind, string> = {
    look: tm('查看'), write: tm('修改'), run: tm('运行'), view: tm('截图'), turn: tm('开始新一轮'), other: tm('操作')
};
const RUNNING: Record<ActivityKind, string> = {
    look: tm('正在查看'), write: tm('正在修改'), run: tm('正在运行作品'), view: tm('正在截图'), turn: tm('开始新一轮'), other: tm('正在操作')
};
/** 没有具体对象的那几种请求：直接说它是什么。 */
const NAMED: Record<string, string> = {
    list_files: tm('浏览文件'), find_files: tm('查找文件'), search_files: tm('搜索作品'), get_overview: tm('查看作品概况'),
    project_outline: tm('查看作品结构'), check: tm('检查代码'), read_state: tm('读取运行状态'), read_logs: tm('读取运行日志'),
    get_blocks_help: tm('查询积木用法'), get_guide: tm('阅读指南'), list_extensions: tm('查找扩展'), add_extension: tm('安装扩展'),
    undo_turn: tm('撤销一轮改动'), restore: tm('恢复到存档点'), set_project_settings: tm('修改作品设置'), scene_edit: tm('修改场景')
};
/** 刚改完东西之后，顶栏上留多久「刚改了 …」。 */
const RECENT_MS = 4000;
/** 角色栏里亮多久。 */
const FLASH_MS = 2400;

const useActivity = () => useSyncExternalStore(onActivity, activitySnapshot);

const ago = (at: number, now: number): string => {
    const s = Math.max(0, Math.round((now - at) / 1000));
    if (s < 5) return t('刚刚');
    if (s < 60) return t('{n} 秒前', {n: s});
    const m = Math.round(s / 60);
    return m < 60 ? t('{n} 分钟前', {n: m}) : new Date(at).toLocaleTimeString([], {hour: '2-digit', minute: '2-digit'});
};

const lineOf = (entry: ActivityEntry): string => {
    if (entry.kind === 'run' && entry.method !== 'run') return t('运行测试');
    if (entry.kind === 'run') return t('运行作品');
    if (NAMED[entry.method] && (!entry.subject || entry.method === 'list_files' || entry.method === 'search_files')) {
        return entry.subject && entry.method !== 'list_files' ? `${t(NAMED[entry.method])} ${entry.subject}` : t(NAMED[entry.method]);
    }
    return entry.subject ? `${t(VERB[entry.kind])} ${entry.subject}` : t(VERB[entry.kind]);
};

/** CLI 改过的角色在角色栏里亮一下（角色栏的行带 data-share-target）。 */
const flashTargets = (ids: string[]): void => {
    if (!getSettings().cliSpriteFlash) return;
    for (const id of ids) {
        for (const row of document.querySelectorAll<HTMLElement>(`[data-share-target="${CSS.escape(id)}"]`)) {
            row.classList.remove('agent-touched');
            // 重新触发动画
            void row.offsetWidth;
            row.classList.add('agent-touched');
            window.setTimeout(() => row.classList.remove('agent-touched'), FLASH_MS);
        }
    }
};

const ActivityPop: React.FC<{anchor: PopRect; opener: HTMLElement | null; onClose: () => void; reconnecting: boolean}> = (
    {anchor, opener, onClose, reconnecting}
) => {
    const {entries} = useActivity();
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = window.setInterval(() => setNow(Date.now()), 5000);
        return () => window.clearInterval(timer);
    }, []);
    const current = entries.length ? entries[entries.length - 1].turn : 0;
    const thisTurn = entries.filter(e => e.turn === current).reverse();
    const earlier = entries.filter(e => e.turn !== current).length;
    const writes = thisTurn.filter(e => e.kind === 'write' && e.ok).length;
    const undo = async (): Promise<void> => {
        try {
            const {callTool} = await import('./tools');
            await callTool('undo_turn', {});
            toast.success(t('已撤销 CLI 这一轮的改动'));
            onClose();
        } catch (err) {
            toast.error(t('无法撤销：{reason}', {reason: (err as Error)?.message || String(err)}));
        }
    };
    const jump = (entry: ActivityEntry): void => {
        const target = entry.targets[0];
        if (target && engine.vm.runtime.getTargetById(target)) {
            engine.vm.setEditingTarget(target);
            flashTargets([target]);
        }
    };
    return (
        <AnchorPop anchor={anchor} align="end" label={t('CLI 活动')} className="cli-activity" width={360}
            onClose={onClose} opener={opener}>
            <div className="cli-activity-head">
                <span className={`cli-activity-state${reconnecting ? ' is-reconnecting' : ''}`}><i aria-hidden="true" />
                    {reconnecting ? t('CLI 正在重连…') : t('CLI 已连接')}</span>
                <button type="button" className="cli-activity-link" onClick={() => { onClose(); openSettings('cli', 'mcp'); }}>
                    {t('连接设置')}
                </button>
            </div>
            {thisTurn.length ? (
                <ol className="cli-activity-list">
                    {thisTurn.map(entry => {
                        const clickable = entry.kind === 'write' && entry.targets.length > 0;
                        return (
                            <li key={entry.id} className={`is-${entry.kind}${entry.ok === false ? ' is-failed' : ''}${entry.endedAt === null ? ' is-running' : ''}`}>
                                <button type="button" disabled={!clickable} onClick={() => jump(entry)} title={entry.error ?? entry.paths.join('\n')}>
                                    <i aria-hidden="true" />
                                    <span className="cli-activity-what">{lineOf(entry)}</span>
                                    <span className="cli-activity-when">
                                        {entry.endedAt === null ? t('进行中') : entry.ok === false ? t('失败') : ago(entry.startedAt, now)}
                                    </span>
                                </button>
                            </li>
                        );
                    })}
                </ol>
            ) : <p className="cli-activity-empty">{t('CLI 尚未操作此作品。')}</p>}
            <div className="cli-activity-foot">
                <span>{earlier ? t('这一轮 {n} 项 · 更早 {m} 项', {n: thisTurn.length, m: earlier}) : t('这一轮 {n} 项', {n: thisTurn.length})}</span>
                <button type="button" className="app-button" disabled={!writes} onClick={() => { void undo(); }}>{t('撤销这一轮')}</button>
            </div>
        </AnchorPop>
    );
};

const LocalMcpStatus = () => {
    const state = useLocalMcp();
    const {cliStatusText} = useSettings();
    const {entries, running} = useActivity();
    const [open, setOpen] = useState<PopRect | null>(null);
    const button = useRef<HTMLButtonElement>(null);
    const [now, setNow] = useState(() => Date.now());
    const flashed = useRef(0);
    // 新做完的写入：角色栏亮一下，顶栏上留几秒
    useEffect(() => {
        const fresh = entries.filter(e => e.id > flashed.current && e.endedAt !== null);
        if (!fresh.length) return undefined;
        flashed.current = Math.max(...fresh.map(e => e.id));
        flashTargets([...new Set(fresh.filter(e => e.kind === 'write' && e.ok).flatMap(e => e.targets))]);
        setNow(Date.now());
        const timer = window.setTimeout(() => setNow(Date.now()), RECENT_MS + 50);
        return () => window.clearTimeout(timer);
    }, [entries]);
    if (!isLocalMcpLive(state)) return null;
    const reconnecting = state.phase === 'reconnecting';
    const live = running[running.length - 1];
    const recent = [...entries].reverse().find(e => e.kind === 'write' && e.ok && e.endedAt && now - e.endedAt < RECENT_MS);
    const text = !cliStatusText ? '' : live ? (live.subject && live.kind !== 'run' ? `${t(RUNNING[live.kind])} ${live.subject}` : t(RUNNING[live.kind]))
        : recent ? `${t('刚修改')} ${recent.subject}` : '';
    const label = reconnecting ? t('CLI 正在重连…') : text || t('CLI 已连接');
    return (
        <>
            <button
                ref={button}
                type="button"
                className={`local-mcp-mark${reconnecting ? ' is-reconnecting' : ''}${live ? ' is-busy' : ''}${!live && recent ? ' is-recent' : ''}`}
                title={label}
                aria-label={label}
                aria-expanded={Boolean(open)}
                onClick={() => setOpen(prev => (prev ? null : popRect(button.current!)))}
            >
                <i aria-hidden="true" />{t('CLI')}
                {text ? <span className="local-mcp-now">{text}</span> : null}
            </button>
            {open ? <ActivityPop anchor={open} opener={button.current} reconnecting={reconnecting} onClose={() => setOpen(null)} /> : null}
        </>
    );
};

export default LocalMcpStatus;
