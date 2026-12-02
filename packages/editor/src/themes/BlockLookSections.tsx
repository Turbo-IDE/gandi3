import React, {useMemo, useState} from 'react';
import {t, tm} from '@/i18n';
import {toast} from '@/ui/toast';
import {BLOCK_TEXT_GROUP_LABELS, checkBlockText, listBlockMessages} from '@/blocks/blockText';
import {builtinCategoryIcon, CATEGORY_ICON_IDS} from '@/blocks/toolbox';
import type {ThemeDoc} from './model';

/**
 * 主题工作室「积木」那一页底下的两节：**分类图标**和**积木文案**。
 *
 * 和上面那几节（类别色、工作区配色）放在一起，因为它们说的是同一件事 ——
 * 积木看上去是什么样。单独一个文件只是因为 ThemePanel 已经太长。
 */

/** 分类图标最大多少字节。它每次重建积木栏都要解码一次，太大的图会让切分类变卡。 */
const MAX_ICON = 128 * 1024;

const readAsDataUrl = (file: File): Promise<string> => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error(t('无法读取此文件')));
    reader.readAsDataURL(file);
});

/** 分类的中文名，和积木栏里那一列一致。 */
const CATEGORY_NAMES: Record<string, string> = {
    motion: tm('运动'),
    looks: tm('外观'),
    sound: tm('声音'),
    events: tm('事件'),
    control: tm('控制'),
    sensing: tm('侦测'),
    operators: tm('运算'),
    variables: tm('变量'),
    lists: tm('列表', '积木分类'),
    myBlocks: tm('自制积木')
};

export const CategoryIconSection: React.FC<{
    current: ThemeDoc;
    edit: (label: string, change: (doc: ThemeDoc) => void) => void;
}> = ({current, edit}) => {
    const icons = current.categoryIcons ?? {};

    const take = async (id: string, file: File): Promise<void> => {
        if (!/^image\//.test(file.type)) {
            toast.error(t('需要图片'));
            return;
        }
        const url = await readAsDataUrl(file);
        if (url.length > MAX_ICON) {
            toast.error(t('图片过大（超过 {max} KB）', {max: Math.round(MAX_ICON / 1024)}));
            return;
        }
        edit(`icon-${id}`, doc => {
            doc.categoryIcons = {...(doc.categoryIcons ?? {}), [id]: url};
        });
    };

    return (
        <section className="tp-section">
            <header className="tp-section-head">
                <span className="tp-section-title">{t('分类图标')}</span>
            </header>
            <div className="tp-card">
                <div className="tp-icon-grid">
                    {CATEGORY_ICON_IDS.map(id => {
                        const mine = icons[id];
                        return (
                            <div className={`tp-icon-cell${mine ? ' is-on' : ''}`} key={id}>
                                <img src={mine || builtinCategoryIcon(id)} alt="" className="tp-icon-preview" />
                                <span className="tp-icon-name">{t(CATEGORY_NAMES[id] ?? id)}</span>
                                <label className="tp-link">
                                    {mine ? t('换一张') : t('上传')}
                                    <input
                                        type="file"
                                        accept="image/*"
                                        hidden
                                        onChange={e => {
                                            const file = e.target.files?.[0];
                                            e.target.value = '';
                                            if (file) {
                                                void take(id, file);
                                            }
                                        }}
                                    />
                                </label>
                                {mine ? (
                                    <button
                                        type="button"
                                        className="tp-link is-danger"
                                        onClick={() => edit(`icon-reset-${id}`, doc => {
                                            const next = {...(doc.categoryIcons ?? {})};
                                            delete next[id];
                                            doc.categoryIcons = Object.keys(next).length ? next : undefined;
                                        })}
                                    >{t('恢复')}</button>
                                ) : null}
                            </div>
                        );
                    })}
                </div>
            </div>
        </section>
    );
};

/** 一次最多铺多少条。三百多条全铺出来，面板会卡在滚动上。 */
const PAGE = 40;

