import React, {useEffect, useRef, useState} from 'react';
import {Tag, TagInput} from '@/paint2/ui/kit';
import ContextMenu from '@/ui/ContextMenu';
import {ask} from '@/ui/ask';
import {toast} from '@/ui/toast';
import {focusOnClick, itemKeys} from '@/ui/listKeys';
import {t} from '@/i18n';
import {MAX_TAGS, addTag, tagNames, tagUsage, type TilemapStore} from '../api';
import {removeTagOp, renameTagOp} from '../ops';

/**
 * 这个角色自己加的标签，一排小签：点一下干什么由用它的地方定（瓦片设置里是贴上 / 撕掉，
 * 「刷标签」里是选哪一枚来刷）；末尾打字回车加一枚；右键改名、删除，焦点在一枚上时 F2 改名、Delete 删除。
 * 不接双击改名：单击在瓦片设置里是贴上 / 撕掉，双击会先撕再贴。
 *
 * 实心、平台不在这里：那两样是「碰撞」的三选一。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const TagChips: React.FC<{
    spriteId: string;
    target: Any;
    store: TilemapStore;
    /** 第 i 枚现在亮不亮。 */
    isOn: (index: number) => boolean;
    onPick: (index: number) => void;
    /** 新加了一枚（它的下标）。 */
    onAdded?: (index: number) => void;
    /** 删掉了一枚（它原来的下标）：用它的地方记着的下标要跟着挪。 */
    onRemoved?: (index: number) => void;
    /** 悬停时说有几块瓦片带着它。 */
    counts?: boolean;
    disabled?: boolean;
}> = ({spriteId, target, store, isOn, onPick, onAdded, onRemoved, counts, disabled}) => {
    const names = tagNames(store);
    const [renaming, setRenaming] = useState(-1);
    /** 键盘改完名要把焦点还给那一枚：改名时它被换成输入框，记下是第几枚，画回来以后再找。 */
    const [refocus, setRefocus] = useState(-1);
    const row = useRef<HTMLSpanElement>(null);
    useEffect(() => {
        if (refocus >= 0) {
            // 定位点后面的那几枚才是这一排的（同一个容器里前面可能还有别的签）
            let el = row.current?.nextElementSibling ?? null;
            for (let k = 0; el && k < refocus; k++) {
                el = el.nextElementSibling;
            }
            (el as HTMLElement | null)?.focus({preventScroll: true});
            setRefocus(-1);
        }
    }, [refocus]);
    const [menu, setMenu] = useState<{x: number; y: number; index: number} | null>(null);
    const refuse = (): void => {
        toast.error(t('此名称不可用'));
    };
    const remove = async (index: number): Promise<void> => {
        const used = tagUsage(target, store, index);
        if (used > 0 && !(await ask({
            title: t('删除标签「{name}」？', {name: names[index]}),
            body: t('{n} 块瓦片使用此标签。', {n: used}),
            okLabel: t('删除'),
            danger: true
        }))) {
            return;
        }
        removeTagOp(spriteId, target, store, index);
        onRemoved?.(index);
    };
    return (
        <>
            {/* 只是个定位点：找回这一排小签用（这一排没有自己的外层元素） */}
            <span ref={row} hidden />
            {names.map((name, i) => (renaming === i ? (
                <input
                    key={name}
                    className="p2-tag-input"
                    autoFocus
                    defaultValue={name}
                    onFocus={e => e.currentTarget.select()}
                    onBlur={e => {
                        const next = e.currentTarget.value.trim();
                        setRenaming(-1);
                        if (next && next !== name && !renameTagOp(spriteId, target, store, i, next)) {
                            refuse();
                        }
                    }}
                    onKeyDown={e => {
                        e.stopPropagation();
                        if (e.key === 'Enter' || e.key === 'Escape') {
                            if (e.key === 'Escape') {
                                e.currentTarget.value = name;
                            }
                            e.currentTarget.blur();
                            setRefocus(i);
                        }
                    }}
                />
            ) : (
                <Tag
                    key={name}
                    on={isOn(i)}
                    disabled={disabled}
                    title={counts ? t('{n} 块', {n: tagUsage(target, store, i)}) : undefined}
                    onClick={e => {
                        onPick(i);
                        focusOnClick(e);
                    }}
                    onKeyDown={itemKeys({
                        disabled,
                        rename: () => setRenaming(i),
                        remove: () => { remove(i).catch(() => undefined); }
                    })}
                    onContextMenu={e => {
                        e.preventDefault();
                        if (!disabled) {
                            setMenu({x: e.clientX, y: e.clientY, index: i});
                        }
                    }}
                >{name}</Tag>
            )))}
            {names.length < MAX_TAGS ? (
                <TagInput placeholder={t('＋ 新标签')} disabled={disabled} onAdd={name => {
                    const made = addTag(target, store, name);
                    if (made >= 0) {
                        onAdded?.(made);
                    } else {
                        refuse();
                    }
                }} />
            ) : null}
            {menu ? (
                <ContextMenu
                    menu={{
                        x: menu.x,
                        y: menu.y,
                        items: [
                            {label: t('重命名'), hint: 'F2', onClick: () => setRenaming(menu.index)},
                            {label: t('删除'), dangerous: true, border: true, hint: 'Delete', onClick: () => { remove(menu.index).catch(() => undefined); }}
                        ]
                    }}
                    onClose={() => setMenu(null)}
                />
            ) : null}
        </>
    );
};

export default TagChips;
