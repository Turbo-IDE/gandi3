import React, {useEffect, useMemo, useRef, useState} from 'react';
import {
    BUILT_IN_FONTS, type FontGroup, cssFamily, customFonts, ensureFont, fontNameFromFile,
    fontStatus, loadLocalFonts, localFonts, localFontsSupported, onFontsChanged, registerFont,
    removeFont, restoreFonts
} from '@/paint2/model/fonts';
import {toast} from './toast';
import './font-select.css';
import {t, tm} from '@/i18n';

/**
 * 选字体：一个下拉加一个上传。
 *
 * 字体本身（内置哪些、远程的怎么下、上传的存哪、怎么注册成 `FontFace`）全在
 * `paint2/model/fonts` 里 —— 那是造型编辑器写的，但它管的是整个应用的字体，不是
 * 画板私有的东西，所以这里直接用，不另存一份。
 *
 * 界面另写一份，是因为造型编辑器那个下拉（`paint2/ui/FontPicker`）的样式在
 * `paint2.css` 里，而那份样式只有打开造型编辑器才加载；主题工作室是随编辑器一起
 * 进来的，不能指望它在。拾色器当初也是这么分的两份，见 `ui/ColourPicker`。
 *
 * 值是**字体族名**（「思源黑体」），不是 CSS 的 font-family 串 —— 要串的地方用
 * `cssFamily` / `parseFamily` 转。
 */

// 组名兼作 id（FontGroup 是字面量联合），不翻；界面上显示的名字见 FontPicker 的 GROUP_TITLES。
const GROUPS: FontGroup[] = ['基础', '西文', '中文', '像素']; // @i18n-ignore
const MINE = tm('我上传的');
const LOCAL = tm('本机');
const UPLOAD = '__upload__';
const READ_LOCAL = '__local__';

const FontSelect: React.FC<{
    value: string;
    onChange: (name: string) => void;
    /** 额外的默认/兜底字族（如积木默认的 Helvetica Neue），始终保留在选项中以便恢复（#734）。 */
    defaultOption?: {name: string; label?: string; group?: FontGroup};
    /** 下拉左边的额外内容，放不下就别放。 */
    className?: string;
}> = ({value, onChange, defaultOption, className}) => {
    const [mine, setMine] = useState<string[]>(() => customFonts());
    const [local, setLocal] = useState<string[]>(() => localFonts());
    // 字体加载完要重画一遍：每一行是用它自己的字形写的。
    const [, bump] = React.useReducer((n: number) => n + 1, 0);
    const file = useRef<HTMLInputElement>(null);

    useEffect(() => {
        void restoreFonts().then(() => setMine(customFonts()));
        return onFontsChanged(() => {
            setMine(customFonts());
            setLocal(localFonts());
            bump();
        });
    }, []);

    /*
     * 本地那些先加载起来，下拉里才写得出各自的字形；远程的不碰 —— 几兆的东西不能
     * 因为看了一眼列表就下载。选中的那个例外，它得真在。
     */
    useEffect(() => {
        for (const spec of BUILT_IN_FONTS) {
            if (!spec.remote) {
                void ensureFont(spec.name);
            }
        }
    }, []);
    useEffect(() => {
        void ensureFont(value);
    }, [value]);

    const groups = useMemo(() => {
        const out: Array<{title: string; rows: Array<{name: string; label: string; note?: string}>}> = GROUPS.map(group => {
            const rows: Array<{name: string; label: string; note?: string}> = BUILT_IN_FONTS
                .filter(spec => spec.group === group)
                .map(spec => ({name: spec.name, label: spec.label, note: spec.remote}));
            if (defaultOption && (defaultOption.group ?? '西文') === group && // @i18n-ignore 组名兼作 id
                !rows.some(r => r.name === defaultOption.name)) {
                rows.unshift({name: defaultOption.name, label: defaultOption.label ?? defaultOption.name});
            }
            return {title: group, rows};
        }).filter(g => g.rows.length > 0);
        if (local.length > 0) {
            out.push({title: t(LOCAL), rows: local.map(name => ({name, label: name, note: undefined}))});
        }
        if (mine.length > 0) {
            out.push({title: t(MINE), rows: mine.map(name => ({name, label: name, note: undefined}))});
        }
        return out;
    }, [mine, local, defaultOption]);

    /** 当前这个值在不在单子里。不在就单开一行，不然下拉会显示成别的字体。 */
    const known = useMemo(
        () => groups.some(g => g.rows.some(r => r.name === value)),
        [groups, value]
    );

    const take = async (chosen?: File): Promise<void> => {
        if (!chosen) {
            return;
        }
        try {
            onChange(await registerFont(
                fontNameFromFile(chosen.name), await chosen.arrayBuffer()
            ));
        } catch {
            // 坏字体文件：单子里不该多出一个选了没效果的名字。
            window.alert(t('无法读取此字体文件。请改用 TTF / OTF / WOFF 文件。'));
        }
    };

    return (
        <span className={`fsel${className ? ` ${className}` : ''}`}>
            <select
                className="fsel-pick"
                value={known ? value : ''}
                style={{fontFamily: cssFamily(value)}}
                onChange={e => {
                    const next = e.target.value;
                    if (next === UPLOAD) {
                        file.current?.click();
                        return;
                    }
                    if (next === READ_LOCAL) {
                        /*
                         * 读本机字体要用户手势 —— 这一下就是。浏览器会弹一次授权框，
                         * 允许之后名单存下来，以后开页面直接有。
                         */
                        void loadLocalFonts().then(n => {
                            toast[n > 0 ? 'success' : 'warn'](n > 0 ?
                                t('读到 {n} 个本机字体', {n}) :
                                t('未读取到本机字体：浏览器不支持，或未授予权限'));
                        });
                        return;
                    }
                    if (next) {
                        onChange(next);
                        void ensureFont(next);
                    }
                }}
            >
                {known ? null : <option value="">{value || t('（跟随系统）')}</option>}
                {groups.map(group => (
                    <optgroup key={group.title} label={group.title}>
                        {group.rows.map(row => (
                            <option
                                key={row.name}
                                value={row.name}
                                /* 没加载好的远程字体没法用自己的字形预览，老实用界面字体。 */
                                style={fontStatus(row.name) === 'ready' ?
                                    {fontFamily: cssFamily(row.name)} : undefined}
                            >{row.note ? `${row.label}（${row.note}）` : row.label}</option>
                        ))}
                    </optgroup>
                ))}
                {localFontsSupported() ? (
                    <option value={READ_LOCAL}>
                        {local.length > 0 ? t('⟳ 重读本机字体…') : t('⌕ 读取本机字体…')}
                    </option>
                ) : null}
                <option value={UPLOAD}>{t('＋ 上传字体…')}</option>
            </select>
            {mine.includes(value) ? (
                <button
                    type="button"
                    className="fsel-drop"
                    title={t('删除此上传字体')}
                    onClick={() => removeFont(value)}
                >{'×'}</button>
            ) : null}
            <input
                ref={file}
                type="file"
                accept=".ttf,.otf,.woff,.woff2,.ttc,font/*"
                style={{display: 'none'}}
                onChange={e => {
                    void take(e.target.files?.[0]);
                    e.target.value = '';
                }}
            />
        </span>
    );
};

export default FontSelect;
