/**
 * 「输入」面板里共用的小控件。
 */
import React, {useEffect, useState} from 'react';

/** 数字框：失焦或回车才写回，夹在范围里。 */
export const NumberBox: React.FC<{value: number; min: number; max: number; step: number; suffix?: string; label: string; onCommit: (v: number) => void}> = ({value, min, max, step, suffix, label, onCommit}) => {
    const [draft, setDraft] = useState(String(value));
    useEffect(() => setDraft(String(value)), [value]);
    const commit = (): void => {
        const n = Number(draft);
        if (!Number.isFinite(n)) {
            setDraft(String(value));
            return;
        }
        const v = Math.min(max, Math.max(min, Math.round(n / step) * step));
        const shown = Number(v.toFixed(4));
        setDraft(String(shown));
        if (shown !== value) onCommit(shown);
    };
    return (
        <span className="gip-num">
            <input
                inputMode="decimal"
                value={draft}
                aria-label={label}
                onChange={e => setDraft(e.target.value)}
                onBlur={commit}
                onKeyDown={e => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                    e.stopPropagation();
                }}
            />
            {suffix ? <span>{suffix}</span> : null}
        </span>
    );
};

