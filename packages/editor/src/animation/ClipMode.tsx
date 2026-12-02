import React, {useEffect, useRef, useState} from 'react';
import {ANIM_SPLITS, useSplitters} from '@/engine/pages/splitters';
import {LuCheck, LuEllipsis, LuFilm, LuGrid2X2, LuImage, LuLayers, LuMinus, LuPlus, LuTrash2} from 'react-icons/lu';
import {Segmented, Select} from '@/paint2/ui/bits';
import type {ContextMenuItem} from '@/ui/ContextMenu';
import {t} from '@/i18n';
import {AssetThumb} from '@/vm/assetThumbs';
import {costumeKey} from '@/vm/tree';
import type {RigPageApi} from '@/engine/types';
import {Dock} from '@/engine/pages/fx/Dock';
import {Num, Row, Sec} from '@/engine/pages/fx/parts';
import {addClip, docFor, duplicateClip, lib, removeClip, renameClip, updateClip, type AnimDoc, type Clip, type Ease, type Frame, type LoopMode, type Track} from './model';
import {Preview} from './Preview';
import {FramePicker, TrackPicker} from './Pickers';
import {popRect, type PopRect} from '@/ui/AnchorPop';
import {Timeline, type KeySel} from './Timeline';
import {LOOP_NAME, LOOPS, NameField, TRACKS, framesOf, shortName, trackInfo, uniqueName, type Any} from './shared';

/**
 * 片段模式：左栏片段列表，中间预览，底下时间轴（帧、事件、声音、属性轨道），右栏这一个片段的设置。
 */

