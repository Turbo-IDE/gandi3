import React from 'react';
import {createPortal} from 'react-dom';
import {LuChevronDown, LuX} from 'react-icons/lu';
import {
    BUILT_IN_FONTS, FontGroup, FontStatus, cssFamily, customFonts, ensureFont,
    fontBytes, fontLabel, fontNameFromFile, fontSpec, fontStatus, loadLocalFonts,
    localFonts, localFontsSupported, onFontsChanged, registerFont, removeFont, restoreFonts
} from '../model/fonts';
import {canEmbed} from '../io/fontEmbed';
import {t, tm} from '@/i18n';

/**
 * 字体下拉。
 *
 * 每一行**用它自己的字形**写它自己的名字 —— 字体这种东西，看一眼就知道对不
 * 对，读名字要靠猜。代价是列表展开时得把本地那些字体都加载起来，所以本地字体
 * 全部是几十 KB 的 woff 子集，只有思源黑体一个是 1.5 MB（中文字形没法更小，
 * 而离线也得有一个能用的中文字体）。
 *
 * 中文字体动辄两三兆，全塞进仓库不合适，所以只有思源黑体在本地，其余在选中时
 * 才从 CDN 取，取回来的字节进 IndexedDB —— 第二次起离线也能用。这类字体在列表
 * 里标着大小，选中时显示「下载中」，失败了当场说清楚，而不是点了没反应。
 */

const UPLOAD = '__upload__';
const READ_LOCAL = '__local__';

const GROUPS: FontGroup[] = ['基础', '西文', '中文', '像素']; // @i18n-ignore 组名兼作 id

/** 栏头怎么写。组名本身是 id（字体表里按它归组），显示时才翻。 */
const GROUP_TITLES: Record<FontGroup, string> = {
    基础: tm('基础'), 西文: tm('西文'), 中文: tm('中文'), 像素: tm('像素'), 本机: tm('本机')
};

/** 最近选过的字体，新的在前；只记在这个浏览器里。 */
const RECENT_KEY = 'gandi3.paint2.recentFonts';
const RECENT_MAX = 5;

const loadRecent = (): string[] => {
    try {
        const raw: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]');
        return Array.isArray(raw)
            ? raw.filter((v): v is string => typeof v === 'string').slice(0, RECENT_MAX)
            : [];
    } catch {
        return [];
    }
};

const saveRecent = (list: string[]): void => {
    try {
        localStorage.setItem(RECENT_KEY, JSON.stringify(list));
    } catch {
        // 存不了（隐私模式、被禁）就只在这次打开里有效。
    }
};

interface Row {
    name: string;
    label: string;
    /** 「最近用过」那一组里的行（同一个字体在下面它自己的组里还有一行）。 */
    recent?: boolean;
    /** 远程字体的大小说明。 */
    note?: string;
    /** 上传的字体可以删。 */
    mine?: boolean;
}

const statusNote = (status: FontStatus, note?: string): string | undefined => {
    if (status === 'loading') {
        return t('下载中…');
    }
    if (status === 'failed') {
        return t('下载失败，点击重试');
    }
    if (status === 'ready') {
        return undefined;
    }
    return note ? t(note) : undefined;
};

