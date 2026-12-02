import React, {useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore} from 'react';
import {createPortal} from 'react-dom';
import {useDock} from '@/dock/DockContext';
import {engine} from '@/vm/engine';
import {registerCommand} from '@/ui/keymap';
import {toast} from '@/ui/toast';
import ChoiceDialog from '@/ui/ChoiceDialog';
import {ask} from '@/ui/ask';
import {jumpToBlock} from '../jump';
import {
    KIND_LABEL, MAX_ROWS, RENAME_LABEL, RenameHint, ReplaceScope, SCOPE_LABEL,
    ValueHit, ValueKind, ValueQuery, findValues, renameHints
} from './valueMatch';
import {hitXml, illegalDropdown, sharedOptions} from './replaceDraw';
import {installReplaceMenu} from './replaceMenu';
import {applyValueEdits, undoHost} from './valueApply';
import BlockThumb from './hitThumb';
import BlockWell, {xmlFromSentence} from './BlockWell';
import {
    SuggestBlock, applyBlocks, runBlockSearch, suggestBlocks, type BlockSuggestion
} from './BlockReplace';
import {trimToSingle, wellOf, captureGroups, type BlockWellValue} from './wellValue';
import {planDelete, type BlockHit} from './blockMatch';
import './replace.css';
import {t} from '@/i18n';

/**
 * 查找替换面板。
 *
 * 做成一条大家都认得的查找替换条：两行输入，边打边出结果。
 *
 *  - **「找什么」既收字也收积木**。打了字就是找积木上填的值（数字、文字、下拉选项、注释）；
 *    放进一块积木就是找积木，一块换一块。**模式由内容决定**，界面上没有这个选择。
 *  - **没有「查找」按钮**。条件一动就重新找一遍，防抖 220 毫秒，前一次没跑就被顶掉，所以
 *    连续输入不会堆积，结果永远是最后一次输入的。正在找的时候结果区顶上一条细进度线，
 *    旧结果留在原地变淡，不整块清空重画。
 *  - **「换成」还空着时面板就是一个查找工具**：只列出命中，替换按钮禁用并在旁边写明原因。
 *    查找只跟「找什么」有关，这是一条规矩。
 *
 * 结果区是面板的主体：按角色 · 代码页分组，每条画出改前改后两块真积木，逐条可勾选，也可以
 * 只换这一处。底栏只有统计和一颗主按钮。
 *
 * 匹配走 `valueMatch` / `blockMatch`，写入走 `valueApply` / `blockApply`（跨角色、没打开的
 * 角色也改、整次一步撤销）。这里只管画和键盘。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/* --- 对外的开关 ------------------------------------------------------------ */

/** 面板认哪一套引擎。由「找什么」里放的是字还是积木决定，不是一个界面选项。 */
export type ReplaceMode = 'value' | 'block';

/** 打开面板时带过来的东西。 */
export interface ReplaceInit extends Partial<ValueQuery> {
    /** 老入口传的一层标记，现在只用来说明 `findXml` 是给积木那一套的。 */
    mode?: ReplaceMode;
    /** 「找什么」预填的那块积木（右键「替换所有这样的积木…」带过来的）。 */
    findXml?: string;
}

interface OpenState {
    open: boolean;
    /** 从别处带过来的初值：搜索面板的词、右键的那个数字或那块积木。 */
    init: ReplaceInit;
    /** 换一次 init 就换一个号，面板据此重挂。 */
    seq: number;
}

let state: OpenState = {open: false, init: {}, seq: 0};
const subs = new Set<() => void>();
const announce = (): void => {
    for (const fn of [...subs]) {
        fn();
    }
};

/**
 * 打开替换面板。
 * @param init 预填的条件：右键一个数字进来时「找什么」已经填好了。
 */
export const openReplace = (init: ReplaceInit = {}): void => {
    state = {open: true, init, seq: state.seq + 1};
    announce();
};

export const closeReplace = (): void => {
    if (!state.open) {
        return;
    }
    state = {...state, open: false};
    announce();
};

const subscribe = (fn: () => void): (() => void) => {
    subs.add(fn);
    return () => {
        subs.delete(fn);
    };
};
const useOpenState = (): OpenState =>
    useSyncExternalStore(subscribe, () => state, () => state);

/* --- 两套引擎共用的结果行 --------------------------------------------------- */

/**
 * 列表里的一条。
 *
 * 值和积木两套引擎各自把命中翻成这个形状，列表、勾选、跳转、底栏统计就只写一遍。画积木的
 * 那两段 XML 用函数交出来：一次替换能命中几百处，缩略图是滚到跟前才画的。
 */
export interface ResultRow {
    /** 列表的 key，也是勾选状态的键，和引擎那边的命中一一对应。 */
    key: string;
    targetId: string;
    blockId?: string;
    fileId: string;
    /** 分组的键与标题：角色 · 代码页。 */
    groupKey: string;
    groupLabel: string;
    /** 不为空 = 这一条不动，原因写在行尾。 */
    skip?: string;
    /** 会丢掉什么之类的说明，写在行尾。 */
    note: string;
    /** 改前那块积木；注释不是积木，走 `plain`。 */
    before: (() => Element | null) | null;
    /** 改后那块积木；只查不换、或这条不动时是 null。 */
    after: (() => Element | null) | null;
    /** 改后内容的指纹，缩略图据此重画。 */
    sig: string;
    /** 画不成积木的（注释）写成一行字。 */
    plain?: {before: string; after?: string};
}

