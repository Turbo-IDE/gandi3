import React, {useSyncExternalStore} from 'react';
import {FILE_ICON_PRESETS, resolveFileIcons, type FileIconPreset} from '@/themes/model';
import {currentTheme, subscribeThemes} from '@/themes/store';
import type {FileKind} from './gandiFiles';
import {glyphOf, glyphSymbols, slotOfFile, type IconSlot} from './icons/glyphs';
import {SPRITE} from './icons/sprite';
import {EXT_ICON, FALLBACK_ICON, KIND_ICON, LIGHT_ICON, NAME_ICON} from './icons/map';
import './icons/folders.css';
import './file-icon.css';

/**
 * 文件树里的图标，文件页签、文件搜索、路径条也走它。
 *
 * 画哪一个由当前主题说了算（ThemeDoc.fileIcons）：先看这个图标位有没有单独换过，没有就用主题选的那套预设。
 * 三套预设：线描、实心（icons/glyphs.ts，一份骨架生成两套）、Material（Material Icon Theme 里挑出来的
 * 一小份 sprite，scripts/build-file-icons.mjs 生成，许可见 LICENSES/material-icon-theme.txt）。
 * 换成图的走 `<img>`：主题文件是别人给的，SVG 里的脚本这样跑不起来。
 *
 * 所有 sprite 启动后第一次画图标时往 body 里注入一次，每个图标只是一个 `<use>` 引用。
 */

export interface FileIconProps {
    /** 后缀，小写不带点；不给就从 fileName 里取。 */
    ext?: string;
    /** 完整文件名，`package.json`、`README.md` 这类整名有专属图标。 */
    fileName?: string;
    kind?: FileKind;
    /** 画文件夹：open 是展开态。给了它就不看文件那几项。 */
    folder?: 'open' | 'closed';
    /** 直接说要哪个图标位（积木页、声音、模块这些不是文件的东西）。 */
    slot?: IconSlot;
    /** 边长，像素；不给就是 16，树里由 CSS 按密度定。 */
    size?: number;
}

let injected = false;
export const ensureSprite = (): void => {
    if (injected || typeof document === 'undefined') {
        return;
    }
    injected = true;
    const holder = document.createElement('div');
    holder.id = 'file-icon-sprite';
    holder.setAttribute('aria-hidden', 'true');
    holder.style.cssText = 'position:absolute;width:0;height:0;overflow:hidden';
    // 不能 display:none：实心那套的挖空靠 mask，不渲染的 mask 引用不到。
    holder.innerHTML = `${SPRITE}<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" style="position:absolute">${glyphSymbols()}</svg>`;
    document.body.appendChild(holder);
};

/** Material 那套里一个文件该用哪个图标（sprite 里的 symbol id 是 `fi-` + 返回值）。 */
export const iconNameFor = ({ext, fileName, kind}: Pick<FileIconProps, 'ext' | 'fileName' | 'kind'>): string => {
    if (kind === 'Extension') {
        return KIND_ICON.Extension;
    }
    const base = (fileName ?? '').split('/').pop()!.trim().toLowerCase();
    if (base && NAME_ICON[base]) {
        return NAME_ICON[base];
    }
    let suffix = (ext ?? '').toLowerCase();
    if (!suffix && base) {
        const dot = base.lastIndexOf('.');
        suffix = dot > 0 ? base.slice(dot + 1) : '';
    }
    if (suffix && EXT_ICON[suffix]) {
        return EXT_ICON[suffix];
    }
    if (kind && kind !== 'File' && KIND_ICON[kind]) {
        return KIND_ICON[kind];
    }
    return FALLBACK_ICON;
};

/** 只说了图标位、没有具体文件时（主题工作室的预览），Material 那套拿哪一个代表它。 */
const MATERIAL_OF_SLOT: Partial<Record<IconSlot, string>> = {
    js: 'javascript', ts: 'typescript', py: 'python', json: 'json', shader: 'shader', code: 'html', css: 'css',
    table: 'table', db: 'database', ext: 'extension', image: 'image', video: 'video', cube: '3d', audio: 'audio',
    score: 'audio', md: 'markdown', text: 'document', file: 'file', config: 'settings', font: 'font', zip: 'zip',
    lock: 'lock', sb3: 'sb3', sprite: 'sprite3'
};

/* Material 里没有的（积木页、声音、模块、跨场景、音色）：改版之前的样子，选 Material 就和以前一模一样。 */
const OldPageIcon: React.FC<{root: boolean}> = ({root}) => (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <rect x="4.5" y="1.5" width="4" height="2" rx="0.8" fill="currentColor" />
        <rect x="2" y="3" width="12" height="3.4" rx="1" fill="currentColor" />
        <rect x="2" y="7.3" width="12" height="3.4" rx="1" fill="currentColor" opacity="0.7" />
        <rect x="2" y="11.6" width={root ? 8 : 9} height="3.4" rx="1" fill="currentColor" opacity="0.45" />
        {root ? <circle cx="13" cy="13.3" r="1.6" fill="currentColor" /> : null}
    </svg>
);

