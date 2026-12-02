import {allOriginalTargets, applyAcross, eachLiveWorkspace, parseMutation} from '@/blocks/crossTargetEdit';

/**
 * 片段里的自制积木：存进来的定义，怎么放回一个可能已经有同名积木的角色。
 *
 * proccode 是这套东西唯一的键 —— Blockly 按它查定义、VM 每一层缓存按它索引、调用块
 * 的 mutation 里记的也是它。所以「同一个角色里两个同名定义」不是难看，是数据坏了：
 * 调用指向哪一个说不清，谁在用谁也算不出来。
 *
 * 于是重名这件事在**放置**那一刻解决，而不是存的时候拦下来：存的时候根本不知道这段
 * 积木以后会落到哪个角色身上。落点定了，名单才是确定的：
 *
 *  - 本角色的自制积木 —— 放进哪个角色就跟哪个角色的比。
 *  - 全局自制积木 —— 它是整个作品共用的（见 `blocks/globalProcedures.ts`），所以不
 *    管放进谁，都要跟作品里所有角色的比；反过来，**放一个全局定义进来**时，别的角色
 *    的本地同名也算撞上：全局积木在每个角色的积木栏里都列着，撞上就是两块一模一样的
 *    积木指着不同的定义。
 *
 * 撞上了就自动编号（`我的积木` → `我的积木2`），并且把这个片段**内部**指着旧名字的
 * 调用块一起改过来 —— 片段是一个自洽的整体，它自带的调用当然要接自带的定义。
 *
 * 参数 id 跟着一起换。这一步容易漏：两个定义共用同一批 argumentids 的话，原型块和调
 * 用块的输入槽名字就撞了（一格输入的名字就是那个参数的 id，见 gandi-blocks 的
 * `blocks_vertical/procedures.js` 里的 createAllInputs_），改一个的参数会连着动另一个。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const PROTOTYPE = 'procedures_prototype';

const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

/** 一块积木自己的 mutation：只认直接子节点，嵌在里面的积木有它自己的。 */
export const childMutation = (el: Element): Element | null => {
    for (const child of Array.from(el.children)) {
        if (child.tagName === 'mutation') {
            return child;
        }
    }
    return null;
};

export const readIds = (mutation: Element | null): string[] => {
    try {
        const got = JSON.parse(mutation?.getAttribute('argumentids') ?? '[]');
        return Array.isArray(got) ? got.map(String) : [];
    } catch {
        return [];
    }
};

/** 新参数 id，跟 Blockly 自己生的一个形状（照 `blocks/CustomBlockDialog.tsx`）。 */
const newArgId = (): string => blockly()?.utils?.genUid?.() ??
    `arg${Math.random().toString(36).slice(2, 10)}`;

export interface SnippetProcedure {
    /** 原型块那个节点（`procedures_prototype`，在定义帽子的 custom_block 那一格里）。 */
    prototype: Element;
    /** 它的 mutation：proccode / argumentids / argumentnames / warp / isglobal 都在这儿。 */
    mutation: Element;
    procCode: string;
    isGlobal: boolean;
}

/** 这段 XML 里定义了哪些自制积木。 */
export const snippetProcedures = (root: Element): SnippetProcedure[] => {
    const out: SnippetProcedure[] = [];
    for (const el of Array.from(root.querySelectorAll(`[type="${PROTOTYPE}"]`))) {
        const mutation = childMutation(el);
        const procCode = mutation?.getAttribute('proccode') ?? '';
        if (!mutation || !procCode) {
            continue;
        }
        out.push({
            prototype: el,
            mutation,
            procCode,
            isGlobal: mutation.getAttribute('isglobal') === 'true'
        });
    }
    return out;
};

/** 这段 XML 里指着 procCode 的调用块。 */
const callersOf = (root: Element, procCode: string): {block: Element; mutation: Element}[] => {
    const out: {block: Element; mutation: Element}[] = [];
    for (const el of Array.from(root.querySelectorAll('block, shadow'))) {
        if (!(el.getAttribute('type') ?? '').startsWith('procedures_call')) {
            continue;
        }
        const mutation = childMutation(el);
        if (mutation && mutation.getAttribute('proccode') === procCode) {
            out.push({block: el, mutation});
        }
    }
    return out;
};

/* ---- 作品里已经有哪些自制积木 ------------------------------------------------ */

/** 一个角色自己定义了哪些自制积木。 */
const definedIn = (target: Any): {procCode: string; isGlobal: boolean}[] => {
    const blocks = target?.blocks?._blocks;
    if (!blocks) {
        return [];
    }
    const out: {procCode: string; isGlobal: boolean}[] = [];
    for (const id of Object.keys(blocks)) {
        const block = blocks[id];
        if (block?.opcode !== 'procedures_definition') {
            continue;
        }
        const inner = blocks[block.inputs?.custom_block?.block];
        const procCode = inner?.mutation?.proccode;
        if (typeof procCode === 'string' && procCode) {
            out.push({procCode, isGlobal: inner.mutation.isglobal === 'true'});
        }
    }
    return out;
};

