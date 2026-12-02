const adapter = require('./adapter');
const mutationAdapter = require('./mutation-adapter');
const xmlEscape = require('../util/xml-escape');
const MonitorRecord = require('./monitor-record');
const Clone = require('../util/clone');
const {Map} = require('immutable');
const BlocksExecuteCache = require('./blocks-execute-cache');
const BlocksRuntimeCache = require('./blocks-runtime-cache');
const log = require('../util/log');
const Variable = require('./variable');
const getMonitorIdForBlockWithArgs = require('../util/get-monitor-id');
const uid = require('../util/uid');
const StateManager = require('./state-manager');
const {isStaleInput, isStaleField, isOperatorField} = require('../util/extensible-blocks.js');
const {isAsyncMutation} = require('./async-procedure');

/**
 * 「每次读取时重新计算」的参数：原型 mutation 的 argumentoptions 里那一项写成 `{"type": "lazy"}`。
 *
 * 调用时不先求值，定义里每读一次参数就在调用处重新算一遍调用处放进来的积木（见
 * blocks/scratch3_procedures 的 _callProcedure 和编译器的 procedures.lazyArgument）。只对数字或文本、
 * 布尔两种参数有效；积木堆、积木堆参数写了也不算。原版 Scratch、更早的 Gandi 不认这一项，按普通参数。
 * @param {object} mutation 原型的 mutation。
 * @returns {?Array<boolean>} 每个参数一项；一个都没有时是 null（绝大多数积木，不多分配）。
 */
const lazyArgumentsOf = function (mutation) {
    const written = mutation && mutation.argumentoptions;
    if (typeof written !== 'string' || written.indexOf('lazy') === -1) return null;
    let options;
    try {
        options = JSON.parse(written);
    } catch (e) {
        return null;
    }
    if (!Array.isArray(options)) return null;
    const types = (String(mutation.proccode).match(/(?:^|[^\\])%([nbscp])/g) || [])
        .map(hole => hole.charAt(hole.length - 1));
    let any = false;
    const flags = types.map((type, i) => {
        const entry = options[i];
        const lazy = (type === 's' || type === 'n' || type === 'b') && !!entry && typeof entry === 'object' &&
            !Array.isArray(entry) && entry.type === 'lazy';
        if (lazy) any = true;
        return lazy;
    });
    return any ? flags : null;
};

/**
 * @fileoverview
 * Store and mutate the VM block representation,
 * and handle updates from Scratch Blocks events.
 */

/**
 * Create a block container.
 * @param {Runtime} runtime The runtime this block container operates within
 * @param {boolean} optNoGlow Optional flag to indicate that blocks in this container
 * should not request glows. This does not affect glows when clicking on a block to execute it.
 */
class Blocks {
    constructor (runtime, optNoGlow) {
        this.runtime = runtime;

        /**
         * 积木内容的版本号：经过这个容器的每次增、删、改、移 +1。
         *
         * 编辑器把切走的角色的工作区原样留着（gandi-gui-3.0 的 blocks/workspacePool），
         * 切回来时拿它和停放那一刻比：没变就一定没人动过；变了却没收到
         * TARGET_BLOCKS_CHANGED，说明有条路径改了积木没吭声，只能整页重建。
         * 只是个计数，不进存档。
         * @type {number}
         */
        this.editVersion = 0;

        /**
         * All blocks in the workspace.
         * Keys are block IDs, values are metadata about the block.
         * @type {Object.<string, Object>}
         */
        this._blocks = {};

        /**
         * All top-level scripts in the workspace.
         * A list of block IDs that represent scripts (i.e., first block in script).
         * @type {Array.<String>}
         */
        this._scripts = [];

        /**
         * Runtime Cache
         * @type {{inputs: {}, procedureParamNames: {}, procedureDefinitions: {}}}
         * @private
         */
        Object.defineProperty(this, '_cache', {writable: true, enumerable: false});
        /**
         * The scripts runtime.allScriptsByOpcodeDo last found here, and the token of the call that asked.
         * @type {?object}
         */
        this._hatMemoToken = null;
        this._hatMemoScripts = null;

        this._cache = {
            /**
             * Cache block inputs by block id
             * @type {object.<string, !Array.<object>>}
             */
            inputs: {},
            /**
             * Cache procedure Param Names by block id
             * @type {object.<string, ?Array.<string>>}
             */
            procedureParamNames: {},
            /**
             * Cache procedure definitions by block id
             * @type {object.<string, ?string>}
             */
            procedureDefinitions: {},

            /**
             * A cache for execute to use and store on. Only available to
             * execute.
             * @type {object.<string, object>}
             */
            _executeCached: {},

            /**
             * A cache of block IDs and targets to start threads on as they are
             * actively monitored.
             * @type {Array<{blockId: string, target: Target}>}
             */
            _monitored: null,

            /**
             * A cache of hat opcodes to collection of theads to execute.
             * @type {object.<string, object>}
             */
            scripts: {},

            /**
             * tw: A cache of top block (usually hat, but not always) opcodes to compiled scripts.
             * @type {object.<string, object>}
             */
            compiledScripts: {},

            /**
             * tw: A cache of procedure code opcodes to a parsed intermediate representation
             * @type {object.<string, object>}
             */
            compiledProcedures: {},

            /**
             * tw: Whether populateProcedureCache has been run
             */
            proceduresPopulated: false
        };

        /**
         * Flag which indicates that blocks in this container should not glow.
         * Blocks will still glow when clicked on, but this flag is used to control
         * whether the blocks in this container can request a glow as part of
         * a running stack. E.g. the flyout block container and the monitor block container
         * should not be able to request a glow, but blocks containers belonging to
         * sprites should.
         * @type {boolean}
         */
        this.forceNoGlow = optNoGlow || false;
    }

    /**
     * Get the cached compilation result of a block.
     * @param {string} blockId ID of the top block.
     * @returns {{success: boolean; value: any}|null} Cached success or error, or null if there is no cached value.
     */
    getCachedCompileResult (blockId) {
        if (Object.prototype.hasOwnProperty.call(this._cache.compiledScripts, blockId)) {
            return this._cache.compiledScripts[blockId];
        }
        return null;
    }

    /**
     * Set the cached compilation result of a script.
     * @param {string} blockId ID of the top block.
     * @param {*} value The compilation result to store.
     */
    cacheCompileResult (blockId, value) {
        this._cache.compiledScripts[blockId] = {
            success: true,
            value: value
        };
    }

    /**
     * Set the cached error of a script.
     * @param {string} blockId ID of the top block.
     * @param {*} error The error to store.
     */
    cacheCompileError (blockId, error) {
        this._cache.compiledScripts[blockId] = {
            success: false,
            value: error
        };
    }

    /**
     * Blockly inputs that represent statements/branch.
     * are prefixed with this string.
     * @const{string}
     */
    static get BRANCH_INPUT_PREFIX () {
        return 'SUBSTACK';
    }

    /**
     * Provide an object with metadata for the requested block ID.
     * @param {!string} blockId ID of block we have stored.
     * @return {?object} Metadata about the block, if it exists.
     */
    getBlock (blockId) {
        return this._blocks[blockId];
    }

    /**
     * Get all known top-level blocks that start scripts.
     * @return {Array.<string>} List of block IDs.
     */
    getScripts () {
        return this._scripts;
    }

    /**
      * Get the next block for a particular block
      * @param {?string} id ID of block to get the next block for
      * @return {?string} ID of next block in the sequence
      */
    getNextBlock (id) {
        const block = this._blocks[id];
        return (typeof block === 'undefined') ? null : block.next;
    }

    /**
     * Get the branch for a particular C-shaped block.
     * @param {?string} id ID for block to get the branch for.
     * @param {?number} branchNum Which branch to select (e.g. for if-else).
     * @return {?string} ID of block in the branch.
     */
    getBranch (id, branchNum) {
        const block = this._blocks[id];
        if (typeof block === 'undefined') return null;
        if (!branchNum) branchNum = 1;

        let inputName = Blocks.BRANCH_INPUT_PREFIX;
        if (branchNum > 1) {
            inputName += branchNum;
        }

        // Empty C-block?
        const input = block.inputs[inputName];
        return (typeof input === 'undefined') ? null : input.block;
    }

    /**
     * Get the opcode for a particular block
     * @param {?object} block The block to query
     * @return {?string} the opcode corresponding to that block
     */
    getOpcode (block) {
        return (typeof block === 'undefined') ? null : block.opcode;
    }

    /**
     * Get all fields and their values for a block.
     * @param {?object} block The block to query.
     * @return {?object} All fields and their values.
     */
    getFields (block) {
        return (typeof block === 'undefined') ? null : block.fields;
    }

    /**
     * Get all non-branch inputs for a block.
     * @param {?object} block the block to query.
     * @return {?Array.<object>} All non-branch inputs and their associated blocks.
     */
    getInputs (block) {
        if (typeof block === 'undefined') return null;
        let inputs = this._cache.inputs[block.id];
        if (typeof inputs !== 'undefined') {
            return inputs;
        }

        inputs = {};
        for (const input in block.inputs) {
            // Ignore blocks prefixed with branch prefix.
            if (input.substring(0, Blocks.BRANCH_INPUT_PREFIX.length) !==
                Blocks.BRANCH_INPUT_PREFIX) {
                inputs[input] = block.inputs[input];
            }
        }

        this._cache.inputs[block.id] = inputs;
        return inputs;
    }

    /**
     * Get mutation data for a block.
     * @param {?object} block The block to query.
     * @return {?object} Mutation for the block.
     */
    getMutation (block) {
        return (typeof block === 'undefined') ? null : block.mutation;
    }

    /**
     * Get the top-level script for a given block.
     * @param {?string} id ID of block to query.
     * @return {?string} ID of top-level script block.
     */
    getTopLevelScript (id) {
        let block = this._blocks[id];
        if (typeof block === 'undefined') return null;
        while (block.parent !== null) {
            block = this._blocks[block.parent];
            if (typeof block === 'undefined') return null;
        }
        return block.id;
    }

