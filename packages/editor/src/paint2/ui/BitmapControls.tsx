import React from 'react';
import {LuArrowLeftRight} from 'react-icons/lu';
import {ColourPicker} from '@/ui/ColourPicker';
import {t} from '@/i18n';

/**
 * 位图工具条上那几个专用控件。
 *
 * 通用的（数字框、分段开关、色值框）在 bits.tsx 里，数值用的胶囊在 Scrub.tsx
 * 里，这里只放位图模式自己才有的：前景 / 背景一对颜色、选项行上的小开关。
 */

/**
 * 前景 / 背景两块颜色，叠着放，和所有画图软件一样。
 *
 * 前景在左上、背景在右下；小的两颗按钮是互换（X）和复原成黑白（D）。点哪块就
 * 给哪块开拾色器。
 */
export const ColourPair: React.FC<{
    front: string;
    back: string;
    onFront: (colour: string) => void;
    onBack: (colour: string) => void;
    onSwap: () => void;
    onReset: () => void;
    swapKey: string;
    resetKey: string;
}> = ({front, back, onFront, onBack, onSwap, onReset, swapKey, resetKey}) => {
    const [picking, setPicking] = React.useState<{which: 'front' | 'back'; at: DOMRect} | null>(null);
    const frontRef = React.useRef<HTMLButtonElement>(null);
    const backRef = React.useRef<HTMLButtonElement>(null);
    const open = (which: 'front' | 'back'): void => {
        const el = which === 'front' ? frontRef.current : backRef.current;
        if (!el) {
            return;
        }
        setPicking(picking && picking.which === which ? null : {which, at: el.getBoundingClientRect()});
    };
    return (
        <div className="p2-cpair">
            <div className="p2-cpair-chips">
                <button
                    ref={backRef}
                    type="button"
                    className="p2-cpair-back"
                    title={t('背景色（用于形状描边）')}
                    onClick={() => open('back')}
                ><span style={{background: back}} /></button>
                <button
                    ref={frontRef}
                    type="button"
                    className="p2-cpair-front"
                    title={t('前景色')}
                    onClick={() => open('front')}
                ><span style={{background: front}} /></button>
            </div>
            <div className="p2-cpair-keys">
                <button
                    type="button"
                    title={`${t('交换前景 / 背景')}  ${swapKey}`}
                    onClick={onSwap}
                ><LuArrowLeftRight size={12} aria-hidden /></button>
                {/* 复原：一个实心圆压着一个空心圆，跟旁边那对色片同一种圆。 */}
                <button
                    type="button"
                    title={`${t('恢复为黑 / 白')}  ${resetKey}`}
                    onClick={onReset}
                >
                    <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
                        <circle cx="7.6" cy="7.6" r="3" fill="none" stroke="currentColor" strokeWidth="1.2" />
                        <circle cx="4.4" cy="4.4" r="3.2" fill="currentColor" />
                    </svg>
                </button>
            </div>
            {picking ? (
                <ColourPicker
                    value={picking.which === 'front' ? front : back}
                    onChange={next => (picking.which === 'front' ? onFront(next) : onBack(next))}
                    anchor={picking.at}
                    onClose={() => setPicking(null)}
                />
            ) : null}
        </div>
    );
};

/** 工具选项行里的小开关（压感、抗锯齿这类只有开 / 关的）。 */
export const Toggle: React.FC<{
    on: boolean;
    onChange: (on: boolean) => void;
    label: string;
    title?: string;
}> = ({on, onChange, label, title}) => (
    <button
        type="button"
        className={`p2-btoggle${on ? ' is-on' : ''}`}
        title={title}
        aria-pressed={on}
        onClick={() => onChange(!on)}
    >{label}</button>
);
