import {engine} from '@/vm/engine';
import {toast} from '@/ui/toast';
import {jumpToBlock} from '@/debug/glow';
import {setCurrentFile} from '@/files/currentFile';
import {fileOfBlock} from '@/files/codeFiles';
import {forEachWorkspace} from './dragBridge';
import {allOriginalTargets, applyAcross, eachLiveWorkspace, parseMutation} from './crossTargetEdit';
import {notifySourcesChanged} from './dynamicCategories';
import {t} from '@/i18n';
import {displayName} from '@/vm/displayName';

/**
 * Custom blocks that every sprite can call.
 *
 * A custom block's mutation carries `isglobal`; when it is true the block is
 * meant to be callable from any sprite rather than only the one that defines
 * it.  The VM already knows how to run those, and can list them
 * (getWorkspaceGlobalProcedures), and Blockly already lists whatever is in a
 * workspace's global procedure map -- but nothing carried them from one to the
 * other, so a global block existed only where it was defined.
 *
 * This is that carry: before a workspace's blocks are loaded, it is told about
 * every global procedure the *other* sprites define, so the palette offers
 * them and a call to one resolves.
 *
 * 下半个文件是另一件事：**改了定义之后，别的角色里已经摆好的调用块怎么跟着变**。
 * 原来那条链一步也走不到别的角色身上，见 `installGlobalProcedureSync` 的注释。
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * Hand a workspace the global procedures defined by the *other* sprites.
 *
 * The VM's own getWorkspaceGlobalProcedures() skips whichever sprite is being
 * edited; here several sprites' workspaces are open at once, so each has to ask
 * for its own list.
 *
 * Blockly clears the global procedure map whenever the workspace is cleared, so
 * this has to run *after* a load, not before it.
 */
export const installGlobalProcedures = (
    blockly: Any,
    workspace: Any,
    targetId: string
): void => {
    if (!workspace?.createGlobalProcedure) {
        return;
    }
    /*
     * 装完之后表变了，就告诉积木栏重建。切角色时积木栏在下一帧就按这个工作区建好了，
     * 而这个工作区要等积木填完才走到这里（见 BlocksPanel 的 loadPage）；不说一声，
     * 别的角色（模块）里刚建的全局积木要把「自制积木」折叠再展开才出现。
     */
    const snapshot = (): string => {
        const map = workspace.globalProcedureMap_?.procedureMap_ ?? {};
        return Object.keys(map).sort()
            .map(code => `${code}=${map[code]?.outerHTML ?? ''}`)
            .join('\n');
    };
    const before = snapshot();
    for (const target of engine.vm.runtime.targets as Any[]) {
        if (target.id === targetId || !target.blocks?.getGlobalProceduresXML) {
            continue;
        }
        for (const xml of target.blocks.getGlobalProceduresXML() as string[]) {
            try {
                const dom = blockly.Xml.textToDom(`<xml>${xml}</xml>`).firstChild;
                if (dom) {
                    workspace.createGlobalProcedure(dom);
                }
            } catch {
                // A procedure whose XML will not parse is one procedure missing
                // from the palette, not a reason to abandon the rest.
            }
        }
    }
    if (snapshot() !== before) {
        notifySourcesChanged();
    }
};

/** Whether a mutation element is marked global. */
export const isGlobalMutation = (mutation: Any): boolean =>
    mutation?.getAttribute?.('isglobal') === 'true';

/* ---- 作品里的全局积木：谁定义的、谁在用 ------------------------------- */

/** 一个积木是不是在调用 procCode（VM 那边的积木是普通对象，不是 Blockly 块）。 */
const callsProcCode = (block: Any, procCode: string): boolean =>
    !!block && typeof block.opcode === 'string' &&
    block.opcode.startsWith('procedures_call') &&
    !!block.mutation && block.mutation.proccode === procCode;

export interface ProcedureOwner {
    targetId: string;
    targetName: string;
    /** 定义帽子那块（`procedures_definition`），跳过去要用。 */
    defineBlockId: string;
}

