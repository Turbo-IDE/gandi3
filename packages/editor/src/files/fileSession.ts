import {useSyncExternalStore} from 'react';
import type {editor as MonacoEditor, IDisposable} from 'monaco-editor';
import {engine} from '@/vm/engine';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import {getSettings} from '@/settings';
import {canEdit, collabSync, onCollabState} from '@/collab/session';
import {bindMonaco, fileText} from '@/collab/sync/text';
import {onFlushRequest, onPendingEdits} from '@/paint2/ui/editorSync';
import {getFileById, isTextExtension, readFileById, writeFileById} from './gandiFiles';
import {createModelFor, languageFor, modelTextFor} from './monaco';
import {alignModel} from './modelEdit';
import {detectEol, toLf, type Eol} from './textDiff';

/**
 * 文件会话池：每个打开过的代码文件一个会话，编辑器（视图）只是挂在会话的 model 上。
 *
 * 以前是「一个 Monaco + 切文件时 setValue」：撤销栈、折叠、滚动、选区在切换时全丢，
 * 同一个文件开两处也没法共享内容。现在一个文件一个 `ITextModel`，由这里持有：
 *
 * - **撤销栈、内容**在 model 里，多个视图共享；**滚动 / 光标 / 折叠**在会话的 `viewState` 里，
 *   视图卸载或换文件时存、挂上时取。
 * - **写回 VM**：每个会话一个防抖写回器（停 500ms 才写，VM 每次写入都要重算 md5 并重编码，
 *   边打字边写长文件会卡）。`flushAll()` 立刻写掉所有没落地的 —— 保存作品、关页面前调。
 * - **外部改动**（CLI、资源库、别的标签页、协作者让 VM 里的文件变了）实时刷新 model，
 *   但只做「最小改动」，不整篇重设：光标、选区、撤销栈都留着。
 * - **协作**：model 绑到这个文件的 Y.Text（`collab/sync/text`），不是绑到某个编辑器上。
 *
 * model 一律是 LF：Monaco 的 model 只有一种换行符，原文里混着 `\r\n` 和 `\n` 的话，model 里的偏移和
 * Y.Text / VM 里的对不上，协作时对方每打一个字，本地就插错位置并被整篇重设（光标回到最前面）。
 * 原文用的换行符记在 `session.eol` 里，写回 VM 时才转回去。
 */

export type SaveState = 'saved' | 'saving' | 'error';

export interface FileSession {
    readonly id: string;
    readonly model: MonacoEditor.ITextModel;
    /** 原文的换行符。只用来写回和状态栏显示，model 里永远是 LF。 */
    eol: Eol;
    /** 文件名（带后缀）和后缀，改名后会更新。 */
    fileName: string;
    dataFormat: string;
    /** 打开着它的视图数。 */
    refs: number;
    saveState: SaveState;
    saveError: string;
    /** 关视图时存的滚动 / 光标 / 折叠。 */
    viewState: MonacoEditor.ICodeEditorViewState | null;
}

interface Inner extends FileSession {
    timer: number;
    /** 正在把外部内容套进 model，这时的内容变化不是用户打的，不触发写回。 */
    muted: boolean;
    subscription: IDisposable;
    unbindCollab: (() => void) | null;
    /** 现在绑着的是哪份协作文档，换了才要重绑。 */
    boundDoc: unknown;
    idleTimer: number;
    /** 最近一次已知和 VM 一致的内容（LF），写回时用来跳过没变化的写入。 */
    synced: string;
    /** 那一刻 VM 里这个文件的内容指纹（md5）。VM 事件来了先比它，没变就不用把整个文件解码出来比。 */
    assetId: string | null;
    gone: boolean;
}

/** 写回前的等待。 */
export const SETTLE_MS = 500;
/** 没人看的会话保留多久，再释放 model。 */
const KEEP_IDLE_MS = 120_000;
/** 没人看的会话最多留几个。 */
const KEEP_IDLE_MAX = 20;

const sessions = new Map<string, Inner>();
const listeners = new Set<() => void>();

