import React, {createContext, useCallback, useContext, useLayoutEffect, useRef, useState} from 'react';
import {useStageSize} from '@/vm/engine';
import {
    hideMonitor,
    moveMonitor,
    resizeMonitor,
    setListValue,
    MonitorMode,
    MonitorView,
    placeMonitors,
    setMonitorMode,
    setMonitorValue,
    setSliderRange,
    useMonitors
} from './monitors';
import {CATEGORY_COLOURS, monitorLabel, monitorValueText} from './monitorLabels';
import ContextMenu, {type ContextMenuItem, type ContextMenuState} from '@/ui/ContextMenu';
import './monitors.css';
import {t, tm} from '@/i18n';
import {toast} from '@/ui/toast';
import {useVirtualRows} from '@/ui/useVirtualRows';

/*
 * 只看不改（播放器）：监视器不能拖、没有右键菜单，列表不能改、不能拉大小。
 * 滑杆照样能拖 —— 原版的播放页也是这样，有的作品就靠它当输入。
 */
const ReadOnly = createContext(false);

/**
 * 列表监视器右、下边留给舞台边缘的空隙（舞台坐标）。
 *
 * 拉大到顶时调整手柄正好压在舞台的角上，那里被浮窗的缩放热区盖住一半，点不稳；
 * 留几个像素，手柄就始终完整露在舞台里。
 */
const LIST_EDGE_GAP = 6;

/**
 * The readouts that sit over the stage.
 *
 * They are drawn in stage coordinates -- 480 by 360 -- and the whole layer is
 * scaled to whatever size the stage is being shown at, so a monitor keeps its
 * place when the panel is resized and the project keeps the coordinates it was
 * saved with.
 */

const MENU_MODES: {mode: MonitorMode; label: string}[] = [
    {mode: 'default', label: tm('正常显示')},
    {mode: 'large', label: tm('大字显示')},
    {mode: 'slider', label: tm('滑杆')}
];

const modesFor = (opcode: string): MonitorMode[] => {
    if (opcode === 'data_listcontents') {
        return [];
    }
    // Only a variable can be written to, so only a variable gets a slider.
    return opcode === 'data_variable'
        ? ['default', 'large', 'slider']
        : ['default', 'large'];
};

/** 一行一项，用它分隔。 */
const NEWLINE = '\n';

/** 三种换行都认：Windows 的 \r\n、老 Mac 的 \r。 */
const CRLF = /\r\n?/g;

/**
 * 列表的导入导出，和原版一样是一行一项的纯文本。
 *
 * 纯文本而不是 JSON：这是用户拿去在别处编辑、或者从别处贴进来的东西，表格、
 * 记事本、任何编辑器都能开。原版就是这个格式，两边的文件可以互相用。
 *
 * 读进来时三种换行都认，并且去掉末尾那个空行 —— 文本文件习惯以换行收尾，
 * 不去掉的话每导入一次列表就多一个空项。
 */
