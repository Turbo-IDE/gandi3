import React, {Suspense, useCallback, useEffect, useRef, useState} from 'react';
import {forEachWorkspace} from '@/blocks/dragBridge';
import {spotlight} from '@/search/jump';
import {visibleView} from '@/blocks/visibleArea';
import {t} from '@/i18n';
import {setSetting, useSettings} from '@/settings';
import {useDock} from '@/dock/DockContext';
import {targetById} from '@/vm/engine';
import {asCtrl, comboOf, idsForCombo} from '@/ui/keymap';
import {flushCodeDoc, pendingCodeDocs, useCodeStateRevision} from './editorState';
import type {PageDoc} from './pageDoc';
import type {CodeViewHandle} from './CodeView';
import {setViewMode, useCodeModeEnabled, useViewMode, type WorkspaceView} from './viewMode';
import './codemode.css';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

// 编辑器只在第一次切过去时加载；打印 worker 可在启用后的控件意图上单独预热。
const CodeView = React.lazy(() => import('./CodeView'));

/** 窗口窄过这个数就不出切换控件（已经在代码里的照样留着，不然切不回来） */
const SWITCH_MIN_WIDTH = 520;

/** 这块面板里的那个积木工作区 */
const workspaceIn = (el: HTMLElement | null): Any => {
    let found: Any = null;
    if (el) {
        forEachWorkspace((ws, targetId) => {
            const div: Element | null = targetId !== null ? ws.getInjectionDiv?.() ?? null : null;
            if (div && el.contains(div)) {
                found = ws;
            }
        });
    }
    return found;
};

/**
 * 积木视口正中附近的那段脚本（顶层积木 id）。
 *
 * 量得出脚本大小时按「离视口中心最近的那个矩形」挑；量不出来（脚本还没画出来）就按顶层积木的位置：
 * 起点在中心左上方、离中心最近的那一段。
 */
const scriptNearCentre = (ws: Any): string | null => {
    const view = visibleView(ws);
    if (!view) {
        return null;
    }
    const scale = ws.scale || 1;
    const cx = (view.left + (view.width / 2)) / scale;
    const cy = (view.top + (view.height / 2)) / scale;
    let best: string | null = null;
    let bestDistance = Infinity;
    for (const block of ws.getTopBlocks?.(false) ?? []) {
        if (block.isShadow?.() || block.isInsertionMarker?.()) {
            continue;
        }
        const xy = block.getRelativeToSurfaceXY?.();
        if (!xy) {
            continue;
        }
        let width = Number(block.width) || 0;
        let height = Number(block.height) || 0;
        try {
            const size = block.getHeightWidth?.();
            width = size?.width || width;
            height = size?.height || height;
        } catch {
            // 量不了整串就用头一块的大小
        }
        const dx = Math.max(xy.x - cx, 0, cx - (xy.x + width));
        const dy = Math.max(xy.y - cy, 0, cy - (xy.y + height));
        const distance = Math.hypot(dx, dy);
        if (distance < bestDistance) {
            bestDistance = distance;
            best = block.id;
        }
    }
    return best;
};

const BlocksIcon: React.FC = () => (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
            d="M2.5 3.5h3l1 1h2l1-1h4v4h-11v-4ZM2.5 9h3l1 1h2l1-1h2v3.5h-2l-1 1h-2l-1-1h-3V9Z"
            stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round"
        />
    </svg>
);

const CodeIcon: React.FC = () => (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
        <path
            d="M5.6 4.4 2.2 8l3.4 3.6M10.4 4.4 13.8 8l-3.4 3.6"
            stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"
        />
    </svg>
);

/**
 * 工作区窗口的「积木 | 代码」：右上角的切换控件，和切到代码时盖在积木上的代码视图。
 *
 * 积木视图不卸载（`WorkspaceHost` 把它藏起来），所以切回去是原样。实验功能关着时这里什么都不画。
 */