    // CCW: get all Global Procedures mutation
    getGlobalProceduresXML () {
        const globalProcedures = [];
        for (const id in this._blocks) {
            if (!this._blocks.hasOwnProperty(id)) continue;
            const block = this._blocks[id];
            if (block.opcode === 'procedures_definition') {
                const internal = this._getCustomBlockInternal(block);
                if (internal && internal.mutation) {
                    if (internal.mutation.isglobal === 'true') {
                        this._cache.procedureDefinitions[internal.mutation.proccode] = id; // The outer define block id
                        globalProcedures.push(this.mutationToXML(internal.mutation));
                    }
                } else {
                    log.error(`The data format for this custom block(id:${id}) does not conform to the standard.`);
                }
            }
        }
        return globalProcedures;
    }

    /**
     * Get the procedure definition for a given name.
     * @param {?string} name Name of procedure to query.
     * @return {?string} ID of procedure definition.
     */
    getProcedureDefinition (name) {
        const blockID = this._cache.procedureDefinitions[name];
        if (typeof blockID !== 'undefined') {
            return blockID;
        }

        for (const id in this._blocks) {
            if (!Object.prototype.hasOwnProperty.call(this._blocks, id)) continue;
            const block = this._blocks[id];
            if (block.opcode === 'procedures_definition') {
                // tw: make sure that populateProcedureCache is kept up to date with this method
                const internal = this._getCustomBlockInternal(block);
                if (internal && internal.mutation.proccode === name) {
                    this._cache.procedureDefinitions[name] = id; // The outer define block id
                    return id;
                }
            }
        }

        this._cache.procedureDefinitions[name] = null;
        return null;
    }

    // CCW: global procedures
    getGlobalProcedureAndTarget (name) {
        for (let index = 0; index < this.runtime.targets.length; index++) {
            const target = this.runtime.targets[index];
            const definition = target.blocks.getProcedureDefinition(name);
            if (definition) {
                return [definition, target];
            }
        }
        return [null, null];
    }

    /**
     * Get names and ids of parameters for the given procedure.
     * @param {?string} name Name of procedure to query.
     * @return {?Array.<string>} List of param names for a procedure.
     */
    getProcedureParamNamesAndIds (name) {
        return this._getProcedureParamNamesIdsAndDefaults(name).slice(0, 2);
    }

    /**
     * Get names, ids, and defaults of parameters for the given procedure.
     * @param {?string} name Name of procedure to query.
     * @return {?Array.<string>} List of param names for a procedure.
     */
    _getProcedureParamNamesIdsAndDefaults (name) {
        const cachedNames = this._cache.procedureParamNames[name];
        if (typeof cachedNames !== 'undefined') {
            return cachedNames;
        }

        for (const id in this._blocks) {
            if (!Object.prototype.hasOwnProperty.call(this._blocks, id)) continue;
            const block = this._blocks[id];
            if (block.opcode === 'procedures_prototype' &&
                block.mutation.proccode === name) {
                // tw: make sure that populateProcedureCache is kept up to date with this method
                const names = JSON.parse(block.mutation.argumentnames);
                const ids = JSON.parse(block.mutation.argumentids);
                const defaults = JSON.parse(block.mutation.argumentdefaults);

                // 第四项：异步运行（engine/async-procedure.js）；第五项：每次读取时重新计算的参数。跟着这份缓存一起失效
                this._cache.procedureParamNames[name] = [names, ids, defaults, isAsyncMutation(block.mutation),
                    lazyArgumentsOf(block.mutation)];
                return this._cache.procedureParamNames[name];
            }
        }

        const addonBlock = this.runtime.getAddonBlock(name);
        if (addonBlock) {
            this._cache.procedureParamNames[name] = addonBlock.namesIdsDefaults;
            return addonBlock.namesIdsDefaults;
        }

        this._cache.procedureParamNames[name] = null;
        return null;
    }

    /** CCW: for global procedure
     * Get names, ids, and defaults of parameters for the given procedure.
     * @param {?string} name Name of procedure to query.
     * @param {?boolean} isGlobal need look up procedures from all runtime targets
     * @return {?Array.<any>} List of param names for a procedure.
     */
    getProcedureParamNamesIdsAndDefaults (name, isGlobal) {
        if (isGlobal) {
            // CCW find global procedure from runtime targets
            // TODO: cache target id in mutation can improve efficiency
            for (let index = 0; index < this.runtime.targets.length; index++) {
                const target = this.runtime.targets[index];
                const paramNamesIdsAndDefaults = target.blocks._getProcedureParamNamesIdsAndDefaults(name);
                if (paramNamesIdsAndDefaults) {
                    return [paramNamesIdsAndDefaults, target];
                }
            }
        } else {
            const paramNamesIdsAndDefaults = this._getProcedureParamNamesIdsAndDefaults(name);
            return [paramNamesIdsAndDefaults, null];
        }
        return [null, null];
    }

    /**
     * tw: Setup the procedureParamNames and procedureDefinitions caches all at once.
     * This makes subsequent calls to these methods faster.
     */
    populateProcedureCache () {
        if (this._cache.proceduresPopulated) {
            return;
        }
        for (const id in this._blocks) {
            if (!Object.prototype.hasOwnProperty.call(this._blocks, id)) continue;
            const block = this._blocks[id];

            if (block.opcode === 'procedures_prototype') {
                const name = block.mutation.proccode;
                if (!this._cache.procedureParamNames[name]) {
                    const names = JSON.parse(block.mutation.argumentnames);
                    const ids = JSON.parse(block.mutation.argumentids);
                    const defaults = JSON.parse(block.mutation.argumentdefaults);
                    this._cache.procedureParamNames[name] = [names, ids, defaults, isAsyncMutation(block.mutation),
                    lazyArgumentsOf(block.mutation)];
                }
                continue;
            }

            if (block.opcode === 'procedures_definition') {
                const internal = this._getCustomBlockInternal(block);
                if (internal) {
                    const name = internal.mutation.proccode;
                    if (!this._cache.procedureDefinitions[name]) {
                        this._cache.procedureDefinitions[name] = id;
                    }
                    continue;
                }
            }
        }
        this._cache.proceduresPopulated = true;
    }

    // CCW: update global procedure caller when editing
    updateGlobalProcedure (oldProccode, newMutation) {
        const updatedBlocks = [];
        Object.values(this._blocks).forEach(originalBlock => {
            if (originalBlock.opcode.startsWith('procedures_call') &&
                originalBlock.mutation.isglobal === 'true' &&
                originalBlock.mutation.proccode === oldProccode) {
                // only proccode/warp/argumentIds_ can editing
                // isglobal and isreporter does not allow editing
                const block = JSON.parse(JSON.stringify(originalBlock));
                block.mutation.proccode = newMutation.getProcCode();
                block.mutation.warp = newMutation.getWarp();
                const newArgIds = newMutation.argumentIds_;
                const oldArgIds = JSON.parse(block.mutation.argumentids); // store old argument to compare
                block.mutation.argumentids = JSON.stringify(newMutation.argumentIds_);

                for (const inputId in block.inputs) {
                    if (!newArgIds.includes(inputId)) { // delete inputs that are no longer exist in definition
                        delete block.inputs[inputId];
                    }
                }

                const newArgTypes = newMutation.getProcCode().split(' %')
                    .filter(s => s === 'b' || s === 's');
                let i = 0;
                for (const argId of newArgIds) {
                    if (!oldArgIds.includes(argId) && newArgTypes[i] !== 'b') { // add new input block except boolean
                        const id = uid();
                        this._blocks[id] = {
                            id: id,
                            opcode: 'text',
                            inputs: {},
                            fields: {
                                TEXT: {
                                    name: 'TEXT',
                                    value: ''
                                }
                            },
                            next: null,
                            topLevel: false,
                            parent: block.id,
                            shadow: true,
                            x: 0,
                            y: 0
                        };
                        block.inputs[argId] = {
                            name: argId,
                            block: id,
                            shadow: id
                        };
                    }
                    i += 1;
                }
                // for collaboration
                this._blocks[block.id] = block;
                updatedBlocks.push(block.id);
            }
        });
        return updatedBlocks;
    }

    duplicate () {
        const newBlocks = new Blocks(this.runtime, this.forceNoGlow);
        newBlocks._blocks = Clone.simple(this._blocks);
        newBlocks._scripts = Clone.simple(this._scripts);
        return newBlocks;
    }
    // ---------------------------------------------------------------------

