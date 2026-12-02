import React from 'react';
import {LuPencil} from 'react-icons/lu';
import {ColourField, Segmented, Select} from '@/paint2/ui/bits';
import {t, tm} from '@/i18n';
import * as m from './data';
import {Dial, More, Note, Num, OnOff, Row, Sec} from './parts';
import {useEffectThumb} from './thumbs';
import {frameState} from './LightPanel';

/**
 * 右卡片：一个发射器（把一个粒子效果放出来的口子）。
 *
 * 这里只管三件事：放的是哪个效果、什么时候发、只在这一处改的几项。效果本身长什么样去粒子编辑器里改
 * （「编辑」那颗钮）。「只改这里」的行：灰的 = 按效果里的设置，改过的行尾有「这里」，点它改回去。
 */

type Any = m.Any;

const WHEN_WORDS: Record<string, string> = {
    always: tm('持续'), moving: tm('移动时'), appear: tm('出现时'), disappear: tm('消失时'), manual: tm('由积木触发')
};
const ORDER_WORDS: Record<'sprite' | 'scene', Record<string, string>> = {
    sprite: {front: tm('角色前方'), back: tm('角色后方')},
    scene: {front: tm('所有角色前方'), back: tm('所有角色后方'), screen: tm('屏幕空间')}
};

const has = (v: unknown): boolean => v !== '' && v !== undefined && v !== null;

/** 在粒子编辑器里打开一个效果（粒子编辑器挂在 window 上的入口；内置模板第一次改动时会另存一份）。 */
export const openEffect = (id: string, onFork: (id: string) => void): void => {
    (window as Any).__gandi3Particles?.open?.(id, {onFork});
};

