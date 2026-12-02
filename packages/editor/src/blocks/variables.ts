/**
 * Give a workspace the variables its sprite can see.
 *
 * A variable is not a block.  It lives on the sprite (or, when it is for every
 * sprite, on the stage) and the project keeps it there whether or not anything
 * uses it.  A Blockly workspace keeps its own list, and the only things that
 * ever put anything in this editor's lists were the blocks being loaded --
 * `blockToXML` per script, with no `<variables>` section in front of it -- and
 * whatever the user made during the session.
 *
 * So a variable nothing referred to was invisible the moment the workspace was
 * built again: made, listed in the palette, and gone after switching away and
 * back.  It was still in the project and still in the saved file; the editor
 * simply had no record of it.  (Scratch does not hit this because it loads the
 * whole workspace from XML that begins with the variables.)
 *
 * Only added, never removed.  A variable the VM no longer has may still be
 * referred to by a block on screen, and Blockly deletes those blocks along with
 * the variable -- far too destructive for a routine that runs whenever the
 * palette is drawn.  Deleting goes the other way round anyway: through Blockly,
 * which tells the VM.
 */

import {engine, targetById} from '@/vm/engine';
import {toast} from '@/ui/toast';
import {tell} from '@/ui/ask';
import {
    notifySourcesChanged, paletteSourceWorkspace, targetIdOfWorkspace
} from './dynamicCategories';
import {askVariableScope} from './variablePrompt';
import {pushUndoBarrier} from './undoBarrier';
import {foldKey, foldRowElement, foldingOn, isFoldCollapsed} from './foldGroups';
import {t, tm} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * @param blockly The Blockly global.
 * @param workspace The workspace to fill in.
 * @param targetId The sprite it is showing.  Its own variables are the ones
 *     marked "for this sprite only"; the stage's belong to everyone.
 */