/**
 * 谁定义了这个全局积木。
 *
 * proccode 是这套东西唯一的键（VM 里每一层缓存都按它索引），所以这里也只能按它找；
 * 两个角色定义同名的话第一个赢 —— 编辑器靠「只有模块能定义全局积木、名字自动带模块
 * 前缀」把这件事挡在前面（见 CustomBlockDialog）。
 * @param procCode 要找的 proccode。
 * @return 定义它的角色和那块定义积木；没有就是 null。
 */
export const globalProcedureOwner = (procCode: string): ProcedureOwner | null => {
    for (const target of allOriginalTargets()) {
        const blocks = target.blocks?._blocks;
        if (!blocks) {
            continue;
        }
        for (const id of Object.keys(blocks)) {
            const block = blocks[id];
            if (block?.opcode !== 'procedures_definition') {
                continue;
            }
            const inner = blocks[block.inputs?.custom_block?.block];
            if (inner?.mutation?.proccode === procCode) {
                return {
                    targetId: target.id,
                    targetName: displayName(target.getName(), true),
                    defineBlockId: id
                };
            }
        }
    }
    return null;
};

/**
 * 哪些角色里摆着这个全局积木的调用块。
 *
 * 读的是 VM 里的积木而不是工作区，所以没打开的角色、别的场景里的角色都算得上 ——
 * 「删掉一个还有人在用的全局积木」要拦的正是这些看不见的地方。
 * @param procCode 要问的 proccode。
 * @return 每个在用它的角色一条，带上用了几处。
 */
export const globalProcedureUsers = (
    procCode: string
): {targetId: string; name: string; count: number}[] => {
    const out: {targetId: string; name: string; count: number}[] = [];
    for (const target of allOriginalTargets()) {
        const blocks = target.blocks?._blocks;
        if (!blocks) {
            continue;
        }
        let count = 0;
        for (const id of Object.keys(blocks)) {
            if (callsProcCode(blocks[id], procCode)) {
                count += 1;
            }
        }
        if (count > 0) {
            out.push({targetId: target.id, name: displayName(target.getName(), true), count});
        }
    }
    return out;
};

/* ---- 改了定义：同步到所有地方 ----------------------------------------- */

/** 一次同步要用到的全部信息，正着反着都是同一份。 */
interface Signature {
    procCode: string;
    /** mutation 的 XML 文本，Blockly 和 VM 两边都从它出发。 */
    text: string;
}

/** proccode 里每个参数的类型，按出现顺序。转义过的 `\%` 不算参数。积木堆（%c）、积木堆参数（%p）也是参数。 */
const argumentTypes = (procCode: string): string[] =>
    (procCode.match(/(?<!\\)%[nbscp]/g) ?? []).map(hole => hole[1]);

const argumentNames = (mutation: Any): string[] => {
    try {
        return JSON.parse(mutation.getAttribute('argumentnames') ?? '[]');
    } catch {
        return [];
    }
};

/** 积木堆参数椭圆，见 gandi-blocks 的 Blockly.PROCEDURES_BRANCH_ARGUMENT_BLOCK_TYPE。 */
const BRANCH_ARGUMENT = 'argument_reporter_branch';

/**
 * 一块调用积木上、以及它口里拖进去的那些积木堆参数椭圆，换上现在的名字。
 *
 * 椭圆按参数 id 取值，名字只是写给人看的；不改也照样跑，只是会显示旧名字。
 * @param container 这个角色的积木容器。
 * @param targetId 角色 id。
 * @param callId 调用积木。
 * @param names 参数 id → 现在的名字（只含积木堆参数）。
 */