    /**
     * Create event listener for blocks, variables, and comments. Handles validation and
     * serves as a generic adapter between the blocks, variables, and the
     * runtime interface.
     * @param {object} e Blockly "block" or "variable" event
     * @param {string} source Who triggered this function
     * @param {?Target} optTarget The target these edits belong to.  Defaults to
     *     whichever target is being edited, which is the right answer only
     *     while there is one workspace.  A GUI showing several sprites'
     *     workspaces at once has to say which one an event came from, or every
     *     edit -- and every variable created along the way -- is filed against
     *     whichever sprite happens to be selected.
     */
    blocklyListen (e, source, optTarget) {
        // Validate event
        if (!e || typeof e !== 'object') return;
        if (typeof e.blockId !== 'string' && typeof e.varId !== 'string' &&
            typeof e.commentId !== 'string') {
            return;
        }
        const editingTarget = optTarget || this.runtime.getEditingTarget();
        // flyout/monitor 是编辑器事件，不在工程卸载窗口凭空创建变量或改变监视器。
        if ((source === 'flyout' || source === 'monitor') && !editingTarget) return;
        /*
         * 舞台变量落在**这个 target 自己那个场景**的舞台上，不是前台那一份。
         *
         * 用户在 A 里建一个全局变量时舞台可能正演着 B（积木切走了）。走前台就把它建在
         * B 的表上，A 的积木栏里看不见它，存盘也在别人名下。
         */
        const stage = this.runtime.getStageForTarget(editingTarget);

        // UI event: clicked scripts toggle in the runtime.
        if (e.element === 'stackclick') {
            // Run it against the target this listener was made for, not
            // against whichever one happens to be selected. An editor showing
            // several sprites at once has a workspace per sprite; without
            // this, clicking a script in any workspace but the selected
            // sprite's looks for that block in the wrong target and nothing
            // runs -- no thread, no glow, no reported value. With one editing
            // target, optTarget is that target and nothing changes.
            this.runtime.toggleScript(e.blockId, {stackClick: true, target: editingTarget});
            return;
        }

        const editingTargetId = editingTarget && editingTarget.originalTargetId;
        // Block create/update/destroy
        switch (e.type) {
        case 'create': {
            const newBlocks = adapter(e);
            const addedBlocks = [];
            // A create event can create many blocks. Add them all.
            for (let i = 0; i < newBlocks.length; i++) {
                if (this.createBlock(newBlocks[i], source)) {
                    addedBlocks.push(newBlocks[i]);
                }
            }
            if (source === 'default' && addedBlocks.length) {
                this.runtime.emitTargetBlocksChanged(editingTargetId, ['add', newBlocks]);
            }
            break;
        }
        case 'change':
            this.changeBlock({
                id: e.blockId,
                element: e.element,
                name: e.name,
                value: e.newValue,
                recordUndo: e.recordUndo,
                targetId: editingTargetId,
                target: editingTarget,
                source: source
            });
            break;
        case 'move':
            this.moveBlock({
                id: e.blockId,
                oldParent: e.oldParentId,
                oldInput: e.oldInputName,
                oldCoordinate: e.oldCoordinate,
                newParent: e.newParentId,
                newInput: e.newInputName,
                newCoordinate: e.newCoordinate,
                targetId: editingTargetId,
                source: source
            });
            break;
        case 'dragOutside':
            this.runtime.emitBlockDragUpdate(e.isOutside);
            break;
        case 'endDrag':
            this.runtime.emitBlockDragUpdate(false /* areBlocksOverGui */);
            // Drag blocks onto another sprite
            if (e.isOutside) {
                const newBlocks = adapter(e);
                let newBatchElements = [[], []];
                if (e.batchElements) {
                    newBatchElements = e.batchElements.map(elements => elements.map(xml => adapter({xml: xml})));
                }
                this.runtime.emitBlockEndDrag(newBlocks, e.blockId, newBatchElements);
            }
            break;
        case 'delete':
            // Don't accept delete events for missing blocks,
            // or shadow blocks being obscured.
            if (!Object.prototype.hasOwnProperty.call(this._blocks, e.blockId) ||
                this._blocks[e.blockId].shadow) {
                return;
            }
            // Inform any runtime to forget about glows on this script.
            if (this._blocks[e.blockId].topLevel) {
                this.runtime.quietGlow(e.blockId);
            }
            {
                /*
                 * 只删积木库这次真的删掉的那些（e.ids：被删积木在工作区上的全部子孙）。
                 *
                 * VM 里可能挂着工作区上没有的积木：积木库加载时遇到父积木没有的口，会把那一段静默
                 * 跳过（gandi-blocks core/xml.js），VM 里却还连着。按 VM 的树递归删，这些看不见的
                 * 积木会跟着上级一起没了，协作时还会同步给所有人。它们改成独立脚本留下，再让编辑器
                 * 画出来。见 gandi3 docs/collaboration/block-legality-design.md §5.1。
                 */
                const params = {
                    targetId: editingTargetId,
                    source: source
                };
                if (Array.isArray(e.ids) && e.ids.length) {
                    params.onlyIds = new Set(e.ids);
                    params.rescued = [];
                    params.rescueAt = this._rootPosition(e.blockId);
                }
                this.deleteBlock(e.blockId, params);
                if (params.rescued && params.rescued.length) {
                    log.warn(`kept ${params.rescued.length} block(s) the editor was not showing`, params.rescued);
                    const rescued = params.rescued;
                    const targetId = editingTargetId;
                    // 下一轮再说：这一轮是编辑器自己的删除事件，同步发的通知会被当成它自己的回声吞掉
                    setTimeout(() => this.runtime.emitTargetBlocksChanged(targetId, ['remote', {changed: rescued}]), 0);
                }
            }
            break;
        case 'var_create':
            this.resetCache(); // tw: more aggressive cache resetting
            // Check if the variable being created is global or local
            // If local, create a local var on the current editing target, as long
            // as there are no conflicts, and the current target is actually a sprite
            // If global or if the editing target is not present or we somehow got
            // into a state where a local var was requested for the stage,
            // create a stage (global) var after checking for name conflicts
            // on all the sprites.
            if (e.isLocal && editingTarget && !editingTarget.isStage && !e.isCloud) {
                if (!editingTarget.lookupVariableById(e.varId)) {
                    editingTarget.createVariable(e.varId, e.varName, e.varType);
                    this.emitProjectChanged();
                }
            } else {
                if (stage.lookupVariableById(e.varId)) {
                    // Do not re-create a variable if it already exists
                    return;
                }
                // Check for name conflicts in all of the targets
                // 新建全局变量时，所有场景的局部同名都算冲突（Scratch 规则）
                const allTargets = this.runtime.scenes ?
                    this.runtime.scenes.allOriginalTargets() :
                    this.runtime.targets.filter(t => t.isOriginal);
                for (const target of allTargets) {
                    if (target.lookupVariableByNameAndType(e.varName, e.varType, true)) {
                        return;
                    }
                }
                stage.createVariable(e.varId, e.varName, e.varType, e.isCloud);
                this.emitProjectChanged();
            }
            break;
        case 'var_rename':
            if (editingTarget && Object.prototype.hasOwnProperty.call(editingTarget.variables, e.varId)) {
                const originalTargetId = editingTarget.originalTargetId;
                const variable = editingTarget.variables[e.varId];
                // This is a local variable, rename on the current target
                editingTarget.renameVariable(e.varId, e.newName);
                // Update all the blocks on the current target that use
                // this variable
                editingTarget.blocks.updateBlocksAfterVarRename(e.varId, e.newName);
                this.emitProjectChanged();
                // Note: e.varType may be null
                this.runtime.emitTargetVariablesChanged(originalTargetId,
                    [e.varId, variable.type, 'update', {name: e.newName}]
                );
                this.runtime.emitMonitorsChanged(['update', e.varId, {name: e.newName}]);
            } else {
                const originalTargetId = stage.originalTargetId;
                const variable = stage.variables[e.varId];
                // This is a global variable
                stage.renameVariable(e.varId, e.newName);

                // Update all blocks on all targets that use the renamed variable
                // 休眠场景的积木也引用这个全局变量
                const targets = this.runtime.scenes ? this.runtime.scenes.allOriginalTargets() : this.runtime.targets;
                const tempMap = {};
                for (let i = 0; i < targets.length; i++) {
                    const currTarget = targets[i];
                    const affectedBlocks = currTarget.blocks.updateBlocksAfterVarRename(e.varId, e.newName);
                    if (affectedBlocks.length) {
                        tempMap[currTarget.id] = affectedBlocks;
                    }
                }
                this.runtime.affectedBlocksAfterVarRename = tempMap;
                this.emitProjectChanged();
                // Note: e.varType may be null
                this.runtime.emitTargetVariablesChanged(originalTargetId,
                    [e.varId, variable.type, 'update', {name: e.newName}]
                );
                this.runtime.emitMonitorsChanged(['update', e.varId, {name: e.newName}]);
            }
            break;
        case 'var_delete': {
            this.resetCache(); // tw: more aggressive cache resetting
            const target = (editingTarget && Object.prototype.hasOwnProperty.call(editingTarget.variables, e.varId)) ?
                editingTarget : stage;
            target.deleteVariable(e.varId);
            this.emitProjectChanged();
            break;
        }
        case 'comment_create':
            this.resetCache(); // tw: comments can affect compilation
            // The target this listener was made for, not whichever one is
            // selected: an editor showing several sprites at once would
            // otherwise put every note on the selected sprite.
            if (editingTarget) {
                const currTarget = editingTarget;
                currTarget.createComment(e.commentId, e.blockId, e.text,
                    e.xy.x, e.xy.y, e.width, e.height, e.minimized);

                if (currTarget.comments[e.commentId].x === null &&
                        currTarget.comments[e.commentId].y === null) {
                    // Block comments imported from 2.0 projects are imported with their
                    // x and y coordinates set to null so that scratch-blocks can
                    // auto-position them. If we are receiving a create event for these
                    // comments, then the auto positioning should have taken place.
                    // Update the x and y position of these comments to match the
                    // one from the event.
                    currTarget.comments[e.commentId].x = e.xy.x;
                    currTarget.comments[e.commentId].y = e.xy.y;
                }
            }
            this.emitProjectChanged();
            break;
        case 'comment_change':
            this.resetCache(); // tw: comments can affect compilation
            if (editingTarget) {

                const currTarget = editingTarget;
                if (!Object.prototype.hasOwnProperty.call(currTarget.comments, e.commentId)) {
                    log.warn(`Cannot change comment with id ${e.commentId} because it does not exist.`);
                    return;
                }
                const comment = currTarget.comments[e.commentId];
                const change = e.newContents_;
                const changedData = {};
                if (Object.prototype.hasOwnProperty.call(change, 'minimized')) {
                    comment.minimized = change.minimized;
                    changedData.minimized = comment.minimized;
                }
                if (Object.prototype.hasOwnProperty.call(change, 'width') &&
                    Object.prototype.hasOwnProperty.call(change, 'height')) {
                    comment.width = change.width;
                    comment.height = change.height;
                    changedData.width = comment.width;
                    changedData.height = comment.height;
                }
                if (Object.prototype.hasOwnProperty.call(change, 'text')) {
                    comment.text = change.text;
                    changedData.text = comment.text;
                }
                if (source === 'default') {
                    this.runtime.emitTargetCommentsChanged(currTarget.originalTargetId,
                        ['update', e.commentId, changedData]
                    );
                }
                this.emitProjectChanged();
            }
            break;
        case 'comment_move':
            if (editingTarget) {
                const currTarget = editingTarget;
                if (currTarget && !Object.prototype.hasOwnProperty.call(currTarget.comments, e.commentId)) {
                    log.warn(`Cannot change comment with id ${e.commentId} because it does not exist.`);
                    return;
                }
                const comment = currTarget.comments[e.commentId];
                const newCoord = e.newCoordinate_;
                comment.x = newCoord.x;
                comment.y = newCoord.y;
                if (source === 'default') {
                    this.runtime.emitTargetCommentsChanged(currTarget.originalTargetId,
                        ['update', e.commentId, {x: comment.x, y: comment.y}]
                    );
                }
                this.emitProjectChanged();
            }
            break;
        case 'comment_delete':
            this.resetCache(); // tw: comments can affect compilation
            if (editingTarget) {
                const currTarget = editingTarget;
                if (!Object.prototype.hasOwnProperty.call(currTarget.comments, e.commentId)) {
                    // If we're in this state, we have probably received
                    // a delete event from a workspace that we switched from
                    // (e.g. a delete event for a comment on sprite a's workspace
                    // when switching from sprite a to sprite b)
                    return;
                }
                delete currTarget.comments[e.commentId];
                if (e.blockId) {
                    const block = currTarget.blocks.getBlock(e.blockId);
                    if (!block) {
                        log.warn(`Could not find block referenced by comment with id: ${e.commentId}`);
                        return;
                    }
                    delete block.comment;
                }
                this.runtime.emitTargetCommentsChanged(currTarget.originalTargetId, ['delete', e.commentId]);
                this.emitProjectChanged();
            }
            break;

        case 'blockHidden':
            if (this.runtime.getEditingTarget()) {
                const currTarget = this.runtime.getEditingTarget();
                const block = currTarget.blocks.getBlock(e.blockId);
                if (e.hidden) {
                    block.hidden = true;
                } else {
                    delete block.hidden;
                }
            }
            break;
        case 'blockLocked':
            if (this.runtime.getEditingTarget()) {
                const currTarget = this.runtime.getEditingTarget();
                const block = currTarget.blocks.getBlock(e.blockId);
                if (e.locked) {
                    block.locked = true;
                } else {
                    delete block.locked;
                }
            }
        }
    }

