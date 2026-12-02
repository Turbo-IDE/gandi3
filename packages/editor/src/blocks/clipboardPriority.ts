/**
 * Ctrl+V 的时候，是积木库自己的剪贴板说了算，还是系统剪贴板里的 DSL 文本说了算。
 *
 * 在页面里复制积木，系统剪贴板里同时放进了对应的 DSL（见 copyText），所以粘贴时
 * 两边是同一份东西：这时必须走积木库自己的粘贴，不能把文本再编译一遍 —— 那会换掉
 * 积木 id、丢掉排布里的细节。反过来，用户随后在别处（聊天、网页）复制了一段 DSL，
 * 系统剪贴板更新，就该按文本贴。
 *
 * 页面读不到系统剪贴板什么时候被换过，只能从旁证推断：
 *   1. 剪贴板里的文本正是我们上一次写进去的 —— 一定是积木库的；
 *   2. 复制之后页面一直没失去过焦点，用户没有机会去别处复制 —— 还是积木库的
 *      （复制积木的开关关了、选择太大没写文本时，靠的就是这一条）；
 *   3. 其余情况（复制后切走又回来，文本不是我们写的）：系统剪贴板更新，按文本贴。
 * 用户自己点「复制为 DSL」是明确的文本复制，直接让文本赢。
 */

const normalize = (text: string): string => text.replace(/\r\n?/g, '\n').trim();

export interface ClipboardPriority {
    /** 积木库复制了积木；text 是同时写进系统剪贴板的 DSL（没写就是 null）。 */
    noteInternalCopy(text: string | null): void;
    /** 用户明确把一段文本放进了系统剪贴板（复制为 DSL），积木库的那份不再优先。 */
    noteSystemText(): void;
    /** 页面失去了焦点或被切走：系统剪贴板可能已经被别处改过。 */
    noteFocusLost(): void;
    /** 这次粘贴该走积木库自己的剪贴板吗。 */
    internalWins(systemText: string): boolean;
}

export const createClipboardPriority = (): ClipboardPriority => {
    let internal: {text: string | null} | null = null;
    let blurred = false;
    return {
        noteInternalCopy(text) {
            internal = {text: text === null ? null : normalize(text)};
            blurred = false;
        },
        noteSystemText() {
            internal = null;
            blurred = false;
        },
        noteFocusLost() {
            if (internal) blurred = true;
        },
        internalWins(systemText) {
            if (!internal) return false;
            if (internal.text !== null && normalize(systemText) === internal.text) return true;
            return !blurred;
        }
    };
};

export const clipboardPriority = createClipboardPriority();
