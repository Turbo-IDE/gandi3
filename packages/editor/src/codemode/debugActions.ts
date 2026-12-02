import type {editor, IDisposable} from 'monaco-editor';

export interface CodeDebugger {
    pausedAt?: {blockId?: string} | null;
    resume(): void;
    pauseAll(): void;
    step(mode: 'into' | 'over' | 'out'): void;
}
/** Monaco 自己消费函数键，避免 TEXTAREA 被面板的全局键监听排除。 */
export const registerCodeDebugActions = (
    view: editor.IStandaloneCodeEditor,
    monaco: typeof import('monaco-editor'),
    current: () => CodeDebugger | null | undefined,
    active: () => boolean,
    labels: {toggle: string; into: string; over: string; out: string}
): IDisposable[] => {
    const run = (mode: 'toggle' | 'into' | 'over' | 'out'): void => {
        const debug = current();
        if (!active() || !debug) return;
        if (mode === 'toggle') {
            if (debug.pausedAt) debug.resume(); else debug.pauseAll();
        } else if (debug.pausedAt?.blockId) debug.step(mode);
    };
    return [
        {mode: 'toggle' as const, key: monaco.KeyCode.F8},
        {mode: 'into' as const, key: monaco.KeyCode.F9},
        {mode: 'over' as const, key: monaco.KeyCode.F10},
        {mode: 'out' as const, key: monaco.KeyMod.Shift | monaco.KeyCode.F9}
    ].map(({mode, key}) => view.addAction({id: `gandi.dsl.debug.${mode}`, label: labels[mode],
        keybindings: [key], run: () => run(mode)}));
};
