import React, {useEffect, useMemo, useState} from 'react';
import {engine} from '@/vm/engine';
import {ask} from '@/ui/ask';
import {toast} from '@/ui/toast';
import {t} from '@/i18n';
import {allOriginalTargets} from './crossTargetEdit';
import {commentCount, deleteAllComments} from './deleteComments';

/**
 * 「清理冗余积木」：清掉工作区里没用到的东西，一步撤销。只清理不整理：整理有自己的「整理积木」，
 * 两件事分开，想摆齐再点一次。
 *
 * ## 「没用到」的定义
 *
 * 只认下面三类，每一类都按**整个作品**（所有场景、所有角色、所有积木页）判断，不是只看这一页：
 *
 *  1. 变量 / 列表 / 广播消息：没有任何积木的字段引用它（按 id，或同名同类型），没有监视器，
 *     不是云变量，也没有 `[变量] of [角色]` 这种按名字取值的积木点它的名。
 *  2. 自制积木定义：作品里没有任何一块调用同一个积木码（全局自制积木另一个角色调了也算用到）。
 *  3. 零散积木：顶层的、不是帽子的积木堆（没有任何事件 / 定义会运行它）；带注释的不算。
 *
 * 框里的积木一律不动（框是用户有意摆的）。第 3 类里的积木不再算引用：只被零散积木用到的变量
 * 一并清理。
 *
 * 第 3 类只清不超过 N 块的堆（确认框里可调，记在 localStorage）：长的零散代码多半是用户放在
 * 一边备用的。留下来的堆照旧算引用，不然它用到的变量会被当成没用到清掉。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export type VariableKind = 'variable' | 'list' | 'broadcast';

export interface UnusedScan {
    variables: Array<{id: string; name: string; kind: VariableKind}>;
    procedures: Array<{blockId: string; code: string; label: string}>;
    stacks: Array<{blockId: string; label: string; count: number}>;
}

const KIND_OF_TYPE: Record<string, VariableKind> = {'': 'variable', list: 'list', broadcast_msg: 'broadcast'};

/** 积木码里的参数占位换成省略号，给人看。 */
const procLabel = (code: string): string => code.replace(/%[snb]/g, '…');

const frameOf = (block: Any): Any => block.getSelfFrame?.() ?? block.frame_ ?? null;

/** 顶层零散积木堆：不是帽子（有上接口或是返回值积木）、不在框里、没挂注释。 */
const orphanStacks = (ws: Any): Any[] => (ws.getTopBlocks?.(false) ?? []).filter((block: Any) =>
    !block.isShadow?.() && !block.isInsertionMarker?.() && !frameOf(block) &&
    (block.previousConnection || block.outputConnection) &&
    !(block.getCommentText?.() || block.comment));

/**
 * 扫出这个工作区里没用到的东西。
 * @param ws 工作区。
 * @param maxStack 零散积木堆超过这个块数就留着。
 * @param keep 用户明确要留下的零散积木堆（根块 id）：不进清单，它们的引用照常算「用到」。
 * @returns 三类清单。
 */