/**
 * 放进 targetId 时，哪些 proccode 已经被占了。
 * @param targetId 要放进哪个角色。
 * @param incomingIsGlobal 要放进去的这个定义是不是全局的。
 * @return 占掉的 proccode。
 */
export const takenProcCodes = (targetId: string, incomingIsGlobal: boolean): Set<string> => {
    const out = new Set<string>();
    for (const target of allOriginalTargets()) {
        const mine = target.id === targetId;
        for (const {procCode, isGlobal} of definedIn(target)) {
            // 本角色的、作品里任何一个全局的，都算占着；要放进来的是全局定义时，别的
            // 角色的本地同名也算 —— 它会出现在那个角色的积木栏里。
            if (mine || isGlobal || incomingIsGlobal) {
                out.add(procCode);
            }
        }
    }
    return out;
};

/* ---- 改名 ------------------------------------------------------------------- */

/** 参数洞；转义过的 `\%` 不算。 */
const HOLE = /(?<!\\)%[nbscp]/;

/**
 * 编号加在名字后面。
 *
 * 第一个参数洞之前那一段就是这块积木的名字（`CustomBlockDialog` 也是这么切的），所以
 * `跳 %s 次` 编号成 `跳2 %s 次`，而不是把数字甩到整串的末尾。
 * @param procCode 原来的 proccode。
 * @param n 编号。
 * @return 编号之后的 proccode。
 */
const numbered = (procCode: string, n: number): string => {
    const at = procCode.search(HOLE);
    const head = at < 0 ? procCode : procCode.slice(0, at);
    const trimmed = head.replace(/\s+$/, '');
    if (!trimmed) {
        // 以参数开头的积木没有名字可编号，只能接在最后。
        return `${procCode}${n}`;
    }
    return trimmed + n + head.slice(trimmed.length) + (at < 0 ? '' : procCode.slice(at));
};

/**
 * 一个 proccode 给人看的名字：第一个参数洞之前那一段。
 *
 * proccode 里的 `%s` / `%b` 是给积木库看的，说给用户听就是噪音。
 * @param procCode 完整的 proccode。
 * @return 名字；整串都是参数时退回原文。
 */
export const procedureName = (procCode: string): string => {
    const at = procCode.search(HOLE);
    const name = (at < 0 ? procCode : procCode.slice(0, at)).trim();
    return name || procCode;
};

const freeProcCode = (procCode: string, taken: Set<string>): string => {
    if (!taken.has(procCode)) {
        return procCode;
    }
    for (let n = 2; ; n++) {
        const next = numbered(procCode, n);
        if (!taken.has(next)) {
            return next;
        }
    }
};

/** 积木堆（C 口）那一格的输入名是这个前缀加参数 id，见 gandi-blocks 的 PROCEDURES_BRANCH_INPUT_PREFIX。 */
const BRANCH_PREFIX = 'SUBSTACK';

/** 按参数 id 命名的那几格输入；只改直接子节点。 */
export const renameInputs = (block: Element, map: Map<string, string>): void => {
    for (const input of Array.from(block.children)) {
        if (input.tagName !== 'value' && input.tagName !== 'statement') {
            continue;
        }
        const name = input.getAttribute('name') ?? '';
        const to = map.get(name) ??
            (name.startsWith(BRANCH_PREFIX) ? map.get(name.slice(BRANCH_PREFIX.length)) : undefined);
        if (to) {
            input.setAttribute('name', name.startsWith(BRANCH_PREFIX) && !map.has(name) ? BRANCH_PREFIX + to : to);
        }
    }
};

/**
 * 积木堆参数也认参数 id：身体里的椭圆（mutation 的 paramid）、定义里「执行 (…)」的那几格
 * （mutation 的 argumentids 和按 id 命名的输入）。整段片段里都换。
 */
const remapBranchArguments = (root: Element, map: Map<string, string>): void => {
    for (const el of Array.from(root.querySelectorAll('block, shadow'))) {
        const type = el.getAttribute('type');
        const mutation = childMutation(el);
        if (!mutation) {
            continue;
        }
        if (type === 'argument_reporter_branch') {
            const to = map.get(mutation.getAttribute('paramid') ?? '');
            if (to) {
                mutation.setAttribute('paramid', to);
            }
        } else if (type === 'procedures_run_branch') {
            mutation.setAttribute('argumentids', JSON.stringify(readIds(mutation).map(id => map.get(id) ?? id)));
            renameInputs(el, map);
        }
    }
};

/**
 * 一个定义改名：原型块、片段里指着它的调用块，连参数 id 一起换。
 *
 * 定义体里的参数积木（`argument_reporter_*`）认的是参数**名字**不是 id，所以换 id 不
 * 用动它们。
 * @param root 片段的 `<xml>` 根节点。
 * @param def 要改名的那个定义。
 * @param nextCode 改成什么。
 */