export const syncVariables = (blockly: Any, workspace: Any, targetId?: string | null): void => {
    if (!workspace || !blockly) {
        return;
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const runtime = engine.vm.runtime as any;
    const target = targetById(targetId);
    /*
     * 舞台变量取**这个角色自己那个场景**的舞台，不是舞台此刻在演的那个场景的。
     *
     * 场景私有变量只住在所属场景的舞台上：在 A 编辑时走前台（B）就会在积木栏里看到 B
     * 的变量、还能拿它建积木。getStageForTarget 会回落到前台，老 VM 上行为不变。
     */
    const stage = (target && runtime.getStageForTarget?.(target)) ??
        runtime.getEditingStage?.() ?? runtime.getTargetForStage?.();
    if (!stage) {
        return;
    }

    /** VM 说这个角色现在看得见的那些；下面靠它把已经看不见的清出去。 */
    const seen = new Set<string>();

    const add = (owner: Any, isLocal: boolean): void => {
        for (const id of Object.keys(owner?.variables ?? {})) {
            seen.add(id);
            const variable = owner.variables[id];
            const known = workspace.getVariableById(id);
            if (known) {
                /*
                 * 换过作用域的：同一个 id 换了主人（角色 ↔ 舞台）。工作区那边记着的
                 * `isLocal` 是建它那一刻的样子，不跟上的话存回 XML 时会把它写成原来那一档。
                 */
                if (known.isLocal !== isLocal) {
                    known.isLocal = isLocal;
                }
                // Renaming happens in one workspace; the others hold their own
                // model of the same variable and would go on showing the old
                // name until they were built again.  Same variable, same id:
                // whatever the project calls it is what it is called.
                if (known.name !== variable.name) {
                    try {
                        workspace.renameVariableById(id, variable.name);
                    } catch {
                        // Something else already answers to that name here;
                        // leave it rather than break the workspace over it.
                    }
                }
                continue;
            }
            workspace.createVariable(
                variable.name, variable.type ?? '', id, isLocal, !!variable.isCloud
            );
        }
    };

    // Events off: this is the editor catching up with the project, not the
    // user making variables, and announcing it would send them all back to
    // the VM as if they were new.
    blockly.Events.disable();
    try {
        add(stage, false);
        if (target && target !== stage) {
            add(target, true);
        }
        prune(workspace, seen);
    } finally {
        blockly.Events.enable();
    }
};

/**
 * 把这个角色**已经看不见**的变量从工作区里清出去。
 *
 * 「只加不删」原来是条铁律（见文件头），因为 Blockly 删变量会连用到它的积木一起删 ——
 * 那对「每画一次积木栏就跑一遍」的例行公事来说太狠了。但作用域是能改的：一个变量从舞台
 * 搬到某个角色身上之后，别的角色的工作区里还留着它的旧模型，积木栏就会列出一个这个角色
 * 根本用不了的变量，拖出来还能拼进脚本里。别的场景的场景变量、别处删掉的变量也一样。
 *
 * 所以只清**没有任何积木在用**的那些：一个也不会被删掉。真有积木在用它，那块积木就该
 * 留在那儿显示成失效的样子 —— 那是用户要看见的事实，不是这里该替他处理的。
 *
 * @param workspace 要清的工作区。
 * @param seen VM 说现在看得见的变量 id。
 */
const prune = (workspace: Any, seen: Set<string>): void => {
    let models: Any[] = [];
    try {
        models = workspace.getAllVariables?.() ?? [];
    } catch {
        return;
    }
    for (const model of models) {
        const id = model?.getId?.();
        if (!id || seen.has(id)) {
            continue;
        }
        try {
            if (workspace.getVariableUsesById?.(id)?.length) {
                continue;
            }
            // 只静默移除本地工作区的残留模型，不走用户删除守卫、不发事件、不触碰 VM（#680）。
            workspace.getVariableMap?.()?.deleteVariable?.(model, true);
        } catch {
            // 删不掉就留着，总比把积木栏搞坏强。
        }
    }
};

/**
 * 把项目里的广播消息补进积木栏自己的变量表。
 *
 * 积木栏的 flyout 读的是积木栏工作区的变量表（flyout_base 把它指到 targetWorkspace），而
 * `syncVariables` 补的是**代码区**那一张。消息只有一个下拉要读它，不走变量 / 列表分类的
 * 生成回调，所以这边一直是空的：下拉里只剩 flyout 自己那条默认的「消息1」，作品里别的
 * 消息一条也看不见（反馈 4305d840）。
 *
 * 只补广播类型。其余类型这张表必须是空的（见 `forgetPaletteVariables`）。消息在 VM 里是
 * 舞台上的变量，直接读舞台，不依赖代码区此刻同步到哪一步。不发事件：积木栏工作区上的
 * var_create / var_delete 会经 flyoutBlockListener 回到 VM。
 *
 * @param blockly The Blockly global.
 * @param paletteWorkspace 积木栏自己的工作区。
 * @param targetId 积木栏此刻描述的角色，用来找它所在场景的舞台。
 */
export const syncPaletteBroadcasts = (
    blockly: Any, paletteWorkspace: Any, targetId?: string | null
): void => {
    if (!paletteWorkspace || !blockly) {
        return;
    }
    const runtime = engine.vm?.runtime as Any;
    const target = targetById(targetId);
    const stage = (target && runtime?.getStageForTarget?.(target)) ??
        runtime?.getEditingStage?.() ?? runtime?.getTargetForStage?.();
    if (!stage) {
        return;
    }
    const type = blockly.BROADCAST_MESSAGE_VARIABLE_TYPE;
    const want = new Map<string, string>();
    for (const [id, variable] of Object.entries<Any>(stage.variables ?? {})) {
        if (variable?.type === type) {
            want.set(id, String(variable.name));
        }
    }
    blockly.Events.disable();
    try {
        for (const [id, name] of want) {
            const known = paletteWorkspace.getVariableById(id);
            if (!known) {
                // 同名的已经有了（flyout 自己按名字建的）就别再建第二条。
                if (!paletteWorkspace.getVariable(name, type)) {
                    paletteWorkspace.createVariable(name, type, id);
                }
            } else if (known.name !== name) {
                try { paletteWorkspace.renameVariableById(id, name); } catch { /* 重名就留着 */ }
            }
        }
        // 项目里已经没有的消息不再列：只清没有积木在用的。
        for (const model of paletteWorkspace.getVariablesOfType(type)) {
            const id = model?.getId?.();
            if (id && !want.has(id) && !paletteWorkspace.getVariableUsesById?.(id)?.length) {
                try { paletteWorkspace.getVariableMap().deleteVariable(model, true); } catch { /* 留着 */ }
            }
        }
    } finally {
        blockly.Events.enable();
    }
};

/**
 * 清掉积木栏自己那个工作区里的变量模型。
 *
 * 从积木栏往外拖一块变量积木，Blockly 先把它建在积木栏的工作区上（flyout 的
 * targetWorkspace），变量也跟着登记进那里的变量表；积木过桥去了代码区，变量模型却留在
 * 原地。积木栏里的积木按 id 先查这张表、查不到才用这次生成的临时变量 —— 于是改名之后，
 * 拖出去过的变量在积木栏里一直是拖出去那一刻的名字。
 *
 * 积木栏的工作区本来一块积木都没有，这张表里不该有东西。清的时候不发事件：积木栏工作区
 * 的 var_delete 会经 flyoutBlockListener 走到 VM，把真变量删掉。
 *
 * @param paletteWorkspace 积木栏自己的工作区。
 */
export const forgetPaletteVariables = (paletteWorkspace: Any): void => {
    let models: Any[] = [];
    try {
        models = paletteWorkspace?.getAllVariables?.() ?? [];
    } catch {
        return;
    }
    for (const model of models) {
        const id = model?.getId?.();
        try {
            // 广播消息是 syncPaletteBroadcasts 从舞台补进来的，不属于「残留」
            if (model?.type === 'broadcast_msg') {
                continue;
            }
            // 还有积木在用（拖到一半）就留着
            if (!id || paletteWorkspace.getVariableUsesById?.(id)?.length) {
                continue;
            }
            paletteWorkspace.getVariableMap().deleteVariable(model, true);
        } catch {
            // 删不掉就留着。
        }
    }
};

/**
 * The same repair for the variable reporter's own right-click menu.
 *
 * Its "rename"/"delete" entries exist *only* in the flyout -- on the workspace
 * the menu lists the other variables instead -- so this path was broken for
 * every user of it, not just in a corner.  The two entries are built from
 * factories read off Blockly.Constants.Data when the menu is opened, which is
 * what makes them replaceable from here.
 */
const installReporterMenuFix = (blockly: Any): void => {
    const constants = blockly?.Constants?.Data;
    if (!constants) {
        return;
    }
    const repair = (
        name: string, act: (home: Any, variable: Any) => void
    ): void => {
        const original = constants[name];
        if (typeof original !== 'function' || original.gandiWrapped) {
            return;
        }
        const wrapped = (block: Any, fieldName: string): (() => void) => {
            const fallback = original(block, fieldName);
            return function(this: Any): void {
                const workspace = block?.workspace;
                if (workspace?.isFlyout) {
                    const home = paletteSourceWorkspace(workspace.targetWorkspace);
                    const id = block.getField?.(fieldName)?.getVariable?.()?.getId?.();
                    const variable = id && home?.getVariableById?.(id);
                    if (variable) {
                        act(home, variable);
                        return;
                    }
                }
                fallback.call(this);
            };
        };
        wrapped.gandiWrapped = true;
        constants[name] = wrapped;
    };
    repair('RENAME_OPTION_CALLBACK_FACTORY',
        (home, variable) => blockly.Variables.renameVariable(home, variable));
    repair('DELETE_OPTION_CALLBACK_FACTORY',
        (home, variable) => home.deleteVariableById(variable.getId()));
};

interface DeleteBlocked {
    name: string;
    type?: string;
    sprites?: string[];
    unloadedScene?: boolean;
}

/** 拒绝删除时说的话：删的是谁、为什么不行、下一步该做什么。 */
const tellDeleteBlocked = (info: DeleteBlocked): void => {
    const noun = nounOf(info.type ?? '');
    const names = info.sprites ?? [];
    const shown = names.slice(0, 5).join('、') + (names.length > 5 ? '…' : '');
    let reason: string;
    if (names.length && info.unloadedScene) {
        reason = t('角色「{names}」和未加载的场景中仍有积木使用它。', {names: shown});
    } else if (names.length) {
        reason = t('角色「{names}」中仍有积木使用它。', {names: shown});
    } else {
        reason = t('未加载的场景中仍有积木使用它。');
    }
    void tell(
        t('无法删除{noun}「{name}」', {noun, name: info.name}),
        t('{reason}它是全局的，因此未被删除，当前角色中的积木也未改动。请先替换或移除这些积木中的它，再删除。',
            {reason})
    );
};

/**
 * 全局变量还有别的角色（场景）在用时，删除要在动手之前就拦下。
 *
 * 积木库的 deleteVariableById 先把**当前角色**里用到这个变量的积木全删掉，再通知 VM；
 * VM 发现别的角色还在用就拒绝删变量 —— 结果是积木没了、变量还在，还弹一个没有内容的框。
 * 所以在积木库动手之前先问 VM 一句，不行就原样不动、说清楚原因。
 */
let deleteGuardInstalled = false;
let lastBlockedAt = 0;
let lastBlockedId = '';

const installGlobalDeleteGuard = (blockly: Any): void => {
    const proto = blockly?.VariableMap?.prototype;
    if (!proto || proto.deleteVariableById?.gandiWrapped) {
        return;
    }
    const original = proto.deleteVariableById;
    const wrapped = function(this: Any, id: string): Any {
        // 事件禁用期间属于内部同步/加载，不是用户主动删除，不弹拦截框（#680）。
        if (!blockly.Events?.isEnabled?.()) {
            return original.call(this, id);
        }
        try {
            const runtime = engine.vm?.runtime as Any;
            const targetId = targetIdOfWorkspace(this.workspace) ?? engine.vm.editingTarget?.id;
            const target = targetById(targetId);
            const stage = (target && runtime?.getStageForTarget?.(target)) ??
                runtime?.getEditingStage?.() ?? runtime?.getTargetForStage?.();
            if (!this.workspace?.isFlyout && stage?.variables?.[id]) {
                // 积木库清掉的是这个工作区显示的角色的积木：钉住的窗口不一定是编辑目标
                const blockers = stage.globalVariableBlockers?.(id, targetId);
                if (blockers) {
                    const v = stage.variables[id];
                    tellDeleteBlocked({name: v.name, type: v.type, ...blockers});
                    return undefined;
                }
            }
        } catch (err) {
            console.warn('[variables] 删除前检查失败，照原样删', err);
        }
        return original.call(this, id);
    };
    wrapped.gandiWrapped = true;
    proto.deleteVariableById = wrapped;

    // 绕过积木库的删除（协作、脚本）直接到 VM 的，VM 拒绝时发这个事件，不再弹 alert。
    if (!deleteGuardInstalled) {
        deleteGuardInstalled = true;
        engine.vm?.runtime?.on?.('GLOBAL_VARIABLE_DELETE_BLOCKED', (info: DeleteBlocked & {id: string}) => {
            const now = Date.now();
            // 同一次删除会被两条监听链各报一次
            if (info.id === lastBlockedId && now - lastBlockedAt < 500) {
                return;
            }
            lastBlockedId = info.id;
            lastBlockedAt = now;
            tellDeleteBlocked(info);
        });
    }
};

/**
 * Let "rename"/"delete" work on a variable dropdown in the palette.
 *
 * The menu acts on `block.workspace`, which for a block in the palette is the
 * flyout's own workspace.  A flyout holds its variables in a *potential*
 * variable map -- previews, not the real thing -- so renaming threw ("tried to
 * rename a variable that didn't exist") and deleting quietly did nothing.
 *
 * Scratch does not hit this because its flyout belongs to the one workspace
 * that owns the variables.  Here the palette is a panel of its own, so the
 * variable's home has to be looked up: it is the workspace the palette is
 * currently describing.
 */
export const installVariableFieldFix = (blockly: Any): void => {
    installReporterMenuFix(blockly);
    installGlobalDeleteGuard(blockly);
    // 顺带把「改为全局变量 / 改为仅本场景」加进同一个菜单。装在这里是因为积木栏
    // 面板可以被关掉，而这一个函数积木栏和工作区两边都会调（见 BlocksPanel）。
    installVariableScopeMenu(blockly);
    const proto = blockly?.FieldVariable?.prototype;
    if (!proto || proto.onItemSelected?.gandiWrapped) {
        return;
    }
    const original = proto.onItemSelected;
    const wrapped = function(this: Any, menu: Any, menuItem: Any): Any {
        const workspace = this.sourceBlock_?.workspace;
        const choice = menuItem?.getValue?.();
        const renaming = choice === blockly.RENAME_VARIABLE_ID;
        const deleting = choice === blockly.DELETE_VARIABLE_ID;
        if (workspace?.isFlyout && (renaming || deleting)) {
            const home = paletteSourceWorkspace(workspace.targetWorkspace);
            const id = this.variable_?.getId?.();
            const variable = id && home?.getVariableById?.(id);
            if (variable) {
                if (renaming) {
                    blockly.Variables.renameVariable(home, variable);
                } else {
                    home.deleteVariableById(id);
                }
                return undefined;
            }
        }
        return original.call(this, menu, menuItem);
    };
    wrapped.gandiWrapped = true;
    proto.onItemSelected = wrapped;
};

/* -------------------------------------------------------------------------
 * 作用域
 * ------------------------------------------------------------------------- */

/**
 * 变量的三档作用域，和 VM 的 `getVariableScope` 一一对应。
 *
 * `scene`（仅本场景）和 `global` 一样存在舞台上、这个场景里所有角色都看得见，
 * 差别在**谁看得见**：场景变量**只存在于建它的那个场景**，换个场景积木栏里就没有它了
 * （和「仅本角色」对称）。建的那一刻两者一样，都按「全局」建 —— 分场景是建完之后再
 * 标一次的事。
 */
export type VariableScope = 'scene' | 'global' | 'local';

interface ScopeImpact {
    ok: boolean;
    /** 会被影响的场景名字（当前场景不算） */
    scenes: string[];
    /** 其中「自己那一份值会没掉」的那些 —— 只有改回全局时才有 */
    losesValues: string[];
    /** 积木会变成「未定义」的角色 —— 只有改成「仅本角色」时才有 */
    sprites?: string[];
    /** 这一步现在做不了的原因（名字撞了之类），能做就是 null */
    blocked?: string | null;
}

interface VariableOwner {
    targetId: string;
    name: string;
    isStage: boolean;
}

interface ScopeVM {
    getVariableScope?: (varId: string) => VariableScope;
    setVariableScope?: (varId: string, scope: VariableScope, opts?: {targetId?: string}) => boolean;
    getVariableScopeImpact?: (
        varId: string, scope: VariableScope, opts?: {targetId?: string}
    ) => ScopeImpact;
    getVariableOwner?: (varId: string) => VariableOwner | null;
}

const scopeVM = (): ScopeVM => engine.vm as ScopeVM;

/** 这个变量现在是哪一档。VM 还没有这套接口时给 null，界面上的入口跟着藏起来。 */
export const variableScopeOf = (varId: string): VariableScope | null => {
    try {
        return scopeVM().getVariableScope?.(varId) ?? null;
    } catch {
        return null;
    }
};

const nounOf = (varType: string): string => (varType === 'list' ? t('列表') : t('变量'));

/** 编辑场景的舞台上叫这个名字的那个变量：同名同类型的舞台变量只会有一个。 */
const stageVariableId = (name: string, varType: string): string | null => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const runtime = engine.vm.runtime as any;
    // 建在编辑场景那张表上（见 VM blocks.js 的 var_create），舞台在演的可能是别的场景
    const owned = (runtime?.getEditingStage?.() ?? runtime?.getTargetForStage?.())?.variables ?? {};
    for (const id of Object.keys(owned)) {
        const variable = owned[id];
        if (variable?.name === name && (variable?.type ?? '') === (varType ?? '')) {
            return id;
        }
    }
    return null;
};