export const BlockTextSection: React.FC<{
    current: ThemeDoc;
    edit: (label: string, change: (doc: ThemeDoc) => void) => void;
}> = ({current, edit}) => {
    const overrides = current.blockText ?? {};
    const [query, setQuery] = useState('');
    /*
     * 积木库的消息表只在积木库装好之后才有，而且切语言会变。每次渲染都重算不值当，
     * 但也不能只算一次 —— 用语言当键，语言变了自然重算。
     */
    const all = useMemo(() => listBlockMessages(), []);

    const hits = useMemo(() => {
        const q = query.trim().toLowerCase();
        const changed = all.filter(m => overrides[m.key] !== undefined);
        if (!q) {
            // 没搜时只铺改过的：三百多条摊开没人找得到自己要的那一条
            return {rows: changed, more: 0, onlyChanged: true};
        }
        const found = all.filter(m =>
            m.key.toLowerCase().includes(q) ||
            m.current.toLowerCase().includes(q) ||
            (overrides[m.key] ?? '').toLowerCase().includes(q));
        return {rows: found.slice(0, PAGE), more: Math.max(0, found.length - PAGE), onlyChanged: false};
    }, [all, query, overrides]);

    const set = (key: string, value: string): void => {
        const why = value ? checkBlockText(key, value) : null;
        if (why) {
            toast.error(why);
            return;
        }
        edit(`text-${key}`, doc => {
            const next = {...(doc.blockText ?? {})};
            if (value) {
                next[key] = value;
            } else {
                delete next[key];
            }
            doc.blockText = Object.keys(next).length ? next : undefined;
        });
    };

    return (
        <section className="tp-section">
            <header className="tp-section-head">
                <span className="tp-section-title">{t('积木文案')}</span>
            </header>
            <div className="tp-card tp-bt">
                <div className="tp-bt-search">
                    <input
                        className="tp-input"
                        value={query}
                        placeholder={t('搜索积木文字，例如「移动」')}
                        onChange={e => setQuery(e.target.value)}
                    />
                    <span className="tp-bt-tip">{t('%1 %2 为输入框位置，数量和顺序不可更改')}</span>
                </div>
                {hits.rows.length ? (
                    <div className="tp-bt-list">
                        <div className="tp-bt-row is-head">
                            <span />
                            <span>{t('原文')}</span>
                            <span>{t('改成')}</span>
                            <span />
                        </div>
                        {hits.rows.map(m => (
                            <div className="tp-bt-row" key={m.key} title={m.key}>
                                <span className={`tp-bt-cat is-${m.category}`}>
                                    {t(BLOCK_TEXT_GROUP_LABELS[m.category] ?? m.category)}
                                </span>
                                <span className="tp-bt-orig">{m.current}</span>
                                <input
                                    className="tp-input tp-bt-input"
                                    defaultValue={overrides[m.key] ?? ''}
                                    placeholder={t('不改')}
                                    onBlur={e => {
                                        const v = e.target.value.trim();
                                        if (v !== (overrides[m.key] ?? '')) {
                                            set(m.key, v);
                                        }
                                    }}
                                    onKeyDown={e => {
                                        if (e.key === 'Enter') {
                                            (e.target as HTMLInputElement).blur();
                                        }
                                    }}
                                />
                                {overrides[m.key] !== undefined ? (
                                    <button
                                        type="button"
                                        className="tp-link is-danger"
                                        onClick={() => set(m.key, '')}
                                    >{t('恢复')}</button>
                                ) : <span />}
                            </div>
                        ))}
                    </div>
                ) : (
                    <div className="tp-note">
                        {hits.onlyChanged ? t('尚未修改任何一条') : t('没有匹配的积木')}
                    </div>
                )}
                {hits.more ? (
                    <div className="tp-note">{t('另有 {n} 条未显示，请输入更多字符缩小范围', {n: hits.more})}</div>
                ) : null}
            </div>
        </section>
    );
};