const CodeModeHost: React.FC<{
    /** 这个工作区窗口的面板 id：模式按它记 */
    panelId: string;
    targetId: string | null;
    /** 现在看的那一页积木 */
    pageId: string;
    /** 这个窗口正看着文件预览：代码视图和切换控件都让开 */
    covered: boolean;
    /** 整个工作区外壳（量宽度、找积木栏） */
    host: React.RefObject<HTMLDivElement>;
    /** 积木视图那一层（找这块面板里的工作区） */
    blocks: React.RefObject<HTMLDivElement>;
}> = ({panelId, targetId, pageId, covered, host, blocks}) => {
    const enabled = useCodeModeEnabled();
    const mode = useViewMode(panelId);
    const settings = useSettings();
    const dock = useDock();
    useCodeStateRevision();
    // Keep the editor/model/undo alive when going back to blocks, opening a file, or disabling the feature.
    const opened = useRef(false);
    if (enabled && mode === 'code' && !covered) opened.current = true;
    const pending = pendingCodeDocs();
    const localPending = pending.find(doc => doc.targetId === targetId && doc.pageId === pageId);
    const notice = localPending ?? pending[0];
    const view = useRef<CodeViewHandle>(null);
    const reveal = useRef<string | null>(null);
    const revealFrame = useRef(0);
    useEffect(() => () => {
        cancelAnimationFrame(revealFrame.current);
        revealFrame.current = 0;
    }, [targetId, pageId, covered, enabled, blocks]);
    const [narrow, setNarrow] = useState(false);
    /** 内置积木栏靠右时盖住的宽度：切换控件让到它左边 */
    const [toolboxRight, setToolboxRight] = useState(0);

    useEffect(() => {
        const el = host.current;
        if (!enabled || !el) {
            return undefined;
        }
        const measure = (): void => {
            setNarrow(el.clientWidth < SWITCH_MIN_WIDTH);
            const toolbox = el.querySelector<HTMLElement>('.blocks-toolbox.is-right');
            setToolboxRight(toolbox ? Math.round(toolbox.getBoundingClientRect().width) : 0);
        };
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        const toolbox = el.querySelector<HTMLElement>('.blocks-toolbox');
        if (toolbox) {
            observer.observe(toolbox);
        }
        measure();
        return () => observer.disconnect();
    }, [enabled, host, targetId, settings.toolboxMode, settings.toolboxSide]);

    const choose = useCallback((next: WorkspaceView) => {
        if (next === mode) {
            return;
        }
        cancelAnimationFrame(revealFrame.current);
        revealFrame.current = 0;
        const ws = workspaceIn(blocks.current);
        if (next === 'code') {
            reveal.current = ws ? scriptNearCentre(ws) : null;
            // 选中的积木留在看不见的工作区里，按 Delete 会把它删掉：先放开
            const Blockly = (window as Any).Blockly;
            if (ws && Blockly?.selected?.workspace === ws) {
                Blockly.selected.unselect?.();
            }
            setViewMode(panelId, 'code');
            return;
        }
        view.current?.flush();
        // 在代码里挪过光标 / 滚过：回到积木时把那段脚本带到眼前；没动过就原样回去，视口不变
        const top = view.current?.moved() ? view.current.currentTop() : null;
        setViewMode(panelId, 'blocks');
        if (top && ws) {
            revealFrame.current = requestAnimationFrame(() => {
                revealFrame.current = 0;
                if (workspaceIn(blocks.current) !== ws || !ws.getInjectionDiv?.()?.isConnected) return;
                const block = ws.getBlockById?.(top);
                if (block) {
                    spotlight(ws, block.id);
                }
            });
        }
    }, [mode, panelId, blocks]);

    useEffect(() => {
        const onKey = (event: KeyboardEvent): void => {
            const el = host.current;
            if (!enabled || covered || !targetId || (narrow && mode !== 'code') || event.repeat ||
                event.isComposing || event.defaultPrevented || !el ||
                !(event.target instanceof Node) || !el.contains(event.target)) return;
            if (event.target instanceof Element && event.target.closest('[role="dialog"], input:not(.inputarea), [contenteditable="true"]')) return;
            const combo = comboOf(event);
            const exact = idsForCombo(combo);
            const ids = exact.length ? exact : idsForCombo(asCtrl(combo));
            if (!ids.includes('blocks.toggleCodeMode')) return;
            event.preventDefault();
            event.stopPropagation();
            choose(mode === 'code' ? 'blocks' : 'code');
        };
        window.addEventListener('keydown', onKey, true);
        return () => window.removeEventListener('keydown', onKey, true);
    }, [enabled, covered, targetId, narrow, mode, choose, host]);

    const returnToCode = (doc: PageDoc): void => {
        setSetting('experimentalCodeMode', true);
        if (doc.targetId === targetId && doc.pageId === pageId) {
            choose('code');
        } else {
            // A pinned page can be reopened without changing another window's current target.
            const id = `blocks#${doc.pageId}@${doc.targetId}`;
            setViewMode(id, 'code');
            dock.open(id);
        }
    };
    const showCode = enabled && mode === 'code' && !covered;
    const showSwitch = enabled && !!targetId && !covered && (mode === 'code' || !narrow);
    const printIntent = useRef({live: false, eligible: false, pointer: false, focus: false, requested: false});
    printIntent.current.eligible = showSwitch && mode === 'blocks';
    if (!printIntent.current.eligible) {
        printIntent.current.pointer = false;
        printIntent.current.focus = false;
    }
    useEffect(() => {
        const intent = printIntent.current;
        intent.live = true;
        return () => {intent.live = false; intent.pointer = false; intent.focus = false;};
    }, []);
    const warmPrintOnIntent = useCallback(() => {
        const intent = printIntent.current;
        if (!intent.live || !intent.eligible || intent.requested) return;
        intent.requested = true;
        // Only the small worker bridge: do not load Monaco or send any VM data on hover.
        void import('./printWorker').then(({warmPrintWorker}) => {
            if (intent.live && intent.eligible && (intent.pointer || intent.focus)) warmPrintWorker();
        }).catch(() => { /* Optional anticipation must never affect the UI. */ });
        // No release on host teardown: other views may own the reusable worker/pending jobs.
    }, []);
    // 积木视图里右上角可能有小地图（设置里选的）：控件排到它下面。代码视图里没有这些，贴着角放
    const minimapAbove = mode === 'blocks' && settings.minimap && settings.minimapCorner === 'top-right';
    const style: React.CSSProperties = mode === 'blocks' ? {
        right: 18 + toolboxRight,
        ...(minimapAbove ? {top: 20 + settings.minimapSize + 10} : {})
    } : {};
    return (
        <>
            {opened.current && targetId ? (
                <div className="ws-code" hidden={!showCode} aria-hidden={!showCode}>
                    <Suspense fallback={<div className="cm-loading">{t('正在加载编辑器…')}</div>}>
                        {/* 不加 key：换角色 / 换页是换文档，编辑器留着 */}
                        <CodeView ref={view} panelId={panelId} active={showCode} targetId={targetId} pageId={pageId} revealTop={reveal.current} />
                    </Suspense>
                </div>
            ) : null}
            {!covered && notice && (!showCode || notice !== localPending) ? (
                <div className="cm-unapplied" role="status">
                    <span title={notice.pageId}>
                        {targetById(notice.targetId)?.getName?.() ?? notice.targetId}: {t('代码有 {n} 段未应用，积木保留上次版本', {n: notice.unappliedCount})}
                    </span>
                    <button type="button" onClick={() => returnToCode(notice)}>{t('返回修改')}</button>
                    <button type="button" onClick={() => {
                        // Hidden docs may lag behind blocks; discard to the latest blocks, not an old baseline.
                        if (notice.stale) notice.refresh();
                        notice.discard();
                        flushCodeDoc(notice);
                    }}>{t('丢弃修改')}</button>
                </div>
            ) : null}
            {showSwitch ? (
                <div className={`ws-switch is-${mode}`} role="tablist" aria-label={t('工作区视图')} style={style}>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'blocks'}
                        className={`ws-switch-item${mode === 'blocks' ? ' is-on' : ''}`}
                        onClick={() => choose('blocks')}
                    >
                        <BlocksIcon />
                        {t('积木', {_: '视图'})}
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={mode === 'code'}
                        className={`ws-switch-item${mode === 'code' ? ' is-on' : ''}`}
                        onPointerEnter={() => {printIntent.current.pointer = true; warmPrintOnIntent();}}
                        onPointerLeave={() => {printIntent.current.pointer = false;}}
                        onFocus={() => {printIntent.current.focus = true; warmPrintOnIntent();}}
                        onBlur={() => {printIntent.current.focus = false;}}
                        onClick={() => choose('code')}
                    >
                        <CodeIcon />
                        {t('代码', {_: '视图'})}
                        {localPending ? <span className="cm-pending-dot" role="status"
                            aria-label={t('代码有 {n} 段未应用，积木保留上次版本', {n: localPending.unappliedCount})}
                            title={t('代码有 {n} 段未应用，积木保留上次版本', {n: localPending.unappliedCount})} /> : null}
                    </button>
                </div>
            ) : null}
        </>
    );
};

export default CodeModeHost;
