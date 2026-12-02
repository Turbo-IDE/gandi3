/**
 * 「问题」面板：编辑期把整个作品（所有角色、所有场景）过一遍静态规则，按角色列出来。
 *
 * 数据全部来自 lint/scan（VM 数据上的纯函数），面板只管排版、重扫的时机和跳转。
 * 只在面板开着的时候听 VM 的事件；事件是成串来的，600ms 合并成一次扫描。
 */
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {engine} from '@/vm/engine';
import {useDockOptional} from '@/dock/DockContext';
import {jumpToBlock} from '@/search/jump';
import {fileOfBlock} from '@/files/codeFiles';
import {setFolder, setSelectedId} from '@/library/session';
import {EMPTY_REPORT, lintProject, type LintReport} from './scan';
import {RULES} from './rules';
import {setRuleEnabled, useDisabledRules} from './prefs';
import type {LintFinding, LintSeverity} from './types';
import {t, tm} from '@/i18n';
import './lint.css';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const SEVERITY_TEXT: Record<LintSeverity, string> = {error: tm('错误'), warning: tm('警告'), hint: tm('提示')};

/** 作品一变就来的那几个事件；成串来，合并成一次。 */
const VM_EVENTS = ['targetsUpdate', 'workspaceUpdate', 'EXTENSION_ADDED', 'BLOCKSINFO_UPDATE', 'LIBRARY_UPDATE', 'SCENES_UPDATE'];
const RUNTIME_EVENTS = ['PROJECT_CHANGED', 'PROJECT_LOADED', 'GANDI_ASSET_UPDATE'];
const DEBOUNCE_MS = 600;

