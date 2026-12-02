/**
 * 检查器：选中一项时停在表格右边的那一栏。
 *
 * 普通变量是这里自己排的：值（能改）、60 秒曲线、断点、改动记录（谁在什么时候改成了什么）、
 * 引用。列表、克隆体的私有变量、传感值的正文照用 ../Detail.tsx 那几块（文本 / 表格 / 树、
 * 导入导出、克隆体表），只把头部换成这里的。
 */
import React, {useCallback, useEffect, useState, useSyncExternalStore} from 'react';
import {t} from '@/i18n';
import {useDockOptional} from '@/dock/DockContext';
import {jumpToBlock} from '@/search/jump';
import {fileOfBlock} from '@/files/codeFiles';
import {toast} from '@/ui/toast';
import type {Entry} from '../model';
import {canEdit, instancesOf, isNumeric, jsonShapeOf, previewText, sourceOf, variableOf} from '../source';
import {entryTitle, fmtCount} from '../summary';
import {select, togglePin, useDataPanelState} from '../store';
import {useTicked} from '../tick';
import {requestAddToDebugOverlay} from '../bus';
import {OPCODE_LABEL, type BlockRef} from '../refs';
import {engine} from '@/vm/engine';
import Detail, {BigValue, DetailHeaderOverride, JsonVar, RefList, useRefs} from '../Detail';
import Trend from '../Trend';
import {clearLog, logFor, startLog, stopLog, subscribeLog, type Change} from './changelog';
import {breaksAvailable, conditionOf, isBreaking, toggleBreak} from './breaks';
import {oddOf, TypeIcon} from './VarTable';
import {describeValue, toPlain} from '../values';
import JsonTree, {type TreeItems} from '../JsonTree';
import type {Json} from '../json';
import {Icon, type IconName} from './icons';
import {setUi} from './ui';
import {confirmDelete, RenameInput} from './actions';
import {canRename, deleteProblem} from './edits';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const ownerIcon = (e: Entry): IconName => (e.scope === 'local' ? 'sprite' : e.scope === 'scene' ? 'scene' : e.scope === 'global' ? 'stage' : 'sensor');

const InspectorHeader: React.FC<{entry: Entry; refs?: React.ReactNode}> = ({entry, refs}) => {
    const st = useDataPanelState();
    const starred = st.pins.includes(entry.key);
    const [renaming, setRenaming] = React.useState(false);
    const why = entry.kind === 'sensor' ? null : deleteProblem(entry);
    const where = entry.scope === 'local' ? entry.ownerName
        : entry.scope === 'scene' ? t('本场景') : entry.scope === 'global' ? t('舞台') : t('传感');
    const kind = entry.kind === 'list' ? t('列表') : entry.kind === 'sensor' ? t('传感值') : t('变量');
    return (
        <div className="gdp2-ihead">
            <div className="gdp2-ititle">
                <div className="gdp2-ititle-row">
                    <TypeIcon entry={entry} />
                    {renaming ? <RenameInput entry={entry} className="is-title" onDone={() => setRenaming(false)} /> : (
                        <h3
                            title={canRename(entry) ? t('{name}（点击改名）', {name: entry.name}) : entry.name}
                            className={canRename(entry) ? 'is-renamable' : ''}
                            onClick={() => canRename(entry) && setRenaming(true)}
                        >
                            {entryTitle(entry)}
                        </h3>
                    )}
                </div>
                <div className="gdp2-isub">
                    <span className="gdp2-chip-s"><Icon name={ownerIcon(entry)} size={12} />{where}</span>
                    <span className="gdp2-chip-s">{kind}</span>
                    {entry.cloud ? <span className="gdp2-chip-s"><Icon name="cloud" size={12} />{t('云变量')}</span> : null}
                    {canRename(entry) ? (
                        <button
                            className={`gdp2-chip-s is-button${entry.category ? '' : ' is-empty'}`}
                            title={t('移到分类…')}
                            onClick={e => {
                                const r = e.currentTarget.getBoundingClientRect();
                                setUi({catPop: {keys: [entry.key], x: r.left, y: r.bottom + 4}});
                            }}
                        ><Icon name="folder" size={12} />{entry.category || t('未分类')}</button>
                    ) : null}
                    {refs}
                </div>
            </div>
            <div className="gdp2-iactions">
                {entry.kind !== 'sensor' ? (
                    <button
                        className={`gdp2-ibtn is-star${starred ? ' is-on' : ''}`}
                        title={starred ? t('取消星标') : t('加星标（置顶）')}
                        aria-pressed={starred}
                        onClick={() => togglePin(entry.key)}
                    ><Icon name="star" /></button>
                ) : null}
                <button
                    className="gdp2-ibtn"
                    title={t('加到调试信息')}
                    onClick={() => {
                        if (!requestAddToDebugOverlay(sourceOf(entry))) {
                            toast.info(t('调试信息暂不可用'));
                        }
                    }}
                ><Icon name="overlay" /></button>
                {entry.kind !== 'sensor' ? (
                    <button
                        className="gdp2-ibtn is-danger"
                        title={why ? t('不能删除：{why}', {why}) : t('删除')}
                        disabled={!!why}
                        onClick={() => void confirmDelete([entry])}
                    ><Icon name="trash" /></button>
                ) : null}
                <button className="gdp2-ibtn" title={t('关闭')} onClick={() => select(null)}><Icon name="close" /></button>
            </div>
        </div>
    );
};

