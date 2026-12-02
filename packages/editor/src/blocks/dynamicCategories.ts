/**
 * Make the palette's Variables and My Blocks categories show the project's
 * own variables and custom blocks.
 *
 * Those two categories are not fixed XML: scratch-blocks generates them, at
 * the moment the category is opened, from the workspace the flyout belongs to.
 * In Scratch that is the same workspace the scripts are in, so it finds the
 * sprite's variables and its `define` hats and there is nothing to arrange.
 *
 * Here the palette is a panel of its own, and its workspace is empty and always
 * will be -- so both categories came up with nothing in them but their buttons.
 * The generators are re-registered to run against whichever workspace is
 * showing the sprite being edited, which is also what makes the blocks they
 * produce carry the right variable ids.
 *
 * The three buttons -- Make a Variable, Make a List, Make a Block -- are looked
 * up on the palette's own workspace by the flyout, so they are registered here
 * too, pointed at the same place.
 */

import {engine} from '@/vm/engine';
import {relaySceneManageButton} from '@/scenes/managePanel';
import {focusedTarget} from './paletteFocus';
import {foldKey, foldRowElement, foldingOn, isFoldCollapsed} from './foldGroups';
import {
    forgetPaletteVariables, labelVariableGroups, syncPaletteBroadcasts, syncVariables
} from './variables';
import {t} from '@/i18n';
import {enhancedBlocksOn} from './enhancedBlocks';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/** 积木库给自制积木分类小标题打的记号（gandi-blocks 的 Procedures.makeCategoryLabel_）。 */
const PROCEDURE_CATEGORY_CLASS = 'procedureCategoryLabel';

/** 「自制积木」这一类在 toolbox 里的 id（makeToolboxXml.js），折叠键的前半截。 */
const MY_BLOCKS_CATEGORY_ID = 'myBlocks';

/** Workspaces that are showing a sprite, by target id. */
const byTarget = new Map<string, Any>();

/**
 * What each workspace is showing.
 *
 * byTarget answers "where can I read this sprite's variables", and one
 * workspace per sprite is enough for that.  This answers the other direction
 * -- "whose scripts am I looking at" -- which needs every workspace, because a
 * sprite's files are several workspaces showing the same sprite.
 */
const views = new Map<Any, {targetId: string; fileId: string}>();
let editingTargetId: string | null = null;

/**
 * Told when the answer to "what should the palette show" changes.
 *
 * A workspace panel injects Blockly and loads its sprite's blocks well after
 * the project has finished loading -- seconds later, for a big one.  The
 * palette builds its categories once, when it is injected, so without being
 * told it would have generated Variables and My Blocks while there was still
 * nothing to read them from, and left them empty for good.
 */
const listeners = new Set<() => void>();

export const onSourcesChanged = (fn: () => void): (() => void) => {
    listeners.add(fn);
    return () => {
        listeners.delete(fn);
    };
};

/*
 * Told once, however many times it changed.
 *
 * Rebuilding the palette is not cheap -- it regenerates every category and
 * every block in the open flyout -- and what changes it is a stream of small
 * events: each block of a sprite arriving, each workspace registering.
 * Choosing a sprite with twenty-five thousand blocks asked for two hundred
 * rebuilds and took forty seconds, all of it to arrive at the one palette the
 * last of them would have produced.
 *
 * So the ask is collected and answered once, on the next frame.  Nothing here
 * needs to be synchronous: the palette is a picture of the project, and the
 * project has finished changing by the time the frame is drawn.
 */
let pending = 0;

const tell = (): void => {
    pending = 0;
    for (const fn of [...listeners]) {
        fn();
    }
};

const announce = (): void => {
    if (pending) {
        return;
    }
    pending = typeof requestAnimationFrame === 'function' ?
        requestAnimationFrame(tell) :
        (setTimeout(tell, 0) as unknown as number);
};

/**
 * Something other than the set of workspaces changed what the palette should
 * show -- a global block defined in another sprite, most of all.
 */
export const notifySourcesChanged = (): void => announce();

