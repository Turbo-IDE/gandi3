import React, {useRef, useState} from 'react';
import ContextMenu, {type ContextMenuState} from '@/ui/ContextMenu';
import {toast} from '@/ui/toast';
import {choiceFor, iconFor} from '@/files/FileIcon';
import {glyphOf, ICON_SLOTS, type IconSlot} from '@/files/icons/glyphs';
import {t, tm} from '@/i18n';
import {
    FILE_ICON_PRESETS, MAX_FILE_ICON_LENGTH, resolveFileIcons, type FileIconPreset, type ThemeDoc
} from './model';

/**
 * 主题工作室的「图标」页：文件树用哪套图标，单个图标换成别的。
 *
 * 换上去的图直接存在主题里（data URL），导出主题时跟着走。一个单独的文件：这个面板已经九百多行了。
 */

const PRESET_INFO: Record<FileIconPreset, {label: string; hint: string}> = {
    line: {label: tm('线描'), hint: tm('与工具栏线条风格一致，按类别着色')},
    solid: {label: tm('实心'), hint: tm('整块实心，小尺寸最醒目')},
    material: {label: 'Material', hint: tm('每种文件带自己的颜色和标志')}
};

/** 预设卡片上摆哪几个：结构、声音、代码、媒体各来几个，一眼看出这一套的画风。 */
const SAMPLE: IconSlot[] = ['folder', 'page', 'sound', 'js', 'json', 'image', 'video', 'ext'];

/** 上传的图缩到这么大：树里最大显示 20px，高分屏和声音列表的卡片上也够用。 */
const ICON_EDGE = 64;

/** 矢量图小的话原样留着，放大不糊；用的时候只进 `<img>`，里面的脚本跑不起来。 */
const KEEP_SVG_BELOW = 32 * 1024;

const readDataUrl = (blob: Blob): Promise<string> => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(t('无法读取此文件')));
    reader.readAsDataURL(blob);
});

/** 把一张图整成能存进主题的样子：缩小、转成 data URL。动图只留第一帧：树里动起来太抢眼。 */
const prepareIcon = async (file: File): Promise<string> => {
    if (file.type === 'image/svg+xml' && file.size <= KEEP_SVG_BELOW) {
        return readDataUrl(file);
    }
    const url = URL.createObjectURL(file);
    try {
        const image = new Image();
        image.src = url;
        await image.decode();
        const width = image.naturalWidth || ICON_EDGE;
        const height = image.naturalHeight || ICON_EDGE;
        const scale = Math.min(1, ICON_EDGE / Math.max(width, height));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(width * scale));
        canvas.height = Math.max(1, Math.round(height * scale));
        canvas.getContext('2d')?.drawImage(image, 0, 0, canvas.width, canvas.height);
        return canvas.toDataURL('image/webp', 0.9);
    } finally {
        URL.revokeObjectURL(url);
    }
};

