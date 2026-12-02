import React, {useEffect, useRef} from 'react';
import {LuLayoutGrid, LuMap, LuMapPin, LuPencil, LuPlus, LuSparkles, LuTrash2, LuX} from 'react-icons/lu';
import {Field, NumberField, Segmented, Select} from '@/paint2/ui/bits';
import Drawer from '@/paint2/ui/Drawer';
import {Fold, Switch} from '@/paint2/ui/kit';
import {ColourSwatch} from '@/ui/ColourPicker';
import {ask} from '@/ui/ask';
import {engine} from '@/vm/engine';
import {t, tm as mark} from '@/i18n';
import {
    INDEX_MASK, PLATFORM, SOLID, TAG_BASE, bitsPatch, canPlaceSprites, convertTerrainMask, costOf, isFlat, manager, mapOf, markersOf,
    placeTerrainLayout, terrainTilesOf, tileBits,
    type MapObject, type Orientation, type Terrain, type TerrainLayout, type TerrainMode, type Tilemap, type TileLayer,
    type TilemapStore, type TileInfo, type Tileset
} from '../api';
import {
    duplicateMapOp, removeMapOp, removeObjectOp, addObjectOp, setTileOp, updateLayerOp, updateMapOp, updateObjectOp, updateTerrainOp
} from '../ops';
import {useSettings} from '@/settings';
import {toast} from '@/ui/toast';
import {LAYOUT_LABELS, MODE_LABELS, USER_PREFIX, allLayouts, coverageOf, layoutById, removeSavedLayout, saveLayout} from './terrainEdit';
import {frameRangesOf, rangeOfTile, type TileRange} from '../Palette';
import PolyEditor from '../PolyEditor';
import {update, type Session} from '../session';
import {SHAPE_LIST, ShapeIcon, shapePolygon} from '../shapes';
import {TerrainIcon} from './Toolbar';
import {setUi, type Collide, type Inspect, type Ui} from './state';
import {spanPatch} from './Setup';
import TagChips from './Tags';

/**
 * 右卡片：当前选中东西的设置。卡片头上写着是谁——图层、标记、瓦片、地图、地形。
 *
 * 行就是画板属性卡的那种行（左名字右控件），不常用的折在节里、标题旁带一句摘要。
 * 每一行改了都进撤销栈（连着拖同一个数只算一步）。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface Props {
    spriteId: string;
    target: Any;
    store: TilemapStore;
    map: Tilemap;
    session: Session;
    ui: Ui;
    inspect: Inspect;
    readOnly: boolean;
    revision: number;
}

/** 一行文字：失焦或回车才落定，打到一半的不写进作品。 */
const TextField: React.FC<{
    value: string;
    placeholder?: string;
    className?: string;
    disabled?: boolean;
    onCommit: (value: string) => void;
}> = ({value, placeholder, className, disabled, onCommit}) => (
    <input
        className={`tme-text${className ? ` ${className}` : ''}`}
        key={value}
        defaultValue={value}
        placeholder={placeholder}
        disabled={disabled}
        onBlur={e => {
            if (e.target.value !== value) {
                onCommit(e.target.value);
            }
        }}
        onKeyDown={e => {
            e.stopPropagation();
            if (e.key === 'Enter') {
                e.currentTarget.blur();
            } else if (e.key === 'Escape') {
                e.currentTarget.value = value;
                e.currentTarget.blur();
            }
        }}
    />
);

/** 属性的值：看着像数字就存成数字，积木里拿来算数不用再转。 */
const parseValue = (text: string): string | number => {
    const trimmed = text.trim();
    return trimmed !== '' && Number.isFinite(Number(trimmed)) ? Number(trimmed) : text;
};

/** 属性表：名字 → 值，一行一条。 */
const PropsTable: React.FC<{
    props: Record<string, string | number | boolean>;
    disabled: boolean;
    onChange: (next: Record<string, string | number | boolean>) => void;
}> = ({props, disabled, onChange}) => {
    const keys = Object.keys(props);
    const rewrite = (key: string, value: string | number | boolean | undefined, renameTo?: string): void => {
        const next: Record<string, string | number | boolean> = {};
        for (const k of keys) {
            if (k !== key) {
                next[k] = props[k];
            } else if (typeof value !== 'undefined') {
                next[renameTo ?? k] = value;
            }
        }
        onChange(next);
    };
    if (!keys.length) {
        return null;
    }
    return (
        <div className="tme-props">
            {keys.map((key, at) => (
                // 行的 key 用位置不用名字：改完名字按 Tab，光标要能落进旁边还是原来那一格的值里
                <React.Fragment key={at}>
                    <TextField value={key} className="is-key" disabled={disabled} onCommit={text => {
                        const name = text.trim();
                        if (name && !keys.includes(name)) {
                            rewrite(key, props[key], name);
                        }
                    }} />
                    <TextField value={String(props[key])} disabled={disabled} onCommit={text => rewrite(key, parseValue(text))} />
                    <button type="button" className="p2-icon" title={t('删除此项')} disabled={disabled}
                        onClick={() => rewrite(key, undefined)}><LuX size={12} /></button>
                </React.Fragment>
            ))}
        </div>
    );
};

/** 起一个没用过的属性名：属性、属性 2、属性 3…… */
const freshKey = (keys: string[]): string => {
    let name = t('属性');
    for (let n = 2; keys.includes(name); n++) {
        name = `${t('属性')} ${n}`;
    }
    return name;
};

/** 「＋」加一条属性：加完光标直接落在新那一条的名字上，接着打字就行。 */
const AddProp: React.FC<{disabled: boolean; onClick: () => void}> = ({disabled, onClick}) => (
    <button type="button" className="p2-icon" title={t('添加属性')} disabled={disabled} onClick={e => {
        const group = e.currentTarget.closest('.p2-group');
        onClick();
        window.setTimeout(() => {
            const names = group?.querySelectorAll<HTMLInputElement>('.tme-props input.is-key');
            const last = names?.[names.length - 1];
            last?.focus();
            last?.select();
        }, 40);
    }}>
        <LuPlus size={14} />
    </button>
);

const hexOf = (tint: number[] | null | undefined): string => (tint ?
    `#${[0, 1, 2].map(i => Math.round(Math.max(0, Math.min(1, tint[i])) * 255).toString(16).padStart(2, '0')).join('')}` : '#ffffff');
const rgbaOf = (hex: string): number[] | null => {
    const n = parseInt(hex.slice(1, 7), 16);
    // 纯白就是不染
    return (n & 0xFFFFFF) === 0xFFFFFF ? null : [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255, 1];
};

/* ---- 图层 ---- */

