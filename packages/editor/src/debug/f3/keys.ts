/**
 * F3 和它的组合键，照 Minecraft：F3 单按开关；按住 F3 再按别的键是组合，组合不触发开关。
 *
 * 键位在 ui/keymap 的表里（「调试信息」一组，设置 › 快捷键里能改）：组合键那几条只记后按的那个键，
 * 前面那个跟着「打开 / 关闭调试信息」走。
 *
 * 挂在窗口的**捕获阶段**、并且 stopImmediatePropagation：舞台把键交给作品的监听在 document 上
 * （stage/stageInput），这样拦下的键作品收不到（「当按下任意键」也收不到），叠加层关着时 F3 本身
 * 同样拦下。焦点在输入框里时不拦（那时 F3 归浏览器的「查找下一个」）。画中画的窗口另装一份。
 */
import {allCommands, comboFor, comboOf, readable, typing, type Command} from '@/ui/keymap';
import {t} from '@/i18n';

export type ChordAction =
    | 'page1' | 'page2' | 'page3' | 'page4' | 'edit' | 'boxes' | 'cloneIds' | 'grid'
    | 'pause' | 'step' | 'lock' | 'copy' | 'keys';

export interface KeyHandlers {
    toggle: () => void;
    profile: () => void;
    chord: (action: ChordAction) => void;
    /** F3 按住时按了数字 5–9（第 5 页以后没有单独的键位） */
    page: (index: number) => void;
    /** 编辑模式里按 Esc */
    escape: () => boolean;
    /** 编辑模式里的 Delete、Ctrl + Z / Y；接住了返回 true */
    editKey: (e: KeyboardEvent) => boolean;
}

const TOGGLE = 'debug.f3.toggle';
const PROFILE = 'debug.f3.profile';

const chordCommands = (): Command[] => allCommands().filter(c => c.chord === TOGGLE);

/** 组合键一览（F3 + Q 和设置里用）：按键写法和说明。 */
export const chordList = (): {keys: string; label: string}[] => {
    const hold = comboFor(TOGGLE);
    const out = [
        {keys: readable(hold), label: t('打开 / 关闭调试信息')},
        {keys: readable(comboFor(PROFILE)), label: t('耗时分析')}
    ];
    for (const c of chordCommands()) {
        const key = comboFor(c.id);
        if (key) out.push({keys: `${readable(hold)} + ${readable(key)}`, label: t(c.label)});
    }
    return out;
};

/** 按住的那个键的主键（`f3`）和要按着的修饰键。 */
const holdKey = (): {key: string; mods: string} => {
    const combo = comboFor(TOGGLE);
    const parts = combo.split('+');
    const key = parts.pop() || '';
    return {key, mods: parts.join('+')};
};

const modsOf = (e: KeyboardEvent): string => {
    const parts: string[] = [];
    if (e.ctrlKey) parts.push('ctrl');
    if (e.altKey) parts.push('alt');
    if (e.shiftKey) parts.push('shift');
    if (e.metaKey) parts.push('meta');
    return parts.join('+');
};

const installed = new Map<Window, () => void>();

/**
 * 装到一扇窗上（主窗口、画中画窗口各一次）。返回卸载函数。
 * @param win 窗口
 * @param handlers 各个键做什么
 * @param enabled 此刻要不要拦（播放器里不拦）
 */
export const installKeys = (win: Window, handlers: KeyHandlers, enabled: () => boolean): (() => void) => {
    const existing = installed.get(win);
    if (existing) return existing;
    let held = false;
    let used = false;
    /** 按下时拦了的键，松开时也拦 */
    const swallowed = new Set<string>();

    const swallow = (e: KeyboardEvent): void => {
        e.preventDefault();
        e.stopImmediatePropagation();
    };

    const recording = (): boolean => Boolean(win.document.querySelector('.keymap-combo.is-recording'));

    const onDown = (e: KeyboardEvent): void => {
        if (!enabled() || recording()) return;
        if (typing(e.target)) {
            held = false;
            return;
        }
        const key = e.key.toLowerCase();
        const hold = holdKey();
        if (key === 'escape' && handlers.escape()) {
            swallow(e);
            return;
        }
        if (!held && handlers.editKey(e)) {
            swallow(e);
            return;
        }
        if (key === hold.key) {
            swallow(e);
            if (e.repeat) return;
            const combo = comboOf(e);
            if (combo === comboFor(PROFILE)) {
                handlers.profile();
                held = false;
                return;
            }
            if (modsOf(e) === hold.mods) {
                held = true;
                used = false;
            }
            return;
        }
        if (!held) {
            // Shift + F3 这类改成了别的单键组合时也认
            if (comboOf(e) === comboFor(PROFILE)) {
                swallow(e);
                handlers.profile();
            }
            return;
        }
        // 按住 F3 时按的别的键
        used = true;
        const combo = comboOf(e);
        const hit = chordCommands().find(c => comboFor(c.id) && comboFor(c.id) === combo);
        if (hit) {
            swallow(e);
            swallowed.add(e.code);
            if (!e.repeat) handlers.chord(hit.id.slice('debug.f3.'.length) as ChordAction);
            return;
        }
        if (/^[5-9]$/.test(combo)) {
            swallow(e);
            swallowed.add(e.code);
            if (!e.repeat) handlers.page(Number(combo) - 1);
        }
    };

    const onUp = (e: KeyboardEvent): void => {
        if (!enabled()) return;
        const key = e.key.toLowerCase();
        if (swallowed.has(e.code)) {
            swallowed.delete(e.code);
            swallow(e);
            return;
        }
        if (key === holdKey().key && !recording()) {
            if (typing(e.target) && !held) return;
            swallow(e);
            const wasHeld = held;
            held = false;
            if (wasHeld && !used) handlers.toggle();
        }
    };

    const onBlur = (): void => {
        held = false;
        swallowed.clear();
    };

    win.addEventListener('keydown', onDown, true);
    win.addEventListener('keyup', onUp, true);
    win.addEventListener('blur', onBlur);
    const off = (): void => {
        win.removeEventListener('keydown', onDown, true);
        win.removeEventListener('keyup', onUp, true);
        win.removeEventListener('blur', onBlur);
        installed.delete(win);
    };
    installed.set(win, off);
    return off;
};
