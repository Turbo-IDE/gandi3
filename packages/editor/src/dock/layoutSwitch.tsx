import React, {useEffect, useState} from 'react';
import {createPortal} from 'react-dom';
import type {DockApi} from './DockContext';
import type {DockLayout} from './model';
import {loadLayouts, saveAll} from './layouts';
import LayoutThumb from './LayoutThumb';
import {t} from '@/i18n';

/**
 * 「盲切」布局：Ctrl + ← / → 和触屏上在顶栏「布局：×××」上左右滑，都走这里。
 *
 * 只在**自己存过的**布局之间循环（两套预设不在这个圈里）；只存了一套或一套都没存时不动。切完屏幕中间
 * 短暂出现一张提示卡（示意图、名字、第几套），一秒左右淡掉 —— 盲切看不到菜单，得告诉人切到了哪。
 */

interface Hud {
    rev: number;
    name: string;
    layout: DockLayout;
    index: number;
    total: number;
}

let hud: Hud | null = null;
const hudListeners = new Set<() => void>();

const showHud = (next: Omit<Hud, 'rev'>): void => {
    hud = {...next, rev: (hud?.rev ?? 0) + 1};
    hudListeners.forEach(fn => fn());
};

/**
 * 往前 / 往后切一套自己存的布局。
 * @param dock 停靠区。
 * @param delta 1 下一套，-1 上一套。
 * @return 切了就是 true。
 */
export const stepLayout = (dock: DockApi, delta: number): boolean => {
    /*
     * 每次都重新读一遍布局表：用户随时会新建、删除、改名 —— 缓存住的话切到的可能是
     * 一个已经不存在的布局。读一次 localStorage 而已。
     */
    const {layouts, current} = loadLayouts();
    if (layouts.length < 2) {
        return false;
    }
    const at = layouts.findIndex(l => l.id === current);
    // 当前那个不在表里（用的是预设、或者刚被删了）就从头开始；往回退用 + length 再取模。
    const next = at < 0
        ? (delta > 0 ? 0 : layouts.length - 1)
        : (at + delta + layouts.length) % layouts.length;
    const entry = layouts[next];
    // 锁没锁是布局自己的一项（layout.locked），跟着这一套走
    dock.applyLayout(entry.layout);
    saveAll(layouts, entry.id);
    showHud({name: entry.name, layout: entry.layout, index: next + 1, total: layouts.length});
    return true;
};

/** 切布局时屏幕中间那张提示卡 */
export const LayoutHud: React.FC = () => {
    const [shown, setShown] = useState<Hud | null>(null);
    useEffect(() => {
        const on = (): void => setShown(hud);
        hudListeners.add(on);
        return () => {
            hudListeners.delete(on);
        };
    }, []);
    useEffect(() => {
        if (!shown) return;
        const timer = window.setTimeout(() => setShown(null), 1300);
        return () => window.clearTimeout(timer);
    }, [shown]);
    if (!shown) {
        return null;
    }
    return createPortal(
        <div key={shown.rev} className="layout-hud" role="status" aria-live="polite">
            <LayoutThumb layout={shown.layout} large />
            <span className="layout-hud-text">
                <span className="layout-hud-name">{shown.name}</span>
                <span className="layout-hud-count">{t('布局 {n} / {total}', {n: shown.index, total: shown.total})}</span>
            </span>
        </div>,
        document.body
    );
};
