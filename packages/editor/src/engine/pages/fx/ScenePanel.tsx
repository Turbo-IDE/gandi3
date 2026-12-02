import React, {useEffect, useRef, useState} from 'react';
import {LuSave} from 'react-icons/lu';
import {ColourField, Segmented} from '@/paint2/ui/bits';
import {PickCard, PickCards} from '@/ui/PickCards';
import {AnchorPop, popRect, type PopRect} from '@/ui/AnchorPop';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import {t, tm} from '@/i18n';
import * as m from './data';
import {Dial, More, Num, OnOff, Row, Sec} from './parts';

/**
 * 右卡片：场景 —— 整个画面的光。
 *
 * 最上面是风格卡片：点一张写一整套值（一条撤销），之后每一项照样能单独调（调过就哪张都不亮）。
 * 鼠标停在一张上，真实舞台临时换成那种风格。最后一张是「存为风格」。视角是场景公共的那一份，
 * 全编辑器只在这里出现一次。
 */

const VIEWS = [
    {value: 'side', label: tm('侧视'), hint: tm('侧视：平台跳跃、横版过关')},
    {value: 'topdown', label: tm('俯视'), hint: tm('俯视：地图、弹幕')},
    {value: 'oblique', label: tm('斜俯视'), hint: tm('斜俯视：地面俯视，人物与建筑竖直绘制')}
] as const;

const QUALITIES = [
    {value: 'performance', label: tm('省电')},
    {value: 'balanced', label: tm('均衡')},
    {value: 'quality', label: tm('精细')}
] as const;

const num = (d: m.Dict, k: string, fallback: number): number => (Number.isFinite(Number(d[k])) ? Number(d[k]) : fallback);

