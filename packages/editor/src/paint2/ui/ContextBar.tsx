import React, {createContext, useContext, useMemo, useState} from 'react';
import {createPortal} from 'react-dom';
import type {Editor} from './useEditor';
import NodeTools from './NodeTools';

/**
 * 主工具条底下的那一张「上下文条」。
 *
 * 节点、对称、变形、形状生成器、路径测量，原来各自摆一块浮层：有的在工具条里、
 * 有的压在画布底部、有的悬在半空，同一时刻能有四五块东西叠在画布上，各讲各的话。
 * 这些都是「手上这个（些）图形能再做什么」，该是同一个地方、同一种长相。
 *
 * 条里有三个插槽，各面板自己用 portal 把控件放进来 —— 面板的状态和画布上的覆盖层
 * 照旧留在面板里，只是控件不再自己找位置：
 *
 * - ops：平时能做的操作（对称、变形、形状生成器）；
 * - inspect：只读的检查（路径测量开关）；
 * - mode：某个模式进行中的控件（取消 / 应用）。模式开着时条里只剩它，别的都收起，
 *   免得一边在变换一边还能点形状生成器。
 */
type Slots = {
    ops: HTMLElement | null;
    inspect: HTMLElement | null;
    mode: HTMLElement | null;
};
type Setters = {[K in keyof Slots]: (el: HTMLElement | null) => void};

const SlotContext = createContext<{slots: Slots; set: Setters}>({
    slots: {ops: null, inspect: null, mode: null},
    set: {ops: () => undefined, inspect: () => undefined, mode: () => undefined}
});

export const ContextSlots: React.FC<{children: React.ReactNode}> = ({children}) => {
    const [ops, setOps] = useState<HTMLElement | null>(null);
    const [inspect, setInspect] = useState<HTMLElement | null>(null);
    const [mode, setMode] = useState<HTMLElement | null>(null);
    const value = useMemo(() => ({
        slots: {ops, inspect, mode},
        set: {ops: setOps, inspect: setInspect, mode: setMode}
    }), [ops, inspect, mode]);
    return <SlotContext.Provider value={value}>{children}</SlotContext.Provider>;
};

/** 把控件放进上下文条的某个插槽；条没出现（比如换了工具）就什么都不画。 */
export const InSlot: React.FC<{slot: keyof Slots; children: React.ReactNode}> = ({slot, children}) => {
    const el = useContext(SlotContext).slots[slot];
    return el ? createPortal(children, el) : null;
};

const ContextBar: React.FC<{editor: Editor}> = ({editor}) => {
    const {set} = useContext(SlotContext);
    const node = editor.tool === 'node';
    // 选择工具下没有选中任何东西就没有可做的事，不为一个测量开关常驻一张卡片。
    const select = editor.tool === 'select' && editor.selection.length > 0;
    if (!node && !select) {
        return null;
    }
    return (
        <div className="p2-nodebar p2-ctx">
            {node ? <NodeTools editor={editor} /> : null}
            {select ? <div className="p2-ctx-group" ref={set.ops} /> : null}
            <div className="p2-ctx-group" ref={set.inspect} />
            <div className="p2-ctx-mode" ref={set.mode} />
        </div>
    );
};

export default ContextBar;
