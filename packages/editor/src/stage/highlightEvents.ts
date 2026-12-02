/**
 * 「在舞台上指一下这个角色」：角色栏里点了一个角色，舞台上它所在的地方闪一下框。
 *
 * 和原版 Scratch 一样只由用户的点选触发，不跟着 VM 的编辑目标走：载入作品、切场景、
 * 脚本里换角色时编辑目标也会变，那些时候没人在找这个角色，闪框只是打扰。
 */

type Listener = (targetId: string) => void;

const listeners = new Set<Listener>();

export const highlightTarget = (targetId: string): void => {
    for (const fn of listeners) {
        fn(targetId);
    }
};

export const onHighlightTarget = (fn: Listener): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};