export const scanUnused = (ws: Any, maxStack = Infinity, keep: ReadonlySet<string> = new Set()): UnusedScan => {
    const scan: UnusedScan = {variables: [], procedures: [], stacks: []};
    const stacks = orphanStacks(ws);
    const ignored = new Set<string>();
    for (const root of stacks) {
        const count = root.getDescendants(false).filter((block: Any) => !block.isShadow?.()).length;
        if (count > maxStack || keep.has(String(root.id))) {
            continue;
        }
        for (const block of root.getDescendants(false)) {
            ignored.add(String(block.id));
        }
        scan.stacks.push({blockId: String(root.id), label: String(root.toString?.(28) ?? root.type), count});
    }

    // 整个作品里被引用的 id / 名字 / 积木码
    const usedIds = new Set<string>();
    const usedNames = new Set<string>();
    const usedCodes = new Set<string>();
    for (const target of allOriginalTargets()) {
        const blocks = (target.blocks?._blocks ?? {}) as Record<string, Any>;
        for (const [id, block] of Object.entries(blocks)) {
            if (ignored.has(id)) {
                continue;
            }
            for (const field of Object.values(block.fields ?? {}) as Any[]) {
                if (field?.id) {
                    usedIds.add(String(field.id));
                }
                if (field && (field.id || field.variableType !== undefined)) {
                    usedNames.add(`${field.variableType ?? ''}|${field.value}`);
                }
            }
            if (block.opcode === 'sensing_of' && block.fields?.PROPERTY) {
                // 按名字读另一个角色的变量：没有 id，只有名字
                usedNames.add(`|${block.fields.PROPERTY.value}`);
            }
            if (/^procedures_call/.test(String(block.opcode)) && block.mutation?.proccode) {
                usedCodes.add(String(block.mutation.proccode));
            }
        }
    }
    let monitors: Any = null;
    try {
        monitors = engine.vm?.runtime?.getMonitorState?.();
    } catch {
        monitors = null;
    }

    const map = ws.getVariableMap?.();
    for (const variable of map?.getAllVariables?.() ?? []) {
        const kind = KIND_OF_TYPE[variable.type ?? ''];
        const id = String(variable.getId());
        if (!kind || variable.isCloud || usedIds.has(id) || usedNames.has(`${variable.type ?? ''}|${variable.name}`)) {
            continue;
        }
        if (monitors?.has?.(id)) {
            continue;
        }
        scan.variables.push({id, name: String(variable.name), kind});
    }

    for (const block of ws.getTopBlocks?.(false) ?? []) {
        if (block.type !== 'procedures_definition' || frameOf(block)) {
            continue;
        }
        const proto = block.getInput?.('custom_block')?.connection?.targetBlock?.();
        const code: string | undefined = proto?.getProcCode?.();
        if (code && !usedCodes.has(code)) {
            scan.procedures.push({blockId: String(block.id), code, label: procLabel(code)});
        }
    }
    return scan;
};

export const scanSize = (scan: UnusedScan): number =>
    scan.variables.length + scan.procedures.length + scan.stacks.length;

const LIMIT_KEY = 'gandi3.cleanup.maxStack';
const DEFAULT_LIMIT = 10;

const savedLimit = (): number => {
    try {
        const n = Number(localStorage.getItem(LIMIT_KEY));
        return Number.isInteger(n) && n >= 1 ? n : DEFAULT_LIMIT;
    } catch {
        return DEFAULT_LIMIT;
    }
};

/** 确认框里每一项的键：类别加 id，勾选状态按它记。 */
const keyOf = {
    variable: (id: string): string => `v:${id}`,
    procedure: (blockId: string): string => `p:${blockId}`,
    stack: (blockId: string): string => `s:${blockId}`
};

interface Shown {
    limit: number;
    /** 确认框里勾着的那些（还没按「现在是否仍没用到」复查）。 */
    scan: UnusedScan;
    /** 用户去掉勾的零散积木堆：复查时它们的引用照常算「用到」。 */
    keep: Set<string>;
}

interface Row {
    key: string;
    label: string;
    hint?: string;
    /** 被去掉勾的零散积木还在用它：不能删，勾也勾不上。 */
    locked: boolean;
}

interface Group {
    id: string;
    title: string;
    rows: Row[];
}

const Check: React.FC<{checked: boolean; partial?: boolean; disabled?: boolean; label: string; onChange: () => void}> =
    ({checked, partial = false, disabled = false, label, onChange}) => (
        <input
            type="checkbox"
            aria-label={label}
            checked={checked}
            disabled={disabled}
            ref={el => { if (el) el.indeterminate = partial && !checked; }}
            style={{flex: 'none', margin: 0, accentColor: 'var(--g-accent)'}}
            onChange={onChange}
        />
    );

/**
 * 确认框正文：块数上限的输入，和随它实时变化的、每项可勾选的清单。
 * 勾选状态（`off`）按项的键记，改上限时已经取消的仍然取消。把「勾着的」写回 `shown`。
 */