/** 刚在对话框里选了「仅本场景」、VM 还没标上的那些（类型 + 名字）。 */
const pendingScene = new Set<string>();
const pendingKey = (name: string, varType: string): string => `${varType ?? ''}\u0000${name}`;

/**
 * 把刚建好的变量标成场景变量。
 *
 * Blockly 的事件是 `setTimeout(0)` 成批派发的：prompt 的回调返回时变量只存在于
 * Blockly 的工作区，VM 还没收到 `var_create`。所以这里按名字 + 类型等它出现，
 * 而不是当场去问 —— 名字在对话框里已经查过重了。
 */
export const markSceneScoped = (name: string, varType: string): void => {
    if (typeof scopeVM().setVariableScope !== 'function') {
        // VM 那边的接口还没落盘：变量照样建得出来，先当全局的用。
        return;
    }
    /*
     * 标上之前积木栏已经按「全局」画过一遍了（建变量时 Blockly 当场刷新积木栏）。
     * 等的这段时间里按名字认它是「本场景」，标完再让积木栏重画一次 —— 不然它就一直
     * 待在「全局」那一档底下，直到下一次别的原因刷新积木栏。
     */
    const key = pendingKey(name, varType);
    pendingScene.add(key);
    const done = (): void => {
        pendingScene.delete(key);
        notifySourcesChanged();
    };
    let left = 30;
    const tick = (): void => {
        const id = stageVariableId(name, varType);
        if (id) {
            try {
                scopeVM().setVariableScope?.(id, 'scene');
            } catch (err) {
                console.warn('[blocks] 变量作用域没设上', err);
            }
            done();
            return;
        }
        if (--left > 0) {
            window.setTimeout(tick, 16);
        } else {
            done();
        }
    };
    tick();
};