const IconPage: React.FC<{
    current: ThemeDoc;
    edit: (label: string, change: (doc: ThemeDoc) => void) => void;
}> = ({current, edit}) => {
    const resolved = resolveFileIcons(current);
    const {preset, slots} = resolved;
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const fileInput = useRef<HTMLInputElement>(null);
    const uploadingFor = useRef<IconSlot | null>(null);

    const pickPreset = (next: FileIconPreset): void => edit('file-icon-preset', doc => {
        doc.fileIcons = {...resolveFileIcons(doc), preset: next};
    });

    const setSlot = (slot: IconSlot, choice: string | null): void => edit(`file-icon-${slot}`, doc => {
        const next = {...resolveFileIcons(doc).slots};
        if (choice) {
            next[slot] = choice;
        } else {
            delete next[slot];
        }
        doc.fileIcons = {preset: resolveFileIcons(doc).preset, slots: next};
    });

    const take = async (slot: IconSlot, file: File): Promise<void> => {
        if (!file.type.startsWith('image/')) {
            toast.error(t('需要图片'));
            return;
        }
        try {
            const url = await prepareIcon(file);
            if (url.length > MAX_FILE_ICON_LENGTH) {
                toast.error(t('图片过大（超过 {max} KB）', {max: Math.round(MAX_FILE_ICON_LENGTH / 1024)}));
                return;
            }
            setSlot(slot, url);
        } catch {
            toast.error(t('无法读取此文件'));
        }
    };

    const openMenu = (e: React.MouseEvent, slot: IconSlot): void => {
        const box = e.currentTarget.getBoundingClientRect();
        const mine = slots[slot];
        setMenu({
            x: box.left,
            y: box.bottom + 2,
            items: [
                {
                    label: t('跟随预设'),
                    icon: iconFor(slot, choiceFor(slot, {preset, slots: {...slots, [slot]: undefined}}), null, 16),
                    hint: mine ? '' : '✓',
                    onClick: () => setSlot(slot, null)
                },
                ...FILE_ICON_PRESETS.map((id, i) => ({
                    label: t(PRESET_INFO[id].label),
                    icon: iconFor(slot, id, null, 16),
                    hint: mine === id ? '✓' : '',
                    border: i === 0,
                    onClick: () => setSlot(slot, id)
                })),
                {
                    label: t('上传图片…'),
                    border: true,
                    hint: mine && !(FILE_ICON_PRESETS as readonly string[]).includes(mine) ? '✓' : '',
                    onClick: () => {
                        uploadingFor.current = slot;
                        fileInput.current?.click();
                    }
                }
            ]
        });
    };

    const changed = Object.keys(slots).length;

    return (
        <>
            <section className="tp-section">
                <header className="tp-section-head">
                    <span className="tp-section-title">{t('文件图标')}</span>
                    <span className="tp-section-hint">{t('文件树使用的图标集')}</span>
                </header>
                <div className="tp-iconsets">
                    {FILE_ICON_PRESETS.map(id => (
                        <button
                            type="button"
                            key={id}
                            className={`tp-iconset${id === preset ? ' is-on' : ''}`}
                            aria-pressed={id === preset}
                            onClick={() => pickPreset(id)}
                        >
                            <span className="tp-iconset-name">{t(PRESET_INFO[id].label)}</span>
                            <span className="tp-iconset-row">
                                {SAMPLE.map(slot => <React.Fragment key={slot}>{iconFor(slot, id, null, 18)}</React.Fragment>)}
                            </span>
                            <span className="tp-iconset-hint">{t(PRESET_INFO[id].hint)}</span>
                        </button>
                    ))}
                </div>
            </section>

            <section className="tp-section">
                <header className="tp-section-head">
                    <span className="tp-section-title">{t('单个图标')}</span>
                    <span className="tp-section-hint">{t('点击可更换，或上传自己的图片；导出主题时将一并导出')}</span>
                    {changed ? (
                        <span className="tp-section-aside">
                            <button
                                type="button"
                                className="tp-link is-danger"
                                onClick={() => edit('file-icon-reset', doc => {
                                    doc.fileIcons = {preset: resolveFileIcons(doc).preset};
                                })}
                            >{t('全部恢复')}</button>
                        </span>
                    ) : null}
                </header>
                <div className="tp-card">
                    <div className="tp-icon-grid tp-fileicons">
                        {ICON_SLOTS.map(slot => {
                            const name = t(glyphOf(slot).name);
                            return (
                                <button
                                    type="button"
                                    key={slot}
                                    className={`tp-icon-cell tp-fileicon${slots[slot] ? ' is-on' : ''}`}
                                    title={name}
                                    onClick={e => openMenu(e, slot)}
                                >
                                    {iconFor(slot, choiceFor(slot, resolved), null, 22)}
                                    <span className="tp-icon-name">{name}</span>
                                </button>
                            );
                        })}
                    </div>
                </div>
            </section>

            <input
                ref={fileInput}
                type="file"
                accept="image/*"
                hidden
                onChange={e => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file && uploadingFor.current) {
                        void take(uploadingFor.current, file);
                    }
                }}
            />
            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}
        </>
    );
};

export default IconPage;