/** 写完之后要说清楚的那几个数。 */
export interface ApplyOutcome {
    changed: number;
    /** 删除时一共删掉几块。 */
    removed?: number;
    targets: number;
    failed: number;
    failures: Array<{why: string; hit: unknown}>;
}

/* --- 值那一套的适配 --------------------------------------------------------- */

const groupLabelOf = (hit: {sceneName: string; targetName: string; fileName: string}): string =>
    [hit.sceneName, hit.targetName, hit.fileName].filter(Boolean).join(' · ') || hit.targetName;

const valueRow = (hit: ValueHit, withAfter: boolean): ResultRow => {
    const asBlock = hit.kind !== 'comment';
    const show = withAfter && !hit.skip;
    return {
        key: hit.key,
        targetId: hit.targetId,
        blockId: hit.blockId,
        fileId: hit.fileId,
        groupKey: `${hit.targetId}|${hit.fileId}`,
        groupLabel: groupLabelOf(hit),
        skip: hit.skip,
        note: '',
        before: asBlock ? () => hitXml(hit, 'before') : null,
        after: asBlock && show ? () => hitXml(hit, 'after') : null,
        sig: show ? hit.after : '',
        plain: asBlock ? undefined : {before: hit.before, after: show ? hit.after : undefined}
    };
};

interface Snapshot {
    mode: ReplaceMode;
    rows: ResultRow[];
    /** 交回给引擎去写的那些命中，和 `rows` 按 key 对应。 */
    valueHits: ValueHit[];
    blockHits: BlockHit[];
    hidden: number;
    ms: number;
    targets: number;
    /** 这次根本换不了时的原因（形状对不上、自制积木）。 */
    error: string;
}

/* --- 面板 ----------------------------------------------------------------- */

/** 边打边找：手停下来这么久才真去找一遍。 */
const DEBOUNCE = 220;
/** 范围只剩「多大一片」这一件事；「只换这一处」是每行自己的按钮。 */
const SCOPES: ReplaceScope[] = ['file', 'sprite', 'scene', 'project'];
const ALL_KINDS: ValueKind[] = ['number', 'text', 'dropdown', 'comment'];
/** 「换成」底下最多摆这么多个候选值。 */
const MAX_OPTIONS = 12;

/** 老入口可能带着「这一处」进来，那一档已经并进每行的「替换」按钮里了。 */
const openScope = (scope?: ReplaceScope): ReplaceScope =>
    (!scope || scope === 'here' ? 'sprite' : scope);

/** 画不出积木的（注释）：写成一行字。 */
const TextPair: React.FC<{plain: {before: string; after?: string}}> = ({plain}) => {
    const cut = (s: string): string =>
        (s.length > 60 ? `${s.slice(0, 59)}…` : s).replace(/\n/g, ' ');
    return (
        <span className="gr-pair">
            <span className="gr-val">{cut(plain.before)}</span>
            {plain.after === undefined ? null : <span className="gr-arrow">→</span>}
            {plain.after === undefined ? null :
                <span className="gr-val is-new">{cut(plain.after)}</span>}
        </span>
    );
};

/** 窗口宽度，算默认位置要用。 */
const GR_W = 520;
const POS_KEY = 'replace.pos';

/**
 * 把整扇窗收进屏幕里。
 * @param x 想放的左边。
 * @param y 想放的上边。
 * @param h 窗口现在多高 —— 结果一多它会往下长，靠下放着就得自己往上挪。
 * @return 收好的坐标。
 */
const clampPos = (x: number, y: number, h = 90): {x: number; y: number} => ({
    x: Math.round(Math.max(8, Math.min(x, window.innerWidth - GR_W - 8))),
    y: Math.round(Math.max(8, Math.min(y, window.innerHeight - 8 - h)))
});

/**
 * 这一次开在哪儿。
 *
 * 上次拖到哪儿就还在哪儿。没记录的话贴着积木区的左上角，内置积木栏的右边 —— 居中会压住
 * 工作区中间那片常用的地方，右上角又会撞上浮着的舞台；靠左还离积木栏近，拖一块进来的路短。
 * @return 视口坐标。
 */
const openPos = (): {x: number; y: number} => {
    try {
        const raw = localStorage.getItem(POS_KEY);
        if (raw) {
            const got = JSON.parse(raw) as {x: number; y: number};
            if (Number.isFinite(got.x) && Number.isFinite(got.y)) {
                return clampPos(got.x, got.y);
            }
        }
    } catch {
        // 读不出来就按默认的来。
    }
    const area = document.querySelector('.blocks-area')?.getBoundingClientRect();
    if (!area || area.width < GR_W + 40) {
        return clampPos(window.innerWidth - GR_W - 24, 70);
    }
    // 内置积木栏也在这一块里，从它右边让开。
    const tb = document.querySelector('.blocks-toolbox')?.getBoundingClientRect();
    const left = tb && tb.right > area.left && tb.right < area.right - GR_W ? tb.right : area.left;
    return clampPos(left + 16, area.top + 14);
};

