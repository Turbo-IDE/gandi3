/**
 * 从别处打开设置对话框，并直接落到某一节。
 *
 * 对话框的开关是 App 的局部状态，别的地方够不着。舞台上那枚帧率角标、以后可能还有
 * 别的提示，都需要「点一下就去改」——与其把状态提到全局，不如就一个事件：谁想开谁喊，
 * App 听见了自己开。
 */

type Section = 'general' | 'client' | 'project' | 'keymap' | 'debug' | 'plugins' | 'cli' | 'about' | `plugin:${string}`;

const listeners = new Set<(section?: Section) => void>();

/**
 * 页内的某一块，比如「AI」页里的「本机 MCP」。对话框打开时取走一次（takeSettingsAnchor），
 * 那一页自己滚过去。单独存一份而不是塞进 section：App 那边的监听只认 section。
 */
let anchor: string | null = null;

export const takeSettingsAnchor = (): string | null => {
    const found = anchor;
    anchor = null;
    return found;
};

export const openSettings = (section?: Section, sub?: string): void => {
    anchor = sub ?? null;
    for (const fn of [...listeners]) {
        fn(section);
    }
};

export const onOpenSettings = (fn: (section?: Section) => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export type {Section as SettingsSection};
