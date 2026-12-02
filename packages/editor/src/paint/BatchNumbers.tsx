import React, {useRef, useState} from 'react';
import {NumberField} from '@/paint2/ui/bits';
import Popover from '@/paint2/ui/Popover';
import type {BatchEdit} from './batchCostumes';
import {t} from '@/i18n';

/**
 * 批量缩放、平移要填的数。
 *
 * 缩放是一个百分比，平移是 X / Y 两个距离（舞台上的步数，往右、往下为正 —— 跟属性
 * 栏的 X / Y 同一个方向）。回车直接做，不用再去点按钮。
 */
const BatchNumbers: React.FC<{
    kind: 'scale' | 'move';
    at: {x: number; y: number};
    onApply: (edit: BatchEdit) => void;
    onClose: () => void;
}> = ({kind, at, onApply, onClose}) => {
    const [pct, setPct] = useState(100);
    const [dx, setDx] = useState(0);
    const [dy, setDy] = useState(0);
    const go = useRef<HTMLButtonElement>(null);
    const idle = kind === 'scale' ? pct === 100 : dx === 0 && dy === 0;
    // 语境：改尺寸。裸「缩放」在语言包里是画布的 Zoom。
    const label = kind === 'scale' ? t('缩放', {_: '尺寸'}) : t('平移');
    const apply = (): void => {
        if (idle) {
            return;
        }
        onApply(kind === 'scale' ? {kind: 'scale', factor: pct / 100} : {kind: 'move', dx, dy});
    };
    return (
        <Popover at={at} title={label} onClose={onClose}>
            <div
                className="p2-pop-row"
                onKeyDown={e => {
                    // 数字框在回车时先把值交出去（它自己处理 blur），下一拍再做。
                    if (e.key === 'Enter') {
                        window.setTimeout(() => go.current?.click(), 0);
                    }
                }}
            >
                {kind === 'scale' ? (
                    <NumberField value={pct} min={1} max={1000} suffix="%" onChange={setPct} />
                ) : (
                    <>
                        <NumberField label="X" value={dx} onChange={setDx} />
                        <NumberField label="Y" value={dy} onChange={setDy} />
                    </>
                )}
            </div>
            <div className="p2-pop-foot">
                <button
                    ref={go}
                    type="button"
                    className="p2-text-button is-on"
                    disabled={idle}
                    onClick={apply}
                >{label}</button>
            </div>
        </Popover>
    );
};

export default BatchNumbers;
