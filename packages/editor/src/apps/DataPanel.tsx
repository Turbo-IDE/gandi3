import React, {useCallback, useEffect, useMemo, useState} from 'react';
import {engine} from '@/vm/engine';
import {toast} from '@/ui/toast';
import DisabledOverlay from './DisabledOverlay';
import './apps.css';
import {t as i18nT, tm} from '@/i18n';

/**
 * 数据管理。
 *
 * 作品里所有的变量和列表，摊平在一张表里 —— 哪个角色的、什么类型、现在是多少，
 * 都能当场改。
 *
 * 这在原版和 2.0 里都是没有的：变量只能在积木栏里一个一个看，列表要么在舞台上
 * 开监视器，要么根本看不见。作品一大，「那个存档变量现在到底是几」是个纯靠猜的
 * 问题。云变量尤其如此 —— 它是作品和服务器之间的接口，调试的时候最需要看见。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface Row {
    id: string;
    name: string;
    kind: 'scalar' | 'list' | 'cloud';
    /** 哪个角色的；舞台上的是全局的。 */
    owner: string;
    ownerId: string;
    global: boolean;
    value: string;
    /** 列表有几项。 */
    length: number | null;
}

const readRows = (): Row[] => {
    const runtime = engine.vm.runtime as Any;
    const targets = (runtime?.targets ?? []).filter((t: Any) => t.isOriginal);
    const rows: Row[] = [];
    for (const target of targets) {
        const owner = target.isStage ? i18nT('全局') : String(target.sprite?.name ?? '');
        for (const id of Object.keys(target.variables ?? {})) {
            const variable = target.variables[id];
            const isList = variable.type === 'list';
            rows.push({
                id,
                name: String(variable.name),
                kind: variable.isCloud ? 'cloud' : isList ? 'list' : 'scalar',
                owner,
                ownerId: String(target.id),
                global: !!target.isStage,
                value: isList
                    ? (variable.value ?? []).join(', ')
                    : String(variable.value ?? ''),
                length: isList ? (variable.value ?? []).length : null
            });
        }
    }
    /*
     * 排序：云变量在最前，然后全局，然后按角色。
     *
     * 云变量最少也最要紧 —— 它们是作品和外面的接口，找它们的次数比找一个循环
     * 计数器多得多。
     */
    return rows.sort((a, b) => {
        const rank = (r: Row): number => (r.kind === 'cloud' ? 0 : r.global ? 1 : 2);
        return rank(a) - rank(b) ||
            a.owner.localeCompare(b.owner) ||
            a.name.localeCompare(b.name);
    });
};

const KIND_LABEL: Record<Row['kind'], string> = {
    cloud: tm('云变量'),
    list: tm('列表'),
    scalar: tm('变量')
};