const renameBranchArguments = (container: Any, targetId: string, callId: string, names: Map<string, string>): void => {
    const blocks = container._blocks;
    const rename = (id: string): void => {
        const block = blocks[id];
        const paramId = block?.mutation?.paramid;
        if (block?.opcode !== BRANCH_ARGUMENT || !names.has(paramId)) {
            return;
        }
        if (block.fields?.VALUE && block.fields.VALUE.value !== names.get(paramId)) {
            container.changeBlock({id, element: 'field', name: 'VALUE', value: names.get(paramId), targetId, source: 'default'});
        }
    };
    const call = blocks[callId];
    for (const input of Object.values(call?.inputs ?? {}) as Any[]) {
        if (input?.shadow) {
            rename(input.shadow);
        }
    }
    // 口里的身体：整段往下走（包括嵌在里面的积木）
    const walk = (id: string | null, guard: number): void => {
        for (let at = id; at && blocks[at] && guard < 100000; at = blocks[at].next, guard++) {
            rename(at);
            for (const input of Object.values(blocks[at].inputs ?? {}) as Any[]) {
                if (input?.block) walk(input.block, guard + 1);
                if (input?.shadow && input.shadow !== input.block) rename(input.shadow);
            }
        }
    };
    for (const [name, input] of Object.entries(call?.inputs ?? {}) as Array<[string, Any]>) {
        if (name.startsWith('SUBSTACK') && input?.block) {
            walk(input.block, 0);
        }
    }
};

const argumentIds = (mutation: Any): string[] => {
    try {
        return JSON.parse(mutation.getAttribute('argumentids') ?? '[]');
    } catch {
        return [];
    }
};

/**
 * 打开着的工作区那一半。
 *
 * 能用 Blockly 改就用 Blockly 改：它会把调用块重排、补出新参数的输入框、必要时连
 * 积木类型一起换掉，改完的事件顺着面板自己的监听器流回 VM（见 BlocksPanel），所以
 * 不会触发整页重建 —— 用户看到的是那几块积木就地变了样，滚动和选中都还在。
 *
 * @param blockly 积木库。
 * @param from 改之前的签名。
 * @param to 改之后的签名。
 * @param skipWorkspaceId Blockly 自己已经改过的那个工作区（改定义的那个）。
 * @return 已经处理掉的积木 id，VM 那一半要跳过它们。
 */
const applyToOpenWorkspaces = (
    blockly: Any,
    from: Signature,
    to: Signature,
    skipWorkspaceId: string | null
): Set<string> => {
    const handled = new Set<string>();
    const nowGlobal = isGlobalMutation(parseMutation(blockly, to.text));
    /*
     * 积木栏读的是这张表，而它原来只在装作品的时候填一次 —— 所以别的角色的积木栏
     * 一直列着旧签名，拖出来的还是旧积木。改名要连键一起换，所以先删。
     *
     * 这一步对**所有**活着的工作区做，包括停在一边的：它们多半会被原样拿出来用，
     * 不重建，也就没人再去填这张表。
     */
    eachLiveWorkspace(blockly, skipWorkspaceId, (ws: Any) => {
        ws.deleteGlobalProcedure?.(from.procCode);
        if (nowGlobal) {
            ws.createGlobalProcedure?.(parseMutation(blockly, to.text));
        }
    });
    forEachWorkspace((ws: Any) => {
        if (!ws || ws.isFlyout || ws.id === skipWorkspaceId) {
            return;
        }
        for (const caller of blockly.Procedures.getCallers(
            from.procCode, ws, null, true
        ) as Any[]) {
            handled.add(caller.id);
        }
        blockly.Procedures.applyProcedureMutation(
            from.procCode, ws, parseMutation(blockly, to.text)
        );
        // 换过积木类型的调用是新块，旧 id 已经没了；新 id 也要记下来，免得 VM 那
        // 一半又去改一遍。
        for (const caller of blockly.Procedures.getCallers(
            to.procCode, ws, null, true
        ) as Any[]) {
            handled.add(caller.id);
        }
    });
    return handled;
};

/**
 * 没打开的那一半：直接改 VM 里的积木。
 *
 * 没打开的角色、没打开的代码页，积木只存在于 `target.blocks._blocks` 里，没有任何
 * 工作区能替它们改。这里做的事跟 Blockly 那边一样：换 mutation、丢掉没了的参数那
 * 一格、给新参数补一个空槽。
 *
 * 删掉一格时里面用户自己塞的积木不跟着删 —— 把它挪成一段独立的脚本，跟 Blockly
 * 在工作区里的做法一致：悄悄吃掉用户写的东西是这里唯一不能接受的结果。
 *
 * @param blockly 积木库。
 * @param from 改之前的签名。
 * @param to 改之后的签名。
 * @param handled 已经由工作区那一半改过的积木 id。
 */
