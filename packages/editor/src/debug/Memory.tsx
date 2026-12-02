/**
 * 内存页：堆内存走势、对象数、素材大小、最大的几个列表。
 *
 * `performance.memory` 只有 Chrome 系有，别的浏览器堆那一栏空着，其余照常。
 */
import React, {useEffect, useRef, useState} from 'react';
import {fmtBytes, memoryStats, type MemoryStats} from './inspect';
import {t as i18nT} from '@/i18n';

const Memory: React.FC<{onWatch: (ownerId: string, key: string) => void}> = ({onWatch}) => {
    const [stats, setStats] = useState<MemoryStats | null>(null);
    const heap = useRef<number[]>([]);
    const canvas = useRef<HTMLCanvasElement>(null);
    useEffect(() => {
        const refresh = (): void => {
            const s = memoryStats();
            setStats(s);
            if (s.heapUsed !== null) {
                heap.current.push(s.heapUsed);
                if (heap.current.length > 120) {
                    heap.current.shift();
                }
            }
        };
        refresh();
        const t = window.setInterval(refresh, 1000);
        return () => window.clearInterval(t);
    }, []);
    useEffect(() => {
        const c = canvas.current;
        if (!c || !stats || stats.heapUsed === null) {
            return;
        }
        const w = c.clientWidth || 300;
        c.width = w * devicePixelRatio;
        c.height = 48 * devicePixelRatio;
        const ctx = c.getContext('2d');
        if (!ctx) {
            return;
        }
        ctx.scale(devicePixelRatio, devicePixelRatio);
        const data = heap.current;
        const max = Math.max(...data, 1);
        const min = Math.min(...data);
        const span = Math.max(max - min, max * 0.1);
        const accent = getComputedStyle(c).getPropertyValue('--g-accent').trim() || '#2d8cff';
        ctx.beginPath();
        data.forEach((v, i) => {
            const x = (i / 119) * w;
            const y = 44 - (((v - min) / span) * 40);
            if (i === 0) {
                ctx.moveTo(x, y);
            } else {
                ctx.lineTo(x, y);
            }
        });
        ctx.strokeStyle = accent;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.lineTo((Math.max(0, data.length - 1) / 119) * w, 48);
        ctx.lineTo(0, 48);
        ctx.closePath();
        ctx.fillStyle = accent;
        ctx.globalAlpha = 0.15;
        ctx.fill();
    }, [stats]);
    if (!stats) {
        return null;
    }
    const heapPct = stats.heapUsed !== null && stats.heapLimit ? stats.heapUsed / stats.heapLimit : 0;
    const warnings: string[] = [];
    if (heapPct > 0.7) {
        warnings.push(i18nT('堆内存占用已超过 70%，继续增长可能导致崩溃。请检查是否有列表持续增长或克隆体未删除。'));
    }
    if (stats.clones > 300) {
        warnings.push(i18nT('当前有 {clones} 个克隆体，每个克隆体均带有变量和列表的副本。', {clones: stats.clones}));
    }
    if (stats.listItems > 200000) {
        warnings.push(i18nT('列表总计超过二十万项，编译模式下将回退为解释执行。'));
    }
    return (
        <>
            <div className="gdbg-memgrid">
                <div className="gdbg-stat is-wide">
                    <span className="gdbg-stat-k">{i18nT('JS 堆内存')}</span>
                    {stats.heapUsed === null ? (
                        <span className="gdbg-stat-v gdbg-sub">{i18nT('此浏览器不提供该信息')}</span>
                    ) : (
                        <>
                            <span className={`gdbg-stat-v${heapPct > 0.7 ? ' is-bad' : ''}`}>{fmtBytes(stats.heapUsed)}<i className="gdbg-sub"> {i18nT('/ 上限 {p}', {p: fmtBytes(stats.heapLimit || 0)})}</i></span>
                            <canvas ref={canvas} className="gdbg-spark" />
                        </>
                    )}
                </div>
                <div className="gdbg-stat"><span className="gdbg-stat-k">{i18nT('角色')}</span><span className="gdbg-stat-v">{stats.sprites}</span></div>
                <div className="gdbg-stat"><span className="gdbg-stat-k">{i18nT('克隆体')}</span><span className={`gdbg-stat-v${stats.clones > 300 ? ' is-bad' : ''}`}>{stats.clones}</span></div>
                <div className="gdbg-stat"><span className="gdbg-stat-k">{i18nT('线程')}</span><span className="gdbg-stat-v">{stats.threads}</span></div>
                <div className="gdbg-stat"><span className="gdbg-stat-k">{i18nT('积木')}</span><span className="gdbg-stat-v">{stats.blocks}</span></div>
                <div className="gdbg-stat"><span className="gdbg-stat-k">{i18nT('变量')}</span><span className="gdbg-stat-v">{stats.variables}</span></div>
                <div className="gdbg-stat"><span className="gdbg-stat-k">{i18nT('列表项')}</span><span className={`gdbg-stat-v${stats.listItems > 200000 ? ' is-bad' : ''}`}>{stats.listItems.toLocaleString()}<i className="gdbg-sub"> {i18nT('/ {lists} 个', {lists: stats.lists})}</i></span></div>
                <div className="gdbg-stat"><span className="gdbg-stat-k">{i18nT('造型素材')}</span><span className="gdbg-stat-v">{fmtBytes(stats.costumeBytes)}<i className="gdbg-sub"> {i18nT('/ {costumes} 张', {costumes: stats.costumes})}</i></span></div>
                <div className="gdbg-stat"><span className="gdbg-stat-k">{i18nT('声音素材')}</span><span className="gdbg-stat-v">{fmtBytes(stats.soundBytes)}<i className="gdbg-sub"> {i18nT('/ {sounds} 个', {sounds: stats.sounds})}</i></span></div>
            </div>
            {warnings.map(w => (
                <div key={w} className="gdbg-finding is-mid" style={{marginTop: 10}}>
                    <span className="gdbg-pill is-warm">{i18nT('注意')}</span>
                    <h4>{w}</h4>
                    <p />
                </div>
            ))}
            {stats.biggestLists.length > 0 && (
                <>
                    <h5 className="gdbg-h5">{i18nT('最大的列表')}</h5>
                    <div style={{overflowX: 'auto'}}>
                        <table className="gdbg-table">
                            <thead><tr><th>{i18nT('列表')}</th><th>{i18nT('属于')}</th><th className="num">{i18nT('项数')}</th><th className="num">{i18nT('字符数')}</th></tr></thead>
                            <tbody>
                                {stats.biggestLists.map(l => (
                                    <tr key={`${l.ownerId}:${l.id}`} className="is-link" onClick={() => onWatch(l.ownerId, `${l.ownerId}:${l.id}`)} title={i18nT('去监视页看')}>
                                        <td>{l.name}</td>
                                        <td>{l.owner}{l.clone ? <span className="gdbg-sub">{i18nT('克隆体')}</span> : null}</td>
                                        <td className="num">{l.length.toLocaleString()}</td>
                                        <td className="num">{l.chars.toLocaleString()}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            )}
        </>
    );
};

export default Memory;