const LintPanel: React.FC = () => {
    // 停靠栏拿不到（dev server 重打包那一瞬、无头环境）时面板照样能列问题，只是跳不了
    const dock = useDockOptional();
    const disabled = useDisabledRules();
    const [report, setReport] = useState<LintReport>(EMPTY_REPORT);
    const [scanning, setScanning] = useState(false);
    const [showRules, setShowRules] = useState(false);
    const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
    /** 未定义变量折叠簇的展开状态（默认收起，点开才展开，#744）。 */
    const [expandedClusters, setExpandedClusters] = useState<Set<string>>(() => new Set());
    const timer = useRef<number>(0);

    const scan = useCallback((): void => {
        window.clearTimeout(timer.current);
        setScanning(true);
        // 让「检查中」先画出来；大作品一次扫描几十毫秒，界面不至于像卡住。
        timer.current = window.setTimeout(() => {
            setReport(lintProject());
            setScanning(false);
        }, 0);
    }, []);

    const schedule = useCallback((): void => {
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(scan, DEBOUNCE_MS);
    }, [scan]);

    // 打开就扫一遍；规则开关变了也重扫。
    useEffect(scan, [scan, disabled]);

    useEffect(() => {
        const vm = engine.vm as Any;
        const runtime = vm?.runtime;
        for (const ev of VM_EVENTS) {
            vm?.on?.(ev, schedule);
        }
        for (const ev of RUNTIME_EVENTS) {
            runtime?.on?.(ev, schedule);
        }
        return () => {
            window.clearTimeout(timer.current);
            for (const ev of VM_EVENTS) {
                vm?.off?.(ev, schedule);
            }
            for (const ev of RUNTIME_EVENTS) {
                runtime?.off?.(ev, schedule);
            }
        };
    }, [schedule]);

    const jump = async (f: LintFinding): Promise<void> => {
        if (f.entryId) {
            setFolder('all');
            setSelectedId(f.entryId);
            dock?.open('library');
            dock?.activate('library');
            return;
        }
        if (f.blockId && f.targetId && dock) {
            await jumpToBlock(f.targetId, f.blockId, fileOfBlock(f.targetId, f.blockId), dock);
        }
    };

    const toggleGroup = (id: string): void => {
        setCollapsed(prev => {
            const next = new Set(prev);
            if (next.has(id)) {
                next.delete(id);
            } else {
                next.add(id);
            }
            return next;
        });
    };

    const toggleCluster = (id: string): void => {
        setExpandedClusters(prev => {
            const next = new Set(prev);
            if (next.has(id)) {
                next.delete(id);
            } else {
                next.add(id);
            }
            return next;
        });
    };

    const renderFinding = (f: LintFinding): React.ReactNode => (
        <div key={f.id} className={`glint-finding is-${f.severity}`} data-rule={f.rule}>
            <h4>
                <span className="glint-tag">{t(SEVERITY_TEXT[f.severity])}</span>
                <span className="glint-title">{f.title}</span>
            </h4>
            <p>{f.advice}</p>
            {(f.blockId || f.entryId) && (
                <button className="glint-btn glint-jump" onClick={() => void jump(f)}>{t('跳转')}</button>
            )}
        </div>
    );

    /**
     * 把同一角色下重复出现的「未定义变量 / 列表」按变量名聚合折叠（#744）：
     * - 同一变量出现 2+ 次：合成 1 条可展开汇总，点开展开每处积木并可跳转；
     * - 同一角色有 3+ 个不同的未定义变量 / 列表：再向上叠一层总汇总（两层展开）。
     */
    const renderGroupFindings = (groupKey: string, groupName: string, findings: LintFinding[]): React.ReactNode => {
        const missingByVar = new Map<string, {kind: 'variable' | 'list'; name: string; items: LintFinding[]}>();
        const others: LintFinding[] = [];
        for (const f of findings) {
            if (f.rule === 'undefined-variable' && f.varKind && f.varName !== undefined) {
                const vk = `${f.varKind}:${f.varName}`;
                const bucket = missingByVar.get(vk);
                if (bucket) {
                    bucket.items.push(f);
                } else {
                    missingByVar.set(vk, {kind: f.varKind, name: f.varName, items: [f]});
                }
            } else {
                others.push(f);
            }
        }
        const varClusters = [...missingByVar.values()];
        const renderVarCluster = (c: {kind: 'variable' | 'list'; name: string; items: LintFinding[]}, nested: boolean): React.ReactNode => {
            if (c.items.length < 2 && !nested) {
                return renderFinding(c.items[0]);
            }
            const cid = `${groupKey}:var:${c.kind}:${c.name}`;
            const isOpen = expandedClusters.has(cid);
            const kindText = c.kind === 'list' ? t('列表') : t('变量');
            return (
                <div key={cid} className="glint-finding is-error" data-rule="undefined-variable" style={nested ? {marginLeft: 14} : undefined}>
                    <h4 style={{cursor: 'pointer'}} onClick={() => toggleCluster(cid)}>
                        <span className={`glint-chev${isOpen ? ' is-open' : ''}`} />
                        <span className="glint-tag">{t(SEVERITY_TEXT.error)}</span>
                        <span className="glint-title">
                            {t('{who} 有 {n} 处积木用到了不存在的{kind}「{name}」', {who: groupName, n: c.items.length, kind: kindText, name: c.name})}
                        </span>
                    </h4>
                    {isOpen && (
                        <div style={{marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6}}>
                            {c.items.map(renderFinding)}
                        </div>
                    )}
                </div>
            );
        };

        const missingNodes: React.ReactNode[] = [];
        if (varClusters.length >= 3) {
            const totalRefs = varClusters.reduce((sum, c) => sum + c.items.length, 0);
            const topId = `${groupKey}:vars-all`;
            const topOpen = expandedClusters.has(topId);
            missingNodes.push(
                <div key={topId} className="glint-finding is-error" data-rule="undefined-variable">
                    <h4 style={{cursor: 'pointer'}} onClick={() => toggleCluster(topId)}>
                        <span className={`glint-chev${topOpen ? ' is-open' : ''}`} />
                        <span className="glint-tag">{t(SEVERITY_TEXT.error)}</span>
                        <span className="glint-title">
                            {t('{who} 用到了 {m} 个不存在的变量/列表（共 {n} 处）', {who: groupName, m: varClusters.length, n: totalRefs})}
                        </span>
                    </h4>
                    {topOpen && (
                        <div style={{marginTop: 6, display: 'flex', flexDirection: 'column', gap: 6}}>
                            {varClusters.map(c => renderVarCluster(c, true))}
                        </div>
                    )}
                </div>
            );
        } else {
            for (const c of varClusters) {
                missingNodes.push(renderVarCluster(c, false));
            }
        }
        return (
            <>
                {missingNodes}
                {others.map(renderFinding)}
            </>
        );
    };

    const {counts} = report;
    const total = counts.error + counts.warning + counts.hint;

    return (
        <div className="glint" data-scanning={scanning ? '1' : undefined}>
            <div className="glint-bar">
                <button className="glint-btn" onClick={scan} disabled={scanning}>{scanning ? t('检查中…') : t('重新检查')}</button>
                <span className="glint-badge" title={t('已检查 {n} 块积木，用时 {ms} ms', {n: report.blocks, ms: report.ms.toFixed(1)})}>
                    <b className="is-error">{t('错误 {n}', {n: counts.error})}</b>
                    <i>·</i>
                    <b className="is-warning">{t('警告 {n}', {n: counts.warning})}</b>
                    <i>·</i>
                    <b className="is-hint">{t('提示 {n}', {n: counts.hint})}</b>
                </span>
                <span className="glint-spacer" />
                <button className={`glint-btn${showRules ? ' is-on' : ''}`} onClick={() => setShowRules(v => !v)}>{t('规则')}</button>
            </div>
            {showRules && (
                <div className="glint-rules">
                    {RULES.map(rule => (
                        <label key={rule.id} className="glint-rule">
                            <input type="checkbox" checked={!disabled.has(rule.id)} onChange={e => setRuleEnabled(rule.id, e.target.checked)} />
                            <span className={`glint-dot is-${rule.severity}`} title={t(SEVERITY_TEXT[rule.severity])} />
                            <span className="glint-rule-name">{t(rule.name)}</span>
                            <span className="glint-rule-desc">{t(rule.description)}</span>
                        </label>
                    ))}
                </div>
            )}
            <div className="glint-body">
                {total === 0 ? (
                    <div className="glint-empty">
                        <h4>{report.at ? t('未发现问题') : t('尚未检查')}</h4>
                        {report.at ? <p>{t('已启用的规则均已通过。作品变更后将自动重新检查。')}</p> : null}
                    </div>
                ) : report.groups.map(g => {
                    const key = g.targetId || '\u0000library';
                    const open = !collapsed.has(key);
                    return (
                        <section key={key} className="glint-group">
                            <h3 onClick={() => toggleGroup(key)}>
                                <span className={`glint-chev${open ? ' is-open' : ''}`} />
                                <span className="glint-group-name">{g.sceneName ? `${g.sceneName} · ${g.name}` : g.name}</span>
                                <span className="glint-group-counts">
                                    {g.counts.error > 0 && <b className="is-error">{g.counts.error}</b>}
                                    {g.counts.warning > 0 && <b className="is-warning">{g.counts.warning}</b>}
                                    {g.counts.hint > 0 && <b className="is-hint">{g.counts.hint}</b>}
                                </span>
                            </h3>
                            {open && renderGroupFindings(key, g.name, g.findings)}
                        </section>
                    );
                })}
            </div>
        </div>
    );
};

export default LintPanel;
