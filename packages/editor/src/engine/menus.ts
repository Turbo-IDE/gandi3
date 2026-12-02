import {createElement} from 'react';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import {comboFor, readable} from '@/ui/keymap';
import {Icon} from './icons';
import type {IconName} from './icons';
import type {Anchor} from './types';
import {t, tm} from '@/i18n';

/**
 * 装配编辑器的右键菜单：画布上和大纲里用同一个 builder。
 *
 *     setMenu({x, y, items: buildMenu('item', {name, locked, on, ..., rename: () => …})});
 *
 * 三种菜单：
 * - `item`：在一件（灯 / 发射器 / 碰撞体）上
 * - `anchor`：在一个挂点上
 * - `blank`：画布空白处
 *
 * `ctx` 里全是状态和回调，接线时由 RigEditor 提供；这里不 import RigEditor，也不碰数据。
 * 每项右边的 hint 是这条命令现在绑的键（keymap 的 comboFor），改了键菜单跟着变；没绑的不写。
 * 危险的那项（删除）永远最后、红色。
 */

export interface ItemMenuCtx {
    name: string;
    locked: boolean;
    on: boolean;
    /** 挂在挂点上了没有（决定「挂到最近挂点」还是「解开」）。 */
    attached: boolean;
    /** 有挂点可挂（没有挂点时「挂到最近挂点」灰掉）。 */
    hasAnchors: boolean;
    /** 剪贴板里有东西。 */
    canPaste: boolean;
    /** 已经在最前 / 最后（对应项灰掉）。 */
    isFront?: boolean;
    isBack?: boolean;
    /** 选中了不止一件：改名不可用。 */
    many?: boolean;
    rename: () => void;
    copy: () => void;
    paste: () => void;
    duplicate: () => void;
    attach: () => void;
    detach: () => void;
    toFront: () => void;
    toBack: () => void;
    lock: (locked: boolean) => void;
    toggleOn: (on: boolean) => void;
    resetDefaults: () => void;
    focus: () => void;
    remove: () => void;
}

export interface AnchorMenuCtx {
    name: string;
    mode: Anchor['mode'];
    rename: () => void;
    setMode: (mode: Anchor['mode']) => void;
    /** 逐帧挂点：把这一帧的位置写到所有帧。 */
    copyToAllFrames: () => void;
    remove: () => void;
}

export interface BlankMenuCtx {
    /** 注册了的工具（按工具条顺序）。 */
    tools: ReadonlyArray<{id: string; label: string; icon?: string; tint?: string}>;
    canPaste: boolean;
    addTool: (toolId: string) => void;
    addAnchor: () => void;
    pasteHere: () => void;
    selectAll: () => void;
    fitAll: () => void;
    zoom100: () => void;
}

export type MenuCtx = ItemMenuCtx | AnchorMenuCtx | BlankMenuCtx;

const MODE_LABEL: Record<Anchor['mode'], string> = {
    fixed: tm('固定'),
    perFrame: tm('逐帧'),
    center: tm('跟随旋转中心')
};

/** 这条命令现在绑的键，没绑就不写。 */
const hintOf = (commandId: string): string | undefined => {
    const combo = comboFor(commandId);
    return combo ? readable(combo) : undefined;
};

const icon = (name: IconName): ContextMenuItem['icon'] => createElement(Icon, {icon: name});

const itemMenu = (c: ItemMenuCtx): ContextMenuItem[] => [
    {label: t('重命名…'), disabled: !!c.many, onClick: c.rename},
    // 全编辑器一个叫法：放进剪贴板的是「复制」，原地多出一份的是「创建副本」
    {label: t('复制'), icon: icon('duplicate'), hint: hintOf('engine.copy'), border: true, onClick: c.copy},
    {label: t('粘贴'), hint: hintOf('engine.paste'), disabled: !c.canPaste, onClick: c.paste},
    {label: t('创建副本'), hint: hintOf('engine.duplicate'), onClick: c.duplicate},
    // 挂点不再能新建；老作品里已经挂着的，留一个「解开」
    ...(c.attached ? [{label: t('解开挂点'), icon: icon('anchor'), border: true, onClick: c.detach}] : []),
    {label: t('置前'), disabled: !!c.isFront, onClick: c.toFront},
    {label: t('置后'), disabled: !!c.isBack, onClick: c.toBack},
    c.locked
        ? {label: t('解锁'), icon: icon('unlock'), border: true, onClick: () => c.lock(false)}
        : {label: t('锁定'), icon: icon('lock'), border: true, onClick: () => c.lock(true)},
    c.on
        ? {label: t('关', {_: '开关'}), icon: icon('eyeOff'), onClick: () => c.toggleOn(false)}
        : {label: t('开', {_: '开关'}), icon: icon('eye'), onClick: () => c.toggleOn(true)},
    {label: t('恢复默认'), icon: icon('reset'), onClick: c.resetDefaults},
    {label: t('聚焦'), icon: icon('focus'), hint: hintOf('engine.focus'), onClick: c.focus},
    {label: t('删除'), hint: hintOf('engine.delete'), dangerous: true, border: true, onClick: c.remove}
];

const anchorMenu = (c: AnchorMenuCtx): ContextMenuItem[] => {
    const modes: ContextMenuItem[] = (['fixed', 'perFrame', 'center'] as const).map(m => ({
        label: t(MODE_LABEL[m]),
        hint: c.mode === m ? '✓' : undefined,
        disabled: c.mode === m,
        onClick: () => c.setMode(m)
    }));
    return [
        {label: t('重命名…'), onClick: c.rename},
        {label: t('位置'), icon: icon('pin'), border: true, children: modes},
        {label: t('复制到所有帧'), disabled: c.mode !== 'perFrame', onClick: c.copyToAllFrames},
        {label: t('删除'), hint: hintOf('engine.delete'), dangerous: true, border: true, onClick: c.remove}
    ];
};

const blankMenu = (c: BlankMenuCtx): ContextMenuItem[] => [
    {
        label: t('在此添加'),
        disabled: c.tools.length === 0,
        children: c.tools.map(tool => ({
            label: tool.label,
            icon: tool.icon ? createElement(Icon, {icon: tool.icon, fallback: tool.label}) : undefined,
            hint: hintOf(`engine.tool.${tool.id}`),
            onClick: () => c.addTool(tool.id)
        }))
    },
    {label: t('粘贴至此处'), hint: hintOf('engine.paste'), disabled: !c.canPaste, border: true, onClick: c.pasteHere},
    {label: t('全选'), hint: hintOf('engine.selectAll'), border: true, onClick: c.selectAll},
    {label: t('适应全部'), hint: hintOf('engine.fitAll'), onClick: c.fitAll},
    {label: '100%', hint: hintOf('engine.zoom100'), onClick: c.zoom100}
];

export function buildMenu (kind: 'item', ctx: ItemMenuCtx): ContextMenuItem[];
export function buildMenu (kind: 'anchor', ctx: AnchorMenuCtx): ContextMenuItem[];
export function buildMenu (kind: 'blank', ctx: BlankMenuCtx): ContextMenuItem[];
export function buildMenu (kind: 'item' | 'anchor' | 'blank', ctx: MenuCtx): ContextMenuItem[] {
    switch (kind) {
    case 'item':
        return itemMenu(ctx as ItemMenuCtx);
    case 'anchor':
        return anchorMenu(ctx as AnchorMenuCtx);
    default:
        return blankMenu(ctx as BlankMenuCtx);
    }
}
