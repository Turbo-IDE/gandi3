/**
 * 「输入」面板里的触屏控件：一块按舞台比例画的预览，控件直接拖着摆；右边改名字、类型、大小、浮动。
 *
 * 位置存成「贴着哪个角 + 离那个角多远」（TouchControls.tsx 的 centerOf 按同一规则摆）：拖完按控件中心落在
 * 舞台哪个象限选角，舞台尺寸变了控件仍贴着原来那个角。
 *
 * 按钮的绑定在动作里做（触屏那一行选控件）。摇杆绑四个方向动作：右边「方向」一节每个方向选一个动作
 * （新建的摇杆默认绑上、下、左、右），存成 `touch:<摇杆 id>.up` 这样的绑定，和动作那边看到的是同一份。
 */
import React, {useRef, useState} from 'react';
import {t} from '@/i18n';
import {engine} from '@/vm/engine';
import {Select, Toggle} from '@/ui/SettingsControls';
import {NumberBox} from './controls';
import {newId, writeConfig, type Config} from './model';
import {DIR_LABEL, DIRS} from './dirs';
import {IconPlus, TouchIcon} from './icons';
import './input-touch.css';

interface Placed {
    id: string;
    kind: 'button' | 'stick';
    label?: string;
    anchor?: string;
    x?: number;
    y?: number;
    size?: number;
    floating?: boolean;
}

const stageSize = (): {w: number; h: number} => {
    const rt = engine.vm.runtime as unknown as {stageWidth?: number; stageHeight?: number};
    return {w: rt.stageWidth || 480, h: rt.stageHeight || 360};
};

/** 控件中心在舞台上的像素位置（左上角为原点）。 */
const centerPx = (c: Placed, w: number, h: number): {x: number; y: number} => {
    const a = c.anchor || 'bl';
    return {x: a.includes('r') ? w + (Number(c.x) || 0) : Number(c.x) || 0, y: a.includes('t') ? Number(c.y) || 0 : h + (Number(c.y) || 0)};
};

/** 按中心落在哪个象限选角，换算成离那个角的偏移。 */
const placeAt = (px: number, py: number, w: number, h: number): {anchor: string; x: number; y: number} => {
    const right = px > w / 2;
    const top = py < h / 2;
    return {
        anchor: `${top ? 't' : 'b'}${right ? 'r' : 'l'}`,
        x: Math.round(right ? px - w : px),
        y: Math.round(top ? py : py - h)
    };
};

