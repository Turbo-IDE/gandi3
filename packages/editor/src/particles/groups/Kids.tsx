import React, {useRef, useState} from 'react';
import {LuPlus} from 'react-icons/lu';
import {popRect} from '@/ui/AnchorPop';
import {toast} from '@/ui/toast';
import {useEditor} from '../ctx';
import {type Kid, type KidWhen, LIMITS, addKid, childLayer, emitsByItself, fmt, kidsOf, layerOf, uniqueId, uniqueName} from '../model';
import {KID_WHEN, KidPop, type PopAt} from '../pops';
import {IconSelect, Item, N, Pick, Row, Text, openSection} from '../rows';
import {besideOf} from '../sources';
import {LayerIcon} from '../thumbs';
import {t} from '@/i18n';

/**
 * 「子粒子」：这一层的粒子在某一刻生出另一层的粒子（消失时炸开、碰到时溅起、一路掉火星），
 * 或者半路变成另一层的一颗（火变成烟）。
 *
 * 一列：每项一行摘要，点开在原地改。「＋」选一种时机，就新建一层挂在这一层下面。
 */

const NEW = '\u0000new';

const whenText = (k: Kid): string => {
    if (k.when === 'life') {
        return k.unit === 'seconds' ? t('第 {s} 秒', {s: fmt(k.at ?? 0)}) : t('生命周期 {p}%', {p: Math.round((k.at ?? 0) * 100)});
    }
    if (k.when === 'interval') {
        return t('每隔 {s} 秒', {s: fmt(k.every ?? 0)});
    }
    if (k.when === 'distance') {
        return t('每移动 {d}', {d: fmt(k.every ?? 0)});
    }
    return t(KID_WHEN.find(w => w.when === k.when)?.label ?? '');
};

/** 节标题右边的「＋」。 */
export const KidsAdd: React.FC = () => {
    const ed = useEditor();
    const [at, setAt] = useState<PopAt | null>(null);
    const btn = useRef<HTMLButtonElement>(null);
    const full = ed.effect.layers.length >= LIMITS.layers || kidsOf(ed.layer).length >= LIMITS.kids;
    const becomes = kidsOf(ed.layer).some(k => k.when === 'life');
    const pick = (when: KidWhen): void => {
        if (when === 'life' && becomes) {
            toast.warn(t('每个图层只能有一条「转换为」规则'));
            return;
        }
        const made = addKid(ed.effect, ed.layer.id, when, {layer: uniqueName(t('子粒子'), ed.effect.layers.map(x => x.name))}, ed.api.blankLayer());
        if (!made) {
            toast.warn(t('每个效果最多 {n} 个图层', {n: LIMITS.layers}));
            return;
        }
        openSection('kids');
        ed.setUi('open:kids', made.kidId);
        ed.change(() => made.effect, {structural: true});
    };
    return (
        <>
            <button ref={btn} type="button" className="p2-icon" data-add="kid" disabled={ed.readOnly || full}
                title={full ? t('每个效果最多 {n} 个图层', {n: LIMITS.layers}) : t('添加子粒子')} aria-label={t('添加子粒子')}
                onClick={ev => setAt(at ? null : {anchor: popRect(ev.currentTarget), beside: besideOf(ev.currentTarget), opener: ev.currentTarget})}><LuPlus size={14} /></button>
            {at ? <KidPop at={at} taken={becomes ? ['life'] : []} onPick={pick} onClose={() => setAt(null)} /> : null}
        </>
    );
};