const DataInner: React.FC = () => {
    const [rows, setRows] = useState<Row[]>(() => readRows());
    const [filter, setFilter] = useState('');
    const [editing, setEditing] = useState<string | null>(null);
    const [draft, setDraft] = useState('');

    const refresh = useCallback(() => setRows(readRows()), []);

    /*
     * 跟着作品变。
     *
     * 变量的增删走 targetsUpdate，值的变化在作品跑起来的时候每一帧都在动 ——
     * 所以值这一列是定时拉的，而不是订阅每一次写入：一秒四次足够看清楚，而每次
     * 写入都重渲染会把一个在跑的作品拖慢。
     */
    useEffect(() => {
        const timer = window.setInterval(refresh, 250);
        engine.vm.on('targetsUpdate', refresh);
        return () => {
            window.clearInterval(timer);
            engine.vm.off('targetsUpdate', refresh);
        };
    }, [refresh]);

    const shown = useMemo(() => {
        const needle = filter.trim().toLowerCase();
        if (!needle) {
            return rows;
        }
        return rows.filter(r =>
            r.name.toLowerCase().includes(needle) ||
            r.owner.toLowerCase().includes(needle));
    }, [rows, filter]);

    const commit = (row: Row): void => {
        const target = engine.vm.runtime.getTargetById(row.ownerId) as Any;
        const variable = target?.variables?.[row.id];
        if (!variable) {
            toast.warn('这个变量已经不在了');
            setEditing(null);
            return;
        }
        if (row.kind === 'list') {
            // 逗号分隔是列表最直观的写法，也是监视器上显示的样子。
            variable.value = draft.split(',').map(s => s.trim());
        } else {
            // 能当数字看的就存成数字：Scratch 的比较对「5」和 5 是有分别的。
            const asNumber = Number(draft);
            variable.value = draft.trim() !== '' && Number.isFinite(asNumber)
                ? asNumber : draft;
        }
        setEditing(null);
        refresh();
    };

    const counts = useMemo(() => ({
        cloud: rows.filter(r => r.kind === 'cloud').length,
        list: rows.filter(r => r.kind === 'list').length,
        scalar: rows.filter(r => r.kind === 'scalar').length
    }), [rows]);

    return (
        <div className="app-panel">
            <header className="app-head">
                <div>
                    <h2>{i18nT('数据管理')}</h2>
                    <p>
                        {counts.cloud
                            ? i18nT('{scalar} 个变量 · {list} 个列表 · {cloud} 个云变量', {
                                scalar: counts.scalar, list: counts.list, cloud: counts.cloud
                            })
                            : i18nT('{scalar} 个变量 · {list} 个列表', {
                                scalar: counts.scalar, list: counts.list
                            })}
                    </p>
                </div>
                <input
                    className="app-search"
                    placeholder={i18nT('找变量…')}
                    value={filter}
                    onChange={e => setFilter(e.target.value)}
                    onKeyDown={e => e.stopPropagation()}
                />
            </header>

            <div className="app-scroll">
                {shown.length === 0 ? (
                    <div className="app-empty">
                        <span className="app-empty-icon">📦</span>
                        <p>{rows.length === 0 ? i18nT('此作品尚无变量。') : i18nT('无匹配项。')}</p>
                    </div>
                ) : (
                    <table className="dm-table">
                        <thead>
                            <tr>
                                <th>{i18nT('名字')}</th>
                                <th>{i18nT('类型')}</th>
                                <th>{i18nT('属于')}</th>
                                <th>{i18nT('值')}</th>
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map(row => (
                                <tr key={`${row.ownerId}:${row.id}`}>
                                    <td className="dm-name">{row.name}</td>
                                    <td>
                                        <span className={`dm-kind is-${row.kind}`}>
                                            {KIND_LABEL[row.kind]}
                                        </span>
                                    </td>
                                    <td className="dm-owner">{row.owner}</td>
                                    <td
                                        className="dm-value"
                                        onDoubleClick={() => {
                                            setEditing(`${row.ownerId}:${row.id}`);
                                            setDraft(row.value);
                                        }}
                                        title={i18nT('双击编辑')}
                                    >
                                        {editing === `${row.ownerId}:${row.id}` ? (
                                            <input
                                                autoFocus
                                                value={draft}
                                                onChange={e => setDraft(e.target.value)}
                                                onBlur={() => commit(row)}
                                                onKeyDown={e => {
                                                    e.stopPropagation();
                                                    if (e.key === 'Enter') {
                                                        commit(row);
                                                    }
                                                    if (e.key === 'Escape') {
                                                        setEditing(null);
                                                    }
                                                }}
                                            />
                                        ) : (
                                            <>
                                                <span>{row.value || i18nT('（空）')}</span>
                                                {row.length !== null ? (
                                                    <span className="dm-len">
                                                        {i18nT('{length} 项', {length: row.length})}
                                                    </span>
                                                ) : null}
                                            </>
                                        )}
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </div>
        </div>
    );
};

const DataPanel: React.FC = () => (
    <DisabledOverlay label={i18nT('数据管理开发中')}>
        <DataInner />
    </DisabledOverlay>
);

export default DataPanel;
