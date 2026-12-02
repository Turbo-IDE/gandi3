import React, {useState} from 'react';
import {Segmented} from '@/paint2/ui/bits';
import * as objects from '@/engine/objects';
import {t, tm} from '@/i18n';
import * as m from './data';
import {More, Note, Num, OnOff, Row, Sec} from './parts';

/**
 * 右卡片：角色自己 —— 它怎么受光、挡不挡光、法线贴图。
 *
 * 改的是卡片头上选的那一层（整个角色 / 某个文件夹 / 只这张造型）。里面一层只存它改过的项：没改的行
 * 是灰的，跟着上一级走；改过的行尾有「这张」/「这组」，点一下拿掉这一层的改动。最外面那层没有「跟着
 * 谁」，什么标记都不画。和碰撞页「物理」一节是同一套规矩（objects.ts 的 dataLayers）。
 */

type Any = m.Any;

const CASTS = [
    {value: 'auto', label: tm('自动'), note: tm('自动：有碰撞体时按物体投射阴影')},
    {value: 'wall', label: tm('墙体'), note: tm('墙体：遮挡光线，阴影落在地面')},
    {value: 'object', label: tm('物体'), note: tm('物体：阴影投向身后地面')},
    {value: 'none', label: tm('不投射'), note: tm('不投射：光线穿透，不产生阴影')}
] as const;

const num = (d: m.Dict, k: string, fallback: number): number => (Number.isFinite(Number(d[k])) ? Number(d[k]) : fallback);

/** 受光那颗三选一：正常 = 100 / 100；远景 = 受灯光降到 20；不受光 = 受光 0。对不上哪个都不亮。 */
const receiveMode = (d: m.Dict): 'normal' | 'far' | 'none' | null => {
    const receive = num(d, 'receive', 100);
    const lights = num(d, 'receiveLights', 100);
    if (receive === 0) {
        return 'none';
    }
    if (receive === 100 && lights === 100) {
        return 'normal';
    }
    if (receive === 100 && lights === 20) {
        return 'far';
    }
    return null;
};
const RECEIVE_PATCH: Record<string, m.Dict> = {normal: {receive: 100, receiveLights: 100}, far: {receive: 100, receiveLights: 20}, none: {receive: 0}};

