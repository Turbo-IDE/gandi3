import React, {useState} from 'react';
import {ColourField, NumberField, Segmented} from '@/paint2/ui/bits';
import {TextRow} from '@/engine/TextRow';
import {useEditor} from './ctx';
import {AdvancedGroup, advancedSummary} from './groups/Advanced';
import {EmitGroup} from './groups/Emit';
import {KidsAdd, KidsGroup} from './groups/Kids';
import {LookGroup} from './groups/Look';
import {MoveGroup} from './groups/Move';
import {type EffectParam, fmt, kidsOf, paramNameProblem, parentsOf, usesOfParam} from './model';
import {KID_WHEN} from './pops';
import {Section} from './rows';
import {LayerIcon} from './thumbs';
import {t, tm} from '@/i18n';

/**
 * 右卡片：选中的是一层，就是这一层的四节（外加收着的「高级」）；选中的是一个参数，就是这个参数。
 * 卡片头写着选中的是谁。
 */

export const LayerInspector: React.FC<{onRename: (name: string) => void}> = ({onRename}) => {
    const ed = useEditor();
    const l = ed.layer;
    const origin = parentsOf(ed.effect).get(l.id);
    const parent = origin ? ed.effect.layers.find(x => x.id === origin.parent) : null;
    const how = origin ? KID_WHEN.find(k => k.when === origin.kid.when) : null;
    const kids = kidsOf(l);
    const adv = advancedSummary(ed);
    return (
        <div className="p2-dock-props" data-inspector="layer">
            <div className="p2-design">
                <div className="p2-what">
                    <LayerIcon api={ed.api} layer={l} size={56} />
                    <TextRow value={l.name} onCommit={onRename} disabled={ed.readOnly} ariaLabel={t('图层名称')} className="ped-what-name" selectOnFocus />
                    {parent && how ? <span className="ped-origin">{origin?.kid.when === 'life' ? t('由 {name} 转换而来', {name: parent.name}) : t('由 {name} {when}生成', {name: parent.name, when: t(how.card)})}</span> : null}
                </div>
                <Section id="emit" title={t('发射')}><EmitGroup /></Section>
                <Section id="move" title={t('运动')}><MoveGroup /></Section>
                <Section id="look" title={t('外观')}><LookGroup /></Section>
                <Section id="kids" title={t('子粒子')} right={<KidsAdd />}>{kids.length ? <KidsGroup /> : null}</Section>
                <Section id="adv" title={t('高级')} open={false} closedNote={adv.length ? adv.join(' · ') : null}><AdvancedGroup /></Section>
            </div>
        </div>
    );
};

const PATH_NAMES: Record<string, string> = {
    rate: tm('发射速率'), burst: tm('爆发'), speed: tm('速度', '粒子'), life: tm('生命周期'), size: tm('大小', '粒子'), direction: tm('方向', '粒子'), spread: tm('扩散角'), rotation: tm('旋转'), spin: tm('自转'),
    'curves.color': tm('颜色'), 'motion.gravityX': tm('重力 X'), 'motion.gravityY': tm('重力 Y'), 'motion.windX': tm('风力 X'), 'motion.windY': tm('风力 Y'),
    'motion.drag': tm('阻尼'), 'motion.noise': tm('噪声扰动'), 'shape.width': tm('发射形状宽度'), 'shape.height': tm('发射形状高度'), maximum: tm('粒子上限'), spawnDistance: tm('按距离发射')
};

