/**
 * 调试面板：性能录制、卡顿源诊断、帧 / 线程 / 积木 / 事件、监视、断点与单步、渲染、
 * 内存、日志。
 *
 * 数据全部来自 debug/session（探针）、debug/inspect（VM 现场）和 VM 的 debugger；
 * 工作区上的发光、断点点、当前块脉冲在 debug/glow（设置在 设置 › 调试）；舞台上的 F3 调试信息在
 * debug/f3，原来的「外观」页（性能仪表的配置）并进了 F3 的编辑模式，这里只留一个入口。
 * 面板自己只管排版和交互。
 */
import React, {useCallback, useEffect, useMemo, useRef, useState} from 'react';
import {engine} from '@/vm/engine';
import {opcodeText, session, type Range, type ThreadSummary} from './session';
import {fmtChars, previewOf} from './inspect';
import {diagnose, type Finding} from './rules';
import {
    acquireBreakpointMode, clearHeat, clearRunning, glowSettings, installBlockShortcuts, jumpToBlock, onGlowSettings,
    setBreakpointMarks, setCurrent, setHeat, setRunning
} from './glow';
import {baselineFrom, buildTrace, downloadTrace, getBaseline, onBaseline, pickTraceFile, setBaseline, type Baseline} from './trace';
import {initF3, openF3Editor} from './f3';
import {frameBudgetMs, frameRate} from './budget';
import Watch from './Watch';
import Render from './Render';
import Memory from './Memory';
import EngineDebug from '@/engine/EngineDebug';
import './debug.css';
import {t as i18nT, tm} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

type Tab = 'overview' | 'frames' | 'threads' | 'blocks' | 'watch' | 'breakpoints' | 'events' | 'render' | 'memory' | 'engine' | 'log';

const TABS: {id: Tab; label: string}[] = [
    {id: 'overview', label: tm('概览')},
    {id: 'frames', label: tm('帧')},
    {id: 'threads', label: tm('线程')},
    {id: 'blocks', label: tm('积木')},
    {id: 'watch', label: tm('监视')},
    {id: 'breakpoints', label: tm('断点')},
    {id: 'events', label: tm('事件')},
    {id: 'render', label: tm('渲染')},
    {id: 'memory', label: tm('内存')},
    {id: 'engine', label: tm('引擎')},
    {id: 'log', label: tm('日志')}
];


const STATUS_TEXT = [tm('运行中'), tm('等待 Promise'), tm('让出'), tm('等待下一帧'), tm('已结束')];
const REASON_TEXT: Record<string, string> = {
    breakpoint: tm('断点'), step: tm('单步'), manual: tm('手动暂停'), data: tm('变量被修改'), event: tm('事件')
};

// F3 调试信息：编辑器一启动就装上（这个模块随 App 一起加载），不等面板打开
initF3();

interface Breakpoint {
    blockId: string;
    condition: string;
    hitCount: number;
    log: string;
    enabled: boolean;
    hits: number;
}

interface PausedAt {
    threadId: string | null;
    targetId: string | null;
    blockId: string | null;
    frame: number;
    stack: {blockId: string; opcode: string; proccode: string | null}[];
    reason: string;
    hits?: number;
    variableName?: string;
    prev?: Any;
    next?: Any;
    event?: string;
}

export type LogKind = 'log' | 'error' | 'pause' | 'info' | 'say' | 'watch' | 'event';

export interface LogRow {
    seq: number;
    kind: LogKind;
    text: string;
    frame: number;
    /** 距面板打开的毫秒 */
    t: number;
    /** 连续相同的合并成一条，记次数 */
    count: number;
    /** 带 key 的是「同一件事的最新状态」：同 key 的旧行被替换，不叠新行（克隆计数这种） */
    key?: string;
    blockId?: string | null;
    targetId?: string | null;
}

/*
 * 七种日志各叫什么。
 *
 * 这张表的**顺序就是筛选条上按钮的顺序**（见 LOG_FILTERS）：常看的排前面，编辑器
 * 自己说的话排后面。筛选条是从这里长出来的，不是另抄一份 —— 抄一份就会漏，「提示」
 * 那次就是有名字、有配色，唯独没有筛选按钮，于是扩展加载、死循环被限流、临时切解释
 * 模式这些只能在「全部」里大海捞针。加一种日志就自动多一颗按钮。
 */
const LOG_KIND_TEXT: Record<LogKind, string> = {
    log: tm('日志点'), watch: tm('变量'), say: tm('说话'), pause: tm('暂停'), event: tm('事件'), info: tm('提示'), error: tm('出错')
};

const panelOpenedAt = performance.now();

const fmt = (n: number, d = 1): string => (Number.isFinite(n) ? n.toFixed(d) : '–');
const heatClass = (ms: number): string => (ms > frameBudgetMs() ? 'hot' : ms > frameBudgetMs() * 0.6 ? 'warm' : '');
const eventText = (ev: string | undefined): string => {
    const e = ev || '';
    if (e.startsWith('broadcast:')) {
        return i18nT('广播 {p}', {p: session.broadcastName(e.slice(10))});
    }
    return e === 'clone' ? i18nT('克隆') : e;
};

/**
 * 跳转落在哪个角色上。
 *
 * 记录里的 targetId 靠不住：克隆体和原型是两个 id，工作区里只有原型那份积木；而且
 * 点这一行的时候克隆体多半已经消失了，按它的 id 切角色切不过去，跳转就整个没反应。
 * 所以先问「这块积木摆在谁的工作区里」，只有连积木都找不到时才退回按 id 认克隆体。
 */
const jumpTargetOf = (blockId: string | null | undefined, targetId: string | null | undefined): string | null => {
    if (blockId) {
        const owner = session.blockOwnerId(blockId, targetId);
        if (owner) {
            return owner;
        }
    }
    if (!targetId) {
        return null;
    }
    const t = engine.vm.runtime.getTargetById(targetId);
    if (!t) {
        return targetId;
    }
    if (t.isOriginal) {
        return t.id;
    }
    const orig = t.sprite && t.sprite.clones && t.sprite.clones.find((c: Any) => c.isOriginal);
    return orig ? orig.id : targetId;
};

/**
 * 断点条件：`{分数} > 100 and {命}` 这种写法 → 函数。`{名字}` 是变量，and/or/not 也认。
 */
const compileCondition = (src: string): ((thread: Any, target: Any) => boolean) | null => {
    const text = src.trim();
    if (!text) {
        return null;
    }
    const js = text
        .replace(/\{([^}]+)\}/g, (_, name) => `v(${JSON.stringify(name.trim())})`)
        .replace(/\band\b/g, '&&')
        .replace(/\bor\b/g, '||')
        .replace(/\bnot\b/g, '!')
        .replace(/(^|[^=!<>])=([^=])/g, '$1==$2');
    // eslint-disable-next-line no-new-func
    const fn = new Function('v', 'thread', 'target', `return (${js});`) as (v: Any, t: Any, g: Any) => boolean;
    return (thread, target) => fn((name: string) => {
        const val = engine.vm.runtime.debugger.lookupVariable(target, name);
        return typeof val === 'string' && val !== '' && !Number.isNaN(Number(val)) ? Number(val) : val;
    }, thread, target);
};

/** 比基线快慢：负的是快了。 */
const Delta: React.FC<{now: number; base: number | undefined}> = ({now, base}) => {
    if (base === undefined) {
        return <span className="gdbg-sub">{i18nT('新')}</span>;
    }
    const d = now - base;
    if (Math.abs(d) < 0.05) {
        return <span className="gdbg-sub">{i18nT('持平')}</span>;
    }
    return <span className={d < 0 ? 'gdbg-delta is-good' : 'gdbg-delta is-bad'}>{d > 0 ? '+' : '−'}{fmt(Math.abs(d))}</span>;
};

/* ====================================================================== */