const applyToVm = (
    blockly: Any,
    from: Signature,
    to: Signature,
    handled: Set<string>
): void => {
    const runtime = engine.vm.runtime as Any;
    const next = parseMutation(blockly, to.text);
    const newIds = argumentIds(next);
    const types = argumentTypes(to.procCode);
    const names = argumentNames(next);
    // 积木堆参数：参数 id → 名字。调用块上那颗椭圆、身体里拖进去的那些都写着它
    const branchNames = new Map<string, string>();
    newIds.forEach((argId, index) => {
        if (types[index] === 'p') branchNames.set(argId, String(names[index] ?? ''));
    });
    // 普通积木和返回值积木是两种积木，换形状就得换 opcode——mutation 改不了这件事。
    const wanted = next.getAttribute('isreporter') === 'true' ?
        'procedures_call_with_return' : 'procedures_call';
    for (const target of allOriginalTargets()) {
        const container = target.blocks;
        const blocks = container?._blocks;
        if (!blocks) {
            continue;
        }
        for (const blockId of Object.keys(blocks)) {
            const block = blocks[blockId];
            if (handled.has(blockId) || !callsProcCode(block, from.procCode)) {
                continue;
            }
            const oldIds: string[] = (() => {
                try {
                    return JSON.parse(block.mutation.argumentids ?? '[]');
                } catch {
                    return [];
                }
            })();
            /*
             * 先把要丢掉那几格里用户自己的积木挪出来，再换 mutation。
             *
             * 换 mutation 的那一步（VM 的 updateBlockMutation）只删影子块，不管用
             * 户塞进去的真积木 —— 它会留下一块 parent 指着一个已经没有这一格的
             * 积木，存进作品文件就是一处坏数据。
             */
            for (const argId of Object.keys(block.inputs ?? {})) {
                const newIdx = newIds.indexOf(argId);
                const removed = newIdx < 0;
                // 已有参数改型为布尔（%b）时，原本插在文本/颜色槽里的非布尔块（如颜色块）不再兼容，
                // 一起拆出来留在画布旁，避免存成坏数据导致重开报 Connection checks failed（#664）。
                const becameBool = !removed && types[newIdx] === 'b';
                if (!removed && !becameBool) {
                    continue;
                }
                const inner = block.inputs[argId].block;
                if (inner && inner !== block.inputs[argId].shadow) {
                    const innerBlock = container._blocks?.[inner];
                    if (removed || (innerBlock && innerBlock.opcode === 'colour_picker')) {
                        container.moveBlock({
                            id: inner,
                            oldParent: blockId,
                            oldInput: argId,
                            newCoordinate: looseSpot(container, blockId),
                            targetId: target.id,
                            source: 'default'
                        });
                    }
                }
            }
            container.changeBlock({
                id: blockId,
                element: 'mutation',
                value: to.text,
                targetId: target.id,
                source: 'default'
            });
            /*
             * 形状变了：换积木类型，并且从它原来插着的地方拿出来。
             *
             * 一个返回值积木插在别人的输入框里，变成普通积木之后那个位置放不下它；
             * 反过来也一样。工作区里 Blockly 把它拆下来留在原处（见 reshapeCallers_），
             * 这里做同一件事——留成一段独立的脚本，而不是一块 parent 指着放不下它
             * 的积木的坏数据。
             */
            if (block.opcode !== wanted) {
                if (block.parent) {
                    container.moveBlock({
                        id: blockId,
                        oldParent: block.parent,
                        newCoordinate: looseSpot(container, blockId),
                        targetId: target.id,
                        source: 'default'
                    });
                }
                block.opcode = wanted;
                runtime.emitTargetBlocksChanged?.(target.id,
                    ['update', {[blockId]: {opcode: wanted, mutation: block.mutation}}]);
            }
            // 新参数补一个空槽；布尔参数没有影子块，它的格子本来就是空的；积木堆是一个口，
            // 空着就是空的；积木堆参数补一颗椭圆。
            newIds.forEach((argId, index) => {
                if (oldIds.includes(argId) || types[index] === 'b' || types[index] === 'c') {
                    return;
                }
                const shadowId = uid();
                const isBranchArgument = types[index] === 'p';
                const shadow: Any = {
                    id: shadowId,
                    opcode: isBranchArgument ? BRANCH_ARGUMENT : 'text',
                    inputs: {},
                    fields: isBranchArgument ?
                        {VALUE: {name: 'VALUE', value: branchNames.get(argId) ?? ''}} :
                        {TEXT: {name: 'TEXT', value: ''}},
                    ...(isBranchArgument ? {mutation: {tagName: 'mutation', children: [], paramid: argId}} : {}),
                    next: null,
                    parent: blockId,
                    shadow: true,
                    topLevel: false,
                    x: 0,
                    y: 0
                };
                container.createBlock(shadow, 'default');
                container.moveBlock({
                    id: shadowId,
                    newParent: blockId,
                    newInput: argId,
                    targetId: target.id,
                    source: 'default'
                });
                runtime.emitTargetBlocksChanged?.(target.id, ['add', [shadow]]);
            });
            if (branchNames.size) {
                renameBranchArguments(container, target.id, blockId, branchNames);
            }
        }
        // proccode 是 VM 每一层缓存的键，改完不清一遍，调用还是找不到定义。
        container.resetCache?.();
    }
};

