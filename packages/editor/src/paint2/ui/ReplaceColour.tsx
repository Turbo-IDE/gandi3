import React, {useEffect, useState} from 'react';
import {LuArrowRight} from 'react-icons/lu';
import {ColourSwatch} from '@/ui/ColourPicker';
import {NumberField, Segmented} from './bits';
import Popover from './Popover';
import {Swap} from '../model/replaceColour';
import {parseColour} from '../model/recolor';
import {t} from '@/i18n';

/**
 * 替换颜色的浮层：从哪个颜色、换成哪个、差多少也算、换哪几张。
 *
 * 「从哪个颜色」最常用的来路是这几张造型里本来就有的颜色，所以直接摆一排出来点，
 * 用得多的在前；色块本身也能点开拾色器（下面同样挂着这一排）。容差 0 是只认一模
 * 一样的颜色 —— 像素画要的就是这个；位图边缘有混色、想连过渡一起换时往上调。
 *
 * 范围只在造型条里打开时才有：画布右键打开的就是「这一张」。
 */

export interface Scope {
    value: string;
    label: string;
}

const ReplaceColour: React.FC<{
    at: {x: number; y: number};
    /** 这几张里用到的颜色，多的在前；还在读的时候是 null。 */
    colours: string[] | null;
    scopes?: Scope[];
    scope?: string;
    onScope?: (value: string) => void;
    onApply: (swap: Swap) => void;
    onClose: () => void;
}> = ({at, colours, scopes, scope, onScope, onApply, onClose}) => {
    const [from, setFrom] = useState<string | null>(null);
    const [to, setTo] = useState<string | null>(null);
    const [tolerance, setTolerance] = useState(0);

    // 颜色读出来之前没法给默认值；读出来以后「从」默认用得最多的那个。
    useEffect(() => {
        if (colours && colours.length && from === null) {
            setFrom(colours[0]);
        }
    }, [colours, from]);

    const a = from ?? '#000000';
    const b = to ?? a;
    const same = a.toLowerCase() === b.toLowerCase();

    const apply = (): void => {
        const fromRgba = parseColour(a);
        const toRgba = parseColour(b);
        if (!fromRgba || !toRgba || same) {
            return;
        }
        onApply({
            from: fromRgba,
            to: toRgba,
            tolerance: Math.round((tolerance / 100) * 255)
        });
    };

    return (
        <Popover at={at} title={t('替换颜色')} onClose={onClose} className="p2-rc">
            <div className="p2-rc-pair">
                <ColourSwatch
                    value={a}
                    onChange={setFrom}
                    swatches={colours ?? undefined}
                    title={t('要替换的颜色')}
                    showHex
                />
                <LuArrowRight size={14} className="p2-rc-arrow" />
                <ColourSwatch
                    value={b}
                    onChange={setTo}
                    alpha
                    swatches={colours ?? undefined}
                    title={t('换成')}
                    showHex
                />
            </div>
            <div className="p2-rc-used" aria-label={t('用到的颜色')}>
                {colours === null ? <span className="p2-rc-wait">{t('正在读取颜色…')}</span> : null}
                {colours?.map(colour => (
                    <button
                        type="button"
                        key={colour}
                        className={`p2-rc-chip${colour === a ? ' is-on' : ''}`}
                        title={colour}
                        style={{background: colour}}
                        onClick={() => setFrom(colour)}
                    />
                ))}
            </div>
            <div className="p2-rc-row">
                <span>{t('容差')}</span>
                <NumberField
                    value={tolerance}
                    min={0}
                    max={100}
                    suffix="%"
                    title={t('0 仅替换完全相同的颜色；调高后相近的颜色也会被替换')}
                    onChange={setTolerance}
                />
            </div>
            {scopes && scope && onScope ? (
                <div className="p2-rc-row">
                    <Segmented value={scope} options={scopes} onChange={onScope} />
                </div>
            ) : null}
            <div className="p2-rc-foot">
                <button
                    type="button"
                    className="p2-text-button is-on"
                    disabled={same || !from}
                    onClick={apply}
                >{t('替换')}</button>
            </div>
        </Popover>
    );
};

export default ReplaceColour;