/** 鼠标停在卡片上的那一会儿：进来时做一件事，离开时收掉。 */
const WhileHover: React.FC<{enter: () => void; leave: () => void}> = ({enter, leave}) => {
    useEffect(() => {
        enter();
        return leave;
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    return null;
};

/** 风格的小图：扩展带了图就用图，没有就用它的环境光和日月光颜色垫一块。 */
const StyleThumb: React.FC<{thumb?: string; values: m.Dict}> = ({thumb, values}) => (thumb ?
    <img src={thumb} alt="" draggable={false} /> :
    <span className="fx-swatch" style={{background: `linear-gradient(135deg, ${values.ambientColor ?? '#fff'}, ${values.sun ? (values.sunColor ?? '#fff') : (values.skyColor ?? '#000')})`}} />);

export const ScenePanel: React.FC<{
    readOnly: boolean;
    lighting: boolean;
    particles: boolean;
    onMenu: (at: {x: number; y: number}, items: ContextMenuItem[]) => void;
}> = ({readOnly, lighting, particles, onMenu}) => {
    const [naming, setNaming] = useState<{anchor: PopRect; id: string | null; name: string} | null>(null);
    const saveBtn = useRef<Element | null>(null);
    const s = lighting ? m.sceneSettings() : {};
    const on = s.on !== false;
    const set = (patch: m.Dict, field: string, label: string): void =>
        m.setScene({...patch, style: 'custom'}, {key: `fx:scene:${field}`, label});
    const line = (k: string, label: string, min: number, max: number, suffix = '%'): React.ReactElement => (
        <Row label={t(label)} off={!on}>
            <Num value={num(s, k, 0)} min={min} max={max} suffix={suffix} disabled={readOnly}
                onChange={v => set({[k]: v}, k, t('调整{what}', {what: t(label)}))} />
        </Row>
    );
    const sp = particles ? m.sceneParticles() : {};
    const commitName = (): void => {
        if (!naming) {
            return;
        }
        const name = naming.name.trim();
        if (name && !m.styleNameTaken(name, naming.id ?? undefined)) {
            if (naming.id) {
                m.renameStyle(naming.id, name, t('重命名风格'));
            } else {
                m.saveStyle(name, t('存为风格'));
            }
        }
        setNaming(null);
    };
    // 积木按名字找风格：不许和内置的、已经存的重名
    const nameTaken = Boolean(naming && naming.name.trim() && m.styleNameTaken(naming.name, naming.id ?? undefined));

    return (
        <>
            {lighting ? (
                <>
                    <Sec id="scene-style" title={t('风格')}>
                        <PickCards cols={3} className={on ? '' : 'is-off'}>
                            {m.styles().map(st => (
                                <PickCard
                                    key={st.id}
                                    name={t(st.label)}
                                    selected={s.style === st.id}
                                    disabled={readOnly}
                                    live={() => <WhileHover enter={() => m.previewScene(st.patch)} leave={() => m.previewScene(null)} />}
                                    onClick={() => {
                                        m.previewScene(null);
                                        m.applyStyle(st.id, st.patch, t('{name}风格', {name: t(st.label)}));
                                    }}
                                ><StyleThumb thumb={st.thumb} values={st.patch} /></PickCard>
                            ))}
                            {m.savedStyles().map(st => (
                                <PickCard
                                    key={st.id}
                                    name={st.name}
                                    selected={s.style === st.id}
                                    disabled={readOnly}
                                    live={() => <WhileHover enter={() => m.previewScene(st.values)} leave={() => m.previewScene(null)} />}
                                    onClick={() => {
                                        m.previewScene(null);
                                        m.applyStyle(st.id, st.values, t('{name}风格', {name: st.name}));
                                    }}
                                    onContextMenu={e => {
                                        e.preventDefault();
                                        const anchor = popRect(e.currentTarget);
                                        onMenu({x: e.clientX, y: e.clientY}, [
                                            {label: t('重命名'), onClick: () => setNaming({anchor, id: st.id, name: st.name})},
                                            {label: t('删除'), dangerous: true, onClick: () => m.removeStyle(st.id, t('删除风格'))}
                                        ]);
                                    }}
                                ><StyleThumb values={st.values} /></PickCard>
                            ))}
                            <PickCard
                                name={t('存为风格')}
                                blank
                                disabled={readOnly}
                                title={t('将当前设置保存为风格')}
                                onClick={e => {
                                    saveBtn.current = e.currentTarget;
                                    setNaming({anchor: popRect(e.currentTarget), id: null, name: m.freshStyleName(t('我的风格'))});
                                }}
                            ><LuSave size={20} /></PickCard>
                        </PickCards>
                    </Sec>
                    <Sec id="scene-ambient" title={t('环境光')}>
                        <Row label={t('颜色')} off={!on}>
                            <ColourField value={String(s.ambientColor ?? '#ffffff')} disabled={readOnly}
                                onChange={v => set({ambientColor: v}, 'ambientColor', t('调整环境光'))} />
                        </Row>
                        <Row label={t('强度')} off={!on}>
                            <Num value={num(s, 'ambientIntensity', 100)} min={0} max={200} suffix="%" disabled={readOnly}
                                onChange={v => set({ambientIntensity: v}, 'ambientIntensity', t('调整环境光'))} />
                        </Row>
                        <More id="scene-ambient" summary={[t('天光'), t('天光强度')].join(' · ')}>
                            <Row label={t('天光')} off={!on} title={t('来自上方的柔光，照亮朝上的表面')}>
                                <ColourField value={String(s.skyColor ?? '#000000')} disabled={readOnly}
                                    onChange={v => set({skyColor: v}, 'skyColor', t('调整天光'))} />
                            </Row>
                            <Row label={t('天光强度')} off={!on}>
                                <Num value={num(s, 'skyIntensity', 0)} min={0} max={100} suffix="%" disabled={readOnly}
                                    onChange={v => set({skyIntensity: v}, 'skyIntensity', t('调整天光'))} />
                            </Row>
                        </More>
                    </Sec>
                    <Sec id="scene-sun" title={t('日月光')}
                        right={<OnOff on={Boolean(s.sun)} disabled={readOnly} onChange={v => m.setScene({sun: v, style: 'custom'}, {label: v ? t('开启日月光') : t('关闭日月光')})} />}>
                        <Row label={t('颜色')} off={!on || !s.sun}>
                            <ColourField value={String(s.sunColor ?? '#fff0d2')} disabled={readOnly}
                                onChange={v => set({sunColor: v}, 'sunColor', t('调整日月光'))} />
                        </Row>
                        <Row label={t('强度')} off={!on || !s.sun}>
                            <Num value={num(s, 'sunIntensity', 50)} min={0} max={200} suffix="%" disabled={readOnly}
                                onChange={v => set({sunIntensity: v}, 'sunIntensity', t('调整日月光'))} />
                        </Row>
                        <Row label={t('方向')} off={!on || !s.sun} title={t('光线方向，也可拖动画布上的箭头')}>
                            <Dial value={num(s, 'sunDirection', -40)} disabled={readOnly}
                                onChange={deg => set({sunDirection: deg}, 'sunDirection', t('调整日月光'))} />
                            <Num value={num(s, 'sunDirection', -40)} hard={[-180, 180]} suffix="°" disabled={readOnly}
                                onChange={v => set({sunDirection: v}, 'sunDirection', t('调整日月光'))} />
                            <Num value={num(s, 'sunElevation', 35)} label={t('高度')} hard={[1, 90]} suffix="°" disabled={readOnly}
                                onChange={v => set({sunElevation: v}, 'sunElevation', t('调整日月光'))} />
                        </Row>
                        <Row label={t('投射阴影')} off={!on || !s.sun}>
                            <OnOff on={s.sunShadows !== false} disabled={readOnly} onChange={v => set({sunShadows: v}, 'sunShadows', t('日月光阴影'))} />
                        </Row>
                        <More id="scene-sun" summary={t('阴影柔和度')}>
                            <Row label={t('阴影柔和度')} off={!on || !s.sun || s.sunShadows === false}>
                                <Num value={num(s, 'sunShadowSoftness', 100)} min={0} max={300} hard={[0, 1000]} suffix="%" disabled={readOnly}
                                    onChange={v => set({sunShadowSoftness: v}, 'sunShadowSoftness', t('调整阴影柔和度'))} />
                            </Row>
                        </More>
                    </Sec>
                    <Sec id="scene-post" title={t('画面效果')} open={false}>
                        {line('exposure', tm('曝光'), 25, 300)}
                        {line('bloom', tm('泛光'), 0, 300)}
                        {line('mist', tm('雾气'), 0, 200)}
                        {line('vignette', tm('暗角'), 0, 100)}
                        {line('relief', tm('法线强度'), 0, 300)}
                        <Row label={t('电影感')} off={!on}>
                            <OnOff on={Boolean(s.film)} disabled={readOnly} onChange={v => set({film: v}, 'film', t('电影感'))} />
                        </Row>
                    </Sec>
                    <Sec id="scene-grade" title={t('调色')} open={false}>
                        {line('saturation', tm('饱和度'), 0, 200)}
                        {line('contrast', tm('对比度'), 50, 150)}
                        {line('warmth', tm('色温'), -100, 100, '')}
                    </Sec>
                </>
            ) : null}
            <Sec id="scene-view" title={lighting ? t('视角与画质') : t('粒子发射器')}>
                {lighting ? (
                    <>
                        <Row label={t('视角')} fill>
                            <Segmented
                                value={m.viewOf()}
                                options={VIEWS.map(v => ({value: v.value as m.View, label: t(v.label), title: t(v.hint)}))}
                                onChange={v => m.setView(v, t('更改视角'))}
                                disabled={readOnly}
                            />
                        </Row>
                        <Row label={t('画质')} fill off={!on}>
                            <Segmented
                                value={String(s.quality ?? 'balanced')}
                                options={QUALITIES.map(q => ({value: q.value as string, label: t(q.label)}))}
                                onChange={v => m.setScene({quality: v}, {label: t('更改画质')})}
                                disabled={readOnly}
                            />
                        </Row>
                    </>
                ) : null}
                {particles ? (lighting ? (
                    <More id="scene-view" summary={[t('粒子上限'), t('自动降低画质')].join(' · ')}>
                        <ParticleRows sp={sp} readOnly={readOnly} />
                    </More>
                ) : <ParticleRows sp={sp} readOnly={readOnly} />) : null}
            </Sec>
            {naming ? (
                <AnchorPop anchor={naming.anchor} label={t('风格名称')} opener={saveBtn.current} onClose={() => setNaming(null)}>
                    <div className="fx-name-pop">
                        <input
                            ref={el => {
                                // 弹层先量位置再露出来，autoFocus 那一下它还看不见、对不上焦：等它摆好再给光标，名字全选好直接打
                                if (el && !el.dataset.focused) {
                                    el.dataset.focused = '1';
                                    window.requestAnimationFrame(() => {
                                        el.focus({preventScroll: true});
                                        el.select();
                                    });
                                }
                            }}
                            className="fx-name-input"
                            placeholder={t('风格名称')}
                            value={naming.name}
                            onChange={e => setNaming({...naming, name: e.target.value})}
                            onKeyDown={e => {
                                if (e.key === 'Enter') {
                                    commitName();
                                }
                            }}
                        />
                        <button type="button" className="fx-btn is-primary" disabled={!naming.name.trim() || nameTaken} onClick={commitName}>{t('保存')}</button>
                        {nameTaken ? <div className="fx-name-note">{t('名称已存在')}</div> : null}
                    </div>
                </AnchorPop>
            ) : null}
        </>
    );
};

const ParticleRows: React.FC<{sp: m.Dict; readOnly: boolean}> = ({sp, readOnly}) => (
    <>
        <Row label={t('粒子上限')} title={t('场景中同时存在的粒子数上限')}>
            <Num value={Number(sp.max) || 10000} hard={[100, 200000]} step={100} disabled={readOnly}
                onChange={v => m.setSceneParticles({max: Math.round(v)}, {key: 'fx:scene:particles:max', label: t('调整粒子上限')})} />
        </Row>
        <Row label={t('自动降低画质')} title={t('帧率下降时自动减少粒子数量')}>
            <OnOff on={Boolean(sp.adaptive)} disabled={readOnly} onChange={v => m.setSceneParticles({adaptive: v}, {label: t('自动降低画质')})} />
        </Row>
    </>
);