/** 这个变量现在归谁 —— 「仅本角色」那一档要说得出是哪个角色。 */
export const variableOwnerOf = (varId: string): VariableOwner | null => {
    try {
        return scopeVM().getVariableOwner?.(varId) ?? null;
    } catch {
        return null;
    }
};

/** 换过去会波及什么。VM 还没有这套接口时给 null。 */
export const scopeImpactOf = (
    varId: string, to: VariableScope, targetId?: string | null
): ScopeImpact | null => {
    try {
        return scopeVM().getVariableScopeImpact?.(
            varId, to, targetId ? {targetId} : undefined
        ) ?? null;
    } catch {
        return null;
    }
};

/**
 * 换一个变量的作用域，并说清楚这一下改了什么 —— 值的去向和别人的积木不是能撤销的小事。
 *
 * `targetId` 只在改成「仅本角色」时用得上：变量搬到那个角色身上，别的角色引用它的积木
 * 就变成「未定义」了。
 *
 * @param varId 变量 id。
 * @param to 改成哪一档。
 * @param varType `''` 是变量，`'list'` 是列表。
 * @param targetId 改成「仅本角色」时归给谁。
 * @return 改成没有。
 */
export const switchVariableScope = (
    varId: string, to: VariableScope, varType: string, targetId?: string | null
): boolean => {
    const noun = nounOf(varType);
    // 改完就问不到了：值的去向、谁的积木会失效，都得先问清楚，改完了才好说
    const impact = scopeImpactOf(varId, to, targetId);
    if (impact?.blocked) {
        toast.error(impact.blocked);
        return false;
    }
    let done = false;
    try {
        done = scopeVM().setVariableScope?.(
            varId, to, targetId ? {targetId} : undefined
        ) === true;
    } catch {
        done = false;
    }
    if (!done) {
        toast.error(t('这个{noun}的作用域改不了', {noun}));
        return false;
    }
    if (to === 'global') {
        const lost = impact?.losesValues.length ?? 0;
        toast.success(t('已改为全局{noun}{p}', {noun, p: lost > 0 ? t('，另有 {lost} 个场景中的值已丢失', {lost}) : ''}));
    } else if (to === 'scene') {
        toast.success(t('已改为仅本场景，其他场景不再包含它'));
    } else {
        const who = variableOwnerOf(varId)?.name ?? t('这个角色');
        const broke = impact?.sprites?.length ?? 0;
        toast.success(
            t('已改为仅本角色，仅「{who}」可用{p}', {who, p: broke > 0 ? t('，{broke} 处其他积木已失效', {broke}) : ''})
        );
    }
    // 积木栏里那三档小标题要跟着换一档
    notifySourcesChanged();
    /*
     * 改作用域动的是变量表和别人的积木，一步都不进撤销栈。
     *
     * 不压这道闸的话，用户改完随手按 Ctrl+Z 撤掉的是上一次的积木编辑；再按一下，
     * 那个变量会从舞台和角色两边一起消失 —— 包括刚搬到舞台、别的角色可能正在用的
     * 那一份。见 blocks/undoBarrier。
     */
    pushUndoBarrier(t('修改{noun}作用域', {noun}));
    return true;
};

