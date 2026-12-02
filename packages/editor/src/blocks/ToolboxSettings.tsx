import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createPortal} from 'react-dom';
import SortableList from '@/ui/SortableList';
import {useDismissBlocklyChaff} from '@/ui/blocklyChaff';
import {buildStockToolboxXml} from './toolbox';
import {blocklyColours} from './colours';
import {drawBlock, releaseThumbStage} from './blockThumbs';
import {getSettings, setSetting, useSettings} from '@/settings';
import {
    PALETTE_LAYOUTS,
    getPaletteLayout,
    setPaletteLayout,
    type PaletteLayout
} from './paletteLayout';
import {
    BlockView,
    CategoryView,
    PINNED_ID,
    arrangeToolbox,
    getToolboxPrefs,
    readPinned,
    readToolbox,
    resetToolboxPrefs,
    updateToolboxPrefs
} from './toolboxPrefs';
import './toolbox-settings.css';
import {t} from '@/i18n';

/**
 * The palette's settings.
 *
 * Two columns, because there are two things to arrange and one of them is
 * inside the other: the categories down the left in the order the strip will
 * show them, and the chosen category's blocks down the right in the order its
 * flyout will.  Both are dragged; both can be switched off.
 *
 * The blocks are drawn as blocks (see blockThumbs).  A list of opcodes would be
 * unusable for the people this is for -- in Scratch a block *is* its shape and
 * its words -- and it is also the only way the list can show what a block will
 * look like once it has been moved somewhere else.
 *
 * Everything takes effect as it is done.  There is no OK button on the
 * arrangement itself: the palette is right there, and watching it rearrange is
 * the feedback.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const EyeIcon: React.FC<{off: boolean}> = ({off}) => (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
        <path
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            d="M2.5 12S6 5.8 12 5.8 21.5 12 21.5 12 18 18.2 12 18.2 2.5 12 2.5 12z"
        />
        <circle cx="12" cy="12" r="3.1" fill="none" stroke="currentColor" strokeWidth="1.7" />
        {off ? (
            <path
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                d="M4 20L20 4"
            />
        ) : null}
    </svg>
);

const StarIcon: React.FC<{on: boolean}> = ({on}) => (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true">
        <path
            d="M12 3.6l2.5 5.1 5.6.8-4 3.9 1 5.6-5.1-2.7-5 2.7 1-5.6-4.1-3.9 5.6-.8z"
            fill={on ? 'currentColor' : 'none'}
            stroke="currentColor"
            strokeWidth="1.6"
            strokeLinejoin="round"
        />
    </svg>
);

/**
 * A little picture of each arrangement.
 *
 * The names alone ("靠左", "网格") do not say what changes; a twelve-pixel
 * diagram of a strip and a block area does, and it is the same diagram the
 * palette will actually be.
 */
const LayoutGlyph: React.FC<{mode: PaletteLayout}> = ({mode}) => (
    <svg viewBox="0 0 24 18" width="19" height="14" aria-hidden="true">
        <rect
            x="0.7"
            y="0.7"
            width="22.6"
            height="16.6"
            rx="2.5"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.2"
        />
        {mode === 'grid' ? (
            <g fill="currentColor">
                <rect x="2.5" y="2.5" width="19" height="3.4" rx="1.2" opacity="0.85" />
                <rect x="2.5" y="7.8" width="8.6" height="2.6" rx="1" opacity="0.45" />
                <rect x="12.9" y="7.8" width="8.6" height="2.6" rx="1" opacity="0.45" />
                <rect x="2.5" y="11.9" width="8.6" height="2.6" rx="1" opacity="0.45" />
                <rect x="12.9" y="11.9" width="8.6" height="2.6" rx="1" opacity="0.45" />
            </g>
        ) : (
            <g fill="currentColor">
                <rect
                    x={mode === 'right' ? 15.6 : 2.5}
                    y="2.5"
                    width="5.9"
                    height="13"
                    rx="1.5"
                    opacity="0.85"
                />
                <rect
                    x={mode === 'right' ? 2.5 : 9.5}
                    y="3.4"
                    width="12"
                    height="2.6"
                    rx="1"
                    opacity="0.45"
                />
                <rect
                    x={mode === 'right' ? 2.5 : 9.5}
                    y="7.7"
                    width="12"
                    height="2.6"
                    rx="1"
                    opacity="0.45"
                />
                <rect
                    x={mode === 'right' ? 2.5 : 9.5}
                    y="12"
                    width="12"
                    height="2.6"
                    rx="1"
                    opacity="0.45"
                />
            </g>
        )}
    </svg>
);