export const ClipMode: React.FC<{
    api: RigPageApi;
    target: Any;
    objectId: string;
    doc: AnimDoc;
    variant: string;
    bar: (extra: React.ReactNode) => React.ReactNode;
    readOnly: boolean;
    openMenu: (at: {x: number; y: number}, items: ContextMenuItem[]) => void;
    onImport: (kind: 'sheet' | 'aseprite' | 'gif', done: (names: string[]) => void) => void;
    playing: boolean;
    setPlaying: (p: boolean) => void;
    onion: boolean;
    clipName: string | null;
    setClipName: (n: string | null) => void;
    setVariant: (v: string) => void;
}> = ({api, target, objectId, doc, variant: v, bar, readOnly, openMenu, onImport, playing, setPlaying, onion, clipName, setClipName, setVariant}) => {
    const [frame, setFrame] = useState(0);
    const [beat, setBeat] = useState<number | null>(null);
    const [playBeat, setPlayBeat] = useState(0);
    const [keySel, setKeySel] = useState<KeySel | null>(null);
    /** 时间轴上「+」弹出来的挑选浮层：加属性轨道、加一帧。再点同一颗钮收起。 */
    const [pick, setPick] = useState<{kind: 'track' | 'frame'; anchor: PopRect; opener: Element} | null>(null);
    const togglePick = (kind: 'track' | 'frame', el: HTMLElement): void =>
        setPick(p => (p && p.opener === el ? null : {kind, anchor: popRect(el), opener: el}));
    const variants = doc.variants;
    const clip = doc.clips.find(c => c.name === clipName) ?? doc.clips[0];
    const {frames, fallback} = framesOf(clip, v, variants);
    const frameNow = Math.min(frame, Math.max(0, frames.length - 1));
    const costumes: Any[] = target.sprite?.costumes ?? [];
    const byName = new Map(costumes.map(c => [costumeKey(c), c]));
    const tracks = clip?.tracks ?? [];
    const key = keySel && tracks[keySel.track]?.keys[keySel.key] ? keySel : null;
    const startOf = (i: number): number => frames.slice(0, i).reduce((s, f) => s + f.d, 0);
    // 只有一帧、属性轨道也不动的片段没什么可播的：不播（不然播放头在一拍长的片段上飞快地绕圈）
    const still = frames.length <= 1 && !tracks.some(tr => tr.keys.length > 1);
    useEffect(() => {
        if (still && playing) {
            setPlaying(false);
        }
    }, [still, playing, setPlaying]);
    const isPlaying = playing && !still;
    const headBeat = isPlaying ? playBeat : (beat ?? startOf(frameNow));
    /** 左栏里正在改名的片段（名字）。 */
    const [renaming, setRenaming] = useState<string | null>(null);
    const names = doc.clips.map(c => c.name);
    const rename = (c: Clip, want: string): void => {
        setRenaming(null);
        if (readOnly || !want.trim() || want.trim() === c.name) {
            return;
        }
        const fresh = docFor(target, objectId)?.clips.find(x => x.name === c.name) ?? c;
        const name = renameClip(target, objectId, fresh, want, names);
        if (c.name === clip?.name) {
            setClipName(name);
        }
    };
    const pickClip = (c: Clip): void => {
        setClipName(c.name);
        setFrame(0);
        setBeat(null);
        setKeySel(null);
        setPlaying(false);
    };
    const clipMenu = (c: Clip, at: {x: number; y: number}): void => {
        const items: ContextMenuItem[] = [
            {label: t('重命名'), hint: 'F2', disabled: readOnly, onClick: () => setRenaming(c.name)},
            {label: t('复制片段'), disabled: readOnly, onClick: () => setClipName(duplicateClip(target, objectId, c, names))}
        ];
        if (c.source) {
            items.push({label: t('还原为自动识别'), border: true, disabled: readOnly, hint: c.source,
                onClick: () => removeClip(target, objectId, c)});
        } else if (!c.auto) {
            items.push({label: t('删除片段'), dangerous: true, border: true, disabled: readOnly, onClick: () => removeClip(target, objectId, c)});
        }
        openMenu(at, items);
    };
    /** 改当前片段。每次都按名字从最新的数据里拿片段，连着改两次不会互相盖。 */
    const patchClip = (fn: (c: Clip) => Partial<Clip>, k?: string): void => {
        if (!clip || readOnly) {
            return;
        }
        const fresh = docFor(target, objectId)?.clips.find(c => c.name === clip.name) ?? clip;
        const patch = fn(fresh);
        updateClip(target, objectId, fresh, patch, k);
        if (patch.name) {
            setClipName(patch.name);
        }
    };
    const frameKey = (c: Clip): string => (c.frames[v]?.length ? v : (fallback ?? (c.frames['']?.length ? '' : v)));
    const patchFrames = (fn: (list: Frame[]) => Frame[], k?: string): void =>
        patchClip(c => ({frames: {...c.frames, [frameKey(c)]: fn(c.frames[frameKey(c)] ?? frames)}}), k);
    const patchTracks = (fn: (list: Track[]) => Track[], k?: string): void =>
        patchClip(c => ({tracks: fn(c.tracks ?? [])}), k);

    const newClip = (): void => {
        const name = uniqueName(t('片段', {_: '动画'}), doc.clips.map(c => c.name));
        const first = api.costume || api.frames[0];
        addClip(target, objectId, name, {[v]: first ? [{costume: first, d: 1}] : []});
        setClipName(name);
        setFrame(0);
        setRenaming(name);
    };
    const select = (i: number): void => {
        setPlaying(false);
        setFrame(i);
        setBeat(null);
    };
    // 左栏、右栏、底下时间轴的大小可以拖（栏间那条线），和动画机页共用一份
    const pageRef = useRef<HTMLDivElement>(null);
    useSplitters(pageRef, 'animation', ANIM_SPLITS);
    const valueAt = (tr: Track, b: number): number => Number(lib()?.trackValueAt(tr, b) ?? trackInfo(tr.prop).base);

    return (
        <div className={clip ? 'fx has-frames anim' : 'fx anim no-right is-empty'} ref={pageRef}>
            <aside className="fx-left">
                <div className="fx-who is-on">
                    <span className="fx-who-name">{t('片段', {_: '动画'})}</span>
                    <span className="fx-who-sub">{doc.clips.length || null}</span>
                    <button type="button" className="fx-group-add" title={t('新建片段')} disabled={readOnly}
                        onClick={e => {
                            const r = e.currentTarget.getBoundingClientRect();
                            openMenu({x: r.left, y: r.bottom + 4}, [
                                {label: t('新建片段'), onClick: newClip},
                                {label: t('从精灵图导入…'), border: true, onClick: () => onImport('sheet', names => names[0] && setClipName(names[0]))},
                                {label: t('从 Aseprite 导入…'), onClick: () => onImport('aseprite', names => names[0] && setClipName(names[0]))},
                                {label: t('从 GIF 导入…'), onClick: () => onImport('gif', names => names[0] && setClipName(names[0]))}
                            ]);
                        }}><LuPlus size={14} /></button>
                </div>
                <div className="fx-list">
                    <div className="fx-group">
                        {doc.clips.length === 0 ? <div className="anim-list-empty">{t('暂无片段')}</div> : null}
                        {doc.clips.map(c => {
                            const f = framesOf(c, v, variants);
                            const first = f.frames[0] ? byName.get(f.frames[0].costume) : null;
                            return (
                                <div key={c.id} className={`fx-row anim-clip-row${c.name === clip?.name ? ' is-on' : ''}`} tabIndex={0}
                                    onClick={() => pickClip(c)}
                                    onDoubleClick={() => !readOnly && setRenaming(c.name)}
                                    onKeyDown={e => {
                                        if (e.target !== e.currentTarget) {
                                            return;
                                        }
                                        if (e.key === 'F2' && !readOnly) {
                                            e.preventDefault();
                                            setRenaming(c.name);
                                        } else if ((e.key === 'Delete' || e.key === 'Backspace') && !readOnly && !c.auto && !c.source) {
                                            e.preventDefault();
                                            removeClip(target, objectId, c);
                                        } else if (e.key === 'Enter') {
                                            pickClip(c);
                                        }
                                    }}
                                    onContextMenu={e => {
                                        e.preventDefault();
                                        pickClip(c);
                                        clipMenu(c, {x: e.clientX, y: e.clientY});
                                    }}>
                                    <span className="anim-clip-thumb">{first ? <AssetThumb asset={first.asset} size={64} /> : null}</span>
                                    <span className="anim-clip-text">
                                        {renaming === c.name ? (
                                            <input className="anim-clip-rename" defaultValue={c.name} autoFocus spellCheck={false}
                                                onFocus={e => e.currentTarget.select()}
                                                onClick={e => e.stopPropagation()}
                                                onDoubleClick={e => e.stopPropagation()}
                                                onBlur={e => rename(c, e.currentTarget.value)}
                                                onKeyDown={e => {
                                                    e.stopPropagation();
                                                    if (e.key === 'Enter') {
                                                        e.currentTarget.blur();
                                                    } else if (e.key === 'Escape') {
                                                        e.currentTarget.value = c.name;
                                                        e.currentTarget.blur();
                                                    }
                                                }} />
                                        ) : <span className="fx-row-name" title={t('双击重命名')}>{c.name}</span>}
                                        <span className="anim-clip-sub">
                                            {t('{n} 帧', {n: f.frames.length})}{f.frames.length > 1 ? ` · ${c.fps} fps` : ''}
                                            {f.fallback !== null ? ` · ${t('借用「{v}」', {v: f.fallback})}` : ''}
                                        </span>
                                    </span>
                                    {readOnly || renaming === c.name ? null : (
                                        <button type="button" className="fx-row-eye anim-clip-more" title={t('更多')}
                                            onClick={e => {
                                                e.stopPropagation();
                                                const r = e.currentTarget.getBoundingClientRect();
                                                pickClip(c);
                                                clipMenu(c, {x: r.left, y: r.bottom + 4});
                                            }}><LuEllipsis size={14} /></button>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            </aside>
            {bar(null)}
            <div className="anim-stage">
                {clip ? (
                    <Preview target={target} frames={frames} fps={clip.fps} loop={clip.loop} tracks={tracks} playing={isPlaying}
                        frame={frameNow} beat={beat} onion={onion ? 2 : 0} onFrame={setFrame} onBeat={setPlayBeat}
                        onDone={() => setPlaying(false)} />
                ) : (
                    <div className="anim-empty">
                        <span className="anim-empty-icon"><LuFilm size={22} /></span>
                        <div className="anim-empty-title">{t('还没有动画片段')}</div>
                        <div className="anim-empty-desc">{t('片段是一串造型，加上帧率和循环方式。从当前造型开始编排，或者导入现成的动画。')}</div>
                        <button type="button" className="anim-empty-new" disabled={readOnly} onClick={newClip}>
                            <LuPlus size={15} />{t('新建片段')}
                        </button>
                        <div className="anim-empty-or">{t('或者导入')}</div>
                        <div className="anim-empty-imports">
                            {([
                                ['sheet', <LuGrid2X2 key="i" size={18} />, t('精灵图'), t('按行列切开')],
                                ['aseprite', <LuLayers key="i" size={18} />, 'Aseprite', t('每个标签一个片段')],
                                ['gif', <LuImage key="i" size={18} />, 'GIF', t('每帧一张造型')]
                            ] as const).map(([kind, icon, title, sub]) => (
                                <button key={kind} type="button" className="anim-empty-imp" disabled={readOnly}
                                    onClick={() => onImport(kind, list => list[0] && setClipName(list[0]))}>
                                    <span className="anim-empty-imp-icon">{icon}</span>
                                    <span className="anim-empty-imp-title">{title}</span>
                                    <span className="anim-empty-imp-sub">{sub}</span>
                                </button>
                            ))}
                        </div>
                        <div className="anim-empty-tip">{t('造型按「跑1、跑2、跑3」这样命名，会自动认成片段「跑」。')}</div>
                    </div>
                )}
            </div>
            {clip ? <div className="anim-bottom">
                {clip ? (
                    <Timeline target={target} clip={clip} frames={frames} frame={frameNow} beat={headBeat} fallback={fallback} readOnly={readOnly}
                        playing={isPlaying} setPlaying={setPlaying} still={still} selectedKey={key} openMenu={openMenu}
                        onSelect={select}
                        onBeat={b => {
                            setPlaying(false);
                            setBeat(b);
                            let acc = 0;
                            for (let i = 0; i < frames.length; i++) {
                                if (b < acc + frames[i].d || i === frames.length - 1) {
                                    setFrame(i);
                                    break;
                                }
                                acc += frames[i].d;
                            }
                        }}
                        onFrames={patchFrames}
                        onClip={patchClip}
                        onTracks={patchTracks}
                        valueAt={valueAt}
                        onAdd={el => togglePick('frame', el)}
                        onAddTrack={el => togglePick('track', el)}
                        onSelectKey={sel => {
                            setKeySel(sel);
                            if (sel) {
                                setPlaying(false);
                                setBeat(tracks[sel.track]?.keys[sel.key]?.[0] ?? null);
                            }
                        }} />
                ) : null}
            </div> : null}
            {clip ? (
                <Dock icon={<LuFilm size={16} />} title={clip.name}
                    sub={clip.auto ? t('按造型名识别') : t('{n} 帧 · {loop}', {n: frames.length, loop: t(LOOP_NAME[clip.loop])})}>
                    <Sec id="anim-clip-play" title={t('播放')}>
                        <Row label={t('名字')}><NameField value={clip.name} disabled={readOnly} onCommit={name => rename(clip, name)} /></Row>
                        <Row label={t('帧率')}><Num value={clip.fps} min={1} max={30} hard={[1, 60]} suffix="fps" disabled={readOnly}
                            onChange={fps => patchClip(() => ({fps}), `anim:fps:${clip.name}`)} /></Row>
                        <Row label={t('循环')}>
                            <Select<LoopMode> value={clip.loop} className="p2-select anim-sel-wide" disabled={readOnly}
                                options={LOOPS.map(o => ({value: o.value, label: t(o.title)}))}
                                onChange={loop => patchClip(() => ({loop}))} />
                        </Row>
                        <div className="anim-note anim-pad">
                            {clip.loop === 'once' || clip.loop === 'hold' ? t('一次性动画：盖在平时动画上，播完回去') : t('平时动画：被播放时记下，作为默认')}
                        </div>
                    </Sec>
                    {key ? (
                        <Sec id="anim-clip-key" title={t('关键帧 · {track}', {track: t(trackInfo(tracks[key.track].prop).label)})}
                            right={readOnly ? null : (
                                <button type="button" className="fx-icon" title={t('删除关键帧')} disabled={tracks[key.track].keys.length <= 1}
                                    onClick={() => {
                                        patchTracks(list => list.map((x, i) => (i === key.track ? {...x, keys: x.keys.filter((_, k) => k !== key.key)} : x)));
                                        setKeySel(null);
                                    }}><LuTrash2 size={14} /></button>
                            )}>
                            <Row label={t('位置')}>
                                <span className="anim-value">{t('第 {b} 拍', {b: tracks[key.track].keys[key.key][0]})}</span>
                            </Row>
                            <Row label={t('值')}>
                                {tracks[key.track].prop === 'visible' ? (
                                    <Segmented<'1' | '0'> value={tracks[key.track].keys[key.key][1] >= 0.5 ? '1' : '0'} disabled={readOnly}
                                        options={[{value: '1', label: t('显示')}, {value: '0', label: t('隐藏')}]}
                                        onChange={x => patchTracks(list => list.map((tr, i) => (i === key.track ? {...tr,
                                            keys: tr.keys.map((k, j) => (j === key.key ? [k[0], Number(x)] as [number, number] : k))} : tr)))} />
                                ) : (
                                    <Num value={tracks[key.track].keys[key.key][1]} disabled={readOnly}
                                        min={trackInfo(tracks[key.track].prop).min} max={trackInfo(tracks[key.track].prop).max}
                                        suffix={trackInfo(tracks[key.track].prop).unit || undefined}
                                        onChange={x => patchTracks(list => list.map((tr, i) => (i === key.track ? {...tr,
                                            keys: tr.keys.map((k, j) => (j === key.key ? [k[0], x] as [number, number] : k))} : tr)),
                                        `anim:keyv:${clip.name}:${key.track}:${key.key}`)} />
                                )}
                            </Row>
                            {tracks[key.track].prop === 'visible' ? null : (
                                <Row label={t('插值')}>
                                    <Segmented<Ease> value={tracks[key.track].ease} disabled={readOnly}
                                        options={[{value: 'step', label: t('跳变')}, {value: 'linear', label: t('线性')}, {value: 'ease', label: t('缓动')}]}
                                        onChange={ease => patchTracks(list => list.map((tr, i) => (i === key.track ? {...tr, ease} : tr)))} />
                                </Row>
                            )}
                        </Sec>
                    ) : null}
                    <Sec id="anim-clip-frame" title={t('第 {n} 帧', {n: frameNow + 1})}>
                        <Row label={t('造型')}><span className="anim-value">{frames[frameNow] ? shortName(frames[frameNow].costume) : '—'}</span></Row>
                        <Row label={t('时长')}>
                            <Num value={frames[frameNow]?.d ?? 1} min={0.5} max={8} step={0.5} suffix={t('拍')} disabled={readOnly}
                                onChange={d => patchFrames(list => list.map((x, k) => (k === frameNow ? {...x, d} : x)), `anim:dur:${clip.name}:${frameNow}`)} />
                        </Row>
                    </Sec>
                    {variants.length ? (
                        <Sec id="anim-clip-variants" title={t('外观')}>
                            {variants.map(name => {
                                const n = clip.frames[name]?.length ?? 0;
                                return (
                                    <div key={name} className={`anim-variant${name === v ? ' is-on' : ''}`} onClick={() => setVariant(name)}>
                                        <span className={`anim-variant-mark${n ? ' is-ok' : ''}`}>{n ? <LuCheck size={12} /> : <LuMinus size={12} />}</span>
                                        <span className="anim-variant-name">{name}</span>
                                        <span className="anim-variant-sub">{n ? t('{n} 帧', {n}) : t('没有，借用「{v}」', {v: variants.find(x => clip.frames[x]?.length) ?? ''})}</span>
                                    </div>
                                );
                            })}
                        </Sec>
                    ) : null}
                </Dock>
            ) : null}
            {pick && clip && pick.kind === 'track' ? (
                <TrackPicker anchor={pick.anchor} opener={pick.opener} has={tracks.map(tr => tr.prop)} onClose={() => setPick(null)}
                    onPick={prop => {
                        const info = TRACKS.find(x => x.prop === prop);
                        patchTracks(list => [...list, {prop, ease: prop === 'visible' ? 'step' : 'linear', keys: [[0, info?.base ?? 0]]}]);
                        setKeySel({track: tracks.length, key: 0});
                    }} />
            ) : null}
            {pick && clip && pick.kind === 'frame' ? (
                <FramePicker anchor={pick.anchor} opener={pick.opener} target={target} frames={api.frames}
                    used={frames.reduce<Record<string, number>>((m, f) => ({...m, [f.costume]: (m[f.costume] ?? 0) + 1}), {})}
                    onClose={() => setPick(null)}
                    onPick={full => patchFrames(list => [...list, {costume: full, d: 1}])} />
            ) : null}
        </div>
    );
};