export const registerSourceWorkspace = (
    targetId: string, workspace: Any, fileId = ''
): (() => void) => {
    byTarget.set(targetId, workspace);
    views.set(workspace, {targetId, fileId});
    announce();
    return () => {
        views.delete(workspace);
        if (byTarget.get(targetId) === workspace) {
            // Another page of the same sprite may still be open, and it can
            // answer for the sprite just as well.  Without this, closing the
            // second of two pages would leave the palette unable to find the
            // sprite at all -- Variables would list some other sprite's, and
            // a new one would be made on that sprite.
            let heir: Any = null;
            for (const [candidate, view] of views) {
                if (view.targetId === targetId) {
                    heir = candidate;
                    break;
                }
            }
            if (heir) {
                byTarget.set(targetId, heir);
            } else {
                byTarget.delete(targetId);
            }
            announce();
        }
    };
};

/**
 * A panel that switched to another page in place.
 *
 * The workspace is the same one; what it is showing is not, and anything that
 * asks "which page is this" -- moving a script to another page, most of all --
 * would otherwise be told the page it was showing when it opened.
 */
export const updateView = (workspace: Any, fileId: string): void => {
    const view = views.get(workspace);
    if (view && view.fileId !== fileId) {
        views.set(workspace, {targetId: view.targetId, fileId});
    }
};

/**
 * Which sprite a workspace is showing.  The dropdown menus ask this, so a
 * costume menu opened in one sprite's workspace lists that sprite's costumes
 * whatever else is on screen; see menus.ts.
 */
export const targetIdOfWorkspace = (workspace: Any): string | null =>
    views.get(workspace)?.targetId ?? null;

/** Which sprite and which of its files a workspace is showing. */
export const viewOfWorkspace = (workspace: Any): {targetId: string; fileId: string} | null =>
    views.get(workspace) ?? null;

export const setEditingTarget = (targetId: string | null): void => {
    if (targetId === editingTargetId) {
        return;
    }
    editingTargetId = targetId;
    announce();
};

/**
 * The workspace the palette should describe.  The sprite being edited if one of
 * its workspaces is open; failing that any open workspace, so the palette is
 * still useful when only a pinned one is on screen.
 */
/**
 * 钉死的积木栏：这个积木栏工作区只服务这一个角色。
 *
 * 内置模式下每个工作区面板自带一个积木栏，它当然只描述自己那个工作区，不跟着
 * 「最后点过的工作区」走 —— 不然点一下别的面板，这一格里的变量列表就换成别人的。
 */
const pins = new Map<Any, string>();

export const pinPaletteTarget = (paletteWorkspace: Any, targetId: string | null): void => {
    if (targetId) {
        pins.set(paletteWorkspace, targetId);
    } else {
        pins.delete(paletteWorkspace);
    }
    announce();
};

/** 这个积木栏工作区钉在哪个角色上；没钉返回 null。 */
export const pinnedPaletteTarget = (paletteWorkspace: Any): string | null =>
    (paletteWorkspace && pins.get(paletteWorkspace)) ?? null;

const source = (fallback: Any): Any => {
    // 钉死的积木栏只认自己那个工作区；那个工作区还没建起来就先用 fallback。
    const pinned = pinnedPaletteTarget(fallback);
    if (pinned) {
        return byTarget.get(pinned) ?? fallback;
    }
    // The workspace last worked in is the one the palette is serving, so its
    // variables are the ones listed and a new variable goes to its sprite.
    const focused = focusedTarget();
    if (focused && byTarget.has(focused)) {
        return byTarget.get(focused);
    }
    if (editingTargetId && byTarget.has(editingTargetId)) {
        return byTarget.get(editingTargetId);
    }
    const first = byTarget.values().next();
    return first.done ? fallback : first.value;
};

/**
 * The workspace the palette is currently describing.
 *
 * The palette's flyout is generated against this one but belongs to the
 * palette's own, so anything that starts from a block in the flyout and needs
 * to reach the sprite it came from has to ask here rather than follow
 * `targetWorkspace`.  Editing a custom block from the palette is exactly that.
 */
export const paletteSourceWorkspace = (fallback: Any = null): Any => source(fallback);

