import React, {useRef, useState} from 'react';
import {t} from '@/i18n';
import {toast} from '@/ui/toast';
import CatThumb from './CatThumb';
import {ALL_CATS, makeTemplate, readTemplate, resolveCat, type Cat} from './cats';
import {ColourSwatch} from '@/ui/ColourPicker';
import type {ThemeDoc} from './model';

/**
 * 主题工作室的「猫猫」一页。
 *
 * Scratch 2020 年愚人节把帽子积木换成了猫头，这里把它做成主题的一部分：挑一只，
 * 或者自己画一只。
 *
 * 单独一个文件是因为 ThemePanel 已经九百多行了，再塞一页进去没人读得动；也因为
 * 这一页自己有状态（正在传的那张图、模板下载），和别的页没有关系。
 */

/** 装饰图最大多少字节。太大的图每块帽子积木都要画一遍，拖起来会卡。 */
const MAX_IMAGE = 512 * 1024;

const readFile = (file: File): Promise<string> => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(t('无法读取此文件')));
    reader.readAsText(file);
});

const download = (name: string, text: string, type: string): void => {
    const blob = new Blob([text], {type});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    // 立刻撤会让下载断掉，等一会儿再放。
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
};

const CatPage: React.FC<{
    current: ThemeDoc;
    edit: (label: string, change: (doc: ThemeDoc) => void) => void;
}> = ({current, edit}) => {
    const cat = current.cat ?? null;
    const chosen = cat?.id ?? '';
    const custom = cat?.custom;
    const upload = useRef<HTMLInputElement>(null);
    const [busy, setBusy] = useState(false);

    /** 积木的颜色：小样上用事件类那一档，帽子积木多半是事件。 */
    const colour = current.categories.event?.primary ?? '#ffbf00';

    const pick = (id: string): void => edit(`cat-${id}`, doc => {
        doc.cat = id ? {...(doc.cat ?? {}), id} : null;
    });

    const takeFile = async (file: File): Promise<void> => {
        setBusy(true);
        try {
            const text = await readFile(file);
            const made = readTemplate(text);
            if ('error' in made) {
                toast.error(made.error);
                return;
            }
            if (made.image.length > MAX_IMAGE) {
                toast.error(t('图片过大（超过 {max} KB）', {max: Math.round(MAX_IMAGE / 1024)}));
                return;
            }
            edit('cat-custom', doc => {
                const was = doc.cat?.custom;
                doc.cat = {
                    ...(doc.cat ?? {}),
                    id: 'custom',
                    custom: {
                        name: file.name.replace(/\.svg$/i, ''),
                        images: [made.image],
                        hatPath: made.hatPath,
                        // 颜色保留上一次调好的，没有就用原版猫那一套
                        ear: was?.ear ?? '#ffd5e6',
                        face: was?.face ?? '#00000099'
                    }
                };
            });
            toast.success(t('已应用'));
        } catch (err) {
            toast.error((err as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const shown: Cat | null = resolveCat(cat);

    return (
        <>
            <section className="tp-section">
                <header className="tp-section-head">
                    <span className="tp-section-title">{t('猫猫帽子积木')}</span>
                </header>
                <div className="tp-card">
                    <div className="tp-row">
                        <div className="tp-row-label">
                            {t('开启')}
                            <span className="tp-row-hint">
                                {t('Scratch 2020 年愚人节的彩蛋')}
                            </span>
                        </div>
                        <div className="tp-row-control">
                            <button
                                type="button"
                                className={`tp-toggle${cat ? ' is-on' : ''}`}
                                role="switch"
                                aria-checked={Boolean(cat)}
                                onClick={() => pick(cat ? '' : 'scratch-cat')}
                            ><span /></button>
                        </div>
                    </div>
                    {cat ? (
                        <div className="tp-row">
                            <div className="tp-row-label">
                                {t('眼睛跟着鼠标')}
                                <span className="tp-row-hint">
                                    {t('此功能中唯一持续运行的部分，积木较多的作品建议关闭')}
                                </span>
                            </div>
                            <div className="tp-row-control">
                                <button
                                    type="button"
                                    className={`tp-toggle${cat.eyes ? ' is-on' : ''}`}
                                    role="switch"
                                    aria-checked={Boolean(cat.eyes)}
                                    onClick={() => edit('cat-eyes', doc => {
                                        if (doc.cat) {
                                            doc.cat = {...doc.cat, eyes: !doc.cat.eyes};
                                        }
                                    })}
                                ><span /></button>
                            </div>
                        </div>
                    ) : null}
                    {/*
                      * 声明一句就够，别写成一段警告。
                      *
                      * 猫头是照着原版帽子那条曲线画的；主题里把帽子高度、圆角调过之后，
                      * 猫脸的位置对不上是必然的 —— 说清楚让人自己权衡，不要替他禁掉。
                      */}
                    {cat && current.blockShape ? (
                        <div className="tp-note">
                            {t('已在「外观」中修改积木形状。猫脸按原版帽子绘制，二者叠加时可能无法对齐。')}
                        </div>
                    ) : null}
                </div>
            </section>

            {cat ? (
                <section className="tp-section">
                    <header className="tp-section-head">
                        <span className="tp-section-title">{t('选择一只')}</span>
                        <span className="tp-section-hint">{t('{n} 只', {n: ALL_CATS.length})}</span>
                    </header>
                    <div className="tp-card">
                        <div className="tp-cat-grid">
                            {ALL_CATS.map(item => (
                                <button
                                    type="button"
                                    key={item.id}
                                    className={`tp-cat${chosen === item.id ? ' is-on' : ''}`}
                                    title={item.author ? t('{name} · {author} 绘制', {name: t(item.name ?? item.id), author: item.author}) : t(item.name ?? item.id)}
                                    onClick={() => pick(item.id)}
                                >
                                    <CatThumb cat={item} colour={colour} />
                                    <span className="tp-cat-name">{t(item.name ?? item.id)}</span>
                                </button>
                            ))}
                            {custom ? (
                                <button
                                    type="button"
                                    className={`tp-cat${chosen === 'custom' ? ' is-on' : ''}`}
                                    title={custom.name ?? t('自绘')}
                                    onClick={() => pick('custom')}
                                >
                                    <CatThumb cat={{id: 'custom', ...custom}} colour={colour} />
                                    <span className="tp-cat-name">{custom.name || t('自绘')}</span>
                                </button>
                            ) : null}
                        </div>
                    </div>
                </section>
            ) : null}

            {cat ? (
                <section className="tp-section">
                    <header className="tp-section-head">
                        <span className="tp-section-title">{t('自行绘制')}</span>
    
                    </header>
                    <div className="tp-card">
                        <div className="tp-row">
                            <div className="tp-row-label">
                                {t('模板')}
                                <span className="tp-row-hint">
                                    {t('浅灰色图层仅作参考，上传时会自动移除')}
                                </span>
                            </div>
                            <div className="tp-row-control">
                                <button
                                    type="button"
                                    className="tp-btn"
                                    onClick={() => download('cat-template.svg', makeTemplate(), 'image/svg+xml')}
                                >{t('下载模板')}</button>
                                <label className="tp-btn">
                                    {busy ? t('读取中…') : (custom ? t('换一张') : t('上传'))}
                                    <input
                                        ref={upload}
                                        type="file"
                                        accept=".svg,image/svg+xml"
                                        hidden
                                        onChange={e => {
                                            const file = e.target.files?.[0];
                                            e.target.value = '';
                                            if (file) {
                                                void takeFile(file);
                                            }
                                        }}
                                    />
                                </label>
                            </div>
                        </div>
                        {custom ? (
                            <>
                                <div className="tp-row">
                                    <div className="tp-row-label">{t('耳朵内侧')}</div>
                                    <div className="tp-row-control">
                                        <ColourSwatch
                                            value={custom.ear ?? '#ffd5e6'}
                                            alpha
                                            showHex
                                            title={t('耳朵内侧')}
                                            onChange={next => edit('cat-ear', doc => {
                                                if (doc.cat?.custom) {
                                                    doc.cat = {...doc.cat, custom: {...doc.cat.custom, ear: next}};
                                                }
                                            })}
                                        />
                                    </div>
                                </div>
                                <div className="tp-row">
                                    <div className="tp-row-label">
                                        {t('眼睛和嘴')}
                                        <span className="tp-row-hint">{t('若绘制的图案完全遮住猫脸，请将其设为透明')}</span>
                                    </div>
                                    <div className="tp-row-control">
                                        <ColourSwatch
                                            value={custom.face ?? '#000000'}
                                            alpha
                                            showHex
                                            title={t('眼睛和嘴')}
                                            onChange={next => edit('cat-face', doc => {
                                                if (doc.cat?.custom) {
                                                    doc.cat = {...doc.cat, custom: {...doc.cat.custom, face: next}};
                                                }
                                            })}
                                        />
                                        <button
                                            type="button"
                                            className="tp-link is-danger"
                                            onClick={() => edit('cat-drop', doc => {
                                                if (doc.cat) {
                                                    const next = {...doc.cat};
                                                    delete next.custom;
                                                    doc.cat = next.id === 'custom' ? {...next, id: 'scratch-cat'} : next;
                                                }
                                            })}
                                        >{t('删除自绘猫')}</button>
                                    </div>
                                </div>
                            </>
                        ) : null}
                    </div>
                </section>
            ) : null}

            {shown?.author ? (
                <p className="tp-credit">
                    {t('此猫由 {author} 绘制。预设猫来自 Gandi 的 BlockStyle 扩展。', {author: shown.author})}
                </p>
            ) : null}
        </>
    );
};

export default CatPage;