const applyRename = (root: Element, def: SnippetProcedure, nextCode: string): void => {
    const oldIds = readIds(def.mutation);
    const map = new Map(oldIds.map(id => [id, newArgId()]));
    // 先把调用块找出来：改完 proccode 就按旧名字找不到了。
    const callers = callersOf(root, def.procCode);

    def.mutation.setAttribute('proccode', nextCode);
    def.mutation.setAttribute('argumentids', JSON.stringify(oldIds.map(id => map.get(id) ?? id)));
    renameInputs(def.prototype, map);

    for (const caller of callers) {
        caller.mutation.setAttribute('proccode', nextCode);
        caller.mutation.setAttribute(
            'argumentids',
            JSON.stringify(readIds(caller.mutation).map(id => map.get(id) ?? id))
        );
        renameInputs(caller.block, map);
    }
    remapBranchArguments(root, map);
};

export interface ProcedureRename {
    from: string;
    to: string;
}

/**
 * 放进某个角色之前，把片段里会撞名的自制积木改掉。
 *
 * 直接改传进来的 DOM；没有定义、或者一个都不撞，就什么都不做。
 * @param root 片段的 `<xml>` 根节点。
 * @param targetId 要放进哪个角色。
 * @return 改了名的，每个一条。
 */
export const rebindSnippetProcedures = (root: Element, targetId: string): ProcedureRename[] => {
    const renames: ProcedureRename[] = [];
    const claimed = new Set<string>();
    for (const def of snippetProcedures(root)) {
        const taken = takenProcCodes(targetId, def.isGlobal);
        // 同一个片段里刚刚定下的名字也不能再用。
        for (const name of claimed) {
            taken.add(name);
        }
        const next = freeProcCode(def.procCode, taken);
        claimed.add(next);
        if (next === def.procCode) {
            continue;
        }
        applyRename(root, def, next);
        renames.push({from: def.procCode, to: next});
    }
    return renames;
};

/* ---- 全局积木：让别的工作区也知道 ---------------------------------------------- */

/**
 * 把这几个全局定义加进（或者撤销时从）每个活着的工作区的全局积木名单。
 *
 * 「所有活着的工作区」包括被停在一边的那些，这一条和为什么，都在
 * `blocks/crossTargetEdit.ts` 里。改完要让那个工作区重算一遍积木栏，否则名单变了
 * 而画出来的还是旧的一栏。
 * @param lib 积木库。
 * @param texts 每个全局定义的 mutation XML 文本。
 * @param add 加进去还是撤回来。
 * @param skipWorkspaceId 落点工作区：它自己已经有这些定义了。
 */
const spreadGlobals = (
    lib: Any, texts: string[], add: boolean, skipWorkspaceId: string | null
): void => {
    eachLiveWorkspace(lib, skipWorkspaceId, (ws: Any) => {
        for (const text of texts) {
            const mutation = parseMutation(lib, text);
            const procCode = mutation?.getAttribute?.('proccode');
            if (!procCode) {
                continue;
            }
            if (add) {
                ws.createGlobalProcedure?.(mutation);
            } else {
                ws.deleteGlobalProcedure?.(procCode);
            }
        }
        ws.refreshToolboxSelection_?.();
    });
};

/**
 * 片段里的全局自制积木：让别的角色的积木栏也列出来。
 *
 * 每个工作区各存一份「有哪些全局积木」的表，那是装作品时填的（见
 * `blocks/globalProcedures.ts` 的 `installGlobalProcedures`），谁也不会因为别处多了一
 * 个定义就去补。不补的话，新放进来的全局积木只在它落进的那个角色里看得见。
 *
 * 撤销那一下要跟着一起回去，所以往落点工作区的撤销栈里塞一条自己的事件 —— 这套
 * （铺到所有活着的工作区 + 整次一条撤销）在 `blocks/crossTargetEdit.ts` 里。
 *
 * @param root 片段的 `<xml>` 根节点（已经改过名）。
 * @param workspace 落点工作区；放进没打开的角色时没有，给 null。
 */
export const shareSnippetGlobals = (root: Element, workspace: Any): void => {
    const lib = blockly();
    if (!lib) {
        return;
    }
    const texts = snippetProcedures(root)
        .filter(def => def.isGlobal)
        .map(def => new XMLSerializer().serializeToString(def.mutation));
    if (!texts.length) {
        return;
    }
    /*
     * 一头是「名单里没有这几个定义」，一头是「有」；撤销把两头调过来，也就是从名单
     * 里划掉。放进一个没打开的角色时没有落点工作区，那次改动也就没有撤销点。
     */
    applyAcross<boolean>({
        undoType: 'gandi_snippet_global_procedure',
        from: false,
        to: true,
        openWorkspaces: (_from, toState, skip): void => {
            spreadGlobals(lib, texts, toState, skip);
        }
    }, {blockly: lib, workspace});
};
