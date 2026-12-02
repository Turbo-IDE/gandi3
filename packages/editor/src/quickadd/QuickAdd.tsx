import React, {useCallback, useDeferredValue, useEffect, useMemo, useRef, useState} from 'react';
import {comboFor, matchMouse} from '@/ui/keymap';
import {createPortal} from 'react-dom';
import {blocklyColours} from '@/blocks/colours';
import {drawBlock} from '@/blocks/blockThumbs';
import {engine} from '@/vm/engine';
import {catalog, templateText} from './catalog';
import {chainXml, handOff, insertChain, toWorkspace} from './build';
import {insertDsl, resemblesDsl} from './dslInsert';
import {installPasteDsl, QUICKADD_EDIT_EVENT, type QuickAddEditDetail} from './pasteListener';
import {installCopyText} from '@/blocks/copyText';
import {installMiddleWorkspacePan} from './middleWorkspacePan';
import {explain, flatten, parseSentence, type Candidate, type Node} from './parse';
import './quickadd.css';
import {t as i18nT, tm} from '@/i18n';

/**
 * 快捷添加积木：在工作区空白处按鼠标中键，鼠标那儿弹一个输入框。
 *
 * 打积木上的字或拼音，一句话里可以有好几块（「说你好一秒然后重复执行五十次向左旋转
 * 十度」），怎么拆的见 parse.ts。窗口从上到下就三段：输入、**拼好的整串积木**、以及
 * 「这一块还能换成什么」。回车把整串放到按下中键的地方，或者按住那串积木直接拖走。
 *
 * 位置在**开窗那一刻算一次就定死**：输入框正对着指针，卡片左右居中，下面不够高就整个
 * 翻到指针上方（输入框还在指针上，靠 column-reverse 把内容摞上去）。之前是边长边量边
 * 挪，敲一个字窗口跳一下，指针在屏幕不同位置跳的方向还不一样。
 *
 * 弹窗 portal 到 body，z 序和搜索面板同一层（300），在浮窗和顶栏弹层之上。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 和 quickadd.css 里的宽度对齐。 */
const CARD_W = 420;
/** 输入框那一行的一半高：指针落在输入框上，而不是卡片角上。 */
const LIFT = 22;
/** 从卡片左边到输入框第一个字：内边距 + 图标 + 间距，和 css 对齐。 */
const CARET = 40;
/** 离屏幕边至少留这么多。 */
const MARGIN = 12;
/** 展开之后大概有多高 —— 只用来决定往下长还是往上长。 */
const RESERVE = 380;

interface Session {
    ws: Any;
    /** 回车时积木放哪儿：工作区坐标。 */
    wsX: number;
    wsY: number;
    /** 卡片摆在哪儿：开窗时算一次，之后不再动。 */
    left: number;
    /** 往上长（输入框在卡片底边）还是往下长。 */
    up: boolean;
    /** 输入框那一行的中线，屏幕坐标。 */
    line: number;
    maxHeight: number;
}

/** 指针在 (x, y)，卡片该摆哪儿。 */
const place = (x: number, y: number): Pick<Session, 'left' | 'up' | 'line' | 'maxHeight'> => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    // 让输入框的第一个字正落在指针上：卡片往左让出图标那一截，不是整张卡居中。
    const left = Math.max(MARGIN, Math.min(x - CARET, w - MARGIN - CARD_W));
    const below = h - y - MARGIN;
    const above = y - MARGIN;
    const up = below < RESERVE && above > below;
    return {left, up, line: y, maxHeight: Math.max(180, (up ? above : below) + LIFT)};
};

const blockly = (): Any => (window as Any).Blockly;

/** 这些地方按中键不归我们管：积木自己、气泡、积木栏、下拉。 */
const IGNORE = [
    '.blocklyBlockCanvas', '.blocklyBubbleCanvas', '.blocklyFlyout', '.blocklyToolboxDiv',
    '.blocklyWidgetDiv', '.blocklyDropDownDiv', '.qa-root'
].join(', ');

/** 这个 .blocks-host 里的正经工作区（不是它的积木栏 flyout）。 */
const workspaceIn = (host: HTMLElement): Any => {
    const db = blockly()?.Workspace?.WorkspaceDB_ ?? {};
    for (const key of Object.keys(db)) {
        const ws = db[key];
        if (!ws?.isFlyout && ws.rendered && host.contains(ws.getInjectionDiv?.() ?? null)) {
            return ws;
        }
    }
    return null;
};

