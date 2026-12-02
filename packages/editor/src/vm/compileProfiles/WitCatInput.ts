/**
 * 「白猫的输入框」（WitCatInput）的编译配置。
 *
 * 作品常在每帧里调「创建或修改文本框」，好让文本框跟着角色走。扩展每次调用都把这个文本框
 * 删掉、重建、再把十四个样式属性写一遍：它判断「类型变了没有」用的是 `s.tagName !== t.type`，
 * tagName 是大写的 INPUT，菜单给的是小写的 input，永远不相等。于是每调一次就是一次 DOM 增删加
 * 一整轮样式失效：小猫派对每帧调八次，120 帧时浏览器每秒光重算样式就是 126 ms，主线程跑满。
 *
 * 替身只接一种情况：和上一次这个 id 的参数一模一样（连舞台尺寸、画布显示宽度都算进去 —— 自适应
 * 字号读的是它），文本框还在原处，内容还是上次写进去的（用户没打字），也不在焦点上。这时扩展
 * 重建出来的东西和现在这个完全一样，不重建也就看不出区别。别的情况一律交还扩展。
 * fastGuard 核对 createinput 的源码哈希，扩展更新了就退回普通调用。
 */

type Args = Record<string, unknown>;
type Block = (args: Args, util: unknown) => unknown;
interface Ext {
    canvas: () => HTMLCanvasElement | null;
    inputParent: () => HTMLElement | null;
    runtime: {stageWidth: number; stageHeight: number};
    adaptive: boolean;
}

/** 每个扩展实例记着各 id 上一次的参数，和那一次之后文本框应有的内容。 */
const last = new WeakMap<object, Map<string, {key: string; el: Element; value: string; placeholder: string}>>();

const KEYS = ['type', 'id', 'x', 'y', 'width', 'height', 'text', 'texts', 'size', 'color'];

const createinput = (args: Args, util: unknown, extension: unknown, block: Block): unknown => {
    const ext = extension as Ext;
    const id = String(args.id);
    const canvas = ext.canvas();
    const parent = ext.inputParent();
    let seen = last.get(ext);
    if (!seen) {
        seen = new Map();
        last.set(ext, seen);
    }
    const key = KEYS.map(k => String(args[k])).join('\u0000') + '\u0000' + ext.runtime.stageWidth + 'x' +
        ext.runtime.stageHeight + '\u0000' + (ext.adaptive && canvas ? canvas.style.width : '');
    const prev = seen.get(id);
    if (prev && prev.key === key && canvas && parent) {
        const el = document.getElementById(`WitCatInput${id}`);
        if (el === prev.el && el.parentElement === parent && el !== document.activeElement &&
            (el as HTMLInputElement).value === prev.value && (el as HTMLInputElement).placeholder === prev.placeholder) {
            return undefined;
        }
    }
    const result = block(args, util);
    const el = document.getElementById(`WitCatInput${id}`);
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        seen.set(id, {key, el, value: el.value, placeholder: el.placeholder});
    } else {
        seen.delete(id);
    }
    return result;
};

/** 写替身时 createinput 的源码（FNV-1a 哈希）。 */
const KNOWN = '21e2ef44';

const fnv = (s: string): string => {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
    return h.toString(16);
};

const fastGuard = (ext: unknown): boolean => {
    const f = ext && (ext as Record<string, unknown>).createinput;
    return typeof f === 'function' && fnv(f.toString()) === KNOWN;
};

export default {
    id: 'WitCatInput',
    fastGuard,
    blocks: {
        createinput: {sync: true, fast: createinput}
    }
};