export const SelfPanel: React.FC<{
    target: Any;
    /** 现在看的是哪张造型（全名）。 */
    costume: string;
    /** 卡片头上选的那一层。 */
    layerId: string;
    readOnly: boolean;
}> = ({target, costume, layerId, readOnly}) => {
    const model = m.lightingModel();
    const [busy, setBusy] = useState('');
    const [failed, setFailed] = useState('');
    if (!model) {
        return <div className="p2-hint">{t('需要安装光照扩展')}</div>;
    }
    const r = m.resolveMaterial(target, layerId);
    const d = r.data;
    const kind = m.layerKind(layerId, r.layers);
    const mineWord = kind === 'costume' ? t('覆盖') : t('覆盖');
    const above = kind === 'costume' && r.layers.length > 2 ? t('所在组') : t('全部造型');
    const own = (keys: string[]): boolean => !r.outer && keys.some(k => r.from[k] === layerId);
    const label = t('修改「{name}」的光照属性', {name: m.layerName(layerId) || m.nameOf(target)});
    const set = (patch: m.Dict, field?: string): void =>
        m.setMaterial(target, layerId, patch, {label, ...(field ? {key: `fx:self:${target.id}:${layerId}:${field}`} : {})});
    /** 这一行在这一层的样子：没改过是灰的，改过带标记。 */
    const state = (keys: string[]): {inherit: boolean; tag?: string; tagTitle?: string; onReset?: () => void} => {
        if (r.outer) {
            return {inherit: false};
        }
        const mine = own(keys);
        return mine ? {
            inherit: false, tag: mineWord,
            tagTitle: t('已覆盖{above}的值，点击重置', {mine: mineWord, above}),
            onReset: () => m.clearMaterial(target, layerId, keys, label)
        } : {inherit: true};
    };
    const view = m.viewOf();
    const words = model.words?.(view);
    const cast = String(d.cast ?? 'auto');
    const mode = receiveMode(d);

    /* 法线贴图：跟着造型存。卡片头选着文件夹就写在文件夹那层（这组共用一张），否则写在这张造型自己那层。 */
    const mapLayer = kind === 'folder' ? layerId : objects.costumeScope(costume);
    const mapData = m.resolveMaterial(target, mapLayer).data;
    const mapUrl = String(mapData.normalMap || '');
    const costumeObj = m.costumeOf(target);
    const run = (what: string, job: () => Promise<string>, done: string): void => {
        setBusy(what);
        setFailed('');
        job().then(url => m.setNormalMap(target, mapLayer, url, done), err => {
            if (err?.message !== 'cancelled') {
                setFailed(t('操作失败：{why}', {why: String(err?.message ?? err)}));
            }
        }).finally(() => setBusy(''));
    };

    return (
        <>
            <Sec id="self-receive" title={t('光照接收')}>
                {r.outer ? null : <Note>{t('未覆盖的属性继承自{above}', {above, mine: mineWord})}</Note>}
                <Row label={t('接收模式')} fill {...state(['receive', 'receiveLights'])}
                    title={t('远景：只受环境光和日月光影响；忽略光照：保持原色（适用于界面、文字）')}>
                    <Segmented
                        value={mode}
                        options={[{value: 'normal', label: t('标准')}, {value: 'far', label: t('远景')}, {value: 'none', label: t('忽略光照')}]}
                        onChange={v => set(RECEIVE_PATCH[v])}
                        disabled={readOnly}
                    />
                </Row>
                <Row label={t('自发光')} {...state(['emission'])} title={t('在黑暗中保持亮度，超过 100% 产生泛光')}>
                    <Num value={num(d, 'emission', 0)} min={0} max={400} hard={[0, 800]} suffix="%" disabled={readOnly}
                        onChange={v => set({emission: v}, 'emission')} />
                </Row>
                <Row label={t('法线强度')} {...state(['relief'])} title={t('侧光下的明暗起伏程度；有法线贴图时为贴图强度')}>
                    <Num value={num(d, 'relief', 100)} min={0} max={300} suffix="%" disabled={readOnly}
                        onChange={v => set({relief: v}, 'relief')} />
                </Row>
                <More id="self-receive" summary={[t('接收阴影'), t('光照接收'), t('光源接收')].join(' · ')}>
                    <Row label={t('接收阴影')} fill {...state(['shadow'])}>
                        <Segmented
                            value={String(d.shadow ?? 'pixel')}
                            options={[{value: 'pixel', label: t('逐像素')}, {value: 'whole', label: t('整体')}, {value: 'none', label: t('不接收')}]}
                            onChange={v => set({shadow: v})}
                            disabled={readOnly}
                        />
                    </Row>
                    {/* 两个数各占一行：挤在一行的话，行尾再多一颗「这张」数就被切掉了 */}
                    <Row label={t('光照接收')} {...state(['receive'])} title={t('整体接收光照的比例，0 为不受光照影响')}>
                        <Num value={num(d, 'receive', 100)} min={0} max={100} suffix="%" disabled={readOnly}
                            onChange={v => set({receive: v}, 'receive')} />
                    </Row>
                    <Row label={t('光源接收')} {...state(['receiveLights'])} title={t('受光源照亮的比例，远景通常调低')}>
                        <Num value={num(d, 'receiveLights', 100)} min={0} max={100} suffix="%" disabled={readOnly}
                            onChange={v => set({receiveLights: v}, 'receiveLights')} />
                    </Row>
                </More>
            </Sec>
            <Sec id="self-normal" title={t('法线贴图')}>
                {kind === 'all' ? <Note>{t('法线贴图按造型存储，请在左侧选择造型或组')}</Note> : (
                <>
                <div className="fx-normal">
                    <span className={`fx-normal-thumb${mapUrl ? '' : ' is-empty'}`} style={mapUrl ? {backgroundImage: `url("${mapUrl}")`} : undefined} />
                    <div className="fx-normal-btns">
                        <button type="button" className="fx-btn" disabled={readOnly || Boolean(busy) || !costumeObj}
                            onClick={() => run(t('正在生成…'), () => model.normalMap.fromCostume(costumeObj), t('生成法线贴图'))}>
                            {mapUrl ? t('重新生成') : t('生成')}
                        </button>
                        <button type="button" className="fx-btn" disabled={readOnly || Boolean(busy) || !costumeObj}
                            onClick={() => run(t('正在导入…'), () => model.normalMap.pick(), t('导入法线贴图'))}>{t('导入')}</button>
                        {mapUrl ? (
                            <button type="button" className="fx-btn" disabled={readOnly || Boolean(busy)}
                                onClick={() => m.setNormalMap(target, mapLayer, '', t('清除法线贴图'))}>{t('清除')}</button>
                        ) : null}
                    </div>
                </div>
                {busy || failed ? <Note warn={Boolean(failed)}>{busy || failed}</Note> :
                    mapUrl ? null : <Note>{kind === 'folder' ? t('未设置') : t('未设置')}</Note>}
                {mapUrl ? (
                    <More id="self-normal" summary={t('翻转 Y 通道')}>
                        <Row label={t('翻转 Y 通道')} {...state(['normalFlipY'])} title={t('用于绿通道朝下的贴图（DirectX 约定）')}>
                            <OnOff on={Boolean(d.normalFlipY)} disabled={readOnly} onChange={v => set({normalFlipY: v})} />
                        </Row>
                    </More>
                ) : null}
                </>
                )}
            </Sec>
            <Sec id="self-cast" title={t('阴影投射')}>
                <Row label={t('阴影投射')} fill {...state(['cast'])}>
                    <Segmented
                        value={cast}
                        options={CASTS.map(c => ({value: c.value as string, label: t(c.label)}))}
                        onChange={v => set({cast: v})}
                        disabled={readOnly}
                    />
                </Row>
                <Note>{t(CASTS.find(c => c.value === cast)?.note ?? CASTS[0].note)}</Note>
                <More id="self-cast" summary={[t('投影形状'), t('离地高度'), t('投影高度'), ...(view === 'oblique' ? [t('朝向')] : [])].join(' · ')}>
                    <Row label={t('投影形状')} fill {...state(['shape'])} off={cast === 'none'}>
                        <Segmented
                            value={String(d.shape ?? 'auto')}
                            options={[{value: 'auto', label: t('自动')}, {value: 'hull', label: t('碰撞体')}, {value: 'costume', label: t('造型轮廓')}]}
                            onChange={v => set({shape: v})}
                            disabled={readOnly || cast === 'none'}
                        />
                    </Row>
                    <Row label={t('离地高度')} {...state(['lift', 'height'])}
                        title={[words?.lift?.hint, words?.height?.hint].filter(Boolean).map(s => t(String(s))).join('\n') || undefined}>
                        <Num value={num(d, 'lift', 0)} min={0} max={200} hard={[0, 1000]} disabled={readOnly}
                            onChange={v => set({lift: v}, 'lift')} />
                        <Num value={num(d, 'height', 0)} label={t('投影高度')} hard={[0, 2000]} disabled={readOnly || cast === 'none'}
                            onChange={v => set({height: v}, 'height')} />
                    </Row>
                    {view === 'oblique' ? (
                        <Row label={t('朝向')} fill {...state(['stand'])} title={t('人物、树木为竖直；路面、地毯为平放')}>
                            <Segmented
                                value={String(d.stand ?? 'auto')}
                                options={[{value: 'auto', label: t('自动')}, {value: 'upright', label: t('竖直')}, {value: 'flat', label: t('平放')}]}
                                onChange={v => set({stand: v})}
                                disabled={readOnly}
                            />
                        </Row>
                    ) : null}
                </More>
            </Sec>
        </>
    );
};

/** 卡片头右边那颗小钮要的东西：这张造型能改哪几层，各叫什么。 */
export const layerOptions = (target: Any, costume: string): Array<{value: string; label: string}> => {
    const layers = m.materialLayers(target, costume);
    return layers.map(id => {
        const kind = m.layerKind(id, layers);
        const name = m.layerName(id);
        return {
            value: id,
            label: kind === 'all' ? (name ? t('「{name}」这组', {name}) : t('全部造型')) :
                kind === 'folder' ? t('「{name}」这组', {name}) : t('仅「{name}」', {name})
        };
    });
};
