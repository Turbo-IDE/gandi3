import React from 'react';
import {LuChevronDown} from 'react-icons/lu';
import {ColourField, Segmented, Select} from '@/paint2/ui/bits';
import {t, tm} from '@/i18n';
import * as m from './data';
import {Dial, More, Num, OnOff, Row, Sec} from './parts';

/**
 * 右卡片：一盏灯。
 *
 * 第一层只有常调的几项（预设、类型、颜色、强度、范围、聚光的方向和张角、闪烁、影子），其余在「更多」里。
 * 字段名、范围、叫法照光照扩展的表（强度和光晕是百分比，100% = 白色环境光那么亮）。
 * 拖数值框的一串改动并成一条撤销（写的时候带同一个 key）。
 */

const FLICKERS = [
    {value: 'none', label: tm('无')},
    {value: 'fire', label: tm('火焰')},
    {value: 'breathe', label: tm('呼吸')},
    {value: 'pulse', label: tm('脉冲')}
] as const;

const num = (d: m.Dict, k: string, fallback: number): number => (Number.isFinite(Number(d[k])) ? Number(d[k]) : fallback);

/**
 * 看着组里的一帧、在改上层的件时（右栏「只这一帧」）：没在这一帧改过的行是灰的（跟着整组），
 * 改过的行尾一颗「这帧」，点一下这一帧跟回整组。不是逐帧在改时什么都不画。
 */
export const frameState = (refv: m.ItemRef, frame: string | null) => (keys: string[]): {inherit?: boolean; tag?: string; tagTitle?: string; onReset?: () => void} => {
    if (!frame) {
        return {};
    }
    const mine = m.frameKeys(refv, frame);
    return keys.some(k => mine.includes(k)) ? {
        tag: t('覆盖'),
        tagTitle: t('当前帧的覆盖值，点击清除'),
        onReset: () => m.clearFrame(refv, frame, keys, t('清除帧覆盖'))
    } : {inherit: true};
};