/* ---- 积木栏里的分档 ---------------------------------------------------------- */

/** 三档的小标题。从大到小，和新建对话框里那一排一个顺序。 */
const SCOPE_ORDER: VariableScope[] = ['global', 'scene', 'local'];
const SCOPE_LABEL: Record<VariableScope, string> = {
    global: tm('全局'),
    scene: tm('本场景'),
    local: tm('本角色')
};

const scopeLabelNode = (scope: VariableScope): Any => {
    const label = document.createElement('label');
    label.setAttribute('text', t(SCOPE_LABEL[scope]));
    // flyout_button.js 认这个属性，CSS 才抓得住（见 panels.css 的 .gandiScopeLabel）
    label.setAttribute('web-class', 'gandiScopeLabel');
    return label;
};

const tagOf = (el: Any): string => String(el?.tagName ?? '').toLowerCase();

/**
 * 积木栏里这个变量归哪一档。刚建好、VM 还没收到 var_create 的那一小会儿，VM 哪张表里都
 * 没有它，getVariableScope 会答「本角色」；这时按工作区里那份模型的 isLocal 算。
 */
const scopeForPalette = (varId: string): VariableScope => {
    const scope = variableScopeOf(varId);
    if (!scope) {
        return 'global';
    }
    if (scope === 'local' && !variableOwnerOf(varId)) {
        const model = paletteSourceWorkspace()?.getVariableById?.(varId);
        if (model && !model.isLocal) {
            return 'global';
        }
    }
    return scope;
};