/** 挪出来的积木落在哪：跟着它原来那段脚本，错开一点，别摞在一起。 */
const looseSpot = (container: Any, blockId: string): {x: number; y: number} => {
    let top = container._blocks[blockId];
    let guard = 0;
    while (top && top.parent && guard < 1000) {
        top = container._blocks[top.parent];
        guard += 1;
    }
    return {x: (top?.x ?? 0) + 32, y: (top?.y ?? 0) + 32};
};

/** VM 里的积木 id 跟 Blockly 的一样，是一串随机字符。 */
const UID_SOUP = '!#%()*+,-./:;=?@[]^_`{|}~' +
    'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const uid = (): string => Array.from(
    {length: 20},
    () => UID_SOUP.charAt(Math.floor(Math.random() * UID_SOUP.length))
).join('');

/**
 * 把一次定义改动铺到整个作品上，整次算一步撤销。
 *
 * 两半（打开着的工作区 / VM 里的积木）和「撤销只有一个点」那套模型都在
 * `blocks/crossTargetEdit.ts` 里，这里只交代这一类改动各自要做什么。撤销时两头调
 * 过来再铺一遍，所以 `Signature` 必须记全两头的样子。
 *
 * 撤销回不来的只有一样：被删掉那一格里用户自己塞的积木。它在别的角色那边被挪成了
 * 一段独立脚本（不是删掉），所以东西还在，只是不会自己回到格子里。
 * @param blockly 积木库。
 * @param workspace 改定义的那个工作区：撤销点塞在它身上，铺的时候也跳过它（Blockly
 *     已经在它身上改完了）。
 * @param group 这一次改动的事件组。
 * @param from 改之前的签名。
 * @param to 改之后的签名。
 */
const spread = (
    blockly: Any,
    workspace: Any,
    group: string,
    from: Signature,
    to: Signature
): void => {
    applyAcross<Signature>({
        undoType: 'gandi_global_procedure_sync',
        from,
        to,
        isNull: (a, b): boolean => a.text === b.text,
        openWorkspaces: (a, b, skip): Set<string> =>
            applyToOpenWorkspaces(blockly, a, b, skip),
        vmBlocks: (a, b, handled): void => applyToVm(blockly, a, b, handled)
    }, {blockly, workspace, group});
};