const notify = (): void => {
    for (const fn of listeners) {
        fn();
    }
};

/** 任何会话的状态（保存状态、引用数、外部刷新）变了就叫一声。 */
export const onSessionsChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const getSession = (id: string): FileSession | null => sessions.get(id) ?? null;

/** 这个文件当前的保存状态；没有会话就当已保存。 */
export const useSaveState = (id: string | null): {state: SaveState; error: string} => {
    const key = useSyncExternalStore(onSessionsChanged, () => {
        const s = id ? sessions.get(id) : null;
        return `${s?.saveState ?? 'saved'}\u0000${s?.saveError ?? ''}`;
    });
    const [state, error] = key.split('\u0000');
    return {state: state as SaveState, error};
};

/* 写回 -------------------------------------------------------------------- */

const setSave = (s: Inner, state: SaveState, error = ''): void => {
    if (s.saveState === state && s.saveError === error) {
        return;
    }
    s.saveState = state;
    s.saveError = error;
    notify();
};

/** 立刻把这个会话没落地的改动写进 VM。成功（或本来就没有要写的）返回 true。 */
export const flushSession = (id: string): boolean => {
    const s = sessions.get(id);
    if (!s) {
        return true;
    }
    return commit(s);
};

const assetIdOf = (id: string): string | null => {
    try {
        return (engine.vm.getGandiAssetById(id)?.assetId as string | undefined) ?? null;
    } catch {
        return null;
    }
};

const commit = (s: Inner): boolean => {
    window.clearTimeout(s.timer);
    s.timer = 0;
    if (s.gone) {
        setSave(s, 'saved');
        return true;
    }
    const lf = s.model.getValue();
    if (lf === s.synced && s.saveState !== 'error') {
        setSave(s, 'saved');
        return true;
    }
    try {
        writeFileById(s.id, modelTextFor(s.model, s.eol));
        s.synced = lf;
        s.assetId = assetIdOf(s.id);
        setSave(s, 'saved');
        return true;
    } catch (err) {
        if (!getFileById(s.id)) {
            // 文件已经被删了，没什么好写的，也不用吓用户。
            s.gone = true;
            setSave(s, 'saved');
            return true;
        }
        const message = (err as Error).message;
        // 同一次连续失败只弹一次：每次停手都弹的话，改一个没权限写的文件会被提示淹没。
        if (s.saveState !== 'error') {
            toast.warn(t('保存失败：{msg}', {msg: message}));
        }
        setSave(s, 'error', message);
        return false;
    }
};

const schedule = (s: Inner): void => {
    // 键入已经是作品修改，不等防抖成功写回才让离开保护知道。
    if (s.timer === 0) engine.vm.runtime.emitProjectChanged();
    window.clearTimeout(s.timer);
    s.timer = window.setTimeout(() => commit(s), SETTLE_MS);
    setSave(s, 'saving');
};

/** 把所有没落地的改动写进 VM（保存作品、关页面、截快照之前调）。 */
export const flushAll = (): void => {
    for (const s of sessions.values()) {
        if (s.timer !== 0) {
            commit(s);
        }
    }
};

/* 外部改动 ---------------------------------------------------------------- */

/**
 * 用最小改动把 model 对齐到 `lf`。保留光标、选区、折叠和撤销栈（编辑进撤销栈，可以撤回这次外部改动）。
 * 返回有没有改。
 */
const align = (s: Inner, lf: string): boolean => {
    s.muted = true;
    try {
        return alignModel(s.model, lf);
    } finally {
        s.muted = false;
    }
};

/*
 * VM 里的文件变了（任何来源，包括我们自己刚写的）。
 *
 * 自己写的那一次，VM 里的内容和 model 一样，什么都不做；本地还有没写出去的改动时也不动 model
 * （用户刚打的字比外面的新）；协作开着时以 Y.Text 为准（对方的改动已经走 Y.Text 进了 model）。
 */