const symbolSvg = (id: string): React.ReactElement => (
    <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><use href={`#${id}`} /></svg>
);

const materialIcon = (
    slot: IconSlot, file: Pick<FileIconProps, 'ext' | 'fileName' | 'kind'> | null, style?: React.CSSProperties
): React.ReactElement => {
    if (slot === 'folder' || slot === 'folderOpen') {
        return <span className={`fi fi-folder${slot === 'folderOpen' ? ' is-open' : ''}`} style={style} />;
    }
    if (slot === 'page' || slot === 'pageRoot') {
        return <span className="fi" data-fam="block" data-icon={slot} style={style}><OldPageIcon root={slot === 'pageRoot'} /></span>;
    }
    const name = file ? iconNameFor(file) : MATERIAL_OF_SLOT[slot];
    if (!name) {
        return <span className="fi" data-fam="plain" data-icon={slot} style={style}>{symbolSvg(`gi-line-${slot}`)}</span>;
    }
    const light = LIGHT_ICON[name];
    return (
        <span className={`fi${light ? ' has-light' : ''}`} data-icon={name} style={style}>
            <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
                <use className="fi-d" href={`#fi-${name}`} />
                {light ? <use className="fi-l" href={`#fi-${light}`} /> : null}
            </svg>
        </span>
    );
};

/** 按「这个图标位选了什么」画出来：一套预设的名字，或者一张图。主题工作室的预览也用它。 */
export const iconFor = (
    slot: IconSlot, choice: string, file: Pick<FileIconProps, 'ext' | 'fileName' | 'kind'> | null = null, size?: number
): React.ReactElement => {
    ensureSprite();
    const style = size ? {width: size, height: size} : undefined;
    if (choice === 'material') {
        return materialIcon(slot, file, style);
    }
    if (!(FILE_ICON_PRESETS as readonly string[]).includes(choice)) {
        return <span className="fi fi-img" data-icon={slot} style={style}><img src={choice} alt="" draggable={false} /></span>;
    }
    return <span className="fi" data-fam={glyphOf(slot).fam} data-icon={slot} style={style}>{symbolSvg(`gi-${choice}-${slot}`)}</span>;
};

/* 当前主题的配置。主题一改（拖一下滑块就是一次）doc 就是新对象，只有图标真变了才通知，不然整棵树跟着重画。 */
type IconConfig = {preset: FileIconPreset; slots: Partial<Record<IconSlot, string>>};

let config: IconConfig = resolveFileIcons(currentTheme());
const configListeners = new Set<() => void>();

const sameConfig = (a: IconConfig, b: IconConfig): boolean => {
    const keys = Object.keys(a.slots) as IconSlot[];
    return a.preset === b.preset && keys.length === Object.keys(b.slots).length &&
        keys.every(key => a.slots[key] === b.slots[key]);
};

subscribeThemes(() => {
    const next = resolveFileIcons(currentTheme());
    if (!sameConfig(config, next)) {
        config = next;
        for (const fn of [...configListeners]) {
            fn();
        }
    }
});

/*
 * 换了「文件夹」没换「打开的文件夹」时，展开的也用它：不然只换一张图，文件夹一展开就变回默认的。第一页和积木页同理。
 */
const FALLS_BACK_TO: Partial<Record<IconSlot, IconSlot>> = {folderOpen: 'folder', pageRoot: 'page'};

/** 这个图标位此刻画什么：单独换过的 > 它跟着的那一个换过的 > 预设。 */
export const choiceFor = (slot: IconSlot, {preset, slots}: IconConfig): string => {
    const parent = FALLS_BACK_TO[slot];
    return slots[slot] ?? (parent && slots[parent]) ?? preset;
};

const subscribeConfig = (fn: () => void): (() => void) => {
    configListeners.add(fn);
    return () => {
        configListeners.delete(fn);
    };
};

/** 当前主题选的是不是「实心」那套预设：文件夹自选的图标（folderIcons）跟着它换实心版。 */
export const useSolidPreset = (): boolean => useSyncExternalStore(subscribeConfig, () => config.preset === 'solid');

export const FileIcon: React.FC<FileIconProps> = ({ext, fileName, kind, folder, slot, size}) => {
    const now = useSyncExternalStore(subscribeConfig, () => config);
    const isFile = !slot && !folder;
    const key: IconSlot = slot ?? (folder ? (folder === 'open' ? 'folderOpen' : 'folder') : slotOfFile({ext, fileName, kind}));
    return iconFor(key, choiceFor(key, now), isFile ? {ext, fileName, kind} : null, size);
};

export default FileIcon;