const GripIcon: React.FC = () => (
    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true">
        <g fill="currentColor">
            <circle cx="9" cy="6" r="1.5" />
            <circle cx="15" cy="6" r="1.5" />
            <circle cx="9" cy="12" r="1.5" />
            <circle cx="15" cy="12" r="1.5" />
            <circle cx="9" cy="18" r="1.5" />
            <circle cx="15" cy="18" r="1.5" />
        </g>
    </svg>
);

/**
 * 一颗开关：设置对话框里那颗 `.settings-toggle`（ui/settings.css，全局就在）加一个短名字。
 * 说明放 title，不常驻；置灰时 title 换成原因 —— 不可用的项置灰不隐藏。
 */
const Switch: React.FC<{
    label: string;
    hint: string;
    on: boolean;
    onChange: (on: boolean) => void;
    disabled?: string;
}> = ({label, hint, on, onChange, disabled}) => (
    <label className={`tbs-switch${disabled ? ' is-disabled' : ''}`} title={disabled ?? hint}>
        <button
            type="button"
            className={`settings-toggle${on ? ' is-on' : ''}`}
            aria-pressed={on}
            disabled={Boolean(disabled)}
            onClick={() => onChange(!on)}
        ><span /></button>
        <span className="tbs-switch-name">{label}</span>
    </label>
);

/** One block, drawn as itself. */
let thumbSeq = 0;

const BlockThumb: React.FC<{xml: Element}> = ({xml}) => {
    const host = useRef<SVGSVGElement>(null);
    const [box, setBox] = useState<{x: number; y: number; w: number; h: number} | null>(null);

    useEffect(() => {
        const Blockly = (window as unknown as {Blockly?: Any}).Blockly;
        const svg = host.current;
        if (!Blockly || !svg) {
            return;
        }
        const thumb = drawBlock(Blockly, blocklyColours(), xml);
        if (!thumb) {
            return;
        }
        // 不搬它的 SVG，用 <use> 引用；见 blockThumbs 顶上的说明。
        const id = `tbs-thumb-${++thumbSeq}`;
        thumb.node.setAttribute('id', id);
        svg.innerHTML = '';
        const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
        use.setAttribute('href', `#${id}`);
        svg.appendChild(use);
        setBox({x: thumb.x, y: thumb.y, w: thumb.width, h: thumb.height});
        return () => {
            thumb.dispose();
        };
    }, [xml]);

    // A quarter off full size: small enough that a long block still fits the
    // column, large enough to read.
    const scale = 0.75;
    return (
        <svg
            ref={host}
            className="tbs-thumb"
            viewBox={box ? `${box.x} ${box.y} ${box.w} ${box.h}` : undefined}
            width={box ? box.w * scale : 0}
            height={box ? box.h * scale : 0}
            style={{maxWidth: '100%'}}
        />
    );
};

