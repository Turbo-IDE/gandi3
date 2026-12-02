/**
 * 「跳到某个文件的某一处」：在文件中搜索点结果、以后别的跳转都走这里。
 *
 * 调用的人先打开文件（预览或钉住），编辑器可能还没挂上，所以请求先记下来，
 * 编辑器挂上 model 后取走；已经挂着的编辑器订阅后立刻跳。请求几秒后过期。
 */

export interface GotoRequest {
    fileId: string;
    /** 都从 1 起。 */
    line: number;
    column: number;
    /** 要高亮的字符数，0 = 只放光标。 */
    length: number;
}

const EXPIRE_MS = 8000;
const pending = new Map<string, {request: GotoRequest; at: number}>();
const listeners = new Set<(fileId: string) => void>();

export const requestGoto = (request: GotoRequest): void => {
    pending.set(request.fileId, {request, at: Date.now()});
    for (const fn of listeners) {
        fn(request.fileId);
    }
};

/** 取走这个文件的请求（读即清）；没有或过期了给 null。 */
export const takeGoto = (fileId: string): GotoRequest | null => {
    const hit = pending.get(fileId);
    pending.delete(fileId);
    return hit && Date.now() - hit.at < EXPIRE_MS ? hit.request : null;
};

export const onGoto = (fn: (fileId: string) => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/*
 * 最近拿过焦点的编辑器：在文件中搜索要拿它选中的文字预填。只记一个读取函数，不拿编辑器本身，
 * 别的模块就不必认识 Monaco。
 */
let selectionReader: (() => string) | null = null;

export const setSelectionReader = (fn: (() => string) | null): void => {
    selectionReader = fn;
};

/** 编辑器里此刻选中的文字（单行、不太长的才算，多行选区不当搜索词）。 */
export const selectedSearchText = (): string => {
    const text = selectionReader?.() ?? '';
    return text && !/[\r\n]/.test(text) && text.length <= 200 ? text : '';
};