let thumbSeq = 0;

/**
 * 一段 XML 画成积木。画在共享的暗处工作区里，这里放一个 <use> 引过来 —— 和搜索面板
 * 一个道理：把 SVG 搬出那个工作区，积木库顺着父节点找画布就会抛错。
 *
 * 画一块要跑一遍真实排版，所以放到下一帧去做，敲字的时候不卡。
 */
/**
 * 一串积木从上到下的顺序 —— 和 parse 的 flatten 一致：自己、肚子里的、再下一块。
 * 分段的序号就是按这个数的，点中哪块、给哪块描边都靠它。
 */
const chainOrder = (root: Any): Any[] => {
    const Blockly = blockly();
    const order: Any[] = [];
    const walk = (block: Any): void => {
        let b = block;
        while (b) {
            order.push(b);
            for (const input of b.inputList ?? []) {
                const inner = input.type === Blockly?.NEXT_STATEMENT ? input.connection?.targetBlock?.() : null;
                if (inner) {
                    walk(inner);
                }
            }
            b = b.getNextBlock?.();
        }
    };
    walk(root);
    return order;
};

/** 点在积木坐标 (bx, by) 上的是第几块（取最里面那块）。 */
const hitIndex = (root: Any, bx: number, by: number): number => {
    const order = chainOrder(root);
    const origin = root?.getRelativeToSurfaceXY?.();
    if (!origin) {
        return -1;
    }
    let found = -1;
    order.forEach((block, i) => {
        const xy = block.getRelativeToSurfaceXY?.();
        const w = Number(block.width) || 0;
        const h = Number(block.height) || 0;
        if (!xy || !w || !h) {
            return;
        }
        const x = xy.x - origin.x;
        const y = xy.y - origin.y;
        if (bx >= x && bx <= x + w && by >= y && by <= y + h) {
            found = i;
        }
    });
    return found;
};

