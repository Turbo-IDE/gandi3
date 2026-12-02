import React, {useRef, useState} from 'react';
import {LuPlus, LuWorkflow} from 'react-icons/lu';
import {Select} from '@/paint2/ui/bits';
import {t} from '@/i18n';
import {AssetThumb} from '@/vm/assetThumbs';
import {costumeKey} from '@/vm/tree';
import {Dock} from '@/engine/pages/fx/Dock';
import {FX_SPLITS, useSplitters} from '@/engine/pages/splitters';
import {Row, Sec} from '@/engine/pages/fx/parts';
import type {AnimDoc, Machine} from './model';
import {TEMPLATES, matchRoles, missingRoles, type Template} from './templates';
import type {Any} from './shared';

/**
 * 动画机还没有时：从模板开始。卡片上是按片段名对上的片段缩略图和「对上 N / M 个片段」；
 * 右栏是对应表，自动配错了在这里改，可选的状态选「（不用）」就连同它的转移一起省掉。
 */
export const TemplatePick: React.FC<{
    target: Any;
    doc: AnimDoc;
    bar: React.ReactNode;
    tplId: string;
    setTplId: (id: string) => void;
    readOnly: boolean;
    onUse: (m: Machine) => void;
}> = ({target, doc, bar, tplId, setTplId, readOnly, onUse}) => {
    const [override, setOverride] = useState<Record<string, Record<string, string>>>({});
    const costumes: Any[] = target.sprite?.costumes ?? [];
    const byName = new Map(costumes.map(c => [costumeKey(c), c]));
    const mapping = (tpl: Template): Record<string, string> => ({...matchRoles(tpl, doc.clips), ...(override[tpl.id] ?? {})});
    const tpl = TEMPLATES.find(x => x.id === tplId) ?? TEMPLATES[0];
    const map = mapping(tpl);
    const missing = missingRoles(tpl, map);
    const thumbOf = (clipName: string | undefined): Any => {
        const c = doc.clips.find(x => x.name === clipName);
        const first = c ? Object.values(c.frames).find(l => l.length)?.[0]?.costume : undefined;
        return first ? byName.get(first) : null;
    };
    const blank = (): Machine => ({template: 'blank', entry: 's_0', params: [], transitions: [],
        states: [{id: 's_0', name: doc.clips[0]?.name ?? t('状态'), clip: doc.clips[0]?.name ?? '', x: 300, y: 200}]});
    // 栏宽和片段页、动画机页同一份
    const pageRef = useRef<HTMLDivElement>(null);
    useSplitters(pageRef, 'animation', FX_SPLITS);
    return (
        <div className="fx anim is-machine is-pick" ref={pageRef}>
            <aside className="fx-left">
                <div className="fx-who is-on"><span className="fx-who-name">{t('动画机')}</span></div>
                <div className="fx-list">
                    <div className="fx-group">
                        <div className="fx-group-head"><span className="fx-group-title">{t('片段', {_: '动画'})}</span></div>
                        {doc.clips.map(c => (
                            <div key={c.id} className="fx-row anim-clip-row is-static">
                                <span className="anim-clip-thumb">{thumbOf(c.name) ? <AssetThumb asset={thumbOf(c.name).asset} size={64} /> : null}</span>
                                <span className="fx-row-name">{c.name}</span>
                            </div>
                        ))}
                    </div>
                </div>
            </aside>
            {bar}
            <div className="anim-stage anim-tpl-stage">
                <div className="anim-tpl-title">{t('从模板开始')}</div>
                <div className="anim-tpl-grid">
                    {TEMPLATES.map(x => {
                        const mm = mapping(x);
                        const miss = missingRoles(x, mm);
                        const got = x.roles.filter(r => mm[r.key]).length;
                        return (
                            <button type="button" key={x.id} className={`anim-tpl${x.id === tpl.id ? ' is-on' : ''}`} onClick={() => setTplId(x.id)}>
                                {x.roles.some(r => thumbOf(mm[r.key])) ? (
                                    <span className="anim-tpl-thumbs">
                                        {x.roles.filter(r => thumbOf(mm[r.key])).slice(0, 4).map(r => (
                                            <span key={r.key} className="anim-tpl-thumb"><AssetThumb asset={thumbOf(mm[r.key]).asset} size={64} /></span>
                                        ))}
                                    </span>
                                ) : null}
                                <span className="anim-tpl-name">{t(x.title)}</span>
                                <span className="anim-tpl-sum">{t(x.summary)}</span>
                                <span className={`anim-tpl-fit${miss.length ? ' is-warn' : ' is-ok'}`}>
                                    {miss.length ? t('缺 {n} 个片段', {n: miss.length}) : t('对上 {a} / {b} 个片段', {a: got, b: x.roles.length})}
                                </span>
                            </button>
                        );
                    })}
                    <button type="button" className="anim-tpl is-blank" disabled={readOnly} onClick={() => onUse(blank())}>
                        <span className="anim-tpl-plus"><LuPlus size={20} /></span>
                        <span className="anim-tpl-name">{t('从空白开始')}</span>
                        <span className="anim-tpl-sum">{t('一个状态，自己加转移和参数。')}</span>
                    </button>
                </div>
            </div>
            <Dock icon={<LuWorkflow size={16} />} title={t(tpl.title)} sub={t('片段对应')}>
                <Sec id="anim-tpl-map" title={t('状态用哪个片段')}>
                    {tpl.roles.map(r => (
                        <Row key={r.key} label={t(r.label)}>
                            <Select value={map[r.key] ?? ''} className="p2-select anim-sel-wide"
                                options={[{value: '', label: r.required ? t('（缺）') : t('（不用）')}, ...doc.clips.map(c => ({value: c.name, label: c.name}))]}
                                onChange={val => setOverride({...override, [tpl.id]: {...(override[tpl.id] ?? {}), [r.key]: val}})} />
                        </Row>
                    ))}
                </Sec>
                <div className="anim-use">
                    <button type="button" className="anim-primary" disabled={readOnly || missing.length > 0 || !tpl.build}
                        onClick={() => tpl.build && onUse(tpl.build(Object.fromEntries(Object.entries(map).filter(([, val]) => val))))}>
                        {t('使用这个模板')}
                    </button>
                    {missing.length ? <span className="anim-note is-warn">{t('还缺：{list}', {list: missing.map(r => t(r.label)).join('、')})}</span> : null}
                </div>
            </Dock>
        </div>
    );
};
