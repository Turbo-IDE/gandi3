/**
 * 桌面版自动更新在界面上要用的几样小东西：订阅状态的 hook、更新日志的显示、字节数格式化。
 * 编辑器里的更新弹窗（ui/DesktopUpdateDialog.tsx）和桌面版项目管理器共用，所以这里不放任何界面文案。
 */
import React, {useEffect, useState} from 'react';
import type {HostDesktopUpdate, HostDesktopUpdateState} from './mode';

/** 跟着原生那边的更新状态走；没有更新能力时是 null。 */
export const useDesktopUpdate = (bridge: HostDesktopUpdate | null | undefined): HostDesktopUpdateState | null => {
    const [state, setState] = useState<HostDesktopUpdateState | null>(null);
    useEffect(() => {
        if (!bridge) return undefined;
        let alive = true;
        const off = bridge.onState(s => { if (alive) setState(s); });
        void bridge.getState().then(s => { if (alive) setState(s); }).catch(() => undefined);
        return () => {
            alive = false;
            off();
        };
    }, [bridge]);
    return state;
};

export const formatBytes = (n: number | null | undefined): string => {
    if (!n || n < 0) return '0 MB';
    if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(n >= 100 * 1024 * 1024 ? 0 : 1)} MB`;
    return `${Math.max(1, Math.round(n / 1024))} KB`;
};

/** 下载进度 0–1；不知道总大小时是 null。 */
export const progressRatio = (state: HostDesktopUpdateState | null): number | null => {
    const p = state?.progress;
    if (!p || !p.total) return null;
    return Math.max(0, Math.min(1, p.downloaded / p.total));
};

/*
 * 更新日志是 Markdown，这里只认标题、列表和段落，其余按纯文本显示（不插 HTML）。
 * 惯例写法：第一行「x.y.z 更新内容包括：」，下面每条「- 一句话」。
 */
export const Changelog: React.FC<{text: string; className?: string}> = ({text, className}) => {
    const blocks: React.ReactNode[] = [];
    let list: string[] | null = null;
    const flush = (): void => {
        if (list && list.length) {
            blocks.push(<ul key={blocks.length}>{list.map((item, i) => <li key={i}>{item}</li>)}</ul>);
        }
        list = null;
    };
    for (const raw of text.replace(/\r\n/g, '\n').split('\n')) {
        const line = raw.trim();
        if (!line) {
            flush();
            continue;
        }
        const item = line.match(/^[-*+]\s+(.*)$/);
        if (item) {
            (list ??= []).push(item[1].replace(/\*\*(.+?)\*\*/g, '$1').replace(/`(.+?)`/g, '$1'));
            continue;
        }
        flush();
        const heading = /^#+\s*/.test(line);
        const body = line.replace(/^#+\s*/, '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/`(.+?)`/g, '$1');
        blocks.push(heading ? <p key={blocks.length} className="is-heading">{body}</p> : <p key={blocks.length}>{body}</p>);
    }
    flush();
    return <div className={className}>{blocks}</div>;
};