/**
 * 变量名里 `分类//名字` 的分类；分类和名字都得非空，多级时取最后一个 `//` 之前的整段，
 * 以 `:` 结尾的不算（`https://…`）。积木上的显示用 gandi-blocks 的
 * `Blockly.FieldVariable.splitCategory`，两边规则一致，改一边要改另一边。
 */
export const categoryOfName = (name: string): string => {
    const at = name.lastIndexOf('//');
    if (at <= 0 || at >= name.length - 2) {
        return '';
    }
    const cat = name.slice(0, at);
    return cat.endsWith(':') ? '' : cat;
};

/** 名字里去掉分类的那一段。 */
export const shortNameOf = (name: string): string => {
    const cat = categoryOfName(name);
    return cat ? name.slice(cat.length + 2) : name;
};

/** 一段连着的变量（或列表）积木，按作用域分档，每档前面加一条小标题。 */
const groupRun = (run: Any[]): Any[] => {
    const byScope = new Map<VariableScope, Any[]>();
    for (const el of run) {
        // 拿不到作用域（VM 还没有这套接口）时一律当全局。
        const varType = el.getAttribute('type') === 'data_listcontents' ? 'list' : '';
        const scope = pendingScene.has(pendingKey(String(el.textContent ?? ''), varType)) ?
            'scene' :
            scopeForPalette(el.getAttribute('id'));
        const group = byScope.get(scope);
        if (group) {
            group.push(el);
        } else {
            byScope.set(scope, [el]);
        }
    }
    const present = SCOPE_ORDER.filter(scope => byScope.has(scope));
    // 即使只有一个变量也要说明作用域；空分类仍不画多余标题。
    if (present.length === 0) {
        return run;
    }
    const out: Any[] = [];
    const folding = foldingOn();
    for (const scope of present) {
        out.push(scopeLabelNode(scope));
        const items = byScope.get(scope) ?? [];
        // 24 的间隙原来记在最后一块变量积木上，重排之后要跟着挪到新的最后一块
        items.forEach(el => el.removeAttribute('gap'));
        // 名字里 `分类//名字` 的分类只在积木栏分组：名字、id 一个字不动，积木上还是全名，
        // 所以 TurboWarp / Scratch / Gandi 2 打开看到的就是原样的变量。
        // 即使关掉「标题可折叠」，也和自制积木一样保留静态分类小标题（#694）。
        const plain: Any[] = [];
        const cats = new Map<string, Any[]>();
        for (const el of items) {
            const cat = categoryOfName(String(el.textContent ?? '').trim());
            if (!cat) {
                plain.push(el);
            } else if (cats.has(cat)) {
                cats.get(cat)?.push(el);
            } else {
                cats.set(cat, [el]);
            }
        }
        out.push(...plain);
        const varType = run[0]?.getAttribute('type') === 'data_listcontents' ? 'list' : 'var';
        for (const [cat, blocks] of cats) {
            if (!folding) {
                const label = document.createElement('label');
                label.setAttribute('text', cat);
                out.push(label);
                const gap = document.createElement('sep');
                gap.setAttribute('gap', '12');
                out.push(gap);
                out.push(...blocks);
                continue;
            }
            // 折叠键带上作用域和种类：全局的「战斗」和本角色的「战斗」是两组，各折各的
            const key = foldKey('variables', `${scope}/${varType}/${cat}`);
            const collapsed = isFoldCollapsed(key);
            out.push(foldRowElement(document, key, cat, collapsed, blocks.length));
            const gap = document.createElement('sep');
            gap.setAttribute('gap', '12');
            out.push(gap);
            if (!collapsed) {
                out.push(...blocks);
            }
        }
    }
    out[out.length - 1].setAttribute('gap', '24');
    return out;
};