const onVmChanged = (): void => {
    for (const s of sessions.values()) {
        const file = getFileById(s.id);
        if (!file) {
            s.gone = true;
            continue;
        }
        s.gone = false;
        s.fileName = file.fileName;
        if (file.dataFormat !== s.dataFormat) {
            s.dataFormat = file.dataFormat;
            // 改后缀（.txt → .js 之类）：打开着的 model 跟着换语言，id 不变所以标签 / 窗口不用重开。
            void import('./monaco').then(async m => {
                const monaco = await m.loadMonaco();
                if (!s.model.isDisposed()) {
                    const language = languageFor(file.dataFormat, monaco);
                    if (language === 'javascript') {
                        m.ensureScratchTypes(monaco);
                    }
                    monaco.editor.setModelLanguage(s.model, language);
                }
            });
            // 协作的逐字绑定只对文本后缀有意义：换成文本后缀时补绑，换成二进制时拆掉。
            if (s.refs > 0) {
                s.unbindCollab?.();
                s.unbindCollab = null;
                s.boundDoc = null;
                bindCollab(s);
            }
        }
        if (s.timer !== 0 || s.unbindCollab) {
            continue;
        }
        const assetId = assetIdOf(s.id);
        if (assetId && assetId === s.assetId) {
            continue;
        }
        const raw = readFileById(s.id);
        const lf = toLf(raw);
        s.assetId = assetId;
        if (lf === s.model.getValue()) {
            s.synced = lf;
            continue;
        }
        align(s, lf);
        s.synced = lf;
        if (lf.includes('\n')) {
            s.eol = detectEol(raw);
        }
        setSave(s, 'saved');
        notify();
    }
};

let wired = false;
const wire = (): void => {
    if (wired) {
        return;
    }
    wired = true;
    engine.vm.runtime?.on?.('GANDI_ASSET_UPDATE', onVmChanged);
    engine.vm.runtime?.on?.('GANDI_ASSET_UPDATE_FROM_SERVER', onVmChanged);
    engine.vm.on?.('PROJECT_LOADED', onVmChanged);
    // 协作开始 / 结束 / 重连换了文档：已经挂着的会话重新绑。
    onCollabState(() => {
        for (const s of sessions.values()) {
            if (s.refs > 0) {
                bindCollab(s);
            }
        }
    });
};

/* 协作 -------------------------------------------------------------------- */

const bindCollab = (s: Inner): void => {
    const doc = collabSync()?.doc ?? null;
    if (s.unbindCollab && doc === s.boundDoc) {
        return;
    }
    s.unbindCollab?.();
    s.unbindCollab = null;
    s.boundDoc = null;
    if (!doc || !isTextExtension(s.dataFormat) || s.model.isDisposed()) {
        return;
    }
    s.boundDoc = doc;
    s.unbindCollab = bindMonaco(s.model, fileText(doc, s.id), toLf(readFileById(s.id)),
        () => !canEdit('edit.code'));
};

/* 获取 / 释放 -------------------------------------------------------------- */

const trimIdle = (): void => {
    const idle = [...sessions.values()].filter(s => s.refs === 0);
    // Map 按插入顺序，最早的先释放。
    for (const s of idle.slice(0, Math.max(0, idle.length - KEEP_IDLE_MAX))) {
        destroy(s);
    }
};

const destroy = (s: Inner): void => {
    commit(s);
    window.clearTimeout(s.idleTimer);
    s.unbindCollab?.();
    s.unbindCollab = null;
    s.subscription.dispose();
    s.model.dispose();
    sessions.delete(s.id);
    notify();
};

/**
 * 取一个文件的会话（没有就建）。打开了就要 `releaseSession`。
 * 文件不存在、或者后缀不是文本，返回 null。
 *
 * `monaco` 要先加载好（`loadMonaco()`）：model 是它建的。
 */