/**
 * 积木栏「自制积木」里，全局的和本角色的分开列。
 *
 * 全局积木在积木栏里跟本角色自己的积木排成一列、按名字排序，谁也看不出哪个是哪个
 * —— 而这不是细节：全局积木改一次定义，所有角色跟着变；删角色的时候它也不会跟着
 * 走。跟变量那边一样只加小标题，不动积木本身（见 blocks/variables 的
 * `labelVariableGroups`）。
 *
 * 只有一档的作品不画标题：一条「本角色」压在所有积木头上，说的是一句谁都知道的话。
 *
 * @param xmlList `Blockly.Procedures.flyoutCategory` 生成的那一串。
 * @return 分好档的那一串；只有一档时原样返回。
 */
const labelProcedureGroups = (xmlList: Any[]): Any[] => {
    if (!Array.isArray(xmlList)) {
        return xmlList;
    }
    /*
     * 积木库交来的一串已经按**分类**排好：没分类的在前，然后每个分类一条
     * `<label web-class="procedureCategoryLabel">` 领着它的积木（见 gandi-blocks 的
     * Blockly.Procedures.flyoutCategory）。这里再按作用域切一刀 —— 全局 / 本角色是
     * 更大的一层，分类是它里面的小节 —— 并把分类标题换成可折叠的一行。
     */
    interface Section {
        name: string;
        colour: string;
        /** 积木库给的那条分类标题；折叠关着时原样放回去。 */
        label: Any;
        global: Any[];
        local: Any[];
    }
    const head: Any[] = [];
    const sections: Section[] = [{name: '', colour: '', label: null, global: [], local: []}];
    let current = sections[0];
    for (const el of xmlList) {
        const tag = String(el?.tagName ?? '').toLowerCase();
        if (tag === 'label' && el.getAttribute('web-class') === PROCEDURE_CATEGORY_CLASS) {
            current = {
                name: el.getAttribute('category') ?? el.getAttribute('text') ?? '',
                colour: el.getAttribute('colour') ?? '',
                label: el,
                global: [],
                local: []
            };
            sections.push(current);
            continue;
        }
        const type = tag === 'block' ? el.getAttribute('type') : null;
        if (typeof type !== 'string' || !type.startsWith('procedures_call')) {
            // 「制作新的积木」那颗按钮和 `procedures_return` 都排在前面，原样留着。
            head.push(el);
            continue;
        }
        const mutation = el.querySelector?.('mutation');
        (mutation?.getAttribute('isglobal') === 'true' ? current.global : current.local).push(el);
    }
    const hasGlobal = sections.some(section => section.global.length > 0);
    const hasLocal = sections.some(section => section.local.length > 0);

    const scopeLabel = (text: string): Any => {
        const el = document.createElement('label');
        el.setAttribute('text', text);
        // flyout_button.js 认这个属性，CSS 才抓得住（跟变量那边共用一个样式）
        el.setAttribute('web-class', 'gandiScopeLabel');
        return el;
    };
    /*
     * 一个作用域里的内容：没分类的积木直接铺，每个分类一行可折叠的标题。
     *
     * 折叠键按分类名记（`myBlocks::分类名`），不分作用域：同一个分类在全局和本角色
     * 两档里各出现一次时，折的是「这个分类」。
     */
    const scope = (which: 'global' | 'local'): Any[] => {
        const out: Any[] = [];
        // 积木栏设置里关了「标题可折叠」：分类标题就是积木库给的那条普通标签，积木全铺出来。
        const folding = foldingOn();
        for (const section of sections) {
            const items = section[which];
            if (items.length === 0) {
                continue;
            }
            if (!section.name) {
                out.push(...items);
                continue;
            }
            if (!folding) {
                out.push(section.label, ...items);
                continue;
            }
            const key = foldKey(MY_BLOCKS_CATEGORY_ID, section.name);
            const collapsed = isFoldCollapsed(key);
            out.push(foldRowElement(document, key, section.name, collapsed, items.length, section.colour));
            // 标题行和它下面第一块积木之间收紧一点，读得出「一组」（和 applyFoldGroups 一致）。
            const gap = document.createElement('sep');
            gap.setAttribute('gap', '12');
            out.push(gap);
            if (!collapsed) {
                out.push(...items);
            }
        }
        return out;
    };
    if (hasGlobal && hasLocal) {
        return [
            ...head,
            scopeLabel(t('全局')), ...scope('global'),
            scopeLabel(t('本角色')), ...scope('local')
        ];
    }
    return [...head, ...scope(hasGlobal ? 'global' : 'local')];
};

