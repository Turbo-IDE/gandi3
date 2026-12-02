/**
 * .gtrace：一段录制存成文件、从文件读回来、拿一段当基线做对比。
 *
 * 文件就是 session 里那四组记录加上翻译好的文字（块 / 脚本 / 角色名）—— 读回来的
 * 时候作品可能已经改了甚至不是这一个，文字得跟着记录走。
 */
import {engine} from '@/vm/engine';
import type {DebugSession} from './session';
import type {Finding} from './rules';
import {t as i18nT} from '@/i18n';

export interface Trace {
    version: 1;
    app: 'gandi3';
    createdAt: string;
    project: string;
    level: number;
    frames: DebugSession['frames'];
    threads: DebugSession['threads'];
    blocks: DebugSession['blocks'];
    events: DebugSession['events'];
    threadInfo: DebugSession['threadInfo'];
    blockOpcodes: DebugSession['blockOpcodes'];
    targets: DebugSession['targets'];
    texts: Record<string, string>;
    scripts: Record<string, string>;
    findings: Finding[];
}

const projectName = (): string => {
    const title = document.title.replace(/\s*[-–|].*$/, '').trim();
    return title || i18nT('作品');
};

const stamp = (d: Date): string => {
    const p = (n: number): string => String(n).padStart(2, '0');
    return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
};

export const buildTrace = (s: DebugSession, findings: Finding[]): Trace => {
    const texts: Record<string, string> = {};
    const scripts: Record<string, string> = {};
    for (const b of s.blocks) {
        if (!(b.blockId in texts)) {
            texts[b.blockId] = s.blockText(b.blockId, b.targetId);
        }
    }
    for (const t of s.threads) {
        if (!(t.topBlockId in scripts)) {
            scripts[t.topBlockId] = s.scriptText(t.topBlockId, t.targetId);
            texts[t.topBlockId] = s.blockText(t.topBlockId, t.targetId);
        }
    }
    for (const f of findings) {
        if (f.blockId && !(f.blockId in texts)) {
            texts[f.blockId] = s.blockText(f.blockId, f.targetId);
        }
    }
    return {
        version: 1, app: 'gandi3', createdAt: new Date().toISOString(), project: projectName(), level: s.level,
        frames: s.frames, threads: s.threads, blocks: s.blocks, events: s.events,
        threadInfo: s.threadInfo, blockOpcodes: s.blockOpcodes, targets: s.targets, texts, scripts, findings
    };
};

export const downloadTrace = (trace: Trace): void => {
    const blob = new Blob([JSON.stringify(trace)], {type: 'application/json'});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `${trace.project}-${stamp(new Date(trace.createdAt))}.gtrace`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(a.href), 2000);
};

export const parseTrace = (text: string): Trace => {
    const t = JSON.parse(text);
    if (!t || t.version !== 1 || !Array.isArray(t.frames) || !Array.isArray(t.threads)) {
        throw new Error(i18nT('不是 Gandi 的录制文件'));
    }
    return t as Trace;
};

/** 弹文件选择框，选了就读。取消返回 null。 */
export const pickTraceFile = (): Promise<Trace | null> => new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.gtrace,application/json';
    input.style.display = 'none';
    input.dataset.gdbg = 'trace';
    input.onchange = async () => {
        const f = input.files && input.files[0];
        input.remove();
        if (!f) {
            resolve(null);
            return;
        }
        try {
            resolve(parseTrace(await f.text()));
        } catch (e) {
            window.alert(i18nT('读不了这个文件：{message}', {message: (e as Error).message}));
            resolve(null);
        }
    };
    document.body.appendChild(input);
    input.click();
});

/* ---- 基线 -------------------------------------------------------------- */

export interface Baseline {
    label: string;
    avgStep: number;
    avgDraw: number;
    frames: number;
    /** 线程键（角色名|顶层块）→ 每帧毫秒 */
    threads: Record<string, number>;
    /** 块 id → 每帧毫秒 */
    blocks: Record<string, number>;
}

let baseline: Baseline | null = null;
const listeners = new Set<() => void>();

export const getBaseline = (): Baseline | null => baseline;
export const onBaseline = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};
export const setBaseline = (b: Baseline | null): void => {
    baseline = b;
    for (const fn of [...listeners]) {
        fn();
    }
};

export const baselineFrom = (s: DebugSession, label: string): Baseline => {
    const range = s.lastFrames(s.keepFrames);
    const frames = s.framesIn(range);
    const threads: Record<string, number> = {};
    for (const t of s.threadSummaries(range)) {
        threads[t.key] = t.avg;
    }
    const blocks: Record<string, number> = {};
    for (const b of s.blockSummaries(range)) {
        blocks[b.blockId] = b.avg;
    }
    return {
        label,
        avgStep: frames.length ? frames.reduce((a, f) => a + f.step, 0) / frames.length : 0,
        avgDraw: frames.length ? frames.reduce((a, f) => a + f.draw, 0) / frames.length : 0,
        frames: frames.length,
        threads, blocks
    };
};

export const currentProjectName = projectName;
void engine;