const Thumb: React.FC<{
    xml: Element | null; height?: number; maxWidth: number; maxHeight?: number; scale?: number;
    /** 给这一串里的第几块描个边（正在换的那块）。 */
    mark?: number;
    /** 画好之后把那块积木交出去 —— 点选和拖动都要拿它算坐标。 */
    onDrawn?: (block: Any) => void;
}> = (
    {xml, height, maxWidth, maxHeight, scale = 1, mark, onDrawn}
) => {
    const key = useMemo(() => (xml ? new XMLSerializer().serializeToString(xml) : ''), [xml]);
    const [drawn, setDrawn] = useState<{id: string; x: number; y: number; w: number; h: number} | null>(null);

    useEffect(() => {
        const Blockly = blockly();
        if (!xml || !Blockly) {
            setDrawn(null);
            return undefined;
        }
        let thumb: Any = null;
        const frame = window.requestAnimationFrame(() => {
            thumb = drawBlock(Blockly, blocklyColours(), xml);
            if (!thumb) {
                setDrawn(null);
                return;
            }
            const id = `qa-thumb-${++thumbSeq}`;
            thumb.node.setAttribute('id', id);
            if (mark !== undefined) {
                chainOrder(thumb.block)[mark]?.getSvgRoot?.()?.classList?.add('qa-active');
            }
            onDrawn?.(thumb.block);
            setDrawn({id, x: thumb.x, y: thumb.y, w: thumb.width, h: thumb.height});
        });
        return () => {
            window.cancelAnimationFrame(frame);
            thumb?.dispose();
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, mark]);

    if (!drawn) {
        return <span className="qa-thumb" />;
    }
    let h = height ?? drawn.h * scale;
    let w = drawn.w * (h / drawn.h);
    if (w > maxWidth) {
        w = maxWidth;
        h = drawn.h * (maxWidth / drawn.w);
    }
    // 一长串积木整体缩到装得下为止 —— 裁一半看着像画坏了。
    if (maxHeight && h > maxHeight) {
        w = drawn.w * (maxHeight / drawn.h);
        h = maxHeight;
    }
    return (
        <span className="qa-thumb">
            <svg viewBox={`${drawn.x} ${drawn.y} ${drawn.w} ${drawn.h}`} width={w} height={h}>
                <use href={`#${drawn.id}`} />
            </svg>
        </span>
    );
};

/** 一个候选单独画一块（不带肚子里的和后面的）。 */
const soloXml = (c: Candidate): Element | null => {
    try {
        return chainXml([{...c, all: [], bodies: []}]);
    } catch {
        return null;
    }
};

/**
 * 积木栏右上角那颗搜索按钮发这个事件来呼出快捷添加（#222）。
 *
 * 以前只能按鼠标中键，触控板和没有中键的人用不上。detail 里带积木栏自己占的矩形，
 * 好让落点避开积木栏本身（内置积木栏盖在工作区左边，积木放到底下就看不见了）。
 */
export const QUICKADD_OPEN_EVENT = 'gandi3:quickadd-open';
export interface QuickAddOpenDetail {
    /** 积木栏钉在哪个角色上；没有就用正在编辑的角色。 */
    targetId?: string | null;
    toolbox?: {left: number; right: number};
}

const PLACEHOLDER = tm('说你好一秒然后重复执行十次移动十步');

const QuickAdd: React.FC = () => {
    const [session, setSession] = useState<Session | null>(null);
    const sessionRef = useRef<Session | null>(null);
    sessionRef.current = session;
    const [text, setText] = useState('');
    const [pins, setPins] = useState<Map<number, string>>(new Map());
    const [active, setActive] = useState(0);
    const [dslError, setDslError] = useState('');
    /** 从粘贴失败转来的原文：不管长得像不像，都按 DSL 处理（诊断要显示在这里）。 */
    const [forceDsl, setForceDsl] = useState(false);
    const inputRef = useRef<HTMLTextAreaElement>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const resultRef = useRef<HTMLDivElement>(null);
    /** 结果里画着的那串积木（暗处工作区里的真积木），点选和拖动都要拿它算坐标。 */
    const drawnRef = useRef<Any>(null);

    const templates = useMemo(() => (session ? catalog(session.ws) : []), [session]);
    const dslMode = forceDsl || resemblesDsl(text);
    /*
     * 解析做防抖（#638）：装的扩展多时清单有几百上千块，useDeferredValue 不防抖仍会在每次按键后
     * 立刻在主线程同步跑完整解析，连续快速输入会反复阻塞卡死。停手 90ms（或清空时立即）再解析；
     * 输入法组词期间跳过中间拼音串；回车上屏时若尚未解析到最新文本，commit 会同步现算一次。
     */
    const [debouncedText, setDebouncedText] = useState('');
    const composingRef = useRef(false);
    useEffect(() => {
        if (!text.trim()) {
            setDebouncedText('');
            return undefined;
        }
        if (composingRef.current) {
            return undefined;
        }
        const delay = text.length > 16 ? 120 : 80;
        const timer = window.setTimeout(() => setDebouncedText(text), delay);
        return () => window.clearTimeout(timer);
    }, [text]);
    const parsedText = useDeferredValue(debouncedText);
    const parsedDsl = forceDsl || resemblesDsl(parsedText);
    const nodes = useMemo(() => parsedDsl ? [] : parseSentence(parsedText, templates, pins),
        [parsedText, templates, pins, parsedDsl]);
    const flat = useMemo(() => flatten(nodes), [nodes]);
    const at = flat.length ? Math.min(active, flat.length - 1) : 0;
    const current: Node | null = flat[at] ?? null;
    const all = current?.all ?? [];
    const chosen = current ? Math.max(0, all.findIndex(c => c.template.key === current.template.key)) : 0;
    const preview = useMemo(() => {
        try {
            return nodes.length ? chainXml(nodes) : null;
        } catch {
            return null;
        }
    }, [nodes]);

    const close = useCallback(() => {
        setSession(null);
        setText('');
        setPins(new Map());
        setActive(0);
        setDslError('');
        setForceDsl(false);
    }, []);

    /* 中键点击添加、按住拖动画布；其他自定义鼠标绑定仍只在原来的空白区域添加。 */
    useEffect(() => {
        const open = (ws: Any, x: number, y: number): void => {
            const p = toWorkspace(ws, x, y);
            setSession({ws, wsX: p.x, wsY: p.y, ...place(x, y)});
            setText('');
            setPins(new Map());
            setActive(0);
            setDslError('');
        };
        const offMiddle = installMiddleWorkspacePan({
            resolve: target => {
                const element = target as HTMLElement | null;
                const host = element?.closest?.('.blocks-host') as HTMLElement | null;
                if (!host || element?.closest?.('.blocklyFlyout, .blocklyToolboxDiv, .blocklyWidgetDiv, ' +
                    '.blocklyDropDownDiv, .qa-root, .blocklyScrollbarHorizontal, .blocklyScrollbarVertical, ' +
                    'input, textarea, [contenteditable="true"]')) return null;
                const ws = workspaceIn(host);
                return ws?.getInjectionDiv?.()?.contains(element) ? {host, ws} : null;
            },
            canClick: event => matchMouse(comboFor('mouse.quickadd'), event),
            onClick: open,
            onPanStart: () => setSession(null)
        });
        const onDown = (e: MouseEvent): void => {
            if (e.button === 1 || !matchMouse(comboFor('mouse.quickadd'), e)) {
                return;
            }
            const target = e.target as HTMLElement | null;
            const host = target?.closest?.('.blocks-host') as HTMLElement | null;
            // Frames live inside blocklyBlockCanvas too, but their blank interior is
            // a workspace surface. Keep block bodies, frame controls and text editors excluded.
            const frameBackground = target?.matches?.('.blocklyFrameRectangle') &&
                !target.closest('.blocklyFlyout, .blocklyToolboxDiv');
            if (!host || (!frameBackground && target?.closest?.(IGNORE))) {
                return;
            }
            const ws = workspaceIn(host);
            if (!ws) {
                return;
            }
            // 中键在浏览器里默认是自动滚动，得在按下这一刻就拦住（换成别的键也无妨）。
            e.preventDefault();
            e.stopPropagation();
            open(ws, e.clientX, e.clientY);
        };
        document.addEventListener('mousedown', onDown, true);
        return () => {
            offMiddle();
            document.removeEventListener('mousedown', onDown, true);
        };
    }, []);

    /* 积木栏上的搜索按钮：再点一次就收起（它在 .qa-root 外面，外点关闭那条放行了它）。 */
    useEffect(() => {
        const onOpen = (e: Event): void => {
            const d = ((e as CustomEvent<QuickAddOpenDetail>).detail ?? {}) as QuickAddOpenDetail;
            if (sessionRef.current) {
                close();
                return;
            }
            const hosts = [...document.querySelectorAll<HTMLElement>('.blocks-host')];
            const want = d.targetId ?? (engine.vm as Any)?.editingTarget?.id;
            const host = hosts.find(h => h.dataset.targetId === want) ?? hosts[0];
            const ws = host ? workspaceIn(host) : null;
            const area = ws?.getInjectionDiv?.()?.getBoundingClientRect?.();
            if (!ws || !area) {
                return;
            }
            // 积木栏在左就让到它右边，在右（或独立面板、不重叠）就贴工作区左边。
            const tb = d.toolbox;
            const onLeft = tb && tb.left < area.left + area.width / 2;
            const x = Math.max(area.left, onLeft ? tb.right : area.left) + 48;
            const y = area.top + 72;
            const p = toWorkspace(ws, x, y);
            setSession({ws, wsX: p.x, wsY: p.y, ...place(x, y)});
            setText('');
            setPins(new Map());
            setActive(0);
            setDslError('');
        };
        window.addEventListener(QUICKADD_OPEN_EVENT, onOpen);
        return () => window.removeEventListener(QUICKADD_OPEN_EVENT, onOpen);
    }, [close]);

    /* 工作区里 Ctrl+V 贴 DSL 文本、Ctrl+C 复制积木时同时复制文本：整套逻辑在 pasteListener / copyText。
     * 粘贴失败后「在快捷添加里编辑」会发一个事件过来，把原文放进这个面板。 */
    useEffect(() => {
        const offPaste = installPasteDsl();
        const offCopy = installCopyText();
        const onEdit = (e: Event): void => {
            const d = (e as CustomEvent<QuickAddEditDetail>).detail;
            if (!d?.ws) return;
            setSession({ws: d.ws, wsX: d.x, wsY: d.y, ...place(d.clientX, d.clientY)});
            setText(d.text);
            setPins(new Map());
            setActive(0);
            setDslError('');
            setForceDsl(true);
        };
        window.addEventListener(QUICKADD_EDIT_EVENT, onEdit);
        return () => {
            offPaste();
            offCopy();
            window.removeEventListener(QUICKADD_EDIT_EVENT, onEdit);
        };
    }, []);

    /* 点到外面就关。捕获阶段 —— 工作区自己会把 mousedown 拦下来不让往上冒。 */
    useEffect(() => {
        if (!session) {
            return undefined;
        }
        const onDown = (e: MouseEvent): void => {
            if (e.button !== 1 && !(e.target as HTMLElement | null)?.closest?.('.qa-root, .toolbox-quickadd-button')) {
                close();
            }
        };
        document.addEventListener('mousedown', onDown, true);
        return () => document.removeEventListener('mousedown', onDown, true);
    }, [session, close]);

    useEffect(() => {
        if (session) {
            window.requestAnimationFrame(() => inputRef.current?.focus());
        }
    }, [session]);

    /* 换候选：把这一段钉在那块积木上，整句重解析（后面几段可能跟着变）。 */
    const pick = useCallback((index: number) => {
        const c = all[index];
        if (!c) {
            return;
        }
        const next = new Map(pins);
        next.set(at, c.template.key);
        setPins(next);
        inputRef.current?.focus();
    }, [all, pins, at]);

    const commit = useCallback(() => {
        if (!session) {
            return;
        }
        if (dslMode) {
            insertDsl(session.ws, text, session.wsX, session.wsY)
                .then(() => close(), error => setDslError((error as Error).message));
            return;
        }
        const latest = parsedText === text ? nodes : parseSentence(text, templates, pins);
        if (!latest.length) return;
        let block: Any = null;
        try {
            block = insertChain(session.ws, latest, session.wsX, session.wsY);
        } catch {
            block = null;
        }
        // 亮一下，让人看见落在哪儿了。
        const root: SVGGElement | null = block?.getSvgRoot?.() ?? null;
        if (root) {
            root.classList.add('qa-born');
            window.setTimeout(() => root.classList.remove('qa-born'), 700);
        }
        try {
            block?.select?.();
        } catch {
            // 选不中无所谓。
        }
        close();
    }, [session, nodes, close, dslMode, text, parsedText, templates, pins]);

    /**
     * 在结果那串积木上按下鼠标：先按住不动手，看接下来是拖还是点。
     *
     * **拖**：在按下的那一点把积木造出来 —— 位置按「抓住的是这串积木的哪个点」算，
     * 所以接管的一瞬间积木不会跳；然后把手势交给积木库，后面的移动和松手都归它管。
     * **点**：把那块积木设成当前段，焦点移到候选表，接着按数字键就能换。
     */
    const onResultDown = useCallback((e: React.MouseEvent) => {
        if (!session || !nodes.length || e.button !== 0) {
            return;
        }
        e.preventDefault();
        const svg = resultRef.current?.querySelector('svg');
        const root = drawnRef.current;
        if (!svg || !root) {
            return;
        }
        // 屏幕上按的这一点，换算成积木自己的坐标（缩略图是缩过的，viewBox 说了比例）。
        const r = svg.getBoundingClientRect();
        const box = (svg.getAttribute('viewBox') ?? '0 0 1 1').split(/\s+/).map(Number);
        const k = r.width / (box[2] || 1);
        // 抓在积木旁边的空白上也算抓住这一串，但落点夹回积木身上 —— 不然松手时
        // 积木会离指针老远。
        const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);
        const bx = clamp(box[0] + (e.clientX - r.left) / k, box[0], box[0] + box[2]);
        const by = clamp(box[1] + (e.clientY - r.top) / k, box[1], box[1] + box[3]);
        const index = hitIndex(root, bx, by);
        const ws = session.ws;
        const startX = e.clientX;
        const startY = e.clientY;
        let done = false;

        const stop = (): void => {
            document.removeEventListener('mousemove', move, true);
            document.removeEventListener('mouseup', up, true);
        };
        function move(ev: MouseEvent): void {
            if (done || Math.abs(ev.clientX - startX) + Math.abs(ev.clientY - startY) < 4) {
                return;
            }
            done = true;
            stop();
            const p = toWorkspace(ws, startX, startY);
            let block: Any = null;
            try {
                block = insertChain(ws, nodes, p.x - bx, p.y - by);
            } catch {
                block = null;
            }
            if (!block) {
                return;
            }
            close();
            // 手势从**按下的那一点**起算，积木就正好停在手指底下，不会闪一下再跟上。
            handOff(block, startX, startY);
        }
        function up(): void {
            stop();
            if (!done && index >= 0) {
                setActive(index);
                listRef.current?.focus();
            }
        }
        document.addEventListener('mousemove', move, true);
        document.addEventListener('mouseup', up, true);
    }, [session, nodes, close]);

    const step = (delta: number): void => {
        if (flat.length > 1) {
            setActive((at + delta + flat.length) % flat.length);
        }
    };

    const onKey = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
        if (e.nativeEvent.isComposing) {
            return;
        }
        switch (e.key) {
        case 'Escape':
            e.preventDefault();
            close();
            return;
        case 'Enter':
            if (dslMode && e.shiftKey) return;
            e.preventDefault();
            commit();
            return;
        case 'Tab':
            if (dslMode) return;
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
            return;
        case 'ArrowDown':
            if (dslMode) return;
            if (all.length > 1) {
                e.preventDefault();
                pick((chosen + 1) % all.length);
            }
            return;
        case 'ArrowUp':
            if (dslMode) return;
            if (all.length > 1) {
                e.preventDefault();
                pick((chosen + all.length - 1) % all.length);
            }
            return;
        default:
            // 输入框里数字要照常打进去，所以得按住 Alt 才是选候选。
            if (!dslMode && e.altKey && /^[1-9]$/.test(e.key)) {
                e.preventDefault();
                pick(Number(e.key) - 1);
            }
        }
    };

    /* 焦点在候选表上时：数字直接选，打字自动跳回输入框。 */
    const onListKey = (e: React.KeyboardEvent<HTMLDivElement>): void => {
        if (e.nativeEvent.isComposing) {
            return;
        }
        if (/^[1-9]$/.test(e.key)) {
            e.preventDefault();
            pick(Number(e.key) - 1);
            return;
        }
        switch (e.key) {
        case 'Escape':
            e.preventDefault();
            close();
            return;
        case 'Enter':
            e.preventDefault();
            commit();
            return;
        case 'Tab':
            e.preventDefault();
            step(e.shiftKey ? -1 : 1);
            return;
        case 'ArrowDown':
            e.preventDefault();
            pick((chosen + 1) % Math.max(1, all.length));
            return;
        case 'ArrowUp':
            e.preventDefault();
            pick((chosen + all.length - 1) % Math.max(1, all.length));
            return;
        default:
            // 又开始打字了：焦点还给输入框，这个字也别丢。
            if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
                e.preventDefault();
                setText(text + e.key);
                setPins(new Map());
                setActive(0);
                inputRef.current?.focus();
            }
        }
    };

    if (!session) {
        return null;
    }

    const {left, up, line, maxHeight} = session;
    const style: React.CSSProperties = up
        ? {left, bottom: window.innerHeight - line - LIFT}
        : {left, top: line - LIFT};
    const many = flat.length > 1;

    return createPortal(
        <div className={`qa-root${up ? ' is-up' : ''}`} style={style} role="dialog" aria-label={i18nT('快捷添加积木')}>
            <div className="qa-glow" aria-hidden />
            <div className="qa-card" style={{maxHeight}}>
                <div className="qa-input-row">
                    <span className="qa-mark" aria-hidden>✦</span>
                    <textarea
                        ref={inputRef}
                        className="qa-input"
                        value={text}
                        placeholder={PLACEHOLDER}
                        spellCheck={false}
                        autoComplete="off"
                        rows={dslMode ? 5 : 1}
                        onCompositionStart={() => {
                            composingRef.current = true;
                        }}
                        onCompositionEnd={e => {
                            composingRef.current = false;
                            setDebouncedText((e.target as HTMLTextAreaElement).value);
                        }}
                        onChange={e => {
                            setText(e.target.value);
                            setDslError('');
                            // 字变了，之前挑的候选就不作数了 —— 段落的划分本身会变。
                            setPins(new Map());
                            setActive(0);
                        }}
                        onKeyDown={onKey}
                    />
                    {text.trim() !== '' && (
                        <span className="qa-count">{dslMode ? 'DSL' : flat.length ? i18nT('{length} 块', {length: flat.length}) : i18nT('未识别')}</span>
                    )}
                </div>
                <div className="qa-body">
                    <div className="qa-scroll">
                    {dslMode && dslError && <div className="qa-dsl-error" role="alert">{dslError}</div>}
                    {flat.length > 0 && (
                        <div
                            className="qa-result"
                            ref={resultRef}
                            onMouseDown={onResultDown}
                            title={i18nT('拖入工作区放置；点击积木可替换')}
                        >
                            <Thumb
                                xml={preview}
                                maxWidth={356}
                                maxHeight={196}
                                mark={many ? at : undefined}
                                onDrawn={block => {
                                    drawnRef.current = block;
                                }}
                            />
                            <span className="qa-grab">{i18nT('拖出 · 点击积木替换')}</span>
                        </div>
                    )}
                    {all.length > 1 && (
                        <div className="qa-pick">
                            <div className="qa-pick-head">
                                <span>{many ? i18nT('第 {p} 块替换为', {p: at + 1}) : i18nT('也可以是')}</span>
                                {many && (
                                    <span className="qa-steps">
                                        <button
                                            type="button"
                                            onMouseDown={e => e.preventDefault()}
                                            onClick={() => step(-1)}
                                            aria-label={i18nT('上一块')}
                                        >‹</button>
                                        <button
                                            type="button"
                                            onMouseDown={e => e.preventDefault()}
                                            onClick={() => step(1)}
                                            aria-label={i18nT('下一块')}
                                        >›</button>
                                    </span>
                                )}
                            </div>
                            <div className="qa-cands" ref={listRef} tabIndex={-1} onKeyDown={onListKey}>
                                {all.map((c, i) => (
                                    <button
                                        key={c.template.key}
                                        type="button"
                                        className={`qa-cand${i === chosen ? ' is-on' : ''}`}
                                        style={{'--i': i} as React.CSSProperties}
                                        onMouseDown={e => e.preventDefault()}
                                        onClick={() => pick(i)}
                                        title={`${c.template.category} · ${templateText(c.template, c.values, c.blocks)}`}
                                    >
                                        {i < 9 && <span className="qa-num">{i + 1}</span>}
                                        <Thumb xml={soloXml(c)} scale={0.6} maxWidth={274} />
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}
                    </div>
                    <div className="qa-foot">
                        <span><kbd>↵</kbd>{i18nT('放置于此')}</span>
                        {!dslMode && all.length > 1 && <span><kbd>{i18nT('Alt+数字')}</kbd>{i18nT('换一块')}</span>}
                        {!dslMode && many && <span><kbd>Tab</kbd>{i18nT('下一段')}</span>}
                        {dslMode ? <span>Shift+Enter {i18nT('换行')}</span> :
                            <span className="qa-foot-drag">{i18nT('点击结果中的积木可直接替换')}</span>}
                    </div>
                </div>
            </div>
        </div>,
        document.body
    );
};

/* 验收探针用：开发模式下把解析挂出来，好一口气跑几十句话对答案。 */
if (import.meta.env.DEV) {
    const describe = (n: Node): Any => ({
        opcode: n.template.opcode,
        text: templateText(n.template, n.values, n.blocks),
        slots: [...n.blocks.values()].map(c => c.template.opcode),
        alts: n.all.slice(0, 5).map(c => c.template.opcode + ':' + Math.round(c.score)),
        bodies: n.bodies.map(body => body.map(describe))
    });
    (window as Any).__quickadd = {
        parse: (text: string) => parseSentence(text, catalog()).map(describe),
        /** 清单里有没有这块积木：拿它的字找。 */
        find: (word: string) => catalog().filter(t => templateText(t).includes(word))
            .map(t => ({opcode: t.opcode, text: templateText(t), shape: t.shape, category: t.category})),
        /** 这块积木在清单里长什么样（调匹配用）。 */
        parts: (word: string) => catalog().filter(t => templateText(t).includes(word))
            .map(t => ({
                key: t.key, head: t.head, len: t.literalLength, soft: t.softOptional,
                parts: t.parts.map(p => ('lit' in p ? `${p.core}${p.soft ? '(soft)' : ''}` : ('stmt' in p ? '{}' : `[${p.slot.kind}]`)))
            })),
        /** 开头能对上哪些积木、分怎么来的。 */
        explain: (text: string) => explain(text, catalog()).map(c => ({
            key: c.template.key, text: templateText(c.template, c.values, c.blocks),
            score: Math.round(c.score), end: c.end, full: c.full, detail: c.detail
        })),
        size: () => catalog().length,
        place
    };
}

export default QuickAdd;