/**
 * 同一个角色别的积木页上定义的自制积木。
 *
 * 积木页只是编辑器这边的分页，脚本都在同一个角色身上（见 files/codeFiles）；可一个工作区
 * 只装着它正在显示的那一页，积木库从工作区里找定义，于是积木栏「自制积木」只列出这一页的，
 * 换一页、换个角色再回来，别的页上做的积木就拿不到了（反馈 #48）。这里从 VM 里把这个角色
 * 所有原型块读出来，补上工作区里没有的那些。
 *
 * @param workspace 积木库要列自制积木的那个工作区。
 * @param have 工作区里已经有的 proccode，不再重复。
 */
const otherPageProcedureMutations = (blockly: Any, workspace: Any, have: Set<string>): Any[] => {
    const targetId = targetIdOfWorkspace(workspace);
    if (!targetId) {
        return [];
    }
    const runtime = engine.vm.runtime as Any;
    const target = runtime.getTargetById(targetId) ?? runtime.scenes?.getTargetInAnyScene?.(targetId);
    const blocks = target?.blocks;
    if (!blocks?._blocks || !blocks.mutationToXML) {
        return [];
    }
    const out: Any[] = [];
    for (const id of Object.keys(blocks._blocks)) {
        const block = blocks._blocks[id];
        const code = block?.mutation?.proccode;
        if (block?.opcode !== 'procedures_prototype' || typeof code !== 'string' || have.has(code) ||
                workspace.getBlockById?.(id)) {
            continue;
        }
        try {
            const dom = blockly.Xml.textToDom(`<xml>${blocks.mutationToXML(block.mutation)}</xml>`).firstChild;
            if (dom) {
                // 和工作区里那份一样（mutationToDom(true)）：调用块要按它补上参数的影子。
                dom.setAttribute('generateshadows', 'true');
                out.push(dom);
                have.add(code);
            }
        } catch {
            // 读不出来的少列一块，不耽误别的。
        }
    }
    return out;
};

/** 让积木库列自制积木时把同角色别的积木页上的也算上。只装一次。 */
const includeOtherPages = (blockly: Any): void => {
    const procedures = blockly?.Procedures;
    if (!procedures?.allProcedureMutations || procedures.allProcedureMutations.gandiAllPages_) {
        return;
    }
    const original = procedures.allProcedureMutations;
    const wrapped = (root: Any): Any[] => {
        const mutations: Any[] = original(root);
        if (!views.has(root)) {
            return mutations;
        }
        const have = new Set<string>(mutations.map((m: Any) => m.getAttribute('proccode')));
        return [...mutations, ...otherPageProcedureMutations(blockly, root, have)];
    };
    (wrapped as Any).gandiAllPages_ = true;
    procedures.allProcedureMutations = wrapped;
};

/** 积木栏工作区；`Flyout.show` 前要给它补广播消息。 */
const palettes = new WeakSet<object>();
let flyoutShowWrapped = false;

