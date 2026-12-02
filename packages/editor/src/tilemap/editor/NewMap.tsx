import React, {useRef, useState} from 'react';
import {LuFolderInput, LuImagePlus, LuX} from 'react-icons/lu';
import {Segmented} from '@/paint2/ui/bits';
import Popover from '@/paint2/ui/Popover';
import {Tag} from '@/paint2/ui/kit';
import {engine} from '@/vm/engine';
import {toast} from '@/ui/toast';
import {t, tm as mark} from '@/i18n';
import '@/paint2/ui/paint2.css';
import {createMapSprite, mapTargets, type NewMapSource, type Orientation, type Slice} from '../api';
import {importAutotiles} from '../rpgmaker';
import {MAP_FILE_TYPES, importMapFiles} from './actions';
import SliceDialog from './SliceDialog';
import './editor.css';
import {assetUrl} from '@/embed/assetBase';

/**
 * 「新建地图」那一屏：选中的角色没有地图时这一页画的就是它；已经在画地图时也能从底部地图条的「＋」打开。
 *
 * 三个起点排第一行，从零开始的放最前，点一下就建好。示例放第二行，建出来是画好一小块的两层地图。
 * 建的是一个**新的**地图角色，不是把地图加到选中的角色上——地图角色显示的是地图不是造型。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const SIZES = ['8', '16', '24', '32', '48', '64'];
const GRIDS: Array<{value: Orientation; label: string}> = [
    {value: 'ortho', label: mark('方格')},
    {value: 'iso', label: mark('等距')},
    {value: 'stagger', label: mark('交错')},
    {value: 'hex', label: mark('六边形')}
];
const SAMPLES: Array<{kind: 'sample' | 'platform' | 'iso' | 'hex'; title: string; file: string; size: string}> = [
    {kind: 'sample', title: mark('俯视'), file: 'sample-farm.png', size: '360%'},
    {kind: 'platform', title: mark('横版'), file: 'sample-platform.png', size: '360%'},
    {kind: 'iso', title: mark('等距'), file: 'sample-iso.png', size: '260%'},
    {kind: 'hex', title: mark('六边形'), file: 'sample-hex.png', size: '260%'}
];
const SAMPLE_BASE = assetUrl('tilemap/');

const NewMap: React.FC<{
    /** 盖在一张已有的地图上面打开的：右上角有关闭，建好之后也关掉。 */
    onClose?: () => void;
}> = ({onClose}) => {
    const [tileSize, setTileSize] = useState('16');
    const [orientation, setOrientation] = useState<Orientation>('ortho');
    const [busy, setBusy] = useState(false);
    const [slicing, setSlicing] = useState<File | null>(null);
    const [importing, setImporting] = useState<{x: number; y: number} | null>(null);
    const fileEl = useRef<HTMLInputElement>(null);
    const tiledEl = useRef<HTMLInputElement>(null);
    const autoEl = useRef<HTMLInputElement>(null);
    const importEl = useRef<HTMLButtonElement>(null);
    const others: Any[] = mapTargets();

    const run = async (work: () => Promise<unknown>, failed: string): Promise<void> => {
        setBusy(true);
        try {
            await work();
            onClose?.();
        } catch (error) {
            toast.error((error as Error).message || failed);
        } finally {
            setBusy(false);
        }
    };
    const create = (source: NewMapSource, slice?: Slice): Promise<void> =>
        run(() => createMapSprite({source, tileSize: Number(tileSize), orientation, slice}), t('无法创建地图'));
    const fromTiled = (files: File[]): Promise<void> => run(() => importMapFiles(files), t('地图导入失败'));
    const fromAutotiles = (file: File): Promise<void> => run(async () => {
        const {terrains, skipped} = await importAutotiles(file);
        toast.success(t('已展开为 {n} 种地形，可在「地形」页签中选择后绘制', {n: terrains}));
        if (skipped) {
            toast.warn(t('{n} 组瀑布未导入', {n: skipped}));
        }
    }, t('瓦片导入失败'));

    return (
        <div className={`tme-new${onClose ? ' is-over' : ''}`}>
            <div className="tme-new-box">
                <div className="tme-new-title">
                    <h3>{t('新建地图')}</h3>
                    {onClose ? (
                        <button type="button" className="p2-icon" title={t('取消')} onClick={onClose}><LuX size={16} /></button>
                    ) : null}
                </div>
                <div className="tme-new-start">
                    <button type="button" className="tme-start" disabled={busy} onClick={() => { create({kind: 'blank'}).catch(() => undefined); }}>
                        <span className="tme-start-art is-blank" />
                        <b>{t('空白地图')}</b>
                        <small>{t('绘制瓦片')}</small>
                    </button>
                    <button type="button" className="tme-start" disabled={busy} onClick={() => fileEl.current?.click()}>
                        <span className="tme-start-art"><LuImagePlus size={28} /></span>
                        <b>{t('使用瓦片图')}</b>
                        <small>png · jpg · svg</small>
                    </button>
                    <button
                        ref={importEl}
                        type="button"
                        className="tme-start"
                        disabled={busy}
                        onClick={() => {
                            const box = importEl.current?.getBoundingClientRect();
                            setImporting(importing ? null : {x: box?.left ?? 0, y: (box?.bottom ?? 0) - 6});
                        }}
                    >
                        <span className="tme-start-art"><LuFolderInput size={28} /></span>
                        <b>{t('导入')}</b>
                        <small>Tiled · LDtk · RPG Maker</small>
                    </button>
                </div>
                <div className="tme-new-opts">
                    <span>{t('格子大小')}</span>
                    <Segmented value={tileSize} options={SIZES.map(size => ({value: size, label: size}))} onChange={setTileSize} />
                    <span style={{marginLeft: 14}}>{t('格子')}</span>
                    <Segmented<Orientation> value={orientation}
                        options={GRIDS.map(grid => ({value: grid.value, label: t(grid.label)}))} onChange={setOrientation} />
                </div>
                <span className="tme-new-label">{t('从示例开始')}</span>
                <div className="tme-new-samples">
                    {SAMPLES.map(sample => (
                        <button key={sample.kind} type="button" className="tme-start" disabled={busy}
                            onClick={() => { create({kind: sample.kind}).catch(() => undefined); }}>
                            <span className="tme-start-art"
                                style={{backgroundImage: `url(${SAMPLE_BASE}${sample.file})`, backgroundSize: sample.size, backgroundPosition: '0 0'}} />
                            <b>{t(sample.title)}</b>
                        </button>
                    ))}
                </div>
                {others.length ? (
                    <div className="tme-new-opts">
                        <span>{t('已有的地图')}</span>
                        <div className="p2-tags">
                            {others.map(other => (
                                <Tag key={other.id} onClick={() => {
                                    engine.vm.setEditingTarget(other.id);
                                    onClose?.();
                                }}>{other.getName()}</Tag>
                            ))}
                        </div>
                    </div>
                ) : null}
            </div>
            {importing ? (
                <Popover at={importing} title={t('导入')} onClose={() => setImporting(null)}>
                    <div className="tme-menu">
                        <button type="button"
                            title={t('Tiled：请同时选择 .tmj、其引用的 .tsj 和图片。LDtk：请同时选择 .ldtk 及其引用的图片')}
                            onClick={() => {
                                setImporting(null);
                                tiledEl.current?.click();
                            }}>{t('Tiled / LDtk 地图…')}</button>
                        <button type="button"
                            title={t('A1 水面、A2 地面、A3 建筑、A4 墙。每种展开为一种地形及整套边角。文件名含 A1–A4 的按对应类型读取')}
                            onClick={() => {
                                setImporting(null);
                                autoEl.current?.click();
                            }}>{t('RPG Maker 自动瓦片…')}</button>
                    </div>
                </Popover>
            ) : null}
            {slicing ? (
                <SliceDialog
                    file={slicing}
                    tile={Number(tileSize)}
                    title={t('切成瓦片')}
                    okLabel={t('创建')}
                    onCancel={() => setSlicing(null)}
                    onDone={slice => {
                        const file = slicing;
                        setSlicing(null);
                        create({kind: 'file', file}, slice).catch(() => undefined);
                    }}
                />
            ) : null}
            <input
                ref={fileEl} type="file" accept="image/png,image/jpeg,image/svg+xml,image/gif,image/bmp" hidden
                onChange={e => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) {
                        setSlicing(file);
                    }
                }}
            />
            <input
                ref={tiledEl} type="file" accept={MAP_FILE_TYPES} multiple hidden
                onChange={e => {
                    const files = Array.from(e.target.files ?? []);
                    e.target.value = '';
                    if (files.length) {
                        fromTiled(files).catch(() => undefined);
                    }
                }}
            />
            <input
                ref={autoEl} type="file" accept="image/png,image/gif,image/bmp" hidden
                onChange={e => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) {
                        fromAutotiles(file).catch(() => undefined);
                    }
                }}
            />
        </div>
    );
};

export default NewMap;