/**
 * 把积木栏「变量」分类里的变量和列表按作用域分档。
 *
 * 一个角色看得见的变量来自三个地方 —— 所有场景共用的、这个场景自己的、这个角色自己的 ——
 * 而积木栏原来把它们排成一列，名字挨着名字，谁也看不出哪个是哪个。作用域不是细节：删角色、
 * 换场景、复制角色的时候，它决定这个变量还在不在。
 *
 * 分档只加标题，不改积木本身，所以拖出来的还是同一块积木。每个非空作用域都有标题，
 * 单个变量和列表也不例外。
 *
 * @param xmlList `Blockly.DataCategory` 生成的那一串。
 * @return 分好档的那一串。
 */
export const labelVariableGroups = (xmlList: Any[]): Any[] => {
    if (!Array.isArray(xmlList)) {
        return xmlList;
    }
    /*
     * 有分类标题时积木栏里的读数积木只写名字，没有标题（「标题可折叠」关着）时按重名规则
     * 带分类。积木是在这串 XML 交出去之后才画的，所以在这里告诉积木库就赶得上。
     */
    const FieldVariable = (window as Any).Blockly?.FieldVariable;
    if (FieldVariable) {
        FieldVariable.paletteGroupedByCategory = true;
        // 积木栏自己的变量表是空的，「设为」那几块数重名要到它服务的那个工作区里数
        FieldVariable.paletteSourceWorkspace = paletteSourceWorkspace();
    }
    const out: Any[] = [];
    let i = 0;
    while (i < xmlList.length) {
        const el = xmlList[i];
        const type = tagOf(el) === 'block' ? el.getAttribute('type') : null;
        if (type !== 'data_variable' && type !== 'data_listcontents') {
            out.push(el);
            i += 1;
            continue;
        }
        const run: Any[] = [];
        while (
            i < xmlList.length &&
            tagOf(xmlList[i]) === 'block' &&
            xmlList[i].getAttribute('type') === type
        ) {
            run.push(xmlList[i]);
            i += 1;
        }
        out.push(...groupRun(run));
    }
    return out;
};