const Section: React.FC<{title: string; icon: IconName; extra?: React.ReactNode; children: React.ReactNode}> = ({title, icon, extra, children}) => (
    <section className="gdp2-sec">
        <header>
            <h4><Icon name={icon} size={14} />{title}</h4>
            {extra}
        </header>
        {children}
    </section>
);

/* ---- 断点 -------------------------------------------------------------------- */

const BreakSection: React.FC<{entry: Entry}> = ({entry}) => {
    const on = useTicked(() => isBreaking(entry), [entry]);
    const [draft, setDraft] = useState(() => conditionOf(entry));
    useEffect(() => setDraft(conditionOf(entry)), [entry, on]);
    if (!breaksAvailable()) {
        return null;
    }
    return (
        <Section title={t('断点')} icon="pause">
            <div className="gdp2-break">
                <label className="gdp2-check">
                    <input type="checkbox" checked={on} onChange={() => toggleBreak(entry, on ? null : draft)} />
                    <span>{t('被修改时暂停')}</span>
                </label>
                <input
                    className="gdp2-input is-cond"
                    value={draft}
                    placeholder={t('条件（可选），如 <0')}
                    spellCheck={false}
                    onChange={e => setDraft(e.target.value)}
                    onBlur={() => on && draft !== conditionOf(entry) && toggleBreak(entry, draft)}
                    onKeyDown={e => {
                        if (e.key === 'Enter') {
                            toggleBreak(entry, draft);
                        }
                    }}
                />
            </div>
        </Section>
    );
};

/* ---- 改动记录 ------------------------------------------------------------------ */

