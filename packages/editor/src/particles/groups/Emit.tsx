import React, {useRef, useState} from 'react';
import {popRect} from '@/ui/AnchorPop';
import {useEditor} from '../ctx';
import {type Any, LIMITS, emitsNothing, fmt, parentsOf, uniqueId} from '../model';
import {CostumePop, KID_WHEN, costumeLabel, type PopAt} from '../pops';
import {AddButton, IconSelect, Item, More, N, Note, Num, OnOff, Pick, Row, Seg, Stack, SubRow, Text, Toggle, openSection} from '../rows';
import {besideOf} from '../sources';
import {LayerIcon} from '../thumbs';
import {t, tm} from '@/i18n';

/**
 * 「发射」：发多少、从哪儿发、发多久。
 *
 * 主区只有两行（数量、形状）；时长、预热、定时爆发、按移动距离发、坐标、上限这些在「更多」里。
 * 被别的层生出来的层，第一行写着它从哪来。
 */

const sv = (d: React.ReactNode): React.ReactNode => (
    <svg className="ped-shape-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>
);

export const SHAPES: {value: string; label: string; icon: React.ReactNode}[] = [
    {value: 'point', label: tm('点'), icon: sv(<circle cx="12" cy="12" r="2.5" fill="currentColor" />)},
    {value: 'line', label: tm('线段'), icon: sv(<path d="M4 12h16" />)},
    {value: 'circle', label: tm('圆形'), icon: sv(<circle cx="12" cy="12" r="8" fill="currentColor" fillOpacity=".25" />)},
    {value: 'ring', label: tm('圆环'), icon: sv(<circle cx="12" cy="12" r="8" />)},
    {value: 'rectangle', label: tm('矩形'), icon: sv(<rect x="4" y="6" width="16" height="12" rx="1" fill="currentColor" fillOpacity=".25" />)},
    {value: 'arc', label: tm('弧形'), icon: sv(<path d="M5 17a9 9 0 0 1 14 0" />)},
    {value: 'image', label: tm('造型'), icon: sv(<><rect x="3" y="3" width="18" height="18" rx="2" /><circle cx="9" cy="9" r="2" /><path d="m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21" /></>)},
    {value: 'text', label: tm('文字'), icon: sv(<><path d="M5 6V4h14v2" /><path d="M12 4v16" /><path d="M9 20h6" /></>)},
    {value: 'path', label: tm('路径'), icon: sv(<><circle cx="19" cy="5" r="2" /><circle cx="5" cy="19" r="2" /><path d="M5 17A12 12 0 0 1 17 5" /></>)}
];

const SPACES = [{value: 'world', label: tm('世界')}, {value: 'local', label: tm('局部')}, {value: 'screen', label: tm('屏幕')}];

