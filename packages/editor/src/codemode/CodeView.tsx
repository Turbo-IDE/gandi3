import React, {useEffect, useImperativeHandle, useRef, useState} from 'react';
import type {editor as MonacoEditor, IDisposable} from 'monaco-editor';
import {t} from '@/i18n';
import {getSettings, normalizeFileFontSize, setSetting, useSettings} from '@/settings';
import {useThemeRevision} from '@/theme';
import {loadMonaco} from '@/files/monaco';
import {baseOptions, settingsOptions} from '@/files/editor/options';
import {applyFileTheme, MONACO_THEME} from '@/files/editor/theme';
import {useEditMenu} from '@/files/editor/editMenu';
import '@/files/files-panel.css';
import '@/files/file-editor.css';
import {registerDsl} from './language';
import {registerCodeDropTarget} from './dropTarget';
import {attachCodeDebug} from './debugBridge';
import {attachCursorAnchor} from './cursorAnchor';
import {CodeDebugControls} from './CodeDebugControls';
import {codeIntroSeen, dismissCodeIntro} from './paletteHover';
import {registerCodeNavigation, statementAtPosition, syncedCodeLocations} from './navigation';
import {registerPendingCodeNavigation} from './pendingNavigation';
import {attachCodeCollaboration, canApplyCode, mapCodePresence, type CodePresence} from './collaboration';
import {acquireDocAsync, releaseDoc, openDocs, onCodeStateChanged, onDocsChanged, type PageDoc, type DocStatus} from './pageDoc';
import {canEditCode, flushCodeDoc, installCodeEditorState, rememberViewport, viewportOf, useCodeEditable} from './editorState';
import {installDocWatch} from './watch';
import {foldInitialDeclarations} from './defaultFold';
import {registerCodeDebugActions} from './debugActions';
import {installCodeCompletionList} from './completionList';
import {engine, targetById} from '@/vm/engine';
import {canEdit, collabPresence, getCollabState, onCollabState} from '@/collab/session';
import {createOperation, type OperationContext} from '@/agent/operation';
import {getExtensionLibraryState} from '@/extensions/library';
import {registryExtensionIds, installExtensionsForDsl} from '@/dsl/runtimeSchema';
import {sourceOf} from './source';
import {pageIdsOf} from '@/dsl/vmPage';
import {missingPageExtensions, matchMissingExtensions, missingExtensionLabel, safeMissingInstallSource,
    missingExtensionSignature, type MissingExtensionMatch} from './missingExtensions';
import './codemode.css';

/**
 * 代码视图：一页积木的 DSL 文本，编辑与草稿由共享 PageDoc 管理。
 *
 * 文本、段表、跟着积木更新都在文档里（`pageDoc.ts`），这里只是它的一个**视图**：一个 Monaco 编辑器加一条状态栏。
 * 换角色 / 换页就是换文档（换 model），编辑器不重建。不走代码文件的会话池：那里的 model 是存进作品的文件，这里的是积木的投影。
 */

export interface CodeViewHandle {
    /** 光标处已同步的语句积木（不取 reporter）；无可靠映射时回退脚本根。没有脚本是 null */
    currentTop: () => string | null;
    /** 用户在代码里挪过光标或滚过吗（切回积木时据此决定要不要对位） */
    moved: () => boolean;
    flush: () => void;
}

export interface CodeViewProps {
    panelId: string;
    active: boolean;
    targetId: string;
    pageId: string;
    /** 打开时先把这段脚本（顶层积木 id）滚到眼前：切过来之前积木视口正中的那一段 */
    revealTop?: string | null;
}

/** 把一段的第一行放到靠上三行处 */
const REVEAL_LINES_ABOVE = 3;

