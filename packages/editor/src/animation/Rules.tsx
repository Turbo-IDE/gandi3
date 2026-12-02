import React from 'react';
import {LuArrowRight, LuGripVertical, LuPlus, LuX} from 'react-icons/lu';
import {NumberField, Segmented, Select} from '@/paint2/ui/bits';
import {t} from '@/i18n';
import {Sec} from '@/engine/pages/fx/parts';
import {EXIT, newId, condHolds, type Cond, type Graph, type Op, type Param, type ParamValues, type Transition} from './model';

/**
 * 转移列表：一个状态出去的每一条转移写成一句话 ——「→ 跑  立即 / 当 在走 是」。放在右栏选中状态的下面，
 * 一条两行：上面去哪、什么时候走，下面条件。
 *
 * 这是动画机的主要编辑方式（状态图用来看全貌）。从上往下第一条满足的就走，所以顺序就是优先级，
 * 拖着换。试一试的时候每个条件前面一颗小点：满足是强调色，不满足是灰的 —— 不用猜为什么没切过去。
 * 子动画机里目标多一个「出口」：走出这张图，交回外面那一层「播完就走」的转移。
 */

const NUM_OPS: Op[] = ['>', '<', '≥', '≤', '=', '≠'];

const CondChip: React.FC<{
    params: Param[];
    cond: Cond;
    live: boolean | null;
    onChange: (c: Cond) => void;
    onRemove: () => void;
    readOnly?: boolean;
}> = ({params, cond, live, onChange, onRemove, readOnly}) => {
    const param = params.find(p => p.id === cond.param);
    const paramOptions = params.map(p => ({value: p.id, label: p.name}));
    return (
        <span className={`anim-cond${live === null ? '' : live ? ' is-true' : ' is-false'}`}>
            <span className="anim-cond-dot" />
            <Select value={cond.param} options={paramOptions} className="p2-select anim-sel" disabled={readOnly}
                onChange={v => {
                    const p = params.find(x => x.id === v);
                    onChange({param: v, op: '=', value: p?.type === 'number' ? 0 : true});
                }} />
            {param?.type === 'bool' ? (
                <Select value={cond.value === false || cond.op === '≠' ? 'no' : 'yes'} className="p2-select anim-sel is-short" disabled={readOnly}
                    options={[{value: 'yes', label: t('是')}, {value: 'no', label: t('否')}]}
                    onChange={v => onChange({...cond, op: '=', value: v === 'yes'})} />
            ) : null}
            {param?.type === 'trigger' ? <span className="anim-cond-word">{t('被触发')}</span> : null}
            {param?.type === 'number' ? (
                <>
                    <Select value={cond.op} className="p2-select anim-sel is-op" disabled={readOnly}
                        options={NUM_OPS.map(o => ({value: o, label: o}))}
                        onChange={v => onChange({...cond, op: v})} />
                    <span className="anim-cond-num">
                        <NumberField value={Number(cond.value) || 0} disabled={readOnly} onChange={v => onChange({...cond, value: v})} />
                    </span>
                </>
            ) : null}
            {readOnly ? null : (
                <button type="button" className="anim-cond-x" title={t('删除条件')} onClick={onRemove}><LuX size={11} /></button>
            )}
        </span>
    );
};