const DebugPanel: React.FC = () => {
    const [tab, setTab] = useState<Tab>('overview');
    const [tick, setTick] = useState(0);
    const [recording, setRecording] = useState(false);
    const [level, setLevel] = useState<1 | 2>(2);
    const [paused, setPaused] = useState<PausedAt | null>(null);
    const [stepping, setStepping] = useState(false);
    const [breakpoints, setBreakpoints] = useState<Breakpoint[]>([]);
    const [logs, setLogs] = useState<LogRow[]>([]);
    const [selectedFrame, setSelectedFrame] = useState<number | null>(null);
    const [mergeClones, setMergeClones] = useState(true);
    const [windowFrames, setWindowFrames] = useState(300);
    const [followPause, setFollowPause] = useState(true);
    const [watchFocus, setWatchFocus] = useState<{ownerId: string; key: string} | null>(null);
    const [modes, setModes] = useState({compiled: engine.isCompiled(), turbo: false, paused: engine.isPaused()});
    const logSeq = useRef(0);
    const lastHeat = useRef(0);
    const lastTick = useRef(0);
    const recordTimer = useRef(0);

    const rt: Any = engine.vm.runtime;
    const dbg: Any = rt.debugger;

    /* 日志先攒着，跟拉数据一起每 120ms 刷一次：日志点一帧能打几千条，逐条 setState 会把界面拖死 */
    const pendingLogs = useRef<LogRow[]>([]);
    const flushLogs = useCallback(() => {
        const batch = pendingLogs.current;
        if (batch.length === 0) {
            return;
        }
        pendingLogs.current = [];
        setLogs(prev => {
            // 连续相同的合并：日志点在循环里一帧打几千条，合成一条「×N」还能看
            const next = prev.slice();
            for (const row of batch) {
                if (row.key) {
                    // 同一件事的最新状态：十秒内有同 key 的行就替换掉它（挪到末尾）
                    for (let i = next.length - 1; i >= 0 && i >= next.length - 30; i--) {
                        if (next[i].key === row.key && row.t - next[i].t < 10000) {
                            next.splice(i, 1);
                            break;
                        }
                    }
                    next.push(row);
                    continue;
                }
                const last = next[next.length - 1];
                if (last && !last.key && last.kind === row.kind && last.text === row.text && last.blockId === row.blockId) {
                    next[next.length - 1] = {...last, count: last.count + row.count, frame: row.frame, t: row.t};
                } else {
                    next.push(row);
                }
            }
            return next.length > 1000 ? next.slice(next.length - 1000) : next;
        });
    }, []);
    const pushLog = useCallback((row: Omit<LogRow, 'seq' | 't' | 'count'> & {count?: number}) => {
        const q = pendingLogs.current;
        if (row.key) {
            const i = q.findIndex(r => r.key === row.key);
            if (i >= 0) {
                q.splice(i, 1);
            }
            q.push({...row, count: 1, t: performance.now() - panelOpenedAt, seq: logSeq.current++});
            return;
        }
        const last = q[q.length - 1];
        if (last && !last.key && last.kind === row.kind && last.text === row.text && last.blockId === row.blockId) {
            last.count += row.count || 1;
            last.frame = row.frame;
            last.t = performance.now() - panelOpenedAt;
            return;
        }
        q.push({...row, count: row.count || 1, t: performance.now() - panelOpenedAt, seq: logSeq.current++});
        if (q.length > 500) {
            q.splice(0, q.length - 500);
        }
    }, []);

    /* ---- 与 VM 的连线 -------------------------------------------------- */

    useEffect(() => {
        const onPaused = (at: PausedAt): void => {
            setPaused(at);
            setStepping(false);
            setModes(m => ({...m, paused: true}));
            setCurrent(at.blockId);
            if (at.blockId && followPause) {
                jumpToBlock(at.blockId, jumpTargetOf(at.blockId, at.targetId));
            }
            if (at.reason !== 'step') {
                const who = session.targetName(at.targetId) || i18nT('舞台');
                let text = `${REASON_TEXT[at.reason] ? i18nT(REASON_TEXT[at.reason]) : at.reason}：${who}`;
                if (at.blockId) {
                    text += i18nT(' 的「{p}」', {p: session.blockText(at.blockId, at.targetId)});
                }
                if (at.reason === 'data') {
                    text += `，${at.variableName} ${String(at.prev)} → ${String(at.next)}`;
                }
                if (at.reason === 'event') {
                    text += `，${eventText(at.event)}`;
                }
                pushLog({kind: 'pause', text, frame: at.frame, blockId: at.blockId, targetId: at.targetId});
                setTab(t => (t === 'overview' || t === 'log' ? 'breakpoints' : t));
            }
        };
        const onResumed = (): void => {
            setPaused(null);
            setStepping(false);
            setModes(m => ({...m, paused: false}));
            setCurrent(null);
        };
        const onStepping = (): void => {
            setStepping(true);
            setCurrent(null);
        };
        const onLog = (e: Any): void => {
            pushLog({kind: e.kind === 'error' ? 'error' : 'log', text: e.text, frame: e.frame, blockId: e.blockId, targetId: e.targetId});
        };
        const onBps = (list: Breakpoint[]): void => {
            setBreakpoints(list);
            setBreakpointMarks(list.filter(b => b.enabled).map(b => b.blockId));
        };
        const onRunaway = (e: Any): void => {
            pushLog({
                kind: 'info',
                text: i18nT('「{who}」的「{script}」在不刷新屏幕的情况下连续运行超过 1 秒仍未结束，已限制为每帧 40 ms 以保证编辑器可用。可能是循环缺少退出条件。', {who: session.targetName(e.targetId) || i18nT('舞台'), script: session.scriptText(e.topBlock, e.targetId)}),
                frame: rt.probe.frame,
                blockId: e.blockId,
                targetId: e.targetId
            });
        };
        const vm: Any = engine.vm;
        const cloneAcc = new Map<string, {name: string; total: number; since: number; timer: number}>();
        const onStart = (): void => {
            cloneAcc.clear();
            pushLog({kind: 'event', text: i18nT('绿旗：作品开始运行'), frame: rt.probe.frame});
        };
        const onRunStop = (): void => pushLog({kind: 'event', text: i18nT('所有脚本已停止'), frame: rt.probe.frame});
        const onSay = (target: Any, type: string, text: string): void => {
            if (text === '' || text === null || text === undefined) {
                return;
            }
            pushLog({kind: 'say', text: `${target && target.getName ? target.getName() : '?'} ${type === 'think' ? i18nT('思考') : i18nT('说')}：${String(text).slice(0, 300)}`, frame: rt.probe.frame, targetId: target ? target.id : null});
        };
        /*
         * 克隆：按来源攒，两秒一结；同一来源一直在克隆的话只更新同一行（带 key），
         * 不然「克隆了 18 个」半秒一条把别的日志全冲掉。累计数从第一次算起，十秒没动静才重新起头。
         */
        const onClone = (_newTarget: Any, source: Any): void => {
            if (!source) {
                return;
            }
            const id = source.id;
            let acc = cloneAcc.get(id);
            const now = performance.now();
            if (!acc) {
                acc = {name: source.getName ? source.getName() : '?', total: 0, since: now, timer: 0};
                cloneAcc.set(id, acc);
            }
            acc.total++;
            if (!acc.timer) {
                acc.timer = window.setTimeout(() => {
                    const a = cloneAcc.get(id);
                    if (!a) {
                        return;
                    }
                    a.timer = 0;
                    const alive = rt.targets.filter((t: Any) => !t.isOriginal).length;
                    const secs = Math.max(1, Math.round((performance.now() - a.since) / 1000));
                    pushLog({kind: 'event', key: `clone:${id}`, text: i18nT('{name} 在 {secs} 秒内克隆了 {total} 个，当前存活 {alive} 个', {name: a.name, total: a.total, secs, alive}), frame: rt.probe.frame, targetId: id});
                }, 2000);
            }
        };
        const onExt = (info: Any): void => pushLog({kind: 'info', text: i18nT('加载了扩展「{p}」', {p: (info && (info.name || info.id)) || '?'}), frame: rt.probe.frame});
        const onCompileError = (target: Any, error: Any): void => pushLog({
            kind: 'error',
            text: i18nT('{p} 中有一段脚本无法编译，已回退为逐块解释：{p2}', {p: target && target.getName ? target.getName() : '?', p2: String(error && error.message ? error.message : error).slice(0, 200)}),
            frame: rt.probe.frame,
            targetId: target ? target.id : null
        });
        vm.on('PROJECT_START', onStart);
        vm.on('PROJECT_RUN_STOP', onRunStop);
        rt.on('SAY', onSay);
        rt.on('targetWasCreated', onClone);
        vm.on('EXTENSION_ADDED', onExt);
        vm.on('COMPILE_ERROR', onCompileError);
        rt.on('WARP_RUNAWAY', onRunaway);
        rt.on('DEBUGGER_PAUSED', onPaused);
        rt.on('DEBUGGER_RESUMED', onResumed);
        rt.on('DEBUGGER_STEPPING', onStepping);
        rt.on('DEBUGGER_LOG', onLog);
        rt.on('DEBUGGER_BREAKPOINTS_CHANGED', onBps);
        onBps(dbg.listBreakpoints());
        if (dbg.pausedAt) {
            onPaused(dbg.pausedAt);
        }
        return () => {
            vm.off('PROJECT_START', onStart);
            vm.off('PROJECT_RUN_STOP', onRunStop);
            rt.off('SAY', onSay);
            rt.off('targetWasCreated', onClone);
            vm.off('EXTENSION_ADDED', onExt);
            vm.off('COMPILE_ERROR', onCompileError);
            for (const a of cloneAcc.values()) {
                window.clearTimeout(a.timer);
            }
            rt.off('WARP_RUNAWAY', onRunaway);
            rt.off('DEBUGGER_PAUSED', onPaused);
            rt.off('DEBUGGER_RESUMED', onResumed);
            rt.off('DEBUGGER_STEPPING', onStepping);
            rt.off('DEBUGGER_LOG', onLog);
            rt.off('DEBUGGER_BREAKPOINTS_CHANGED', onBps);
        };
    }, [rt, dbg, pushLog, followPause]);

    /* 所有调试视图共用解释器租约，不各自恢复编译器。 */
    useEffect(() => acquireBreakpointMode(), [rt]);

    /* Shift + 点击积木 / 右键菜单 切断点 */
    useEffect(() => {
        installBlockShortcuts(blockId => {
            dbg.toggleBreakpoint(blockId);
        }, blockId => dbg.breakpoints.has(blockId));
    }, [dbg]);

    /* 拉数据：开着就每 120ms 拉一次，录制时刷新热度 */
    useEffect(() => {
        let alive = true;
        let timer = 0;
        const loop = (): void => {
            if (!alive) {
                return;
            }
            const changed = session.pull();
            flushLogs();
            const compiled = engine.isCompiled();
            const isPaused = engine.isPaused();
            setModes(m => (m.compiled === compiled && m.paused === isPaused && m.turbo === !!rt.turboMode ? m : {compiled, paused: isPaused, turbo: !!rt.turboMode}));
            if (changed) {
                const now = performance.now();
                // 录制中界面半秒刷一次就够了：汇总要扫几十万条记录，刷太勤会把作品拖卡
                if (now - lastTick.current > 500) {
                    lastTick.current = now;
                    setTick(t => t + 1);
                }
                if (session.level > 1 && glowSettings().showHeat && now - lastHeat.current > 1000) {
                    lastHeat.current = now;
                    setHeat(session.heatMap(session.lastFrames(120)));
                }
            }
            timer = window.setTimeout(loop, 250);
        };
        loop();
        return () => {
            alive = false;
            window.clearTimeout(timer);
        };
    }, [rt, flushLogs]);

    useEffect(() => onGlowSettings(() => setTick(t => t + 1)), []);

    /* 运行到哪了：每 100ms 看一眼各线程停在哪块；顺手把积木已经删掉的断点清掉 */
    useEffect(() => {
        let gc = 0;
        const t = window.setInterval(() => {
            if (glowSettings().showRunning) {
                const ids: string[] = [];
                for (const th of rt.threads) {
                    if (th.status === 4 || th.updateMonitor || ids.length >= 40) {
                        continue;
                    }
                    const id = th.peekStack();
                    if (id) {
                        ids.push(id);
                    }
                }
                setRunning(ids, dbg.pausedAt ? dbg.pausedAt.blockId : null);
            } else {
                clearRunning();
            }
            if (++gc % 10 === 0 && dbg.breakpoints.size > 0) {
                for (const id of [...dbg.breakpoints.keys()]) {
                    if (!rt.targets.some((tg: Any) => tg.blocks && tg.blocks.getBlock(id))) {
                        dbg.removeBreakpoint(id);
                        // 正停在这块上的话，块都没了，继续跑
                        if (dbg.pausedAt && dbg.pausedAt.blockId === id) {
                            dbg.resume();
                        }
                    }
                }
            }
        }, 100);
        return () => {
            window.clearInterval(t);
            clearRunning();
        };
    }, [rt, dbg]);
    useEffect(() => onBaseline(() => setTick(t => t + 1)), []);

    /* 快捷键：F8 继续 / 暂停，F9 单步，F10 跳过，Shift+F9 跳出 */
    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            const tag = (e.target as HTMLElement).tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || (e.target as HTMLElement).isContentEditable) {
                return;
            }
            if (e.key === 'F8') {
                e.preventDefault();
                if (dbg.pausedAt) {
                    dbg.resume();
                } else {
                    dbg.pauseAll();
                }
            } else if (e.key === 'F9' && dbg.pausedAt) {
                e.preventDefault();
                dbg.step(e.shiftKey ? 'out' : 'into');
            } else if (e.key === 'F10' && dbg.pausedAt) {
                e.preventDefault();
                dbg.step('over');
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [dbg]);

    /* 关面板：停录制，工作区上的东西收掉（舞台仪表自己管自己） */
    useEffect(() => () => {
        session.setLevel(0);
        window.clearTimeout(recordTimer.current);
        clearHeat();
        setCurrent(null);
    }, []);

    /* ---- 操作 ------------------------------------------------------------ */

    const startRecording = (): void => {
        window.clearTimeout(recordTimer.current);
        session.reset();
        session.setLevel(level);
        setRecording(true);
        setSelectedFrame(null);
    };
    const stopRecording = (): void => {
        window.clearTimeout(recordTimer.current);
        session.setLevel(0);
        setRecording(false);
        lastTick.current = performance.now();
        setTick(t => t + 1);
    };
    const record5s = (): void => {
        startRecording();
        recordTimer.current = window.setTimeout(stopRecording, 5000);
    };
    const changeLevel = (l: 1 | 2): void => {
        setLevel(l);
        if (recording) {
            session.setLevel(l);
        }
        if (l < 2) {
            clearHeat();
        }
    };

    const pauseAll = (): void => dbg.pauseAll();
    const resume = (): void => dbg.resume();
    const step = (kind: 'into' | 'over' | 'out'): void => dbg.step(kind);

    const updateBreakpoint = (blockId: string, patch: Partial<Breakpoint>): void => {
        const opts: Any = {...patch};
        if (patch.condition !== undefined) {
            try {
                opts.conditionFn = compileCondition(patch.condition);
            } catch (e) {
                pushLog({kind: 'error', text: i18nT('条件无效：{message}', {message: (e as Error).message}), frame: rt.probe.frame});
                return;
            }
            if (!opts.conditionFn) {
                opts.conditionFn = null;
            }
        }
        dbg.setBreakpoint(blockId, opts);
    };

    /* ---- 派生数据 -------------------------------------------------------- */

    const range: Range = useMemo(() => session.lastFrames(windowFrames), [tick, windowFrames]); // eslint-disable-line react-hooks/exhaustive-deps
    const frames = useMemo(() => session.framesIn(range), [range]);
    const stats = useMemo(() => {
        if (!frames.length) {
            return null;
        }
        const total = frames.reduce((a, f) => a + f.step, 0);
        const draw = frames.reduce((a, f) => a + f.draw, 0);
        const worst = frames.reduce((m, f) => (f.step > m.step ? f : m), frames[0]);
        const slow = frames.filter(f => f.step > frameBudgetMs()).length;
        const span = frames[frames.length - 1].t0 - frames[0].t0;
        const fps = span > 0 && frames.length > 1 ? ((frames.length - 1) * 1000) / span : 0;
        return {avg: total / frames.length, draw: draw / frames.length, worst, slow, fps, n: frames.length, span};
    }, [frames]);
    // 只算当前页要看的：每样都要扫一遍全部记录
    const findings = useMemo<Finding[]>(() => (frames.length && tab === 'overview' ? diagnose(session, range, frameBudgetMs()) : []), [frames, range, tab]);
    const wantThreads = tab === 'threads' || tab === 'frames';
    const threadRows = useMemo(() => (wantThreads ? session.threadSummaries(range, mergeClones) : []), [range, mergeClones, wantThreads]);
    const blockRows = useMemo(() => (tab === 'blocks' ? session.blockSummaries(range).slice(0, 40) : []), [range, tab]);
    const eventRows = useMemo(() => (tab === 'events' ? session.eventSummaries(range) : []), [range, tab]);
    const baseline = getBaseline();

    const jump = (blockId?: string | null, targetId?: string | null): void => {
        if (blockId) {
            jumpToBlock(blockId, jumpTargetOf(blockId, targetId));
        }
    };
    const exportTrace = (): void => downloadTrace(buildTrace(session, frames.length ? diagnose(session, range, frameBudgetMs()) : []));
    const importTrace = async (): Promise<void> => {
        const t = await pickTraceFile();
        if (!t) {
            return;
        }
        window.clearTimeout(recordTimer.current);
        setRecording(false);
        session.loadTrace(t);
        setWindowFrames(3600);
        setSelectedFrame(null);
        setTab('overview');
        pushLog({kind: 'info', text: i18nT('已载入录制文件：{project}，{length} 帧', {project: t.project, length: t.frames.length}), frame: rt.probe.frame});
        setTick(x => x + 1);
    };
    const markBaseline = (): void => {
        const label = session.loaded ? i18nT('{project} 的文件', {project: session.loaded.project}) : new Date().toLocaleTimeString('zh-CN', {hour: '2-digit', minute: '2-digit'});
        setBaseline(baselineFrom(session, label));
    };

    /* ---- 渲染 ------------------------------------------------------------ */

    const bar = (
        <div className="gdbg-bar">
            <div className="gdbg-group">
                {recording ? (
                    <button className="gdbg-btn is-rec" onClick={stopRecording}><i className="gdbg-dot" />{i18nT('停止')}</button>
                ) : (
                    <>
                        <button className="gdbg-btn is-recbtn" onClick={startRecording} title={i18nT('录制直到点击停止')}><i className="gdbg-dot" />{i18nT('录制')}</button>
                        <button className="gdbg-btn" onClick={record5s} title={i18nT('录制 5 秒后自动停止')}>{i18nT('5 秒')}</button>
                    </>
                )}
                <div className="gdbg-seg" title={i18nT('轻：仅记录线程；完整：记录每个积木，工作区将按耗时描边')}>
                    <button className={level === 1 ? 'is-on' : ''} onClick={() => changeLevel(1)}>{i18nT('轻')}</button>
                    <button className={level === 2 ? 'is-on' : ''} onClick={() => changeLevel(2)}>{i18nT('完整')}</button>
                </div>
            </div>
            <div className="gdbg-group">
                {paused ? (
                    <button className="gdbg-btn is-go" onClick={resume} title={i18nT('继续（F8）')}>{icons.play}<span className="gdbg-lbl">{i18nT('继续')}</span><kbd>F8</kbd></button>
                ) : (
                    <button className="gdbg-btn" onClick={pauseAll} disabled={stepping} title={i18nT('暂停（F8）')}>{icons.pause}<span className="gdbg-lbl">{i18nT('暂停')}</span><kbd>F8</kbd></button>
                )}
                <button className="gdbg-btn" onClick={() => step('into')} disabled={!paused || !paused.blockId} title={i18nT('单步：执行一个积木（F9）')}>{icons.into}<span className="gdbg-lbl">{i18nT('单步')}</span><kbd>F9</kbd></button>
                <button className="gdbg-btn" onClick={() => step('over')} disabled={!paused || !paused.blockId} title={i18nT('跳过：整体跳过过程调用（F10）')}>{icons.over}<span className="gdbg-lbl">{i18nT('跳过')}</span><kbd>F10</kbd></button>
                <button className="gdbg-btn" onClick={() => step('out')} disabled={!paused || !paused.blockId} title={i18nT('跳出：执行完当前过程后暂停（Shift+F9）')}>{icons.out}<span className="gdbg-lbl">{i18nT('跳出')}</span></button>
            </div>
            <div className="gdbg-status">
                {modes.paused && <span className="gdbg-chip is-paused">{stepping ? i18nT('单步中') : i18nT('已暂停')}</span>}
                {recording && <span className="gdbg-chip is-rec">{i18nT('录制中')}</span>}
                <span className="gdbg-chip" title={modes.compiled ? i18nT('编译模式：脚本编译为 JS 后运行') : i18nT('解释模式：逐块执行，断点功能依赖此模式')}>{modes.compiled ? i18nT('编译') : i18nT('解释')}{modes.turbo ? i18nT(' · 加速') : ''}</span>
                {stats && (
                    <span className={`gdbg-chip is-ms${stats.avg > frameBudgetMs() ? ' is-bad' : ' is-good'}`} title={session.level > 0 && !session.loaded ? i18nT('探针自身开销 {p} ms/帧', {p: fmt(session.overheadMs, 2)}) : undefined}>
                        {fmt(stats.avg)} ms<i>{i18nT('/帧')}</i>
                    </span>
                )}
            </div>
        </div>
    );

    const counts: Partial<Record<Tab, number>> = {
        breakpoints: breakpoints.length + dbg.dataBreakpoints.size + dbg.eventBreakpoints.size,
        log: logs.length
    };

    return (
        <div className="gdbg">
            {bar}
            <div className="gdbg-tabs">
                {TABS.map(t => (
                    <button key={t.id} className={`gdbg-tab${tab === t.id ? ' is-on' : ''}`} onClick={() => setTab(t.id)}>
                        {i18nT(t.label)}
                        {counts[t.id] ? <span className="gdbg-count">{counts[t.id]}</span> : null}
                    </button>
                ))}
                <button className="gdbg-tab is-f3" onClick={() => openF3Editor()} title={i18nT('在舞台上打开调试信息并进入编辑模式')}>
                    {i18nT('调试信息')}<kbd>F3</kbd>
                </button>
            </div>
            <div className="gdbg-body" key={tab}>
                {tab === 'overview' && (
                    <Overview
                        stats={stats} findings={findings} recording={recording} hasBlocks={session.blocks.length > 0} level={session.level} onJump={jump}
                        baseline={baseline} loaded={session.loaded} onExport={exportTrace} onImport={importTrace}
                        onBaseline={markBaseline} onClearBaseline={() => setBaseline(null)}
                    />
                )}
                {tab === 'frames' && (
                    <Frames
                        frames={frames} selected={selectedFrame} onSelect={setSelectedFrame}
                        windowFrames={windowFrames} onWindow={setWindowFrames} onJump={jump}
                    />
                )}
                {tab === 'threads' && (
                    <Threads
                        rows={threadRows} frames={frames} mergeClones={mergeClones} onMerge={setMergeClones} onJump={jump}
                        dbg={dbg} paused={!!paused} baseline={baseline} loaded={!!session.loaded}
                    />
                )}
                {tab === 'blocks' && <Blocks rows={blockRows} level={session.level} onJump={jump} baseline={baseline} />}
                {tab === 'watch' && <Watch dbg={dbg} focus={watchFocus} onLog={(text, targetId) => pushLog({kind: 'watch', text, frame: rt.probe.frame, targetId})} />}
                {tab === 'breakpoints' && (
                    <Breakpoints
                        paused={paused} list={breakpoints} dbg={dbg} onJump={jump}
                        onUpdate={updateBreakpoint} followPause={followPause} onFollow={setFollowPause}
                    />
                )}
                {tab === 'events' && <Events rows={eventRows} frameCount={frames.length} />}
                {tab === 'render' && (
                    <Render
                        avgDraw={stats ? stats.draw : null}
                        onJump={id => engine.setEditingTarget(id)}
                    />
                )}
                {tab === 'memory' && (
                    <Memory
                        onWatch={(ownerId, key) => {
                            setWatchFocus({ownerId, key});
                            setTab('watch');
                        }}
                    />
                )}
                {tab === 'engine' && <EngineDebug />}
                {tab === 'log' && <Log rows={logs} onClear={() => setLogs([])} onJump={jump} />}
            </div>
        </div>
    );
};