export const ParamInspector: React.FC<{
    param: EffectParam;
    trial: Record<string, unknown>;
    onTrial: (values: Record<string, unknown>) => void;
    onChange: (patch: Partial<EffectParam>) => void;
    onGoto: (layerId: string) => void;
}> = ({param: p, trial, onTrial, onChange, onGoto}) => {
    const ed = useEditor();
    const uses = usesOfParam(ed.effect, p.id);
    const value = trial[p.id] ?? p.default;
    const [nameError, setNameError] = useState('');
    const rename = (name: string): void => {
        const why = paramNameProblem(ed.effect, name, p.id);
        if (why) {
            setNameError(why === 'reserved' ? t('该名称与积木中的已有名称冲突') : why === 'taken' ? t('已存在同名参数') : '');
            return;
        }
        setNameError('');
        onChange({name: name.trim()});
    };
    return (
        <div className="p2-dock-props" data-inspector="param">
            <div className="p2-design">
                <div className="p2-what">
                    <span className="p2-what-icon"><span className="ped-param-dot is-on" /></span>
                    <span className="ped-what-name is-static">{p.name}</span>
                    <span className="ped-origin">{t('参数')}</span>
                </div>
                <Section id="param" title={t('参数属性')}>
                    <div className="p2-field ped-row">
                        <span className="p2-field-label">{t('名称')}</span>
                        <TextRow value={p.name} onCommit={rename} disabled={ed.readOnly} ariaLabel={t('参数名称')} className="p2-number ped-text-input" selectOnFocus />
                    </div>
                    {nameError ? <div className="ped-note is-error">{nameError}</div> : null}
                    <div className="p2-field ped-row">
                        <span className="p2-field-label">{t('类型')}</span>
                        <Segmented value={p.type} disabled={ed.readOnly || uses.length > 0}
                            title={uses.length ? t('该参数已被绑定，请先解除绑定再更改类型') : undefined}
                            options={[{value: 'number', label: t('数值')}, {value: 'color', label: t('颜色')}, {value: 'bool', label: t('开关')}]}
                            onChange={v => onChange({type: v, default: v === 'color' ? '#ff8a3d' : v === 'bool' ? true : 1, ...(v === 'number' ? {min: 0, max: 2, step: 0.01} : {})})} />
                    </div>
                    <div className="p2-field ped-row">
                        <span className="p2-field-label">{t('默认值')}</span>
                        {p.type === 'color' ? <ColourField value={String(p.default)} disabled={ed.readOnly} onChange={v => onChange({default: v})} /> :
                            p.type === 'bool' ? <Segmented value={p.default ? 'on' : 'off'} disabled={ed.readOnly} options={[{value: 'off', label: t('关')}, {value: 'on', label: t('开')}]} onChange={v => onChange({default: v === 'on'})} /> :
                                <NumberField value={Number(p.default)} min={p.min} max={p.max} step={p.step ?? 0.1} scale={(p.step ?? 0.1) < 1 ? (p.step ?? 0.1) : 1} track disabled={ed.readOnly} onChange={v => onChange({default: v})} />}
                    </div>
                    {p.type === 'number' ? (
                        <div className="p2-field ped-row">
                            <span className="p2-field-label">{t('范围')}</span>
                            <span className="ped-cell is-range">
                                <NumberField value={p.min ?? 0} step={0.1} scale={0.1} disabled={ed.readOnly} onChange={v => onChange({min: v, max: Math.max(v, p.max ?? 2)})} />
                                <span className="ped-dash">–</span>
                                <NumberField value={p.max ?? 2} step={0.1} scale={0.1} disabled={ed.readOnly} onChange={v => onChange({max: v, min: Math.min(v, p.min ?? 0)})} />
                            </span>
                        </div>
                    ) : null}
                </Section>
                <Section id="param-uses" title={t('使用位置（{n}）', {n: uses.length})}>
                    {uses.length ? uses.map(u => (
                        <button type="button" key={`${u.layer.id}:${u.path}`} className="ped-item is-link" onClick={() => onGoto(u.layer.id)}>
                            <span className="ped-item-when">{u.layer.name}</span>
                            <span className="ped-item-name">{t(PATH_NAMES[u.path] ?? u.path)}</span>
                            <span className="ped-item-n">{p.type === 'number' && u.bind.scale !== 1 ? `× ${fmt(u.bind.scale)}` : ''}</span>
                        </button>
                    )) : <div className="ped-note">{t('在任意数值上右键选择「提升为参数」')}</div>}
                </Section>
                <Section id="param-try" title={t('测试值')}>
                    <div className="p2-field ped-row" title={t('仅影响当前预览，不会保存到效果')}>
                        <span className="p2-field-label">{t('预览值')}</span>
                        {p.type === 'number' ? (
                            <>
                                <input className="ped-slider" type="range" min={p.min ?? 0} max={p.max ?? 2} step={p.step ?? 0.01} value={Number(value)} aria-label={t('测试值')}
                                    onChange={ev => onTrial({...trial, [p.id]: Number(ev.target.value)})} />
                                <span className="ped-cell" style={{flex: '0 0 64px'}}>
                                    <NumberField value={Number(value)} min={p.min} max={p.max} step={p.step ?? 0.1} scale={(p.step ?? 0.1) < 1 ? (p.step ?? 0.1) : 1} onChange={v => onTrial({...trial, [p.id]: v})} />
                                </span>
                            </>
                        ) : p.type === 'color' ? <ColourField value={String(value)} onChange={v => onTrial({...trial, [p.id]: v})} /> :
                            <Segmented value={value ? 'on' : 'off'} options={[{value: 'off', label: t('关')}, {value: 'on', label: t('开')}]} onChange={v => onTrial({...trial, [p.id]: v === 'on'})} />}
                    </div>
                </Section>
            </div>
        </div>
    );
};