    // ---------------------------------------------------------------------

    /**
     * Reset all runtime caches.
     */
    resetCache (checkGlobalProcedures = true) {
        // CCW: 检查要重置的缓存是否有全局积木
        if (checkGlobalProcedures) {
            /**
             * Check if a block is a global procedure.
             * @param {*} id Block ID
             * @returns {boolean} Whether the block is a global procedure
             */
            const isGlobalProcedure = (id) => {
                if (!id) return false;
                if (!this._blocks.hasOwnProperty(id)) return false;
                const block = this._blocks[id];
                if (block.opcode !== 'procedures_definition') {
                    return false;
                }
                const internal = this._getCustomBlockInternal(block);
                return internal && internal.mutation && internal.mutation.isglobal === 'true';
            }
            const procedureIds = Object.values(this._cache.procedureDefinitions);
            // 有全局积木，需要同时清空所有角色的缓存
            if (procedureIds.some(isGlobalProcedure)) {
                // TODO: 记录全局积木依赖关系，只清空受影响的角色的缓存
                // 休眠场景的角色也可能调用这个全局积木
                const allTargets = this.runtime.scenes ?
                    this.runtime.scenes.allOriginalTargets() :
                    this.runtime.targets;
                for (const target of allTargets) {
                    if (target.isOriginal) {
                        target.blocks.resetCache(false); // 避免递归调用
                    }
                }
            }
        }
        // Any block change can change which variables only ever hold numbers; the compiler re-checks.
        // It can also add or remove the last script with some opcode; see Runtime.hasScriptsForOpcode.
        if (this.runtime) {
            this.runtime._numericVariablesDirty = true;
            this.runtime._scriptOpcodePresence = null;
        }
        this._cache.inputs = {};
        this._cache.procedureParamNames = {};
        this._cache.procedureDefinitions = {};
        this._cache._executeCached = {};
        this._cache._monitored = null;
        this._cache.scripts = {};
        this._cache.compiledScripts = {};
        this._cache.compiledProcedures = {};
        this._cache.proceduresPopulated = false;
    }

    /**
     * Emit a project changed event if this is a block container
     * that can affect the project state.
     */
    emitProjectChanged () {
        if (!this.forceNoGlow) {
            this.runtime.emitProjectChanged();
        }
    }

    emitCustomBlockArgumentsLengthChanged () {
        this.runtime.emitCustomBlockArgumentsLengthChanged();
    }

    /**
     * Block management: create blocks and scripts from a `create` event
     * @param {!object} block Blockly create event to be processed
     * @return {boolean} Whether the block successfully created
     */
    createBlock (block, source) {
        // Does the block already exist?
        // Could happen, e.g., for an unobscured shadow.
        if (Object.prototype.hasOwnProperty.call(this._blocks, block.id)) {
            return false;
        }
        // Create new block.
        this._blocks[block.id] = block;
        // Push block id to scripts array.
        // Blocks are added as a top-level stack if they are marked as a top-block
        // (if they were top-level XML in the event).
        if (block.topLevel) {
            this._addScript(block.id);
        }
        this.editVersion++;

        this.resetCache();

        // When custom blocks are added or deleted, it may be necessary to update the toolbox
        if (source === 'default' && block.opcode === 'procedures_definition') {
            this.emitCustomBlockArgumentsLengthChanged();
        }

        // A new block was actually added to the block container,
        // emit a project changed event
        this.emitProjectChanged();
        return true;
    }

    /**
     * Block management: change block field values
     * @param {!object} args Blockly change event to be processed
     * @param {boolean} isRuntimeOp Whether it is an operation at run time
     */
    changeBlock (args, isRuntimeOp) {
        // Validate
        if (['field', 'mutation', 'checkbox'].indexOf(args.element) === -1) return;
        let block = this._blocks[args.id];
        if (typeof block === 'undefined') return;
        switch (args.element) {
        case 'field': {
            // TODO when the field of a monitored block changes,
            // update the checkbox in the flyout based on whether
            // a monitor for that current combination of selected parameters exists
            // e.g.
            // 1. check (current [v year])
            // 2. switch dropdown in flyout block to (current [v minute])
            // 3. the checkbox should become unchecked if we're not already
            //    monitoring current minute


            /*
             * 可扩展积木的运算符下拉是点 ➕ 当场加出来的，而字段的**新增**在
             * Blockly 里没有事件（只有值变了才有），所以这条 change 事件是它到
             * VM 的唯一入口 —— 没有就按名字补一个。不补的话编辑器上明明选着
             * `>`，VM 还按默认值算，而且不报错。
             */
            if (!block.fields[args.name] && isOperatorField(block, args.name)) {
                block.fields[args.name] = {name: args.name, value: args.value};
            }
            // Update block value
            if (!block.fields[args.name]) return;

            const changedBlockRecorder = new StateManager();
            if (args.name === 'VARIABLE' || args.name === 'LIST' ||
                    args.name === 'BROADCAST_OPTION') {
                // Get variable name using the id in args.value.
                // On the workspace's own target, which the event says: a
                // dropdown changed in a sprite that is not the selected one
                // would otherwise look its variable up on the selected
                // sprite, find nothing, and drop the edit while the
                // workspace went on showing it as made.
                const owner = args.target || (args.targetId &&
                    this.runtime.scenes.getTargetInAnyScene(args.targetId)) ||
                    this.runtime.getEditingTarget();
                const variable = owner && owner.lookupVariableById(args.value);
                if (variable) {
                    block.fields[args.name].value = variable.name;
                    block.fields[args.name].id = args.value;
                    changedBlockRecorder.set(block.id, {[JSON.stringify(['fields', args.name, 'value'])]: variable.name});
                    changedBlockRecorder.set(block.id, {[JSON.stringify(['fields', args.name, 'id'])]: args.value});
                }
            } else {
                const field = block.fields[args.name];
                // Changing the value in a dropdown
                field.value = args.value;
                changedBlockRecorder.set(args.id, {[JSON.stringify(['fields', args.name, 'value'])]: args.value});

                // The selected item in the sensing of block menu needs to change based on the
                // selected target.  Set it to the first item in the menu list.
                // TODO: (#1787)
                if (block.opcode === 'sensing_of_object_menu') {
                    let newValue = '';
                    if (block.fields.OBJECT.value === '_stage_') {
                        newValue = 'backdrop #';
                    } else {
                        newValue = 'x position';
                    }
                    const _field = this._blocks[block.parent].fields.PROPERTY;
                    _field.value = newValue;

                    changedBlockRecorder.set(block.parent, {[JSON.stringify(['fields', 'PROPERTY', 'value'])]: _field.value});
                    this.runtime.requestBlocksUpdate();
                }

                const flyoutBlock = block.shadow && block.parent ? this._blocks[block.parent] : block;
                if (flyoutBlock.isMonitored) {
                    this.runtime.requestUpdateMonitor(Map({
                        id: flyoutBlock.id,
                        params: this._getBlockParams(flyoutBlock)
                    }));
                }
            }

            if (args.source === 'default') {
                this.runtime.emitTargetBlocksChanged(args.targetId, ['update', changedBlockRecorder.state]);
            }
            break;
        } case 'mutation':
            this.updateBlockMutation(block, args);
            break;
        case 'checkbox': {
            const paletteTarget = args.target || (block.targetId &&
                this.runtime.scenes.getTargetInAnyScene(block.targetId)) || this.runtime.getPaletteTarget();
            const paletteStage = this.runtime.getStageForTarget(paletteTarget);
            // 在任何 monitor clone/flag 写入之前检查上下文，不能只 catch 后留下半个监视器。
            if (!paletteStage || (!isRuntimeOp && !paletteTarget)) return;
            // A checkbox usually has a one to one correspondence with the monitor
            // block but in the case of monitored reporters that have arguments,
            // map the old id to a new id, creating a new monitor block if necessary
            if (block.fields && Object.keys(block.fields).length > 0 &&
                    block.opcode !== 'data_variable' && block.opcode !== 'data_listcontents') {

                // This block has an argument which needs to get separated out into
                // multiple monitor blocks with ids based on the selected argument
                const newId = getMonitorIdForBlockWithArgs(block.id, block.fields);
                // Note: we're not just constantly creating a longer and longer id everytime we check
                // the checkbox because we're using the id of the block in the flyout as the base

                // check if a block with the new id already exists, otherwise create
                let newBlock = this.runtime.monitorBlocks.getBlock(newId);
                if (!newBlock) {
                    newBlock = JSON.parse(JSON.stringify(block));
                    newBlock.id = newId;
                    this.runtime.monitorBlocks.createBlock(newBlock);
                }

                block = newBlock; // Carry on through the rest of this code with newBlock
            }

            const wasMonitored = block.isMonitored;
            block.isMonitored = args.value;

            // Variable blocks may be sprite specific depending on the owner of the variable
            let isSpriteLocalVariable = false;
            if (block.opcode === 'data_variable' || block.opcode === 'data_listcontents') {
                // 积木栏那颗勾是给编辑的那个角色打的，判「是不是它自己的变量」要按它那个场景的舞台
                const field = block.opcode === 'data_variable' ?
                    block.fields.VARIABLE :
                    block.fields.LIST;
                isSpriteLocalVariable = !(paletteStage.variables[field.id]);
            }

            const isSpriteSpecific = isSpriteLocalVariable ||
                (Object.prototype.hasOwnProperty.call(this.runtime.monitorBlockInfo, block.opcode) &&
                this.runtime.monitorBlockInfo[block.opcode].isSpriteSpecific);
            if (isSpriteSpecific) {
                // If creating a new sprite specific monitor, the only possible target is
                // the current editing one b/c you cannot dynamically create monitors.
                // Also, do not change the targetId if it has already been assigned
                block.targetId = block.targetId || paletteTarget.id;
            } else {
                block.targetId = null;
            }

            if (wasMonitored && !block.isMonitored) {
                this.runtime.requestHideMonitor(block.id, isRuntimeOp);
            } else if (!wasMonitored && block.isMonitored) {
                // Tries to show the monitor for specified block. If it doesn't exist, add the monitor.
                if (!this.runtime.requestShowMonitor(block.id, isRuntimeOp)) {
                    this.runtime.requestAddMonitor(MonitorRecord({
                        id: block.id,
                        targetId: block.targetId,
                        spriteName: block.targetId ? this.runtime.scenes.getTargetInAnyScene(block.targetId).getName() : null,
                        opcode: block.opcode,
                        params: this._getBlockParams(block),
                        // @todo(vm#565) for numerical values with decimals, some countries use comma
                        value: '',
                        mode: block.opcode === 'data_listcontents' ? 'list' : 'default'
                    }));
                }
            }
            break;
        }
        }

        this.emitProjectChanged();

        // 勾选框只管监视器显不显示，积木本身没变。
        if (args.element !== 'checkbox') this.editVersion++;
        this.resetCache();
    }