export default DebugPanel;

/* ====================================================================== */

const icons = {
    play: <svg viewBox="0 0 16 16"><path fill="currentColor" d="M4 2.5v11l9-5.5z" /></svg>,
    pause: <svg viewBox="0 0 16 16"><path fill="currentColor" d="M3.5 2.5h3v11h-3zm6 0h3v11h-3z" /></svg>,
    into: <svg viewBox="0 0 16 16"><path fill="currentColor" d="M8 2v7.2l2.6-2.6 1.4 1.4-5 5-5-5 1.4-1.4L6 9.2V2z" /></svg>,
    over: <svg viewBox="0 0 16 16"><path fill="none" stroke="currentColor" strokeWidth="1.8" d="M2.5 9.5a5.5 5.5 0 0 1 10-3" /><path fill="currentColor" d="M13.5 3v5h-5z" /><circle cx="8" cy="13" r="1.6" fill="currentColor" /></svg>,
    out: <svg viewBox="0 0 16 16"><path fill="currentColor" d="M8 14V6.8l-2.6 2.6L4 8l5-5 5 5-1.4 1.4L10 6.8V14z" /></svg>
};

/* ---- 概览 ------------------------------------------------------------ */

const Overview: React.FC<{
    stats: {avg: number; draw: number; worst: {step: number; frame: number}; slow: number; fps: number; n: number; span: number} | null;
    findings: Finding[];
    recording: boolean;
    hasBlocks: boolean;
    level: number;
    onJump: (blockId?: string | null, targetId?: string | null) => void;
    baseline: Baseline | null;
    loaded: {project: string; createdAt: string} | null;
    onExport: () => void;
    onImport: () => void;
    onBaseline: () => void;
    onClearBaseline: () => void;
}> = ({stats, findings, recording, hasBlocks, level, onJump, baseline, loaded, onExport, onImport, onBaseline, onClearBaseline}) => {
    const actions = (
        <div className="gdbg-actions">
            {stats && <button className="gdbg-btn" onClick={onExport} title={i18nT('保存为 .gtrace，可稍后打开查看或用作对比基线')}>{i18nT('导出')}</button>}
            <button className="gdbg-btn" onClick={onImport} title={i18nT('打开 .gtrace')}>{i18nT('导入')}</button>
            {stats && (baseline ? (
                <button className="gdbg-btn" onClick={onClearBaseline} title={i18nT('现在的基线：{label}', {label: baseline.label})}>{i18nT('清除基线')}</button>
            ) : (
                <button className="gdbg-btn" onClick={onBaseline} title={i18nT('保存此次录制，修改作品后再次录制即可对比性能')}>{i18nT('记为基线')}</button>
            ))}
        </div>
    );
    if (!stats) {
        return (
            <>
                <div className="gdbg-empty">
                    <b>{recording ? i18nT('正在录制…') : i18nT('暂无记录')}</b>
                    {recording ? i18nT('运行作品，数秒后将在此显示结论。') : i18nT('点「录制」，让作品跑几秒，这里会指出卡顿在哪。Shift + 点击积木（或右键）可以设断点。')}
                </div>
                {!recording && actions}
            </>
        );
    }
    const ok = stats.avg <= frameBudgetMs() && stats.slow / stats.n < 0.05;
    return (
        <>
            {loaded && (
                <div className="gdbg-loaded">
                    <span className="gdbg-pill is-cool">{i18nT('文件')}</span>
                    {i18nT('正在查看「')}{loaded.project}」{new Date(loaded.createdAt).toLocaleString('zh-CN')} {i18nT('的录制；点击「录制」返回实时。')}
                </div>
            )}
            <div className="gdbg-summary">
                <span>
                    {i18nT('已录制')} {fmt(stats.span / 1000)} {i18nT('秒 ·')} {stats.n} {i18nT('帧 · 每帧')} {fmt(stats.avg)} ms
                    {stats.avg > frameBudgetMs() ?
                        i18nT('，超过了 {p} ms 的预算（{p2} 帧）', {p: fmt(frameBudgetMs()), p2: frameRate()}) : i18nT('，在预算内')}
                    {baseline && <> {i18nT('· 基线「')}{baseline.label}」</>}
                </span>
            </div>
            <div className="gdbg-kpis">
                <div className={`gdbg-kpi${stats.avg > frameBudgetMs() ? ' is-bad' : ' is-good'}`}>
                    <b>{fmt(stats.avg)}<i>ms</i></b><span>{i18nT('每帧')}</span>
                    {baseline && <em><Delta now={stats.avg} base={baseline.avgStep} /></em>}
                </div>
                <div className={`gdbg-kpi${stats.fps < 24 ? ' is-bad' : ''}`}><b>{fmt(stats.fps, 0)}<i>fps</i></b><span>{i18nT('帧率')}</span></div>
                <div className={`gdbg-kpi${stats.worst.step > frameBudgetMs() * 2 ? ' is-bad' : ''}`}><b>{fmt(stats.worst.step)}<i>ms</i></b><span>{i18nT('最长一帧')}</span></div>
                <div className={`gdbg-kpi${stats.slow / stats.n > 0.2 ? ' is-bad' : ''}`}><b>{Math.round((stats.slow / stats.n) * 100)}<i>%</i></b><span>{i18nT('超预算的帧')}</span></div>
                <div className={`gdbg-kpi${stats.draw > 6 ? ' is-warm' : ''}`}>
                    <b>{fmt(stats.draw)}<i>ms</i></b><span>{i18nT('绘制')}</span>
                    {baseline && <em><Delta now={stats.draw} base={baseline.avgDraw} /></em>}
                </div>
            </div>
            {findings.length === 0 ? (
                <div className="gdbg-findings">
                    <div className="gdbg-finding is-ok">
                        <h4>{ok ? i18nT('运行流畅') : i18nT('没有找到明显的卡顿源')}</h4>
                        <p>{!hasBlocks && level < 2 ? i18nT('切到「完整」档再录，能看到具体是哪块积木。') : ok ? i18nT('每帧均在预算内，循环均会让出。') : i18nT('在「帧」页查找最长的几帧，点击柱条可查看该帧中运行的脚本。')}</p>
                    </div>
                </div>
            ) : (
                <div className="gdbg-findings">
                    {findings.map(f => (
                        <div key={f.id} className={`gdbg-finding is-${f.severity}`}>
                            <h4>
                                <span className="gdbg-tag">{f.share !== undefined ? `${Math.round(f.share * 100)}%` : f.msPerFrame !== undefined ? `${fmt(f.msPerFrame)} ms` : f.tag}</span>
                                {f.title}
                            </h4>
                            <p>{f.advice}</p>
                            {f.blockId && <button className="gdbg-btn gdbg-jump" onClick={() => onJump(f.blockId, f.targetId)}>{i18nT('跳到积木')}</button>}
                        </div>
                    ))}
                </div>
            )}
            {actions}
        </>
    );
};

