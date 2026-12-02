/**
 * 文本编辑器自己的右键菜单：剪切 / 复制 / 粘贴 / 全选。
 *
 * Monaco 自带的那张菜单不用：它是另一套样子，条目是「转到定义」「命令面板」这些，没有全选，
 * 而且粘贴在不少浏览器里干脆不出现。真正需要这张菜单的是没有键盘的人（手机、平板）——
 * 那里长按是唯一的入口，四个动作必须都在，而且长得和编辑器里别的菜单一样。
 *
 * 右键和长按走的是同一个入口：Monaco 把两者都归成 `onContextMenu`。
 */
import React, {useEffect, useState} from 'react';
import type {editor as MonacoEditor} from 'monaco-editor';
import ContextMenu, {type ContextMenuItem, type ContextMenuState} from '@/ui/ContextMenu';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';

type Editor = MonacoEditor.ICodeEditor;

/** 选中的字；多光标时一段一行，和 Ctrl+C 拿到的一样。 */
const selectedText = (editor: Editor): string => {
    const model = editor.getModel();
    if (!model) {
        return '';
    }
    return (editor.getSelections() ?? [])
        .filter(sel => !sel.isEmpty())
        .map(sel => model.getValueInRange(sel))
        .join(model.getEOL());
};

const copy = (editor: Editor, thenCut: boolean): void => {
    const text = selectedText(editor);
    const write = navigator.clipboard?.writeText(text);
    if (!text || !write) {
        if (text) {
            toast.warn(t('复制失败'));
        }
        return;
    }
    write.then(() => {
        editor.focus();
        if (!thenCut) {
            return;
        }
        // 写进剪贴板成功了才删：先删的话，写失败这段字就没了。
        const cuts = (editor.getSelections() ?? []).filter(sel => !sel.isEmpty());
        editor.pushUndoStop();
        editor.executeEdits('gandi.editMenu', cuts.map(range => ({range, text: ''})));
        editor.pushUndoStop();
    }).catch(() => toast.warn(t('复制失败')));
};

const paste = (editor: Editor): void => {
    // 没有这个接口（非 https、老浏览器）和用户没点允许，对用户来说是同一件事。
    const read = navigator.clipboard?.readText?.();
    if (!read) {
        toast.warn(t('浏览器未允许读取剪贴板'));
        return;
    }
    read.then(text => {
        editor.focus();
        if (text) {
            // 走 Monaco 自己的粘贴：多光标、缩进整理、撤销一步，都和 Ctrl+V 一样。
            editor.trigger('gandi.editMenu', 'paste', {text});
        }
    }).catch(() => toast.warn(t('浏览器未允许读取剪贴板')));
};

const selectAll = (editor: Editor): void => {
    const model = editor.getModel();
    editor.focus();
    if (model) {
        editor.setSelection(model.getFullModelRange());
    }
};

const itemsFor = (editor: Editor): ContextMenuItem[] => {
    const readOnly = Boolean(editor.getRawOptions().readOnly);
    const nothing = !selectedText(editor);
    return [
        {label: t('剪切'), hint: 'Ctrl+X', disabled: readOnly || nothing, onClick: () => copy(editor, true)},
        {label: t('复制', {_: '剪贴板'}), hint: 'Ctrl+C', disabled: nothing, onClick: () => copy(editor, false)},
        {label: t('粘贴'), hint: 'Ctrl+V', disabled: readOnly, onClick: () => paste(editor)},
        {label: t('全选'), hint: 'Ctrl+A', border: true, onClick: () => selectAll(editor)}
    ];
};

/**
 * 给一个 Monaco 编辑器挂上这张菜单。
 *
 * 编辑器要用 `contextmenu: false` 建，不然 Monaco 自己那张也会弹出来。
 *
 * @param editor 编辑器；还没建好时传 null。
 * @returns 要画出来的菜单（没打开时是 null），放在组件里任何位置都行，它自己 portal 到 body。
 */
export const useEditMenu = (editor: Editor | null): React.ReactNode => {
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    useEffect(() => {
        if (!editor) {
            return undefined;
        }
        const off = editor.onContextMenu(e => {
            // 不拦的话浏览器自己的菜单会盖在上面。
            e.event.preventDefault();
            e.event.stopPropagation();
            setMenu({x: e.event.posx, y: e.event.posy, items: itemsFor(editor)});
        });
        return () => {
            off.dispose();
            setMenu(null);
        };
    }, [editor]);
    return menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null;
};