    updateBlockMutation (block, args) {
        block.mutation = mutationAdapter(args.value);
        this.editVersion++;
        this.runtime.emitTargetBlocksChanged(args.targetId, ['update', {[block.id]: {mutation: block.mutation}}]);
        // Verify if the parameter blocks in inputs are being used.
        if (block.mutation.argumentids) {
            const argumentIds = JSON.parse(block.mutation.argumentids);
            // 解析 %b 布尔参数位：如果已有参数从文本/颜色改成布尔，清理残留的非布尔影子块（#664）。
            const boolArgIds = new Set();
            if ((block.opcode === 'procedures_call' || block.opcode === 'procedures_call_with_return') &&
                typeof block.mutation.proccode === 'string') {
                const placeholders = block.mutation.proccode.match(/%[snb]/g) || [];
                for (let i = 0; i < placeholders.length && i < argumentIds.length; i++) {
                    if (placeholders[i] === '%b') boolArgIds.add(argumentIds[i]);
                }
            }
            let hasUnusedArguments = false;
            Object.keys(block.inputs).forEach(name => {
                if (!argumentIds.includes(name)) {
                    this.deleteBlock(block.inputs[name].shadow, {
                        source: args.source,
                        targetId: args.targetId
                    });
                    delete block.inputs[name];
                    this.runtime.emitTargetBlocksChanged(args.targetId, ['deleteInput', {id: block.id, inputName: name}]);
                    hasUnusedArguments = true;
                } else if (boolArgIds.has(name) && block.inputs[name].shadow) {
                    const shadowId = block.inputs[name].shadow;
                    const shadowBlock = this._blocks[shadowId];
                    if (shadowBlock && shadowBlock.shadow) {
                        this.deleteBlock(shadowId, {
                            source: args.source,
                            targetId: args.targetId
                        });
                        if (block.inputs[name].block === shadowId) {
                            delete block.inputs[name];
                            this.runtime.emitTargetBlocksChanged(args.targetId, ['deleteInput', {id: block.id, inputName: name}]);
                        } else {
                            block.inputs[name].shadow = null;
                        }
                    }
                }
            });
            // If there are unused parameter blocks, the state of the toolbox needs to be updated.
            if (block.opcode === 'procedures_prototype' && !args.recordUndo && hasUnusedArguments) {
                this.emitCustomBlockArgumentsLengthChanged();
            }
        }
        this.pruneExtensibleInputs(block, args);
    }

    /**
     * 可扩展积木缩回去之后，把多出来的 input 删掉。
     *
     * 上面那段清理只认 `argumentids`（自定义积木的参数表），别的积木一概不管。
     * 而编辑器里点 ➖ 少一格时，Blockly 只发一个 mutation 变更事件 —— input 的
     * 增减本身没有独立事件（新增靠积木接上去时的 move 事件顺带带过来，删除则什
     * 么都不发）。不在这里补一刀，被删掉的那一格会一直赖在 `block.inputs` 里，
     * 跟着存进 project.json，下次打开就是一个连在空气上的孤儿 input。
     *
     * @param {!object} block 刚改过 mutation 的积木。
     * @param {!object} args 原始的 change 事件参数。
     */
    pruneExtensibleInputs (block, args) {
        if (!block.mutation) {
            return;
        }
        for (const name of Object.keys(block.inputs)) {
            if (!isStaleInput(block, name)) {
                continue;
            }
            this.deleteBlock(block.inputs[name].shadow, {
                source: args.source,
                targetId: args.targetId
            });
            delete block.inputs[name];
            this.runtime.emitTargetBlocksChanged(
                args.targetId, ['deleteInput', {id: block.id, inputName: name}]);
        }
        // 运算符下拉跟着槽一起没，同样没有独立事件。
        for (const name of Object.keys(block.fields)) {
            if (isStaleField(block, name)) {
                delete block.fields[name];
            }
        }
    }

    /**
     * Block management: move blocks from parent to parent
     * @param {!object} e Blockly move event to be processed
     */
    moveBlock (e) {
        if (!Object.prototype.hasOwnProperty.call(this._blocks, e.id)) {
            return;
        }

        const block = this._blocks[e.id];
        // Track whether a change actually occurred
        // ignoring changes like routine re-positioning
        // of a block when loading a workspace
        let didChange = false;
        const changedBlockRecorder = new StateManager();
        // Move coordinate changes.
        if (e.newCoordinate) {
            const {x, y} = e.newCoordinate;
            if (block.x !== x) {
                block.x = x;
                didChange = true;
            }
            if (block.y !== y) {
                block.y = y;
                didChange = true;
            }
            // 此处不能根据x,y的对比来判断
            changedBlockRecorder.set(e.id, {x});
            changedBlockRecorder.set(e.id, {y});
        }

        // Remove from any old parent.
        if (typeof e.oldParent !== 'undefined') {
            const oldParent = this._blocks[e.oldParent];
            if (typeof e.oldInput !== 'undefined' && oldParent.inputs[e.oldInput] &&
                oldParent.inputs[e.oldInput].block === e.id) {
                // This block was connected to the old parent's input.
                oldParent.inputs[e.oldInput].block = null;
                changedBlockRecorder.set(e.oldParent, {[JSON.stringify(['inputs', e.oldInput, 'block'])]: null});
            } else if (oldParent.next === e.id) {
                // This block was connected to the old parent's next connection.
                oldParent.next = null;
                changedBlockRecorder.set(e.oldParent, {next: null});
            }
            this._blocks[e.id].parent = null;
            changedBlockRecorder.set(e.id, {parent: null});
            didChange = true;
        }

        // Is this block a top-level block?
        if (typeof e.newParent === 'undefined') {
            if (e.oldParent) {
                this._addScript(e.id);
                changedBlockRecorder.set(e.id, {topLevel: true});
            }
        } else {
            // Remove script, if one exists.
            this._deleteScript(e.id);
            if (e.oldParent !== e.newParent) {
                changedBlockRecorder.set(e.id, {topLevel: false, parent: e.newParent});
            }

            // Otherwise, try to connect it in its new place.
            if (typeof e.newInput === 'undefined') {
                // Moved to the new parent's next connection.
                this._blocks[e.newParent].next = e.id;
                changedBlockRecorder.set(e.newParent, {next: e.id});
            } else if (isStaleInput(this._blocks[e.newParent], e.newInput)) {
                /*
                 * 这一格已经被 ➖ 收掉了，不要把它装回来。
                 *
                 * 收格子的时候编辑器会断开里面的东西，断开又可能让占位 shadow
                 * 重新生出来；那些 move 事件排在 mutation 事件**后面**到达，于
                 * 是刚按新格数清干净的 input 又被这里重新建出来，留下一个孤儿
                 * 条目跟着存进 project.json。
                 *
                 * 积木那边已经把触发它的顺序问题修好了（先摘 shadowDom 再
                 * disconnect），这里是第二道闸：判据只看「当前 mutation 说有几
                 * 格」，跟事件先后无关，换条路径触发也拦得住。
                 *
                 * 这里什么都不做就是全部：上面已经把它从脚本列表里摘掉了，只要
                 * 不往 inputs 里写这一条，孤儿就不会出现。
                 */
            } else {
                // Moved to the new parent's input.
                // Don't obscure the shadow block.
                let oldShadow = null;
                if (Object.prototype.hasOwnProperty.call(this._blocks[e.newParent].inputs, e.newInput)) {
                    oldShadow = this._blocks[e.newParent].inputs[e.newInput].shadow;
                }

                // If the block being attached is itself a shadow, make sure to set
                // both block and shadow to that blocks ID. This happens when adding
                // inputs to a custom procedure.
                if (this._blocks[e.id].shadow) oldShadow = e.id;

                this._blocks[e.newParent].inputs[e.newInput] = {
                    name: e.newInput,
                    block: e.id,
                    shadow: oldShadow
                };
                changedBlockRecorder.set(e.newParent, {[JSON.stringify(['inputs', e.newInput, 'block'])]: e.id});
            }
            this._blocks[e.id].parent = e.newParent;
            didChange = true;
        }

        if (e.source === 'default' && Object.keys(changedBlockRecorder.state).length > 0) {
            this.runtime.emitTargetBlocksChanged(e.targetId, ['update', changedBlockRecorder.state]);
        }
        if (didChange) this.editVersion++;
        this.resetCache();

        if (didChange) this.emitProjectChanged();
    }