const FontPicker: React.FC<{value: string; onChange: (font: string) => void}> = ({
    value, onChange
}) => {
    const [open, setOpen] = React.useState(false);
    /** 筛一下。字体多到两百多个的时候，靠翻是找不到的。 */
    const [find, setFind] = React.useState('');
    const [custom, setCustom] = React.useState<string[]>(() => customFonts());
    const [local, setLocal] = React.useState<string[]>(() => localFonts());
    const [recent, setRecent] = React.useState<string[]>(loadRecent);
    // 只是用来在字体加载完之后重画一遍这个下拉，值本身没有意义。
    const [, bump] = React.useReducer((n: number) => n + 1, 0);
    const btn = React.useRef<HTMLButtonElement>(null);
    const menu = React.useRef<HTMLDivElement>(null);
    const file = React.useRef<HTMLInputElement>(null);
    const [pos, setPos] = React.useState<React.CSSProperties>({});

    React.useEffect(() => {
        void restoreFonts().then(() => setCustom(customFonts()));
        return onFontsChanged(() => {
            setCustom(customFonts());
            setLocal(localFonts());
            bump();
        });
    }, []);

    // 选中的字体先保证加载好，不然打开文件时文档里存的字体名一次都没被取过。
    React.useEffect(() => {
        void ensureFont(value);
    }, [value]);

    const groups = React.useMemo(() => {
        const out: {title: string; rows: Row[]}[] = GROUPS.map(group => ({
            title: t(GROUP_TITLES[group]),
            rows: BUILT_IN_FONTS.filter(spec => spec.group === group).map(spec => ({
                name: spec.name, label: t(spec.label), note: spec.remote
            }))
        }));
        if (local.length > 0) {
            out.push({
                title: t('本机'),
                rows: local.map(name => ({name, label: name}))
            });
        }
        if (custom.length > 0) {
            out.push({
                title: t('我上传的'),
                rows: custom.map(name => ({name, label: name, mine: true}))
            });
        }
        const word = find.trim().toLowerCase();
        if (!word) {
            // 最近用过的放最上面，只在没筛的时候出现（筛的时候列表要短而准）。字体被删了、
            // 或本机名单还没读出来的，对不上行就跳过。
            const known = new Map<string, Row>();
            for (const g of out) {
                for (const r of g.rows) {
                    known.set(r.name, r);
                }
            }
            const rows = recent.flatMap(name => {
                const r = known.get(name);
                return r ? [{...r, recent: true}] : [];
            });
            return rows.length > 0 ? [{title: t('最近使用'), rows}, ...out] : out;
        }
        return out
            .map(g => ({...g, rows: g.rows.filter(r => r.label.toLowerCase().includes(word))}))
            .filter(g => g.rows.length > 0);
    }, [custom, local, find, recent]);

    /**
     * 菜单摆哪儿。
     *
     * 两条规矩：**永远待在视口里**，以及**不超过屏幕的六成高**。
     *
     * 原来写的是 `Math.max(160, 可用空间 - 12)` —— 那个下限的意思是「再挤也给 160」，
     * 于是空间不够时菜单直接长到屏幕外面去。字体多到两百多个之后这事一眼就看得见：
     * 单子拖出屏幕，底下那截够不着。现在取「上下哪边宽用哪边」，并且夹死在可用空间里。
     */
    const place = (): void => {
        const box = btn.current?.getBoundingClientRect();
        if (!box) {
            return;
        }
        const GAP = 4;
        const EDGE = 12;
        const below = window.innerHeight - box.bottom - GAP - EDGE;
        const above = box.top - GAP - EDGE;
        /* 再多的字体也不该糊满一屏：六成高，且不超过 520。 */
        const want = Math.min(Math.round(window.innerHeight * 0.6), 520);
        const drop = below >= Math.min(want, above) || below >= above;
        const room = Math.max(120, Math.min(want, drop ? below : above));
        /* 左边也别跑出去：窄屏上按钮贴着右沿时，菜单要往回收。 */
        const width = Math.max(box.width, 240);
        const left = Math.max(8, Math.min(box.left, window.innerWidth - width - 8));
        setPos(drop
            ? {left, top: box.bottom + GAP, minWidth: box.width, maxHeight: room}
            : {
                left, bottom: window.innerHeight - box.top + GAP,
                minWidth: box.width, maxHeight: room
            });
    };

    React.useEffect(() => {
        if (!open) {
            return undefined;
        }
        // 展开时先把本地字体都加载起来，行里的预览才是它自己的字形。远程的不
        // 碰：几兆的东西不能因为看了一眼列表就下载。
        for (const spec of BUILT_IN_FONTS) {
            if (!spec.remote) {
                void ensureFont(spec.name);
            }
        }
        const onDown = (e: PointerEvent): void => {
            const target = e.target as Node;
            if (btn.current?.contains(target) || menu.current?.contains(target)) {
                return;
            }
            setOpen(false);
        };
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                setOpen(false);
            }
        };
        // 移动端软键盘弹出/收起只会改变 innerHeight 而不会改变 innerWidth；
        // 只在宽度真的变了时关闭，避免软键盘一弹出就触发 resize 把字体下拉关掉（反馈 #729）。
        const openWidth = window.innerWidth;
        const onResize = (): void => {
            if (window.innerWidth !== openWidth) {
                setOpen(false);
            }
        };
        /*
         * 面板滚动时关掉，免得菜单飘在错位置 —— 但菜单自己滚不算。
         *
         * 字体有几十种，这张菜单本来就是要滚着看的；而滚动事件一路 capture 到
         * window 上，和「底下的属性栏滚了」长得一模一样。照单全收的结果是：鼠标停
         * 在字体列表上滑一下滚轮，列表就没了。和 bits.tsx 里那个下拉是同一处毛病。
         */
        const onScroll = (e: Event): void => {
            if (menu.current?.contains(e.target as Node)) {
                return;
            }
            setOpen(false);
        };
        window.addEventListener('pointerdown', onDown, true);
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('resize', onResize);
        window.addEventListener('scroll', onScroll, true);
        return () => {
            window.removeEventListener('pointerdown', onDown, true);
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('resize', onResize);
            window.removeEventListener('scroll', onScroll, true);
        };
    }, [open]);

    /*
     * 打开时把当前选中的字体滚到列表正中，别每次都从第一个字体开始。
     *
     * 字体有两百多个，选了一个靠后的再打开，要从头翻一遍才找得回来。自己算 scrollTop，
     * 不用 scrollIntoView：后者会连带滚动祖先，而这张菜单一滚外面就当成「面板滚了」把
     * 菜单关掉（见上面的 onScroll）。只在打开那一刻做，之后用户自己筛、自己滚都不再干预。
     */
    React.useLayoutEffect(() => {
        const el = menu.current;
        if (!open || !el) {
            return;
        }
        // 当前字体就在最上面「最近用过」里：它本来就看得见，别滚走；否则滚到它在完整列表里的位置。
        if (el.querySelector('.p2-select-opt.is-on[data-recent]')) {
            return;
        }
        const row = el.querySelector<HTMLElement>('.p2-select-opt.is-on');
        if (!row) {
            return;
        }
        el.scrollTop = Math.max(0, row.offsetTop - (el.clientHeight - row.offsetHeight) / 2);
    }, [open]);

    /*
     * 菜单短到不用滚的时候，滚轮别漏到底下的面板去。
     *
     * 漏过去面板就滚，面板一滚菜单就关 —— 用户看见的是「鼠标在列表上滑滚轮，列表
     * 没了」。只能用原生监听：React 的 onWheel 是被动的，里面 preventDefault 不算数。
     */
    React.useEffect(() => {
        const el = menu.current;
        if (!open || !el) {
            return undefined;
        }
        const onWheel = (e: WheelEvent): void => {
            if (el.scrollHeight <= el.clientHeight) {
                e.preventDefault();
            }
        };
        el.addEventListener('wheel', onWheel, {passive: false});
        return () => el.removeEventListener('wheel', onWheel);
    }, [open]);

    const pick = async (chosen?: File): Promise<void> => {
        if (!chosen) {
            return;
        }
        try {
            const name = await registerFont(
                fontNameFromFile(chosen.name), await chosen.arrayBuffer()
            );
            remember(name);
            onChange(name);
        } catch {
            // 坏字体文件：下拉里不该多出一个选不出效果的名字。
            window.alert(t('无法读取此字体文件。请改用 TTF / OTF / WOFF 文件。'));
        }
    };

    /** 记一笔「最近用过」：已有的挪到最前，最多留 RECENT_MAX 个。 */
    const remember = (name: string): void => {
        const next = [name, ...recent.filter(n => n !== name)].slice(0, RECENT_MAX);
        setRecent(next);
        saveRecent(next);
    };

    const choose = (name: string): void => {
        remember(name);
        onChange(name);
        setOpen(false);
        void ensureFont(name);
        /*
         * 顺手把字节备上。
         *
         * 造型往外写的时候要拿它打一份字形子集嵌进 SVG，那一步是同步的、来不及现取；
         * 而且本机字体取字节要用户手势 —— 这一下点击正好是。
         */
        void fontBytes(name).then(() => bump());
    };

    const currentSpec = fontSpec(value);
    const currentNote = statusNote(fontStatus(value), currentSpec?.remote);
    /*
     * 本机字体只在这台机器上有：作品发出去，别人那儿没装就会回退成别的字。
     * 「转为轮廓」能把字形烤进图形里，那之后就跟字体无关了。
     */
    /*
     * 这个字体跟不跟着作品走 —— 下拉上那个小标识说的就是这件事。
     *
     * 「随作品」：写造型时会把用到的字形打成子集嵌进 SVG，谁打开都是这个字。
     * 「仅本机」：字节还没到手（远程字体没下完、本机字体没授权），带不上，别人那儿
     * 会回退成别的字。
     */
    const travels = canEmbed(value);
    const BADGE_OK = t('随作品：所用字形将嵌入造型，他人打开时显示相同字体');
    const BADGE_NO = t('仅本机：字体不会随作品保存，他人打开时将显示为其他字体；') +
        t('「转为轮廓」可固定字形');

    return (
        <>
            <button
                ref={btn}
                type="button"
                className={`p2-select${open ? ' is-open' : ''}`}
                title={`${t(fontLabel(value))}${currentNote ? `（${currentNote}）` : ''} —— ${
                    travels ? BADGE_OK : BADGE_NO}`}
                onClick={() => {
                    if (!open) {
                        setFind('');
                        place();
                    }
                    setOpen(o => !o);
                }}
            >
                <span
                    className="p2-select-value"
                    style={{fontFamily: cssFamily(value)}}
                >{t(fontLabel(value))}</span>
                <span style={{
                    flex: '0 0 auto',
                    fontSize: 10,
                    opacity: travels ? 0.55 : 0.9,
                    color: travels ? undefined : 'var(--g-warn, #e0a33a)'
                }}>{currentNote ?? (travels ? t('随作品') : t('仅本机'))}</span>
                <LuChevronDown className="p2-select-chev" size={14} />
            </button>
            {open ? createPortal(
                <div ref={menu} className="p2-select-menu" style={pos}>
                    <input
                        className="p2-select-find"
                        value={find}
                        placeholder={t('搜索字体…')}
                        spellCheck={false}
                        autoFocus={!window.matchMedia?.('(pointer: coarse)').matches}
                        onChange={e => setFind(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === 'Escape') {
                                setOpen(false);
                            }
                            // 打字归输入框，别让上面那颗按钮的键盘处理抢走。
                            e.stopPropagation();
                        }}
                    />
                    {groups.length === 0 ? (
                        <div className="p2-select-opt" style={{opacity: 0.5, cursor: 'default'}}>
                            {t('没有名称匹配的字体')}
                        </div>
                    ) : null}
                    {groups.map(group => (
                        <React.Fragment key={group.title}>
                            <div style={{
                                padding: '6px 10px 2px',
                                fontSize: 10,
                                letterSpacing: '0.06em',
                                opacity: 0.5
                            }}>{group.title}</div>
                            {group.rows.map(row => {
                                const note = statusNote(fontStatus(row.name), row.note);
                                const ready = fontStatus(row.name) === 'ready';
                                return (
                                    <div
                                        key={row.name}
                                        className={`p2-select-opt${
                                            row.name === value ? ' is-on' : ''}`}
                                        role="button"
                                        tabIndex={0}
                                        data-recent={row.recent ? '1' : undefined}
                                        style={{height: 34, gap: 8}}
                                        onClick={() => choose(row.name)}
                                        onKeyDown={e => {
                                            if (e.key === 'Enter' || e.key === ' ') {
                                                choose(row.name);
                                            }
                                        }}
                                    >
                                        <span style={{
                                            flex: '1 1 auto',
                                            minWidth: 0,
                                            overflow: 'hidden',
                                            whiteSpace: 'nowrap',
                                            textOverflow: 'ellipsis',
                                            fontSize: 15,
                                            // 还没加载的远程字体没法用自己的字形
                                            // 预览，就老实用界面字体。
                                            fontFamily: ready ? cssFamily(row.name) : undefined
                                        }}>{row.label}</span>
                                        {note ? (
                                            <span style={{
                                                flex: '0 0 auto', fontSize: 10, opacity: 0.55
                                            }}>{note}</span>
                                        ) : null}
                                        {row.mine ? (
                                            <span
                                                role="button"
                                                tabIndex={-1}
                                                title={t('删除此字体')}
                                                style={{
                                                    flex: '0 0 auto', display: 'flex', opacity: 0.6
                                                }}
                                                onClick={e => {
                                                    e.stopPropagation();
                                                    removeFont(row.name);
                                                }}
                                            ><LuX size={13} /></span>
                                        ) : null}
                                    </div>
                                );
                            })}
                        </React.Fragment>
                    ))}
                    {localFontsSupported() ? (
                        <div
                            key={READ_LOCAL}
                            className="p2-select-opt"
                            role="button"
                            tabIndex={0}
                            /*
                             * 读本机字体要用户手势 —— 这一下就是。浏览器会弹一次授权
                             * 框；允许之后名单存下来，以后开页面直接有。
                             */
                            onClick={() => {
                                setOpen(false);
                                void loadLocalFonts();
                            }}
                        >{local.length > 0 ? t('⟳ 重读本机字体…') : t('⌕ 读取本机字体…')}</div>
                    ) : null}
                    <div
                        key={UPLOAD}
                        className="p2-select-opt"
                        role="button"
                        tabIndex={0}
                        onClick={() => {
                            setOpen(false);
                            file.current?.click();
                        }}
                    >{t('＋ 上传字体…')}</div>
                </div>,
                document.body
            ) : null}
            <input
                ref={file}
                type="file"
                accept=".ttf,.otf,.woff,.woff2,.ttc,font/*"
                style={{display: 'none'}}
                onChange={e => {
                    void pick(e.target.files?.[0]);
                    e.target.value = '';
                }}
            />
        </>
    );
};

export default FontPicker;