/**
 * 改了全局积木的定义，把改动铺到所有角色上。
 *
 * ## 原来断在哪
 *
 * 改完定义，Blockly 走 `editProcedureCallbackFactory_`：`reshapeCallers_` 换掉形状
 * 变了的调用，`applyProcedureMutation` 把其余调用和原型块改成新样子。两个函数都只
 * 认一个参数 —— `block.workspace`，也就是**改定义的那一个工作区**。到此为止。
 *
 * 于是：
 *
 *  - 别的角色**打开着**的工作区里，调用块原样不动；它们的积木栏还列着旧签名，因为
 *    那张全局表（`globalProcedureMap_`）只在装作品时填一次。
 *  - 别的角色**没打开**时，积木只在 VM 里（`target.blocks._blocks`），连个工作区都
 *    没有，更不会有人去改。
 *  - 而 proccode 是这套东西唯一的键：改个名字，那些调用块指向的定义就不存在了。
 *    「样子没变而且用不了」，就是这么来的。
 *
 * Gandi 2.0 在 VM 上留了一个 `updateGlobalProcedureCallMutation`，但 3.0 从来没接
 * 上；而且它跳过「正在编辑的角色」（多工作区下这个前提不成立）、不管撤销、也不碰
 * 积木栏那张表。所以这里重写一条，而不是把它接上。
 *
 * ## 现在这条链
 *
 * 一次改动分两半，合在同一个事件组里，所以撤销是一步：
 *
 *  1. 打开着的工作区 —— 交给 Blockly 就地改（见 `applyToOpenWorkspaces`）。
 *  2. 剩下的 —— 直接改 VM 里的积木（见 `applyToVm`）。
 *
 * 再加一条自己的撤销事件，整次算一步撤销（见 `blocks/crossTargetEdit.ts`）。
 *
 * @param blockly 积木库。
 */
export const installGlobalProcedureSync = (blockly: Any): void => {
    if (blockly.Procedures.editProcedureCallbackFactory_.gandiGlobalSync) {
        return;
    }
    const factory = blockly.Procedures.editProcedureCallbackFactory_;
    const wrapped = (block: Any): Any => {
        const inner = factory.call(blockly.Procedures, block);
        return (mutation: Any): Any => {
            if (!mutation) {
                return inner(mutation);
            }
            // 原来是全局的、或者这次改成全局的，都要铺出去：从全局改回本角色时，
            // 别的角色里那些调用块得跟着变回「没有定义」以外的样子。
            const wasGlobal = !!block.isGlobal_;
            const becomesGlobal = isGlobalMutation(mutation);
            if (!wasGlobal && !becomesGlobal) {
                return inner(mutation);
            }
            const from: Signature = {
                procCode: block.getProcCode(),
                text: blockly.Xml.domToText(block.mutationToDom(true))
            };
            const outerGroup = blockly.Events.getGroup();
            const group = outerGroup || blockly.utils.genUid();
            blockly.Events.setGroup(group);
            try {
                const accepted = inner(mutation);
                if (accepted === false) {
                    return false;
                }
                const to: Signature = {
                    procCode: mutation.getAttribute('proccode'),
                    text: blockly.Xml.domToText(mutation)
                };
                /*
                 * 别的工作区的改动不进它们自己的撤销栈：那会变成「在角色 B 按
                 * Ctrl+Z 只把 B 的调用块改回去」，作品当场对不上。整件事只有一个
                 * 撤销点，在改定义的那个工作区上 —— 这一整套在 `spread` 里。
                 */
                spread(blockly, block.workspace, group, from, to);
                return true;
            } finally {
                blockly.Events.setGroup(outerGroup);
            }
        };
    };
    wrapped.gandiGlobalSync = true;
    blockly.Procedures.editProcedureCallbackFactory_ = wrapped;

    installDeleteGuard(blockly);
};

/* ---- 删除：先说清楚谁在用 --------------------------------------------- */

/**
 * 删一个还有人在用的全局积木时，把名单说全。
 *
 * 积木库自己那条拦截只说得出第一个在用它的角色（`Blockly.Msg` 里那句话只有一个位
 * 置），三个角色在用就要删三次才知道有三个。这里把话接过来。
 * @param blockly 积木库。
 */
