import React, {useEffect, useRef} from 'react';
import type {RowKey} from './treeSelection';

/** 面板递给各个分支的「哪一行在改名」：键、红字、确认 / 取消。 */
export interface RenameView {
    key: RowKey | null;
    problem: string | null;
    commit: (key: RowKey, value: string, how: 'enter' | 'blur') => void;
    cancel: (key: RowKey) => void;
}

/**
 * 树里一行的行内改名框：角色、积木页、文件夹、造型 / 声音、代码文件共用。
 *
 * 回车确认、Esc 取消、失焦确认。提交失败（重名之类）时由调用方把 `problem` 传下来，框留着、
 * 红字挂在行上；成功或取消调用方就不再画这个组件。按键一律不冒泡：树自己的快捷键和全局的
 * 都不该抢走输入框里的字。
 */
const RenameInput: React.FC<{
    initial: string;
    /** 默认选中的范围；缺省全选。代码文件只选不含后缀的那一段。 */
    select?: [number, number];
    problem?: string | null;
    /** how：回车确认还是失焦确认 —— 只有回车之后才该把焦点还给行。 */
    onCommit: (value: string, how: 'enter' | 'blur') => void;
    onCancel: () => void;
}> = ({initial, select, problem, onCommit, onCancel}) => {
    const input = useRef<HTMLInputElement>(null);
    // Esc 之后组件会卸载，卸载时的失焦不能再当成「确认」。
    const settled = useRef(false);

    useEffect(() => {
        const el = input.current;
        if (!el) {
            return;
        }
        el.focus();
        const [from, to] = select ?? [0, initial.length];
        el.setSelectionRange(from, to);
        // 只在挂上去那一刻选一次。
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const commit = (value: string, how: 'enter' | 'blur'): void => {
        settled.current = true;
        onCommit(value, how);
        // 提交失败时组件还在，下一次还要能提交；等这一轮渲染卸掉它之后再放开。
        window.setTimeout(() => {
            settled.current = false;
        }, 0);
    };

    return (
        <>
            <input
                ref={input}
                className="sx-rename"
                defaultValue={initial}
                title={problem ?? ''}
                spellCheck={false}
                onClick={e => e.stopPropagation()}
                onDoubleClick={e => e.stopPropagation()}
                onMouseDown={e => e.stopPropagation()}
                onDragStart={e => e.preventDefault()}
                onBlur={e => {
                    if (!settled.current) {
                        commit(e.target.value, 'blur');
                    }
                }}
                onKeyDown={e => {
                    e.stopPropagation();
                    // 输入法选词的那一下回车不是确认。
                    if (e.nativeEvent.isComposing || e.keyCode === 229) {
                        return;
                    }
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        commit((e.target as HTMLInputElement).value, 'enter');
                    } else if (e.key === 'Escape') {
                        e.preventDefault();
                        settled.current = true;
                        onCancel();
                    }
                }}
            />
            {problem ? <span className="sx-problem">{problem}</span> : null}
        </>
    );
};

export default RenameInput;
