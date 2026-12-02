import React, {memo, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {EntryArt, dimsOf, formatSize, icons, soundInfoOf, typeLabelOf} from './bits';
import {folderBase} from './folders';
import {usageBaseName} from './library';
import {thumbUrl} from './thumbs';
import type {EntryView, Usage} from './useLibrary';
import {t as i18nT} from '@/i18n';

/**
 * 右侧详情：大预览、名字、几行属性、「被 N 处使用」、底部一排动作。
 * 多选时换成 `LibraryMultiDetails`：「已选 N 项」加一排批量动作。
 *
 * 宽面板里贴在右边；面板窄于 900 时同一个组件塞进 portal 弹层（LibraryPanel 负责）。
 *
 * **进场动画只在条目真的换了时放。** 从前是 `key={entry.id}` + 无条件的 `.lib-side-in`：
 * key 一换就是整块重挂，CSS 动画跟着重放 —— 而只要有任何一件事让这一块被拆了重建
 * （浮窗里最典型：面板宽度在 900 上下反复横跳，详情整列一会儿挂一会儿卸），120ms 的淡入
 * 就会每帧重放一次，看上去就是「鼠标一动详情栏狂闪」。现在不靠重挂：ref 记住上一次画的
 * 是谁，真换了人才拿 WAAPI 放一次淡入；组件本身 memo 过（回调都是 LibraryPanel 那边稳定
 * 的引用，否则 memo 一次也命不中），父面板重渲染不再连累它。
 */

export interface LibraryDetailsProps {
    entry: EntryView;
    usages: Usage[];
    currentSceneId: string | null;
    /** 正在替换文件：替换键灰掉。 */
    replacing: boolean;
    /** 每次「查看引用」+1，用法列表闪一下。 */
    flash: number;
    playing: boolean;
    onRename: (name: string) => void;
    onLocate: (u: Usage) => void;
    onUseInMenu: (e: React.MouseEvent) => void;
    onReplace: () => void;
    onExport: () => void;
    onOpen: () => void;
    onDelete: () => void;
    onTogglePlay: () => void;
}

const LibraryDetails: React.FC<LibraryDetailsProps> = ({
    entry, usages, currentSceneId, replacing, flash, playing,
    onRename, onLocate, onUseInMenu, onReplace, onExport, onOpen, onDelete, onTogglePlay
}) => {
    const [name, setName] = useState(entry.name);
    const input = useRef<HTMLInputElement>(null);
    /*
     * 别人改了名（另一处 rename、换作品）要跟上；正在编辑时不抢 —— 但换了条目一定要跟，
     * 这一块不再靠 key 重挂，输入框里留着上一个条目的名字就成了改错人。
     */
    const shownId = useRef(entry.id);
    useEffect(() => {
        if (shownId.current !== entry.id || document.activeElement !== input.current) {
            shownId.current = entry.id;
            setName(entry.name);
        }
    }, [entry.id, entry.name]);

    /*
     * 换了人才淡入一下。
     *
     * 用 WAAPI 而不是那个 `.lib-side-in` 类：CSS 动画只有在元素重挂、或者类被摘掉再戴上
     * 时才会重放，而「重挂」正是要躲开的那件事，「摘了再戴」又得多一次渲染，中途还会把
     * 正在放的动画切断。`animate()` 说放就放，跟渲染次数无关。
     */
    const box = useRef<HTMLDivElement>(null);
    const lastId = useRef<string | null>(null);
    useLayoutEffect(() => {
        if (lastId.current === entry.id) {
            return;
        }
        lastId.current = entry.id;
        box.current?.animate([{opacity: 0}, {opacity: 1}], {duration: 120, easing: 'ease'});
    }, [entry.id]);

    const [flashing, setFlashing] = useState(false);
    useEffect(() => {
        if (!flash) {
            return undefined;
        }
        setFlashing(true);
        const t = window.setTimeout(() => setFlashing(false), 700);
        return () => window.clearTimeout(t);
    }, [flash]);

    const commit = (): void => {
        const next = name.trim();
        if (!next) {
            setName(entry.name);
            return;
        }
        if (next !== entry.name) {
            onRename(next);
        }
    };

    const isFile = entry.type === 'file';
    const isScript = entry.type === 'script';
    const isParticle = entry.type === 'particle';
    const isImage = entry.type === 'image';
    const dims = isImage ? dimsOf(entry) : null;
    const soundInfo = entry.type === 'sound' ? soundInfoOf(entry) : null;
    const previewUrl = isImage ? thumbUrl(entry) : null;
    // 片段没有「用法」，它的打开就是放进当前工作区；替换文件对它也没有意义。
    const openLabel = isFile ?
        i18nT('在文件编辑器中打开') : isParticle ? i18nT('在粒子编辑器中打开') :
        (isScript ?
            i18nT('放进工作区') :
            (usages.length === 0 ?
                i18nT('应用到当前角色并打开') :
                (isImage ? i18nT('在画板中打开') : i18nT('在声音编辑器中打开'))));

    return (
        <div ref={box} className="lib-side">
            <div className={`lib-preview is-${entry.type}`}>
                <EntryArt entry={entry} seen />
                {entry.type === 'sound' && !entry.broken && !entry.pending ? (
                    <button
                        type="button"
                        className="lib-preview-play"
                        title={playing ? i18nT('停止') : i18nT('试听')}
                        aria-label={playing ? i18nT('停止') : i18nT('试听')}
                        onClick={onTogglePlay}
                    >{playing ? icons.stop : icons.play}</button>
                ) : null}
            </div>
            <input
                ref={input}
                className="lib-side-name"
                value={name}
                aria-label={i18nT('名字')}
                spellCheck={false}
                onChange={e => setName(e.target.value)}
                onBlur={commit}
                onKeyDown={e => {
                    // 面板根的键盘表不该看见这些。
                    e.stopPropagation();
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        commit();
                        input.current?.blur();
                    } else if (e.key === 'Escape') {
                        e.preventDefault();
                        setName(entry.name);
                        input.current?.blur();
                    }
                }}
            />
            <div className="lib-kvs">
                <div className="lib-kv"><span>{i18nT('类型')}</span><span>{typeLabelOf(entry)}</span></div>
                {dims ? <div className="lib-kv"><span>{i18nT('尺寸')}</span><span>{dims}</span></div> : null}
                {soundInfo ? <div className="lib-kv"><span>{i18nT('时长')}</span><span>{soundInfo}</span></div> : null}
                {isParticle ? null : <div className="lib-kv">
                    <span>{i18nT('大小')}</span>
                    <span>{entry.pending ? i18nT('未下载') : (entry.broken ? i18nT('缺失') : formatSize(entry.size))}</span>
                </div>}
                {!isFile && !isParticle ? (
                    <div className="lib-kv">
                        <span>{i18nT('位置')}</span>
                        <span title={entry.folder || undefined}>{entry.folder ? folderBase(entry.folder) : ''}</span>
                    </div>
                ) : null}
            </div>
            {!isFile && !isParticle ? (
                <div className={`lib-uses-block${flashing ? ' is-flash' : ''}`}>
                    <div className="lib-uses-head">
                        <b>{usages.length ? i18nT('被 {length} 处使用', {length: usages.length}) : i18nT('未使用')}</b>
                    </div>
                    {usages.map(u => {
                        const elsewhere = u.sceneId && currentSceneId && u.sceneId !== currentSceneId;
                        const shownName = u.isStage ? i18nT('舞台') : u.targetName;
                        return (
                            <button
                                key={`${u.targetId}:${u.kind}:${u.itemId || u.index}`}
                                type="button"
                                className="lib-use"
                                title={`${shownName} · ${u.name}${elsewhere ? `（${u.sceneName ?? ''}）` : ''}`}
                                onClick={() => onLocate(u)}
                            >
                                <span className={`lib-use-thumb is-${entry.type}`}>
                                    {previewUrl ? <img src={previewUrl} alt="" /> : icons.note}
                                </span>
                                <span className="lib-use-name">{shownName} · {usageBaseName(u.name)}</span>
                                {elsewhere ? <span className="lib-use-where">{u.sceneName}</span> : null}
                            </button>
                        );
                    })}
                </div>
            ) : null}
            <div className="lib-actions">
                {!isFile && !isParticle ? (
                    <button type="button" className="lib-btn" onClick={onUseInMenu}>
                        {/* 片段加到角色 = 把这段积木放进它的工作区，说法跟着变。 */}
                        <span>{isScript ? i18nT('添加到角色…') : i18nT('应用到角色…')}</span>
                    </button>
                ) : null}
                {/*
                  * 打开单独占一行：它的名字最长（「用到当前角色并打开」九个字），跟别的
                  * 挤在一行里只会被省略号吃掉半截。文件那两件事排在下面一行。
                  */}
                <button
                    type="button"
                    className="lib-btn"
                    disabled={!isFile && !isScript && (entry.broken || entry.pending)}
                    onClick={onOpen}
                ><span>{openLabel}</span></button>
                <div className="lib-btn-row">
                    {!isFile && !isScript && !isParticle ? (
                        <button
                            type="button"
                            className="lib-btn"
                            disabled={replacing}
                            onClick={onReplace}
                        ><span>{replacing ? i18nT('替换中…') : i18nT('替换文件')}</span></button>
                    ) : null}
                    {isParticle ? null : <button
                        type="button"
                        className="lib-btn"
                        title={i18nT('将原文件保存到本地')}
                        disabled={!isFile && !isScript && (entry.broken || entry.pending)}
                        onClick={onExport}
                    ><span>{i18nT('导出')}</span></button>}
                </div>
                <button type="button" className="lib-btn is-danger" onClick={onDelete}>
                    <span>{i18nT('删除')}</span>
                </button>
            </div>
        </div>
    );
};

