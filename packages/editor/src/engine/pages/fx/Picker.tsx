import React, {useEffect} from 'react';
import {LuPlus} from 'react-icons/lu';
import {PickCard, PickCards} from '@/ui/PickCards';
import {AnchorPop, type PopRect} from '@/ui/AnchorPop';
import {t} from '@/i18n';
import * as m from './data';
import {glowOf, useEffectThumb} from './thumbs';

/**
 * 点「＋」弹出来的那一格卡片：加灯、加粒子，以及右卡片里换预设、换效果，都是它。
 *
 * 第一张永远是「空白」（灯：一盏白的点光 / 聚光；粒子：新建一个空白效果）。鼠标停在一张上，真实舞台上
 * 就临时亮起来 / 放一次（`onHover`），移开就收掉；点一张就定了。
 */

/** 鼠标停在卡片上的那一会儿：进来时做一件事，离开时收掉。 */
const WhileHover: React.FC<{enter: () => void; leave: () => void}> = ({enter, leave}) => {
    useEffect(() => {
        enter();
        return leave;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return null;
};

export interface LightChoice {
    /** 预设的键；空白的是 null。 */
    preset: string | null;
    type: 'point' | 'spot';
    /** 落下来叫什么。 */
    name: string;
    /** 预览 / 套用时的那一套值（新键）。 */
    patch: m.Dict;
}

const BLANKS = (): LightChoice[] => [
    {preset: null, type: 'point', name: t('点光源'), patch: {type: 'point', color: '#ffffff'}},
    {preset: null, type: 'spot', name: t('聚光灯'), patch: {type: 'spot', color: '#ffffff'}}
];

export const LightPicker: React.FC<{
    anchor: PopRect;
    beside: PopRect | null;
    opener: Element | null;
    /** 换预设时：现在是哪个（描边）；加灯时不传。 */
    current?: string | null;
    /** 换预设时不出「从空白开始」。 */
    swapping?: boolean;
    onPick: (choice: LightChoice) => void;
    onHover: (choice: LightChoice | null) => void;
    onClose: () => void;
}> = ({anchor, beside, opener, current, swapping, onPick, onHover, onClose}) => {
    const card = (c: LightChoice, thumb?: string): React.ReactElement => (
        <PickCard
            key={`${c.preset ?? 'blank'}:${c.type}`}
            name={c.name}
            selected={Boolean(c.preset) && c.preset === current}
            live={() => <WhileHover enter={() => onHover(c)} leave={() => onHover(null)} />}
            onClick={() => {
                onHover(null);
                onPick(c);
            }}
        >{thumb ? <img src={thumb} alt="" draggable={false} /> :
                <span className="fx-glow" style={{background: glowOf(String(c.patch.color ?? '#ffffff'), c.type === 'spot')}} />}</PickCard>
    );
    return (
        <AnchorPop anchor={anchor} beside={beside} opener={opener} label={swapping ? t('更换预设') : t('添加光源')} className="fx-pick" onClose={onClose}>
            {swapping ? null : (
                <>
                    <div className="fx-pick-title">{t('空白')}</div>
                    <PickCards cols={4}>{BLANKS().map(c => card(c))}</PickCards>
                </>
            )}
            <div className="fx-pick-title">{t('预设')}</div>
            <PickCards cols={4}>
                {m.presets().map(p => card({
                    preset: p.id, type: p.patch.type === 'spot' ? 'spot' : 'point', name: t(p.label), patch: p.patch
                }, p.thumb))}
            </PickCards>
        </AnchorPop>
    );
};

const EffectCard: React.FC<{
    info: m.EffectInfo;
    selected: boolean;
    onPick: () => void;
    onHover: (id: string | null) => void;
}> = ({info, selected, onPick, onHover}) => {
    const thumb = useEffectThumb(info.id);
    return (
        <PickCard
            name={info.name}
            selected={selected}
            live={() => <WhileHover enter={() => onHover(info.id)} leave={() => onHover(null)} />}
            onClick={() => {
                onHover(null);
                onPick();
            }}
        >{thumb ? <img src={thumb} alt="" draggable={false} /> : null}</PickCard>
    );
};

export const EffectPicker: React.FC<{
    anchor: PopRect;
    beside: PopRect | null;
    opener: Element | null;
    current?: string | null;
    swapping?: boolean;
    onPick: (effectId: string, name: string) => void;
    /** 「新建空白」：建一个空白效果，挂上它，打开粒子编辑器。 */
    onBlank: () => void;
    onHover: (effectId: string | null) => void;
    onClose: () => void;
}> = ({anchor, beside, opener, current, swapping, onPick, onBlank, onHover, onClose}) => {
    const list = m.effectList();
    return (
        <AnchorPop anchor={anchor} beside={beside} opener={opener} label={swapping ? t('更换效果') : t('添加粒子发射器')} className="fx-pick" onClose={onClose}>
            <div className="fx-pick-title">{t('本作品')}</div>
            <PickCards cols={4}>
                <PickCard name={t('新建空白')} blank title={t('新建空白效果')} onClick={onBlank}><LuPlus size={22} /></PickCard>
                {list.mine.map(info => (
                    <EffectCard key={info.id} info={info} selected={info.id === current} onHover={onHover} onPick={() => onPick(info.id, info.name)} />
                ))}
            </PickCards>
            <div className="fx-pick-title">{t('模板')}</div>
            <PickCards cols={4}>
                {list.builtin.map(info => (
                    <EffectCard key={info.id} info={info} selected={info.id === current} onHover={onHover} onPick={() => onPick(info.id, info.name)} />
                ))}
            </PickCards>
        </AnchorPop>
    );
};