/* ---- 帧 -------------------------------------------------------------- */

const Frames: React.FC<{
    frames: ReturnType<typeof session.framesIn>;
    selected: number | null;
    onSelect: (f: number | null) => void;
    windowFrames: number;
    onWindow: (n: number) => void;
    onJump: (blockId?: string | null, targetId?: string | null) => void;
}> = ({frames, selected, onSelect, windowFrames, onWindow, onJump}) => {
    const W = 600;
    const H = 96;
    const max = Math.max(frameBudgetMs() * 2, ...frames.map(f => f.step));
    const bw = frames.length ? W / frames.length : 1;
    const sel = selected === null ? null : frames.find(f => f.frame === selected) || null;
    const selThreads = useMemo(() => (sel ? session.threadSummaries({from: sel.frame, to: sel.frame + 1}, false).slice(0, 8) : []), [sel]);
    if (!frames.length) {
        return <div className="gdbg-empty"><b>{i18nT('没有帧')}</b>{i18nT('先录制一段。')}</div>;
    }
    const other = sel ? Math.max(0, sel.step - sel.draw - selThreads.reduce((a, t) => a + t.total, 0)) : 0;
    const budgetY = H - ((frameBudgetMs() / max) * H);
    return (
        <>
            <div className="gdbg-summary">
                <span>{i18nT('最近')}</span>
                <div className="gdbg-seg">
                    {[120, 300, 900, 3600].map(n => (
                        <button key={n} className={windowFrames === n ? 'is-on' : ''} onClick={() => onWindow(n)}>{n === 3600 ? i18nT('全部') : i18nT('{n} 帧', {n})}</button>
                    ))}
                </div>
                <span className="gdbg-sub">{i18nT('点一根柱子看那一帧。')}</span>
            </div>
            <div className="gdbg-frames">
                <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none">
                    <line className="gdbg-budget" x1="0" x2={W} y1={budgetY} y2={budgetY} />
                    {frames.map((f, i) => {
                        const h = Math.max(1, (f.step / max) * H);
                        return (
                            <rect
                                key={f.frame} className={`f ${heatClass(f.step)}${f.frame === selected ? ' sel' : ''}`}
                                x={i * bw} y={H - h} width={Math.max(0.5, bw - 0.5)} height={h}
                                onClick={() => onSelect(f.frame === selected ? null : f.frame)}
                            >
                                <title>{i18nT('第 {frame} 帧：{p} ms（绘制 {p2}），{active} 条线程在跑', {frame: f.frame, p: fmt(f.step), p2: fmt(f.draw), active: f.active})}</title>
                            </rect>
                        );
                    })}
                </svg>
                <span className="gdbg-budget-label" style={{top: Math.max(2, budgetY - 14)}}>{`${fmt(frameBudgetMs())} ms`}</span>
            </div>
            {sel && (
                <div className="gdbg-frame-detail">
                    <h5>{i18nT('第 {frame} 帧 · {p} ms · {active}/{threads} 条线程 · {blocks} 块{p2}{p3}', {frame: sel.frame, p: fmt(sel.step), active: sel.active, threads: sel.threads, blocks: sel.blocks, p2: sel.compiled ? i18nT(' · 编译') : '', p3: sel.turbo ? i18nT(' · 加速') : ''})}</h5>
                    <div className="gdbg-meter"><span>{i18nT('绘制')}</span><i className={heatClass(sel.draw)} style={{transform: `scaleX(${Math.min(1, sel.draw / sel.step || 0)})`}} /><span>{fmt(sel.draw)} ms</span></div>
                    <div className="gdbg-meter"><span>{i18nT('其它')}</span><i className="dim" style={{transform: `scaleX(${Math.min(1, other / sel.step || 0)})`}} /><span>{fmt(other)} ms</span></div>
                    {selThreads.map(t => (
                        <div key={t.key} className="gdbg-meter is-link" onClick={() => onJump(t.topBlockId, t.targetId)} title={session.scriptText(t.topBlockId, t.targetId)}>
                            <span className="gdbg-ellipsis">{t.targetName}</span>
                            <i className={heatClass(t.total)} style={{transform: `scaleX(${Math.min(1, t.total / sel.step || 0)})`}} />
                            <span>{fmt(t.total)} ms</span>
                        </div>
                    ))}
                </div>
            )}
        </>
    );
};