/**
 * 菜单里那一条：开那个作用域对话框。
 *
 * 从前这里是一条「改为全局变量 / 改为仅本场景」的对倒，够用是因为舞台上只有两档；
 * 加上「仅本角色」之后一条说不完了 —— 而且这一档是搬家：别的角色引用它的积木会变成
 * 「未定义」，那句话得有地方说，菜单项上没有。
 */
const addScopeOption = (block: Any, fieldName: string, options: Any[]): void => {
    if (block.isCollapsed?.()) {
        return;
    }
    const variable = block.getField?.(fieldName)?.getVariable?.();
    const varId = variable?.getId?.();
    // 云变量的值在云上，没有场景、角色之分。
    if (!varId || variable.isCloud) {
        return;
    }
    // null 是 VM 还没有这套接口，那就当没有这一档。
    if (!variableScopeOf(varId)) {
        return;
    }
    const varType = variable.type ?? '';
    // 积木栏里那块的「当前角色」要问积木栏在描述谁；工作区里的那块问它自己那个工作区。
    const workspace = block.workspace;
    const from = workspace?.isFlyout ?
        paletteSourceWorkspace(workspace.targetWorkspace) :
        workspace;
    // 改名和改作用域是同一个对话框：菜单里原有的「修改变量名」换成它，不再另摆一条。
    const merged = {
        enabled: true,
        text: t('修改{p}…', {p: nounOf(varType)}),
        callback: () => askVariableScope({
            varId,
            varType,
            name: variable.name ?? '',
            targetId: targetIdOfWorkspace(from),
            rename: name => {
                try {
                    from?.renameVariableById?.(varId, name);
                } catch (err) {
                    console.warn('[blocks] 变量改名没成功', err);
                }
            }
        })
    };
    const Msg = (window as Any).Blockly?.Msg;
    const renameAt = options.findIndex(one =>
        one?.text === Msg?.RENAME_VARIABLE || one?.text === Msg?.RENAME_LIST);
    if (renameAt >= 0) {
        options[renameAt] = merged;
    } else {
        options.push(merged);
    }
};

/**
 * 变量和列表的右键菜单里加一条切作用域的。
 *
 * 菜单是 scratch-blocks 用 mixin 拼的（`blocks_vertical/data.js` 的
 * `CUSTOM_CONTEXT_MENU_GET_VARIABLE_MIXIN`），而 mixin 是在积木 init 的时候被整个
 * 拷到积木实例上的 —— 所以只能换掉那个对象上的函数，而且得赶在积木建出来之前。
 * 跟着 Blockly 加载一起装正好：那时候一个积木都还没有。
 */
export const installVariableScopeMenu = (blockly: Any): void => {
    const constants = blockly?.Constants?.Data;
    if (!constants) {
        return;
    }
    const patch = (mixinName: string, fieldName: string): void => {
        const mixin = constants[mixinName];
        const original = mixin?.customContextMenu;
        if (typeof original !== 'function' || original.gandiWrapped) {
            return;
        }
        const wrapped = function(this: Any, options: Any[]): void {
            original.call(this, options);
            addScopeOption(this, fieldName, options);
        };
        wrapped.gandiWrapped = true;
        mixin.customContextMenu = wrapped;
    };
    patch('CUSTOM_CONTEXT_MENU_GET_VARIABLE_MIXIN', 'VARIABLE');
    patch('CUSTOM_CONTEXT_MENU_GET_LIST_MIXIN', 'LIST');
};