const installDeleteGuard = (blockly: Any): void => {
    blockly.Procedures.globalProcedureUsers = (procCode: string): string[] =>
        globalProcedureUsers(procCode).map(user => user.name);
    blockly.Procedures.refuseGlobalDelete = (procCode: string, users: string[]): void => {
        const shown = users.slice(0, 4).join('、');
        const rest = users.length > 4 ? t(' 等 {length} 个角色', {length: users.length}) : '';
        toast.warn(`「${procCode}」还在 ${shown}${rest} 里用着，先把那些调用删掉`);
    };
    /*
     * 删成了之后，别的工作区也得把它从名单里划掉。
     *
     * 每个工作区各存一份「有哪些全局积木」的表，那是装作品时填的。删定义的那个工作
     * 区自己会刷新积木栏，别的角色的积木栏却还列着一块已经不存在的积木 —— 拖出来
     * 是个没有定义的调用，比删之前更糟。
     */
    blockly.Procedures.globalProcedureDeleted = (procCode: string, from: Any): void => {
        eachLiveWorkspace(blockly, from?.id ? String(from.id) : null, (ws: Any) => {
            ws.deleteGlobalProcedure?.(procCode);
            ws.refreshToolboxSelection_?.();
        });
        notifySourcesChanged();
    };
};

/* ---- 跳到定义 ---------------------------------------------------------- */

/**
 * 跳到一个自制积木的定义，哪怕那个角色没打开。
 *
 * 右键菜单里那一条「跳到定义」是内置插件 find-definition 加的，它先在**已经打开
 * 的**工作区里找 —— 找得到就直接滚过去，连角色都不用切，这一条比什么都好。找不到
 * 时它原来只能往控制台写一句「定义在谁那儿」：全局积木的定义多半就在一个没打开的
 * 模块里，于是最需要这条路的场景反而走不通。
 *
 * 这里接的就是那一步。走的是调试面板那条现成的路（`@/debug/glow` 的 `jumpToBlock`：
 * 切角色、滚过去、闪一下），前面多一步翻页 —— 定义可能在那个角色的另一个代码页
 * 上，页不对的话工作区建起来也没有这块积木。
 *
 * @param procCode 要找的 proccode。
 * @return 找到并跳过去了没有。
 */
export const goToProcedureDefinition = (procCode: string): boolean => {
    const owner = globalProcedureOwner(procCode);
    if (!owner) {
        return false;
    }
    const fileId = fileOfBlock(owner.targetId, owner.defineBlockId);
    if (fileId) {
        setCurrentFile(owner.targetId, fileId);
    }
    jumpToBlock(owner.defineBlockId, owner.targetId);
    toast.info(`定义在「${owner.targetName.replace(/^#modules\//, '')}」里`);
    return true;
};

/**
 * 在别的角色里编辑一个全局积木。
 *
 * Blockly 在**当前工作区**里找原型块，找不到就一句「This block is not editable for
 * the current sprite」把人挡回去 —— 而全局积木的原型块本来就在别的角色身上，于是
 * 「哪里都能用，只有一个地方能改」。这里先跳到定义，等那个工作区把原型块画出来，
 * 再照常打开编辑框。
 * @param blockly 积木库。
 * @param procCode 要编辑的 proccode。
 * @return 是否接下了这一次编辑。
 */
export const editGlobalProcedureElsewhere = (blockly: Any, procCode: string): boolean => {
    const owner = globalProcedureOwner(procCode);
    if (!owner) {
        return false;
    }
    const fileId = fileOfBlock(owner.targetId, owner.defineBlockId);
    if (fileId) {
        setCurrentFile(owner.targetId, fileId);
    }
    jumpToBlock(owner.defineBlockId, owner.targetId);
    let tries = 0;
    const attempt = (): void => {
        let prototype: Any = null;
        forEachWorkspace((ws: Any) => {
            if (prototype || !ws || ws.isFlyout) {
                return;
            }
            prototype = blockly.Procedures.getPrototypeBlock(procCode, ws);
        });
        if (prototype) {
            blockly.Procedures.editProcedureCallback_(prototype);
            return;
        }
        tries += 1;
        if (tries < 25) {
            window.setTimeout(attempt, 80);
        } else {
            toast.warn('打不开这块积木的定义');
        }
    };
    window.setTimeout(attempt, 80);
    return true;
};
