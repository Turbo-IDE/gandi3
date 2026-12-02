import {useCallback, useRef, useState} from 'react';

/**
 * 关掉之前先播完退场动画。
 *
 * 返回「正在退场」和「开始退场」：调用方拿前者挂一个 is-closing 类，CSS 里放退场动画；
 * 时长到了才真的调 onDone 把自己卸掉。时长乘上主题的 --g-motion（关掉动效时是 0.02，
 * 等于立刻关）。重复调用只算第一次 —— Esc、点空白、点按钮可能挤在同一下。
 */
export const useExit = (onDone: () => void, ms: number): [boolean, () => void] => {
    const [leaving, setLeaving] = useState(false);
    const started = useRef(false);
    const done = useRef(onDone);
    done.current = onDone;
    const leave = useCallback(() => {
        if (started.current) {
            return;
        }
        started.current = true;
        setLeaving(true);
        const k = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--g-motion'));
        window.setTimeout(() => done.current(), ms * (Number.isFinite(k) ? k : 1));
    }, [ms]);
    return [leaving, leave];
};
