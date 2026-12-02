import React, {useEffect} from 'react';
import SharedMenu, {type ContextMenuItem} from '@/ui/ContextMenu';
import {findNode} from '../model/doc';
import {canClip, canReleaseCompound, hasClip, hasText} from '../model/commands';
import {Editor} from './useEditor';
import {t} from '@/i18n';
import {comboFor, readable} from '@/ui/keymap';

const keyHint = (id: string): string | undefined => {
    const combo = comboFor(id);
    return combo ? readable(combo) : undefined;
};

/**
 * 右键菜单。
 *
 * 快捷键都有了，但快捷键是给已经知道有这功能的人用的。右键菜单是另一半：它把
 * 「这里能做什么」摊开来，顺带把快捷键教给人 —— 所以每一项后面都写着键。
 *
 * 这里只管「有哪些项」。卡片本身是全编辑器共用的那一张（ui/ContextMenu）：样子、键盘、
 * 夹回视口、装不下时滚动都在那边，画板不再另画一套。
 */

export interface Item {
    label: string;
    keys?: string;
    run: () => void;
    off?: boolean;
    /** 上面画一条分隔线。 */
    apart?: boolean;
    /** 会删东西的项，红字。 */
    danger?: boolean;
}

const ContextMenu: React.FC<{
    editor: Editor;
    at: {x: number; y: number} | null;
    onClose: () => void;
    /** 「替换颜色…」：浮层由画板开，菜单只管喊一声。 */
    onReplaceColour?: () => void;
    /**
     * 排在最前面的几项。图层列表里右键用它加「重命名」「隐藏」「锁定」—— 这几件只在
     * 指着某一层的时候有意义，画布上右键不给。
     */
    extra?: Item[];
}> = ({editor, at, onClose, onReplaceColour, extra}) => {
    /*
     * 在画布上滚一下就收起来 —— 滚轮是缩放画布，一个跟不上画布的菜单比没有还糟。
     * 在菜单自己身上滚不算（装不下一屏时它要滚）。
     *
     * 按下也自己听一遍 pointerdown：共用的卡片听的是 mousedown，而画布在 pointerdown 里
     * preventDefault，后面那个 mousedown 根本不来，点画布就收不掉菜单。
     */
    useEffect(() => {
        if (!at) {
            return;
        }
        const close = (e: Event): void => {
            if (e.target instanceof Element && e.target.closest('[data-context-menu]')) {
                return;
            }
            onClose();
        };
        window.addEventListener('pointerdown', close, true);
        window.addEventListener('wheel', close);
        return () => {
            window.removeEventListener('pointerdown', close, true);
            window.removeEventListener('wheel', close);
        };
    }, [at, onClose]);

    if (!at) {
        return null;
    }

    const some = editor.selection.length > 0;
    const many = editor.selection.length > 1;
    const hasGroup = editor.selection.some(id => {
        const node = findNode(editor.doc, id);
        return node?.kind === 'group';
    });
    const allPaths = some && editor.selection.every(id =>
        findNode(editor.doc, id)?.kind === 'path');
    const clippable = canClip(editor.doc, editor.selection);
    const clipped = hasClip(editor.doc, editor.selection);
    const compoundable = many && allPaths;
    const compound = canReleaseCompound(editor.doc, editor.selection);

    // 选了一项之后收菜单是共用卡片的事（先收、再做），这里只把动作包成不带参数的函数。
    const run = (fn: () => void) => (): void => fn();

    const items: Item[] = [
        ...(extra ?? []),
        // 全编辑器一个叫法：进剪贴板的是「复制」（Ctrl+C），原地多出一份的是「创建副本」（Ctrl+D）。
        {
            label: t('复制'), keys: 'Ctrl C', off: !some,
            apart: Boolean(extra?.length), run: run(() => editor.copy(false))
        },
        {label: t('剪切'), keys: 'Ctrl X', off: !some, run: run(() => editor.copy(true))},
        {label: t('粘贴'), keys: 'Ctrl V', run: run(editor.pasteCopied)},
        {
            label: t('创建副本'), keys: keyHint('paint.vec.duplicate'), off: !some,
            run: run(editor.duplicateSelection)
        },
        {
            label: t('编组'), keys: keyHint('paint.vec.group'), off: !some, apart: true,
            run: run(editor.groupSelection)
        },
        {
            label: t('取消编组'), keys: keyHint('paint.vec.ungroup'), off: !hasGroup,
            run: run(editor.ungroupSelection)
        },
        {
            label: t('复合路径'), keys: keyHint('paint.vec.compound'), off: !compoundable,
            run: run(editor.compoundSelection)
        },
        ...(compound ? [{
            label: t('释放复合路径'), keys: keyHint('paint.vec.releaseCompound'),
            run: run(editor.uncompoundSelection)
        }] : []),
        {
            label: t('剪切蒙版'), keys: keyHint('paint.vec.clip'), off: !clippable,
            run: run(editor.clipSelection)
        },
        ...(clipped ? [{
            label: t('释放剪切蒙版'), keys: keyHint('paint.vec.releaseClip'),
            run: run(editor.unclipSelection)
        }] : []),
        ...(hasText(editor.doc, editor.selection) ? [{
            label: t('转为轮廓'), keys: keyHint('paint.vec.outline'),
            run: run(editor.textToPathSelection)
        }] : []),
        // 换的是整张造型里的这个颜色，跟选没选中无关；多张一起换在造型条的右键菜单里。
        ...(onReplaceColour ? [{
            label: t('替换颜色…'), apart: true,
            run: run(onReplaceColour)
        }] : []),
        {
            label: t('移到最前'), keys: keyHint('paint.vec.bringFront'), off: !some, apart: true,
            run: run(() => editor.reorderSelection('front'))
        },
        {
            label: t('往前一层'), keys: keyHint('paint.vec.bringForward'), off: !some,
            run: run(() => editor.reorderSelection('forward'))
        },
        {
            label: t('往后一层'), keys: keyHint('paint.vec.sendBackward'), off: !some,
            run: run(() => editor.reorderSelection('backward'))
        },
        {
            label: t('移到最后'), keys: keyHint('paint.vec.sendBack'), off: !some,
            run: run(() => editor.reorderSelection('back'))
        },
        {
            label: t('删除'), keys: 'Delete', off: !some, apart: true, danger: true,
            run: run(editor.deleteSelection)
        }
    ];

    const menu = {
        x: at.x,
        y: at.y,
        /*
         * 没选中任何东西时，只留用得上的：整排灰着的复制、编组、层序等是噪音，
         * 选中了东西之后它们才有话说，那时个别不可用的照旧置灰不隐藏。
         */
        items: items.filter(item => some || !item.off).map((item, i): ContextMenuItem => ({
            label: item.label,
            hint: item.keys,
            disabled: item.off,
            // 第一项上面没东西可分。
            border: item.apart && i > 0,
            dangerous: item.danger,
            onClick: item.run
        }))
    };

    // 共用的卡片自己 portal 到 body（抽屉卡片带 backdrop-filter，挂在里面会被它裁掉）。
    return <SharedMenu menu={menu} onClose={onClose} />;
};

export default ContextMenu;