export const acquireSession = (monaco: typeof import('monaco-editor'), id: string): FileSession | null => {
    wire();
    const file = getFileById(id);
    if (!file || !isTextExtension(file.dataFormat)) {
        return null;
    }
    let s = sessions.get(id);
    if (!s) {
        const raw = readFileById(id);
        const {model, eol} = createModelFor(monaco, {
            id, fileName: file.fileName, dataFormat: file.dataFormat, text: raw,
            defaultTabSize: getSettings().fileTabSize
        });
        const created: Inner = {
            id, model, eol, fileName: file.fileName, dataFormat: file.dataFormat,
            refs: 0, saveState: 'saved', saveError: '', viewState: null,
            timer: 0, muted: false, unbindCollab: null, boundDoc: null, idleTimer: 0, synced: model.getValue(), assetId: assetIdOf(id), gone: false,
            subscription: {dispose: () => undefined}
        };
        created.subscription = model.onDidChangeContent(() => {
            // 换行符被改成了别的（Monaco 的命令、整篇 setValue 都可能）：改回 LF，偏移才和 Y.Text 对得上。
            if (model.getEOL() !== '\n') {
                model.setEOL(monaco.editor.EndOfLineSequence.LF);
            }
            // 协作里别人的改动也走这里：和以前一样，每个在编辑的人都往 VM 写一份。
            if (!created.muted) {
                schedule(created);
            }
        });
        sessions.set(id, created);
        s = created;
    } else {
        // 重新放到 Map 末尾：最近用过的最后才被释放。
        sessions.delete(id);
        sessions.set(id, s);
    }
    window.clearTimeout(s.idleTimer);
    s.refs += 1;
    bindCollab(s);
    notify();
    trimIdle();
    return s;
};

/** 视图不再看这个文件。最后一个视图走了：立刻写回，过一会儿释放 model。 */
export const releaseSession = (id: string): void => {
    const s = sessions.get(id);
    if (!s || s.refs === 0) {
        return;
    }
    s.refs -= 1;
    if (s.refs > 0) {
        notify();
        return;
    }
    commit(s);
    s.unbindCollab?.();
    s.unbindCollab = null;
    s.boundDoc = null;
    window.clearTimeout(s.idleTimer);
    s.idleTimer = window.setTimeout(() => {
        if (s.refs === 0 && sessions.get(id) === s) {
            destroy(s);
        }
    }, KEEP_IDLE_MS);
    notify();
};

export const saveViewState = (id: string, state: MonacoEditor.ICodeEditorViewState | null): void => {
    const s = sessions.get(id);
    if (s && state) {
        s.viewState = state;
    }
};

export const takeViewState = (id: string): MonacoEditor.ICodeEditorViewState | null =>
    sessions.get(id)?.viewState ?? null;

/** 这个文件的 model（没有会话就是 null）。 */
export const getModel = (id: string): MonacoEditor.ITextModel | null => sessions.get(id)?.model ?? null;

/** 作品换了（打开别的作品）：旧作品的文件 id 全作废，释放所有没人看的会话。 */
export const dropIdleSessions = (): void => {
    for (const s of [...sessions.values()]) {
        if (s.refs === 0) {
            destroy(s);
        }
    }
};

/*
 * 保存之前、关页面之前，把没落地的改动写掉。
 *
 * 保存作品的快捷键（Ctrl+S）在 App 里是 window 上的捕获监听，它一开始存就取快照：这里的监听必须排在它前面，
 * 所以注册在模块加载时（比 App 的 effect 早）。`flushEditors` 是造型编辑器共用的「存盘前先喊一声」入口，
 * 导出文件、存还原点都会走它。
 */
if (typeof window !== 'undefined') {
    window.addEventListener('keydown', event => {
        if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey &&
            event.key.toLowerCase() === 's') {
            flushAll();
        }
    }, true);
    window.addEventListener('beforeunload', flushAll);
    window.addEventListener('pagehide', flushAll);
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') {
            flushAll();
        }
    });
    onFlushRequest(flushAll);
    onPendingEdits(() => [...sessions.values()].some(s =>
        !s.gone && (s.saveState === 'error' || s.model.getValue() !== s.synced)));
    engine.vm.on?.('PROJECT_LOADED', dropIdleSessions);
}