const CleanBody: React.FC<{ws: Any; shown: Shown}> = ({ws, shown}) => {
    const [text, setText] = useState(String(shown.limit));
    const [off, setOff] = useState<ReadonlySet<string>>(() => new Set());
    const limit = Math.max(1, Math.floor(Number(text)) || 1);
    const full = useMemo(() => scanUnused(ws, limit), [ws, limit]);
    const keep = useMemo(
        () => new Set(full.stacks.filter(s => off.has(keyOf.stack(s.blockId))).map(s => s.blockId)),
        [full, off]
    );
    // 去掉勾的零散积木还在引用的变量 / 自制积木：从它们的视角重算，剩下的才删得掉。
    const live = useMemo(() => scanUnused(ws, limit, keep), [ws, limit, keep]);
    const free = useMemo(
        () => new Set([...live.variables.map(v => keyOf.variable(v.id)), ...live.procedures.map(p => keyOf.procedure(p.blockId))]),
        [live]
    );
    const groups = useMemo((): Group[] => {
        const out: Group[] = [];
        const kinds: Array<{kind: VariableKind; title: string}> = [
            {kind: 'variable', title: t('变量')}, {kind: 'list', title: t('列表')}, {kind: 'broadcast', title: t('广播消息')}
        ];
        for (const {kind, title} of kinds) {
            const list = full.variables.filter(v => v.kind === kind);
            if (list.length) {
                out.push({id: kind, title, rows: list.map(v => ({
                    key: keyOf.variable(v.id), label: v.name, locked: !free.has(keyOf.variable(v.id))
                }))});
            }
        }
        if (full.procedures.length) {
            out.push({id: 'procedure', title: t('未被调用的自制积木'), rows: full.procedures.map(p => ({
                key: keyOf.procedure(p.blockId), label: p.label, locked: !free.has(keyOf.procedure(p.blockId))
            }))});
        }
        if (full.stacks.length) {
            out.push({id: 'stack', title: t('零散积木'), rows: full.stacks.map(s => ({
                key: keyOf.stack(s.blockId), label: s.label, hint: t('{count} 块', {count: s.count}), locked: false
            }))});
        }
        return out;
    }, [full, free]);
    const on = (row: Row): boolean => !row.locked && !off.has(row.key);
    const checkedScan = useMemo((): UnusedScan => ({
        variables: live.variables.filter(v => !off.has(keyOf.variable(v.id))),
        procedures: live.procedures.filter(p => !off.has(keyOf.procedure(p.blockId))),
        stacks: full.stacks.filter(s => !off.has(keyOf.stack(s.blockId)))
    }), [live, full, off]);
    useEffect(() => {
        shown.limit = limit;
        shown.scan = checkedScan;
        shown.keep = keep;
    }, [shown, limit, checkedScan, keep]);

    const flip = (keys: string[], to: boolean): void => setOff(was => {
        const next = new Set(was);
        for (const key of keys) {
            if (to) next.delete(key); else next.add(key);
        }
        return next;
    });

    return (
        <div style={{display: 'grid', gap: 10}}>
            <label style={{display: 'flex', gap: 8, alignItems: 'center'}}>
                <span>{t('只删除不超过')}</span>
                <input
                    type="number"
                    min={1}
                    step={1}
                    value={text}
                    aria-label={t('零散积木块数上限')}
                    style={{width: 72, padding: '5px 8px', textAlign: 'center'}}
                    onChange={e => setText(e.target.value)}
                />
                <span>{t('块的零散积木')}</span>
            </label>
            {groups.length ? (
                <div style={{display: 'grid', gap: 8, maxHeight: 'min(46vh, 340px)', overflow: 'auto', paddingRight: 4}}>
                    {groups.map(group => {
                        const usable = group.rows.filter(row => !row.locked);
                        const picked = usable.filter(row => on(row)).length;
                        return (
                            <div key={group.id}>
                                <label style={{display: 'flex', gap: 8, alignItems: 'center', fontWeight: 600}}>
                                    <Check
                                        checked={usable.length > 0 && picked === usable.length}
                                        partial={picked > 0}
                                        disabled={!usable.length}
                                        label={group.title}
                                        onChange={() => flip(usable.map(row => row.key), picked < usable.length)}
                                    />
                                    <span>{`${group.title}（${picked}/${group.rows.length}）`}</span>
                                </label>
                                {group.rows.map(row => (
                                    <label
                                        key={row.key}
                                        title={row.locked ? t('被保留的零散积木还在使用，不能清理') : row.label}
                                        style={{
                                            display: 'flex', gap: 8, alignItems: 'center', height: 22, paddingLeft: 18,
                                            opacity: row.locked ? 0.45 : 0.85
                                        }}
                                    >
                                        <Check
                                            checked={on(row)}
                                            disabled={row.locked}
                                            label={row.label}
                                            onChange={() => flip([row.key], off.has(row.key))}
                                        />
                                        <span style={{minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap'}}>
                                            {row.label}
                                        </span>
                                        {row.hint ? <span style={{marginLeft: 'auto', flex: 'none', opacity: 0.7}}>{row.hint}</span> : null}
                                    </label>
                                ))}
                            </div>
                        );
                    })}
                </div>
            ) : <div style={{opacity: 0.75}}>{t('无可清理项')}</div>}
        </div>
    );
};

/**
 * 删清单里的东西。积木先删，变量放最后（积木没了才谈得上变量没人用）。
 * 调用方负责开事件组。
 */
const removeUnused = (ws: Any, scan: UnusedScan): void => {
    for (const item of [...scan.stacks, ...scan.procedures]) {
        const block = ws.getBlockById?.(item.blockId);
        if (block && !block.isDeadOrDying?.()) {
            block.dispose(false, false);
        }
    }
    for (const item of scan.variables) {
        if (ws.getVariableById?.(item.id)) {
            ws.deleteVariableById(item.id);
        }
    }
};

/**
 * 「清理冗余积木」的入口。清单为空就提示；否则先问，确认后清理，一步撤销。
 * @param Blockly 积木库。
 * @param ws 工作区。
 */
export const runArrangePro = async (Blockly: Any, ws: Any): Promise<void> => {
    if (!scanSize(scanUnused(ws))) {
        toast.info(t('无可清理项'));
        return;
    }
    const limit = savedLimit();
    const shown: Shown = {limit, scan: scanUnused(ws, limit), keep: new Set()};
    const ok = await ask({
        title: t('清理冗余积木'),
        body: <CleanBody ws={ws} shown={shown} />,
        okLabel: t('清理'),
        danger: true
    });
    if (!ok || !ws.getParentSvg?.()) {
        return;
    }
    try {
        localStorage.setItem(LIMIT_KEY, String(shown.limit));
    } catch {
        // 记不下来就下次还用默认值。
    }
    // 对话框开着的时候工作区可能又变了：只清理「确认过的而且现在仍然没用到」的
    const found = shown.scan;
    const now = scanUnused(ws, shown.limit, shown.keep);
    const confirmed = new Set([...found.variables.map(v => v.id), ...found.procedures.map(p => p.blockId),
        ...found.stacks.map(s => s.blockId)]);
    const scan: UnusedScan = {
        variables: now.variables.filter(v => confirmed.has(v.id)),
        procedures: now.procedures.filter(p => confirmed.has(p.blockId)),
        stacks: now.stacks.filter(s => confirmed.has(s.blockId))
    };
    if (!scanSize(scan)) {
        toast.info(scanSize(found) ? t('无可清理项') : t('未勾选任何项'));
        return;
    }
    Blockly.Events.setGroup(true);
    try {
        removeUnused(ws, scan);
    } finally {
        Blockly.Events.setGroup(false);
    }
    toast.success(t('已清理 {count} 项', {count: scanSize(scan)}));
};

let installed = false;

/** 在工作区右键菜单里「整理积木」后面加「清理冗余积木…」（省略号是说点了还要确认）和有注释时的「删除所有注释」。 */
export const installArrangeProMenu = (Blockly: Any): void => {
    if (installed || !Blockly?.ContextMenu || !Blockly?.WorkspaceSvg) {
        return;
    }
    installed = true;
    let subject: Any = null;
    const show = Blockly.ContextMenu.show;
    Blockly.ContextMenu.show = function (this: Any, event: Any, options: Any[], rtl: boolean): Any {
        const ws = subject;
        if (ws && !ws.isFlyout && !ws.options?.readOnly) {
            const at = options.findIndex(option => option?.text === Blockly.Msg.CLEAN_UP);
            if (at >= 0) {
                options.splice(at + 1, 0, {
                    text: t('清理冗余积木…'),
                    enabled: true,
                    callback: () => { void runArrangePro(Blockly, ws); }
                });
                const comments = commentCount(ws);
                if (comments) {
                    options.splice(at + 2, 0, {
                        text: t('删除所有注释（{count}）', {count: comments}),
                        enabled: true,
                        callback: () => deleteAllComments(Blockly, ws)
                    });
                }
            }
        }
        return show.call(this, event, options, rtl);
    };
    const wsMenu = Blockly.WorkspaceSvg.prototype.showContextMenu_;
    Blockly.WorkspaceSvg.prototype.showContextMenu_ = function (this: Any, event: Any): void {
        const previous = subject;
        subject = this;
        try { wsMenu.call(this, event); }
        finally { subject = previous; }
    };
};