export const LightPanel: React.FC<{
    refv: m.LightRef;
    /** 正在只改这一帧（造型全名）；改整组时是 null。 */
    frame: string | null;
    /** 「属于」那一行能选的几层，和现在在哪一层。 */
    rows: Array<{value: string; label: string}>;
    row: string | null;
    onMove: (row: string) => void;
    readOnly: boolean;
    /** 点了「预设」那一行：把卡片弹层开在它旁边。 */
    onPreset: (anchor: HTMLElement) => void;
}> = ({refv, frame, rows, row, onMove, readOnly, onPreset}) => {
    const placed = m.findLight(refv);
    if (!placed) {
        return null;
    }
    const d = placed.d;
    const owner = placed.owner;
    const set = (patch: m.Dict, field: string, label: string): void =>
        m.setItem(refv, patch, {key: `fx:light:${refv.spriteId ?? 'scene'}:${refv.id}:${field}`, label});
    const spot = d.type === 'spot';
    const off = d.on === false || readOnly;
    const preset = m.presets().find(p => Object.entries(p.patch).every(([k, v]) => d[k] === v));
    const words = m.lightingModel()?.words?.(m.viewOf());
    const anchors = owner ? m.anchorsOf(owner) : [];
    const st = frameState(refv, frame);

    return (
        <>
            <Sec id="light" title={t('光源')}>
                <Row label={t('预设')}>
                    <button type="button" className="p2-select fx-preset" disabled={readOnly} onClick={e => onPreset(e.currentTarget)}>
                        <span className="fx-dot" style={{background: String(d.color)}} />
                        <span className="p2-select-value">{preset ? t(preset.label) : t('自定义')}</span>
                        <LuChevronDown size={12} className="p2-select-chev" />
                    </button>
                </Row>
                <Row label={t('类型')} off={off}>
                    <Segmented
                        value={spot ? 'spot' : 'point'}
                        options={[{value: 'point', label: t('点光源')}, {value: 'spot', label: t('聚光灯')}]}
                        onChange={v => m.setItem(refv, {type: v}, {label: t('更改光源类型')})}
                        disabled={readOnly}
                    />
                </Row>
                <Row label={t('颜色')} off={off} {...st(['color'])}>
                    <ColourField value={String(d.color ?? '#ffffff')} onChange={v => set({color: v}, 'color', t('调整光源颜色'))} disabled={readOnly} />
                </Row>
                <Row label={t('强度')} off={off} {...st(['intensity'])}>
                    <Num value={num(d, 'intensity', 140)} min={0} max={600} hard={[0, 2000]} suffix="%" disabled={readOnly}
                        onChange={v => set({intensity: v}, 'intensity', t('调整强度'))} />
                </Row>
                <Row label={t('范围', {_: '灯'})} off={off} {...st(['radius'])}>
                    <Num value={num(d, 'radius', 200)} min={10} max={800} hard={[10, 5000]} disabled={readOnly}
                        onChange={v => set({radius: v}, 'radius', t('调整范围'))} />
                </Row>
                {spot ? (
                    <>
                        <Row label={t('方向')} off={off} {...st(['direction'])} title={owner ? t('相对角色朝向的角度，0 为正前方') : t('舞台方向，0 为上，90 为右')}>
                            <Dial value={placed.direction} disabled={readOnly}
                                onChange={deg => set({direction: m.offsetFor(owner, deg)}, 'direction', t('调整方向'))} />
                            <Num value={num(d, 'direction', 0)} hard={[-180, 180]} suffix="°" disabled={readOnly}
                                onChange={v => set({direction: v}, 'direction', t('调整方向'))} />
                        </Row>
                        <Row label={t('张角')} off={off} {...st(['angle', 'softness'])}>
                            <Num value={num(d, 'angle', 50)} min={1} max={179} suffix="°" disabled={readOnly}
                                onChange={v => set({angle: v}, 'angle', t('调整张角'))} />
                            <Num value={num(d, 'softness', 12)} label={t('柔边')} hard={[0, 90]} suffix="°" disabled={readOnly}
                                onChange={v => set({softness: v}, 'softness', t('调整柔边'))} />
                        </Row>
                    </>
                ) : null}
                <Row label={t('闪烁')} fill off={off} {...st(['flicker'])}>
                    <Segmented
                        value={String(d.flicker ?? 'none')}
                        options={FLICKERS.map(f => ({value: f.value, label: t(f.label)}))}
                        onChange={v => m.setItem(refv, {flicker: v}, {label: t('更改闪烁')})}
                        disabled={readOnly}
                    />
                </Row>
                <Row label={t('投射阴影')} off={off} {...st(['shadows'])}>
                    <OnOff on={d.shadows !== false} disabled={readOnly} onChange={v => m.setItem(refv, {shadows: v}, {label: t('光源阴影')})} />
                </Row>
                <More id="light" summary={[t('阴影柔和度'), t('衰减', {_: '灯'}), t('光晕'), t('光源高度'), ...(owner ? [t('隐藏时')] : [])].join(' · ')}>
                    <Row label={t('阴影柔和度')} off={off || d.shadows === false}>
                        <Num value={num(d, 'shadowSoftness', 100)} min={0} max={300} hard={[0, 1000]} suffix="%" disabled={readOnly || d.shadows === false}
                            onChange={v => set({shadowSoftness: v}, 'shadowSoftness', t('调整阴影柔和度'))} />
                    </Row>
                    <Row label={t('衰减', {_: '灯'})} off={off}>
                        <Num value={num(d, 'falloff', 1)} min={0} max={4} hard={[0, 16]} step={0.1} disabled={readOnly}
                            onChange={v => set({falloff: v}, 'falloff', t('调整衰减'))} />
                    </Row>
                    <Row label={t('光晕')} off={off}>
                        <Num value={num(d, 'halo', 60)} min={0} max={300} hard={[0, 800]} suffix="%" disabled={readOnly}
                            onChange={v => set({halo: v}, 'halo', t('调整光晕'))} />
                    </Row>
                    <Row label={t('光源高度')} off={off} title={words?.lightHeight?.hint ? t(words.lightHeight.hint) : undefined}>
                        <Num value={num(d, 'height', 80)} min={1} max={400} hard={[1, 2000]} disabled={readOnly}
                            onChange={v => set({height: v}, 'height', t('调整高度'))} />
                    </Row>
                    <Row label={t('闪烁')} off={off || (d.flicker ?? 'none') === 'none'}>
                        <Num value={num(d, 'flickerSpeed', 100)} label={t('速度', {_: '闪烁'})} hard={[0, 1000]} suffix="%" disabled={readOnly || (d.flicker ?? 'none') === 'none'}
                            onChange={v => set({flickerSpeed: v}, 'flickerSpeed', t('调整闪烁速度'))} />
                        <Num value={num(d, 'flickerAmount', 100)} label={t('幅度', {_: '闪烁'})} hard={[0, 100]} suffix="%" disabled={readOnly || (d.flicker ?? 'none') === 'none'}
                            onChange={v => set({flickerAmount: v}, 'flickerAmount', t('调整闪烁幅度'))} />
                    </Row>
                    {owner ? (
                        <Row label={t('隐藏时')} fill off={off} title={t('角色隐藏时光源是否保持')}>
                            <Segmented
                                value={String(d.whenHidden ?? 'off')}
                                options={[{value: 'off', label: t('关闭')}, {value: 'keep', label: t('保持')}]}
                                onChange={v => m.setItem(refv, {whenHidden: v}, {label: t('隐藏时')})}
                                disabled={readOnly}
                            />
                        </Row>
                    ) : null}
                </More>
            </Sec>
            <Sec id="light-place" title={t('位置')}>
                {owner ? (
                    <>
                        {d.anchor ? (
                            // 挂点不再能新建；老作品里挂着的显示挂在哪，可以解开
                            <Row label={t('挂点')}>
                                <span className="fx-anchor-name">{anchors.find(a => a.id === d.anchor)?.name || String(d.anchor)}</span>
                                <button type="button" className="fx-btn" disabled={readOnly} onClick={() => m.detachAnchor(refv, t('解开挂点'))}>{t('解开')}</button>
                            </Row>
                        ) : null}
                        <Row label={frame ? t('偏移') : t('偏移')} {...st(['dx', 'dy'])}>
                            <Num value={num(d, 'dx', 0)} label="x" disabled={readOnly} onChange={v => set({dx: v}, 'x', t('移动'))} />
                            {/* 存的是造型里的坐标（y 向下）；界面上和舞台、和碰撞页一样，向上为正 */}
                            <Num value={(0 - num(d, 'dy', 0)) || 0} label="y" disabled={readOnly} onChange={v => set({dy: (0 - v) || 0}, 'y', t('移动'))} />
                        </Row>
                        <Row label={t('所属层级')} title={t('该光源生效的范围：全部造型、一个组或单个造型')}>
                            <Select value={row ?? ''} options={rows} onChange={onMove} disabled={readOnly || frame !== null} />
                        </Row>
                    </>
                ) : (
                    <Row label={t('位置')}>
                        <Num value={num(d, 'x', 0)} label="x" disabled={readOnly} onChange={v => set({x: v}, 'x', t('移动'))} />
                        <Num value={num(d, 'y', 0)} label="y" disabled={readOnly} onChange={v => set({y: v}, 'y', t('移动'))} />
                    </Row>
                )}
            </Sec>
        </>
    );
};
