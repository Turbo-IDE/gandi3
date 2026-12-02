import React, {useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react';
import {engine} from '@/vm/engine';
import {useTargetMotion, type TargetSummary} from '@/vm/useTargets';
import {isModuleName, moduleName, renameSprite} from '@/vm/sprites';
import DirectionDial, {wrapDirection} from './DirectionDial';
import {eyeHide, eyeShow} from '@/ui/eyeIcons';
import {Slot} from '@/engine/Slot';
import {SceneSections} from '@/engine/Section';
import {t} from '@/i18n';
// 这一栏的样式在角色栏的样式表里；新版角色栏（panels/sprites2）也用这一栏，所以由它自己带上。
import './sprites.css';

import {displayName as shownName} from '@/vm/displayName';
/**
 * What is selected, and its numbers.
 *
 * At the foot of the pane rather than the head: the list is the thing being
 * used, and the fields are for the one sprite being looked at.  They are the
 * fields Scratch has -- name, position, size, direction, shown or hidden.
 *
 * 三件事决定了这一栏的写法：
 *
 * 1. **数字要能拖**。设计工具里数字都是拖出来的，打字是备用。拖的时候一律绕开
 *    React 直接改 DOM —— 和监视器拖动同一个理由（pointermove 里 setState 要等
 *    调度器，实测晚一帧，就是「不跟手」）。
 * 2. **VM 才是唯一真相**。方向会绕圈、大小会被舞台夹住、坐标会被围栏拦下，所以
 *    这里从不自己算「改完应该是多少」，一律写进 VM、等回声、照回声显示。
 * 3. **栏会很窄**。角色面板能拖到一百多像素宽，四个数字横着排一定溢出（改之前
 *    「方向」整个被挤到面板外面，点都点不到）。所以数字区是自适应网格。
 */

/** 键盘微调：上下箭头 ±1，按住 Shift ±10。 */
const KEY_STEP = 1;
const KEY_STEP_BIG = 10;

/** 拖动灵敏度：一像素一个单位；按住 Shift 变成五像素一个单位（细调）。 */
const DRAG_PER_PX = 1;
const DRAG_FINE = 0.2;

/** 手抖不算拖动 —— 没超过这几像素就当成一次点击。 */
const DRAG_SLOP = 3;

/** 非法输入之后那一下红边留多久。 */
const BAD_MS = 600;

let measureCtx: CanvasRenderingContext2D | null = null;

/**
 * 屏幕上横坐标 x 落在输入框文字的第几个字符之间。
 *
 * 按下时为了能拖动把默认行为拦掉了，浏览器不会替我们放光标，只能自己量：
 * 按框的字体量每个前缀的宽度，再照 text-align 和横向滚动算出文字起点。
 */
const caretAt = (el: HTMLInputElement, x: number): number => {
    const s = getComputedStyle(el);
    measureCtx ??= document.createElement('canvas').getContext('2d');
    if (!measureCtx) {
        return el.value.length;
    }
    measureCtx.font = s.font;
    const r = el.getBoundingClientRect();
    const left = r.left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft);
    const box = el.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight);
    const text = el.value;
    const full = measureCtx.measureText(text).width;
    let start = left - el.scrollLeft;
    if (full < box) {
        if (s.textAlign === 'center') {
            start = left + ((box - full) / 2);
        } else if (s.textAlign === 'right' || s.textAlign === 'end') {
            start = left + box - full;
        }
    }
    let best = 0;
    let bestGap = Infinity;
    for (let i = 0; i <= text.length; i++) {
        const gap = Math.abs(start + measureCtx.measureText(text.slice(0, i)).width - x);
        if (gap < bestGap) {
            bestGap = gap;
            best = i;
        }
    }
    return best;
};

interface NumberFieldProps {
    label: React.ReactNode;
    /** 无障碍和 title 上的说法，label 可能只是一个图标。 */
    name: string;
    value: number;
    /** 写进 VM。拖动过程中每一步都会调，所以要足够便宜。 */
    onChange: (value: number) => void;
    /** 方向那一格的标签是转盘按钮，点一下（没拖动）就开转盘。 */
    onLabelClick?: (rect: DOMRect) => void;
    /** 值怎么绕回来（只有方向有）。不给就按原样写。 */
    wrap?: (value: number) => number;
    /** 字段容器 ref（方向格传给转盘，避免点在输入框里时误关转盘）。 */
    fieldRef?: React.MutableRefObject<HTMLDivElement | null>;
    /** 外部控件（方向转盘）改值时同步框内文本，避免焦点还在框里时失焦写回旧值。 */
    syncRef?: React.MutableRefObject<((value: number) => void) | null>;
}