const LayerForm: React.FC<Props & {layer: TileLayer}> = ({spriteId, target, store, map, layer, readOnly}) => {
    const tm = manager();
    const set = (patch: Record<string, unknown>, merge = false): void => updateLayerOp(spriteId, target, map, layer, patch, merge);
    const source = layer.auto ? map.layers.find(other => other.id === layer.auto?.source) : null;
    const parallax = layer.parallax ?? [1, 1];
    /** 这一层改成照着另一层按规则铺（source 是空的：变回手画，格子留着）。 */
    const setAuto = async (sourceId: string): Promise<void> => {
        if (!sourceId) {
            tm.updateLayer(target, map, layer, {auto: null});
            return;
        }
        if (!layer.auto && layer.count > 0 && !(await ask({
            title: t('改为按规则铺设？'),
            body: t('「{name}」上已绘制的 {n} 格将被规则覆盖。', {name: layer.name, n: layer.count}),
            okLabel: t('改成规则层'),
            danger: true
        }))) {
            return;
        }
        // 接着用它原来那套规则；没有就新开一套
        const had = (store.rulesets ?? []).find(item => item.id === layer.auto?.rules);
        const ruleset = had ?? tm.addRuleset(target, {name: layer.name, tilesetId: store.tilesets[0]?.id ?? null});
        tm.updateLayer(target, map, layer, {auto: {source: sourceId, rules: ruleset.id}});
        // 这一层的格子换了一遍，之前画它的撤销记录对不上了
        update(spriteId, {undo: [], redo: []});
    };
    const sources = map.layers.filter(other => other !== layer && other.auto?.source !== layer.id);
    return (
        <>
            <Fold id="tilemap.layer.look" title={t('外观')}>
                <Field label={t('不透明度')}>
                    <NumberField value={Math.round(layer.opacity * 100)} min={0} max={100} suffix="%" disabled={readOnly}
                        onChange={value => set({opacity: Math.round(value) / 100}, true)} />
                </Field>
                <Field label={t('染色')} title={t('整层乘上这个颜色。白色就是不染')}>
                    <span style={{flex: '1 1 auto'}} />
                    <ColourSwatch value={hexOf(layer.tint)} alpha={false} disabled={readOnly}
                        swatches={['#ffffff', '#ffd9a8', '#a8c4ff', '#8e8e9c', '#5a6a9a', '#ffb0b0']}
                        onChange={hex => set({tint: rgbaOf(hex)}, true)} />
                </Field>
            </Fold>
            <Fold id="tilemap.layer.sprites" title={t('和角色')}>
                <Field label={t('碰撞')}>
                    <Segmented
                        value={layer.collide ? 'on' : 'off'}
                        disabled={readOnly}
                        options={[{value: 'on', label: t('参与')}, {value: 'off', label: t('纯装饰'), title: t('此图层的瓦片不阻挡通行，也无法检测标签')}]}
                        onChange={value => set({collide: value === 'on'})}
                    />
                </Field>
                <Field label={t('遮挡')}>
                    <Segmented
                        value={layer.sort === 'row' ? 'row' : 'layer'}
                        disabled={readOnly}
                        options={[
                            {value: 'layer', label: t('整层'), title: t('整个图层位于角色之前或之后，取决于它在图层列表中的位置')},
                            {value: 'row', label: t('按行'), title: t('与排在其上方的角色按脚底位置交错：位于树前时遮住树干，位于树后时被树冠遮住')}
                        ]}
                        onChange={value => set({sort: value})}
                    />
                </Field>
            </Fold>
            <Fold id="tilemap.layer.light" title={t('光照')}>
                <Field label={t('受光')} title={t('场景启用光照时，此图层随明暗变化')}>
                    <NumberField value={Math.round(layer.receive)} min={0} max={100} suffix="%" disabled={readOnly}
                        onChange={value => set({receive: Math.max(0, Math.min(100, Math.round(value)))}, true)} />
                </Field>
                <Field label={t('挡光')} title={t('此图层的实心瓦片会像墙一样阻挡光线')}>
                    <Switch on={Boolean(layer.cast)} disabled={readOnly} onChange={cast => set({cast})} />
                </Field>
            </Fold>
            <Fold
                id="tilemap.layer.more" title={t('更多')} open={false}
                summary={`${t('视差')} ${Math.round(parallax[0] * 100)}% · ${source ? t('依据「{name}」', {name: source.name}) : t('手画')}`}
            >
                <Field label={t('视差')} title={t('镜头移动时此图层的跟随程度。100% 与地图同步移动，小于 100% 则产生远景效果')}>
                    <NumberField value={Math.round(parallax[0] * 100)} label={t('横')} min={0} max={400} suffix="%" disabled={readOnly}
                        onChange={value => set({parallax: [Math.round(value) / 100, parallax[1]]}, true)} />
                    <NumberField value={Math.round(parallax[1] * 100)} label={t('竖')} min={0} max={400} suffix="%" disabled={readOnly}
                        onChange={value => set({parallax: [parallax[0], Math.round(value) / 100]}, true)} />
                </Field>
                {sources.length ? (
                    <Field label={t('内容')} title={t('手动绘制，或按规则根据另一图层的范围自动铺设')}>
                        <Select
                            value={layer.auto?.source ?? ''}
                            disabled={readOnly}
                            options={[
                                {value: '', label: t('手画')},
                                ...sources.map(other => ({value: other.id, label: t('依据「{name}」', {name: other.name})}))
                            ]}
                            onChange={value => { setAuto(value).catch(() => undefined); }}
                        />
                    </Field>
                ) : null}
            </Fold>
        </>
    );
};

/* ---- 标记 ---- */

const round = (value: number): number => Math.round(value * 100) / 100;

const MarkerForm: React.FC<Props & {marker: MapObject}> = ({spriteId, target, map, marker, readOnly}) => {
    const patch = (change: Partial<MapObject>, merge = false): void => updateObjectOp(spriteId, target, map, marker, change, merge);
    const area = marker.w > 0 || marker.h > 0;
    const keys = Object.keys(marker.props ?? {});
    const sprites: Any[] = canPlaceSprites() ? engine.vm.runtime.targets.filter((x: Any) =>
        x.isOriginal && !x.isStage && x !== target && !mapOf(x)) : [];
    /*
     * 标记在哪一格。方格、等距的地图坐标就是「列 × 格宽、行 × 格高」，直接除；交错、六边形压不成一张方格，
     * 地图坐标是画面坐标，哪一格要问格子几何（不然摆在列 8 行 12 的点会显示成 8.5、6.5）。改的时候挪到那一格的正中。
     */
    const flatMap = isFlat(map);
    const gridOf = (): Any => manager()?.constructor?.grid;
    const markerCell: number[] = flatMap ? [0, 0] : Array.from(gridOf()?.cellAt?.(map, marker.x, marker.y, [0, 0]) ?? [0, 0]);
    const moveToCell = (c: number, r: number): void => {
        const centre = gridOf()?.centreOf?.(map, Math.round(c), Math.round(r), [0, 0]);
        if (centre) {
            patch({x: centre[0], y: centre[1]}, true);
        }
    };
    return (
        <>
            <Fold id="tilemap.marker.this" title={t('这一个')}>
                <Field label={t('种类')}>
                    <TextField value={marker.type} disabled={readOnly} onCommit={text => {
                        if (text.trim()) {
                            patch({type: text.trim()});
                            update(spriteId, {objectType: text.trim()});
                        }
                    }} />
                </Field>
                <Field label={t('名字')}>
                    <TextField value={marker.name} placeholder={t('可以不起')} disabled={readOnly} onCommit={text => patch({name: text.trim()})} />
                </Field>
                <Field label={t('位置')}>
                    {flatMap ? (
                        <>
                            <NumberField value={round(marker.x / map.tileWidth)} label={t('列')} step={0.5} scale={0.05} disabled={readOnly}
                                onChange={value => patch({x: value * map.tileWidth}, true)} />
                            <NumberField value={round(marker.y / map.tileHeight)} label={t('行')} step={0.5} scale={0.05} disabled={readOnly}
                                onChange={value => patch({y: value * map.tileHeight}, true)} />
                        </>
                    ) : (
                        <>
                            <NumberField value={markerCell[0]} label={t('列')} step={1} disabled={readOnly}
                                onChange={value => moveToCell(value, markerCell[1])} />
                            <NumberField value={markerCell[1]} label={t('行')} step={1} disabled={readOnly}
                                onChange={value => moveToCell(markerCell[0], value)} />
                        </>
                    )}
                </Field>
                {area ? (
                    <Field label={t('大小')}>
                        <NumberField value={round(marker.w / map.tileWidth)} label={t('宽')} min={0} step={0.5} scale={0.05} disabled={readOnly}
                            onChange={value => patch({w: Math.max(0, value) * map.tileWidth}, true)} />
                        <NumberField value={round(marker.h / map.tileHeight)} label={t('高')} min={0} step={0.5} scale={0.05} disabled={readOnly}
                            onChange={value => patch({h: Math.max(0, value) * map.tileHeight}, true)} />
                    </Field>
                ) : null}
                {sprites.length || marker.sprite ? (
                    <Field label={t('角色')} title={t('游戏开始时，将在此处生成该角色的一个克隆体')}>
                        <Select
                            value={marker.sprite ?? ''}
                            disabled={readOnly}
                            options={[{value: '', label: t('不摆')}, ...sprites.map(sprite => ({value: sprite.getName(), label: sprite.getName()}))]}
                            onChange={value => patch({sprite: value})}
                        />
                    </Field>
                ) : null}
            </Fold>
            <Fold
                id="tilemap.marker.props" title={t('属性')}
                right={<AddProp disabled={readOnly} onClick={() => patch({props: {...marker.props, [freshKey(keys)]: ''}})} />}
            >
                <PropsTable props={marker.props ?? {}} disabled={readOnly} onChange={props => patch({props})} />
            </Fold>
            <div className="p2-group">
                <div className="tme-foot">
                    <button type="button" className="p2-text-button is-quiet" disabled={readOnly} onClick={() => {
                        const copy: Any = {...marker, props: {...marker.props}, x: marker.x + map.tileWidth, y: marker.y + map.tileHeight};
                        delete copy.id;
                        const made = addObjectOp(spriteId, target, map, copy);
                        update(spriteId, {objectId: made.id});
                    }}>{t('复制')}</button>
                    <button type="button" className="p2-text-button is-danger" disabled={readOnly} onClick={() => {
                        removeObjectOp(spriteId, target, map, marker);
                        update(spriteId, {objectId: null});
                    }}><LuTrash2 size={14} />{t('删除')}</button>
                </div>
            </div>
        </>
    );
};

