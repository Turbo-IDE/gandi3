/**
 * 数字变量下面那条最近 60 秒的小曲线。只在这一项被选中时采样（每 100ms 一个点），换一项就重来，
 * 不选的变量一个点都不记。画在一张 canvas 上，不经过 React。
 */
import React, {useEffect, useRef, useState} from 'react';
import {t} from '@/i18n';
import {onTick, TICK_MS} from './tick';
import {isNumeric, toNumber} from './source';

const WINDOW_MS = 60000;
const CAP = Math.ceil(WINDOW_MS / TICK_MS) + 2;

const token = (name: string, fallback: string): string =>
    getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

const fmt = (x: number): string => (Number.isInteger(x) ? x.toLocaleString() : x.toLocaleString(undefined, {maximumFractionDigits: 3}));

const Trend: React.FC<{read: () => unknown; resetKey: string}> = ({read, resetKey}) => {
    const canvas = useRef<HTMLCanvasElement>(null);
    const [range, setRange] = useState<{min: number; max: number} | null>(null);
    const readRef = useRef(read);
    readRef.current = read;
    useEffect(() => {
        const times = new Float64Array(CAP);
        const values = new Float64Array(CAP);
        let head = 0;
        let size = 0;
        let colours: {line: string; grid: string} | null = null;
        let shown = '';
        const draw = (): void => {
            const el = canvas.current;
            if (!el) {
                return;
            }
            const dpr = window.devicePixelRatio || 1;
            const w = Math.max(1, Math.round(el.clientWidth * dpr));
            const h = Math.max(1, Math.round(el.clientHeight * dpr));
            if (el.width !== w || el.height !== h) {
                el.width = w;
                el.height = h;
            }
            const ctx = el.getContext('2d');
            if (!ctx) {
                return;
            }
            colours ??= {line: token('--g-accent', '#4c97ff'), grid: token('--g-line', 'rgba(255,255,255,0.1)')};
            ctx.clearRect(0, 0, w, h);
            if (size === 0) {
                return;
            }
            let min = Infinity;
            let max = -Infinity;
            for (let k = 0; k < size; k++) {
                const v = values[(head - size + k + CAP) % CAP];
                if (Number.isFinite(v)) {
                    min = Math.min(min, v);
                    max = Math.max(max, v);
                }
            }
            if (!Number.isFinite(min)) {
                return;
            }
            const label = `${min}|${max}`;
            if (label !== shown) {
                shown = label;
                setRange({min, max});
            }
            const span = max - min || 1;
            const now = performance.now();
            const pad = 3 * dpr;
            ctx.strokeStyle = colours.grid;
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(0, h - 0.5);
            ctx.lineTo(w, h - 0.5);
            ctx.stroke();
            ctx.strokeStyle = colours.line;
            ctx.lineWidth = 1.5 * dpr;
            ctx.lineJoin = 'round';
            ctx.beginPath();
            let started = false;
            for (let k = 0; k < size; k++) {
                const i = (head - size + k + CAP) % CAP;
                const v = values[i];
                if (!Number.isFinite(v)) {
                    started = false;
                    continue;
                }
                const x = w - ((now - times[i]) / WINDOW_MS) * w;
                const y = pad + (1 - (v - min) / span) * (h - pad * 2);
                if (started) {
                    ctx.lineTo(x, y);
                } else {
                    ctx.moveTo(x, y);
                    started = true;
                }
            }
            ctx.stroke();
        };
        const sample = (): void => {
            const v = readRef.current();
            times[head] = performance.now();
            values[head] = isNumeric(v) ? toNumber(v) : NaN;
            head = (head + 1) % CAP;
            size = Math.min(CAP, size + 1);
            draw();
        };
        sample();
        setRange(null);
        return onTick(sample);
    }, [resetKey]);
    return (
        <div className="gdp-trend">
            <canvas ref={canvas} />
            <div className="gdp-trend-meta">
                <span>{t('最近 60 秒')}</span>
                {range ? <span>{t('最小 {min} · 最大 {max}', {min: fmt(range.min), max: fmt(range.max)})}</span> : null}
            </div>
        </div>
    );
};

export default Trend;