export const Rules: React.FC<{
    graph: Graph;
    params: Param[];
    isSub: boolean;
    /** null：任意状态出发的。 */
    from: string | null;
    selected: string | null;
    values: ParamValues | null;
    onSelect: (id: string) => void;
    onChange: (g: Graph) => void;
    readOnly?: boolean;
}> = ({graph, params, isSub, from, selected, values, onSelect, onChange, readOnly}) => {
    const rows = graph.transitions.filter(x => x.from === from);
    const stateName = (id: string | null): string => (id === null ? t('任意状态') : graph.states.find(s => s.id === id)?.name ?? '?');
    const targets = [
        // 指向自己也算：状态到自己是从头再播一遍（状态图上拖回自己身上连出来的那种）
        ...graph.states.map(s => ({value: s.id, label: s.name})),
        ...(isSub && from !== null ? [{value: EXIT, label: t('出口')}] : [])
    ];
    const put = (tr: Transition): void => onChange({...graph, transitions: graph.transitions.map(x => (x.id === tr.id ? tr : x))});
    const remove = (id: string): void => onChange({...graph, transitions: graph.transitions.filter(x => x.id !== id)});
    const reorder = (id: string, toIndex: number): void => {
        const mine = rows.filter(r => r.id !== id);
        const moving = rows.find(r => r.id === id);
        if (!moving) {
            return;
        }
        mine.splice(toIndex, 0, moving);
        const others = graph.transitions.filter(x => x.from !== from);
        onChange({...graph, transitions: [...others, ...mine]});
    };
    const add = (): void => {
        const to = (targets.find(x => x.value !== from) ?? targets[0])?.value;
        if (!to) {
            return;
        }
        const p = params[0];
        const tr: Transition = {id: newId('t'), from, to, when: p ? [{param: p.id, op: '=', value: p.type === 'number' ? 0 : true}] : [],
            timing: p ? 'now' : 'end', start: 'begin', interrupt: true};
        onChange({...graph, transitions: [...graph.transitions, tr]});
        onSelect(tr.id);
    };
    const holds = (c: Cond): boolean | null => (values ? condHolds(c, values, params) : null);
    const firstHit = values
        ? rows.find(r => r.timing !== 'end' && r.when.length > 0 && r.when.every(c => holds(c)))?.id
        : undefined;

    return (
        <Sec id="anim-rules" title={rows.length ? t('转移 · {n}', {n: rows.length}) : t('转移')} right={readOnly ? null : (
            <button type="button" className="fx-icon" title={t('从「{name}」添加一条转移', {name: stateName(from)})}
                disabled={targets.length === 0} onClick={add}><LuPlus size={15} /></button>
        )}>
            <div className="anim-rules-list">
                {rows.length === 0 ? (
                    <div className="anim-rules-empty">
                        {from === null ? t('还没有从任意状态出发的转移') : t('没有转移，会一直停在这个状态')}
                    </div>
                ) : null}
                {rows.map((r, i) => (
                    <div key={r.id}
                        className={`anim-rule${selected === r.id ? ' is-on' : ''}${firstHit === r.id ? ' is-hit' : ''}`}
                        onClick={() => onSelect(r.id)}
                        draggable={!readOnly}
                        onDragStart={e => e.dataTransfer.setData('text/x-anim-rule', r.id)}
                        onDragOver={e => e.preventDefault()}
                        onDrop={e => {
                            const id = e.dataTransfer.getData('text/x-anim-rule');
                            if (id) {
                                reorder(id, i);
                            }
                        }}>
                        <span className="anim-rule-grip"><LuGripVertical size={13} /></span>
                        <span className="anim-rule-to">
                            <LuArrowRight size={13} />
                            <Select value={r.to} options={targets} className="p2-select anim-sel is-state" disabled={readOnly}
                                onChange={v => put({...r, to: v})} />
                        </span>
                        <span className="anim-rule-when">
                            {r.when.length === 0 ? <span className="anim-cond-word">{r.exitAt ? t('播到 {n}% 就走', {n: r.exitAt}) : t('播完就走')}</span>
                                : <span className="anim-cond-word">{t('当')}</span>}
                            {r.when.map((c, k) => (
                                <React.Fragment key={k}>
                                    {k > 0 ? <span className="anim-cond-word">{t('且')}</span> : null}
                                    <CondChip params={params} cond={c} readOnly={readOnly} live={holds(c)}
                                        onChange={nc => put({...r, when: r.when.map((x, j) => (j === k ? nc : x))})}
                                        onRemove={() => put({...r, when: r.when.filter((_, j) => j !== k)})} />
                                </React.Fragment>
                            ))}
                            {readOnly || params.length === 0 ? null : (
                                <button type="button" className="anim-cond-add" title={t('添加条件')}
                                    onClick={e => {
                                        e.stopPropagation();
                                        const p = params[0];
                                        put({...r, when: [...r.when, {param: p.id, op: '=', value: p.type === 'number' ? 0 : true}]});
                                    }}><LuPlus size={12} /></button>
                            )}
                            {r.exitAt && r.when.length ? <span className="anim-cond-word">{t('且播到 {n}%', {n: r.exitAt})}</span> : null}
                        </span>
                        <span className="anim-rule-timing">
                            <Segmented<'now' | 'end'> value={r.timing} disabled={readOnly}
                                options={[{value: 'now', label: t('立即')}, {value: 'end', label: t('播完')}]}
                                onChange={v => put({...r, timing: v})} />
                        </span>
                        {readOnly ? null : (
                            <button type="button" className="fx-icon anim-rule-x" title={t('删除转移')}
                                onClick={e => {
                                    e.stopPropagation();
                                    remove(r.id);
                                }}><LuX size={14} /></button>
                        )}
                    </div>
                ))}
                {rows.length > 1 ? <div className="anim-rules-note">{t('从上往下，第一条满足的生效；拖动调整顺序')}</div> : null}
            </div>
        </Sec>
    );
};