export const EmitGroup: React.FC = () => {
    const ed = useEditor();
    const l = ed.layer;
    const sh = (l.shape ?? {}) as Any;
    const env = (l.environment ?? {}) as Any;
    const bursts = ((l.bursts as Any[]) ?? []);
    const origin = parentsOf(ed.effect).get(l.id);
    const parent = origin ? ed.effect.layers.find(x => x.id === origin.parent) : null;
    const [costumes, setCostumes] = useState<PopAt | null>(null);
    const costumeBtn = useRef<HTMLButtonElement>(null);

    const durMode = !(Number(l.duration) > 0) ? 'always' : l.loop === false ? 'once' : 'loop';
    const set: string[] = [];
    if (durMode !== 'always') {
        set.push(t('{mode} {s} 秒', {mode: durMode === 'once' ? t('单次') : t('循环'), s: fmt(Number(l.duration))}));
    }
    if (Number(l.prewarm) > 0) {
        set.push(t('预热 {s} 秒', {s: fmt(Number(l.prewarm))}));
    }
    if (bursts.length) {
        set.push(t('定时爆发 {n} 组', {n: bursts.length}));
    }
    if (Number(l.spawnDistance) > 0) {
        set.push(t('按距离发射'));
    }
    if (l.space && l.space !== 'world') {
        set.push(t(SPACES.find(s => s.value === l.space)?.label ?? ''));
    }
    if (env.recycle) {
        set.push(t('离屏回收'));
    }
    if (sh.followCamera) {
        set.push(t('跟随镜头'));
    }

    const writeBursts = (next: Any[]): void => ed.set('bursts', next);
    const shapeSizes = (): React.ReactNode => {
        switch (sh.type) {
        case 'point':
            return null;
        case 'line':
            return <Num path="shape.width" label={t('长度')} min={0} max={100000} width={86} />;
        case 'image':
        case 'text':
            return <Num path="shape.width" label={t('大小', {_: '粒子'})} min={0} max={100000} width={96} />;
        case 'path':
            return <button type="button" className="p2-text-button" disabled={ed.readOnly} title={t('在画布上单击以添加路径点')} onClick={ed.drawPath}>{t('绘制')}</button>;
        default:
            return (
                <>
                    <Num path="shape.width" label={t('宽')} min={0} max={100000} width={70} />
                    <Num path="shape.height" label={t('高')} min={0} max={100000} width={70} />
                </>
            );
        }
    };

    return (
        <>
            {origin && parent ? (
                <Row label={t('来源')}>
                    <button type="button" className="ped-item is-link" title={t('转到生成此图层的规则')} onClick={() => {
                        openSection('kids');
                        ed.setUi('open:kids', origin.kid.id);
                        ed.select({kind: 'layer', id: parent.id});
                    }}>
                        <LayerIcon api={ed.api} layer={parent} size={40} />
                        <span className="ped-item-name">{parent.name}</span>
                        <span className="ped-item-n">{t(KID_WHEN.find(k => k.when === origin.kid.when)?.card ?? '')}</span>
                    </button>
                </Row>
            ) : null}
            <Row label={t('数量')} sources={[{path: 'rate', label: t('发射速率')}, {path: 'burst', label: t('爆发')}]}>
                <Num path="rate" label={t('速率')} min={0} max={10000} />
                <Num path="burst" label={t('爆发')} min={0} max={10000} int />
            </Row>
            {emitsNothing(ed.effect, l) ? <Note>{t('此图层当前不发射粒子')}</Note> : null}
            <Row label={t('发射形状')} sources={sh.type === 'point' || sh.type === 'path' ? undefined :
                sh.type === 'line' || sh.type === 'image' || sh.type === 'text' ? [{path: 'shape.width', label: sh.type === 'line' ? t('长度') : t('大小', {_: '粒子'})}] :
                    [{path: 'shape.width', label: t('宽')}, {path: 'shape.height', label: t('高')}]}>
                <IconSelect value={String(sh.type ?? 'point')} options={SHAPES.map(s => ({value: s.value, label: t(s.label), icon: s.icon}))}
                    onChange={v => {
                        // 从「点」换成有大小的形状时，宽高是 0 就给一个看得见的大小
                        const patch: Record<string, unknown> = {'shape.type': v};
                        if (v !== 'point' && v !== 'path' && !(Number(sh.width) > 0)) {
                            patch['shape.width'] = 80;
                        }
                        if (['circle', 'ring', 'rectangle', 'arc'].includes(v) && !(Number(sh.height) > 0)) {
                            patch['shape.height'] = 80;
                        }
                        ed.patch(patch, null);
                    }} />
                {shapeSizes()}
            </Row>
            {sh.type === 'image' ? (
                <SubRow>
                    <button ref={costumeBtn} type="button" className={`p2-select${costumes ? ' is-open' : ''}`} disabled={ed.readOnly}
                        onClick={ev => setCostumes(costumes ? null : {anchor: popRect(ev.currentTarget), beside: besideOf(ev.currentTarget), opener: ev.currentTarget})}>
                        <span className="p2-select-value">{sh.source ? costumeLabel(String(sh.source)) : t('选择造型')}</span>
                    </button>
                </SubRow>
            ) : null}
            {sh.type === 'text' ? (
                <SubRow>
                    <Text value={String(sh.text ?? '')} onCommit={v => ed.set('shape.text', v)} placeholder={t('文字')} />
                    <span className="ped-cell" style={{flex: '0 0 92px'}}><Text value={String(sh.font ?? '')} onCommit={v => ed.set('shape.font', v || 'sans-serif')} placeholder={t('字体')} /></span>
                </SubRow>
            ) : null}
            {sh.type === 'arc' ? (
                <SubRow sources={[{path: 'shape.arcStart', label: t('起始角')}, {path: 'shape.arc', label: t('跨度')}]}>
                    <Num path="shape.arcStart" label={t('起始角')} suffix="°" />
                    <Num path="shape.arc" label={t('跨度')} suffix="°" min={0} max={360} track />
                </SubRow>
            ) : null}
            {sh.type === 'path' ? <Note>{t('{n} 个路径点', {n: ((sh.points as Any[]) ?? []).length})}</Note> : null}
            <More id="emit" set={set} names={t('持续时间 · 预热 · 定时爆发 · 按距离发射 · 模拟空间 · 粒子上限')}>
                <Row label={t('持续时间')} title={t('单次：发射指定时长后停止。循环：每经过指定时长重新开始')}>
                    <Pick value={durMode} options={[{value: 'always', label: t('持续')}, {value: 'once', label: t('单次')}, {value: 'loop', label: t('循环')}]}
                        onChange={v => ed.patch(v === 'always' ? {duration: 0} : {duration: Number(l.duration) > 0 ? l.duration : 2, loop: v === 'loop'}, null)} />
                    {durMode === 'always' ? null : <Num path="duration" suffix={t('秒')} min={0.1} max={86400} step={0.1} width={78} />}
                </Row>
                <Row label={t('预热')} title={t('开始时即呈现已发射指定时长后的状态')}><Num path="prewarm" suffix={t('秒')} min={0} max={20} step={0.1} /></Row>
                {Number(l.burst) > 0 ? <Row label={t('环形均布')} title={t('爆发的粒子沿圆周均匀分布')}><Toggle path="burstEven" /></Row> : null}
                <Row label={t('定时爆发')}>
                    <Stack>
                        {bursts.map((b, k) => (
                            /* 定时爆发没有「先关掉」：引擎里它没有单独的开关，关着的存不下来 */
                            <Item key={b.id ?? k} id={String(b.id ?? k)} group="bursts"
                                items={[{label: t('删除'), dangerous: true, onClick: () => writeBursts(bursts.filter((_, i) => i !== k))}]}
                                summary={<span className="ped-item-name">{t('{s} 秒 · {n} 个粒子', {s: fmt(b.time), n: b.count})}{Number(b.cycles) !== 1 ? ` · ${t('每 {s} 秒', {s: fmt(b.interval)})}` : ''}</span>}>
                                <Row label={t('时间')}><N value={b.time} min={0} step={0.05} suffix={t('秒')} onChange={v => writeBursts(bursts.map((x, i) => (i === k ? {...x, time: v} : x)))} /></Row>
                                <Row label={t('数量')}><N value={b.count} min={0} max={10000} int suffix={t('个')} onChange={v => writeBursts(bursts.map((x, i) => (i === k ? {...x, count: v} : x)))} /></Row>
                                <Row label={t('重复次数')} title={t('0 表示无限重复')}>
                                    <N value={b.cycles} min={0} max={100000} int suffix={t('次')} onChange={v => writeBursts(bursts.map((x, i) => (i === k ? {...x, cycles: v} : x)))} />
                                    <N value={b.interval} label={t('间隔')} min={0.01} step={0.05} suffix={t('秒')} onChange={v => writeBursts(bursts.map((x, i) => (i === k ? {...x, interval: v} : x)))} />
                                </Row>
                                <Row label={t('概率')}><N value={Math.round(b.probability * 100)} min={0} max={100} track suffix="%" onChange={v => writeBursts(bursts.map((x, i) => (i === k ? {...x, probability: v / 100} : x)))} /></Row>
                                <Row label={t('环形均布')}><OnOff value={Boolean(b.even)} onChange={on => writeBursts(bursts.map((x, i) => (i === k ? {...x, even: on} : x)))} /></Row>
                            </Item>
                        ))}
                        <AddButton label={t('添加爆发')} disabled={ed.readOnly || bursts.length >= LIMITS.bursts} onClick={() => {
                            const id = uniqueId(`burst${bursts.length + 1}`, bursts.map(b => String(b.id)));
                            writeBursts([...bursts, {id, on: true, time: bursts.length ? Number(bursts[bursts.length - 1].time) + 0.5 : 0, count: 30, cycles: 1, interval: 1, probability: 1, even: false}]);
                            ed.setUi('open:bursts', id);
                        }} />
                    </Stack>
                </Row>
                <Row label={t('按距离发射')} title={t('发射口每移动指定距离发射一个粒子，静止时不发射；0 表示不按距离发射')} sources={[{path: 'spawnDistance', label: t('按距离发射')}]}>
                    <Num path="spawnDistance" label={t('每移动')} suffix={t('像素')} min={0} max={100000} />
                </Row>
                {['circle', 'rectangle', 'arc'].includes(sh.type) ? <Row label={t('仅从边缘发射')}><Toggle path="shape.edge" /></Row> : null}
                {['image', 'text'].includes(sh.type) ? (
                    <>
                        <Row label={t('仅从边缘发射')}><OnOff value={sh.mode === 'edge'} onChange={on => ed.set('shape.mode', on ? 'edge' : 'fill')} /></Row>
                        <Row label={t('使用造型颜色')}><Toggle path="shape.takeColor" /></Row>
                    </>
                ) : null}
                {['arc', 'image', 'text', 'path'].includes(sh.type) ? (
                    <Row label={t('对齐形状')} title={t('发射方向与形状对齐：沿法线向外或沿切线方向')}>
                        <Seg path="shape.orient" options={[{value: 'none', label: t('无')}, {value: 'normal', label: t('法线')}, {value: 'tangent', label: t('切线')}]} />
                    </Row>
                ) : null}
                {sh.type === 'path' ? <Row label={t('闭合路径')}><Toggle path="shape.closed" /></Row> : null}
                <Row label={t('模拟空间')} title={t('世界：粒子生成后不随发射口移动。局部：粒子随发射口整体移动。屏幕：不随镜头移动')}>
                    <Seg path="space" options={SPACES.map(s => ({value: s.value, label: t(s.label)}))} />
                </Row>
                <Row label={t('粒子上限')} sources={[{path: 'maximum', label: t('粒子上限')}]}><Num path="maximum" suffix={t('个')} min={1} max={10000} int /></Row>
                <Row label={t('离屏回收')} title={t('粒子离开画面后回收并重新发射，适用于雨、雪等全屏效果')}><Toggle path="environment.recycle" /></Row>
                {env.recycle ? (
                    <SubRow>
                        <Num path="environment.margin" label={t('边距')} min={0} max={10000} />
                        <Num path="environment.delay" label={t('延迟')} suffix={t('秒')} min={0} max={30} step={0.1} />
                    </SubRow>
                ) : null}
                <Row label={t('跟随镜头')} title={t('发射区域随镜头移动')}><Toggle path="shape.followCamera" /></Row>
                <Row label={t('随机种子')}><Num path="seed" min={1} int /></Row>
            </More>
            {costumes ? <CostumePop at={costumes} selected={sh.source ? [String(sh.source)] : []} onClose={() => setCostumes(null)}
                onPick={ref => {
                    setCostumes(null);
                    ed.set('shape.source', ref);
                }} /> : null}
        </>
    );
};
