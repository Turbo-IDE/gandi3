import React, {useEffect, useReducer, useState} from 'react';
import {LuFilm, LuLayers, LuWorkflow} from 'react-icons/lu';
import {Segmented} from '@/paint2/ui/bits';
import ContextMenu, {type ContextMenuItem, type ContextMenuState} from '@/ui/ContextMenu';
import {t} from '@/i18n';
import {canEdit} from '@/collab/session';
import {engine} from '@/vm/engine';
import type {RigPageApi} from '@/engine/types';
import {docFor} from './model';
import {ClipMode} from './ClipMode';
import {MachineMode} from './MachineMode';
import {TEMPLATES} from './templates';
import {framesOf, type Any} from './shared';
import {runImport, type ImportKind} from './importEntry';
import '@/engine/pages/fx/page.css';
import './anim.css';

/**
 * 装配编辑器的「动画」页（设计稿第 10 节）。
 *
 * 两种模式共用一个三栏网格，和碰撞、光与粒子页一样栏间只有一条线、不浮卡片：
 *  - 片段（ClipMode.tsx）：左栏片段列表，中间预览，底下时间轴，右栏这一个片段的设置；
 *  - 动画机（MachineMode.tsx）：左栏层、状态和参数，中间状态图（没有动画机时是模板），底下转移列表，右栏选中的东西和「试一试」。
 *
 * 数据读写都走 model.ts（读 VM 的 runtime.animation.describe，写物体那一层的 data.animation）。
 */
export const AnimRoot: React.FC<{api: RigPageApi}> = ({api}) => {
    const [, force] = useReducer((n: number) => n + 1, 0);
    useEffect(() => api.on(force), [api]);
    // 打开这一页就是要做动画了：积木栏里的「动画」这一类跟着出现（作品里有动画数据时 VM 也会自己装）
    useEffect(() => {
        (engine.vm as Any)?.runtime?.animation?.ensureBlocks?.();
    }, []);
    const target = api.target;
    const objectId = api.object?.id ?? '';
    const doc = target && !target.isStage ? docFor(target, objectId) : null;

    const [mode, setMode] = useState<'clips' | 'machine'>('clips');
    const [variant, setVariant] = useState('');
    const [clipName, setClipName] = useState<string | null>(null);
    const [playing, setPlaying] = useState(true);
    const [onion, setOnion] = useState(false);
    const [tplId, setTplId] = useState(TEMPLATES[0].id);
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const readOnly = !canEdit('edit.sprites');

    if (!target || target.isStage) {
        return <div className="fx-none">{t('选一个角色')}</div>;
    }
    if (!doc) {
        return <div className="fx-none">{t('动画需要新版运行时，请刷新页面')}</div>;
    }
    const variants = doc.variants;
    const v = variants.includes(variant) ? variant : (variants[0] ?? '');
    const firstFrame = (name: string): string | null => framesOf(doc.clips.find(c => c.name === name), v, variants).frames[0]?.costume ?? null;
    const openMenu = (at: {x: number; y: number}, items: ContextMenuItem[]): void => setMenu({x: at.x, y: at.y, items});
    const onImport = (kind: ImportKind, done: (names: string[]) => void): void => runImport(kind, {target, objectId}, done);
    const bar = (extra: React.ReactNode): React.ReactNode => (
        <div className="fx-bar">
            <Segmented<'clips' | 'machine'> value={mode}
                options={[
                    {value: 'clips', label: <span className="anim-seg"><LuFilm size={14} />{t('片段', {_: '动画'})}</span>},
                    {value: 'machine', label: <span className="anim-seg"><LuWorkflow size={14} />{t('动画机')}</span>}
                ]}
                onChange={setMode} />
            {variants.length ? (
                <>
                    <span className="fx-bar-sep" />
                    <span className="fx-into">{t('外观')}</span>
                    <Segmented<string> value={v} options={variants.map(x => ({value: x, label: x}))} onChange={setVariant} />
                </>
            ) : null}
            {extra ? <span className="fx-bar-sep" /> : null}
            {extra}
            <span className="fx-bar-gap" />
            {mode === 'clips' ? (
                <>
                    <button type="button" className={`fx-icon${onion ? ' is-on' : ''}`} title={t('洋葱皮')} onClick={() => setOnion(!onion)}>
                        <LuLayers size={16} />
                    </button>
                </>
            ) : null}
        </div>
    );

    return (
        <>
            {mode === 'machine' ? (
                <MachineMode target={target} objectId={objectId} doc={doc} variant={v} variants={variants} bar={bar}
                    firstFrame={firstFrame} readOnly={readOnly} openMenu={openMenu} tplId={tplId} setTplId={setTplId} />
            ) : (
                <ClipMode api={api} target={target} objectId={objectId} doc={doc} variant={v} bar={bar}
                    readOnly={readOnly} openMenu={openMenu} onImport={onImport} playing={playing} setPlaying={setPlaying} onion={onion}
                    clipName={clipName} setClipName={setClipName} setVariant={setVariant} />
            )}
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </>
    );
};