const TouchView: React.FC<{config: Config; selected: string | null; onSelect: (id: string | null) => void}> = ({config, selected, onSelect}) => {
    const box = useRef<HTMLDivElement>(null);
    const [drag, setDrag] = useState<{id: string; x: number; y: number} | null>(null);
    const {w, h} = stageSize();
    const controls = config.touch as Placed[];
    const current = controls.find(c => c.id === selected) ?? null;

    const update = (id: string, fn: (c: Placed) => void): void => writeConfig(c => {
        const item = (c.touch as Placed[]).find(x => x.id === id);
        if (item) fn(item);
    });
    const add = (kind: 'button' | 'stick'): void => {
        const id = newId('t', controls.map(c => c.id));
        writeConfig(c => {
            c.touch.push({id, kind, label: kind === 'button' ? t('按钮') : '', anchor: kind === 'button' ? 'br' : 'bl',
                x: kind === 'button' ? -80 : 110, y: kind === 'button' ? -170 : -110, size: kind === 'button' ? 64 : 140,
                floating: kind === 'stick'} as Placed);
            // 新摇杆默认推哪边就是哪个方向动作（作品里还有这几个动作的话）
            if (kind === 'stick') {
                const group = c.groups[0]?.id ?? 'main';
                for (const d of DIRS) {
                    if (c.actions.some(a => a.id === d)) c.binds.push({action: d, group, input: `touch:${id}.${d}`});
                }
            }
        });
        onSelect(id);
    };
    /** 摇杆的一个方向绑的动作（'' 是没绑）。 */
    const dirAction = (id: string, d: string): string => config.binds.find(b => b.input === `touch:${id}.${d}`)?.action ?? '';
    const setDir = (id: string, d: string, actionId: string): void => writeConfig(c => {
        const source = `touch:${id}.${d}`;
        const at = c.binds.findIndex(b => b.input === source);
        const group = at >= 0 ? c.binds[at].group : (c.groups[0]?.id ?? 'main');
        c.binds = c.binds.filter(b => b.input !== source);
        if (actionId) c.binds.splice(at >= 0 ? at : c.binds.length, 0, {action: actionId, group, input: source});
    });
    const remove = (id: string): void => {
        writeConfig(c => {
            c.touch = c.touch.filter(x => x.id !== id);
            // 绑着它的那几条（摇杆的四个方向也是）一起拿掉，不然留着指向不存在的控件
            c.binds = c.binds.filter(b => b.input !== `touch:${id}` && !b.input.startsWith(`touch:${id}.`));
        });
        onSelect(null);
    };
    const toStage = (e: React.PointerEvent): {x: number; y: number} => {
        const r = box.current!.getBoundingClientRect();
        return {
            x: Math.max(0, Math.min(w, (e.clientX - r.left) / r.width * w)),
            y: Math.max(0, Math.min(h, (e.clientY - r.top) / r.height * h))
        };
    };
    const uses = (id: string): number => config.binds.filter(b => b.input === `touch:${id}` || b.input.startsWith(`touch:${id}.`)).length;

    return (
        <>
            <header className="gip-head">
                <span className="gip-head-icon"><TouchIcon /></span>
                <h3 className="gip-title">{t('触屏控件')}</h3>
                <span className="gip-gap" />
                <button type="button" className="gip-btn is-quiet" onClick={() => add('button')}><IconPlus />{t('按钮')}</button>
                <button type="button" className="gip-btn is-quiet" onClick={() => add('stick')}><IconPlus />{t('摇杆')}</button>
            </header>
            <div className="gip-body">
                <section className="gip-sec">
                <h4 className="gip-sec-title">{t('布局')}<small>{`${w} × ${h}`}</small></h4>
                <div
                    ref={box}
                    className="gip-touch-stage"
                    style={{aspectRatio: `${w} / ${h}`}}
                    onPointerDown={e => {
                        if (e.target === e.currentTarget) onSelect(null);
                    }}
                >
                    {controls.map(c => {
                        const live = drag && drag.id === c.id ? drag : centerPx(c, w, h);
                        const size = Number(c.size) || 72;
                        return (
                            <button
                                key={c.id}
                                type="button"
                                className={`gip-touch-item${c.kind === 'stick' ? ' is-stick' : ''}${c.id === selected ? ' is-selected' : ''}`}
                                style={{
                                    left: `${(live.x - size / 2) / w * 100}%`,
                                    top: `${(live.y - size / 2) / h * 100}%`,
                                    width: `${size / w * 100}%`,
                                    height: `${size / h * 100}%`
                                }}
                                aria-label={c.label || (c.kind === 'stick' ? t('摇杆') : c.id)}
                                onPointerDown={e => {
                                    e.preventDefault();
                                    e.currentTarget.setPointerCapture(e.pointerId);
                                    onSelect(c.id);
                                    setDrag({id: c.id, ...toStage(e)});
                                }}
                                onPointerMove={e => {
                                    if (drag && drag.id === c.id) setDrag({id: c.id, ...toStage(e)});
                                }}
                                onPointerUp={e => {
                                    if (!drag || drag.id !== c.id) return;
                                    const p = toStage(e);
                                    setDrag(null);
                                    const placed = placeAt(p.x, p.y, w, h);
                                    update(c.id, item => Object.assign(item, placed));
                                }}
                                onKeyDown={e => {
                                    // 方向键微调，Shift 一次 10
                                    const step = e.shiftKey ? 10 : 1;
                                    const d = {ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step]}[e.key];
                                    if (!d) return;
                                    e.preventDefault();
                                    e.stopPropagation();
                                    const p = centerPx(c, w, h);
                                    update(c.id, item => Object.assign(item, placeAt(p.x + d[0], p.y + d[1], w, h)));
                                }}
                            >{c.kind === 'button' ? <span>{c.label}</span> : <span className="gip-touch-knob" />}</button>
                        );
                    })}
                </div>
                </section>

                {current ? (
                    <section className="gip-sec">
                        <h4 className="gip-sec-title">{current.kind === 'stick' ? t('摇杆') : t('按钮')}</h4>
                        {current.kind === 'button' ? (
                            <div className="gip-row">
                                <div className="gip-row-label"><span>{t('文字')}</span></div>
                                <div className="gip-row-control">
                                    <LabelField value={current.label ?? ''} onCommit={v => update(current.id, item => { item.label = v; })} />
                                </div>
                            </div>
                        ) : null}
                        <div className="gip-row">
                            <div className="gip-row-label"><span>{t('大小')}</span><small>{t('舞台坐标')}</small></div>
                            <div className="gip-row-control">
                                <NumberBox value={Number(current.size ?? 72)} min={32} max={240} step={1} label={t('大小')}
                                    onCommit={v => update(current.id, item => { item.size = v; })} />
                            </div>
                        </div>
                        {current.kind === 'stick' ? (
                            <div className="gip-row">
                                <div className="gip-row-label"><span>{t('浮动')}</span><small>{t('在附近按下的位置出现')}</small></div>
                                <div className="gip-row-control">
                                    <Toggle on={current.floating === true} onChange={on => update(current.id, item => { item.floating = on; })} />
                                </div>
                            </div>
                        ) : null}
                        {current.kind === 'stick' ? DIRS.map(d => (
                            <div key={d} className="gip-row" data-dir={d}>
                                <div className="gip-row-label"><span>{t('推向{dir}', {dir: t(DIR_LABEL[d])})}</span></div>
                                <div className="gip-row-control">
                                    <Select
                                        value={dirAction(current.id, d)}
                                        options={[{value: '', label: t('不绑定')}, ...config.actions.map(a => ({value: a.id, label: a.name}))]}
                                        onChange={v => setDir(current.id, d, v)}
                                    />
                                </div>
                            </div>
                        )) : null}
                        <div className="gip-row">
                            <div className="gip-row-label">
                                <span>{t('绑定')}</span>
                                <small>{uses(current.id) ? t('{n} 个动作用着它', {n: uses(current.id)}) : t('还没有动作用它')}</small>
                            </div>
                            <div className="gip-row-control">
                                <button type="button" className="gip-btn is-danger-text" onClick={() => remove(current.id)}>{t('删除控件')}</button>
                            </div>
                        </div>
                    </section>
                ) : null}
            </div>
        </>
    );
};

const LabelField: React.FC<{value: string; onCommit: (v: string) => void}> = ({value, onCommit}) => {
    const [draft, setDraft] = useState(value);
    React.useEffect(() => setDraft(value), [value]);
    return (
        <input
            className="gip-text"
            value={draft}
            maxLength={8}
            aria-label={t('文字')}
            onChange={e => setDraft(e.target.value)}
            onBlur={() => {
                if (draft !== value) onCommit(draft.trim());
            }}
            onKeyDown={e => {
                if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
                e.stopPropagation();
            }}
        />
    );
};

export default TouchView;