export const KidsGroup: React.FC = () => {
    const ed = useEditor();
    const l = ed.layer;
    const kids = kidsOf(l);
    const write = (id: string, patch: Partial<Kid>, merge = true): void =>
        ed.patch({events: kids.map(k => (k.id === id ? {...k, ...patch} : k))}, merge ? `${l.id}:kid:${id}:${Object.keys(patch).join(',')}` : null);

    const remove = (k: Kid, withLayer: boolean): void => {
        ed.change(effect => {
            const parent = layerOf(effect, l.id);
            if (!parent) {
                return effect;
            }
            const layers = effect.layers.map(x => (x.id === l.id ? {...x, events: kidsOf(parent).filter(e => e.id !== k.id)} : x));
            return {...effect, layers: withLayer ? layers.filter(x => x.id !== k.target) : layers};
        });
    };

    /** 「生成」那一格选了「新建一层」。 */
    const newTarget = (k: Kid): void => {
        if (ed.effect.layers.length >= LIMITS.layers) {
            toast.warn(t('每个效果最多 {n} 个图层', {n: LIMITS.layers}));
            return;
        }
        const id = uniqueId('layer', ed.effect.layers.map(x => x.id));
        const layer = childLayer(id, uniqueName(t('子粒子'), ed.effect.layers.map(x => x.name)), {x: Number(l.x) || 0, y: Number(l.y) || 0}, ed.api.blankLayer());
        ed.change(effect => {
            const at = effect.layers.findIndex(x => x.id === l.id);
            const layers = [...effect.layers];
            layers.splice(at + 1, 0, layer);
            return {...effect, layers: layers.map(x => (x.id === l.id ? {...x, events: kidsOf(x).map(e => (e.id === k.id ? {...e, target: id} : e))} : x))};
        }, {structural: true});
    };

    return (
        <>
            {kids.map(k => {
                const target = k.target ? layerOf(ed.effect, k.target) : undefined;
                // 只有它指着、那一层自己也不发：删这一条时那一层就成了摆设，给一条「连那一层一起删」
                const lonely = target && !emitsByItself(target) && !ed.effect.layers.some(x => kidsOf(x).some(e => e.target === target.id && !(x.id === l.id && e.id === k.id)));
                return (
                    <Item key={k.id} id={k.id} group="kids" on={k.on !== false} onToggle={on => write(k.id, {on}, false)}
                        items={[
                            {label: k.on === false ? t('启用') : t('禁用'), onClick: () => write(k.id, {on: k.on === false}, false)},
                            ...(lonely ? [{label: t('删除规则及图层「{name}」', {name: target.name}), dangerous: true, border: true, onClick: () => remove(k, true)}] : []),
                            {label: t('删除'), dangerous: true, border: !lonely, onClick: () => remove(k, false)}
                        ]}
                        summary={<>
                            <span className="ped-item-when">{whenText(k)}{(k.when === 'life') ? ` ${t('转换为')}` : ''}</span>
                            {target ? <LayerIcon api={ed.api} layer={target} size={40} /> : null}
                            <span className="ped-item-name">{target ? target.name : k.notify ? t('仅通知') : t('不生成')}</span>
                            <span className="ped-item-n">{!target ? '' : (k.when === 'life') ? `${Math.round((k.probability ?? 1) * 100)}%` : `×${k.count}`}</span>
                        </>}>
                        {k.when === 'life' ? null : <Row label={t('触发时机')}>
                            {/* 「变成」是另一回事（这一颗自己换成那一层的一颗），不在这张单子里换来换去：要换就删了重加 */}
                            <IconSelect value={k.when} options={KID_WHEN.filter(w => w.when !== 'life').map(w => ({value: w.when, label: t(w.label)}))}
                                onChange={v => write(k.id, {when: v}, false)} />
                            {k.when === 'interval' ? <N value={k.every ?? 0.5} min={0.01} max={100000} step={0.05} suffix={t('秒')} width={84} onChange={v => write(k.id, {every: v})} /> : null}
                            {k.when === 'distance' ? <N value={k.every ?? 20} min={0.01} max={100000} suffix={t('像素')} width={92} onChange={v => write(k.id, {every: v})} /> : null}
                        </Row>}
                        {k.when === 'life' ? (
                            <Row label={t('触发时机')}>
                                <Pick value={k.unit === 'seconds' ? 'seconds' : 'life'} options={[{value: 'life', label: t('按生命周期')}, {value: 'seconds', label: t('按时间')}]}
                                    onChange={v => write(k.id, {unit: v as 'life' | 'seconds', at: v === 'seconds' ? Math.max(0.05, Number(k.at ?? 0.7)) : Math.min(1, Number(k.at ?? 0.7))}, false)} />
                                {k.unit === 'seconds' ?
                                    <N value={k.at ?? 0.5} min={0} max={120} step={0.05} suffix={t('秒')} onChange={v => write(k.id, {at: v})} /> :
                                    <N value={Math.round((k.at ?? 0.7) * 100)} min={0} max={100} track suffix="%" onChange={v => write(k.id, {at: v / 100})} />}
                            </Row>
                        ) : null}
                        <Row label={(k.when === 'life') ? t('转换为') : t('生成', {_: '粒子'})}>
                            <IconSelect value={k.target || ''}
                                options={[
                                    ...ed.effect.layers.filter(x => x.id !== l.id || k.when !== 'birth').map(x => ({value: x.id, label: x.id === l.id ? t('{name}（自身）', {name: x.name}) : x.name,
                                        icon: <LayerIcon api={ed.api} layer={x} size={40} />})),
                                    {value: NEW, label: t('新建图层'), border: true},
                                    // 「变成」必须有个去处；不想变了就删掉这一条
                                    ...(k.when === 'life' ? [] : [{value: '', label: t('不生成')}])
                                ]}
                                onChange={v => (v === NEW ? newTarget(k) : write(k.id, {target: v}, false))} />
                            {(k.when === 'life') || !k.target ? null : <N value={k.count} min={0} max={1000} int suffix={t('个')} width={76} onChange={v => write(k.id, {count: v})} />}
                        </Row>
                        {k.target ? (
                            <>
                                <Row label={t('概率')}><N value={Math.round((k.probability ?? 1) * 100)} min={0} max={100} track suffix="%" onChange={v => write(k.id, {probability: v / 100})} /></Row>
                                <Row label={t('继承')} title={t('子粒子从父粒子继承的属性')}>
                                    <div className="p2-seg ped-multi">
                                        {([['inheritVelocity', t('速度', {_: '粒子'}), Number(k.inheritVelocity) !== 0], ['inheritColor', t('颜色'), Boolean(k.inheritColor)],
                                            ['inheritSize', t('大小', {_: '粒子'}), Boolean(k.inheritSize)], ['inheritVars', t('变量'), k.inheritVars !== false]] as [keyof Kid, string, boolean][])
                                            .filter(([key]) => !((k.when === 'life') && (key === 'inheritColor' || key === 'inheritVars')))
                                            .map(([key, label, on]) => (
                                                <button type="button" key={key} className={on ? 'is-on' : ''} aria-pressed={on} disabled={ed.readOnly}
                                                    onClick={() => write(k.id, {[key]: key === 'inheritVelocity' ? (on ? 0 : 1) : !on} as Partial<Kid>, false)}>{label}</button>
                                            ))}
                                    </div>
                                </Row>
                                {Number(k.inheritVelocity) !== 0 ? (
                                    <Row label=""><N value={Math.round(Number(k.inheritVelocity) * 100)} label={t('速度继承')} suffix="%" min={(k.when === 'life') ? 0 : -1000} max={(k.when === 'life') ? 100 : 1000}
                                        onChange={v => write(k.id, {inheritVelocity: v / 100})} /></Row>
                                ) : null}
                            </>
                        ) : null}
                        {(k.when === 'life') ? null : (
                            <Row label={t('积木通知')} title={t('填写名称后，积木「当粒子通知 [名称]」将收到通知')}>
                                <Text value={k.notify ?? ''} placeholder={t('不通知')} onCommit={v => write(k.id, {notify: v}, false)} />
                            </Row>
                        )}
                    </Item>
                );
            })}
        </>
    );
};