/* ---- 线程 ------------------------------------------------------------ */

/** 泳道数据：所有要画的行一趟扫完，别每条泳道各扫一遍六万条线程记录。 */
const laneData = (rows: ThreadSummary[], frames: ReturnType<typeof session.framesIn>): Map<string, Map<number, number>> => {
    const rowOf = new Map<string, string>();
    const out = new Map<string, Map<number, number>>();
    for (const r of rows) {
        out.set(r.key, new Map());
        for (const id of r.threadIds) {
            rowOf.set(id, r.key);
        }
    }
    if (!frames.length) {
        return out;
    }
    const from = frames[0].frame;
    const to = frames[frames.length - 1].frame;
    for (const t of session.threads) {
        if (t.frame < from || t.frame > to) {
            continue;
        }
        const key = rowOf.get(t.threadId);
        if (key === undefined) {
            continue;
        }
        const per = out.get(key) as Map<number, number>;
        per.set(t.frame, (per.get(t.frame) || 0) + t.self);
    }
    return out;
};

const Lane: React.FC<{row: ThreadSummary; frames: ReturnType<typeof session.framesIn>; per: Map<number, number>}> = ({row, frames, per}) => {
    const ref = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const c = ref.current;
        if (!c) {
            return;
        }
        const w = c.clientWidth || 300;
        c.width = w * devicePixelRatio;
        c.height = 12 * devicePixelRatio;
        const ctx = c.getContext('2d');
        if (!ctx) {
            return;
        }
        ctx.scale(devicePixelRatio, devicePixelRatio);
        const peak = Math.max(0.01, row.peak);
        const bw = w / frames.length;
        const css = getComputedStyle(c);
        const cool = css.getPropertyValue('--gdbg-cool').trim() || '#2d8cff';
        const hot = css.getPropertyValue('--gdbg-hot').trim() || '#ff5b3d';
        frames.forEach((f, i) => {
            const v = per.get(f.frame) || 0;
            if (v <= 0) {
                return;
            }
            const k = v / peak;
            ctx.fillStyle = v > frameBudgetMs() * 0.5 ? hot : cool;
            ctx.globalAlpha = 0.35 + (k * 0.65);
            const h = Math.max(1, k * 12);
            ctx.fillRect(i * bw, 12 - h, Math.max(0.6, bw - 0.4), h);
        });
    }, [row, frames, per]);
    return <canvas ref={ref} />;
};