const CodeView = React.forwardRef<CodeViewHandle, CodeViewProps>(({panelId, active, targetId, pageId, revealTop}, ref) => {
    const settings = useSettings();
    const editable = useCodeEditable();
    const activeRef = useRef(active);
    activeRef.current = active;
    const rev = useThemeRevision();
    const root = useRef<HTMLDivElement>(null);
    const host = useRef<HTMLDivElement>(null);
    const editorRef = useRef<MonacoEditor.IStandaloneCodeEditor | null>(null);
    const monacoRef = useRef<typeof import('monaco-editor') | null>(null);
    const docRef = useRef<PageDoc | null>(null);
    const [ready, setReady] = useState(false);
    const [loadError, setLoadError] = useState(false);
    const [showIntro, setShowIntro] = useState(() => !codeIntroSeen());
    const [storedDoc, setDoc] = useState<PageDoc | null>(null);
    const mountedRef = useRef(false);
    const [cursor, setCursor] = useState({line: 1, column: 1});
    const [collaborators, setCollaborators] = useState<CodePresence[]>([]);
    const [status, setStatus] = useState<DocStatus>({phase: 'synced', unapplied: [], scripts: 0, readonly: 0});
    const [compareKey, setCompareKey] = useState<string | null>(null);
    const [missing, setMissing] = useState<MissingExtensionMatch[]>([]);
    const [installing, setInstalling] = useState(false);
    const [installError, setInstallError] = useState<string | null>(null);
    const [canInstall, setCanInstall] = useState(() => canEdit('edit.project'));
    const installOperation = useRef<OperationContext | null>(null);
    const locationRef = useRef({targetId, pageId});
    locationRef.current = {targetId, pageId};
    // State may still reference the previous effect's document during cleanup/HMR or a page switch.
    const doc = storedDoc && docRef.current === storedDoc && !storedDoc.model.isDisposed() &&
        storedDoc.targetId === targetId && storedDoc.pageId === pageId ? storedDoc : null;
    const isCurrentDoc = (value: PageDoc): boolean => mountedRef.current && docRef.current === value &&
        !value.model.isDisposed() && locationRef.current.targetId === value.targetId && locationRef.current.pageId === value.pageId;
    const pageReadonly = Boolean(!doc || doc.broken || missing.length);
    const pageReadonlyRef = useRef(pageReadonly);
    pageReadonlyRef.current = pageReadonly;
    const diffHost = useRef<HTMLDivElement>(null);
    const moved = useRef(false);
    const wasActive = useRef(false);
    /** 只在刚打开时对一次位：之后换页不再套用 */
    const wantReveal = useRef<string | null | undefined>(revealTop);

    useEffect(() => {
        let dead = false;
        const off = onCollabState(() => {if (!dead) setCanInstall(canEdit('edit.project'));});
        return () => {dead = true; off();};
    }, []);

    // Metadata lookup is advisory. Missing schema keeps the page locked even if the library fails.
    useEffect(() => {
        let dead = false, revision = 0, hadMissing = false;
        let timer = 0;
        setMissing([]);
        setInstallError(null);
        setInstalling(false);
        const update = async (): Promise<void> => {
            if (dead || !mountedRef.current) return;
            const current = ++revision;
            const source = sourceOf(targetId, pageId);
            const needs = source ? missingPageExtensions(source, registryExtensionIds()) : [];
            if (!needs.length) {
                if (hadMissing && doc && isCurrentDoc(doc)) {doc.refresh({full: true}); doc.scheduleCheck();}
                hadMissing = false;
                setMissing([]);
                return;
            }
            hadMissing = true;
            setMissing(matchMissingExtensions(needs, [], new Set()));
            try {
                const state = await getExtensionLibraryState();
                if (dead || !mountedRef.current || current !== revision ||
                    locationRef.current.targetId !== targetId || locationRef.current.pageId !== pageId) return;
                const live = sourceOf(targetId, pageId);
                const matches = live ? matchMissingExtensions(missingPageExtensions(live,
                    [...registryExtensionIds(), ...state.entries.map(entry => entry.id)]), state.entries, state.loaded) : [];
                if (!matches.length && hadMissing && doc && isCurrentDoc(doc)) {doc.refresh({full: true}); doc.scheduleCheck(); hadMissing = false;}
                setMissing(matches);
            } catch (error) {
                if (!dead && mountedRef.current && current === revision &&
                    locationRef.current.targetId === targetId && locationRef.current.pageId === pageId)
                    setInstallError(String((error as Error)?.message ?? error).slice(0, 240));
            }
        };
        const schedule = (): void => {if (dead) return; window.clearTimeout(timer); timer = window.setTimeout(() => void update(), 0);};
        schedule();
        const events = ['EXTENSION_ADDED', 'EXTENSION_DELETED', 'BLOCKSINFO_UPDATE', 'EXTENSION_LIBRARY_UPDATED', 'workspaceUpdate', 'PROJECT_LOADED'];
        for (const event of events) {engine.vm.on(event, schedule); engine.vm.runtime.on(event, schedule);}
        const offs = doc && isCurrentDoc(doc) ? [doc.onSegmentsChanged(schedule), doc.onStateChanged(schedule)] : [];
        return () => {
            dead = true;
            window.clearTimeout(timer);
            for (const event of events) {engine.vm.off(event, schedule); engine.vm.runtime.off(event, schedule);}
            offs.forEach(off => off());
            installOperation.current?.cancel('Code page changed');
            installOperation.current = null;
        };
    }, [targetId, pageId, doc]);

    const installMissing = async (): Promise<void> => {
        const source = safeMissingInstallSource(missing);
        if (!source || installing || installOperation.current || !canEdit('edit.project') || !doc || !isCurrentDoc(doc)) return;
        const expectedDoc = doc, target = targetById(targetId);
        const signature = missingExtensionSignature(missing);
        const initialSource = sourceOf(targetId, pageId);
        if (!initialSource) return;
        const initialBlocks = JSON.stringify(initialSource.blocks);
        const operation = createOperation();
        installOperation.current = operation;
        const check = (): void => {
            operation.check();
            if (!isCurrentDoc(expectedDoc) ||
                locationRef.current.targetId !== targetId || locationRef.current.pageId !== pageId ||
                targetById(targetId) !== target || !target || !pageIdsOf(target).includes(pageId)) throw new Error('Code page changed');
            const live = sourceOf(targetId, pageId);
            // Installed extensions may disappear from the missing set during this operation.
            const remaining = live && missingPageExtensions(live, registryExtensionIds());
            if (!live || JSON.stringify(live.blocks) !== initialBlocks || !remaining || remaining.some(item => !missing.some(old => old.id === item.id &&
                item.opcodes.every(opcode => old.opcodes.includes(opcode))))) throw new Error('Code page changed');
        };
        setInstalling(true);
        setInstallError(null);
        try {
            check();
            const before = sourceOf(targetId, pageId);
            if (!before || missingExtensionSignature(missingPageExtensions(before,
                [...registryExtensionIds(), ...missing.map(item => item.id)])) !== signature) throw new Error('Code page changed');
            const result = await installExtensionsForDsl(source, {...operation, check});
            check();
            if (result.notFound.length || result.needsDataStructures?.length) throw new Error(t('请打开扩展库，手动查找并确认所需扩展'));
            // Do not unlock here: schema events/refresh and the normal selfcheck own recovery.
            expectedDoc.refresh();
            expectedDoc.scheduleCheck();
        } catch (error) {
            if (installOperation.current === operation && isCurrentDoc(expectedDoc))
                setInstallError(String((error as Error)?.message ?? error).slice(0, 240));
        } finally {
            operation.dispose();
            if (installOperation.current === operation) {
                installOperation.current = null;
                if (isCurrentDoc(expectedDoc)) setInstalling(false);
            }
        }
    };

    /* Monaco 的生命周期 ----------------------------------------------------- */

    useEffect(() => {
        let dead = false;
        mountedRef.current = true;
        const disposables: IDisposable[] = [];
        const el = host.current;
        loadMonaco().then(monaco => {
            if (dead || !host.current) {
                return;
            }
            monacoRef.current = monaco;
            registerDsl(monaco);
            installDocWatch();
            installCodeEditorState({openDocs, onCodeStateChanged, onDocsChanged});
            applyFileTheme(monaco);
            const editor = monaco.editor.create(host.current, {
                ...baseOptions(),
                ...settingsOptions(getSettings(), true),
                // 不在输入中间态主动重排；补全/悬停由 DSL language provider 提供。
                formatOnPaste: false,
                formatOnType: false,
                readOnly: !canEditCode(),
                readOnlyMessage: {value: t('没有编辑积木的权限，代码只读')},
                // 右键 / 长按出的是我们自己的菜单（useEditMenu），Monaco 那张关掉
                contextmenu: false,
                model: null,
                theme: MONACO_THEME
            });
            editorRef.current = editor;
            // Collaboration owns permission options too; it must never unlock a broken/missing-schema page.
            const enforceReadonly = (): void => {
                if (dead) return;
                const now = docRef.current;
                const source = now && isCurrentDoc(now) ? sourceOf(now.targetId, now.pageId) : null;
                const locked = !now || !isCurrentDoc(now) || now.broken || source && missingPageExtensions(source, registryExtensionIds()).length;
                if (locked && !editor.getOption(monaco.editor.EditorOption.readOnly)) editor.updateOptions({readOnly: true});
            };
            disposables.push(editor.onDidChangeConfiguration(enforceReadonly));
            disposables.push({dispose: installCodeCompletionList(editor)});
            disposables.push(...registerCodeDebugActions(editor, monaco, () => engine.vm.runtime.debugger, () => activeRef.current, {
                toggle: t('继续 / 暂停'), into: t('单步'), over: t('跳过'), out: t('跳出')
            }));
            disposables.push(editor.onDidBlurEditorWidget(() => {
                if (docRef.current && isCurrentDoc(docRef.current)) flushCodeDoc(docRef.current);
            }));
            disposables.push(editor.addAction({
                id: 'gandi.dsl.flush', label: t('应用到积木'),
                keybindings: [monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS],
                run: () => { if (docRef.current && isCurrentDoc(docRef.current)) flushCodeDoc(docRef.current); }
            }));
            disposables.push(editor.addAction({
                id: 'gandi.dsl.format', label: t('格式化代码'),
                run: () => {
                    const now = docRef.current;
                    if (dead || !now || !isCurrentDoc(now) || !canEditCode() || now.broken || pageReadonlyRef.current) return;
                    const edits = now.formatEdits();
                    editor.pushUndoStop();
                    editor.executeEdits('gandi.dsl.format', edits);
                    editor.pushUndoStop();
                    flushCodeDoc(now);
                }
            }));
            // 用户自己动的才算「挪过」：换文档、对位时的程序滚动不算
            disposables.push(editor.onDidChangeCursorPosition(event => {
                if (dead) return;
                setCursor({line: event.position.lineNumber, column: event.position.column});
                if (event.source === 'mouse' || event.source === 'keyboard') {
                    moved.current = true;
                }
            }));
            disposables.push(editor.onMouseDown(() => {
                moved.current = true;
            }));
            setReady(true);
        });
        // Ctrl + 滚轮缩放字号：和代码文件编辑器共用一个字号设置。滚轮本身也算用户挪过视口。
        const onWheel = (e: WheelEvent): void => {
            moved.current = true;
            if (!e.ctrlKey) {
                return;
            }
            e.preventDefault();
            const now = normalizeFileFontSize(getSettings().fileFontSize);
            setSetting('fileFontSize', normalizeFileFontSize(now + (e.deltaY < 0 ? 1 : -1)));
        };
        el?.addEventListener('wheel', onWheel, {passive: false, capture: true});
        return () => {
            dead = true;
            mountedRef.current = false;
            installOperation.current?.cancel('Code view closed');
            installOperation.current = null;
            el?.removeEventListener('wheel', onWheel, {capture: true});
            disposables.forEach(d => d.dispose());
            const editor = editorRef.current;
            const now = docRef.current;
            if (now && !now.model.isDisposed()) {
                const state = editor?.saveViewState();
                if (state) rememberViewport(panelId, now.model.uri.toString(), {state, moved: moved.current});
                flushCodeDoc(now);
            }
            // Sever the editor/model relationship before releasing a possibly last holder.
            docRef.current = null;
            editorRef.current = null;
            monacoRef.current = null;
            editor?.setModel(null);
            editor?.dispose();
            setDoc(null);
            setReady(false);
            if (now) releaseDoc(now);
        };
    }, []);

    useEffect(() => {
        if (monacoRef.current) {
            applyFileTheme(monacoRef.current);
        }
    }, [rev, ready]);

    useEffect(() => {
        editorRef.current?.updateOptions(settingsOptions(settings, !editable || !doc || pageReadonly));
        if (doc && isCurrentDoc(doc)) doc.setEditable(editable && !pageReadonly && canApplyCode(doc.targetId, doc.pageId, false));
    }, [settings.fileFontSize, settings.fileWordWrap, settings.fileMinimap, settings.fileLigatures, rev, ready, editable, doc, pageReadonly]);

    useEffect(() => {
        const opening = active && !wasActive.current;
        wasActive.current = active;
        if (!doc || !isCurrentDoc(doc)) return;
        if (!active) flushCodeDoc(doc);
        else {
            if (doc.stale) doc.refresh();
            const editor = editorRef.current;
            editor?.layout();
            // On reopening from blocks, line up with that window's current blocks viewport.
            // Keep the cursor/draft location when there are unapplied edits.
            const segment = opening && revealTop && !doc.unappliedCount ? doc.scriptOf(revealTop) : null;
            const range = segment && doc.rangeOf(segment);
            if (editor && range) {
                editor.setScrollTop(editor.getTopForLineNumber(Math.max(1, range.startLineNumber - REVEAL_LINES_ABOVE)));
                editor.setPosition({lineNumber: range.startLineNumber, column: 1});
                moved.current = false;
            }
            editor?.focus();
        }
    }, [active, doc, revealTop]);

    /* 换角色 / 换页：换文档 --------------------------------------------------- */

    useEffect(() => {
        const editor = editorRef.current;
        const monaco = monacoRef.current;
        if (!ready || !editor || !monaco) {
            return undefined;
        }
        let dead = false;
        const loading = new AbortController();
        setDoc(null);
        setLoadError(false);
        setCompareKey(null);
        editor.updateOptions({readOnly: true});
        const previous = docRef.current;
        const previousView = previous && !previous.model.isDisposed() ? editor.saveViewState() : null;
        docRef.current = null;
        if (previous && !previous.model.isDisposed()) {
            if (previousView) rememberViewport(panelId, previous.model.uri.toString(), {state: previousView, moved: moved.current});
            flushCodeDoc(previous);
        }
        editor.setModel(null);
        if (previous) releaseDoc(previous);
        // 先让「正在生成代码」画出来再打印：大角色的第一次打印要几十毫秒，加上 Monaco 排版，不能卡在点击那一下上
        const timer = window.setTimeout(async () => {
            if (dead) {
                return;
            }
            let next: PageDoc;
            try {next = await acquireDocAsync(monaco, targetId, pageId, loading.signal);}
            catch (error) {
                if (!dead && !loading.signal.aborted && mountedRef.current && editorRef.current === editor &&
                    locationRef.current.targetId === targetId && locationRef.current.pageId === pageId) {
                    setLoadError(true);
                    console.warn('[codemode] Cannot initialize code view', error);
                }
                return;
            }
            if (dead || loading.signal.aborted || !mountedRef.current || editorRef.current !== editor || next.model.isDisposed() ||
                locationRef.current.targetId !== targetId || locationRef.current.pageId !== pageId) {releaseDoc(next); return;}
            const source = sourceOf(targetId, pageId);
            const locked = Boolean(next.broken || source && missingPageExtensions(source, registryExtensionIds()).length);
            next.setEditable(canEditCode() && !locked);
            docRef.current = next;
            editor.updateOptions({readOnly: !canEditCode() || locked});
            editor.setModel(next.model);
            // 文档是别的窗口先开的、这期间积木改过而没人看着：先追上
            if (next.stale) {
                next.refresh();
            }
            const top = wantReveal.current;
            wantReveal.current = undefined;
            const segment = top ? next.scriptOf(top) : null;
            const range = segment && next.rangeOf(segment);
            const saved = viewportOf(panelId, next.model.uri.toString());
            if (saved) editor.restoreViewState(saved.state);
            if (saved && !top) {
                // Keep the restored cursor and folds.
            } else if (range) {
                const line = Math.max(1, range.startLineNumber - REVEAL_LINES_ABOVE);
                editor.setScrollTop(editor.getTopForLineNumber(line), monaco.editor.ScrollType.Immediate);
                editor.setPosition({lineNumber: range.startLineNumber, column: 1});
            } else {
                editor.setScrollTop(0, monaco.editor.ScrollType.Immediate);
                editor.setPosition({lineNumber: 1, column: 1});
            }
            if (!saved) void foldInitialDeclarations(editor, next);
            moved.current = saved && !top ? saved.moved : false;
            setDoc(next);
            next.scheduleCheck();
            if (activeRef.current) editor.focus();
        }, 0);
        return () => {
            dead = true;
            loading.abort();
            window.clearTimeout(timer);
        };
    }, [targetId, pageId, ready, panelId]);

    /* 文档 ↔ 视图 ------------------------------------------------------------ */

    useEffect(() => {
        const editor = editorRef.current;
        if (!doc || !editor || !isCurrentDoc(doc)) {
            return undefined;
        }
        let dead = false;
        const count = (): void => {
            if (dead || !isCurrentDoc(doc)) return;
            const next = doc.status();
            // Permission loss may leave dirty text without an apply timer. Never label it synced.
            if (doc.unappliedCount && next.phase === 'synced') next.phase = 'unapplied';
            setStatus(next);
        };
        count();
        // 看得见 = 编辑器有尺寸（标签没激活、面板被收起时宽高是 0）
        const visible = (): boolean => {
            const box = host.current?.getBoundingClientRect();
            return Boolean(!dead && isCurrentDoc(doc) && activeRef.current && box && box.width > 0 && box.height > 0);
        };
        const offNavigation = registerCodeNavigation(editor, doc, visible);
        const offPendingNavigation = registerPendingCodeNavigation(editor, doc, visible);
        const offDebug = attachCodeDebug(editor, doc);
        const cursorAnchor = attachCursorAnchor(editor, doc, () => !dead && isCurrentDoc(doc) && editorRef.current === editor);
        const offs = [doc.onSegmentsChanged(count), doc.onChecksChanged(count), doc.onStateChanged(count), doc.watchedBy(visible),
            attachCodeCollaboration(editor, doc, visible), registerCodeDropTarget({editor, doc, isVisible: visible}),
            offDebug, offNavigation, offPendingNavigation, () => cursorAnchor.dispose()];
        // 露出来的那一刻：不在眼前时积木改过的话，现在追上
        const observer = new ResizeObserver(() => {
            if (visible() && doc.stale) {
                doc.refresh();
            }
        });
        if (host.current) {
            observer.observe(host.current);
        }
        if (import.meta.env.DEV) {
            // Explicit project diagnostics stay lazy and never apply unedited scripts.
            void Promise.all([import('./devBridge'), import('@/dsl/selfcheck'), import('@/dsl/vmPage'), import('./source')])
                .then(([{attachCodeDevBridge}, {selfCheckPage}, {originalTargets}, {checkPrintOptions}]) => {
                    if (dead || !isCurrentDoc(doc)) return;
                    offs.push(attachCodeDevBridge(window as unknown as Parameters<typeof attachCodeDevBridge>[0], doc, editor,
                        () => !dead && isCurrentDoc(doc), {
                            targets: () => originalTargets(engine.vm), targetById, pageIdsOf, sourceOf,
                            check: source => selfCheckPage(source, checkPrintOptions(source)),
                            table: rows => console.table(rows)
                        }));
                }).catch(error => {if (!dead) console.warn('Code diagnostics unavailable', error);});
        }
        return () => {
            dead = true;
            offs.forEach(off => off());
            observer.disconnect();
        };
    }, [doc]);

    // Reuse stable page/script presence; keep the collaboration overlay and never infer text cursors.
    useEffect(() => {
        let dead = false;
        let watching: ReturnType<typeof collabPresence> = null;
        let offPresence: (() => void) | undefined;
        const update = (): void => {
            if (dead) return;
            const presence = collabPresence();
            if (presence !== watching) {
                offPresence?.();
                watching = presence;
                offPresence = presence?.onChange(update);
            }
            setCollaborators(active && doc && isCurrentDoc(doc) && getCollabState().room ?
                mapCodePresence(presence?.getPeers() ?? [], doc) : []);
        };
        const offState = onCollabState(update);
        const offSegments = doc && isCurrentDoc(doc) ? doc.onSegmentsChanged(update) : undefined;
        update();
        return () => {dead = true; offPresence?.(); offState(); offSegments?.();};
    }, [doc, active]);

    // Diff uses disposable snapshots, never replaces the shared editor model/undo stack.
    const comparison = doc && compareKey ? doc.conflictOf(compareKey) : null;
    useEffect(() => {
        const monaco = monacoRef.current;
        if (!monaco || !diffHost.current || !comparison || !active || !doc || !isCurrentDoc(doc)) return;
        const original = monaco.editor.createModel(comparison.theirs, 'gandi-dsl');
        const modified = monaco.editor.createModel(comparison.mine, 'gandi-dsl');
        const diff = monaco.editor.createDiffEditor(diffHost.current, {
            ...baseOptions(), ...settingsOptions(getSettings(), true),
            readOnly: true, originalEditable: false, renderSideBySide: true,
            theme: MONACO_THEME, minimap: {enabled: false}
        });
        diff.setModel({original, modified});
        return () => { diff.setModel(null); diff.dispose(); original.dispose(); modified.dispose(); };
    }, [comparison?.mine, comparison?.theirs, active]);

    const locate = (line: number, column = 1): void => {
        const editor = editorRef.current;
        if (!editor) return;
        editor.setPosition({lineNumber: line, column});
        editor.revealLineInCenterIfOutsideViewport(line);
        editor.focus();
        moved.current = true;
    };
    const conflicts = doc?.segments.filter(segment => segment.conflict) ?? [];
    const diagnostics = doc?.diagnosticsAt(doc.model.getFullModelRange()) ?? [];
    const resolve = (key: string, side: 'mine' | 'theirs'): void => {
        if (!doc || !isCurrentDoc(doc) || !canEditCode() || pageReadonly) return;
        doc.setEditable(true);
        doc.resolve(key, side);
        void doc.saveDraftsNow();
        setCompareKey(null);
    };

    useImperativeHandle(ref, () => ({
        currentTop: () => {
            const editor = editorRef.current;
            const now = docRef.current;
            if (!editor || !now || !isCurrentDoc(now)) {
                return null;
            }
            const position = editor.getPosition();
            const under = position ? now.segmentAt(position) : null;
            if (under?.kind === 'script') {
                return position && statementAtPosition(syncedCodeLocations(now), position) || under.topId;
            }
            // 光标不在脚本里（声明区、段之间）：视口里最上面那段脚本
            const first = editor.getVisibleRanges()[0]?.startLineNumber ?? 1;
            for (const segment of now.segments) {
                const range = segment.kind === 'script' ? now.rangeOf(segment) : null;
                if (range && range.endLineNumber >= first) {
                    return segment.topId;
                }
            }
            return null;
        },
        moved: () => moved.current,
        flush: () => { if (docRef.current && isCurrentDoc(docRef.current)) flushCodeDoc(docRef.current); }
    }), []);

    const editMenu = useEditMenu(ready ? editorRef.current : null);

    return (
        <div
            className="gf cm-view"
            ref={root}
            data-target-id={targetId}
            data-page-id={pageId}
            // 点状态栏这些空处也把键盘交给编辑器：焦点留在外面的话，Delete / Ctrl+Z 会落到底下看不见的积木工作区上
            onPointerDown={event => {
                if (!(event.target as HTMLElement).closest('.monaco-editor, button')) {
                    event.preventDefault();
                    editorRef.current?.focus();
                }
            }}
        >
            <div className="gf-main">
                {missing.length ? <div className="cm-intro" role="status" style={{flexWrap: 'wrap', maxHeight: 120, overflow: 'auto'}}>
                    <span style={{minWidth: 0, overflowWrap: 'anywhere'}}>{t('需安装 {extensions} 后才能编辑', {extensions: missingExtensionLabel(missing)})}</span>
                    <span>{t('只读')}</span>
                    <button type="button" disabled={!canInstall || !doc || installing || !safeMissingInstallSource(missing)}
                        title={!canInstall ? t('没有安装扩展的权限') : t('安装前需确认，不会从代码中加载任意网址')}
                        onClick={() => void installMissing()}>{installing ? t('正在安装扩展…') : t('确认并安装扩展')}</button>
                    {!safeMissingInstallSource(missing) ? <span>{t('请打开扩展库，手动查找并确认所需扩展')}</span> : null}
                    {installError ? <span role="alert" style={{overflowWrap: 'anywhere'}}>{t('扩展安装未完成：{reason}', {reason: installError})}</span> : null}
                </div> : installError ? <div className="cm-intro" role="alert">{t('扩展安装未完成：{reason}', {reason: installError})}</div> : null}
                {conflicts.length ? <div className="cm-conflicts">
                    {conflicts.map(segment => <div className="cm-conflict" key={segment.key}>
                        <button type="button" className="cm-message" onClick={() => {if (doc && isCurrentDoc(doc)) locate(doc.rangeOf(segment)?.startLineNumber ?? 1);}}>
                            {t('此脚本已在别处被修改')}
                        </button>
                        <button type="button" disabled={!editable || pageReadonly} onClick={() => resolve(segment.key, 'mine')}>{t('用我的')}</button>
                        <button type="button" disabled={!editable || pageReadonly} onClick={() => resolve(segment.key, 'theirs')}>{t('用新的')}</button>
                        <button type="button" onClick={() => setCompareKey(segment.key)}>{t('对比')}</button>
                    </div>)}
                </div> : null}
                <div className="gf-body">
                    <div className="gf-editor" ref={host} />
                    {!ready ? <div className="gf-loading">{t('正在加载编辑器…')}</div> : null}
                    {ready && !doc ? <div className="gf-loading">{loadError ? t('生成代码失败，请切回积木后重试；积木未修改') : t('正在生成代码…')}</div> : null}
                </div>
                {comparison ? <div className="cm-compare" role="dialog" aria-label={t('对比')}>
                    <div className="cm-compare-head"><span>{t('新的积木版本 ← → 我的代码')}</span>
                        <button type="button" onClick={() => setCompareKey(null)}>{t('关闭')}</button></div>
                    <div className="cm-diff" ref={diffHost} />
                </div> : null}
                {diagnostics.length ? <div className="cm-diagnostics" aria-label={t('代码诊断')}>
                    {diagnostics.map(({segment, diagnostic, line, column}, index) => (
                        <button type="button" key={`${segment.key}:${index}`} className={`is-${diagnostic.severity}`}
                            title={diagnostic.detail} onClick={() => locate(line, column)}>
                            <span>{line}:{column}</span><span>{diagnostic.message}</span>
                        </button>
                    ))}
                </div> : null}
                {active && ready && doc && showIntro ? <div className="cm-intro">
                    <span>{t('此处编辑的即为积木，停止输入后自动应用')}</span>
                    <button type="button" onClick={() => { dismissCodeIntro(); setShowIntro(false); }}>{t('知道了')}</button>
                </div> : null}
                <div className={`fe-status cm-status is-${status.phase}`} role="status">
                    <button type="button" className="fe-status-item cm-state" onClick={() => {
                        const first = diagnostics[0];
                        if (first) locate(first.line, first.column);
                        else if (status.unapplied[0]) locate(status.unapplied[0].line);
                    }}>
                        <i className="fe-save-dot" />
                        {pageReadonly ? t('只读') : status.phase === 'pending' ? t('正在应用…') : status.phase === 'unapplied' ?
                            t('{n} 段未应用', {n: doc?.unappliedCount ?? 0}) : t('已同步到积木')}
                    </button>
                    {!editable ? <span className="fe-status-item" title={t('没有编辑积木的权限，代码只读')}>{t('只读')}</span> : null}
                    {status.readonly > 0 ? (
                        <span className="fe-status-item cm-odd" title={t('这几段代码转换回积木后，与原积木不完全一致')}>
                            {t('{n} 段只读', {n: status.readonly})}
                        </span>
                    ) : null}
                    <button type="button" className="fe-status-item" disabled={!editable || !doc || pageReadonly}
                        onClick={() => void editorRef.current?.getAction('gandi.dsl.format')?.run()}>{t('格式化代码')}</button>
                    <CodeDebugControls active={active} />
                    <span className="fe-status-fill" />
                    {active && doc && collaborators.length ? <span className="fe-status-item cm-collaborators"
                        title={collaborators.map(peer => peer.script ? t('{name} 在此脚本', {name: peer.name}) :
                            t('{name} 在此积木页', {name: peer.name})).join(' · ')}>
                        {collaborators.map(peer => peer.name).join(' · ')}
                    </span> : null}
                    <span className="fe-status-item fe-status-pos" title={t('行:列')}>{cursor.line}:{cursor.column}</span>
                    <span className="fe-status-item cm-count">{t('{n} 段脚本', {n: status.scripts})}</span>
                    <span className="fe-status-item">Gandi DSL</span>
                </div>
            </div>
            {editMenu}
        </div>
    );
});

CodeView.displayName = 'CodeView';

export default CodeView;
