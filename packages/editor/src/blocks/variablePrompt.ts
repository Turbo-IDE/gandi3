/**
 * Blockly asks for a variable's name; the editor draws the asking.
 *
 * `Blockly.prompt` is a seam left open for exactly this -- its default is
 * `window.prompt`, which is what the editor was still using: a browser dialog
 * with the page's own origin written across the top, no room for the one thing
 * the question actually needs (whether the variable belongs to every sprite or
 * to this one), and nothing to look at.
 *
 * The request is parked here and picked up by the component that draws it, the
 * same way the make-a-block form works (see customBlockBroker).  One component,
 * mounted for the life of the editor, because the asking can come from the
 * palette's buttons or from a dropdown on a block in any workspace.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

export interface Request {
    /** 起名字。作用域那一种见 `ScopeRequest`。 */
    kind?: 'name';
    /** Blockly's own wording, used when nothing better is known. */
    message: string;
    /** What to start the box with: empty for a new one, the old name for a rename. */
    defaultValue: string;
    title: string;
    /** '' for a variable, 'list' for a list, 'broadcast_msg' for a message. */
    varType: string;
    /**
     * Whether to offer the choice of who the variable is for.  Renaming does
     * not move a variable between sprites, and a broadcast is always for
     * everyone -- so the question only belongs on a new variable or list.
     */
    showScope: boolean;
    /**
     * 有没有「分类」框：变量和列表新建、改名都有，消息没有分类。改名时把原名拆成
     * 分类和名字两段填进去，不用再手写 `//`。
     */
    showCategory: boolean;
    callback: (
        text: string | null,
        additionalVars?: string[],
        options?: {scope?: 'global' | 'local'; isCloud?: boolean}
    ) => void;
}

/**
 * 改一个已经有的变量 / 列表的作用域。
 *
 * 和起名字那种共用同一个口子和同一个组件：它们是同一件事的两面（一个变量归谁），
 * 画出来也该是同一副样子 —— 同一排三档、同一套图标。
 */
export interface ScopeRequest {
    kind: 'scope';
    varId: string;
    /** `''` 是变量，`'list'` 是列表。 */
    varType: string;
    name: string;
    /** 改成「仅本角色」时归给谁；不知道就交给积木栏当前描述的那个角色。 */
    targetId: string | null;
    /** 名字改了就调它（改名在积木库的工作区里做，历史、积木上的显示都走那条路）。 */
    rename?: (name: string) => void;
}

export type AnyRequest = Request | ScopeRequest;

type Listener = (request: AnyRequest | null) => void;

let listener: Listener | null = null;
let pending: AnyRequest | null = null;

export const onRequest = (fn: Listener): (() => void) => {
    listener = fn;
    if (pending) {
        fn(pending);
    }
    return () => {
        if (listener === fn) {
            listener = null;
        }
    };
};

/** 没人画得出来，就当没问过 —— 别让 Blockly 干等着回调。 */
const refuse = (request: AnyRequest): void => {
    if (request.kind !== 'scope') {
        request.callback(null);
    }
};

/** 请那个对话框来改作用域。没人画得出来时什么也不做。 */
export const askVariableScope = (request: Omit<ScopeRequest, 'kind'>): void => {
    pending = {...request, kind: 'scope'};
    listener?.(pending);
};

export const clear = (): void => {
    pending = null;
    listener?.(null);
};

export const install = (blockly: Any): void => {
    if (blockly.prompt?.gandiWrapped) {
        return;
    }
    const prompt = (
        message: string,
        defaultValue: string,
        callback: Request['callback'],
        optTitle?: string,
        optVarType?: string
    ): void => {
        const title = optTitle || blockly.Msg.VARIABLE_MODAL_TITLE;
        const varType = typeof optVarType === 'string' ?
            optVarType : blockly.SCALAR_VARIABLE_TYPE;
        const request: Request = {
            message,
            defaultValue: defaultValue ?? '',
            title,
            varType,
            // The two rename titles are how Blockly says "this is a rename";
            // it passes nothing else that distinguishes the two.
            showScope: varType !== blockly.BROADCAST_MESSAGE_VARIABLE_TYPE &&
                title !== blockly.Msg.RENAME_VARIABLE_MODAL_TITLE &&
                title !== blockly.Msg.RENAME_LIST_MODAL_TITLE,
            showCategory: varType !== blockly.BROADCAST_MESSAGE_VARIABLE_TYPE,
            callback
        };
        pending = request;
        if (listener) {
            listener(request);
        } else {
            refuse(request);
        }
    };
    prompt.gandiWrapped = true;
    blockly.prompt = prompt;
};