    /**
     * Block management: run all blocks.
     * @param {!object} runtime Runtime to run all blocks in.
     */
    runAllMonitored (runtime) {
        if (this._cache._monitored === null) {
            this._cache._monitored = Object.keys(this._blocks)
                .filter(blockId => this.getBlock(blockId).isMonitored)
                .map(blockId => {
                    const block = this.getBlock(blockId);
                    const targetId = block.targetId;
                    // 变量 / 列表监视器盯的那个 id：场景私有变量在别的场景里不该被求值
                    const field = block.fields && (block.fields.VARIABLE || block.fields.LIST);
                    return {
                        blockId,
                        targetId,
                        varId: (field && field.id) || null,
                        target: targetId ? runtime.getTargetById(targetId) : null
                    };
                })
                // 角色专属监视器的角色不在舞台上（休眠场景里）就跳过：回落到编辑目标会显示别的角色的值，
                // 还会在它身上凭空建出同名的本地变量。后台场景的角色同样跳过：用户看的是前台画面，
                // 飘一堆别的场景的变量框没有意义（跨场景角色恒算前台）。
                .filter(entry => !entry.targetId || (entry.target &&
                    (!runtime.scenes || runtime.scenes.isForeground(entry.target))));
        }

        const monitored = this._cache._monitored;
        for (let i = 0; i < monitored.length; i++) {
            const {blockId, target, varId} = monitored[i];
            // 缓存是按 Blocks 容器存的、跨场景复用，所以这一条要每帧现判，不能并进上面的 filter
            if (!runtime.isMonitoredVariableInScene(varId)) continue;
            runtime.addMonitorScript(blockId, target);
        }
    }

    /**
     * Block management: delete blocks and their associated scripts. Does nothing if a block
     * with the given ID does not exist.
     * @param {!string} blockId Id of block to delete
     */
    deleteBlock (blockId, params = {}) {
        // @todo In runtime, stop threads running on this script.

        // Get block
        const block = this._blocks[blockId];
        if (!block) {
            // No block with the given ID exists
            return;
        }

        // Delete children
        if (block.next !== null) {
            this._deleteOrRescue(block.next, params);
        }

        // Delete inputs (including branches)
        for (const input in block.inputs) {
            // If it's null, the block in this input moved away.
            if (block.inputs[input].block !== null) {
                this._deleteOrRescue(block.inputs[input].block, params);
            }
            // Delete obscured shadow blocks.
            if (block.inputs[input].shadow !== null &&
                block.inputs[input].shadow !== block.inputs[input].block) {
                this.deleteBlock(block.inputs[input].shadow, params);
            }
        }

        // Delete any script starting with this block.
        this._deleteScript(blockId);

        // Delete block itself.
        delete this._blocks[blockId];

        // When custom blocks are added or deleted, it may be necessary to update the toolbox
        if (params.source === 'default' && block.opcode === 'procedures_definition') {
            this.emitCustomBlockArgumentsLengthChanged();
        }
        if (params.source === 'default') {
            this.runtime.emitTargetBlocksChanged(params.targetId, ['delete', blockId]);
        }
        this.editVersion++;

        this.resetCache();
        this.emitProjectChanged();
    }

    /**
     * 删一块子积木，或者（它不在这次该删的名单里时）把它留下来成为独立脚本。
     * 名单只在编辑器发来的删除事件里有（见 blocklyListen 'delete'）；影子积木是自动生成的，照删。
     * @param {!string} childId 子积木 id
     * @param {!object} params deleteBlock 的参数；onlyIds / rescued / rescueAt 见 blocklyListen
     */
    _deleteOrRescue (childId, params) {
        const child = this._blocks[childId];
        if (!child || !params.onlyIds || child.shadow || params.onlyIds.has(childId)) {
            this.deleteBlock(childId, params);
            return;
        }
        const at = params.rescueAt || {x: 0, y: 0};
        child.parent = null;
        child.topLevel = true;
        child.x = at.x + 40 + (params.rescued.length * 32);
        child.y = at.y + 40 + (params.rescued.length * 32);
        this._addScript(childId);
        params.rescued.push(childId);
    }

    /**
     * 一块积木所在脚本的根的坐标。
     * @param {!string} blockId 积木 id
     * @return {{x: number, y: number}} 坐标（取不到时是原点）
     */
    _rootPosition (blockId) {
        let cur = this._blocks[blockId];
        const seen = new Set();
        while (cur && cur.parent && !seen.has(cur.id)) {
            seen.add(cur.id);
            cur = this._blocks[cur.parent];
        }
        const x = Number(cur && cur.x);
        const y = Number(cur && cur.y);
        return {x: Number.isFinite(x) ? x : 0, y: Number.isFinite(y) ? y : 0};
    }

    /**
     * Delete all blocks and their associated scripts.
     */
    deleteAllBlocks () {
        const blockIds = Object.keys(this._blocks);
        blockIds.forEach(blockId => this.deleteBlock(blockId));
    }

    /**
     * Returns a map of all references to variables or lists from blocks
     * in this block container.
     * @param {Array<object>} optBlocks Optional list of blocks to constrain the search to.
     * This is useful for getting variable/list references for a stack of blocks instead
     * of all blocks on the workspace
     * @param {?boolean} optIncludeBroadcast Optional whether to include broadcast fields.
     * @return {object} A map of variable ID to a list of all variable references
     * for that ID. A variable reference contains the field referencing that variable
     * and also the type of the variable being referenced.
     */
    getAllVariableAndListReferences (optBlocks, optIncludeBroadcast) {
        const blocks = optBlocks ? optBlocks : this._blocks;
        const allReferences = Object.create(null);
        for (const blockId in blocks) {
            let varOrListField = null;
            let varType = null;
            if (blocks[blockId].fields.VARIABLE) {
                varOrListField = blocks[blockId].fields.VARIABLE;
                varType = Variable.SCALAR_TYPE;
            } else if (blocks[blockId].fields.LIST) {
                varOrListField = blocks[blockId].fields.LIST;
                varType = Variable.LIST_TYPE;
            } else if (optIncludeBroadcast && blocks[blockId].fields.BROADCAST_OPTION) {
                varOrListField = blocks[blockId].fields.BROADCAST_OPTION;
                varType = Variable.BROADCAST_MESSAGE_TYPE;
            }
            if (varOrListField) {
                const currVarId = varOrListField.id;
                if (allReferences[currVarId]) {
                    allReferences[currVarId].push({
                        referencingField: varOrListField,
                        type: varType,
                        blockId: blockId
                    });
                } else {
                    allReferences[currVarId] = [{
                        referencingField: varOrListField,
                        type: varType,
                        blockId: blockId
                    }];
                }
            }
        }
        return allReferences;
    }

    getAllVariableAndListWithBlocks (blocks, optIncludeBroadcast) {
        const allReferences = [];
        for (const blockId in blocks) {
            let varOrListField = null;
            let varType = null;
            let varName = null;
            if (!blocks[blockId].fields) continue;
            if (blocks[blockId].fields.VARIABLE) {
                varOrListField = blocks[blockId].fields.VARIABLE;
                varType = Variable.SCALAR_TYPE;
                varName = varOrListField.value;
                allReferences.push([varName, varType, varOrListField]);
            } else if (blocks[blockId].fields.LIST) {
                varOrListField = blocks[blockId].fields.LIST;
                varType = Variable.LIST_TYPE;
                varName = blocks[blockId].fields.LIST.value;
                allReferences.push([varName, varType, varOrListField]);
            } else if (optIncludeBroadcast && blocks[blockId].fields.BROADCAST_OPTION) {
                varOrListField = blocks[blockId].fields.BROADCAST_OPTION;
                varType = Variable.BROADCAST_MESSAGE_TYPE;
                varName = blocks[blockId].fields.BROADCAST_OPTION.value;
                allReferences.push([varName, varType, varOrListField]);
            }
        }
        return allReferences;
    }