const exportList = (name: string, rows: string[]): void => {
    const blob = new Blob([rows.join(NEWLINE)], {type: 'text/plain;charset=utf-8'});
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${name || 'list'}.txt`;
    link.click();
    // 立刻撤会让下载断掉，等一会儿再放。
    window.setTimeout(() => URL.revokeObjectURL(url), 10000);
};

const importList = (monitor: MonitorView): void => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.txt,text/plain';
    input.onchange = () => {
        const file = input.files?.[0];
        if (!file) {
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            const rows = String(reader.result ?? '').replace(CRLF, NEWLINE).split(NEWLINE);
            if (rows.length && rows[rows.length - 1] === '') {
                rows.pop();
            }
            setListValue(monitor, rows);
        };
        reader.onerror = () => toast.error(t('无法读取此文件'));
        reader.readAsText(file);
    };
    input.click();
};

interface MonitorProps {
    monitor: MonitorView;
    at: {x: number; y: number};
    scale: number;
    stage: {width: number; height: number};
    onMenu: (monitor: MonitorView, x: number, y: number) => void;
}

/**
 * 只在自己的读数、位置、缩放变了时重画。
 *
 * 整层每次 MONITORS_UPDATE 都重渲染（分数每帧在涨），`at`、`stage` 每次都是新对象；
 * 不比数值的话，一张列表会跟着别的读数每帧重画一遍。`monitor` 没变就是同一个对象
 * （monitors.ts 按记录缓存）。
 */
const sameMonitorProps = (a: MonitorProps, b: MonitorProps): boolean =>
    a.monitor === b.monitor && a.at.x === b.at.x && a.at.y === b.at.y && a.scale === b.scale &&
    a.stage.width === b.stage.width && a.stage.height === b.stage.height && a.onMenu === b.onMenu;

const Monitor = React.memo(function Monitor ({monitor, at, scale, stage, onMenu}: MonitorProps) {
    const {label, category, tag} = monitorLabel(monitor.opcode, monitor.params, monitor.spriteName);
    const colour = CATEGORY_COLOURS[category] ?? CATEGORY_COLOURS.extension;
    const readOnly = useContext(ReadOnly);
    const box = useRef<HTMLDivElement>(null);
    const [grabbed, setGrabbed] = useState(false);
    /**
     * 拖动期间由指针说了算的位置。
     *
     * 松手之后它还要再顶几帧：位置写回 VM 之后，要等运行时下一次 step 收尾才广播回来
     * （runtime._step 末尾比对 _monitorState 才发 MONITORS_UPDATE），中间那一两帧里
     * `at` 还是按下去之前的旧坐标 —— 让 React 照旧坐标画一次，就是松手时那一下回弹。
     *
     * `from` 记着按下那一刻的 `at`：等它变了，说明 VM 的回声（或者别处的一次移动）到了，
     * 位置就交还给 React。
     */
    const held = useRef<{x: number; y: number; from: {x: number; y: number}} | null>(null);
    /** 手还按着没有 —— 按着的时候外面来的位置一概不算数。 */
    const down = useRef(false);

    /*
     * 列表的读数一定是一个数组。
     *
     * 刚勾上的那一瞬间不是：运行时给新监视器记的初值是空字符串，要等它求过一次值才
     * 换成数组。停着的作品里勾一个列表就正好卡在这中间，ListMonitor 对着字符串调
     * rows.map，整块舞台面板跟着塌掉。
     */
    const value = monitor.mode === 'list'
        ? (Array.isArray(monitor.value) ? monitor.value : [])
        : (typeof monitor.value === 'number'
            ? String(Number(monitor.value.toFixed(6)))
            : monitorValueText(monitor.opcode, String(monitor.value ?? '')));

    /**
     * 直接改 DOM，不走 React。
     *
     * pointermove 在 React 里算「连续」优先级，setState 不会当场刷 DOM，而是排进调度器 ——
     * 实测每一次指针移动都要晚一帧才画出来，60 帧里每一帧都差这一拍，就是「不跟手」。
     * 位置只是一个 transform，不牵动布局，自己写最快也最准。
     */
    const paint = useCallback((x: number, y: number): void => {
        if (box.current) {
            box.current.style.transform = `translate(${x}px, ${y}px)`;
        }
    }, []);

    /*
     * 每次渲染之后、这一帧画出来之前，把指针那一份位置重新盖回去。
     *
     * 作品跑着的时候 MONITORS_UPDATE 每秒二十多次，整层监视器跟着重渲染，渲染出来的
     * transform 用的是 VM 里的旧坐标；不盖回去的话，拖动就会被这些广播一次次打断。
     */
    useLayoutEffect(() => {
        const h = held.current;
        if (!h) {
            return;
        }
        if (!down.current && (h.from.x !== at.x || h.from.y !== at.y)) {
            // 新位置到了，交还给 React —— 它这一帧画的就是这个位置。
            held.current = null;
            return;
        }
        paint(h.x, h.y);
    });

    const startDrag = (e: React.PointerEvent): void => {
        if (e.button !== 0) {
            return;
        }
        const el = box.current;
        if (!el) {
            return;
        }
        e.preventDefault();
        const rect = el.getBoundingClientRect();
        // 舞台坐标系里的大小：拖到边上要就地夹住，不能等松手再弹一下回来。
        const width = rect.width / scale;
        const height = rect.height / scale;
        const from = {x: at.x, y: at.y};
        const grab = {x: e.clientX, y: e.clientY};
        // 夹在舞台里：拖出去的监视器再也拖不回来。
        const place = (ev: {clientX: number; clientY: number}): {x: number; y: number} => ({
            x: Math.max(0, Math.min(stage.width - width, from.x + ((ev.clientX - grab.x) / scale))),
            y: Math.max(0, Math.min(stage.height - height, from.y + ((ev.clientY - grab.y) / scale)))
        });

        down.current = true;
        held.current = {...from, from};
        setGrabbed(true);
        // 抓住指针：拖到别的元素上、拖出窗口都还收得到，松手也一定收得到。
        el.setPointerCapture(e.pointerId);

        const move = (ev: PointerEvent): void => {
            const next = place(ev);
            held.current = {...next, from};
            paint(next.x, next.y);
        };
        const up = (ev: PointerEvent): void => {
            el.removeEventListener('pointermove', move);
            el.removeEventListener('pointerup', up);
            el.removeEventListener('pointercancel', up);
            down.current = false;
            setGrabbed(false);
            if (ev.type === 'pointercancel') {
                /*
                 * 被系统收走的一次按住（触屏上浏览器把这一划当成了滚动、来了系统手势）
                 * 不算数，放回原处。这种事件不带指针位置，clientX / clientY 是 0，
                 * 照它收尾的话显示器会一下跳到舞台左上角。
                 */
                held.current = null;
                paint(from.x, from.y);
                return;
            }
            // VM 存的是整数，这里就按整数收尾，回声回来时才对得上、held 才交得回去。
            // 取整之后再夹一次：显示器的宽高不是整数，四舍五入可能正好越出右、下边 1px。
            const loose = place(ev);
            const next = {
                x: Math.max(0, Math.min(Math.floor(stage.width - width), Math.round(loose.x))),
                y: Math.max(0, Math.min(Math.floor(stage.height - height), Math.round(loose.y)))
            };
            held.current = {...next, from};
            paint(next.x, next.y);
            if (next.x === from.x && next.y === from.y) {
                // 没挪动，也就不会有回声，别一直顶着。
                held.current = null;
                return;
            }
            // 整场拖动只往 VM 写这一次。
            moveMonitor(monitor.id, next.x, next.y);
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
    };

    return (
        <div
            ref={box}
            className={`monitor is-${monitor.mode}${grabbed ? ' is-dragging' : ''}`}
            style={{
                transform: `translate(${at.x}px, ${at.y}px)`,
                ...(monitor.mode === 'list'
                    ? {
                        // 已经超出舞台的（老作品、舞台后来改小了）也按舞台里放得下的画，
                        // 不然右下角的调整手柄在舞台外头够不着。
                        width: Math.max(80, Math.min(monitor.width || 104, stage.width - at.x - LIST_EDGE_GAP)),
                        height: Math.max(60, Math.min(monitor.height || 200, stage.height - at.y - LIST_EDGE_GAP))
                    }
                    : null)
            }}
            onPointerDown={readOnly ? undefined : startDrag}
            onContextMenu={e => {
                e.preventDefault();
                if (!readOnly) onMenu(monitor, e.clientX, e.clientY);
            }}
        >
            {monitor.mode === 'list' ? (
                <ListMonitor
                    monitor={monitor}
                    label={label}
                    tag={tag}
                    colour={colour}
                    rows={value as unknown[]}
                    scale={scale}
                    room={{width: stage.width - at.x - LIST_EDGE_GAP, height: stage.height - at.y - LIST_EDGE_GAP}}
                />
            ) : monitor.mode === 'large' ? (
                <div className="monitor-large" style={{background: colour}}>{value as string}</div>
            ) : (
                <div className="monitor-default">
                    <div className="monitor-row">
                        <span className="monitor-label">
                            {label}
                            {tag ? <span className="monitor-label-tag">{tag}</span> : null}
                        </span>
                        <span className="monitor-value" style={{background: colour}}>
                            {value as string}
                        </span>
                    </div>
                    {monitor.mode === 'slider' ? (
                        <input
                            className="monitor-slider"
                            type="range"
                            min={monitor.sliderMin}
                            max={monitor.sliderMax}
                            step={monitor.isDiscrete ? 1 : 0.01}
                            onPointerDown={e => e.stopPropagation()}
                            value={Number(monitor.value) || 0}
                            onChange={e => setMonitorValue(monitor, Number(e.target.value))}
                        />
                    ) : null}
                </div>
            )}
        </div>
    );
}, sameMonitorProps);

const MonitorLayer: React.FC<{scale: number; readOnly?: boolean}> = ({scale, readOnly = false}) => (
    <ReadOnly.Provider value={readOnly}>
        <MonitorLayerInner scale={scale} />
    </ReadOnly.Provider>
);

const MonitorLayerInner: React.FC<{scale: number}> = ({scale}) => {
    const monitors = useMonitors();
    const stage = useStageSize();
    const [menu, setMenu] = useState<ContextMenuState | null>(null);
    const [ranging, setRanging] = useState<MonitorView | null>(null);

    /*
     * 右键菜单用编辑器统一的那一套（ui/ContextMenu）。
     *
     * 在此之前这里自己画了一张小卡片：12px 的字、130px 宽、当前那一项直接染成强调色，
     * 跟角色、素材、场景上的右键菜单不是一个样子，深浅、圆角、悬停、键盘全不一样。
     *
     * 每一项都占着图标位（当前那一项是勾，别的是一个不断行的空格），标签才对得齐 ——
     * 只给选中项加图标的话，菜单会随着选的是哪一项左右跳。
     */
    const onMenu = useCallback((monitor: MonitorView, x: number, y: number) => {
        const allowed = modesFor(monitor.opcode);
        const items: ContextMenuItem[] = MENU_MODES
            .filter(m => allowed.includes(m.mode))
            .map(m => ({
                // 顶层的 MENU_MODES 只能 tm 标记，翻译落在这里（见 i18n/core）
                label: t(m.label),
                icon: monitor.mode === m.mode ? '✓' : '\u00a0',
                onClick: () => setMonitorMode(monitor.id, m.mode)
            }));
        if (monitor.opcode === 'data_variable') {
            items.push({
                label: t('改变滑杆范围'),
                icon: '\u00a0',
                border: true,
                onClick: () => setRanging(monitor)
            });
        }
        if (monitor.opcode === 'data_listcontents') {
            // 点了导出才转：几十万项的列表别在开菜单时就整张复制一遍
            const rows = (): string[] => (Array.isArray(monitor.value) ? monitor.value.map(String) : []);
            const name = monitorLabel(monitor.opcode, monitor.params, null).label;
            items.push({
                label: t('导入'),
                icon: '\u00a0',
                border: true,
                onClick: () => importList(monitor)
            });
            items.push({
                label: t('导出'),
                icon: '\u00a0',
                onClick: () => exportList(name, rows())
            });
        }
        items.push({
            label: t('隐藏'),
            icon: '\u00a0',
            border: true,
            onClick: () => hideMonitor(monitor.id)
        });
        setMenu({x, y, items});
    }, []);

    const visible = monitors.filter(m => m.visible);
    const places = placeMonitors(monitors);

    return (
        <>
            <div
                className="monitor-layer"
                style={{
                    width: stage.width,
                    height: stage.height,
                    transform: `scale(${scale})`
                }}
            >
                {visible.map(monitor => (
                    <Monitor
                        key={monitor.id}
                        monitor={monitor}
                        at={places.get(monitor.id) ?? {x: 5, y: 5}}
                        scale={scale}
                        stage={stage}
                        onMenu={onMenu}
                    />
                ))}
            </div>

            {menu ? <ContextMenu menu={menu} onClose={() => setMenu(null)} /> : null}

            {ranging ? (
                <SliderRange
                    monitor={ranging}
                    onClose={() => setRanging(null)}
                />
            ) : null}
        </>
    );
};

/**
 * 列表监视器一行的高度（舞台格）：量到之前先用它。真正的行高从画出来的那一行上量
 * （样式表的像素跟着界面缩放走），见 ui/useVirtualRows。
 */
const LIST_ROW_HEIGHT = 26;

/** 一项最多画这么多字：行宽不过舞台宽，后面的反正被省略号盖住，一兆的字符串别整段排版。 */
const LIST_TEXT_SHOWN = 1000;

/** 悬停提示最多这么长：系统的提示框装不下更多。 */
const LIST_TITLE_MAX = 5000;

/**
 * 画在行里的文字：截短，换行画成空格。
 *
 * 虚拟滚动要求每行一样高；原来带换行的项会把那一行撑成两行高。
 */
const oneLine = (text: string): string =>
    (text.length > LIST_TEXT_SHOWN ? text.slice(0, LIST_TEXT_SHOWN) : text).replace(/\r\n?|\n/g, ' ');

/**
 * 列表里一项的读数：一行，放不下的用省略号收尾，鼠标停上去看全文。
 *
 * 提示是停上去那一刻才决定给不给的：完整显示得下的项不弹提示，不然每一行都冒一个
 * 和自己一模一样的框。
 */
const ListValue: React.FC<{text: string; colour: string; onEdit?: (text: string) => void}> = ({text, colour, onEdit}) => (
    <span
        className="monitor-list-value"
        style={{background: colour}}
        onMouseEnter={e => {
            const el = e.currentTarget;
            const clipped = el.scrollWidth > el.clientWidth || text.length > LIST_TEXT_SHOWN || /[\r\n]/.test(text);
            el.title = clipped
                ? (text.length > LIST_TITLE_MAX ? `${text.slice(0, LIST_TITLE_MAX)}…` : text)
                : '';
        }}
        onClick={onEdit ? () => onEdit(text) : undefined}
    >{oneLine(text)}</span>
);

/**
 * A list, laid out as 2.0's list-monitor is: a header with the list's name,
 * the rows, and a footer with the length, a button that adds a row, and a
 * corner that resizes the whole thing.
 *
 * A row can be edited in place; Enter commits it and moves on, Escape puts it
 * back.  The list itself lives in the VM, so every change is written straight
 * back to the variable it came from.
 */
const ListMonitor: React.FC<{
    monitor: MonitorView;
    label: string;
    tag: string;
    colour: string;
    /** VM 里那张列表本身：只读，改动走 setListValue。 */
    rows: unknown[];
    scale: number;
    /** 从监视器左上角到舞台右、下边还剩多少（舞台坐标）：拉大不能越过它。 */
    room: {width: number; height: number};
}> = ({monitor, label, tag, colour, rows, scale, room}) => {
    const readOnly = useContext(ReadOnly);
    const [editing, setEditing] = useState<number | null>(null);
    const [draft, setDraft] = useState('');
    /*
     * 只画看得见的那几十行。几万项的列表全画成 DOM，光是每帧对一遍就把主线程吃满
     * （实测 1 万项 7 帧、3 万项 3 帧），作品跟着卡。
     */
    const virtual = useVirtualRows(rows.length, LIST_ROW_HEIGHT);
    /** 加了一项之后，等 VM 把新的一行送回来再滚过去。 */
    const revealing = useRef<number | null>(null);

    useLayoutEffect(() => {
        const index = revealing.current;
        if (index !== null && index < rows.length) {
            revealing.current = null;
            virtual.reveal(index);
        }
    });

    const commit = (index: number, text: string): void => {
        const next = [...rows];
        next[index] = text;
        setListValue(monitor, next);
        setEditing(null);
    };

    const remove = (index: number): void => {
        setListValue(monitor, rows.filter((_, i) => i !== index));
        setEditing(null);
    };

    const add = (): void => {
        setListValue(monitor, [...rows, '']);
        setEditing(rows.length);
        setDraft('');
        revealing.current = rows.length;
    };

    /*
     * 要画的行：看得见的那一段，加上正在改的那一行 —— 它滚出去了也得留着，
     * 卸掉输入框就丢了焦点、草稿也跟着没了。
     */
    const shown: number[] = [];
    for (let i = virtual.start; i < virtual.end; i++) {
        shown.push(i);
    }
    if (editing !== null && editing < rows.length && (editing < virtual.start || editing >= virtual.end)) {
        shown.push(editing);
    }
    const measured = shown.find(i => i !== editing);
    // 序号列按最大序号的位数定宽，所有行的值左边对齐（原来每行按自己的位数，9 和 10 错开）
    const noWidth = `${String(Math.max(1, rows.length)).length}ch`;

    const resize = (e: React.PointerEvent): void => {
        e.preventDefault();
        e.stopPropagation();
        const from = {x: e.clientX, y: e.clientY};
        const start = {
            width: monitor.width || 104,
            height: monitor.height || 200
        };
        const move = (ev: PointerEvent): void => resizeMonitor(
            monitor.id,
            Math.max(80, Math.min(room.width, start.width + ((ev.clientX - from.x) / scale))),
            Math.max(60, Math.min(room.height, start.height + ((ev.clientY - from.y) / scale)))
        );
        const up = (): void => {
            window.removeEventListener('pointermove', move);
            window.removeEventListener('pointerup', up);
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', up);
    };

    return (
        <div className="monitor-list">
            <div className="monitor-list-head">
                {label}
                {tag ? <span className="monitor-label-tag">{tag}</span> : null}
            </div>
            <div
                className="monitor-list-rows"
                ref={virtual.scroller}
                onScroll={virtual.onScroll}
                onPointerDown={e => e.stopPropagation()}
            >
                {rows.length ? (
                    <div className="monitor-list-space" style={{height: virtual.space}}>
                        {shown.map(i => (
                            <div
                                className="monitor-list-row"
                                key={i}
                                // 拿不在编辑的那一行量行高：输入框那一行可能高出一点
                                ref={i === measured ? virtual.measure : undefined}
                                style={{top: virtual.parked(i)}}
                            >
                                <span className="monitor-list-no" style={{width: noWidth}}>{i + 1}</span>
                                {editing === i ? (
                                    <span
                                        className="monitor-list-value is-editing"
                                        style={{background: colour}}
                                    >
                                        <input
                                            className="monitor-list-input"
                                            value={draft}
                                            autoFocus
                                            onChange={e => setDraft(e.target.value)}
                                            onBlur={() => commit(i, draft)}
                                            onKeyDown={e => {
                                                if (e.key === 'Enter') {
                                                    commit(i, draft);
                                                } else if (e.key === 'Escape') {
                                                    setEditing(null);
                                                } else if (e.key === 'Backspace' && draft === '') {
                                                    remove(i);
                                                }
                                            }}
                                        />
                                        {/*
                                          * 删掉这一行。
                                          *
                                          * onMouseDown 里 preventDefault：不然输入框先失焦、
                                          * onBlur 把草稿写回去、这一行的下标也就跟着变了，
                                          * 点下去删掉的是另一行。
                                          */}
                                        <button
                                            type="button"
                                            className="monitor-list-del"
                                            title={t('删除此项')}
                                            onMouseDown={e => e.preventDefault()}
                                            onClick={() => remove(i)}
                                        >×</button>
                                    </span>
                                ) : (
                                    <ListValue
                                        text={String(rows[i])}
                                        colour={colour}
                                        onEdit={readOnly ? undefined : text => {
                                            setEditing(i);
                                            setDraft(text);
                                        }}
                                    />
                                )}
                            </div>
                        ))}
                    </div>
                ) : (
                    <div className="monitor-list-empty">{t('（空）')}</div>
                )}
            </div>
            <div className="monitor-list-foot">
                {readOnly ? <span /> : (
                    <button
                        type="button"
                        className="monitor-list-add"
                        title={t('添加一项')}
                        onPointerDown={e => e.stopPropagation()}
                        onClick={add}
                    >+</button>
                )}
                <span>{t('长度 {length}', {length: rows.length})}</span>
                <button
                    type="button"
                    className="monitor-list-resize"
                    title={t('调整大小')}
                    disabled={readOnly}
                    style={readOnly ? {visibility: 'hidden'} : undefined}
                    onPointerDown={readOnly ? undefined : resize}
                >
                    {/* 三道斜杠的把手，和原版一样；字形 ⟋ 各个系统画出来差得远 */}
                    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                        <path
                            d="M11 1 1 11M11 5 5 11M11 9 9 11"
                            stroke="currentColor"
                            strokeWidth="1.4"
                            strokeLinecap="round"
                            fill="none"
                        />
                    </svg>
                </button>
            </div>
        </div>
    );
};

/** The two numbers a slider is allowed to move between. */
const SliderRange: React.FC<{monitor: MonitorView; onClose: () => void}> = ({monitor, onClose}) => {
    // 浮点滑块的整数端点写成 0.0：不然原样点确定又会按「没有小数点」变回整数滑块。
    const shown = (n: number): string => (!monitor.isDiscrete && Number.isInteger(n) ? n.toFixed(1) : String(n));
    const [min, setMin] = useState(shown(monitor.sliderMin));
    const [max, setMax] = useState(shown(monitor.sliderMax));
    /** 填得不对时说一句；填对了这里是空的，界面上什么都不多。 */
    const [bad, setBad] = useState('');

    /*
     * 填得不对就留在这儿，把话说出来。
     *
     * 从前不合法也照样 onClose()：改动被默默丢掉，而对话框关了 —— 用户看到的是
     * 「点了确定什么也没发生」，只能猜是不是卡了。
     */
    const confirm = (): void => {
        const lo = Number(min);
        const hi = Number(max);
        if (!min.trim() || !max.trim() || !Number.isFinite(lo) || !Number.isFinite(hi)) {
            setBad(t('请输入数字'));
            return;
        }
        if (lo >= hi) {
            setBad(t('最小值必须小于最大值'));
            return;
        }
        // 带小数点的写法（0.0 / 1.0）算浮点意图，跟 Scratch 原版一致。
        setSliderRange(monitor.id, lo, hi, !/\./.test(min) && !/\./.test(max));
        onClose();
    };

    /** 一改就把话收回去：错误提示不该在用户正在改的时候还杵着。 */
    const edit = (set: (v: string) => void) => (v: string): void => {
        setBad('');
        set(v);
    };

    return (
        <div className="monitor-range-backdrop" onMouseDown={onClose}>
            <div
                className="monitor-range"
                onMouseDown={e => e.stopPropagation()}
                onKeyDown={e => {
                    if (e.key === 'Enter') {
                        confirm();
                    } else if (e.key === 'Escape') {
                        onClose();
                    }
                }}
            >
                <div className="monitor-range-head">{t('滑杆范围')}</div>
                <label>
                    {t('最小值')}
                    <input
                        value={min}
                        className={bad ? 'is-bad' : ''}
                        autoFocus
                        onChange={e => edit(setMin)(e.target.value)}
                    />
                </label>
                <label>
                    {t('最大值')}
                    <input
                        value={max}
                        className={bad ? 'is-bad' : ''}
                        onChange={e => edit(setMax)(e.target.value)}
                    />
                </label>
                {bad ? <div className="monitor-range-bad" role="alert">{bad}</div> : null}
                <div className="monitor-range-foot">
                    <button type="button" className="is-ghost" onClick={onClose}>{t('取消')}</button>
                    <button
                        type="button"
                        className="is-primary"
                        onClick={confirm}
                    >{t('确定')}</button>
                </div>
            </div>
        </div>
    );
};

export default MonitorLayer;
