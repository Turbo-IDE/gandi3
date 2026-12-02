/**
 * 代码视图只投影 runtime.debugger / 线程现场，不开探针录制、不建第二张断点表。
 * 和 debug/glow 相同：运行位置是线程两帧之间 peekStack 的那块，不宣称每块都采样到。
 */
import type {editor as MonacoEditor} from 'monaco-editor';
import {engine} from '@/vm/engine';
import {glowSettings, onGlowSettings, acquireBreakpointMode, syncBreakpointMode} from '@/debug/glow';
import {t, onLocaleChanged} from '@/i18n';
import {toast} from '@/ui/toast';
import type {PageDoc} from './pageDoc';
import {breakpointAtLine, codeEditorVisible, codePageOfBlock, originalCodeTargetId, syncedCodeLocations,
    type MappedBlock} from './navigation';
import './debug.css';

// VM 和 Monaco 枚举只在边界处用值，避免搜索导航模块把整个 Monaco 打进首屏。
const GUTTER_GLYPH_MARGIN = 2;
const GUTTER_LINE_NUMBERS = 3;
const SAMPLE_MS = 100;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** Lead 在 CodeView 的 doc effect 中挂载；换 model 前 dispose。返回幂等的清理函数。 */
export const attachCodeDebug = (editor: MonacoEditor.IStandaloneCodeEditor, doc: PageDoc): (() => void) => {
    const runtime = engine.vm.runtime as Any;
    const debuggerApi = runtime.debugger;
    if (!debuggerApi) return () => {};
    const node = editor.getDomNode();
    const glyphMargin = editor.getRawOptions().glyphMargin ?? false;
    editor.updateOptions({glyphMargin: true});
    const propertyNames = ['--cm-debug-current', '--cm-debug-breakpoint', '--cm-debug-intensity'];
    const properties = propertyNames.map(name => node?.style.getPropertyValue(name) ?? '');
    const subscriptions: Array<() => void> = [acquireBreakpointMode()];
    let disposed = false;
    let timer = 0;
    let frame = 0;
    let lastPaint = 0;
    // editor 自己在 setModel 时清理这组装饰：宿主先换 model 再卸旧 effect 也不会把 id 留在旧文档。
    const decorationsCollection = editor.createDecorationsCollection();
    let signature = '';
    let locations = new Map<string, MappedBlock>();
    let mapDirty = true;
    let vmChanged = doc.stale;
    let wasVisible = false;
    let settingsDirty = true;
    let localeDirty = false;

    const visible = (): boolean => editor.getModel() === doc.model && !doc.model.isDisposed() && codeEditorVisible(editor);
    const clear = (): void => {
        decorationsCollection.clear();
        signature = '';
    };
    const updateColors = (): void => {
        if (!node) return;
        const settings = glowSettings();
        node.style.setProperty('--cm-debug-current', settings.current);
        node.style.setProperty('--cm-debug-breakpoint', settings.breakpoint);
        node.style.setProperty('--cm-debug-intensity', String(settings.intensity));
    };
    const paint = (): void => {
        frame = 0;
        if (disposed || !visible()) return;
        lastPaint = performance.now();
        if (vmChanged || doc.stale) {
            // watch.ts 合并 VM 改动期间不能继续用旧 map；仅可见视图刷新，不动用户草稿。
            doc.refresh();
            vmChanged = false;
            mapDirty = true;
        }
        if (mapDirty) {
            locations = syncedCodeLocations(doc);
            mapDirty = false;
        }
        const colorChanged = settingsDirty;
        if (settingsDirty) {
            updateColors();
            settingsDirty = false;
        }
        const settings = glowSettings();
        const decorations: MonacoEditor.IModelDeltaDecoration[] = [];
        const marks: string[] = [];
        const pausedAt = debuggerApi.pausedAt;
        const pausedId = pausedAt && originalCodeTargetId(pausedAt.targetId) === doc.targetId ? pausedAt.blockId : null;
        const running = new Set<string>();
        if (settings.showRunning) {
            for (const thread of runtime.threads ?? []) {
                if (thread.status === 4 || thread.updateMonitor || running.size >= 40 ||
                    originalCodeTargetId(thread.target?.id) !== doc.targetId) continue;
                const blockId = thread.peekStack?.();
                if (blockId && blockId !== pausedId && locations.has(blockId)) running.add(blockId);
            }
        }
        for (const blockId of running) {
            const location = locations.get(blockId)!;
            const line = location.range.startLineNumber;
            marks.push(`r:${line}`);
            decorations.push({range: {startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1},
                options: {isWholeLine: true, className: 'cm-debug-running', linesDecorationsClassName: 'cm-debug-run-arrow'}});
        }
        const current = pausedId && locations.get(pausedId);
        if (current) {
            const line = current.range.startLineNumber;
            marks.push(`p:${pausedId}:${JSON.stringify(current.range)}`);
            decorations.push({range: {startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1},
                options: {isWholeLine: true, className: 'cm-debug-paused', linesDecorationsClassName: 'cm-debug-pause-arrow',
                    hoverMessage: {value: t('当前暂停的积木')}}});
            decorations.push({range: current.range, options: {inlineClassName: 'cm-debug-current-range'}});
        }
        for (const bp of debuggerApi.listBreakpoints()) {
            const location = locations.get(bp.blockId);
            if (!location) continue;
            const line = location.range.startLineNumber;
            const style = !bp.enabled ? 'cm-debug-bp-disabled' : bp.log ? 'cm-debug-logpoint' : 'cm-debug-breakpoint';
            marks.push(`b:${bp.blockId}:${line}:${style}`);
            decorations.push({range: {startLineNumber: line, startColumn: 1, endLineNumber: line, endColumn: 1},
                options: {glyphMarginClassName: style, glyphMarginHoverMessage: {value: bp.enabled ? t('取消断点') : t('断点已禁用')}}});
        }
        const next = marks.sort().join('|');
        if (next !== signature || colorChanged || localeDirty) {
            signature = next;
            localeDirty = false;
            decorationsCollection.set(decorations);
        }
    };
    const queue = (urgent = false): void => {
        if (disposed || !visible() || timer || frame) return;
        const wait = urgent ? 0 : Math.max(0, SAMPLE_MS - (performance.now() - lastPaint));
        timer = window.setTimeout(() => {
            timer = 0;
            if (!disposed && visible()) frame = requestAnimationFrame(paint);
        }, wait);
    };
    const invalidate = (): void => {
        mapDirty = true;
        // Monaco 会把装饰跟着输入移动；旧运行行必须当场撤掉，不能让它错标到新输入。
        // 同一串 VM 事件只撤一次，下一拍再统一重建，避免逐事件 delta。
        if (signature) clear();
        queue(true);
    };
    const onBlocks = (targetId?: string): void => {
        if (typeof targetId === 'string' && targetId !== doc.targetId) return;
        vmChanged = true;
        invalidate();
    };
    const onProject = (): void => onBlocks();
    const onRuntime = (): void => queue();
    const onPause = (): void => queue(true);
    const events: Array<[Any, string, (...args: Any[]) => void]> = [
        [runtime, 'AFTER_EXECUTE', onRuntime], [runtime, 'DEBUGGER_PAUSED', onPause],
        [runtime, 'DEBUGGER_RESUMED', onPause], [runtime, 'DEBUGGER_STEPPING', onPause],
        [runtime, 'DEBUGGER_BREAKPOINTS_CHANGED', onPause], [runtime, 'TARGET_BLOCKS_CHANGED', onBlocks],
        [engine.vm, 'PROJECT_CHANGED', onProject], [engine.vm, 'workspaceUpdate', onProject],
        [engine.vm, 'PROJECT_LOADED', onProject], [engine.vm, 'PROJECT_STOP_ALL', onPause]
    ];
    for (const [emitter, name, handler] of events) emitter.on(name, handler);
    subscriptions.push(() => { for (const [emitter, name, handler] of events) emitter.off(name, handler); });
    subscriptions.push(doc.onSegmentsChanged(invalidate), doc.onStateChanged(invalidate), doc.onChecksChanged(invalidate));
    const content = doc.model.onDidChangeContent(invalidate);
    subscriptions.push(() => content.dispose());
    subscriptions.push(onGlowSettings(() => { settingsDirty = true; queue(true); }));
    subscriptions.push(onLocaleChanged(() => { localeDirty = true; queue(true); }));
    const mouse = editor.onMouseDown(event => {
        if (!visible() || !event.event.leftButton || event.event.altKey || event.event.ctrlKey || event.event.metaKey ||
            ![GUTTER_GLYPH_MARGIN, GUTTER_LINE_NUMBERS].includes(event.target.type) || !event.target.position) return;
        event.event.preventDefault();
        event.event.stopPropagation();
        // 手指点下去时重新读一次：不等待 debounce，更不能在脏文本上按旧行号加断点。
        doc.refresh();
        vmChanged = false;
        locations = syncedCodeLocations(doc);
        mapDirty = false;
        const blockId = breakpointAtLine(locations, event.target.position.lineNumber);
        if (!blockId || codePageOfBlock(doc.targetId, blockId) !== doc.pageId) {
            toast.info(t('此行没有对应的唯一同步积木语句，无法切换断点'));
            return;
        }
        const added = debuggerApi.toggleBreakpoint(blockId);
        syncBreakpointMode();
        // setCompilerOptions 不会把已经在跑的 generator 变成解释线程，不能许诺它立即停住。
        if (added && runtime.threads.some((thread: Any) => thread.isCompiled && thread.status !== 4 &&
            originalCodeTargetId(thread.target?.id) === doc.targetId)) {
            toast.info(t('断点已设置；正在运行的编译脚本需停止后重新运行才能命中'));
        }
        queue(true);
    });
    subscriptions.push(() => mouse.dispose());
    const resize = node ? new ResizeObserver(() => queue(true)) : null;
    if (node) resize?.observe(node);
    // view active prop 不一定改变尺寸；轻量检查可见性，藏着时不拉线程、不刷新文档、不更新装饰。
    const visibilityTimer = window.setInterval(() => {
        const nowVisible = visible();
        if (nowVisible && !wasVisible) { mapDirty = true; queue(true); }
        else if (nowVisible) queue();
        wasVisible = nowVisible;
    }, SAMPLE_MS);
    queue(true);
    return () => {
        if (disposed) return;
        disposed = true;
        window.clearTimeout(timer);
        window.clearInterval(visibilityTimer);
        cancelAnimationFrame(frame);
        resize?.disconnect();
        subscriptions.forEach(off => off());
        clear();
        editor.updateOptions({glyphMargin});
        propertyNames.forEach((name, index) => {
            if (properties[index]) node?.style.setProperty(name, properties[index]);
            else node?.style.removeProperty(name);
        });
    };
};
