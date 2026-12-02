import React, {useEffect, useRef, useState} from 'react';

/**
 * 名字那种「回车才算数」的文本框。
 *
 *     <TextRow value={item.name} onCommit={v => store.set({name: v}, {key: 'name'})} placeholder="名字" />
 *
 * - `value`：外面的真值。它变了、而框没在编辑时，框里跟着变；正在打字时不动，别把人
 *   打了一半的字冲掉。
 * - `onCommit(value)`：回车或失焦时调，值已 trim；和原值一样就不调（不该产生一条空撤销）。
 *   清空再提交不算数：框里还原成原值、抖一下（.is-bad，300 ms）。Esc 还原并失焦。
 * - `placeholder` / `disabled` / `title` / `ariaLabel` / `className` / `autoFocus` /
 *   `selectOnFocus`（聚焦时全选，改名用）原样透传。
 *
 * 只在提交那一刻改数据，所以打 5 个字只有 1 条撤销 —— 名字不是滑条，没有「边打边看」
 * 的需要。回车和 Esc 在这里吃掉（stopPropagation），面板层的 Esc（清选中）和 Enter
 * （放下工具）不该被一次改名触发。
 */
export const TextRow: React.FC<{
    value: string;
    onCommit: (value: string) => void;
    placeholder?: string;
    disabled?: boolean;
    title?: string;
    ariaLabel?: string;
    className?: string;
    autoFocus?: boolean;
    selectOnFocus?: boolean;
}> = ({value, onCommit, placeholder, disabled, title, ariaLabel, className, autoFocus, selectOnFocus}) => {
    const [draft, setDraft] = useState(value);
    const [bad, setBad] = useState(false);
    const input = useRef<HTMLInputElement>(null);
    const badTimer = useRef<number | null>(null);
    const escaping = useRef(false);
    /*
     * 最后一次提交出去的值。回车里同步 blur，blur 又会进一次 commit，这时闭包里的
     * value 还是旧的 —— 拿这个比，才不会把同一个名字提交两遍。
     */
    const committed = useRef(value);

    useEffect(() => {
        committed.current = value;
        if (document.activeElement !== input.current) {
            setDraft(value);
        }
    }, [value]);

    useEffect(() => () => {
        if (badTimer.current !== null) {
            window.clearTimeout(badTimer.current);
        }
    }, []);

    const shake = (): void => {
        setBad(true);
        if (badTimer.current !== null) {
            window.clearTimeout(badTimer.current);
        }
        badTimer.current = window.setTimeout(() => {
            badTimer.current = null;
            setBad(false);
        }, 300);
    };

    const commit = (): void => {
        const next = draft.trim();
        if (!next) {
            setDraft(value);
            shake();
            return;
        }
        if (next !== committed.current) {
            committed.current = next;
            onCommit(next);
        }
        setDraft(next);
    };

    return (
        <input
            ref={input}
            type="text"
            className={`eng-text rig-textrow${bad ? ' is-bad' : ''}${className ? ` ${className}` : ''}`}
            value={draft}
            placeholder={placeholder}
            disabled={disabled}
            title={title}
            aria-label={ariaLabel}
            autoFocus={autoFocus}
            spellCheck={false}
            onFocus={e => {
                if (selectOnFocus) {
                    e.target.select();
                }
            }}
            onChange={e => setDraft(e.target.value)}
            onBlur={() => {
                // Esc 引起的失焦不提交：那一下的意思就是「算了」。
                if (escaping.current) {
                    escaping.current = false;
                    return;
                }
                commit();
            }}
            onKeyDown={e => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    e.stopPropagation();
                    commit();
                    e.currentTarget.blur();
                } else if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    setDraft(value);
                    escaping.current = true;
                    e.currentTarget.blur();
                }
            }}
        />
    );
};

export default TextRow;