export const installDynamicCategories = (blockly: Any, paletteWorkspace: Any): void => {
    includeOtherPages(blockly);
    palettes.add(paletteWorkspace);
    /*
     * 广播消息要在**画积木之前**补进积木栏的变量表：事件分类的积木最先建，它们的下拉初值
     * 取的就是那张表里排第一的消息（field_variable 的 initFlyoutBroadcast_）；等到变量
     * 分类的回调里再补就晚了。showAll_ / refreshSelection 都经 Flyout.show，包这一处。
     */
    if (!flyoutShowWrapped && blockly?.Flyout?.prototype?.show) {
        flyoutShowWrapped = true;
        const show = blockly.Flyout.prototype.show;
        blockly.Flyout.prototype.show = function (this: Any, xmlList: Any): Any {
            const palette = this.targetWorkspace_;
            if (palette && palettes.has(palette) && !this.showing_) {
                // 改名会刷新积木栏，刷新又回到这里：换作品时同名的消息改不过去，就一直转。写法同下面的变量同步
                const holders = [palette, palette.targetWorkspace].filter(Boolean);
                const was = holders.map(w => w.toolboxRefreshEnabled_);
                holders.forEach(w => { w.toolboxRefreshEnabled_ = false; });
                try {
                    syncPaletteBroadcasts(blockly, palette, targetIdOfWorkspace(source(palette)));
                } catch (err) {
                    console.warn('[blocks] 同步广播消息失败', err);
                } finally {
                    holders.forEach((w, i) => { w.toolboxRefreshEnabled_ = was[i]; });
                }
            }
            return show.call(this, xmlList);
        };
    }
    // Generating a category registers these on the workspace it was generated
    // against, and the flyout looks them up on its own target -- the palette --
    // so they would never be found.  Registered here against the same source.
    //
    // They are registered again after every generation because the generators
    // register their own, aimed at whatever workspace they were given, and the
    // palette's copy is the one the flyout will use: whichever was written last
    // wins, so ours has to be last.
    const registerButtons = (): void => {
        paletteWorkspace.registerButtonCallback('CREATE_VARIABLE', () => {
            blockly.Variables.createVariable(source(paletteWorkspace), null, '');
        });
        paletteWorkspace.registerButtonCallback('CREATE_LIST', () => {
            blockly.Variables.createVariable(
                source(paletteWorkspace), null, blockly.LIST_VARIABLE_TYPE
            );
        });
        paletteWorkspace.registerButtonCallback('CREATE_PROCEDURE', () => {
            blockly.Procedures.createProcedureDefCallback_(source(paletteWorkspace));
        });
        /*
         * 扩展自己放在积木栏里的按钮。
         *
         * 扩展除了积木还能往分类里塞按钮（`blockType: 'button'`），点了要调回扩展
         * 自己的方法 —— B 站视频扩展的「上传视频并转换为 Base64」就是这么来的。
         * 没有这一条，Blockly 画出按钮之后在控制台留一句「Buttons should have
         * callbacks」，点上去什么都不会发生。
         *
         * callbackData 是 `扩展ID_方法名`，VM 那边照着找扩展对象上的方法。
         */
        paletteWorkspace.registerButtonCallback('EXTENSION_CALLBACK', (button: Any) => {
            /*
             * 整个按钮对象交过去，不要只给 callbackData_。
             *
             * VM 那边自己会取 id（`button.callbackData_ ?? button`），随后把**这个
             * 对象**当参数喂给扩展的回调 —— 只传 id 的话扩展拿到的是一个字符串。
             *
             * 还要自己兜一下底：runtime.handleExtensionButtonPress 找不到回调时会
             * 直接 `callback(button)` 调用 undefined，整个积木栏跟着炸。扩展没注册
             * 就当按钮不存在。
             */
            // 场景扩展那颗「管理场景…」在这个 VM 上的回调是坏的（见
            // scenes/managePanel），接管了就别再交给 VM；VM 补好之后它自己让回去。
            if (relaySceneManageButton(String(button?.callbackData_ ?? ''))) {
                return;
            }
            try {
                engine.vm.handleExtensionButtonPress(button);
            } catch (err) {
                console.warn('[blocks] 扩展按钮没有可用的回调', button, err);
            }
        });
        /*
         * 「打开文档」按钮，callbackData 是一个网址。
         *
         * 只放行 http/https：这串东西来自作品文件，作品是互相传的，不校验的话
         * 一个 `javascript:` 的链接点下去就在编辑器里执行了。
         */
        paletteWorkspace.registerButtonCallback('OPEN_DOCUMENTATION', (button: Any) => {
            const href = String(button?.callbackData_ ?? '');
            try {
                const url = new URL(href);
                if (url.protocol === 'http:' || url.protocol === 'https:') {
                    window.open(href, '_blank', 'noopener,noreferrer');
                }
            } catch {
                // 不是个网址，就当没这回事。
            }
        });
    };

    /*
     * 变量和列表是两个分类，内容不同、同步那一步一样。
     *
     * 两边都得先把变量表补齐（下面那段注释讲的就是为什么），所以做成一个工厂，
     * 只有「取哪一半」不一样。
     */
    const dataCategory = (pick: (ws: Any) => Any[]) =>
        (ws: Any) => {
            const from = source(ws);
            /*
             * The list is read off a workspace, and a workspace only knows the
             * variables its blocks refer to (see blocks/variables).  Catching
             * it up here is what makes a variable nothing uses stay listed.
             *
             * 但这个回调是在 `Flyout.show` **里面**跑的，而 createVariable 每建一个
             * 新变量都会同步刷新积木栏 —— 刷新就是再 show 一次：三十几个变量的作品
             * 装进来时嵌了十六层，内层把外层刚建好的积木回收掉，外层接着排版就摸到
             * 死积木（`svgGroup_` 为 null 的 setAttribute）。这就是「积木栏偶发出问题」。
             *
             * 此刻正在 show，刷新是多余的：回调返回的 XML 就是按刚同步完的变量生成的。
             * 所以把刷新标记压住。不能用 setToolboxRefreshEnabled(true) 来恢复，它重新
             * 打开时自己会刷一次；直接把原值放回去。刷新看的是持有积木栏的那个工作区
             * 的标记（源工作区没有 toolbox_，走 targetWorkspace 那一支），两边都压。
             */
            const holders = [from, from?.targetWorkspace, ws].filter(
                (w, i, all) => w && all.indexOf(w) === i
            );
            const was = holders.map(w => w.toolboxRefreshEnabled_);
            holders.forEach(w => { w.toolboxRefreshEnabled_ = false; });
            try {
                syncVariables(blockly, from, targetIdOfWorkspace(from));
            } finally {
                holders.forEach((w, i) => { w.toolboxRefreshEnabled_ = was[i]; });
            }
            // 积木栏自己的变量表里留着的旧模型会盖过这次生成的名字（见 blocks/variables）。
            // 没有代码区可读时 source 退回积木栏本身，那时它的变量就是要列的那些。
            if (from !== ws) {
                forgetPaletteVariables(ws);
            }
            // 全局 / 本场景 / 本角色 分开列，每个非空作用域都画标题（见 blocks/variables）
            const xml = labelVariableGroups(pick(from));
            registerButtons();
            return xml;
        };

    paletteWorkspace.registerToolboxCategoryCallback(
        blockly.VARIABLE_CATEGORY_NAME,
        dataCategory((ws: Any) => blockly.DataCategory.variables(ws))
    );
    /*
     * 「(thing) 在 [列表] 中的数量」（原版增强，反馈 #600）排在「[列表] 包含 (thing)?」后面。
     * 列表分类是积木库 DataCategory 生成的，在这里补，不改积木库的 core：两块积木的输入一样
     * （LIST 字段 + ITEM 文本），照抄那一块换个类型就行。
     */
    const withItemCount = (xml: Any[]): Any[] => {
        if (!enhancedBlocksOn()) {
            return xml;
        }
        const at = xml.findIndex(el => el?.getAttribute?.('type') === 'data_listcontainsitem');
        if (at < 0) {
            return xml;
        }
        const count = xml[at].cloneNode(true);
        count.setAttribute('type', 'data_itemcountinlist');
        return [...xml.slice(0, at + 1), count, ...xml.slice(at + 1)];
    };
    paletteWorkspace.registerToolboxCategoryCallback(
        blockly.LIST_CATEGORY_NAME,
        dataCategory((ws: Any) => withItemCount(blockly.DataCategory.lists(ws)))
    );
    paletteWorkspace.registerToolboxCategoryCallback(
        blockly.PROCEDURE_CATEGORY_NAME,
        (ws: Any) => {
            const xml = labelProcedureGroups(blockly.Procedures.flyoutCategory(source(ws)));
            registerButtons();
            return xml;
        }
    );

    registerButtons();
};

/** Redraw the open category, after the sprite being edited has changed. */
export const refreshPalette = (paletteWorkspace: Any): void => {
    const toolbox = paletteWorkspace?.getToolbox?.();
    if (toolbox && toolbox.refreshSelection) {
        toolbox.refreshSelection();
    }
};