const Threads: React.FC<{
    rows: ThreadSummary[];
    frames: ReturnType<typeof session.framesIn>;
    mergeClones: boolean;
    onMerge: (v: boolean) => void;
    onJump: (blockId?: string | null, targetId?: string | null) => void;
    dbg: Any;
    paused: boolean;
    baseline: Baseline | null;
    loaded: boolean;
}> = ({rows, frames, mergeClones, onMerge, onJump, dbg, paused, baseline, loaded}) => {
    const [live, setLive] = useState<Any[]>([]);
    const [showLive, setShowLive] = useState(false);
    useEffect(() => {
        const t = window.setInterval(() => setLive(dbg.describeThreads()), 500);
        setLive(dbg.describeThreads());
        return () => window.clearInterval(t);
    }, [dbg]);
    const top = rows.slice(0, 12);
    const lanes = useMemo(() => laneData(top, frames), [top, frames]); // eslint-disable-line react-hooks/exhaustive-deps
    const rt: Any = engine.vm.runtime;
    return (
        <>
            <div className="gdbg-summary">
                <span>
                    {i18nT('现在')} <b>{live.length}</b> {i18nT('条线程，')}<b>{live.filter(t => t.status === 0).length}</b> {i18nT('条正在运行')}{paused ? i18nT('（已暂停）') : ''}
                    {live.length > 0 && <button className="gdbg-link" onClick={() => setShowLive(v => !v)}>{showLive ? i18nT('收起') : i18nT('展开')}</button>}
                </span>
                <label className="gdbg-check" style={{marginLeft: 'auto'}}>
                    <input type="checkbox" checked={mergeClones} onChange={e => onMerge(e.target.checked)} />{i18nT('合并克隆体')}
                </label>
            </div>
            {showLive && live.length > 0 && (
                <div className="gdbg-live">
                    {live.slice(0, 60).map(t => (
                        <div key={t.id} className={`gdbg-live-row${t.paused ? ' is-paused' : ''}`}>
                            <span className="gdbg-ellipsis">{t.targetName || i18nT('舞台')}</span>
                            <span className="gdbg-ellipsis gdbg-sub" title={session.scriptText(t.topBlock, t.targetId)}>{session.scriptText(t.topBlock, t.targetId)}</span>
                            <span className="gdbg-sub">{t.paused ? i18nT('按住') : STATUS_TEXT[t.status] ? i18nT(STATUS_TEXT[t.status]) : t.status}{t.compiled ? i18nT(' · 编译') : ''}</span>
                            <button className="gdbg-icon-btn" title={i18nT('跳到积木')} onClick={() => onJump(t.current || t.topBlock, t.targetId)}>⌖</button>
                            {!paused && !t.compiled && t.status !== 4 && (
                                <button
                                    className="gdbg-icon-btn" title={i18nT('在此线程暂停')}
                                    onClick={() => {
                                        const th = rt.threads.find((x: Any) => x.getId() === t.id);
                                        if (th) {
                                            dbg.pauseThread(th);
                                        }
                                    }}
                                >⏸</button>
                            )}
                        </div>
                    ))}
                    {live.length > 60 && <div className="gdbg-sub">{i18nT('另有 {p} 条未列出。', {p: live.length - 60})}</div>}
                </div>
            )}
            {rows.length === 0 ? (
                <div className="gdbg-empty"><b>{i18nT('录制中没有线程')}</b>{i18nT('作品未运行，或尚未录制。')}</div>
            ) : (
                <>
                    <div style={{overflowX: 'auto'}}>
                        <table className="gdbg-table">
                            <thead><tr><th>{i18nT('角色')}</th><th>{i18nT('脚本')}</th><th className="num">{i18nT('每帧')}</th>{baseline && <th className="num">{i18nT('比基线')}</th>}<th className="num">{i18nT('峰值')}</th><th className="num">{i18nT('块/帧')}</th><th>{i18nT('状态')}</th></tr></thead>
                            <tbody>
                                {rows.map(t => (
                                    <tr key={t.key} className="is-link" onClick={() => onJump(t.topBlockId, t.targetId)} title={loaded ? undefined : i18nT('跳到积木')}>
                                        <td>{t.targetName}{t.clones > 1 && <span className="gdbg-sub">{i18nT('{clones} 个克隆体', {clones: t.clones})}</span>}</td>
                                        <td className="wrap">{session.scriptText(t.topBlockId, t.targetId)}{t.warp && <span className="gdbg-sub">{i18nT('不刷新屏幕')}</span>}{t.compiled && <span className="gdbg-sub">{i18nT('编译')}</span>}</td>
                                        <td className="num"><i className={`gdbg-inline-bar ${heatClass(t.avg)}`} style={{width: Math.min(60, (t.avg / frameBudgetMs()) * 60)}} />{fmt(t.avg)} ms</td>
                                        {baseline && <td className="num"><Delta now={t.avg} base={baseline.threads[t.key]} /></td>}
                                        <td className="num">{fmt(t.peak)} ms</td>
                                        <td className="num">{Math.round(t.stepsAvg)}{t.tight && <span className="gdbg-pill is-tag" style={{marginLeft: 6}}>{i18nT('无等待')}</span>}</td>
                                        <td>{STATUS_TEXT[t.status] ? i18nT(STATUS_TEXT[t.status]) : t.status}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    {frames.length > 1 && (
                        <div className="gdbg-lanes">
                            {top.map(t => (
                                <React.Fragment key={t.key}>
                                    <span className="gdbg-lane-name" title={`${t.targetName} · ${session.scriptText(t.topBlockId, t.targetId)}`}>{t.targetName}</span>
                                    <Lane row={t} frames={frames} per={lanes.get(t.key) || new Map()} />
                                </React.Fragment>
                            ))}
                        </div>
                    )}
                </>
            )}
        </>
    );
};

/* ---- 积木 ------------------------------------------------------------ */

const Blocks: React.FC<{
    rows: ReturnType<typeof session.blockSummaries>;
    level: number;
    onJump: (blockId?: string | null, targetId?: string | null) => void;
    baseline: Baseline | null;
}> = ({rows, level, onJump, baseline}) => {
    if (!rows.length) {
        return (
            <div className="gdbg-empty">
                <b>{level > 0 && level < 2 ? i18nT('轻档不记积木') : i18nT('没有积木记录')}</b>
                {level >= 2
                    ? i18nT('运行作品并录制一段后，最费时的积木会列在这里，工作区里也会按耗时发光。')
                    : i18nT('切到「完整」档录一段，最费时的积木会列在这里，工作区里也会按耗时发光。')}
            </div>
        );
    }
    return (
        <div style={{overflowX: 'auto'}}>
            <table className="gdbg-table">
                <thead><tr><th>{i18nT('角色')}</th><th>{i18nT('积木')}</th><th className="num">{i18nT('每帧')}</th>{baseline && <th className="num">{i18nT('比基线')}</th>}<th className="num">{i18nT('次数')}</th><th className="num">{i18nT('占比')}</th></tr></thead>
                <tbody>
                    {rows.map(b => (
                        <tr key={b.blockId} className="is-link" onClick={() => onJump(b.blockId, b.targetId)} title={i18nT('跳到积木')}>
                            <td>{session.targetName(b.targetId)}</td>
                            <td className="wrap">{session.blockText(b.blockId, b.targetId)}<span className="gdbg-sub">{b.opcode}</span></td>
                            <td className="num">{fmt(b.avg, 2)} ms</td>
                            {baseline && <td className="num"><Delta now={b.avg} base={baseline.blocks[b.blockId]} /></td>}
                            <td className="num">{b.hits.toLocaleString()}</td>
                            <td className="num"><i className={`gdbg-inline-bar ${b.share > 0.4 ? 'hot' : ''}`} style={{width: Math.round(b.share * 60)}} />{Math.round(b.share * 100)}%</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
};

/* ---- 断点 / 暂停现场 ------------------------------------------------- */

const Variables: React.FC<{targetId: string | null; frame: number}> = ({targetId, frame}) => {
    const rt: Any = engine.vm.runtime;
    const target = targetId ? rt.getTargetById(targetId) : null;
    const stage = rt.getTargetForStage();
    const prev = useRef(new Map<string, string>());
    const [, force] = useState(0);
    const rows: {id: string; name: string; value: string; changed: boolean; owner: Any; list: boolean; long: boolean; length: number}[] = [];
    for (const owner of [target, target === stage ? null : stage]) {
        if (!owner) {
            continue;
        }
        for (const id in owner.variables) {
            if (!Object.prototype.hasOwnProperty.call(owner.variables, id)) {
                continue;
            }
            const v = owner.variables[id];
            if (v.type === 'broadcast_msg') {
                continue;
            }
            const list = Array.isArray(v.value);
            const pv = list ? null : previewOf(v.value);
            const text = list
                ? i18nT('[{length} 项] {p}{p2}', {length: v.value.length, p: v.value.slice(0, 5).map((x: Any) => previewOf(x).text.slice(0, 24)).join(', '), p2: v.value.length > 5 ? '…' : ''})
                : (pv as {text: string}).text;
            const long = pv ? pv.long : false;
            const length = pv ? pv.length : 0;
            const key = `${owner.id}:${id}`;
            const changed = prev.current.has(key) && prev.current.get(key) !== text;
            prev.current.set(key, text);
            rows.push({id, name: owner === stage && target !== stage ? i18nT('{name}（全局）', {name: v.name}) : v.name, value: text, changed, owner, list, long, length});
        }
    }
    void frame;
    if (!rows.length) {
        return <p className="gdbg-sub">{i18nT('这个角色没有变量。')}</p>;
    }
    return (
        <dl className="gdbg-vars">
            {rows.map(r => (
                <React.Fragment key={`${r.owner.id}:${r.id}`}>
                    <dt title={r.list ? i18nT('列表') : i18nT('变量')}>{r.name}</dt>
                    <dd className={r.changed ? 'is-changed' : ''} title={r.value.length > 300 ? undefined : r.value}>
                        {r.list ? r.value : r.long ? (
                            <span className="gdbg-long" title={i18nT('内容过长（{p}），无法在此处编辑', {p: fmtChars(r.length)})}>{r.value}<i>{fmtChars(r.length)}</i></span>
                        ) : (
                            <input
                                defaultValue={r.value}
                                onBlur={e => {
                                    const raw = e.target.value;
                                    const num = Number(raw);
                                    r.owner.variables[r.id].value = raw !== '' && !Number.isNaN(num) ? num : raw;
                                    r.owner.variables[r.id]._monitorUpToDate = false;
                                    force(x => x + 1);
                                }}
                                onKeyDown={e => {
                                    if (e.key === 'Enter') {
                                        (e.target as HTMLInputElement).blur();
                                    }
                                }}
                            />
                        )}
                    </dd>
                </React.Fragment>
            ))}
        </dl>
    );
};

const Breakpoints: React.FC<{
    paused: PausedAt | null;
    list: Breakpoint[];
    dbg: Any;
    onJump: (blockId?: string | null, targetId?: string | null) => void;
    onUpdate: (blockId: string, patch: Partial<Breakpoint>) => void;
    followPause: boolean;
    onFollow: (v: boolean) => void;
}> = ({paused, list, dbg, onJump, onUpdate, followPause, onFollow}) => {
    const rt: Any = engine.vm.runtime;
    const [dataVar, setDataVar] = useState('');
    const [eventName, setEventName] = useState('');
    const [, force] = useState(0);
    const editing: Any = engine.vm.editingTarget;
    const stage = rt.getTargetForStage();
    const varOptions: {id: string; name: string; owner: Any}[] = [];
    for (const owner of [editing, editing === stage ? null : stage]) {
        if (!owner) {
            continue;
        }
        for (const id in owner.variables) {
            if (Object.prototype.hasOwnProperty.call(owner.variables, id) && owner.variables[id].type !== 'broadcast_msg' && !Array.isArray(owner.variables[id].value)) {
                varOptions.push({id, name: owner === stage && editing !== stage ? i18nT('{name}（全局）', {name: owner.variables[id].name}) : owner.variables[id].name, owner});
            }
        }
    }
    const dataBps: [string, Any][] = [...dbg.dataBreakpoints.entries()];
    const eventBps: string[] = [...dbg.eventBreakpoints];
    const any = list.length > 0 || dataBps.length > 0 || eventBps.length > 0;
    return (
        <>
            {paused && (
                <div className="gdbg-paused">
                    <h5>
                        <span className="gdbg-chip is-paused">{i18nT('已暂停')}</span>
                        {REASON_TEXT[paused.reason] ? i18nT(REASON_TEXT[paused.reason]) : paused.reason}
                        {paused.hits ? i18nT('（第 {hits} 次）', {hits: paused.hits}) : ''} · {session.targetName(paused.targetId) || i18nT('舞台')}
                        {paused.reason === 'data' && ` · ${paused.variableName}：${String(paused.prev)} → ${String(paused.next)}`}
                        {paused.reason === 'event' && ` · ${eventText(paused.event)}`}
                    </h5>
                    <div>
                        <h6>{i18nT('调用栈')}</h6>
                        {paused.stack.length === 0 ? <p className="gdbg-sub">{i18nT('没有正在执行的积木。')}</p> : (
                            <div className="gdbg-stack">
                                {[...paused.stack].reverse().map((s, i) => (
                                    <button key={`${s.blockId}-${i}`} className={i === 0 ? 'is-top' : ''} onClick={() => onJump(s.blockId, paused.targetId)}>
                                        {s.proccode ? i18nT('调用 {proccode}', {proccode: s.proccode}) : session.blockText(s.blockId, paused.targetId)}
                                        {i === 0 && <span className="gdbg-sub">{i18nT('停在此处')}</span>}
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                    <div>
                        <h6>{i18nT('变量 · 可直接编辑')}</h6>
                        <Variables targetId={paused.targetId} frame={paused.frame} />
                    </div>
                </div>
            )}
            <div className="gdbg-summary">
                <span className="gdbg-sub">{i18nT('按住 Shift 点击积木，或右键选择「设断点」。条件中可使用 {变量名}，例如 {分数} > 100。F8 继续，F9 单步，F10 跳过。')}</span>
                <label className="gdbg-check" style={{marginLeft: 'auto'}}>
                    <input type="checkbox" checked={followPause} onChange={e => onFollow(e.target.checked)} />{i18nT('暂停时跳到积木')}
                </label>
            </div>
            {!any ? (
                <div className="gdbg-empty"><b>{i18nT('暂无断点')}</b>{i18nT('按住 Shift 点击积木，或右键选择「设断点」。')}</div>
            ) : (
                <div className="gdbg-bplist">
                    {list.map(bp => (
                        <div key={bp.blockId} className={`gdbg-bp${bp.enabled ? '' : ' is-off'}${bp.log ? ' is-log' : ''}`}>
                            <i className="gdbg-bp-dot" />
                            <div className="gdbg-bp-title">
                                {session.blockText(bp.blockId)}
                                {bp.hits > 0 && <span className="gdbg-sub" style={{display: 'inline', marginLeft: 6}}>{i18nT('命中 {hits} 次', {hits: bp.hits})}</span>}
                            </div>
                            <div className="gdbg-bp-actions">
                                <button className="gdbg-icon-btn" title={i18nT('跳到积木')} onClick={() => onJump(bp.blockId)}>⌖</button>
                                <button className="gdbg-icon-btn" title={bp.enabled ? i18nT('停用') : i18nT('启用')} onClick={() => onUpdate(bp.blockId, {enabled: !bp.enabled})}>{bp.enabled ? '◉' : '○'}</button>
                                <button className="gdbg-icon-btn" title={i18nT('删除')} onClick={() => dbg.removeBreakpoint(bp.blockId)}>✕</button>
                            </div>
                            <div className="gdbg-bp-meta">
                                <label>{i18nT('条件')} <input className="gdbg-code" defaultValue={bp.condition} placeholder={i18nT('{分数} > 100')} onBlur={e => e.target.value !== bp.condition && onUpdate(bp.blockId, {condition: e.target.value})} /></label>
                                <label>{i18nT('每')} <input type="number" min={0} style={{width: 50}} defaultValue={bp.hitCount || ''} placeholder="1" onBlur={e => onUpdate(bp.blockId, {hitCount: Number(e.target.value) || 0})} /> {i18nT('次暂停')}</label>
                                <label>{i18nT('日志')} <input className="is-wide" defaultValue={bp.log} placeholder={i18nT('填写后仅输出日志而不暂停：x={x}')} onBlur={e => e.target.value !== bp.log && onUpdate(bp.blockId, {log: e.target.value})} /></label>
                            </div>
                        </div>
                    ))}
                    {dataBps.map(([id, entry]) => (
                        <div key={`data:${id}`} className="gdbg-bp is-data">
                            <i className="gdbg-bp-dot" />
                            <div className="gdbg-bp-title">{i18nT('变量「{name}」被修改时暂停', {name: entry.variable.name})}</div>
                            <div className="gdbg-bp-actions">
                                <button className="gdbg-icon-btn" title={i18nT('删除')} onClick={() => { dbg.removeDataBreakpoint(id); force(x => x + 1); }}>✕</button>
                            </div>
                            <div className="gdbg-bp-meta">{session.targetName(entry.target.id) || i18nT('舞台')}</div>
                        </div>
                    ))}
                    {eventBps.map(key => (
                        <div key={`event:${key}`} className="gdbg-bp is-event">
                            <i className="gdbg-bp-dot" />
                            <div className="gdbg-bp-title">{key === 'clone' ? i18nT('克隆时暂停') : i18nT('{p}时暂停', {p: eventText(key)})}</div>
                            <div className="gdbg-bp-actions">
                                <button className="gdbg-icon-btn" title={i18nT('删除')} onClick={() => { dbg.setEventBreakpoint(key, false); force(x => x + 1); }}>✕</button>
                            </div>
                            <div className="gdbg-bp-meta">{i18nT('发出的那一刻停在发出它的积木上')}</div>
                        </div>
                    ))}
                </div>
            )}
            <div className="gdbg-settings">
                <label>{i18nT('变量被修改时暂停')}
                    <select className="gdbg-select" value={dataVar} onChange={e => setDataVar(e.target.value)}>
                        <option value="">{i18nT('选择变量')}</option>
                        {varOptions.map(v => <option key={`${v.owner.id}:${v.id}`} value={`${v.owner.id}:${v.id}`}>{v.name}</option>)}
                    </select>
                </label>
                <button
                    className="gdbg-btn" disabled={!dataVar}
                    onClick={() => {
                        const [ownerId, id] = dataVar.split(':');
                        dbg.setDataBreakpoint(rt.getTargetById(ownerId), id);
                        setDataVar('');
                        force(x => x + 1);
                    }}
                >{i18nT('加')}</button>
                <label>{i18nT('广播时暂停')} <input className="gdbg-input" placeholder={i18nT('广播名')} value={eventName} onChange={e => setEventName(e.target.value)} /></label>
                <button
                    className="gdbg-btn" disabled={!eventName.trim()}
                    onClick={() => {
                        dbg.setEventBreakpoint(`broadcast:${eventName.trim().toUpperCase()}`, true);
                        setEventName('');
                        force(x => x + 1);
                    }}
                >{i18nT('加')}</button>
                <label className="gdbg-check"><input type="checkbox" checked={eventBps.includes('clone')} onChange={e => { dbg.setEventBreakpoint('clone', e.target.checked); force(x => x + 1); }} />{i18nT('克隆时暂停')}</label>
                {any && (
                    <button className="gdbg-btn" style={{marginLeft: 'auto'}} onClick={() => { dbg.clearBreakpoints(); force(x => x + 1); }}>{i18nT('全部清除')}</button>
                )}
            </div>
        </>
    );
};

/* ---- 事件 ------------------------------------------------------------ */

const Events: React.FC<{rows: ReturnType<typeof session.eventSummaries>; frameCount: number}> = ({rows, frameCount}) => {
    const KIND: Record<string, string> = {broadcast: i18nT('广播'), hat: i18nT('帽子'), clone: i18nT('克隆')};
    if (!rows.length) {
        return <div className="gdbg-empty"><b>{i18nT('没有事件')}</b>{i18nT('录制期间的广播、克隆和按键启动将记录在此。')}</div>;
    }
    return (
        <div style={{overflowX: 'auto'}}>
            <table className="gdbg-table">
                <thead><tr><th>{i18nT('种类')}</th><th>{i18nT('名字')}</th><th className="num">{i18nT('次数')}</th><th className="num">{i18nT('每帧')}</th><th className="num">{i18nT('启动的脚本')}</th><th>{i18nT('来源')}</th></tr></thead>
                <tbody>
                    {rows.map(e => {
                        const src = [...e.sources.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
                        return (
                            <tr key={`${e.kind}:${e.name}`}>
                                <td>{KIND[e.kind] || e.kind}</td>
                                <td>{e.kind === 'broadcast' ? session.broadcastName(e.name) : e.kind === 'hat' ? opcodeText(e.name) : e.name}</td>
                                <td className="num">{e.count.toLocaleString()}</td>
                                <td className="num">{fmt(e.count / Math.max(1, frameCount), 2)}</td>
                                <td className="num">{e.started.toLocaleString()}{e.count > 0 && <span className="gdbg-sub">{i18nT('每次 {p}', {p: fmt(e.started / e.count, 1)})}</span>}</td>
                                <td className="wrap">{src.map(([id, n]) => `${session.targetName(id) || i18nT('舞台')}×${n.toLocaleString()}`).join('，')}</td>
                            </tr>
                        );
                    })}
                </tbody>
            </table>
        </div>
    );
};

/* ---- 日志 ------------------------------------------------------------ */

/* 「全部」加七种，名字和顺序都跟着 LOG_KIND_TEXT 走 —— 不再手抄一份。 */
const LOG_FILTERS: {key: LogKind | 'all'; label: string}[] = [
    {key: 'all', label: tm('全部')},
    ...(Object.keys(LOG_KIND_TEXT) as LogKind[]).map(key => ({key, label: LOG_KIND_TEXT[key]}))
];

const fmtT = (ms: number): string => (ms >= 60000 ? `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}` : `${(ms / 1000).toFixed(1)}s`);

const Log: React.FC<{rows: LogRow[]; onClear: () => void; onJump: (blockId?: string | null, targetId?: string | null) => void}> = ({rows, onClear, onJump}) => {
    const end = useRef<HTMLDivElement>(null);
    const [filter, setFilter] = useState<LogKind | 'all'>('all');
    const [query, setQuery] = useState('');
    const [follow, setFollow] = useState(true);
    const [copied, setCopied] = useState(false);
    const q = query.trim().toLowerCase();
    const shown = rows.filter(r => (filter === 'all' || r.kind === filter) && (!q || r.text.toLowerCase().includes(q)));
    const visible = shown.slice(-400);
    const programmatic = useRef(false);
    useEffect(() => {
        if (!follow) {
            return;
        }
        const body = end.current?.closest('.gdbg-body');
        if (body) {
            programmatic.current = true;
            body.scrollTop = body.scrollHeight;
            window.setTimeout(() => {
                programmatic.current = false;
            }, 0);
        }
    }, [rows.length, follow, filter, q]);
    /* 用户往上翻就停掉跟随，翻回底部再自动接上 —— 新日志一来就强制拉到底是没法看的 */
    useEffect(() => {
        const body = end.current?.closest('.gdbg-body');
        if (!body) {
            return undefined;
        }
        const onScroll = (): void => {
            if (programmatic.current) {
                return;
            }
            const atBottom = body.scrollTop + body.clientHeight >= body.scrollHeight - 24;
            setFollow(prevFollow => (prevFollow === atBottom ? prevFollow : atBottom));
        };
        body.addEventListener('scroll', onScroll, {passive: true});
        return () => body.removeEventListener('scroll', onScroll);
    }, []);
    const counts: Partial<Record<LogKind, number>> = {};
    for (const r of rows) {
        counts[r.kind] = (counts[r.kind] || 0) + 1;
    }
    const copy = (): void => {
        const text = shown.map(r => `[${fmtT(r.t)} #${r.frame}] ${i18nT(LOG_KIND_TEXT[r.kind])}: ${r.text}${r.count > 1 ? ` ×${r.count}` : ''}`).join('\n');
        void navigator.clipboard.writeText(text).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1200);
        });
    };
    return (
        <div className="gdbg-log">
            <div className="gdbg-logbar">
                <div className="gdbg-seg gdbg-logfilters">
                    {LOG_FILTERS.map(f => (
                        <button key={f.key} className={filter === f.key ? 'is-on' : ''} onClick={() => setFilter(f.key)}>
                            {i18nT(f.label)}{f.key !== 'all' && counts[f.key] ? <em>{counts[f.key]}</em> : null}
                        </button>
                    ))}
                </div>
                <input className="gdbg-search" placeholder={i18nT('搜索日志')} value={query} onChange={e => setQuery(e.target.value)} />
                <label className="gdbg-check" title={i18nT('有新日志时滚动到底部')}><input type="checkbox" checked={follow} onChange={e => setFollow(e.target.checked)} />{i18nT('跟随')}</label>
                <button className="gdbg-btn" onClick={copy} disabled={!shown.length}>{copied ? i18nT('已复制') : i18nT('复制')}</button>
                <button className="gdbg-btn" onClick={onClear} disabled={!rows.length}>{i18nT('清空')}</button>
            </div>
            {!rows.length ? (
                <div className="gdbg-empty"><b>{i18nT('没有日志')}</b>{i18nT('绿旗、停止、说话、克隆、断点日志点、暂停、变量变化和错误均记录在此。监视页中每个变量右侧有「记录变化」。')}</div>
            ) : !visible.length ? (
                <div className="gdbg-empty"><b>{i18nT('没有匹配的')}</b>{i18nT('请更换筛选条件或关键词。')}</div>
            ) : visible.map(r => (
                <div key={r.seq} className={`gdbg-log-row is-${r.kind}`}>
                    <span className="gdbg-log-t" title={i18nT('第 {frame} 帧', {frame: r.frame})}>{fmtT(r.t)}</span>
                    <span className={`gdbg-log-k is-${r.kind}`}>{i18nT(LOG_KIND_TEXT[r.kind])}</span>
                    <span className="gdbg-log-text">
                        {r.text}
                        {r.count > 1 && !r.key && <em className="gdbg-log-n">×{r.count}</em>}
                        {r.blockId && <> <button onClick={() => onJump(r.blockId, r.targetId)}>{i18nT('跳到积木')}</button></>}
                    </span>
                </div>
            ))}
            <div ref={end} />
        </div>
    );
};