export const EmitterPanel: React.FC<{
    refv: m.EmitterRef;
    /** 正在只改这一帧（造型全名）；改整组时是 null。 */
    frame: string | null;
    rows: Array<{value: string; label: string}>;
    row: string | null;
    onMove: (row: string) => void;
    readOnly: boolean;
    /** 点了效果那一行：把卡片弹层开在它旁边换效果。 */
    onSwap: (anchor: HTMLElement) => void;
}> = ({refv, frame, rows, row, onMove, readOnly, onSwap}) => {
    const placed = m.findEmitter(refv);
    const c = m.particles();
    const effectId = String(placed?.d.effect ?? '');
    const thumb = useEffectThumb(effectId);
    if (!placed || !c) {
        return null;
    }
    const d = placed.d;
    const owner = placed.owner;
    const info = m.effectInfo(effectId);
    const off = d.on === false || readOnly;
    const key = (field: string): string => `fx:emitter:${refv.spriteId ?? 'scene'}:${refv.id}:${field}`;
    const set = (patch: m.Dict, field: string, label: string): void => m.setItem(refv, patch, {key: key(field), label});
    // 没自己设方向时灰着显示效果本来的：角色身上的换成「相对面朝的方向」那个数
    const aim = m.aimOf(d, Boolean(owner));
    const shownDirection = Math.round(owner ? aim.direction - 90 : aim.direction);
    const anchors = owner ? m.anchorsOf(owner) : [];
    const st = frameState(refv, frame);
    const ownParams: m.Dict = d.params && typeof d.params === 'object' ? {...d.params} : {};
    const declared = info?.params ?? [];

    // 这一件在舞台上建出来的几层，有接物理出错的就说出来（超了物理世界的点数预算最常见）
    const physicsError = ((): string => {
        const base = owner ? `rig:${owner.id}:${refv.id}` : `scene:${refv.id}`;
        try {
            for (const [id] of (c.emitters ?? new Map()) as Map<string, Any>) {
                if (id === base || String(id).startsWith(`${base}~`)) {
                    const st = c.physicsStatus?.(id);
                    if (st?.state === 'error') {
                        return String(st.error || t('无法接入物理世界'));
                    }
                }
            }
        } catch {
            return '';
        }
        return '';
    })();

    const choices = m.emitterChoices(!owner);
    const whens = choices.when.map(v => ({value: v, label: WHEN_WORDS[v] ? t(WHEN_WORDS[v]) : v}));
    const orderWords = ORDER_WORDS[owner ? 'sprite' : 'scene'];
    const orders = choices.order.map(v => ({value: v, label: orderWords[v] ? t(orderWords[v]) : v}));

    /** 「只改这里」的一行数：空 = 按效果。 */
    const override = (k: string, label: string, base: number, o: {min: number; max: number; hard: [number, number]; suffix?: string}): React.ReactElement => {
        const mine = has(d[k]);
        return (
            <Row label={t(label)} inherit={!mine} tag={mine ? t('覆盖') : undefined} tagTitle={t('覆盖了效果中的值，点击重置')}
                onReset={() => m.setItem(refv, {[k]: undefined}, {label: t('重置为效果默认值')})} off={off}>
                <Num value={mine ? Number(d[k]) : base} min={o.min} max={o.max} hard={o.hard} suffix={o.suffix} disabled={readOnly}
                    onChange={v => set({[k]: v}, k, t('调整{what}', {what: t(label)}))} />
            </Row>
        );
    };
    const changed = ['amount', 'size', 'color', 'direction', 'opacity'].filter(k => has(d[k])).length + Object.keys(ownParams).length;

    return (
        <>
            <Sec id="emitter" title={t('效果')}>
                <div className={`fx-effect${info ? '' : ' is-missing'}`}>
                    <button type="button" className="fx-effect-pick" disabled={readOnly} title={t('更换效果')} onClick={e => onSwap(e.currentTarget)}>
                        <span className="fx-effect-thumb" style={thumb ? {backgroundImage: `url("${thumb}")`} : undefined} />
                        <span className="fx-effect-name">{info ? info.name : t('效果已丢失')}</span>
                    </button>
                    <button type="button" className="fx-btn" disabled={!info}
                        onClick={() => openEffect(effectId, id => m.setItem(refv, {effect: id}, {label: t('更换效果')}))}>
                        <LuPencil size={13} />{t('编辑')}
                    </button>
                </div>
                {physicsError ? <Note warn>{t('物理：{error}', {error: physicsError})}</Note> : null}
                <Row label={t('发射时机')} fill off={off}>
                    <Segmented value={String(d.when)} options={whens} disabled={readOnly}
                        onChange={v => m.setItem(refv, {when: v}, {label: t('更改发射时机')})} />
                </Row>
                <Row label={t('绘制层级')} fill off={off}>
                    <Segmented value={String(d.order)} options={orders} disabled={readOnly}
                        onChange={v => m.setItem(refv, {order: v}, {label: t('更改绘制层级')})} />
                </Row>
                {owner ? (
                    <Row label={t('随角色旋转')} off={off} title={t('发射方向随角色旋转')}>
                        <OnOff on={d.rotate !== false} disabled={readOnly} onChange={v => m.setItem(refv, {rotate: v}, {label: t('随角色旋转')})} />
                    </Row>
                ) : null}
                {owner ? (
                    <More id="emitter" summary={t('限制在造型内')}>
                        <Row label={t('限制在造型内')} off={off} title={t('超出造型轮廓的粒子不绘制')}>
                            <OnOff on={Boolean(d.inside)} disabled={readOnly} onChange={v => m.setItem(refv, {inside: v}, {label: t('限制在造型内')})} />
                        </Row>
                    </More>
                ) : null}
            </Sec>
            <Sec id="emitter-own" title={t('实例覆盖')} right={changed ? <span className="fx-count">{changed}</span> : null}>
                {override('amount', tm('数量'), 100, {min: 0, max: 400, hard: [0, 1000], suffix: '%'})}
                {override('size', tm('大小'), 100, {min: 1, max: 400, hard: [1, 1000], suffix: '%'})}
                <Row label={t('颜色')} inherit={!has(d.color)} tag={has(d.color) ? t('覆盖') : undefined} tagTitle={t('覆盖了效果中的值，点击重置')}
                    onReset={() => m.setItem(refv, {color: undefined}, {label: t('重置为效果默认值')})} off={off}>
                    <ColourField value={has(d.color) ? String(d.color) : '#ffffff'} disabled={readOnly}
                        onChange={v => set({color: v}, 'color', t('调整颜色'))} />
                </Row>
                <Row label={t('方向')} inherit={!has(d.direction)} tag={has(d.direction) ? t('覆盖') : undefined} tagTitle={t('覆盖了效果中的值，点击重置')}
                    title={owner ? t('相对角色朝向的角度，0 为正前方') : t('舞台方向，0 为上，90 为右')}
                    onReset={() => m.setItem(refv, {direction: undefined}, {label: t('重置为效果默认值')})} off={off}>
                    <Dial value={placed.direction} disabled={readOnly}
                        onChange={deg => set({direction: m.emitterDirectionFor(owner, d, deg)}, 'direction', t('调整方向'))} />
                    <Num value={has(d.direction) ? Number(d.direction) : shownDirection} hard={[-180, 180]} suffix="°" disabled={readOnly}
                        onChange={v => set({direction: v}, 'direction', t('调整方向'))} />
                </Row>
                {override('opacity', tm('不透明度'), 100, {min: 0, max: 100, hard: [0, 100], suffix: '%'})}
                {declared.map(p => {
                    const mine = has(ownParams[p.id]);
                    const value = mine ? ownParams[p.id] : p.default;
                    const label = String(p.name || p.id);
                    const write = (v: unknown, what: string): void =>
                        m.setItem(refv, {params: {...ownParams, [p.id]: v}}, {key: key(`param:${p.id}`), label: what});
                    const reset = (): void => {
                        const next = {...ownParams};
                        delete next[p.id];
                        m.setItem(refv, {params: next}, {label: t('重置为效果默认值')});
                    };
                    return (
                        <Row key={p.id} label={label} inherit={!mine} tag={mine ? t('覆盖') : undefined} tagTitle={t('覆盖了效果中的值，点击重置')}
                            onReset={reset} off={off}>
                            {p.type === 'color' ? (
                                <ColourField value={String(value ?? '#ffffff')} disabled={readOnly} onChange={v => write(v, t('调整{what}', {what: label}))} />
                            ) : p.type === 'bool' ? (
                                <OnOff on={Boolean(value)} disabled={readOnly} onChange={v => write(v, label)} />
                            ) : (
                                <Num
                                    value={Number(value) || 0}
                                    min={Number.isFinite(Number(p.min)) ? Number(p.min) : 0}
                                    max={Number.isFinite(Number(p.max)) ? Number(p.max) : 100}
                                    step={Number(p.step) > 0 ? Number(p.step) : 1}
                                    disabled={readOnly}
                                    onChange={v => write(v, t('调整{what}', {what: label}))}
                                />
                            )}
                        </Row>
                    );
                })}
            </Sec>
            <Sec id="emitter-place" title={t('位置')}>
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
                            <Num value={Number(d.dx) || 0} label="x" disabled={readOnly} onChange={v => set({dx: v}, 'x', t('移动'))} />
                            {/* 存的是造型里的坐标（y 向下）；界面上和舞台、和碰撞页一样，向上为正 */}
                            <Num value={(0 - (Number(d.dy) || 0)) || 0} label="y" disabled={readOnly} onChange={v => set({dy: (0 - v) || 0}, 'y', t('移动'))} />
                        </Row>
                        <Row label={t('所属层级')} title={t('该发射器生效的范围：全部造型、一个组或单个造型')}>
                            <Select value={row ?? ''} options={rows} onChange={onMove} disabled={readOnly || frame !== null} />
                        </Row>
                    </>
                ) : (
                    <Row label={t('位置')}>
                        <Num value={Number(d.x) || 0} label="x" disabled={readOnly} onChange={v => set({x: v}, 'x', t('移动'))} />
                        <Num value={Number(d.y) || 0} label="y" disabled={readOnly} onChange={v => set({y: v}, 'y', t('移动'))} />
                    </Row>
                )}
            </Sec>
        </>
    );
};