const clock = (at: number): string => {
    const d = new Date(performance.timeOrigin + at);
    const p = (n: number, w = 2): string => String(n).padStart(w, '0');
    return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

const short = (v: unknown): string => {
    if (v === '' || v === undefined) {
        return t('（空）');
    }
    const s = previewText(v);
    return s.length > 24 ? `${s.slice(0, 24)}…` : s;
};

const delta = (c: Change): string | null => {
    if (typeof c.prev === 'number' && typeof c.next === 'number' && Number.isFinite(c.prev) && Number.isFinite(c.next)) {
        const d = c.next - c.prev;
        const text = Number.isInteger(d) ? String(d) : d.toFixed(Math.min(4, Math.max(1, 3 - Math.floor(Math.log10(Math.abs(d) || 1)))));
        return d > 0 ? `+${text}` : text;
    }
    return null;
};

/**
 * 编译过的脚本只告诉我们是哪段脚本写的：在那段脚本里找写这个变量的积木，只有一块就是它；
 * 好几块就停在脚本顶上（跳过去看得到整段）。
 */
const resolveWriter = (c: Change, writes: BlockRef[]): {blockId: string; opcode: string | null} | null => {
    if (c.blockId) {
        return {blockId: c.blockId, opcode: c.opcode};
    }
    if (!c.targetId || !c.topBlockId) {
        return null;
    }
    const blocks = (engine.vm as Any)?.runtime?.getTargetById?.(c.targetId)?.blocks;
    const inScript = writes.filter(w => w.targetId === c.targetId && blocks?.getTopLevelScript?.(w.blockId) === c.topBlockId);
    if (inScript.length === 1) {
        return {blockId: inScript[0].blockId, opcode: inScript[0].opcode};
    }
    return {blockId: c.topBlockId, opcode: null};
};

const ChangeLog: React.FC<{entry: Entry}> = ({entry}) => {
    const dock = useDockOptional();
    const report = useRefs(entry);
    const variable = variableOf(entry);
    // 编译器随时可能把变量放进 / 移出数字槽，换了就重新装一次
    const slotted = useTicked(() => !!variable?._slot, [variable]);
    useEffect(() => {
        startLog(variable);
        return () => stopLog();
    }, [variable, slotted]);
    const version = useSyncExternalStore(subscribeLog, () => logFor(variable)?.total ?? -1, () => -1);
    const log = logFor(variable);
    const list = log ? log.changes.slice(-120).reverse() : [];
    const go = async (c: Change): Promise<void> => {
        const w = resolveWriter(c, report?.writes ?? []);
        if (!dock || !c.targetId || !w) {
            return;
        }
        const ok = await jumpToBlock(c.targetId, w.blockId, fileOfBlock(c.targetId, w.blockId), dock);
        if (!ok) {
            toast.warn(t('无法定位到这块积木'));
        }
    };
    return (
        <Section
            title={t('改动记录')}
            icon="history"
            extra={(
                <>
                    <span className="gdp2-count">{version > 0 ? t('{n} 次', {n: fmtCount(version)}) : ''}</span>
                    <span className="gdp2-spacer" />
                    {version > 0 ? <button className="gdp2-link" onClick={clearLog}>{t('清空')}</button> : null}
                </>
            )}
        >
            {list.length === 0 ? (
                <p className="gdp2-note">{t('选中期间每次修改都会记在这里，包括是哪块积木改的。')}</p>
            ) : (
                <div className="gdp2-log" role="list">
                    {list.map((c, i) => {
                        const d = delta(c);
                        const where = c.who === null ? t('数据面板 / 监视器') : (c.who || t('舞台'));
                        const w = resolveWriter(c, report?.writes ?? []);
                        const op = w?.opcode ? t(OPCODE_LABEL[w.opcode] ?? w.opcode) : w ? t('脚本') : '';
                        return (
                            <button
                                key={`${c.at}-${i}`}
                                className="gdp2-logrow"
                                role="listitem"
                                disabled={!w}
                                title={w ? t('跳到积木') : undefined}
                                onClick={() => void go(c)}
                            >
                                <span className="gdp2-logtime" title={`${clock(c.at)}.${String(Math.floor((performance.timeOrigin + c.at) % 1000)).padStart(3, '0')}`}>{clock(c.at)}</span>
                                <span className="gdp2-logval">
                                    <span className="gdp2-dim">{short(c.prev)}</span>
                                    <span className="gdp2-arrowr">→</span>
                                    <span>{short(c.next)}</span>
                                    {d ? <span className={`gdp2-delta${d.startsWith('-') ? ' is-neg' : ''}`}>{d}</span> : null}
                                </span>
                                <span className="gdp2-logwho">{where}{op ? <span className="gdp2-dim"> · {op}</span> : null}</span>
                            </button>
                        );
                    })}
                </div>
            )}
        </Section>
    );
};

/* ---- 引用 -------------------------------------------------------------------- */

const RefsSection: React.FC<{entry: Entry}> = ({entry}) => {
    const report = useRefs(entry);
    if (!report) {
        return null;
    }
    const w = report.writes.length;
    const r = report.reads.length;
    return (
        <Section title={t('引用')} icon="link" extra={<span className="gdp2-count">{t('写 {w} · 读 {r}', {w, r})}</span>}>
            {w + r + report.others.length === 0
                ? <p className="gdp2-note">{t('没有积木引用这个变量，可以考虑删掉。')}</p>
                : <RefList report={report} />}
        </Section>
    );
};

/* ---- 变量 -------------------------------------------------------------------- */

/**
 * 扩展放进变量里的对象（高级数据结构的 SafeObject、普通 JS 对象、Map、Set，或扩展自己注册的类型）：
 * 一棵只读的树。对象可能在原地被改（引用不变），所以不按引用判断变没变，每秒重读一次；
 * 两千项以上的不自动刷新，点「刷新」再读。
 */
const StructVar: React.FC<{entry: Entry}> = ({entry}) => {
    const [plain, setPlain] = useState<Json>(() => toPlain(variableOf(entry)?.value));
    const [ver, setVer] = useState(0);
    const shape = describeValue(variableOf(entry)?.value);
    const big = (shape?.children?.length ?? 0) > 2000;
    useEffect(() => {
        const read = (): void => {
            setPlain(toPlain(variableOf(entry)?.value));
            setVer(v => v + 1);
        };
        read();
        if (big) {
            return;
        }
        const timer = window.setInterval(read, 1000);
        return () => window.clearInterval(timer);
    }, [entry, big]);
    const root = plain && typeof plain === 'object' ? plain : null;
    const keys: (string | number)[] = root ? (Array.isArray(root) ? root.map((_, i) => i) : Object.keys(root)) : [];
    const items: TreeItems = {
        count: keys.length,
        keyOf: i => keys[i],
        label: i => String(keys[i]),
        value: i => (root as Record<string | number, Json>)[keys[i] as never]
    };
    return (
        <div className="gdp-json gdp2-struct">
            <div className="gdp-ltools">
                <span className="gdp-tool-label">
                    {shape ? `${t(shape.type)} · ${t('{n} 项', {n: fmtCount(shape.children?.length ?? 0)})}` : ''}
                </span>
                <span className="gdp-spacer" />
                <span className="gdp2-dim">{t('只读')}</span>
                {big ? <button className="gdp2-link" onClick={() => {
                    setPlain(toPlain(variableOf(entry)?.value));
                    setVer(v => v + 1);
                }}
                >{t('刷新')}</button> : null}
            </div>
            {root ? <JsonTree items={items} version={ver} editable={false} onEdit={() => undefined} defaultOpen /> : <pre className="gdp-pre">{String(plain)}</pre>}
        </div>
    );
};

const ScalarInspector: React.FC<{entry: Entry}> = ({entry}) => {
    const numeric = useTicked(() => isNumeric(variableOf(entry)?.value), [entry]);
    const json = useTicked(() => !!jsonShapeOf(variableOf(entry)?.value), [entry]);
    const struct = useTicked(() => !!describeValue(variableOf(entry)?.value), [entry]);
    const odd = useTicked(() => oddOf(entry), [entry]);
    const read = useCallback(() => variableOf(entry)?.value, [entry]);
    const editable = canEdit(entry);
    return (
        <>
            <InspectorHeader entry={entry} />
            <div className="gdp2-ibody">
                <div className="gdp2-valuebox">
                    {struct ? <StructVar entry={entry} /> : json ? <JsonVar entry={entry} editable={editable} /> : <BigValue entry={entry} editable={editable} />}
                    {odd ? <p className="gdp2-warnline">{odd}</p> : null}
                    {numeric && !json ? <Trend read={read} resetKey={entry.key} /> : null}
                </div>
                <BreakSection entry={entry} />
                <ChangeLog entry={entry} />
                <RefsSection entry={entry} />
            </div>
        </>
    );
};

const Inspector: React.FC<{entry: Entry}> = ({entry}) => {
    const multi = useTicked(() => entry.scope === 'local' && entry.kind === 'var' && instancesOf(entry).length > 1, [entry]);
    const missing = entry.kind !== 'sensor' && !variableOf(entry);
    if (missing) {
        return <div className="gdp2-empty">{t('这一项已不存在')}</div>;
    }
    if (entry.kind === 'var' && !multi) {
        return <div className="gdp2-inspector" key={entry.key}><ScalarInspector entry={entry} /></div>;
    }
    return (
        <div className="gdp2-inspector is-detail" key={entry.key}>
            <DetailHeaderOverride.Provider value={InspectorHeader}>
                <Detail entry={entry} />
            </DetailHeaderOverride.Provider>
        </div>
    );
};

export default Inspector;