/* ---- 瓦片 ---- */

/** 选中那一块的预览：动画照着帧数和间隔放，大瓦片画整块。 */
const TilePreview: React.FC<{tileset: Tileset; index: number; revision: number}> = ({tileset, index, revision}) => {
    const canvasEl = useRef<HTMLCanvasElement>(null);
    const info = tileset.tiles[index];
    const duration = Math.max(16, info?.duration ?? 150);
    // 每一帧左上角那一格；规则只有 VM 那一份（frames.js）
    const list = tileset.frameTilesOf(index);
    const frames = list.length;
    const key = list.join(',');
    useEffect(() => {
        const canvas = canvasEl.current;
        const image = tileset.image;
        if (!canvas || !image) {
            return undefined;
        }
        const range = rangeOfTile(tileset, index);
        const tilesW = range.c1 - range.c0 + 1;
        const tilesH = range.r1 - range.r0 + 1;
        const res = tileset.resolution || 1;
        const tw = tileset.tileWidth * res;
        const th = tileset.tileHeight * res;
        const margin = (tileset.margin || 0) * res;
        const spacing = (tileset.spacing || 0) * res;
        const box = 72;
        const scale = Math.min(box / (tilesW * tileset.tileWidth), box / (tilesH * tileset.tileHeight));
        const w = tilesW * tileset.tileWidth * scale;
        const h = tilesH * tileset.tileHeight * scale;
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(box * dpr);
        canvas.height = Math.round(box * dpr);
        const c = canvas.getContext('2d');
        if (!c) {
            return undefined;
        }
        const columns = Math.max(1, tileset.columns);
        const paint = (frame: number): void => {
            const at = list[frame] ?? index;
            const col = (at - 1) % columns;
            const row = Math.floor((at - 1) / columns);
            c.setTransform(dpr, 0, 0, dpr, 0, 0);
            c.clearRect(0, 0, box, box);
            c.imageSmoothingEnabled = false;
            c.drawImage(image,
                margin + (col * (tw + spacing)), margin + (row * (th + spacing)),
                (tilesW * tw) + ((tilesW - 1) * spacing), (tilesH * th) + ((tilesH - 1) * spacing),
                (box - w) / 2, (box - h) / 2, w, h);
        };
        paint(0);
        if (frames <= 1) {
            return undefined;
        }
        let raf = 0;
        let shown = 0;
        const tick = (): void => {
            const frame = Math.floor(performance.now() / duration) % frames;
            if (frame !== shown) {
                shown = frame;
                paint(frame);
            }
            raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
        // list 跟着 key 变
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tileset, tileset.image, index, key, duration, revision]);
    return <canvas ref={canvasEl} className="tme-tile-big" />;
};

/** 瓦片的挡光：自动（实心的算墙体）、墙体、物体（往背光的一边投影子）、不挡。 */
type Cast = 'auto' | 'wall' | 'object' | 'none';
const CAST_LABEL: Record<Cast, () => string> = {
    auto: () => t('自动'),
    wall: () => t('墙体'),
    object: () => t('物体'),
    none: () => t('不挡')
};

/** 大瓦片动画的排法：横排（一行放完）、竖排（每行一帧）、多行（每行 N 帧）。 */
type Layout = 'row' | 'column' | 'wrap';

const TileForm: React.FC<Props & {tileset: Tileset; index: number}> = (
    {spriteId, target, store, tileset, index, readOnly, revision}
) => {
    const tm = manager();
    const info = tileset.tiles[index] ?? {};
    const bits = tileBits(tileset, index);
    const solid = (bits & SOLID) !== 0;
    const collide: Collide = solid ? 'solid' : (bits & PLATFORM ? 'platform' : 'none');
    const shape = solid ? (info.shape || 'full') : '';
    const frames = Math.max(1, info.frames ?? 1);
    const step = Math.max(1, info.step ?? 1);
    const span: [number, number] = info.span ? [Math.max(1, info.span[0]), Math.max(1, info.span[1])] : [1, 1];
    const big = span[0] > 1 || span[1] > 1;
    const columns = Math.max(1, tileset.columns);
    const col = (index - 1) % columns;
    const row = Math.floor((index - 1) / columns);
    // 脚底在大瓦片的哪一格：画到地图上时占的是这一格，图往四周伸出去
    // 原点不必落在格线上（作者微调过）：脚底取最近的一格，余下的是微调
    const footC = big && info.origin ? Math.max(0, Math.min(span[0] - 1, Math.round(-info.origin[0] / tileset.tileWidth))) : 0;
    const footR = big && info.origin ? Math.max(0, Math.min(span[1] - 1, Math.round(-info.origin[1] / tileset.tileHeight))) : 0;
    const nudgeX = big && info.origin ? info.origin[0] + (footC * tileset.tileWidth) : 0;
    const nudgeY = big && info.origin ? info.origin[1] + (footR * tileset.tileHeight) : 0;
    const setNudge = (x: number, y: number): void => set({
        origin: [(-footC * tileset.tileWidth) + x, (-footR * tileset.tileHeight) + y]
    }, true);
    /** 图的正中对着脚底这一格的正中（横着）；竖着留在原来那一排。 */
    const centre = (): void => set({
        origin: [-((span[0] - 1) * tileset.tileWidth) / 2, info.origin ? info.origin[1] : -(span[1] - 1) * tileset.tileHeight]
    });
    // 挡光：不写是自动（实心的算墙体，不实心的不挡）
    const cast: Cast = info.cast === 'wall' || info.cast === 'object' || info.cast === 'none' ? info.cast : 'auto';
    const cost = costOf(info);
    const props = info.props ?? {};
    const set = (patch: Record<string, unknown>, merge = false): void => setTileOp(spriteId, target, tileset, index, patch, merge);
    const setCollide = (next: Collide): void => {
        const cleared = bits & ~(SOLID | PLATFORM);
        if (next === 'solid') {
            set(bitsPatch(store, cleared | SOLID));
        } else {
            // 不再实心的瓦片，形状也不留
            set({...bitsPatch(store, next === 'platform' ? cleared | PLATFORM : cleared), shape: '', poly: null});
        }
    };
    const setSpan = (w: number, h: number): void => set(spanPatch(tileset, index, w, h));
    const setProps = (next: Record<string, string | number | boolean>): void => {
        set({props: Object.keys(next).length ? next : null});
    };
    // ---- 动画 ----
    // 二维排（照 Godot）：大瓦片一律这样，帧是从首块起、同样大小的一串块
    const grid = big || (info.animColumns ?? 0) > 0 || Boolean(info.animGap && (info.animGap[0] > 0 || info.animGap[1] > 0));
    const room = tileset.frameRoomOf(index);
    const gap: [number, number] = info.animGap ? [info.animGap[0] || 0, info.animGap[1] || 0] : [0, 0];
    const layout: Layout = info.animColumns === 1 ? 'column' : (info.animColumns ?? 0) > 1 ? 'wrap' : 'row';
    const setFrames = (n: number): void => {
        if (n <= 1) {
            set({frames: 0, duration: 0, step: 0, animColumns: 0, animGap: null, phase: null});
            return;
        }
        // 大瓦片第一次加动画默认错开：树、灌木一个个摆开，同步了整片一起摆很假
        const first = frames <= 1;
        set({frames: Math.min(n, room), duration: info.duration || 150, ...(first && big ? {phase: 'random'} : {})});
    };
    /** 换排法：帧数截到新排法放得下的。 */
    const setArrangement = (patch: Partial<TileInfo>): void => {
        const nextGap = 'animGap' in patch ? patch.animGap : info.animGap;
        const cleanGap = nextGap && (nextGap[0] > 0 || nextGap[1] > 0) ? nextGap : null;
        const merged = {...info, ...patch, animGap: cleanGap};
        set({...patch, animGap: cleanGap, frames: Math.min(frames, tileset.frameRoomOf(index, merged))});
    };
    const setLayout = (next: Layout): void => setArrangement({
        animColumns: next === 'column' ? 1 : next === 'wrap' ? Math.max(2, info.animColumns ?? 2) : 0
    });
    /** 按图识别：照现在的排法往后数，遇到整块透明的就停。 */
    const detectFrames = (): void => {
        const blank: Uint8Array | undefined = tileset.atlas?.blank;
        if (!blank) {
            return;
        }
        const sheetColumns = Math.max(1, tileset.columns);
        let n = 0;
        for (const f of frameRangesOf(tileset, index, {...info, frames: Math.max(2, room)})) {
            let empty = true;
            for (let r = f.r0; r <= f.r1 && empty; r++) {
                for (let c = f.c0; c <= f.c1; c++) {
                    if (!blank[(r * sheetColumns) + c + 1]) {
                        empty = false;
                        break;
                    }
                }
            }
            if (empty) {
                break;
            }
            n++;
        }
        setFrames(Math.max(1, n));
    };
    // 重叠：后几帧压到别的大瓦片或者别的动画的帧上，提示一句（不拦着）
    let clash = '';
    if (grid && frames > 1) {
        const mine = frameRangesOf(tileset, index).slice(1);
        const overlaps = (a: TileRange, b: TileRange): boolean => a.c0 <= b.c1 && b.c0 <= a.c1 && a.r0 <= b.r1 && b.r0 <= a.r1;
        for (const key of Object.keys(tileset.tiles)) {
            const other = Number(key);
            const otherInfo = tileset.tiles[key];
            if (other === index || !otherInfo) {
                continue;
            }
            const theirs = frameRangesOf(tileset, other);
            if (otherInfo.span && (otherInfo.span[0] > 1 || otherInfo.span[1] > 1)) {
                theirs.push(rangeOfTile(tileset, other));
            }
            const k = mine.findIndex(range => theirs.some(their => overlaps(range, their)));
            if (k >= 0) {
                clash = otherInfo.name ?
                    t('第 {k} 帧与「{name}」重叠', {k: k + 2, name: otherInfo.name}) :
                    t('第 {k} 帧与第 {n} 块重叠', {k: k + 2, n: other});
                break;
            }
        }
    }
    return (
        <>
            <TilePreview tileset={tileset} index={index} revision={revision} />
            <Fold id="tilemap.tile.this" title={t('这一块')}>
                <Field label={t('名字')}>
                    <TextField value={info.name ?? ''} placeholder={t('命名后才能在积木中选择')} disabled={readOnly}
                        onCommit={text => set({name: text.trim()})} />
                </Field>
                <Field label={t('碰撞')}>
                    <Segmented<Collide>
                        value={collide}
                        disabled={readOnly}
                        options={[
                            {value: 'none', label: t('不挡')},
                            {value: 'solid', label: t('实心')},
                            {value: 'platform', label: t('平台'), title: t('仅阻挡从上方落下的对象')}
                        ]}
                        onChange={setCollide}
                    />
                </Field>
                {solid ? (
                    <div className="tme-shapes">
                        {SHAPE_LIST.map(def => (
                            <button
                                key={def.name}
                                type="button"
                                disabled={readOnly}
                                className={`tme-shape${shape === def.name ? ' is-on' : ''}`}
                                title={t(def.label)}
                                onClick={() => set({shape: def.name === 'full' ? '' : def.name, poly: null})}
                            ><ShapeIcon name={def.name} /></button>
                        ))}
                        <button
                            type="button"
                            disabled={readOnly}
                            className={`tme-shape${shape === 'poly' ? ' is-on' : ''}`}
                            title={t('自定义绘制：从当前形状开始修改')}
                            onClick={() => {
                                if (shape !== 'poly') {
                                    // 从现在的形状起步，不是从空白开始
                                    set({shape: 'poly', poly: shapePolygon(info.shape).flat()});
                                }
                            }}
                        ><LuPencil size={14} /></button>
                    </div>
                ) : null}
                {shape === 'poly' && Array.isArray(info.poly) ? (
                    <>
                        <PolyEditor
                            tileset={tileset} index={index} poly={info.poly}
                            onChange={next => {
                                // 不成形的（三个点连成一条线）不收
                                if (tm.constructor.shapes.hullOf(next)) {
                                    set({poly: next});
                                }
                            }}
                        />
                        <span className="tme-count">{t('拖顶点；点空白处加一个；右键删掉。按住 Shift 按像素对齐。只能是凸的')}</span>
                    </>
                ) : null}
                <div className="p2-field is-top">
                    <span className="p2-field-label">{t('标签')}</span>
                    <div className="p2-tags">
                        <TagChips
                            spriteId={spriteId} target={target} store={store} disabled={readOnly}
                            isOn={i => (bits & (1 << (i + TAG_BASE))) !== 0}
                            onPick={i => set(bitsPatch(store, bits ^ (1 << (i + TAG_BASE))))}
                            // 在这块瓦片上新加的标签，顺手贴给它
                            onAdded={i => set(bitsPatch(store, bits | (1 << (i + TAG_BASE))))}
                        />
                    </div>
                </div>
            </Fold>
            <Fold
                id="tilemap.tile.size" title={t('大小')} open={false}
                summary={t('{w} × {h} 格', {w: span[0], h: span[1]})}
            >
                <Field label={t('占')} title={t('大于一格的对象（树、房屋）：在地图上仅占「脚底」所在的一格，图像向外延伸')}>
                    <NumberField value={span[0]} label={t('宽')} min={1} max={columns - col} disabled={readOnly}
                        onChange={w => setSpan(Math.round(w), span[1])} />
                    <NumberField value={span[1]} label={t('高')} min={1} max={Math.max(1, tileset.rows - row)} disabled={readOnly}
                        onChange={h => setSpan(span[0], Math.round(h))} />
                </Field>
                {big ? (
                    <div className="p2-field is-top">
                        <span className="p2-field-label">{t('脚底')}</span>
                        <div className="tme-foot-grid" style={{gridTemplateColumns: `repeat(${span[0]}, 18px)`}}>
                            {Array.from({length: span[0] * span[1]}, (_, i) => {
                                const c = i % span[0];
                                const r = Math.floor(i / span[0]);
                                return (
                                    <button
                                        key={i}
                                        type="button"
                                        disabled={readOnly}
                                        className={c === footC && r === footR ? 'is-on' : ''}
                                        onClick={() => set({origin: [-c * tileset.tileWidth, -r * tileset.tileHeight]})}
                                    />
                                );
                            })}
                        </div>
                    </div>
                ) : null}
                {big ? (
                    <Field label={t('微调')} title={t('图相对脚底那一格再挪几个像素：往右、往下是正数。碰撞和标签仍然只算在脚底那一格')}>
                        <NumberField value={nudgeX} label="x" min={-span[0] * tileset.tileWidth} max={span[0] * tileset.tileWidth}
                            disabled={readOnly} onChange={x => setNudge(Math.round(x), nudgeY)} />
                        <NumberField value={nudgeY} label="y" min={-span[1] * tileset.tileHeight} max={span[1] * tileset.tileHeight}
                            disabled={readOnly} onChange={y => setNudge(nudgeX, Math.round(y))} />
                    </Field>
                ) : null}
                {big && !readOnly ? (
                    <Field label="">
                        <button type="button" className="p2-text-button is-quiet"
                            title={t('左右居中：图的正中对着脚底那一格的正中。宽是偶数格时会落在半格上')}
                            onClick={centre}>{t('左右居中')}</button>
                        {nudgeX !== 0 || nudgeY !== 0 ? (
                            <button type="button" className="p2-text-button is-quiet" onClick={() => setNudge(0, 0)}>{t('不微调')}</button>
                        ) : null}
                    </Field>
                ) : null}
            </Fold>
            <Fold
                id="tilemap.tile.anim" title={t('动画')} open={false}
                summary={frames > 1 ?
                    t('{n} 帧 · 每帧 {ms} 毫秒', {n: frames, ms: info.duration || 150}) + (info.phase === 'random' ? ` · ${t('错开')}` : '') :
                    t('不动')}
            >
                <Field label={t('帧数')} title={grid ? t('从此瓦片起，相同大小的瓦片依次轮流放置') : t('此瓦片及其后相邻的瓦片依次轮流放置')}>
                    <NumberField
                        value={frames} min={1} max={room} disabled={readOnly}
                        onChange={n => setFrames(Math.round(n))}
                    />
                    {big && !readOnly ? (
                        <button type="button" className="p2-text-button is-quiet" title={t('从此瓦片向后查找，遇到完全透明的瓦片即停止，之前的瓦片均作为帧')}
                            onClick={detectFrames}>{t('按图识别')}</button>
                    ) : null}
                </Field>
                {frames > 1 ? (
                    <>
                        <Field label={t('每帧')}>
                            <NumberField value={info.duration || 150} min={16} max={60000} suffix={t('毫秒')} disabled={readOnly}
                                onChange={ms => set({duration: Math.round(ms)}, true)} />
                        </Field>
                        {grid ? (
                            <>
                                <Field label={t('排列')}>
                                    <Segmented<Layout>
                                        value={layout}
                                        disabled={readOnly}
                                        options={[
                                            {value: 'row', label: t('横排')},
                                            {value: 'column', label: t('竖排')},
                                            {value: 'wrap', label: t('多行'), title: t('每行的帧数，排满后换到下一行')}
                                        ]}
                                        onChange={setLayout}
                                    />
                                </Field>
                                {layout === 'wrap' ? (
                                    <Field label={t('每行')}>
                                        <NumberField value={info.animColumns ?? 2} min={2} max={255} suffix={t('帧')} disabled={readOnly}
                                            onChange={n => setArrangement({animColumns: Math.max(2, Math.round(n))})} />
                                    </Field>
                                ) : null}
                                <Field label={t('间隔')} title={t('帧与帧之间间隔的格数。帧相邻放置时填 0')}>
                                    <NumberField value={gap[0]} label={t('横')} min={0} max={255} disabled={readOnly}
                                        onChange={n => setArrangement({animGap: [Math.max(0, Math.round(n)), gap[1]]})} />
                                    <NumberField value={gap[1]} label={t('竖')} min={0} max={255} disabled={readOnly}
                                        onChange={n => setArrangement({animGap: [gap[0], Math.max(0, Math.round(n))]})} />
                                </Field>
                            </>
                        ) : (
                            <Field label={t('帧距')} title={t('下一帧相对当前瓦片的偏移块数。帧相邻放置时填 1')}>
                                <NumberField value={step} min={1} max={255} disabled={readOnly}
                                    onChange={n => {
                                        const nextStep = Math.round(n) > 1 ? Math.round(n) : 0;
                                        set({step: nextStep, frames: Math.min(frames, tileset.frameRoomOf(index, {...info, step: nextStep}))});
                                    }} />
                            </Field>
                        )}
                        <Field label={t('播放')}>
                            <Segmented<'sync' | 'random'>
                                value={info.phase === 'random' ? 'random' : 'sync'}
                                disabled={readOnly}
                                options={[
                                    {value: 'sync', label: t('同步'), title: t('地图上所有格子同时切换帧。适用于水面、岩浆等连成一片的瓦片')},
                                    {value: 'random', label: t('错开'), title: t('每格从不同的帧开始。适用于树、火把等单个摆放的对象')}
                                ]}
                                onChange={value => set({phase: value === 'random' ? 'random' : null})}
                            />
                        </Field>
                        {clash ? <span className="tme-count" style={{color: 'var(--g-danger)'}}>{clash}</span> : null}
                    </>
                ) : null}
            </Fold>
            <Fold
                id="tilemap.tile.props" title={t('属性')}
                right={<AddProp disabled={readOnly} onClick={() => setProps({...props, [freshKey(Object.keys(props))]: ''})} />}
            >
                <PropsTable props={props} disabled={readOnly} onChange={setProps} />
            </Fold>
            <Fold
                id="tilemap.tile.more" title={t('更多')} open={false}
                summary={`${t('代价')} ${cost} · ${t('挡光')} ${CAST_LABEL[cast]()}`}
            >
                <Field label={t('寻路代价')} title={t('寻路时进入此格所需的步数。1 为普通；沼泽、草丛等可设置更大的值，使寻路绕开')}>
                    <NumberField value={cost} min={1} max={99} disabled={readOnly}
                        onChange={n => set({cost: Math.max(1, Math.round(n))}, true)} />
                </Field>
                <Field label={t('挡光')} title={t('仅在图层开启「挡光」时生效')}>
                    <Segmented<Cast>
                        value={cast}
                        disabled={readOnly}
                        options={[
                            {value: 'auto', label: CAST_LABEL.auto(), title: t('实心瓦片视为墙体，非实心瓦片不遮挡')},
                            {value: 'wall', label: CAST_LABEL.wall(), title: t('阻挡光线，墙后为暗')},
                            {value: 'object', label: CAST_LABEL.object(), title: t('立于地面的对象，向背光一侧投影')},
                            {value: 'none', label: CAST_LABEL.none()}
                        ]}
                        // 只有「物体」有影子高
                        onChange={value => set(value === 'object' ? {cast: 'object'} : {cast: value === 'auto' ? '' : value, castHeight: 0})}
                    />
                </Field>
                {cast === 'object' ? (
                    <Field label={t('影子高')}>
                        <NumberField value={info.castHeight || span[1] * tileset.tileHeight} min={1} max={999} disabled={readOnly}
                            onChange={n => set({castHeight: Math.round(n)}, true)} />
                    </Field>
                ) : null}
            </Fold>
        </>
    );
};

/* ---- 地图 ---- */

const OrthoIcon = (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M3 3h18v18H3zM12 3v18M3 12h18" />
    </svg>
);
const IsoIcon = (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M12 3 22 12 12 21 2 12zM7 7.5l10 9M17 7.5l-10 9" />
    </svg>
);
const StaggerIcon = (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M7 4l5 4-5 4-5-4zM17 4l5 4-5 4-5-4zM12 12l5 4-5 4-5-4z" />
    </svg>
);
const HexIcon = (
    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
        <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
    </svg>
);

/** 格子的四种摆法。换摆法时格子的高跟着换成那种摆法常见的比例。 */
export const ORIENTATIONS: Array<{
    id: Orientation; label: string; title: string; icon: React.ReactNode;
    height: (tileWidth: number, tilesetHeight: number) => number;
}> = [
    {id: 'ortho', label: mark('方格'), title: mark('标准方格'), icon: OrthoIcon, height: w => w},
    {
        id: 'iso', label: mark('等距'), icon: IsoIcon, height: w => w / 2,
        title: mark('菱形格子，斜视角的地面。瓦片按宽度对齐格子，超出格子高度的部分立于格子之上')
    },
    {
        id: 'stagger', label: mark('交错'), icon: StaggerIcon, height: w => w / 2,
        title: mark('同为菱形，但按行排列，奇数行向右错开半格；整张地图呈矩形')
    },
    {
        id: 'hex', label: mark('六边形'), icon: HexIcon,
        height: (w, h) => Math.max(w, Math.min(h, Math.round(w * 1.25))),
        title: mark('尖角朝上的六边形，按行排列，奇数行向右错开半格；每格有六个相邻格')
    }
];

const MapForm: React.FC<Props & {subject: Tilemap}> = ({spriteId, target, store, subject, session, readOnly}) => {
    const tileset = store.tilesets.find(item => item.id === session.tilesetId) ?? store.tilesets[0] ?? null;
    const set = (patch: Record<string, unknown>, merge = false): void => updateMapOp(spriteId, target, subject, patch, merge);
    return (
        <>
            <Fold id="tilemap.map.this" title={t('这张地图')}>
                <Field label={t('名字')}>
                    <TextField value={subject.name} disabled={readOnly} onCommit={text => {
                        const name = text.trim();
                        // 积木按名字换地图：不能重名
                        if (name && !store.maps.some(other => other !== subject && other.name === name)) {
                            set({name});
                        }
                    }} />
                </Field>
                <Field label={t('大小')} title={t('列数和行数。缩小后，范围外已绘制的格子仍会保留')}>
                    <NumberField value={subject.cols} label={t('列')} min={1} max={4096} disabled={readOnly}
                        onChange={value => set({cols: Math.round(value)}, true)} />
                    <NumberField value={subject.rows} label={t('行')} min={1} max={4096} disabled={readOnly}
                        onChange={value => set({rows: Math.round(value)}, true)} />
                </Field>
                <Field label={t('格子大小')} title={t('每格在舞台上的大小')}>
                    <NumberField value={subject.tileWidth} label={t('宽')} min={1} max={1024} disabled={readOnly}
                        onChange={value => set({tileWidth: Math.round(value)}, true)} />
                    <NumberField value={subject.tileHeight} label={t('高')} min={1} max={1024} disabled={readOnly}
                        onChange={value => set({tileHeight: Math.round(value)}, true)} />
                </Field>
            </Fold>
            <Fold id="tilemap.map.grid" title={t('格子')}>
                <div className="tme-orient">
                    {ORIENTATIONS.map(item => (
                        <button
                            key={item.id}
                            type="button"
                            disabled={readOnly}
                            className={subject.orientation === item.id ? 'is-on' : ''}
                            title={t(item.title)}
                            onClick={() => {
                                if (subject.orientation !== item.id) {
                                    set({
                                        orientation: item.id,
                                        tileHeight: item.height(subject.tileWidth, tileset?.tileHeight ?? subject.tileWidth)
                                    });
                                }
                            }}
                        >{item.icon}{t(item.label)}</button>
                    ))}
                </div>
            </Fold>
            <Fold id="tilemap.map.path" title={t('寻路')}>
                <Field label={t('允许斜向移动')} title={t('寻路和「走一格」是否允许斜向移动')}>
                    <Switch on={Boolean(subject.diagonal)} disabled={readOnly} onChange={diagonal => set({diagonal})} />
                </Field>
            </Fold>
            <div className="p2-group">
                <div className="tme-foot">
                    <button type="button" className="p2-text-button is-quiet" disabled={readOnly} onClick={() => {
                        const made = duplicateMapOp(spriteId, target, subject, t('{name} 副本', {name: subject.name}));
                        update(spriteId, {layerId: made.layers[0]?.id ?? null, zoom: 0, selection: null, objectId: null});
                        setUi(spriteId, {inspect: {kind: 'map', id: made.id}});
                    }}>{t('复制')}</button>
                    <button type="button" className="p2-text-button is-danger" disabled={readOnly || store.maps.length <= 1} onClick={() => {
                        ask({
                            title: t('删除地图「{name}」？', {name: subject.name}),
                            body: t('其图层和标记将一并删除。可撤销。'),
                            okLabel: t('删除'),
                            danger: true
                        }).then(ok => {
                            if (ok) {
                                removeMapOp(spriteId, target, subject);
                                update(spriteId, {layerId: null, zoom: 0, selection: null, objectId: null});
                                setUi(spriteId, {inspect: null});
                            }
                        }).catch(() => undefined);
                    }}><LuTrash2 size={14} />{t('删除')}</button>
                </div>
            </div>
        </>
    );
};

/* ---- 地形（瓦片集设置里） ---- */

/** 预览画的图案：一个有凹口、有洞、有对角相接的岛，加一条横条和一根竖条。 */
const PREVIEW = [
    '............',
    '.####....#..',
    '.######..#..',
    '.##..###.#..',
    '.######.....',
    '...####.###.',
    '....#.......',
    '............'
];

/**
 * 这种地形拼出来的样子：拿真的拼接（terrainEdits）在一张小图上刷一遍固定的图案。改连接、换排法时实时变。
 */
const TerrainPreview: React.FC<{tileset: Tileset; terrain: Terrain; revision: number}> = ({tileset, terrain, revision}) => {
    const canvasEl = useRef<HTMLCanvasElement>(null);
    const key = JSON.stringify(terrainTilesOf(tileset, terrain)) + terrain.mode + terrain.outside + terrain.joins.join(',');
    useEffect(() => {
        const canvas = canvasEl.current;
        const image = tileset.image;
        if (!canvas || !image) {
            return;
        }
        const cols = PREVIEW[0].length;
        const rows = PREVIEW.length;
        const grid = new Map<string, number>();
        const read = (c: number, r: number): number => grid.get(`${c},${r}`) ?? 0;
        const filled: Array<[number, number]> = [];
        PREVIEW.forEach((line, r) => [...line].forEach((ch, c) => {
            if (ch === '#') {
                filled.push([c, r]);
            }
        }));
        let points = filled;
        if (terrain.mode === 'corner') {
            // 看角的地形按角刷：一格整块都是这种地形，它的四个角都得刷上
            const seen = new Set<string>();
            points = [];
            for (const [c, r] of filled) {
                for (const [dc, dr] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
                    if (!seen.has(`${c + dc},${r + dr}`)) {
                        seen.add(`${c + dc},${r + dr}`);
                        points.push([c + dc, r + dr]);
                    }
                }
            }
        }
        const edits: Array<[number, number, number]> = manager().constructor.terrain.terrainEdits(
            read, tileset, terrain, 0, points, true, {cols, rows}, terrain.mode === 'corner');
        for (const [c, r, v] of edits) {
            grid.set(`${c},${r}`, v);
        }
        const cell = Math.max(8, Math.min(20, Math.floor(232 / cols)));
        const ch = cell * (tileset.tileHeight / tileset.tileWidth);
        const dpr = window.devicePixelRatio || 1;
        canvas.width = Math.round(cols * cell * dpr);
        canvas.height = Math.round(rows * ch * dpr);
        canvas.style.width = `${cols * cell}px`;
        canvas.style.height = `${rows * ch}px`;
        const c = canvas.getContext('2d');
        if (!c) {
            return;
        }
        c.setTransform(dpr, 0, 0, dpr, 0, 0);
        c.imageSmoothingEnabled = Boolean(tileset.smooth);
        // 底下一层浅色棋盘，透明的地方看得出来
        for (let r = 0; r < rows; r++) {
            for (let col = 0; col < cols; col++) {
                c.fillStyle = (r + col) % 2 ? 'rgba(128,128,128,0.16)' : 'rgba(128,128,128,0.08)';
                c.fillRect(col * cell, r * ch, cell, ch);
            }
        }
        const res = tileset.resolution || 1;
        const tw = tileset.tileWidth * res;
        const th = tileset.tileHeight * res;
        const margin = (tileset.margin || 0) * res;
        const spacing = (tileset.spacing || 0) * res;
        const columns = Math.max(1, tileset.columns);
        for (const [text, v] of grid) {
            const index = v & INDEX_MASK;
            if (!index) {
                continue;
            }
            const [col, r] = text.split(',').map(Number);
            c.drawImage(image,
                margin + (((index - 1) % columns) * (tw + spacing)), margin + (Math.floor((index - 1) / columns) * (th + spacing)), tw, th,
                col * cell, r * ch, cell, ch);
        }
        // key 已经带上了 tiles、mode、outside、joins
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [tileset, tileset.image, key, revision]);
    return <canvas ref={canvasEl} className="tme-terrain-preview" />;
};

const TerrainForm: React.FC<Props & {tileset: Tileset; terrain: Terrain}> = ({spriteId, target, tileset, terrain, readOnly, ui, revision}) => {
    const settings = useSettings();
    const [saveName, setSaveName] = React.useState('');
    const tiles = terrainTilesOf(tileset, terrain);
    const used = Object.keys(tiles).length;
    const blank: Uint8Array | undefined = tileset.atlas?.blank;
    const unpainted = blank ? Object.keys(tiles).filter(key => blank[Number(key)] === 1).length : 0;
    const coverage = coverageOf(terrain, tiles);
    const layouts = allLayouts();
    void settings;
    const candidates = ui.setupCandidates;
    const set = (patch: Record<string, unknown>): void => updateTerrainOp(spriteId, target, tileset, terrain, patch);
    const startPlace = (id: string): void => setUi(spriteId, {setupTool: 'terrain', setupTerrain: terrain.id, setupTerrainPick: id});
    const labelOf = (layout: TerrainLayout): string => layout.name ?? t(LAYOUT_LABELS[layout.id]?.label ?? layout.id);
    return (
        <>
            <div className="tme-terrain-preview-box">
                <TerrainPreview tileset={tileset} terrain={terrain} revision={revision} />
            </div>
            <Fold id="tilemap.terrain.this" title={t('这种地形')}>
                <Field label={t('名字')}>
                    <TextField value={terrain.name} disabled={readOnly} onCommit={text => {
                        const name = text.trim();
                        // 积木按名字点地形：同一套瓦片集里不能重名
                        if (name && !tileset.terrains.some(other => other !== terrain && other.name === name)) {
                            set({name});
                        }
                    }} />
                </Field>
                <Field label={t('匹配')} title={t('拼接时每块瓦片参考的相邻位置')}>
                    <Segmented<TerrainMode>
                        value={terrain.mode}
                        disabled={readOnly}
                        options={MODE_LABELS.map(item => ({value: item.mode, label: t(item.label), title: t(item.hint)}))}
                        onChange={mode => {
                            // 已经点好的连接换过去：边对边、角对角
                            const next: Record<string, number> = {};
                            for (const key of Object.keys(tiles)) {
                                next[key] = convertTerrainMask(terrain.mode, mode, tiles[key]);
                            }
                            set({mode, tiles: next});
                        }}
                    />
                </Field>
                <span className="tme-count">{t(MODE_LABELS.find(item => item.mode === terrain.mode)?.hint ?? '')}</span>
                {terrain.mode === 'corner' ? null : (
                    <Field label={t('地图外')} title={t('紧贴地图边缘的一侧是否显示边框')}>
                        <Segmented
                            value={terrain.outside}
                            disabled={readOnly}
                            options={[
                                {value: 'same', label: t('视为同类'), title: t('紧贴地图边缘的一侧不显示边框')},
                                {value: 'empty', label: t('视为空')}
                            ]}
                            onChange={outside => set({outside})}
                        />
                    </Field>
                )}
                <span className="tme-count">{used ?
                    t('使用 {n} 块瓦片，覆盖 {k} / {total} 种连接；缺少的连接由最接近的瓦片代替', {n: used, k: coverage.kinds, total: coverage.total}) :
                    t('尚无瓦片。请在图上框选已绘制的区域，或应用下方的排法')}</span>
                {unpainted ? <span className="tme-count" style={{color: 'var(--g-danger)'}}>{t('有 {n} 块尚未绘制（红色虚线框）', {n: unpainted})}</span> : null}
            </Fold>
            <Fold id="tilemap.terrain.layout" title={t('排法')} summary={t('一次性设置一组瓦片的连接')}>
                {candidates && candidates.ids.length > 1 ? (
                    <div className="tme-terrain-candidates">
                        <span className="tme-count">{t('所框选的 {w} × {h} 区域也可能是：', {w: candidates.w, h: candidates.h})}</span>
                        <div className="tme-chip-row">
                            {candidates.ids.map(id => {
                                const layout = layoutById(id);
                                return layout ? (
                                    <button key={id} type="button" className="p2-text-button is-quiet" disabled={readOnly}
                                        onClick={() => set({mode: layout.mode, tiles: placeTerrainLayout(tileset, layout, candidates.at), at: candidates.at})}
                                    >{labelOf(layout)}</button>
                                ) : null;
                            })}
                        </div>
                    </div>
                ) : null}
                {candidates && candidates.ids.length === 0 ? (
                    <span className="tme-count">{t('没有 {w} × {h} 的排法。可应用下方的排法，或在图上逐块设置连接', {w: candidates.w, h: candidates.h})}</span>
                ) : null}
                <div className="tme-layout-list">
                    {layouts.map(layout => (
                        <div key={layout.id} className={`tme-layout${ui.setupTerrainPick === layout.id ? ' is-on' : ''}`}>
                            <button type="button" className="tme-layout-main" disabled={readOnly}
                                title={layout.name ? t('自定义排法') : t(LAYOUT_LABELS[layout.id]?.hint ?? '')}
                                onClick={() => startPlace(layout.id)}>
                                <span className="tme-layout-name">{labelOf(layout)}</span>
                                <span className="tme-layout-size">{layout.width} × {layout.height}</span>
                            </button>
                            {layout.id.startsWith(USER_PREFIX) ? (
                                <button type="button" className="p2-icon" title={t('删除此排法')} disabled={readOnly}
                                    onClick={() => removeSavedLayout(layout.id)}><LuX size={12} /></button>
                            ) : null}
                        </div>
                    ))}
                </div>
                <span className="tme-count">{t('先选择一种排法，再在图上点击其左上角的瓦片。排法未列出时，请使用「框选」后逐块设置连接')}</span>
                {used ? (
                    <Field label={t('保存为排法')} title={t('保存当前瓦片的连接，可直接应用于其他作品或排法相同的图块集')}>
                        <TextField value={saveName} placeholder={terrain.name} disabled={readOnly} onCommit={text => setSaveName(text)} />
                        <button type="button" className="p2-text-button is-quiet" disabled={readOnly} onClick={() => {
                            const made = saveLayout(saveName || terrain.name, tileset, terrain, tiles);
                            if (made) {
                                setSaveName('');
                                toast.success(t('已保存，可在「排法」中应用'));
                            }
                        }}>{t('存')}</button>
                    </Field>
                ) : null}
            </Fold>
            <div className="p2-group">
                <div className="tme-foot">
                    <button type="button" className="p2-text-button is-danger" disabled={readOnly} onClick={() => {
                        ask({
                            title: t('删除地形「{name}」？', {name: terrain.name}),
                            body: t('地图上已拼接的瓦片将保留，但不再自动拼接。'),
                            okLabel: t('删除'),
                            danger: true
                        }).then(ok => {
                            if (ok) {
                                manager().removeTerrain(target, tileset, terrain);
                                setUi(spriteId, {inspect: null, setupTerrain: null});
                            }
                        }).catch(() => undefined);
                    }}><LuTrash2 size={14} />{t('删除地形')}</button>
                </div>
            </div>
        </>
    );
};

/* ---- 总装 ---- */

/** 右卡片在看的东西还在不在；不在了（被删了、换了地图）就是 null。 */
export const resolveInspect = (store: TilemapStore, map: Tilemap, inspect: Inspect | null): Inspect | null => {
    if (!inspect) {
        return null;
    }
    if (inspect.kind === 'layer') {
        return map.layers.some(layer => layer.id === inspect.id) ? inspect : null;
    }
    if (inspect.kind === 'marker') {
        return markersOf(map).some(marker => marker.id === inspect.id) ? inspect : null;
    }
    if (inspect.kind === 'map') {
        return store.maps.some(item => item.id === inspect.id) ? inspect : null;
    }
    const tileset = store.getTileset(inspect.tilesetId);
    if (!tileset) {
        return null;
    }
    if (inspect.kind === 'tile') {
        return inspect.index >= 1 && inspect.index <= tileset.count ? inspect : null;
    }
    return tileset.terrains.some(terrain => terrain.id === inspect.id) ? inspect : null;
};

const Inspector: React.FC<Props> = props => {
    const {spriteId, store, map, inspect} = props;
    let icon: React.ReactNode = null;
    let kind = '';
    let name = '';
    let tail = '';
    let body: React.ReactNode = null;
    if (inspect.kind === 'layer') {
        const layer = map.layers.find(item => item.id === inspect.id);
        if (layer) {
            icon = layer.auto ? <LuSparkles size={15} /> : <LuLayoutGrid size={15} />;
            kind = layer.auto ? t('规则层') : t('图层');
            name = layer.name;
            body = <LayerForm {...props} layer={layer} />;
        }
    } else if (inspect.kind === 'marker') {
        const marker = markersOf(map).find(item => item.id === inspect.id);
        if (marker) {
            icon = <LuMapPin size={15} />;
            kind = marker.w > 0 || marker.h > 0 ? t('区域') : t('标记');
            name = marker.name || marker.type;
            body = <MarkerForm {...props} marker={marker} />;
        }
    } else if (inspect.kind === 'tile') {
        const tileset = store.getTileset(inspect.tilesetId);
        if (tileset) {
            icon = <LuLayoutGrid size={15} />;
            kind = t('瓦片');
            name = tileset.tiles[inspect.index]?.name || t('{n} 号', {n: inspect.index});
            tail = tileset.tiles[inspect.index]?.name ? t('{n} 号', {n: inspect.index}) : '';
            body = <TileForm {...props} tileset={tileset} index={inspect.index} />;
        }
    } else if (inspect.kind === 'map') {
        const subject = store.maps.find(item => item.id === inspect.id);
        if (subject) {
            icon = <LuMap size={15} />;
            kind = t('地图');
            name = subject.name;
            body = <MapForm {...props} subject={subject} />;
        }
    } else {
        const tileset = store.getTileset(inspect.tilesetId);
        const terrain = tileset?.terrains.find(item => item.id === inspect.id);
        if (tileset && terrain) {
            icon = <TerrainIcon size={15} />;
            kind = t('地形');
            name = terrain.name;
            body = <TerrainForm {...props} tileset={tileset} terrain={terrain} />;
        }
    }
    if (!body) {
        return null;
    }
    return (
        <Drawer
            side="right"
            open
            onToggle={() => setUi(spriteId, {inspect: null})}
            className="p2-dock tme-dock"
            titles={{open: t('收起'), closed: t('展开')}}
        >
            <div className="p2-what">
                <span className="p2-what-icon">{icon}</span>
                <span className="p2-what-kind">{kind} ·</span>
                <span className="p2-what-name">{name}</span>
                {tail ? <small>{tail}</small> : null}
            </div>
            <div className="p2-dock-props">
                <div className="p2-design" key={`${inspect.kind}:${'id' in inspect ? inspect.id : inspect.index}`}>{body}</div>
            </div>
        </Drawer>
    );
};

export default Inspector;
