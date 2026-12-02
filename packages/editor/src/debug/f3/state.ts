/**
 * F3 调试信息此刻的状态：开没开、在不在编辑、几个开关。不存盘（下次打开编辑器是关着的）。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface F3State {
    open: boolean;
    edit: boolean;
    /** Shift + F3：耗时分析环形图 */
    ring: boolean;
    /** F3 + B：碰撞框 */
    boxes: boolean;
    /** F3 + C：克隆体编号 */
    cloneIds: boolean;
    /** F3 + G：坐标网格 */
    grid: boolean;
    /** F3 + Q：组合键列表 */
    keys: boolean;
    /** F3 + L 锁定的那个 target */
    locked: Any;
    /** 编辑模式里最后点选的那一行（右边「这一行」的设置跟着它） */
    selected: string | null;
    /** 编辑模式里选中的所有行（Shift / Ctrl 多选） */
    sel: string[];
    /** 在叠加层上点了一行就加一（右边那块据此切到「这一行」） */
    rowClick: number;
    /** 正拖着东西进来（变量积木、报告积木、数据源里的项）：叠加层临时把全部内容摊开、两栏显示落点 */
    dropping: boolean;
    /** 编辑模式里开着的弹层 */
    panel: null | 'picker' | 'look';
    /** 添加一行时加在哪一行后面（picker 用） */
    addAfter: string | null;
    addSide: 'l' | 'r';
}

export const state: F3State = {
    open: false, edit: false, ring: false, boxes: false, cloneIds: false, grid: false, keys: false,
    locked: null, selected: null, sel: [], rowClick: 0, dropping: false, panel: null, addAfter: null, addSide: 'l'
};

let version = 0;
const listeners = new Set<() => void>();

export const stateVersion = (): number => version;

export const onState = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

export const setState = (patch: Partial<F3State>): void => {
    Object.assign(state, patch);
    version++;
    for (const fn of [...listeners]) fn();
};
