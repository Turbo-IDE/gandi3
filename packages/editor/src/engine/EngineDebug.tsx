import React, {useEffect, useState} from 'react';
import {frameBudgetMs} from '@/debug/budget';
import * as reg from './registry';
import type {DebugSample} from './types';
import {t as i18nT} from '@/i18n';

/**
 * 调试面板里的「引擎」页：一个扩展一栏，每秒采一次样。
 *
 * 每条结论后面跟一个能点的动作 —— 诊断如果不能一键跳到出问题的地方，作者第二次
 * 就不会再打开它。预算是这个作品自己的帧率算的，30 帧作品就是 33.3 ms。
 */
export const EngineDebug: React.FC = () => {
    reg.useEngine();
    const rows = reg.listDebugRows();
    const [samples, setSamples] = useState<Record<string, DebugSample>>({});
    useEffect(() => {
        const take = (): void => {
            const out: Record<string, DebugSample> = {};
            for (const r of rows) {
                try {
                    out[r.id] = r.sample();
                } catch (err) {
                    out[r.id] = {ms: 0, note: i18nT('采样失败：{message}', {message: (err as Error).message})};
                }
            }
            setSamples(out);
        };
        take();
        const t = window.setInterval(take, 1000);
        return () => window.clearInterval(t);
    }, [rows]);

    if (rows.length === 0) {
        return <div className="eng-debug-empty">{i18nT('尚未安装引擎扩展，或扩展未注册相应内容。')}</div>;
    }
    const budget = frameBudgetMs();
    const total = rows.reduce((s, r) => s + (samples[r.id]?.ms ?? 0), 0);
    return (
        <div className="eng-debug">
            <div className="eng-debug-cards">
                {rows.map(r => {
                    const s = samples[r.id];
                    const ms = s?.ms ?? 0;
                    const hot = ms > budget * 0.5;
                    return (
                        <div className="eng-debug-card" key={r.id}>
                            <div className="eng-debug-label"><span className="eng-dot" style={{background: r.tint ?? 'var(--g-accent)'}} />{r.label}</div>
                            <div className="eng-debug-ms" style={{color: hot ? 'var(--g-danger)' : (r.tint ?? 'var(--g-text)')}}>{ms.toFixed(1)} ms</div>
                            <div className="eng-debug-note">{s?.note ?? '—'}</div>
                        </div>
                    );
                })}
                <div className="eng-debug-card is-sum">
                    <div className="eng-debug-label">{i18nT('合计')}</div>
                    <div className="eng-debug-ms" style={{color: total > budget ? 'var(--g-danger)' : 'var(--g-text)'}}>{total.toFixed(1)} ms</div>
                    <div className="eng-debug-note">{i18nT('预算 {p} ms / 帧', {p: budget.toFixed(1)})}</div>
                </div>
            </div>
            <div className="eng-debug-advice">
                {rows.map(r => {
                    const a = samples[r.id]?.advice;
                    if (!a) {
                        return null;
                    }
                    return (
                        <div className="eng-debug-row" key={r.id}>
                            <div><span className="eng-chip" style={{color: r.tint}}>{r.label}</span> <b>{a.text}</b></div>
                            {a.fix ? <div className="eng-debug-fix">{a.fix}{a.action ? <button type="button" className="eng-btn" style={{flex: 'none', marginLeft: 8}} onClick={a.action.run}>{a.action.label}</button> : null}</div> : null}
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

export default EngineDebug;