/*
 * memo：父面板每重渲染一次就重画整块详情（大预览要问一次缩略图 URL、用法列表要重排）
 * 没有意义 —— 传进来的东西没变时它画出来的字节一模一样。
 */
export default memo(LibraryDetails);

/* ---- 多选 ------------------------------------------------------------------- */

export interface LibraryMultiDetailsProps {
    /** 选中的条目，按当前显示顺序。 */
    entries: EntryView[];
    /** 有多少张图片、多少段声音 —— 「用到角色」只对这两类有意义。 */
    onUseInMenu: (e: React.MouseEvent) => void;
    onMoveMenu: (e: React.MouseEvent) => void;
    onExport: () => void;
    onDelete: () => void;
}

/** 列几条就够看清选中的是哪些；再多只报数。 */
const MULTI_ROWS = 8;

const LibraryMultiDetails: React.FC<LibraryMultiDetailsProps> = ({
    entries, onUseInMenu, onMoveMenu, onExport, onDelete
}) => {
    const images = entries.filter(e => e.type === 'image').length;
    const sounds = entries.filter(e => e.type === 'sound').length;
    // 只读投影没有条目可搬、也加不进角色，只能删。
    const movable = images + sounds;
    const parts: string[] = [];
    if (images) {
        parts.push(i18nT('{images} 张图片', {images}));
    }
    if (sounds) {
        parts.push(i18nT('{sounds} 段声音', {sounds}));
    }
    if (entries.length - movable > 0) {
        parts.push(i18nT('{p} 个文件', {p: entries.length - movable}));
    }
    return (
        <div className="lib-side">
            <div className="lib-multi-head">
                <b>{i18nT('已选 {length} 项', {length: entries.length})}</b>
                {parts.length ? <span>{parts.join(' · ')}</span> : null}
            </div>
            <div className="lib-multi-list">
                {entries.slice(0, MULTI_ROWS).map(e => (
                    <div key={e.id} className="lib-multi-row" title={e.name}>
                        <span className={`lib-use-thumb is-${e.type}`}>
                            <EntryArt entry={e} seen />
                        </span>
                        <span className="lib-use-name">{e.name}</span>
                    </div>
                ))}
                {entries.length > MULTI_ROWS ? (
                    <div className="lib-multi-more">{i18nT('等 {length} 项', {length: entries.length})}</div>
                ) : null}
            </div>
            <div className="lib-actions">
                <button type="button" className="lib-btn" disabled={!movable} onClick={onUseInMenu}>
                    <span>{i18nT('应用到角色…')}</span>
                </button>
                <button type="button" className="lib-btn" disabled={!movable} onClick={onMoveMenu}>
                    <span>{i18nT('移动到文件夹…')}</span>
                </button>
                <button type="button" className="lib-btn" title={i18nT('打包为 zip 并保存到本地')} onClick={onExport}>
                    <span>{i18nT('导出 {length} 项', {length: entries.length})}</span>
                </button>
                <button type="button" className="lib-btn is-danger" onClick={onDelete}>
                    <span>{i18nT('删除 {length} 项', {length: entries.length})}</span>
                </button>
            </div>
        </div>
    );
};

export const LibraryMulti = memo(LibraryMultiDetails);
