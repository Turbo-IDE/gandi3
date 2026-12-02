import React, {useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {useDock} from '@/dock/DockContext';
import {engine, targetById} from '@/vm/engine';
import {registerCommand} from '@/ui/keymap';
import {toast} from '@/ui/toast';
import {blocklyColours} from '@/blocks/colours';
import {drawBlock} from '@/blocks/blockThumbs';
import {categoryOf} from '@/debug/rules';
import {
    Hit, HitKind, KIND_LABEL, KIND_ORDER, Match, noteQuery, recentQueries, searchHits, searchIndex
} from './index';
import {jumpTo} from './jump';
import {previewPlanFor} from './preview';
import {openReplace} from './replace/ReplacePanel';
import {matchWord, tokenize} from './match';
import './search.css';
import {t, tm} from '@/i18n';

/**
 * 全局搜索：Ctrl+F，从哪儿都能开。
 *
 * 一个浮在最上面的搜索框，敲字就出结果，↑↓ 挑、回车跳过去。找的主要是积木 —— 搜
 * 的是积木上的字（连字段值一起）、opcode、角色名；角色、积木页、造型、声音、变量、
 * 注释也在同一张表里，用上面一排开关分开看。积木结果右边画的是真的积木（和积木栏
 * 设置那页一样，借一个看不见的工作区画出来，用 <use> 引进列表），一眼认得出是哪块。
 *
 * 列表先按种类、再按角色分组，角色名写在组头上，行里只剩页名；同一个角色里字一样
 * 的积木折成一条，右边标「×N」，→ 展开逐条看、← 收回去。一个变量在一个角色里用了
 * 三百次，不该是三百行。
 *
 * 数据从 VM 拿（search/index.ts），跳转走 search/jump.ts；这里只管画和键盘。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/* --- 开关，给顶栏按钮和快捷键共用 -------------------------------------------- */

let isOpen = false;
const subs = new Set<() => void>();
const setOpen = (v: boolean): void => {
    if (isOpen === v) {
        return;
    }
    isOpen = v;
    for (const fn of [...subs]) {
        fn();
    }
};
export const openSearch = (): void => setOpen(true);
export const closeSearch = (): void => setOpen(false);
export const toggleSearch = (): void => setOpen(!isOpen);
const subscribe = (fn: () => void): (() => void) => {
    subs.add(fn);
    return () => {
        subs.delete(fn);
    };
};
const useOpen = (): boolean => useSyncExternalStore(subscribe, () => isOpen, () => isOpen);

/* --- 分类开关 ------------------------------------------------------------ */

type Chip = 'all' | 'block' | 'sprite' | 'page' | 'asset' | 'data' | 'comment';

const CHIPS: Array<{id: Chip; label: string; kinds: HitKind[] | null}> = [
    {id: 'all', label: tm('全部'), kinds: null},
    {id: 'block', label: tm('积木'), kinds: ['block']},
    {id: 'sprite', label: tm('角色'), kinds: ['sprite']},
    {id: 'page', label: tm('积木页'), kinds: ['page']},
    {id: 'asset', label: tm('素材'), kinds: ['costume', 'sound']},
    {id: 'data', label: tm('变量'), kinds: ['variable', 'list', 'broadcast']},
    {id: 'comment', label: tm('注释'), kinds: ['comment']}
];

/** 一屏最多列这么多条（折叠之后的条数）；再多敲几个字缩小范围比翻页快。 */
const SHOW_MAX = 80;

/* --- 缩略图：一帧画几块，别一口气把八十块全画了 ---------------------------------- */

const queue: Array<() => void> = [];
let pumping = false;
const pump = (): void => {
    const t0 = performance.now();
    while (queue.length && performance.now() - t0 < 6) {
        queue.shift()?.();
    }
    if (queue.length) {
        requestAnimationFrame(pump);
    } else {
        pumping = false;
    }
};
const schedule = (fn: () => void): (() => void) => {
    queue.push(fn);
    if (!pumping) {
        pumping = true;
        requestAnimationFrame(pump);
    }
    return () => {
        const at = queue.indexOf(fn);
        if (at >= 0) {
            queue.splice(at, 1);
        }
    };
};

const escapeXml = (s: string): string =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * 这条结果要画的那块积木的 XML。
 *
 * 积木从 VM 现导（blockToXML），只留这一块：往下接的（next）和 C 形肚子里的
 * （statement）都去掉 —— 缩略图要的是「这是哪块」，不是整段脚本。变量 / 列表 /
 * 广播画成它们的取值块，名字带上。
 */
const xmlFor = (hit: Hit): Element | null => {
    const target = targetById(hit.targetId);
    let xml = '';
    if (hit.kind === 'block' && hit.blockId) {
        try {
            xml = String(target?.blocks?.blockToXML?.(hit.blockId) ?? '');
        } catch {
            return null;
        }
    } else if (hit.kind === 'variable' && hit.variableId) {
        xml = `<block type="data_variable"><field name="VARIABLE" id="${escapeXml(hit.variableId)}" variabletype="">${escapeXml(hit.text)}</field></block>`;
    } else if (hit.kind === 'list' && hit.variableId) {
        xml = `<block type="data_listcontents"><field name="LIST" id="${escapeXml(hit.variableId)}" variabletype="list">${escapeXml(hit.text)}</field></block>`;
    } else if (hit.kind === 'broadcast' && hit.variableId) {
        xml = `<block type="event_whenbroadcastreceived"><field name="BROADCAST_OPTION" id="${escapeXml(hit.variableId)}" variabletype="broadcast_msg">${escapeXml(hit.text)}</field></block>`;
    }
    if (!xml) {
        return null;
    }
    const doc = new DOMParser().parseFromString(`<xml xmlns="http://www.w3.org/1999/xhtml">${xml}</xml>`, 'text/xml');
    const root = doc.documentElement?.firstElementChild;
    if (!root || root.tagName === 'parsererror') {
        return null;
    }
    root.querySelectorAll('next, statement, comment').forEach(el => el.remove());
    return root;
};

const THUMB_H = 30;
const THUMB_W = 240;
/** 当主体画的时候高一些；宽度随内容，撑不下就整块等比缩。 */
const BIG_H = 38;

let thumbSeq = 0;

/**
 * 把命中的字画进积木里：黄色记号笔一道，字压黑。
 *
 * 积木上每段字是一个 <text>；逐段用和搜索同一套 matchWord 找命中区间（拼音也认），
 * 把那一段拆成 tspan，命中的加类，再在它后面垫一块圆角矩形。矩形和 <text> 是同级，
 * 共用父节点的位置；<text> 自己带 transform 的话抄给矩形。改的是隐藏工作区里那块
 * 积木，列表里的 <use> 跟着变。
 */
const highlightIn = (node: SVGGElement, words: string[]): void => {
    if (!words.length) {
        return;
    }
    for (const text of [...node.querySelectorAll('text')]) {
        const raw = text.textContent ?? '';
        if (!raw.trim() || text.querySelector('tspan.gs-hl')) {
            continue;
        }
        const lower = raw.toLowerCase();
        const ranges: Array<[number, number]> = [];
        for (const word of words) {
            const hit = matchWord(raw, lower, word);
            if (hit?.range) {
                ranges.push(hit.range);
            }
        }
        if (!ranges.length) {
            continue;
        }
        ranges.sort((a, b) => a[0] - b[0]);
        const merged: Array<[number, number]> = [];
        for (const r of ranges) {
            const last = merged[merged.length - 1];
            if (last && r[0] <= last[1]) {
                last[1] = Math.max(last[1], r[1]);
            } else {
                merged.push([r[0], r[1]]);
            }
        }
        const ns = 'http://www.w3.org/2000/svg';
        text.textContent = '';
        let at = 0;
        const spans: Array<{start: number; len: number}> = [];
        for (const [a, b] of merged) {
            if (a > at) {
                text.appendChild(document.createTextNode(raw.slice(at, a)));
            }
            const span = document.createElementNS(ns, 'tspan');
            span.setAttribute('class', 'gs-hl');
            span.textContent = raw.slice(a, b);
            text.appendChild(span);
            spans.push({start: a, len: b - a});
            at = b;
        }
        if (at < raw.length) {
            text.appendChild(document.createTextNode(raw.slice(at)));
        }
        // 垫底的矩形：量的是这段字在 <text> 自己坐标系里的位置。
        let box: DOMRect | null = null;
        try {
            box = (text as SVGTextElement).getBBox();
        } catch {
            box = null;
        }
        if (!box) {
            continue;
        }
        for (const {start, len} of spans) {
            let x = 0;
            let w = 0;
            try {
                x = (text as SVGTextElement).getStartPositionOfChar(start).x;
                w = (text as SVGTextElement).getSubStringLength(start, len);
            } catch {
                continue;
            }
            const rect = document.createElementNS(ns, 'rect');
            rect.setAttribute('class', 'gs-hl-mark');
            rect.setAttribute('x', String(x - 2));
            rect.setAttribute('y', String(box.y - 1));
            rect.setAttribute('width', String(w + 4));
            rect.setAttribute('height', String(box.height + 2));
            rect.setAttribute('rx', '3');
            const tf = text.getAttribute('transform');
            if (tf) {
                rect.setAttribute('transform', tf);
            }
            text.parentNode?.insertBefore(rect, text);
        }
    }
};

/*
 * 积木留在那个看不见的工作区里，列表里放的是一个 <use> 引用它。
 *
 * 不把它的 SVG 搬过来：积木库（文字层、可见性观察）会顺着每块积木的 DOM 往上找到
 * 画布来算位置，搬走的积木往上走到 document 就抛错。<use> 在同一份文档里，样式表、
 * 渐变、滤镜的 id 引用全都照常。
 */
const BlockThumb: React.FC<{hit: Hit; words?: string[]; big?: boolean}> = ({hit, words = [], big = false}) => {
    const [drawn, setDrawn] = useState<{id: string; x: number; y: number; w: number; h: number} | null>(null);
    const wordsKey = words.join(' ');

    useEffect(() => {
        let thumb: Any = null;
        let live = true;
        const cancel = schedule(() => {
            const Blockly = (window as Any).Blockly;
            if (!live || !Blockly) {
                return;
            }
            const xml = xmlFor(hit);
            if (!xml) {
                return;
            }
            thumb = drawBlock(Blockly, blocklyColours(), xml);
            if (!thumb) {
                return;
            }
            const id = `gs-thumb-${++thumbSeq}`;
            thumb.node.setAttribute('id', id);
            highlightIn(thumb.node, words);
            setDrawn({id, x: thumb.x, y: thumb.y, w: thumb.width, h: thumb.height});
        });
        return () => {
            live = false;
            cancel();
            thumb?.dispose();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [hit.key, wordsKey]);

    if (!drawn) {
        return <span className={`gs-thumb${big ? ' is-big' : ''}`} />;
    }
    if (big) {
        // 当主体：按高铺，宽随内容；超出行宽的由 CSS 整块等比缩（max-width + height:auto）。
        const bw = drawn.w * (BIG_H / drawn.h);
        return (
            <span className="gs-thumb is-big">
                <svg viewBox={`${drawn.x} ${drawn.y} ${drawn.w} ${drawn.h}`} width={bw} height={BIG_H} className="is-drawn">
                    <use href={`#${drawn.id}`} />
                </svg>
            </span>
        );
    }
    // 按高铺，太长的按宽收：长积木缩小一点也认得出，撑破一行就不行。
    let h = THUMB_H;
    let w = drawn.w * (THUMB_H / drawn.h);
    if (w > THUMB_W) {
        w = THUMB_W;
        h = drawn.h * (THUMB_W / drawn.w);
    }
    return (
        <span className="gs-thumb">
            <svg viewBox={`${drawn.x} ${drawn.y} ${drawn.w} ${drawn.h}`} width={w} height={h} className="is-drawn">
                <use href={`#${drawn.id}`} />
            </svg>
        </span>
    );
};

/* --- 所在脚本的预览 ------------------------------------------------------- */

/** 预览里积木画成实际大小的多少。和列表里的缩略图差不多高，一屏能看见十几块。 */
const PREVIEW_SCALE = 0.6;

interface PreviewDrawn {
    id: string;
    x: number;
    y: number;
    w: number;
    h: number;
    /** 命中那一块在这段积木里的位置（积木自己的坐标），滚到眼前用。 */
    spot: {x: number; y: number; w: number; h: number} | null;
    total: number;
    cut: boolean;
}

/**
 * 点一条积木结果先在它下面展开它所在的那段脚本，命中的那一块描黄边；再点一次（或点
 * 预览本身、「在工作区中定位」）才跳过去。画法和缩略图同一套：隐藏工作区里画，这里
 * 用 <use> 引用。
 */
const ScriptPreview: React.FC<{hit: Hit; onJump: () => void}> = ({hit, onJump}) => {
    const [drawn, setDrawn] = useState<PreviewDrawn | 'failed' | null>(null);
    const view = useRef<HTMLDivElement>(null);

    useEffect(() => {
        let thumb: Any = null;
        let live = true;
        setDrawn(null);
        const cancel = schedule(() => {
            const Blockly = (window as Any).Blockly;
            if (!live || !Blockly || !hit.blockId) {
                return;
            }
            const plan = previewPlanFor(hit.targetId, hit.blockId);
            thumb = plan ? drawBlock(Blockly, blocklyColours(), plan.xml) : null;
            if (!plan || !thumb) {
                setDrawn('failed');
                return;
            }
            const id = `gs-thumb-${++thumbSeq}`;
            thumb.node.setAttribute('id', id);
            const found = plan.hitIsRoot ? thumb.block : thumb.block.workspace?.getBlockById?.(plan.hitId);
            let spot: PreviewDrawn['spot'] = null;
            if (found) {
                found.svgPath_?.classList?.add('gs-pv-hit');
                // 相对这段积木的第一块：两个都按同一套算，第一块自己的位移正好消掉。
                const a = found.getRelativeToSurfaceXY?.();
                const b = thumb.block.getRelativeToSurfaceXY?.();
                if (a && b) {
                    spot = {x: a.x - b.x, y: a.y - b.y, w: Number(found.width) || 0, h: Number(found.height) || 0};
                }
            }
            setDrawn({
                id, x: thumb.x, y: thumb.y, w: thumb.width, h: thumb.height, spot,
                total: plan.total, cut: plan.cutTop || plan.cutBottom
            });
        });
        return () => {
            live = false;
            cancel();
            thumb?.dispose();
        };
    }, [hit.key, hit.targetId, hit.blockId]);

    // 画好之后把命中那一块滚到预览中间，面板也滚到预览整个露出来。
    useLayoutEffect(() => {
        const el = view.current;
        if (!el || !drawn || drawn === 'failed') {
            return;
        }
        if (drawn.spot) {
            const top = (drawn.spot.y - drawn.y) * PREVIEW_SCALE;
            const left = (drawn.spot.x - drawn.x) * PREVIEW_SCALE;
            el.scrollTop = Math.max(0, top - ((el.clientHeight - (drawn.spot.h * PREVIEW_SCALE)) / 2));
            el.scrollLeft = Math.max(0, left - 24);
        }
        el.parentElement?.scrollIntoView({block: 'nearest'});
    }, [drawn]);

    if (drawn === 'failed') {
        return (
            <div className="gs-pv">
                <div className="gs-pv-bar">
                    <span>{t('这段脚本无法预览')}</span>
                    <button type="button" className="gs-pv-go" onClick={onJump}>{t('在工作区中定位')}</button>
                </div>
            </div>
        );
    }
    return (
        <div className="gs-pv">
            <div
                ref={view}
                className="gs-pv-view"
                title={t('点击在工作区中定位')}
                onClick={onJump}
            >
                {drawn ? (
                    <svg
                        viewBox={`${drawn.x} ${drawn.y} ${drawn.w} ${drawn.h}`}
                        width={drawn.w * PREVIEW_SCALE}
                        height={drawn.h * PREVIEW_SCALE}
                    >
                        <use href={`#${drawn.id}`} />
                    </svg>
                ) : null}
            </div>
            <div className="gs-pv-bar">
                <span>
                    {drawn ? t('所在脚本 · 共 {total} 块', {total: drawn.total}) : t('所在脚本')}
                    {drawn && drawn.cut ? <span className="gs-pv-note">{t('仅显示命中处前后的积木')}</span> : null}
                </span>
                <button type="button" className="gs-pv-go" onClick={onJump}>{t('在工作区中定位')}</button>
            </div>
        </div>
    );
};

/** 能预览所在脚本的结果：作品里的一块真积木。 */
const previewable = (hit: Hit): boolean => hit.kind === 'block' && Boolean(hit.blockId);

/* --- 画一条 ------------------------------------------------------------- */

const colourOf = (hit: Hit): string => {
    switch (hit.kind) {
    case 'block': {
        const key = hit.opcode ? categoryOf(hit.opcode).key : '';
        return key ? `var(--g-cat-${key}, var(--g-accent))` : 'var(--g-accent)';
    }
    case 'variable': return 'var(--g-cat-data)';
    case 'list': return 'var(--g-cat-data_lists)';
    case 'broadcast': return 'var(--g-cat-event)';
    case 'costume': return 'var(--g-cat-looks)';
    case 'sound': return 'var(--g-cat-sounds)';
    case 'comment': return 'var(--g-warn)';
    default: return 'var(--g-accent)';
    }
};

const highlight = (text: string, ranges: Array<[number, number]>): React.ReactNode => {
    if (!ranges.length) {
        return text;
    }
    const out: React.ReactNode[] = [];
    let at = 0;
    ranges.forEach(([a, b], i) => {
        if (a > at) {
            out.push(text.slice(at, a));
        }
        out.push(<mark key={i}>{text.slice(a, b)}</mark>);
        at = b;
    });
    if (at < text.length) {
        out.push(text.slice(at));
    }
    return out;
};

/** 行里的小字：角色名已经在组头上了，这里只说页和类型。 */
const metaOf = (hit: Hit, grouped: boolean): string => {
    const parts: string[] = [];
    if (!grouped) {
        parts.push(hit.targetName);
        if (hit.sceneName) {
            parts.push(hit.sceneName);
        }
    }
    // 页名：主页就叫角色名，组头上已经有了，不重复写。
    if (hit.kind === 'block' && hit.fileName && !(grouped && hit.fileName === hit.targetName)) {
        parts.push(hit.fileName);
    }
    if (hit.kind !== 'block' && hit.kind !== 'sprite' && hit.sub) {
        parts.push(hit.sub);
    }
    return parts.filter(Boolean).join(' · ');
};

const drawsBlock = (kind: HitKind): boolean =>
    kind === 'block' || kind === 'variable' || kind === 'list' || kind === 'broadcast';

/** 这些种类按角色分组；角色和积木页本身就是「一个角色一条」，不用再分。 */
const GROUPED: HitKind[] = ['block', 'costume', 'sound', 'variable', 'list', 'broadcast', 'comment'];

/* --- 列表的行 ------------------------------------------------------------ */

interface HeadRow {
    type: 'head';
    key: string;
    label: string;
    count: number;
    /** 0 是种类，1 是角色。 */
    level: 0 | 1;
}

interface ItemRow {
    type: 'item';
    key: string;
    match: Match;
    /** 折在这一条里的全部（含自己），按分数排。 */
    dupes: Match[];
    /** 在可选行里的序号。 */
    nav: number;
    /** 展开出来的子行：第几处。 */
    ordinal?: number;
    parentKey?: string;
    grouped: boolean;
}

type Row = HeadRow | ItemRow;

/**
 * 把打分后的结果排成行：种类 › 角色 › 折叠后的条目（› 展开的各处）。
 *
 * 角色的先后按各自最好的那条的分数，条目也是；折叠的键是「同一页、同一段字」——
 * 不同页上的同一块积木还是两条，那是两个地方。
 */
const buildRows = (
    all: Match[], chip: Chip, expanded: Set<string>
): {rows: Row[]; nav: ItemRow[]; hidden: number} => {
    const wanted = CHIPS.find(c => c.id === chip)?.kinds ?? null;
    const shown = wanted ? all.filter(m => wanted.includes(m.hit.kind)) : all;
    const rows: Row[] = [];
    const nav: ItemRow[] = [];
    let hidden = 0;

    const emit = (list: Match[], kind: HitKind, grouped: boolean): void => {
        const groups = new Map<string, Match[]>();
        for (const m of list) {
            const k = grouped ? `${m.hit.fileId ?? ''}|${m.hit.text}` : m.hit.key;
            const g = groups.get(k);
            if (g) {
                g.push(m);
            } else {
                groups.set(k, [m]);
            }
        }
        for (const [k, g] of groups) {
            if (nav.length >= SHOW_MAX) {
                hidden += g.length;
                continue;
            }
            const key = `${kind}:${g[0].hit.targetId}:${k}`;
            const row: ItemRow = {type: 'item', key, match: g[0], dupes: g, nav: nav.length, grouped};
            rows.push(row);
            nav.push(row);
            if (g.length > 1 && expanded.has(key)) {
                g.forEach((m, i) => {
                    if (nav.length >= SHOW_MAX) {
                        return;
                    }
                    const sub: ItemRow = {
                        type: 'item', key: `${key}#${m.hit.key}`, match: m, dupes: [m],
                        nav: nav.length, ordinal: i + 1, parentKey: key, grouped
                    };
                    rows.push(sub);
                    nav.push(sub);
                });
            }
        }
    };

    for (const kind of KIND_ORDER) {
        const list = shown.filter(m => m.hit.kind === kind);
        if (!list.length) {
            continue;
        }
        if (chip === 'all') {
            rows.push({type: 'head', key: `kind:${kind}`, label: t(KIND_LABEL[kind]), count: list.length, level: 0});
        }
        if (!GROUPED.includes(kind)) {
            emit(list, kind, false);
            continue;
        }
        const bySprite = new Map<string, Match[]>();
        for (const m of list) {
            const g = bySprite.get(m.hit.targetId);
            if (g) {
                g.push(m);
            } else {
                bySprite.set(m.hit.targetId, [m]);
            }
        }
        for (const [targetId, ms] of bySprite) {
            const first = ms[0].hit;
            rows.push({
                type: 'head', key: `sprite:${kind}:${targetId}`,
                label: first.sceneName ? `${first.targetName} · ${first.sceneName}` : first.targetName,
                count: ms.length, level: 1
            });
            emit(ms, kind, true);
        }
    }
    return {rows, nav, hidden};
};

/* --- 面板 --------------------------------------------------------------- */

/**
 * 上一次搜的词，关掉之后留着。
 *
 * 面板一关就整个卸载，词跟着 state 一起没了；而「跳过去、不对、回来再看下一个」是
 * 找积木最常见的走法，每次都要重打一遍。放在模块里而不是存进设置：这是一次翻找途中
 * 的上下文，不是用户的偏好，下次开编辑器不该还留着。
 */
let lastQuery = '';

const Palette: React.FC<{onClose: () => void}> = ({onClose}) => {
    const dock = useDock();
    const [query, setQueryState] = useState(lastQuery);
    const setQuery = (next: string): void => {
        lastQuery = next;
        setQueryState(next);
    };
    const [chip, setChip] = useState<Chip>('all');
    const [mine, setMine] = useState(false);
    const [index, setIndex] = useState(0);
    const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
    /** 展开着「所在脚本」预览的那一条（行的 key）。 */
    const [preview, setPreview] = useState<string | null>(null);
    const input = useRef<HTMLInputElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const openedAt = useRef(Date.now());
    const recents = useMemo(() => recentQueries(), []);
    const words = useMemo(() => tokenize(query), [query]);

    // 索引作废了 searchIndex 自己会重建；每次敲字问一次，问的是缓存。
    const hits = useMemo(() => searchIndex(), [query, mine]);
    const all = useMemo(
        () => searchHits(query, hits, {
            targetId: mine ? ((engine.vm as Any)?.editingTarget?.id ?? null) : null,
            editingId: (engine.vm as Any)?.editingTarget?.id ?? null
        }),
        [query, hits, mine]
    );
    const counts = useMemo(() => {
        const out: Partial<Record<HitKind, number>> = {};
        for (const m of all) {
            out[m.hit.kind] = (out[m.hit.kind] ?? 0) + 1;
        }
        return out;
    }, [all]);
    const chipCount = (c: typeof CHIPS[number]): number =>
        c.kinds ? c.kinds.reduce((n, k) => n + (counts[k] ?? 0), 0) : all.length;

    const {rows, nav, hidden} = useMemo(() => buildRows(all, chip, expanded), [all, chip, expanded]);

    useEffect(() => {
        setIndex(0);
        setExpanded(new Set());
        setPreview(null);
    }, [query, chip, mine]);

    useEffect(() => {
        input.current?.focus();
        /*
         * 上次搜的词留着，但整条选中。
         *
         * 找一块积木常常要试好几个结果：跳过去看一眼不对，回来接着看下一个 —— 词
         * 每次都被清空的话，这个来回就得重打一遍。选中是为了不妨碍另一半人：想搜
         * 别的东西时直接打字就覆盖掉了，跟没留一样。
         */
        input.current?.select();
    }, []);

    useEffect(() => {
        list.current?.querySelector('.gs-item.is-current')?.scrollIntoView({block: 'nearest'});
    }, [index]);

    const go = async (row: ItemRow | undefined): Promise<void> => {
        if (!row) {
            return;
        }
        noteQuery(query);
        onClose();
        const ok = await jumpTo(row.match.hit, dock);
        if (!ok) {
            toast.warn('没跳过去：那个角色的工作区打不开');
        }
    };

    /** 点一条：积木先展开所在脚本的预览，再点一次才跳；别的种类直接跳。 */
    const pick = (row: ItemRow): void => {
        if (!previewable(row.match.hit) || preview === row.key) {
            void go(row);
            return;
        }
        setPreview(row.key);
        setIndex(row.nav);
        input.current?.focus();
    };

    const toggle = (row: ItemRow): void => {
        const key = row.parentKey ?? row.key;
        setExpanded(was => {
            const next = new Set(was);
            if (!next.delete(key)) {
                next.add(key);
            }
            return next;
        });
        // 收起时停在父条上；展开时停在原地，下面就是各处。
        const parent = nav.find(r => r.key === key);
        if (parent) {
            setIndex(parent.nav);
        }
    };

    const onKey = (e: React.KeyboardEvent<HTMLInputElement>): void => {
        const n = nav.length;
        const current = nav[index];
        if (e.key === 'ArrowDown') {
            e.preventDefault();
            setIndex(i => (n ? (i + 1) % n : 0));
        } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setIndex(i => (n ? (i - 1 + n) % n : 0));
        } else if (e.key === 'ArrowRight') {
            if (current && current.dupes.length > 1 && !expanded.has(current.key)) {
                e.preventDefault();
                toggle(current);
            }
        } else if (e.key === 'ArrowLeft') {
            if (current && (current.parentKey || expanded.has(current.key))) {
                e.preventDefault();
                toggle(current);
            }
        } else if (e.key === 'Enter') {
            e.preventDefault();
            void go(current);
        } else if (e.key === 'Escape') {
            e.preventDefault();
            // 开着预览先收预览，再按一次才关面板。
            if (preview) {
                setPreview(null);
            } else {
                onClose();
            }
        } else if (e.key === 'Tab') {
            // Tab 在开关之间转一圈，不离开输入框。
            e.preventDefault();
            const at = CHIPS.findIndex(c => c.id === chip);
            const next = CHIPS[(at + (e.shiftKey ? CHIPS.length - 1 : 1)) % CHIPS.length];
            setChip(next.id);
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f') {
            // 已经在搜了：再按一次只是全选，别让浏览器弹自己的查找。
            e.preventDefault();
            e.currentTarget.select();
        }
    };

    const fresh = Date.now() - openedAt.current < 400;

    const renderItem = (row: ItemRow): React.ReactNode => {
        const {match} = row;
        const hit = match.hit;
        const current = row.nav === index;
        const open = row.dupes.length > 1 && expanded.has(row.key);
        // 有积木可画的就画积木当主体，字直接在积木里高亮；没有的（角色、造型、注释…）才写字。
        const asBlock = !row.parentKey && drawsBlock(hit.kind);
        const meta = metaOf(hit, row.grouped);
        const previewing = preview === row.key;
        return (
            <React.Fragment key={row.key}>
                <button
                    type="button"
                    className={`gs-item${current ? ' is-current' : ''}${fresh ? ' is-fresh' : ''}${row.parentKey ? ' is-sub' : ''}${asBlock ? ' is-block' : ''}${previewing ? ' is-previewing' : ''}`}
                    aria-expanded={previewable(hit) ? previewing : undefined}
                    style={{'--i': Math.min(row.nav, 14)} as React.CSSProperties}
                    data-text={hit.text}
                    title={asBlock ? hit.text : undefined}
                    onMouseMove={() => { if (!current) setIndex(row.nav); }}
                    onClick={() => pick(row)}
                >
                    {asBlock ? <BlockThumb hit={hit} words={words} big /> : (
                        <>
                            <span className="gs-dot" style={{background: colourOf(hit)}} />
                            <span className="gs-main">
                                {row.parentKey ? (
                                    <span className="gs-text">{t('第 {ordinal} 处', {ordinal: row.ordinal})}</span>
                                ) : (
                                    <span className="gs-text">{highlight(hit.text, match.ranges)}</span>
                                )}
                                <span className="gs-meta">{meta}</span>
                            </span>
                        </>
                    )}
                    {asBlock && meta ? <span className="gs-meta gs-side">{meta}</span> : null}
                    {row.dupes.length > 1 ? (
                        <span
                            className={`gs-count${open ? ' is-open' : ''}`}
                            title={open ? t('收起') : t('展开查看每一项')}
                            onClick={e => { e.stopPropagation(); toggle(row); }}
                        >×{row.dupes.length}<i /></span>
                    ) : null}
                    {!row.parentKey && !asBlock ? <span className="gs-kind">{t(KIND_LABEL[hit.kind])}</span> : null}
                </button>
                {previewing ? <ScriptPreview hit={hit} onJump={() => { void go(row); }} /> : null}
            </React.Fragment>
        );
    };

    return createPortal(
        <div className="gs-backdrop" onMouseDown={onClose}>
            <div className="gs" role="dialog" aria-label={t('全局搜索')} onMouseDown={e => e.stopPropagation()}>
                <div className="gs-head">
                    <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <circle cx="11" cy="11" r="7" />
                        <path d="M20 20l-3.5-3.5" />
                    </svg>
                    <input
                        ref={input}
                        className="gs-input"
                        value={query}
                        placeholder={t('搜索积木、角色、变量…支持拼音')}
                        spellCheck={false}
                        onChange={e => setQuery(e.target.value)}
                        onKeyDown={onKey}
                    />
                    {query ? (
                        <button type="button" className="gs-clear" title={t('清空')} onClick={() => { setQuery(''); input.current?.focus(); }}>×</button>
                    ) : null}
                    {/* 找到了想顺手改掉：把词带过去当「找什么」，见 search/replace/。 */}
                    <button
                        type="button"
                        className="gs-swap"
                        title={t('查找替换（Ctrl+H）')}
                        onClick={() => {
                            onClose();
                            openReplace(query ? {find: query} : {});
                        }}
                    >{t('替换')}</button>
                    <kbd className="gs-kbd">Esc</kbd>
                </div>
                <div className="gs-chips">
                    {CHIPS.map(c => (
                        <button
                            key={c.id}
                            type="button"
                            className={`gs-chip${chip === c.id ? ' is-on' : ''}`}
                            onClick={() => { setChip(c.id); input.current?.focus(); }}
                        >
                            {t(c.label)}
                            {query ? <span className="gs-n">{chipCount(c)}</span> : null}
                        </button>
                    ))}
                    <button
                        type="button"
                        className={`gs-chip gs-scope${mine ? ' is-on' : ''}`}
                        title={t('仅在正在编辑的角色中搜索')}
                        onClick={() => { setMine(v => !v); input.current?.focus(); }}
                    >{t('只看当前角色')}</button>
                </div>
                <div className="gs-list" ref={list}>
                    {!query ? (
                        <div className="gs-hint">
                            {recents.length ? (
                                <>
                                    <div className="gs-hint-t">{t('最近搜过')}</div>
                                    <div className="gs-recent">
                                        {recents.map(q => (
                                            <button key={q} type="button" className="gs-chip" onClick={() => { setQuery(q); input.current?.focus(); }}>{q}</button>
                                        ))}
                                    </div>
                                </>
                            ) : null}
                            <div className="gs-hint-p">{t('支持拼音和首字母；多个词用空格分隔。')}</div>
                        </div>
                    ) : nav.length === 0 ? (
                        <div className="gs-empty">{t('没有找到「{query}」{p}', {query, p: mine ? t('，可尝试关闭「只看当前角色」') : ''})}</div>
                    ) : rows.map(row => (row.type === 'head' ? (
                        <div key={row.key} className={`gs-sec-t${row.level === 1 ? ' is-sprite' : ''}`}>
                            {row.label}<span>{row.count}</span>
                        </div>
                    ) : renderItem(row)))}
                    {hidden > 0 ? (
                        <div className="gs-more">{t('另有 {hidden} 处未列出，请输入更多字符以缩小范围', {hidden})}</div>
                    ) : null}
                </div>
                <div className="gs-foot">
                    <span>{query ? t('{length} 处', {length: all.length}) : t('{length} 项可搜索', {length: hits.length})}</span>
                    <span className="gs-keys"><kbd>↑</kbd><kbd>↓</kbd> {t('选择')} <kbd>→</kbd> {t('展开')} <kbd>{t('回车')}</kbd> {t('跳转')} <kbd>Tab</kbd> {t('切换分类')}</span>
                </div>
            </div>
        </div>,
        document.body
    );
};

const SearchPalette: React.FC = () => {
    const open = useOpen();
    useEffect(() => registerCommand('search.open', toggleSearch), []);
    if (!open) {
        return null;
    }
    return <Palette onClose={closeSearch} />;
};

export default SearchPalette;