const ToolboxSettings: React.FC<{onClose: () => void}> = ({onClose}) => {
    // The palette as the project describes it, read once: it is what the
    // arrangement is being applied *to*, so it must not itself be arranged.
    const [stock] = useState(() => buildStockToolboxXml());
    /*
     * Parsed once; arranged on every change.
     *
     * The parse is what produces the DOM elements the block drawings are built
     * from, so doing it again would hand every row a different element and
     * redraw the whole column each time one star was clicked.
     */
    const parsed = useMemo(() => readToolbox(stock), [stock]);
    // Bumped by every change, so the arrangement is worked out again.
    const [revision, setRevision] = useState(0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const categories = useMemo(() => arrangeToolbox(parsed), [parsed, revision]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
    const pinned = useMemo(() => readPinned(categories), [categories, revision]);
    const [openId, setOpenId] = useState<string>(PINNED_ID);
    const [closing, setClosing] = useState(false);
    const [layout, setLayout] = useState<PaletteLayout>(() => getPaletteLayout());
    const {toolboxFoldSections, toolboxStripFit, stripTwoColumns} = useSettings();

    const change = (fn: Parameters<typeof updateToolboxPrefs>[0]): void => {
        updateToolboxPrefs(fn);
        setRevision(n => n + 1);
    };

    // The off-screen workspace the thumbnails are drawn in is only worth
    // keeping while this page is open.
    useEffect(() => releaseThumbStage, []);

    // 积木里正开着的输入框、下拉、右键菜单画得比这个对话框还高，开之前先收掉。
    useDismissBlocklyChaff();

    const leave = (): void => {
        setClosing(true);
        window.setTimeout(onClose, 160);
    };

    useEffect(() => {
        const onKey = (e: KeyboardEvent): void => {
            if (e.key === 'Escape') {
                leave();
            }
        };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, []);

    /*
     * 常用 is a row in the list like any other, and is not a category.
     *
     * It has no blocks of its own -- what it holds are copies of blocks that
     * live elsewhere -- so it is put together here rather than read out of the
     * toolbox document, and it disappears from the palette when it is empty.
     */
    const rows: CategoryView[] = [
        {
            id: PINNED_ID,
            name: t('常用'),
            colour: '#FFBF00',
            iconURI: null,
            hidden: getToolboxPrefs().hiddenCategories.includes(PINNED_ID),
            dynamic: false,
            blocks: pinned
        },
        ...categories
    ];
    const ordered = useMemo(() => {
        const wanted = getToolboxPrefs().order;
        if (wanted.length === 0) {
            return rows;
        }
        const rank = new Map(wanted.map((id, i) => [id, i]));
        return rows
            .map((row, i) => ({row, i, at: rank.get(row.id)}))
            .sort((a, b) => {
                if (a.at === undefined && b.at === undefined) {
                    return a.i - b.i;
                }
                if (a.at === undefined) {
                    return 1;
                }
                if (b.at === undefined) {
                    return -1;
                }
                return a.at - b.at;
            })
            .map(entry => entry.row);
    }, [rows, revision]);

    const open = ordered.find(row => row.id === openId) ?? ordered[0];

    const toggleCategory = (id: string): void => change(prefs => ({
        ...prefs,
        hiddenCategories: prefs.hiddenCategories.includes(id)
            ? prefs.hiddenCategories.filter(other => other !== id)
            : [...prefs.hiddenCategories, id]
    }));

    const toggleBlock = (ref: string): void => change(prefs => ({
        ...prefs,
        hiddenBlocks: prefs.hiddenBlocks.includes(ref)
            ? prefs.hiddenBlocks.filter(other => other !== ref)
            : [...prefs.hiddenBlocks, ref]
    }));

    const togglePinned = (ref: string): void => change(prefs => ({
        ...prefs,
        pinned: prefs.pinned.includes(ref)
            ? prefs.pinned.filter(other => other !== ref)
            : [...prefs.pinned, ref]
    }));

    const reorderCategories = (ids: string[]): void =>
        change(prefs => ({...prefs, order: ids}));

    const reorderBlocks = (keys: string[]): void => {
        if (!open) {
            return;
        }
        if (open.id === PINNED_ID) {
            // 常用's order is the order of the pinned list itself, and its
            // rows are named by ref rather than by key.
            change(prefs => ({...prefs, pinned: keys}));
            return;
        }
        change(prefs => ({
            ...prefs,
            blockOrder: {...prefs.blockOrder, [open.id]: keys}
        }));
    };

    const shownCount = (row: CategoryView): string => {
        if (row.dynamic) {
            return '';
        }
        const shown = row.blocks.filter(block => !block.hidden).length;
        return shown === row.blocks.length ? `${shown}` : `${shown}/${row.blocks.length}`;
    };

    /*
     * 开在 body 上（portal），不留在积木栏面板里。
     *
     * 积木栏内置在工作区时，面板外面那层 `.blocks-toolbox` 自己带 z-index，是一个层叠
     * 上下文：对话框留在里面，`position: fixed` 也只能在那一层里比高低，页面上任何比它高
     * 的东西（角色栏吸顶的舞台行、浮窗）都会画到对话框和遮罩上面。
     */
    return createPortal(
        <div
            className={`tbs-backdrop${closing ? ' is-closing' : ''}`}
            onMouseDown={e => {
                if (e.target === e.currentTarget) {
                    leave();
                }
            }}
        >
            <div className="tbs" role="dialog" aria-label={t('积木栏设置')}>
                <header className="tbs-head">
                    <h2>{t('积木栏设置')}</h2>
                    <button type="button" className="tbs-close" onClick={leave} title={t('关闭')}>✕</button>
                </header>

                {/*
                  * 控制条：摆法 + 三颗开关，一行。
                  *
                  * 分类和积木的排序管的是**内容**，这一条管的是**形状** —— 积木栏
                  * 摆在屏幕左边、右边，还是横铺在底下；以及扩展多了以后它自己做的三件事。
                  * 摆法是一眼就能看见结果的那种设置，所以放最前面。开关存在编辑器设置里
                  * （settings.ts），底下的「恢复默认」只管排序和显隐，不动它们。
                  */}
                <div className="tbs-bar">
                    <div className="tbs-layouts" role="radiogroup" aria-label={t('积木栏摆法')}>
                        {PALETTE_LAYOUTS.map(mode => (
                            <button
                                key={mode.id}
                                type="button"
                                role="radio"
                                aria-checked={mode.id === layout}
                                title={t(mode.hint)}
                                className={`tbs-layout${mode.id === layout ? ' is-on' : ''}`}
                                onClick={() => {
                                    setPaletteLayout(mode.id);
                                    setLayout(mode.id);
                                    // 内置在工作区时，靠左 / 靠右就是「放在工作区哪一边」。
                                    if (getSettings().toolboxMode === 'embedded' && mode.id !== 'grid') {
                                        setSetting('toolboxSide', mode.id);
                                    }
                                }}
                            >
                                <LayoutGlyph mode={mode.id} />
                                {t(mode.name)}
                            </button>
                        ))}
                    </div>
                    <div className="tbs-switches" role="group" aria-label={t('扩展很多时')} title={t('扩展很多时')}>
                        <Switch
                            label={t('标题可折叠')}
                            hint={t('点击积木栏中的标题可折叠或展开')}
                            on={toolboxFoldSections}
                            onChange={on => setSetting('toolboxFoldSections', on)}
                        />
                        <Switch
                            label={t('自动收紧')}
                            hint={t('分类栏放不下时缩小间距并仅显示图标；关闭时可滚动')}
                            on={toolboxStripFit}
                            onChange={on => setSetting('toolboxStripFit', on)}
                        />
                        <Switch
                            label={t('自动两列')}
                            hint={t('仅显示图标仍放不下时，分类栏排为两列')}
                            on={stripTwoColumns}
                            onChange={on => setSetting('stripTwoColumns', on)}
                            disabled={toolboxStripFit ? undefined : t('需先打开「自动收紧」')}
                        />
                    </div>
                </div>

                <div className="tbs-body">
                    <section className="tbs-pane tbs-categories">
                        <h3>{t('分类')}</h3>
                        <SortableList
                            items={ordered}
                            keyOf={row => row.id}
                            onReorder={reorderCategories}
                            className="tbs-list"
                            renderItem={(row, {dragging}) => (
                                <div
                                    className={`tbs-cat${row.id === open?.id ? ' is-open' : ''}` +
                                        `${row.hidden ? ' is-hidden' : ''}` +
                                        `${dragging ? ' is-carried' : ''}`}
                                    onClick={() => setOpenId(row.id)}
                                >
                                    <span className="sortable-handle"><GripIcon /></span>
                                    <span
                                        className="tbs-dot"
                                        style={{background: row.colour}}
                                    >
                                        {row.id === PINNED_ID ? <StarIcon on /> : null}
                                        {/* The strip's own icon, so a category
                                            is recognised here the same way it
                                            is recognised there. */}
                                        {row.iconURI ? (
                                            <img src={row.iconURI} alt="" />
                                        ) : null}
                                    </span>
                                    <span className="tbs-cat-name">{row.name}</span>
                                    <span className="tbs-count">{shownCount(row)}</span>
                                    <button
                                        type="button"
                                        className={`tbs-icon${row.hidden ? '' : ' is-on'}`}
                                        title={row.hidden ? t('显示这个分类') : t('隐藏这个分类')}
                                        onClick={e => {
                                            e.stopPropagation();
                                            toggleCategory(row.id);
                                        }}
                                    >
                                        <EyeIcon off={row.hidden} />
                                    </button>
                                </div>
                            )}
                        />
                    </section>

                    <section className="tbs-pane tbs-blocks">
                        <h3>{open ? open.name : ''}</h3>
                        {open?.dynamic ? (
                            <div className="tbs-note">{t('内容由项目决定，只能整体显示或隐藏。')}</div>
                        ) : (
                            <SortableList
                                items={open?.blocks ?? []}
                                keyOf={(block: BlockView) =>
                                    (open?.id === PINNED_ID ? block.ref : block.key)}
                                onReorder={reorderBlocks}
                                className="tbs-list"
                                empty={open?.id === PINNED_ID
                                    ? t('点击积木旁的星标即可添加到此处。')
                                    : t('没有可排序的积木。')}
                                renderItem={(block: BlockView, {dragging}) => (
                                    <div
                                        className={`tbs-block${block.hidden ? ' is-hidden' : ''}` +
                                            `${dragging ? ' is-carried' : ''}`}
                                    >
                                        <span className="sortable-handle"><GripIcon /></span>
                                        <span className="tbs-thumb-well">
                                            <BlockThumb xml={block.xml} />
                                        </span>
                                        <button
                                            type="button"
                                            className={`tbs-icon tbs-star${block.pinned ? ' is-on' : ''}`}
                                            title={block.pinned ? t('从「常用」移除') : t('添加到「常用」')}
                                            onClick={() => togglePinned(block.ref)}
                                        >
                                            <StarIcon on={block.pinned} />
                                        </button>
                                        {open?.id === PINNED_ID ? null : (
                                            <button
                                                type="button"
                                                className={`tbs-icon${block.hidden ? '' : ' is-on'}`}
                                                title={block.hidden ? t('显示这个积木') : t('隐藏这个积木')}
                                                onClick={() => toggleBlock(block.ref)}
                                            >
                                                <EyeIcon off={block.hidden} />
                                            </button>
                                        )}
                                    </div>
                                )}
                            />
                        )}
                    </section>
                </div>

                <footer className="tbs-foot">
                    <button
                        type="button"
                        className="tbs-reset"
                        onClick={() => {
                            resetToolboxPrefs();
                            setRevision(n => n + 1);
                        }}
                    >{t('恢复默认')}</button>
                    <button type="button" className="tbs-done" onClick={leave}>{t('完成')}</button>
                </footer>
            </div>
        </div>,
        document.body
    );
};

export default ToolboxSettings;