/**
 * 一个数字格：能打字、能上下箭头、能按住左右拖。
 *
 * @param props 见 {@link NumberFieldProps}
 * @returns 这一格
 */
const NumberField: React.FC<NumberFieldProps> = ({
    label, name, value, onChange, onLabelClick, wrap, fieldRef, syncRef
}) => {
    const field = useRef<HTMLDivElement | null>(null);
    const input = useRef<HTMLInputElement>(null);
    /** 手上那个值；null 表示没在拖，画面听 VM 的。 */
    const held = useRef<number | null>(null);
    /**
     * 刚按了 Esc，这一次失焦别提交。
     *
     * Esc 的收尾动作是 blur，而 blur 的处理函数里那个 text 还是这一帧的旧值
     * （setText 要等下一次渲染）—— 不挡一下的话，「打了一半按 Esc」照样把打了
     * 一半的那个数提交上去，等于 Esc 不管用。
     */
    const cancelling = useRef(false);
    const [text, setText] = useState(String(Math.round(value)));
    const [editing, setEditing] = useState(false);
    const [dragging, setDragging] = useState(false);
    /**
     * 非法输入的红边。
     *
     * 记的是「第几次」而不是「是不是」：连着输两次坏值时，布尔量第二次不换值，
     * 于是既不重画也不重新计时，第一次的定时器一到就把红边收走了 —— 第二次看上去
     * 像被默默吃掉。
     */
    const [bad, setBad] = useState(0);

    // 没人在改它的时候，框里就是 VM 里的数。
    useEffect(() => {
        if (!editing && held.current === null) {
            setText(String(Math.round(value)));
        }
    }, [value, editing]);

    useEffect(() => {
        if (!syncRef) {
            return undefined;
        }
        syncRef.current = (next: number) => {
            const str = String(Math.round(next));
            setText(str);
            if (input.current) {
                input.current.value = str;
            }
        };
        return () => {
            syncRef.current = null;
        };
    }, [syncRef]);

    useEffect(() => {
        if (bad === 0) {
            return undefined;
        }
        const timer = window.setTimeout(() => setBad(0), BAD_MS);
        return () => window.clearTimeout(timer);
    }, [bad]);

    /*
     * 拖动中，每次重渲染都把手上那个数盖回框里。
     *
     * 受控 input 的 value 由 React 管，VM 回声一来它就会把框里的字换成回声里的
     * 那个数；拖动途中不盖回去，数字就会一跳一跳。
     */
    useLayoutEffect(() => {
        if (held.current !== null && input.current) {
            input.current.value = String(held.current);
        }
    });

    const push = useCallback((next: number): void => {
        onChange(wrap ? wrap(next) : next);
    }, [onChange, wrap]);

    /**
     * 提交框里的字。
     *
     * 空字符串、空格、`abc` 全部算非法 —— 这一条是改之前最坑的地方：`Number('')`
     * 和 `Number('  ')` 都是 0，于是「把大小清空再回车」会悄悄把大小写成 0（再被
     * VM 夹成 4），用户只看到角色突然没了。
     *
     * @returns 认不认这次输入
     */
    const commit = (): boolean => {
        const raw = text.trim();
        const next = Number(raw);
        if (raw === '' || !Number.isFinite(next)) {
            setText(String(Math.round(value)));
            setBad(n => n + 1);
            return false;
        }
        push(next);
        return true;
    };

    const nudge = (delta: number): void => {
        // 从 VM 那个数起步，不从框里的字 —— 框里可能是一串还没提交的乱码。
        const base = Number(text.trim());
        push((Number.isFinite(base) && text.trim() !== '' ? base : value) + delta);
        setEditing(false);
    };

    /**
     * 按住左右拖着改值。
     *
     * @param e 起手的那一下
     * @param onTap 没拖动（挪动没过 {@link DRAG_SLOP}）时做什么
     */
    const startDrag = (e: React.PointerEvent, onTap: () => void): void => {
        if (e.button !== 0) {
            return;
        }
        const el = e.currentTarget as HTMLElement;
        e.preventDefault();
        const from = value;
        const grabX = e.clientX;
        let moved = false;
        let last = from;
        const at = (ev: PointerEvent): number => {
            const per = DRAG_PER_PX * (ev.shiftKey ? DRAG_FINE : 1);
            const raw = Math.round(from + ((ev.clientX - grabX) * per));
            // 先绕圈再显示：不绕的话方向拖过 180° 时框里会一路数到 361，而 VM
            // 里存的已经是 1 了，松手才「跳」回来。
            return wrap ? wrap(raw) : raw;
        };

        el.setPointerCapture(e.pointerId);
        // 光标钉成左右箭头：拖出这一格之后别变回箭头。
        const wasCursor = document.body.style.cursor;
        const finish = (): void => {
            el.removeEventListener('pointermove', move);
            el.removeEventListener('pointerup', up);
            el.removeEventListener('pointercancel', up);
            window.removeEventListener('keydown', onKey, true);
            document.body.style.cursor = wasCursor;
            setDragging(false);
            held.current = null;
            if (moved) {
                // 交还给 React 的时候框里就是手上这个数；等 VM 回声的话，中间
                // 那一帧会闪回拖动之前的旧值。
                setText(String(wrap ? wrap(last) : last));
            }
        };
        const move = (ev: PointerEvent): void => {
            if (!moved) {
                if (Math.abs(ev.clientX - grabX) < DRAG_SLOP) {
                    return;
                }
                moved = true;
                setDragging(true);
                setEditing(false);
                document.body.style.cursor = 'ew-resize';
            }
            const next = at(ev);
            last = next;
            held.current = next;
            if (input.current) {
                input.current.value = String(next);
            }
            // 边拖边写，舞台上才是所见即所得。
            push(next);
        };
        const up = (): void => {
            finish();
            if (!moved) {
                onTap();
            }
        };
        // 拖到一半反悔：回到起手那个值。
        const onKey = (ev: KeyboardEvent): void => {
            if (ev.key !== 'Escape') {
                return;
            }
            ev.stopPropagation();
            const wasMoved = moved;
            finish();
            if (wasMoved) {
                push(from);
                setText(String(Math.round(from)));
            }
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
        window.addEventListener('keydown', onKey, true);
    };

    const openDialAndSelect = (fallbackEl: HTMLElement): void => {
        if (!onLabelClick) {
            return;
        }
        const anchor = field.current ?? fallbackEl;
        onLabelClick(anchor.getBoundingClientRect());
        const el = input.current;
        if (el) {
            el.focus();
            el.select();
        }
    };

    const setFieldNode = (node: HTMLDivElement | null): void => {
        field.current = node;
        if (fieldRef) {
            fieldRef.current = node;
        }
    };

    return (
        <div ref={setFieldNode} className={`sx-field sx-num${dragging ? ' is-dragging' : ''}${bad > 0 ? ' is-bad' : ''}`}>
            <span
                className={`sx-num-grip${onLabelClick ? ' is-button' : ''}`}
                role={onLabelClick ? 'button' : undefined}
                tabIndex={onLabelClick ? 0 : undefined}
                title={onLabelClick ? t('{name}（点击打开转盘，或左右拖动调整数值）', {name}) : t('{name}（左右拖动调整数值）', {name})}
                aria-label={name}
                onPointerDown={e => {
                    // currentTarget 在事件派发完就被 React 抹掉了，而 onTap 要
                    // 等到松手才跑，所以这里当场把元素记下来。
                    const grip = e.currentTarget as HTMLElement;
                    startDrag(e, () => {
                        if (onLabelClick) {
                            openDialAndSelect(grip);
                        } else {
                            input.current?.select();
                        }
                    });
                }}
                onKeyDown={e => {
                    if (onLabelClick && (e.key === 'Enter' || e.key === ' ')) {
                        e.preventDefault();
                        openDialAndSelect(e.currentTarget as HTMLElement);
                    }
                }}
            >{label}</span>
            <input
                ref={input}
                value={text}
                inputMode="numeric"
                aria-label={name}
                /*
                 * 没在打字的时候，按住框也能左右拖着改值；点一下（没拖）才进入打字。
                 *
                 * 这里不接管的话，浏览器把「按住往旁边拉」当成选文字，数没动、字倒被选中一片。
                 * 已经在打字（有焦点）时一切照输入框的规矩：拖是选字、点是放光标。
                 * 悬停是竖线光标（样子在 sprites.css），拖起来才换成左右箭头。
                 */
                onPointerDown={e => {
                    if (document.activeElement === e.currentTarget) {
                        return;
                    }
                    const x = e.clientX;
                    startDrag(e, () => {
                        const el = input.current;
                        if (!el) {
                            return;
                        }
                        el.focus();
                        if (onLabelClick) {
                            el.select();
                        } else {
                            const at = caretAt(el, x);
                            el.setSelectionRange(at, at);
                        }
                    });
                }}
                onFocus={e => {
                    setEditing(true);
                    // 和原版 Scratch 一样：光标进了方向框就开转盘。
                    onLabelClick?.((field.current ?? e.currentTarget).getBoundingClientRect());
                }}
                onChange={e => setText(e.target.value)}
                onBlur={() => {
                    setEditing(false);
                    if (cancelling.current) {
                        cancelling.current = false;
                        return;
                    }
                    if (held.current === null) {
                        commit();
                    }
                }}
                onKeyDown={e => {
                    if (e.key === 'Enter') {
                        if (commit()) {
                            (e.target as HTMLInputElement).select();
                        }
                        setEditing(false);
                    } else if (e.key === 'Escape') {
                        e.stopPropagation();
                        cancelling.current = true;
                        setText(String(Math.round(value)));
                        setEditing(false);
                        (e.target as HTMLInputElement).blur();
                    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
                        e.preventDefault();
                        const step = e.shiftKey ? KEY_STEP_BIG : KEY_STEP;
                        nudge(e.key === 'ArrowUp' ? step : -step);
                    }
                }}
            />
        </div>
    );
};

const Inspector: React.FC<{target: TargetSummary | undefined}> = ({target}) => {
    const [name, setName] = useState('');
    const [editingName, setEditingName] = useState(false);
    /** 和数字格同一回事：Esc 之后那一次失焦别把打了一半的名字改上去。 */
    const cancellingName = useRef(false);
    /** 转盘开在哪 —— 记的是「方向」那一格的位置。 */
    const [dial, setDial] = useState<DOMRect | null>(null);
    const directionFieldRef = useRef<HTMLDivElement | null>(null);
    const syncDirectionRef = useRef<((value: number) => void) | null>(null);
    /*
     * 坐标单独订阅，不走角色表。
     *
     * 这四个数一秒要变二十多次；混在角色表里的时候，每变一次整个编辑器都跟着
     * 重画一遍（见 vm/useTargets）。拎到这儿之后，动的只有底下这一栏。
     */
    const motion = useTargetMotion(target ? target.id : null);

    const id = target ? target.id : null;
    // 换角色的时候转盘要关掉，不然它还对着上一个角色转。
    useEffect(() => setDial(null), [id]);

    const shown = target ?
        (isModuleName(target.name) ? moduleName(target.name) : shownName(target.name, true)) :
        '';

    useEffect(() => {
        if (!editingName) {
            setName(shown);
        }
    }, [shown, editingName]);

    const post = useCallback((info: Record<string, unknown>): void => {
        // Named as the second argument.  The VM reads it there and nowhere
        // else, so a targetId folded into the info was silently ignored and
        // the edit landed on whichever sprite happened to be selected.
        if (id) {
            engine.vm.postSpriteInfo(info, id);
        }
    }, [id]);

    const setX = useCallback((x: number) => post({x}), [post]);
    const setY = useCallback((y: number) => post({y}), [post]);
    const setSize = useCallback((size: number) => post({size}), [post]);
    const setDirection = useCallback((direction: number) => post({direction}), [post]);
    const setDirectionFromDial = useCallback((direction: number) => {
        post({direction});
        syncDirectionRef.current?.(direction);
    }, [post]);
    const setStyle = useCallback((rotationStyle: string) => post({rotationStyle}), [post]);
    const closeDial = useCallback(() => setDial(null), []);

    if (!target) {
        return <div className="sx-inspector"><span className="sx-field">{t('没有选中角色')}</span></div>;
    }

    if (isModuleName(target.name)) {
        // A module is code and nothing else: it has no position, no size, and
        // nothing to show or hide.
        return (
            <div className="sx-inspector">
                <span className="sx-field">{t('模块')}</span>
                <span className="sx-field">{shown}</span>
            </div>
        );
    }

    if (target.isStage) {
        return (
            <div className="sx-inspector">
                <span className="sx-field">{t('舞台')}</span>
                <span className="sx-field">{t('{costumeCount} 个背景', {costumeCount: target.costumeCount})}</span>
                <span className="sx-field">{t('{soundCount} 个声音', {soundCount: target.soundCount})}</span>
                <SceneSections />
            </div>
        );
    }

    return (
        <div className="sx-inspector">
            <div className="sx-line">
              <Slot name="sprite.inspector.name" subject={{spriteId: target.id}} parts={[{id: 'name', node: (
                <label className="sx-field is-name">
                    {t('角色')}
                    <input
                        value={name}
                        onFocus={e => {
                            setEditingName(true);
                            e.currentTarget.select();
                        }}
                        onChange={e => setName(e.target.value)}
                        onBlur={() => {
                            setEditingName(false);
                            if (cancellingName.current) {
                                cancellingName.current = false;
                                setName(shown);
                                return;
                            }
                            const next = name.trim();
                            if (next && next !== shown) {
                                // Renaming keeps the sprite in whatever folder it is in:
                                // the folder is the sprite's own field, not part of its name.
                                renameSprite(target.id, next);
                            } else if (!next) {
                                // 名字不能是空的：改之前清空再失焦是「什么都没发生」，
                                // 框里却留着空白，看上去像角色没名字了。
                                setName(shown);
                            }
                        }}
                        onKeyDown={e => {
                            if (e.key === 'Enter') {
                                (e.target as HTMLInputElement).blur();
                            } else if (e.key === 'Escape') {
                                e.stopPropagation();
                                cancellingName.current = true;
                                setEditingName(false);
                                setName(shown);
                                (e.target as HTMLInputElement).blur();
                            }
                        }}
                    />
                </label>
              )}, {id: 'visible', node: (
                <div className="sx-toggle">
                    <button
                        type="button"
                        className={target.visible ? 'is-on' : ''}
                        title={t('显示')}
                        aria-pressed={target.visible}
                        onClick={() => post({visible: true})}
                    >
                        {eyeShow}
                    </button>
                    <button
                        type="button"
                        className={target.visible ? '' : 'is-on'}
                        title={t('隐藏')}
                        aria-pressed={!target.visible}
                        onClick={() => post({visible: false})}
                    >
                        {eyeHide}
                    </button>
                </div>
              )}]} />
            </div>
            <div className="sx-nums">
              {/* 四个格子各是一个部件：扩展能在哪一格前后加一格、或者把哪一格换掉，见 engine/Slot */}
              <Slot name="sprite.inspector.fields" subject={{spriteId: target.id}} parts={[
                  {id: 'x', node: <NumberField label="x" name={t('x 坐标')} value={motion.x} onChange={setX} />},
                  {id: 'y', node: <NumberField label="y" name={t('y 坐标')} value={motion.y} onChange={setY} />},
                  {id: 'size', node: <NumberField label={t('大小')} name={t('大小')} value={motion.size} onChange={setSize} />},
                  {id: 'direction', node: (
                      <NumberField
                          label={t('方向')}
                          name={t('方向')}
                          value={motion.direction}
                          onChange={setDirection}
                          onLabelClick={setDial}
                          wrap={wrapDirection}
                          fieldRef={directionFieldRef}
                          syncRef={syncDirectionRef}
                      />
                  )}
              ]} />
            </div>
            {dial ? (
                <DirectionDial
                    anchor={dial}
                    anchorEl={directionFieldRef.current}
                    direction={motion.direction}
                    rotationStyle={motion.rotationStyle}
                    onChange={setDirectionFromDial}
                    onStyle={setStyle}
                    onClose={closeDial}
                />
            ) : null}
            {/*
              * 引擎扩展挂在物体上的那几节（碰撞体、发射器、物理……）不在这里摆：角色栏里只能看个数、
              * 点「去装配」，真要改都在装配编辑器里，同一套分节那边全有。
              */}
        </div>
    );
};

export default Inspector;
