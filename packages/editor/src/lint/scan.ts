/**
 * 跑一遍：建一次索引，开着的规则各查一遍，按角色分组。
 */
import {buildIndex} from './index';
import {RULES} from './rules';
import {isRuleEnabled} from './prefs';
import type {LintFinding, LintSeverity} from './types';

export interface LintGroup {
    /** 角色 id；资源库那组是空串。 */
    targetId: string;
    name: string;
    sceneName: string;
    findings: LintFinding[];
    counts: Record<LintSeverity, number>;
}

export interface LintReport {
    groups: LintGroup[];
    findings: LintFinding[];
    counts: Record<LintSeverity, number>;
    /** 扫描花了多少毫秒（建索引 + 全部规则）。 */
    ms: number;
    /** 查了多少块（非影子）。 */
    blocks: number;
    at: number;
}

export const EMPTY_REPORT: LintReport = {
    groups: [], findings: [], counts: {error: 0, warning: 0, hint: 0}, ms: 0, blocks: 0, at: 0
};

const SEVERITY_RANK: Record<LintSeverity, number> = {error: 0, warning: 1, hint: 2};

export const lintProject = (): LintReport => {
    const t0 = performance.now();
    const index = buildIndex();
    if (!index) {
        return {...EMPTY_REPORT, at: Date.now()};
    }
    const findings: LintFinding[] = [];
    for (const rule of RULES) {
        if (!isRuleEnabled(rule.id)) {
            continue;
        }
        try {
            for (const f of rule.run(index)) {
                findings.push({...f, rule: rule.id});
            }
        } catch (err) {
            // 一条规则炸了不该让整个面板空着。
            console.warn(`[lint] 规则 ${rule.id} 出错`, err);
        }
    }

    // 按角色分组：顺序跟作品里的角色顺序走，资源库那组放最后。
    const order = new Map<string, number>();
    index.targets.forEach((tgt, i) => order.set(tgt.id, i));
    const byTarget = new Map<string, LintGroup>();
    for (const f of findings) {
        let g = byTarget.get(f.targetId);
        if (!g) {
            g = {targetId: f.targetId, name: f.targetName, sceneName: f.sceneName, findings: [], counts: {error: 0, warning: 0, hint: 0}};
            byTarget.set(f.targetId, g);
        }
        g.findings.push(f);
        g.counts[f.severity] += 1;
    }
    const ruleOrder = (f: LintFinding): number => RULES.findIndex(r => r.id === f.rule);
    const groups = [...byTarget.values()].sort((a, b) =>
        (a.targetId === '' ? 1 : 0) - (b.targetId === '' ? 1 : 0) ||
        (order.get(a.targetId) ?? 0) - (order.get(b.targetId) ?? 0));
    for (const g of groups) {
        g.findings.sort((a, b) => ruleOrder(a) - ruleOrder(b) || SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]);
    }
    const counts: Record<LintSeverity, number> = {error: 0, warning: 0, hint: 0};
    for (const f of findings) {
        counts[f.severity] += 1;
    }
    let blocks = 0;
    for (const tgt of index.targets) {
        blocks += tgt.real.length;
    }
    return {groups, findings, counts, ms: performance.now() - t0, blocks, at: Date.now()};
};

// 给探针脚本用，和 window.__engine 一路；编辑器自己不读它。
if (typeof window !== 'undefined') {
    (window as unknown as {__lint: {lintProject: typeof lintProject}}).__lint = {lintProject};
}