const Panel: React.FC<{init: ReplaceInit; onClose: () => void}> = ({init, onClose}) => {
    const dock = useDock();
    const [findText, setFindText] = useState(init.find ?? '');
    const [findBlock, setFindBlock] = useState<BlockWellValue | null>(
        () => (init.findXml ? wellOf(trimToSingle(init.findXml)) : null)
    );
    const [toText, setToText] = useState(init.to ?? '');
    const [toBlock, setToBlock] = useState<BlockWellValue | null>(null);
    const [kinds, setKinds] = useState<ValueKind[]>(init.kinds ?? ['number', 'text', 'dropdown']);
    const [whole, setWhole] = useState(init.whole ?? false);
    const [matchCase, setMatchCase] = useState(init.matchCase ?? false);
    const [scope, setScope] = useState<ReplaceScope>(openScope(init.scope));
    const [snap, setSnap] = useState<Snapshot | null>(null);
    const [busy, setBusy] = useState(false);
    /** 改完之后按同样的条件再找一遍，靠它触发。 */
    const [revision, setRevision] = useState(0);
    /** 取消勾掉的那些：默认全勾，记「哪些不要」比记「哪些要」少一次全选的活。 */
    const [off, setOff] = useState<Set<string>>(() => new Set());
    const [asking, setAsking] = useState<ResultRow[] | null>(null);
    const [pos, setPos] = useState(openPos);
    const box = useRef<HTMLDivElement>(null);
    /** 现在这扇窗多高。 */
    const tall = (): number => box.current?.offsetHeight ?? 90;
    /** 按住标题栏搬窗口。 */
    const onGrab = (e: React.PointerEvent): void => {
        if ((e.target as HTMLElement).closest('button')) {
            return;
        }
        e.preventDefault();
        const from = {x: e.clientX - pos.x, y: e.clientY - pos.y};
        const bar = e.currentTarget as HTMLElement;
        bar.setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent): void =>
            setPos(clampPos(ev.clientX - from.x, ev.clientY - from.y, tall()));
        const up = (ev: PointerEvent): void => {
            bar.releasePointerCapture(ev.pointerId);
            bar.removeEventListener('pointermove', move);
            bar.removeEventListener('pointerup', up);
            bar.removeEventListener('pointercancel', up);
            setPos(was => {
                try {
                    localStorage.setItem(POS_KEY, JSON.stringify(was));
                } catch {
                    // 存不下就下次重新按默认位置开。
                }
                return was;
            });
        };
        bar.addEventListener('pointermove', move);
        bar.addEventListener('pointerup', up);
        bar.addEventListener('pointercancel', up);
    };

    /*
     * 别让它飘到屏幕外面去：改了浏览器大小算一次，窗口自己变高也算一次 —— 结果一多它
     * 往下长，靠着屏幕底边放的话得自己往上挪，不然长出来那截根本看不见。
     */
    useEffect(() => {
        const el = box.current;
        const fix = (): void => setPos(was => clampPos(was.x, was.y, el?.offsetHeight ?? 90));
        window.addEventListener('resize', fix);
        const watch = el ? new ResizeObserver(fix) : null;
        if (el && watch) {
            watch.observe(el);
        }
        return () => {
            window.removeEventListener('resize', fix);
            watch?.disconnect();
        };
    }, []);
    /*
     * 格子里那块积木是按名字自动认出来的，记着认的时候是哪个词 —— 词一改就作废重认。
     * 用户自己吸进去、或者自己从建议里点的那块不带这个记号，永远不会被动。
     */
    const [autoFind, setAutoFind] = useState('');
    const [autoTo, setAutoTo] = useState('');
    /** 用户明说了这个词就是要按值找，别再猜成积木。 */
    const [keepFindValue, setKeepFindValue] = useState('');

    const mode: ReplaceMode = findBlock ? 'block' : 'value';

    /**
     * 「找什么」里的内容变了。
     * @param next 新放进去的积木，`null` 是拿掉了。
     */
    const onFindBlock = (next: BlockWellValue | null): void => {
        setFindBlock(next);
        /*
         * 自己动过这一格就不再算「自动认的」：从建议里点一块也算。这条不能省 ——
         * 点建议会顺手清掉输入框里的字，记号还留着的话，下一拍就会因为「词对不上」
         * 把刚点进去的那块又撤掉。
         */
        setAutoFind('');
        /*
         * 放进积木和拿掉积木都会换一套引擎，「换成」里放着的那块积木就不是一回事了，清掉。
         * 打进去的字留着：两边都用得上它 —— 找值时它是要换成的字，找积木时它既能造句也能
         * 按名字挑一块，用户打了「重复执行」不该因为左边换了种类就被抹掉。只改槽状态（两边
         * 都是积木）时什么都不动。
         */
        if (Boolean(next) !== Boolean(findBlock)) {
            setToBlock(null);
        }
    };
    /**
     * 「换成」里的内容变了。
     * @param next 新放进去的积木，`null` 是拿掉了。
     */
    const onToBlock = (next: BlockWellValue | null): void => {
        setToBlock(next);
        setAutoTo('');
    };
    const hasQuery = mode === 'block' ? true : findText.length > 0;
    const hasTo = mode === 'block' ? Boolean(toBlock) : toText.length > 0;

    const runSearch = useCallback((): Snapshot => {
        if (findBlock) {
            const got = runBlockSearch(findBlock, toBlock, scope);
            return {
                mode: 'block', rows: got.rows, valueHits: [], blockHits: got.hits,
                hidden: got.hidden, ms: got.ms, targets: got.targets, error: got.error
            };
        }
        const query: ValueQuery = {find: findText, to: toText, kinds, whole, matchCase, scope};
        const got = findValues(query);
        /*
         * 下拉里写了个不存在的选项：积木会悄悄退回默认值，所以这一条不改，写明原因。
         * 「换成」还空着时不做这一步 —— 那时算出来的改后值是「把找到的字删掉」，拿它去
         * 对照下拉的合法值只会满屏报错。
         */
        if (toText.length > 0) {
            for (const hit of got.hits) {
                if (!hit.skip) {
                    const why = illegalDropdown(hit);
                    if (why) {
                        hit.skip = why;
                    }
                }
            }
        }
        return {
            mode: 'value',
            rows: got.hits.map(hit => valueRow(hit, toText.length > 0)),
            valueHits: got.hits, blockHits: [],
            hidden: got.hidden, ms: got.ms, targets: got.targets, error: ''
        };
    }, [findBlock, toBlock, findText, toText, kinds, whole, matchCase, scope]);

    /*
     * 边打边找。
     *
     * 每次条件变动都把上一个定时器清掉，所以连续输入只会在手停下来之后跑一次，跑的是最后
     * 一次输入的条件。查找本身是同步的，清掉定时器就等于取消了那一次。
     */
    useEffect(() => {
        if (!hasQuery) {
            setSnap(null);
            setBusy(false);
            setOff(was => (was.size ? new Set() : was));
            return undefined;
        }
        setBusy(true);
        const id = window.setTimeout(() => {
            setSnap(runSearch());
            setOff(new Set());
            setBusy(false);
        }, DEBOUNCE);
        return () => window.clearTimeout(id);
    }, [runSearch, revision, hasQuery]);

    /*
     * 换了角色就重算一遍。
     *
     * 面板不挡编辑器，开着的时候随时可以去角色栏换一个，而「当前角色」那几档指的是另一批
     * 积木了。`targetsUpdate` 什么改动都会报一次，所以只认编辑对象真的换了的那几次。
     */
    useEffect(() => {
        const vm = engine.vm as Any;
        let was = vm?.editingTarget?.id;
        const onTargets = (): void => {
            const now = vm?.editingTarget?.id;
            if (now !== was) {
                was = now;
                setRevision(n => n + 1);
            }
        };
        vm?.on?.('targetsUpdate', onTargets);
        return () => vm?.off?.('targetsUpdate', onTargets);
    }, []);

    /* 问「作品正在运行」的那个对话框得压在面板上面，见 replace.css 的 gr-asking。 */
    useEffect(() => {
        if (!asking) {
            return undefined;
        }
        document.body.classList.add('gr-asking');
        return () => document.body.classList.remove('gr-asking');
    }, [asking]);

    const rows = snap?.rows ?? [];
    const usable = useMemo(() => rows.filter(row => !row.skip), [rows]);
    const chosen = useMemo(() => usable.filter(row => !off.has(row.key)), [usable, off]);
    const skipped = rows.length - usable.length;
    const spread = useMemo(() => new Set(rows.map(row => row.targetId)).size, [rows]);
    const groups = useMemo(() => {
        const out = new Map<string, {label: string; rows: ResultRow[]}>();
        for (const row of rows) {
            let group = out.get(row.groupKey);
            if (!group) {
                group = {label: row.groupLabel, rows: []};
                out.set(row.groupKey, group);
            }
            group.rows.push(row);
        }
        return [...out.entries()].map(([key, group]) => ({key, ...group}));
    }, [rows]);

    const hints = useMemo(
        () => (snap?.mode === 'value' ? renameHints(snap.valueHits) : []),
        [snap]
    );
    /*
     * 打的这个词像哪几块积木。
     *
     * 打字一律当找值，否则「移动 10 步」既像值又像积木、判不出来；但用户按全局搜索的经验
     * 打一个积木名进来，总得有个去处，不能只回一句「没有找到」。所以按名字匹配一遍，把像的
     * 那几块画在输入位底下，点一下就切到积木那一套。
     */
    const findTips = useMemo(
        () => (findBlock && !autoFind ? [] : suggestBlocks(findText)),
        [findBlock, autoFind, findText]
    );
    const toTips = useMemo(
        () => (mode === 'block' && (!toBlock || autoTo) ? suggestBlocks(toText) : []),
        [mode, toBlock, autoTo, toText]
    );
    /*
     * 这一拍就要切到按积木找：值那边一处都没有，而打的这个词对得上积木名。
     *
     * 先按值找一遍再切，所以本来能找到的值一次都不会被抢走；切过去之后结果区会写明是
     * 按名字认的，旁边一句「只按值找」退得回来。
     */
    /*
     * 自动认下来的是哪块积木：先把打的这句话交给造句那套拼，拼得出就用它 —— 它认得
     * 句子里写的数字（「移动 25 步」里的 25），按名字挑出来的那块只带默认值。拼不出
     * 再按名字挑排第一的那条。
     */
    const autoPick = (sentence: string | null, tips: BlockSuggestion[]): BlockWellValue | null => {
        const xml = sentence ?? tips[0]?.xml;
        return xml ? wellOf(trimToSingle(xml)) : null;
    };
    /* 造句解析要把整份积木目录过一遍，别挂在每次重绘上。 */
    const findSentence = useMemo(() => xmlFromSentence(findText), [findText]);
    const toSentence = useMemo(
        () => (mode === 'block' ? xmlFromSentence(toText) : null),
        [mode, toText]
    );
    const willAuto = !findBlock && !busy && snap?.mode === 'value' && !rows.length &&
        (findTips.length > 0 || Boolean(findSentence)) && keepFindValue !== findText;

    /** 把「找什么」按名字认成一块积木。 */
    useEffect(() => {
        if (autoFind && autoFind !== findText) {
            setAutoFind('');
            setFindBlock(null);
            return;
        }
        if (!willAuto) {
            return;
        }
        const one = autoPick(findSentence, findTips);
        if (!one) {
            // 认出来的这块拼不成一块积木，退回按值找，否则结果区会一直空着。
            setKeepFindValue(findText);
            return;
        }
        setAutoFind(findText);
        setFindBlock(one);
        setToBlock(null);
    }, [autoFind, findText, willAuto, findTips, findSentence]);

    /*
     * 「换成」同理：左边是积木时，右边打的词只要对得上积木名就认下来，人打完字
     * 「替换」就该亮，不该再要一次点击。等手停下来再认，不然一边打一边跳。
     */
    useEffect(() => {
        if (autoTo && autoTo !== toText) {
            setAutoTo('');
            setToBlock(null);
            return undefined;
        }
        if (mode !== 'block' || toBlock || (!toTips.length && !toSentence)) {
            return undefined;
        }
        const id = window.setTimeout(() => {
            const one = autoPick(toSentence, toTips);
            if (!one) {
                return;
            }
            setAutoTo(toText);
            setToBlock(one);
        }, DEBOUNCE);
        return () => window.clearTimeout(id);
    }, [autoTo, toText, mode, toBlock, toTips, toSentence]);
    /* 命中的全是同一个下拉时，把那几个合法值摆出来：手打一个不存在的选项会被静默退回。 */
    const options = useMemo(() => {
        if (snap?.mode !== 'value') {
            return null;
        }
        const live = snap.valueHits.filter(hit => !hit.skip);
        return live.length ? sharedOptions(live) : null;
    }, [snap]);

    const toggle = (key: string): void => {
        setOff(was => {
            const next = new Set(was);
            if (!next.delete(key)) {
                next.add(key);
            }
            return next;
        });
    };

    /** 真正换下去，并且把结果说清楚。 */
    const commit = (list: ResultRow[]): void => {
        if (!snap || !list.length) {
            return;
        }
        const host = undoHost();
        if (!host) {
            toast.warn('没有打开的积木工作区，这次替换按 Ctrl+Z 撤不回来');
        }
        const keys = new Set(list.map(row => row.key));
        const out: ApplyOutcome = snap.mode === 'value' ?
            applyValueEdits(snap.valueHits.filter(hit => keys.has(hit.key))) :
            applyBlocks(snap.blockHits.filter(hit => keys.has(hit.key)), host);
        /*
         * 「跳过了多少」四种都算上，一种都不许瞒着：列表里明说不改的、没勾的、多到没列出来
         * 的、以及写的时候发现积木已经不在了的。
         */
        const rest = skipped + (usable.length - list.length) + snap.hidden + out.failed;
        const parts = [t('替换了 {changed} 处，跨 {targets} 个角色', {changed: out.changed, targets: out.targets})];
        if (rest > 0) {
            parts.push(t('已跳过 {rest} 处（见列表）', {rest}));
        }
        toast.success(parts.join('；'));
        for (const failure of out.failures) {
            console.warn('[替换] 没写进去：', failure.why, failure.hit);
        }
        /*
         * 改完按同样的条件再找一遍：列表跟着变短，剩下的是没换的那些。要等一拍 —— 屏幕上
         * 那些工作区是交给积木库改的，积木库的事件排到下一个 tick 才发，这一刻问过去还是
         * 旧的。
         */
        window.setTimeout(() => setRevision(n => n + 1), 60);
    };

    /** 删掉这些积木：先说清会删几块，确认后一步撤销。 */
    const commitDelete = async (list: ResultRow[]): Promise<void> => {
        if (!snap || !list.length || snap.mode !== 'block') {
            return;
        }
        const keys = new Set(list.map(row => row.key));
        const plan = planDelete(snap.blockHits.filter(hit => keys.has(hit.key)));
        if (!plan.hits.length) {
            toast.info(t('所选积木无法删除'));
            return;
        }
        const spread = new Set(plan.hits.map(hit => hit.targetId)).size;
        const ok = await ask({
            title: t('删除匹配的积木'),
            body: t('将删除 {blocks} 块积木（{hits} 处，跨 {targets} 个角色）。C 形积木里面的积木会保留。', {
                blocks: plan.blocks, hits: plan.hits.length, targets: spread
            }) + (plan.skipped ? t('另有 {skipped} 处是帽子块，不会删除。', {skipped: plan.skipped}) : ''),
            okLabel: t('删除'),
            danger: true
        });
        if (!ok) {
            return;
        }
        const host = undoHost();
        if (!host) {
            toast.warn('没有打开的积木工作区，这次删除按 Ctrl+Z 撤不回来');
        }
        const out = applyBlocks(plan.hits, host, 'delete');
        if (out.changed === 0) {
            // 一处都没删成：把原因说出来，不报「已删除 0 块」。
            const why = [...new Set(out.failures.map(one => one.why))].join('；');
            toast.warn(why ? t('未能删除：{why}', {why}) : t('所选积木无法删除'));
        } else {
            const parts = [t('已删除 {blocks} 块积木，跨 {targets} 个角色', {blocks: out.removed ?? 0, targets: out.targets})];
            if (out.failed > 0) {
                parts.push(t('{rest} 处未能删除', {rest: out.failed}));
            }
            toast.success(parts.join('；'));
        }
        for (const failure of out.failures) {
            console.warn('[删除] 没写进去：', failure.why, failure.hit);
        }
        window.setTimeout(() => setRevision(n => n + 1), 60);
    };

    /** 作品正在跑的时候先问一句：线程正指着要被换掉的那块积木。 */
    const askThenCommit = (list: ResultRow[]): void => {
        if (((engine.vm as Any)?.runtime?.threads?.length ?? 0) > 0) {
            setAsking(list);
            return;
        }
        commit(list);
    };

    const renameVariable = async (hint: RenameHint): Promise<void> => {
        const Blockly = (window as Any).Blockly;
        if (!Blockly || !hint.variableId) {
            return;
        }
        onClose();
        if ((engine.vm as Any)?.editingTarget?.id !== hint.targetId) {
            engine.setEditingTarget(hint.targetId);
        }
        // 工作区可能刚开始建，等它一下；等不到就算了，下面那句自己会退回去。
        for (let i = 0; i < 40; i++) {
            const ws = undoHost();
            const variable = ws?.getVariableById?.(hint.variableId);
            if (variable) {
                Blockly.Variables.renameVariable(ws, variable);
                return;
            }
            await new Promise(done => setTimeout(done, 50));
        }
        toast.warn('打不开那个角色的工作区，在积木栏里右键这个变量也能改名');
    };

    /** 替换按钮点不动时，为什么。禁用的按钮弹不出 title，这句话要写在旁边。 */
    const blocked = !hasQuery ? '' :
        (snap?.error ? snap.error :
            (!hasTo ? (mode === 'block' ? t('请在「换成」中放入积木') : t('请先填写「换成」')) :
                (rows.length && !chosen.length ? t('未勾选任何项') : '')));
    const canReplace = hasQuery && hasTo && !snap?.error && !busy && chosen.length > 0;
    /** 积木查找、「换成」留空时，命中的积木可以整批删掉。 */
    const canDelete = mode === 'block' && !hasTo && !snap?.error && !busy && chosen.length > 0;

    const onKey = (e: React.KeyboardEvent): void => {
        if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            onClose();
        } else if (e.key === 'Enter' && canReplace) {
            e.preventDefault();
            askThenCommit(chosen);
        }
    };

    /*
     * 整批都不动、而且原因是同一句时（全是变量名、形状对不上），那句话贴在结果区顶上说一遍
     * 就够。逐行再抄一遍是同一句话在屏幕上出现十几次。
     */
    const oneSkip = useMemo(() => {
        const first = rows[0]?.skip;
        return rows.length > 1 && first && rows.every(row => row.skip === first) ? first : '';
    }, [rows]);
    const hoisted = snap?.error || oneSkip;

    /** 这一行右边写什么：顶上已经说过的原因不再抄，整次都换不了时也不必讲会丢什么。 */
    const whyOf = (row: ResultRow): string => {
        if (row.skip) {
            return row.skip === hoisted ? '' : row.skip;
        }
        return row.note;
    };

    const renderRow = (row: ResultRow): React.ReactNode => (
        <div key={row.key} className={`gr-row${row.skip ? ' is-skip' : ''}`}>
            <input
                type="checkbox"
                className="gr-check"
                disabled={Boolean(row.skip)}
                checked={!row.skip && !off.has(row.key)}
                onChange={() => toggle(row.key)}
            />
            <button
                type="button"
                className="gr-body"
                title={t('跳转到此处')}
                onClick={() => {
                    if (row.blockId) {
                        void jumpToBlock(row.targetId, row.blockId, row.fileId, dock);
                    }
                }}
            >
                {row.plain ? <TextPair plain={row.plain} /> : (
                    <>
                        {row.before ? <BlockThumb id={`${row.key}|b`} make={row.before} /> : null}
                        {row.after ? <span className="gr-arrow">→</span> : null}
                        {row.after ?
                            <BlockThumb id={`${row.key}|a|${row.sig}`} make={row.after} /> : null}
                    </>
                )}
            </button>
            {whyOf(row) ? <span className="gr-why">{whyOf(row)}</span> : null}
            {!row.skip && canReplace ? (
                <button
                    type="button"
                    className="gr-one"
                    title={t('仅替换此处')}
                    onClick={() => askThenCommit([row])}
                >{t('替换')}</button>
            ) : null}
        </div>
    );

    return (
        <>
            <div
                className="gr"
                role="dialog"
                aria-label={t('查找替换')}
                ref={box}
                style={{left: pos.x, top: pos.y}}
                onMouseDown={e => e.stopPropagation()}
                onKeyDown={onKey}
            >
                <div className="gr-title" onPointerDown={onGrab}>
                    <span className="gr-title-t">{t('查找替换')}</span>
                    <button
                        type="button"
                        className="gr-close"
                        title={t('关闭（Esc）')}
                        onClick={onClose}
                    >{'×'}</button>
                </div>
                <div className="gr-head">
                    <span className="gr-tag">{t('找什么')}</span>
                    <BlockWell
                        side="find"
                        single
                        autoFocus
                        value={findBlock}
                        onChange={onFindBlock}
                        text={findText}
                        onText={setFindText}
                        suggestions={findTips}
                        keepTips={Boolean(autoFind)}
                        placeholder={t('输入文字，或从工作区拾取积木')}
                    />
                    <span className="gr-tag">{t('换成')}</span>
                    <BlockWell
                        side="replace"
                        single
                        refGroups={captureGroups(findBlock)}
                        value={toBlock}
                        onChange={onToBlock}
                        text={toText}
                        onText={setToText}
                        suggestions={toTips}
                        keepTips={Boolean(autoTo)}
                        typing={mode === 'block' ? 'block' : 'value'}
                        placeholder={mode === 'block' ?
                            t('拾取积木，或输入如「移动 10 步」') : t('输入文字，或从工作区拾取积木')}
                        aux={options ? (
                            <span className="gr-opts">
                                {options.slice(0, MAX_OPTIONS).map(one => (
                                    <button
                                        key={one}
                                        type="button"
                                        className="bw-flat"
                                        onClick={() => setToText(one)}
                                    >{one}</button>
                                ))}
                            </span>
                        ) : null}
                    />

                    <span className="gr-tag" />
                    <div className="gr-opt">
                        <select
                            className="gr-scope"
                            value={scope}
                            title={t('查找范围')}
                            onChange={e => setScope(e.target.value as ReplaceScope)}
                        >
                            {SCOPES.map(one => (
                                <option key={one} value={one}>{t(SCOPE_LABEL[one])}</option>
                            ))}
                        </select>
                        {mode === 'value' ? (
                            <>
                                <span className="gr-sep" />
                                {ALL_KINDS.map(kind => (
                                    <button
                                        key={kind}
                                        type="button"
                                        className={`gr-chip${kinds.includes(kind) ? ' is-on' : ''}`}
                                        onClick={() => setKinds(was => (
                                            was.includes(kind) ?
                                                was.filter(k => k !== kind) : [...was, kind]
                                        ))}
                                    >{t(KIND_LABEL[kind])}</button>
                                ))}
                                <span className="gr-sep" />
                                <button
                                    type="button"
                                    className={`gr-chip${matchCase ? ' is-on' : ''}`}
                                    title={t('区分大小写')}
                                    onClick={() => setMatchCase(v => !v)}
                                >{'Aa'}</button>
                                <button
                                    type="button"
                                    className={`gr-chip${whole ? ' is-on' : ''}`}
                                    title={t('全字匹配：仅当整个值等于「找什么」时匹配')}
                                    onClick={() => setWhole(v => !v)}
                                >{t('全字')}</button>
                            </>
                        ) : null}
                    </div>
                </div>

                <div className="gr-results">
                    {busy ? <div className="gr-bar" /> : null}
                    <div className={`gr-list${busy && snap ? ' is-stale' : ''}`}>
                        {snap?.error ? (
                            <div className="gr-note is-bad">{snap.error}</div>
                        ) : (oneSkip && !hints.length ? (
                            <div className="gr-note">{oneSkip}</div>
                        ) : null)}
                        {hints.map(hint => (
                            <div key={`${hint.kind}:${hint.variableId ?? hint.name}`} className="gr-note">
                                <span>
                                    {t('{p}「{name}」在 {targetName} 里有 {count} 处。', {p: t(RENAME_LABEL[hint.kind]), name: hint.name, targetName: hint.targetName, count: hint.count}) +
                                        t('重命名需同时修改所有引用；在此替换只会使这一处指向不存在的名称，因此这些项不会被替换。')}
                                </span>
                                {hint.variableId ? (
                                    <button type="button" onClick={() => { void renameVariable(hint); }}>{t('前往重命名')}</button>
                                ) : (
                                    <span className="gr-note-dim">{t('在角色栏中右键单击，选择「重命名」')}</span>
                                )}
                            </div>
                        ))}
                        {autoFind ? (
                            <div className="gr-note">
                                <span>{t('值中未找到「{autoFind}」，已按积木查找。', {autoFind})}</span>
                                <button
                                    type="button"
                                    onClick={() => {
                                        setKeepFindValue(autoFind);
                                        setAutoFind('');
                                        setFindBlock(null);
                                    }}
                                >{t('仅按值查找')}</button>
                            </div>
                        ) : null}
                        {!hasQuery ? (
                            <div className="gr-empty">{t('输入文字或拾取积木以开始查找')}</div>
                        ) : !snap ? null : willAuto ? null : !rows.length ? (
                            <div className="gr-empty">
                                {mode === 'value' && findTips.length ? (
                                    <>
                                        <span>{t('未找到值「{findText}」。是否要查找积木「{text}」？', {findText, text: findTips[0].text})}</span>
                                        <SuggestBlock
                                            item={findTips[0]}
                                            onPick={xml => onFindBlock(wellOf(trimToSingle(xml)))}
                                        />
                                    </>
                                ) : t('在{p}中未找到', {p: t(SCOPE_LABEL[scope])})}
                            </div>
                        ) : groups.map(group => (
                            <div key={group.key} className="gr-group">
                                <div className="gr-group-t">
                                    <span>{group.label}</span>
                                    <em>{t('{length} 处', {length: group.rows.length})}</em>
                                </div>
                                {group.rows.map(renderRow)}
                            </div>
                        ))}
                        {snap && snap.hidden > 0 ? (
                            <div className="gr-note">
                                {t('另有 {hidden} 处未列出（单次最多 {MAX_ROWS} 条），本次不会替换。请缩小范围，或替换完成后再次执行。', {hidden: snap.hidden, MAX_ROWS})}
                            </div>
                        ) : null}
                    </div>
                </div>

                <div className="gr-foot">
                    <span className="gr-count" title={snap ? t('已搜索 {targets} 个角色，用时 {p} ms', {targets: snap.targets, p: Math.round(snap.ms)}) : undefined}>
                        {rows.length ? (
                            <>
                                {t('{length} 处 · {spread} 个角色', {length: rows.length, spread})}
                                {skipped ? t(' · {skipped} 处不替换', {skipped}) : ''}
                            </>
                        ) : null}
                    </span>
                    {blocked ? <span className="gr-blocked">{blocked}</span> : null}
                    {mode === 'block' && !hasTo ? (
                        <button
                            type="button"
                            className="gr-apply is-delete"
                            disabled={!canDelete}
                            onClick={() => { void commitDelete(chosen); }}
                        >{canDelete ? t('删除 {length} 处', {length: chosen.length}) : t('删除')}</button>
                    ) : null}
                    <button
                        type="button"
                        className="gr-apply"
                        disabled={!canReplace}
                        onClick={() => askThenCommit(chosen)}
                    >{canReplace ? t('替换 {length} 处', {length: chosen.length}) : t('替换')}</button>
                </div>
            </div>
            {asking ? (
                <ChoiceDialog
                    title={t('作品正在运行')}
                    body={t('正在运行的线程引用了这些积木，建议先停止作品再替换。')}
                    choices={[
                        {key: 'stop', label: t('停止后再修改'), primary: true},
                        {key: 'go', label: t('仍然替换')},
                        {key: 'no', label: t('取消')}
                    ]}
                    escapeKey="no"
                    onChoose={key => {
                        const list = asking;
                        setAsking(null);
                        if (key === 'no') {
                            return;
                        }
                        if (key === 'stop') {
                            engine.stopAll();
                        }
                        commit(list);
                    }}
                />
            ) : null}
        </>
    );
};

/**
 * 面板浮在编辑器上面，**不挡住它**。
 *
 * 吸管和拖放都要够得着底下的工作区：罩一层全屏的遮罩，吸管点下去点到的是遮罩，从积木栏
 * 往里拖也根本起不了手势。所以外面这一层只负责定位，`pointer-events` 留给面板自己。
 */
const Shell: React.FC<{init: ReplaceInit; onClose: () => void}> = ({init, onClose}) =>
    createPortal(
        <div className="gr-wrap">
            <Panel init={init} onClose={onClose} />
        </div>,
        document.body
    );

const ReplacePanel: React.FC = () => {
    const {open, init, seq} = useOpenState();
    useEffect(() => registerCommand('replace.open', () => openReplace()), []);
    /*
     * 右键菜单那条入口装在这儿。
     *
     * 它要包积木库的两个函数，而积木面板（装别的菜单项的地方）是可以被关掉的，关掉再打开
     * 就会再包一次。这个组件从头到尾挂着，只挂一次。
     */
    useEffect(() => installReplaceMenu(), []);
    if (!open) {
        return null;
    }
    return <Shell key={seq} init={init} onClose={closeReplace} />;
};

export default ReplacePanel;