    /**
     * Keep blocks up to date after a variable gets renamed.
     * @param {string} varId The id of the variable that was renamed
     * @param {string} newName The new name of the variable that was renamed
     */
    updateBlocksAfterVarRename (varId, newName) {
        const blocks = this._blocks;
        const changedBlocks = [];
        for (const blockId in blocks) {
            let varOrListField = null;
            if (blocks[blockId].fields.VARIABLE) {
                varOrListField = blocks[blockId].fields.VARIABLE;
            } else if (blocks[blockId].fields.LIST) {
                varOrListField = blocks[blockId].fields.LIST;
            } else if (blocks[blockId].fields.BROADCAST_OPTION) {
                /*
                 * 广播也能改名了（积木库的下拉里多了一项），而广播是按**名字**派发的：
                 * 发送方按 id 查到消息、拿它当下的名字去点火，接收帽子比的却是自己字段里
                 * 存着的那个字符串。漏掉这一条，改完名发送方喊新名字、帽子还等着旧名字，
                 * 所有「当接收到…」当场失灵。
                 */
                varOrListField = blocks[blockId].fields.BROADCAST_OPTION;
            }
            if (varOrListField) {
                const currFieldId = varOrListField.id;
                if (varId === currFieldId) {
                    changedBlocks.push([blockId, blocks[blockId].parent]);
                    varOrListField.value = newName;
                }
            }
        }
        return changedBlocks;
    }

    /**
     * Keep blocks up to date after they are shared between targets.
     * @param {boolean} isStage If the new target is a stage.
     */
    updateTargetSpecificBlocks (isStage) {
        const blocks = this._blocks;
        for (const blockId in blocks) {
            if (isStage && blocks[blockId].opcode === 'event_whenthisspriteclicked') {
                blocks[blockId].opcode = 'event_whenstageclicked';
            } else if (!isStage && blocks[blockId].opcode === 'event_whenstageclicked') {
                blocks[blockId].opcode = 'event_whenthisspriteclicked';
            }
        }
    }

    /**
     * Update blocks after a sound, costume, or backdrop gets renamed.
     * Any block referring to the old name of the asset should get updated
     * to refer to the new name.
     * @param {string} oldName The old name of the asset that was renamed.
     * @param {string} newName The new name of the asset that was renamed.
     * @param {string} assetType String representation of the kind of asset
     * @param {?string} targetId The ID of the target to emit block changes for (optional).
     * that was renamed. This can be one of 'sprite','costume', 'sound', or
     * 'backdrop'.
     */
    updateAssetName (oldName, newName, assetType, targetId) {
        let getAssetField;
        if (assetType === 'costume') {
            getAssetField = this._getCostumeField.bind(this);
        } else if (assetType === 'sound') {
            getAssetField = this._getSoundField.bind(this);
        } else if (assetType === 'backdrop') {
            getAssetField = this._getBackdropField.bind(this);
        } else if (assetType === 'sprite') {
            getAssetField = this._getSpriteField.bind(this);
        } else {
            return;
        }
        const blocks = this._blocks;
        for (const blockId in blocks) {
            const assetField = getAssetField(blockId);
            if (assetField && assetField.value === oldName) {
                assetField.value = newName;
                if (targetId) {
                    this.runtime.emitTargetBlocksChanged(targetId, [
                        'update',
                        {
                            [blockId]: {
                                [JSON.stringify(['fields', assetField.name, 'value'])]: newName
                            }
                        }
                    ]);
                }
            }
        }
        this.resetCache();
    }

    /**
     * Update sensing_of blocks after a variable gets renamed.
     * @param {string} oldName The old name of the variable that was renamed.
     * @param {string} newName The new name of the variable that was renamed.
     * @param {string} targetName The name of the target the variable belongs to.
     * @return {boolean} Returns true if any of the blocks were updated.
     */
    updateSensingOfReference (oldName, newName, targetName) {
        const blocks = this._blocks;
        let blockUpdated = false;
        for (const blockId in blocks) {
            const block = blocks[blockId];
            if (block.opcode === 'sensing_of' &&
                block.fields.PROPERTY.value === oldName &&
                // If block and shadow are different, it means a block is inserted to OBJECT, and should be ignored.
                block.inputs.OBJECT.block === block.inputs.OBJECT.shadow) {
                const inputBlock = this.getBlock(block.inputs.OBJECT.block);
                if (inputBlock.fields.OBJECT.value === targetName) {
                    block.fields.PROPERTY.value = newName;
                    blockUpdated = true;
                }
            }
        }
        if (blockUpdated) this.resetCache();
        return blockUpdated;
    }

    /**
     * Helper function to retrieve a costume menu field from a block given its id.
     * @param {string} blockId A unique identifier for a block
     * @return {?object} The costume menu field of the block with the given block id.
     * Null if either a block with the given id doesn't exist or if a costume menu field
     * does not exist on the block with the given id.
     */
    _getCostumeField (blockId) {
        const block = this.getBlock(blockId);
        if (block && Object.prototype.hasOwnProperty.call(block.fields, 'COSTUME')) {
            return block.fields.COSTUME;
        }
        return null;
    }

    /**
     * Helper function to retrieve a sound menu field from a block given its id.
     * @param {string} blockId A unique identifier for a block
     * @return {?object} The sound menu field of the block with the given block id.
     * Null, if either a block with the given id doesn't exist or if a sound menu field
     * does not exist on the block with the given id.
     */
    _getSoundField (blockId) {
        const block = this.getBlock(blockId);
        if (block && Object.prototype.hasOwnProperty.call(block.fields, 'SOUND_MENU')) {
            return block.fields.SOUND_MENU;
        }
        return null;
    }

    /**
     * Helper function to retrieve a backdrop menu field from a block given its id.
     * @param {string} blockId A unique identifier for a block
     * @return {?object} The backdrop menu field of the block with the given block id.
     * Null, if either a block with the given id doesn't exist or if a backdrop menu field
     * does not exist on the block with the given id.
     */
    _getBackdropField (blockId) {
        const block = this.getBlock(blockId);
        if (block && Object.prototype.hasOwnProperty.call(block.fields, 'BACKDROP')) {
            return block.fields.BACKDROP;
        }
        return null;
    }

    /**
     * Helper function to retrieve a sprite menu field from a block given its id.
     * @param {string} blockId A unique identifier for a block
     * @return {?object} The sprite menu field of the block with the given block id.
     * Null, if either a block with the given id doesn't exist or if a sprite menu field
     * does not exist on the block with the given id.
     */
    _getSpriteField (blockId) {
        const block = this.getBlock(blockId);
        if (!block) {
            return null;
        }
        const spriteMenuNames = ['TARGET', 'SPRITE_MENU', 'SPRITE_LIST', 'TOWARDS', 'TO', 'OBJECT', 'VIDEOONMENU2',
            'DISTANCETOMENU', 'TOUCHINGOBJECTMENU', 'CLONE_OPTION'];
        for (let i = 0; i < spriteMenuNames.length; i++) {
            const menuName = spriteMenuNames[i];
            if (Object.prototype.hasOwnProperty.call(block.fields, menuName)) {
                return block.fields[menuName];
            }
        }
        return null;
    }

    // ---------------------------------------------------------------------

    /**
     * Encode all of `this._blocks` as an XML string usable
     * by a Blockly/scratch-blocks workspace.
     * @param {object<string, Comment>} comments Map of comments referenced by id
     * @return {string} String of XML representing this object's blocks.
     */
    toXML (comments) {
        return this._scripts.map(script => this.blockToXML(script, comments)).join();
    }

    /**
     * Recursively encode an individual block and its children
     * into a Blockly/scratch-blocks XML string.
     * @param {!string} blockId ID of block to encode.
     * @param {object<string, Comment>} comments Map of comments referenced by id
     * @return {string} String of XML representing this block and any children.
     */
    blockToXML (blockId, comments, blocks = this._blocks) {
        // 沿 next 走的那一段是循环，不是递归：一条几千块的积木链（alt+拖着复制
        // 堆出来的）递归到几千层就 "Maximum call stack size exceeded"，工作区
        // 整个装不出来。嵌在输入里的（C 形积木的内层、参数里的积木）还是递归，
        // 那个深度是几十层的量级。
        let xmlString = '';
        let closers = '';
        let id = blockId;
        while (id) {
            const block = blocks[id];
            // block should exist, but currently some blocks' next property point
            // to a blockId for non-existent blocks. Until we track down that behavior,
            // this early exit allows the project to load.
            if (!block) break;
            xmlString += this.blockOpenToXML(block, comments, blocks);
            const tagName = (block.shadow) ? 'shadow' : 'block';
            if (block.next) {
                xmlString += '<next>';
                closers = `</next></${tagName}>${closers}`;
            } else {
                closers = `</${tagName}>${closers}`;
            }
            id = block.next;
        }
        return xmlString + closers;
    }

    /**
     * Encode a script as several standalone XML chains, each at most
     * `maxLinks` blocks long along `next`.
     *
     * The browser's XML parser refuses documents nested deeper than about
     * 5000 elements, and every link of a chain is two levels
     * (`<block><next>`), so a chain of a few thousand blocks cannot be parsed
     * in one go.  The editor parses these pieces separately and joins them.
     * Each piece is valid on its own: its last block simply has no `<next>`.
     * @param {!string} blockId ID of the script's top block.
     * @param {object<string, Comment>} comments Map of comments referenced by id
     * @param {number} maxLinks Blocks per piece along the chain.
     * @return {Array<string>} XML strings, in chain order.
     */
    blockToXMLPieces (blockId, comments, maxLinks = 200) {
        const blocks = this._blocks;
        const pieces = [];
        let xmlString = '';
        let closers = '';
        let links = 0;
        let id = blockId;
        while (id) {
            const block = blocks[id];
            if (!block) break;
            xmlString += this.blockOpenToXML(block, comments, blocks);
            const tagName = (block.shadow) ? 'shadow' : 'block';
            links += 1;
            if (block.next && links < maxLinks) {
                xmlString += '<next>';
                closers = `</next></${tagName}>${closers}`;
            } else {
                closers = `</${tagName}>${closers}`;
                pieces.push(xmlString + closers);
                xmlString = '';
                closers = '';
                links = 0;
            }
            id = block.next;
        }
        if (xmlString) pieces.push(xmlString + closers);
        return pieces;
    }

    /**
     * Encode one block -- its attributes, comment, mutation, inputs and fields --
     * up to but not including its `<next>` chain and closing tag.
     * @param {!object} block The block to encode.
     * @param {object<string, Comment>} comments Map of comments referenced by id
     * @param {object} blocks The block map the block lives in.
     * @return {string} XML for the block's own content.
     */
    blockOpenToXML (block, comments, blocks) {
        // Encode properties of this block.
        const tagName = (block.shadow) ? 'shadow' : 'block';
        let xmlString =
            `<${tagName}
                id="${xmlEscape(block.id)}"
                type="${xmlEscape(block.opcode)}"
                ${block.hidden ? `hidden="${block.hidden}"` : ''}
                ${block.locked ? `locked="${block.locked}"` : ''}
                ${block.topLevel ? `x="${block.x}" y="${block.y}"` : ''}
            >`;
        const commentId = block.comment;
        if (commentId) {
            if (comments) {
                if (Object.prototype.hasOwnProperty.call(comments, commentId)) {
                    xmlString += comments[commentId].toXML();
                } else {
                    log.warn(`Could not find comment with id: ${commentId} in provided comment descriptions.`);
                }
            } else {
                log.warn(`Cannot serialize comment with id: ${commentId}; no comment descriptions provided.`);
            }
        }
        // Add any mutation. Must come before inputs.
        if (block.mutation) {
            xmlString += this.mutationToXML(block.mutation);
        }
        // Add any inputs on this block.
        for (const input in block.inputs) {
            if (!Object.prototype.hasOwnProperty.call(block.inputs, input)) continue;
            const blockInput = block.inputs[input];
            // Only encode a value tag if the value input is occupied.
            if (blockInput.block || blockInput.shadow) {
                xmlString += `<value name="${xmlEscape(blockInput.name)}">`;
                if (blockInput.block) {
                    xmlString += this.blockToXML(blockInput.block, comments, blocks);
                }
                if (blockInput.shadow && blockInput.shadow !== blockInput.block) {
                    // Obscured shadow.
                    xmlString += this.blockToXML(blockInput.shadow, comments, blocks);
                }
                xmlString += '</value>';
            }
        }
        // Add any fields on this block.
        for (const field in block.fields) {
            if (!Object.prototype.hasOwnProperty.call(block.fields, field)) continue;
            const blockField = block.fields[field];
            xmlString += `<field name="${xmlEscape(blockField.name)}"`;
            const fieldId = blockField.id;
            if (fieldId) {
                xmlString += ` id="${xmlEscape(fieldId)}"`;
            }
            const varType = blockField.variableType;
            if (typeof varType === 'string') {
                xmlString += ` variabletype="${xmlEscape(varType)}"`;
            }
            let value = blockField.value;
            if (typeof value === 'string') {
                value = xmlEscape(blockField.value);
            }
            xmlString += `>${value}</field>`;
        }
        return xmlString;
    }

    /**
     * Recursively encode a mutation object to XML.
     * @param {!object} mutation Object representing a mutation.
     * @return {string} XML string representing a mutation.
     */
    mutationToXML (mutation) {
        let mutationString = `<${mutation.tagName}`;
        for (const prop in mutation) {
            if (prop === 'children' || prop === 'tagName') continue;
            let mutationValue = (typeof mutation[prop] === 'string') ?
                xmlEscape(mutation[prop]).replace(/\r/g, '&#13;').replace(/\n/g, '&#10;') :
                mutation[prop];

            // Handle dynamic extension blocks
            if (prop === 'blockInfo') {
                mutationValue = xmlEscape(JSON.stringify(mutation[prop]));
            }

            mutationString += ` ${prop}="${mutationValue}"`;
        }
        mutationString += '>';
        for (let i = 0; i < mutation.children.length; i++) {
            mutationString += this.mutationToXML(mutation.children[i]);
        }
        mutationString += `</${mutation.tagName}>`;
        return mutationString;
    }

    // ---------------------------------------------------------------------
    /**
     * Helper to serialize block fields and input fields for reporting new monitors
     * @param {!object} block Block to be paramified.
     * @return {!object} object of param key/values.
     */
    _getBlockParams (block) {
        const params = {};
        for (const key in block.fields) {
            params[key] = block.fields[key].value;
        }
        for (const inputKey in block.inputs) {
            const inputBlock = this._blocks[block.inputs[inputKey].block];
            for (const key in inputBlock.fields) {
                params[key] = inputBlock.fields[key].value;
            }
        }
        return params;
    }

    /**
     * Helper to get the corresponding internal procedure definition block
     * @param {!object} defineBlock Outer define block.
     * @return {!object} internal definition block which has the mutation.
     */
    _getCustomBlockInternal (defineBlock) {
        if (defineBlock.inputs && defineBlock.inputs.custom_block) {
            return this._blocks[defineBlock.inputs.custom_block.block];
        }
    }

    /**
     * Helper to add a stack to `this._scripts`.
     * @param {?string} topBlockId ID of block that starts the script.
     * @return {boolean} Whether added successfully.
     */
    _addScript (topBlockId) {
        const i = this._scripts.indexOf(topBlockId);
        if (i > -1) return false; // Already in scripts.
        this._scripts.push(topBlockId);
        // Update `topLevel` property on the top block.
        this._blocks[topBlockId].topLevel = true;
        return true;
    }

    /**
     * Helper to remove a script from `this._scripts`.
     * @param {?string} topBlockId ID of block that starts the script.
     */
    _deleteScript (topBlockId) {
        const i = this._scripts.indexOf(topBlockId);
        if (i > -1) this._scripts.splice(i, 1);
        // Update `topLevel` property on the top block.
        if (this._blocks[topBlockId]) this._blocks[topBlockId].topLevel = false;
    }
}

/**
 * A private method shared with execute to build an object containing the block
 * information execute needs and that is reset when other cached Blocks info is
 * reset.
 * @param {Blocks} blocks Blocks containing the expected blockId
 * @param {string} blockId blockId for the desired execute cache
 * @param {function} CacheType constructor for cached block information
 * @return {object} execute cache object
 */
BlocksExecuteCache.getCached = function (blocks, blockId, CacheType) {
    let cached = blocks._cache._executeCached[blockId];
    if (typeof cached !== 'undefined') {
        return cached;
    }

    const block = blocks.getBlock(blockId);
    if (typeof block === 'undefined') return null;

    if (typeof CacheType === 'undefined') {
        cached = {
            id: blockId,
            opcode: blocks.getOpcode(block),
            fields: blocks.getFields(block),
            inputs: blocks.getInputs(block),
            mutation: blocks.getMutation(block)
        };
    } else {
        cached = new CacheType(blocks, {
            id: blockId,
            opcode: blocks.getOpcode(block),
            fields: blocks.getFields(block),
            inputs: blocks.getInputs(block),
            mutation: blocks.getMutation(block)
        });
    }

    blocks._cache._executeCached[blockId] = cached;
    return cached;
};

/**
 * Cache class constructor for runtime. Used to consider what threads should
 * start based on hat data.
 * @type {function}
 */
const RuntimeScriptCache = BlocksRuntimeCache._RuntimeScriptCache;

/**
 * Get an array of scripts from a block container prefiltered to match opcode.
 * @param {Blocks} blocks - Container of blocks
 * @param {string} opcode - Opcode to filter top blocks by
 * @returns {Array.<RuntimeScriptCache>} - Array of RuntimeScriptCache cache
 *   objects
 */
BlocksRuntimeCache.getScripts = function (blocks, opcode) {
    let scripts = blocks._cache.scripts[opcode];
    if (!scripts) {
        scripts = blocks._cache.scripts[opcode] = [];

        // Precompiled release: the target has no blocks, only the program's script table
        // (release/compiled-program.js). A hat is found by what the program recorded about it.
        const compiledList = blocks._compiledScriptList;
        if (compiledList) {
            for (let i = 0; i < compiledList.length; i++) {
                const item = compiledList[i];
                if (item.opcode !== opcode) continue;
                scripts.push({container: blocks, blockId: item.id, fieldsOfInputs: item.fields});
            }
            return scripts;
        }

        const allScripts = blocks._scripts;
        for (let i = 0; i < allScripts.length; i++) {
            const topBlockId = allScripts[i];
            const block = blocks.getBlock(topBlockId);
            if (block.opcode === opcode) {
                scripts.push(new RuntimeScriptCache(blocks, topBlockId));
            }
        }
    }
    return scripts;
};

/**
 * The scripts of getScripts(blocks, opcode) whose hat field `field` is `value` (already uppercased, as
 * startHats compares it), in the same order. A broadcast reaches only the scripts listening for it, but
 * without this every broadcast walked every hat of every target and compared names one by one; a project
 * that ticks by broadcasting ten messages a frame to a thousand clones spent a fifth of its time there.
 * The index hangs off the cached array, so it is dropped together with it whenever the blocks change.
 * @param {Blocks} blocks - Container of blocks
 * @param {string} opcode - Opcode to filter top blocks by
 * @param {string} field - Name of the hat field to match
 * @param {string} value - Value it must have
 * @returns {?Array.<RuntimeScriptCache>} The matching scripts, or null when some script of this opcode has
 *   no such field (the caller then compares the fields itself, exactly as before).
 */
BlocksRuntimeCache.getScriptsMatching = function (blocks, opcode, field, value) {
    const scripts = BlocksRuntimeCache.getScripts(blocks, opcode);
    if (scripts.length === 0) return scripts;
    let index = scripts._matchIndex;
    if (!index) {
        // globalThis.Map: this file imports Immutable's Map under the same name
        index = scripts._matchIndex = new globalThis.Map();
    }
    let byValue = index.get(field);
    if (byValue === undefined) {
        byValue = new globalThis.Map();
        for (let i = 0; i < scripts.length; i++) {
            const hatField = scripts[i].fieldsOfInputs[field];
            if (!hatField) {
                byValue = null;
                break;
            }
            const list = byValue.get(hatField.value);
            if (list) {
                list.push(scripts[i]);
            } else {
                byValue.set(hatField.value, [scripts[i]]);
            }
        }
        index.set(field, byValue);
    }
    if (byValue === null) return null;
    return byValue.get(value) || EMPTY_SCRIPTS;
};

const EMPTY_SCRIPTS = Object.freeze([]);

module.exports = Blocks;
