/**
 * @fileoverview The `compile` field an extension may put on a block in getInfo().
 *
 * Extension blocks are not compiled: the generated script calls the extension's function. This field
 * lets the extension tell the compiler what it cannot find out by itself, in three optional tiers:
 *
 *   compile: 'sync'                                   // shorthand for {sync: true}
 *   compile: {sync: true, returns: 'number', pure: true}
 *   compile: {returns: 'number', js: 'Math.hypot($A, $B)'}
 *   compile: {js: 'for (const it of $$.items($LIST)) { $$.current = it; $SUBSTACK $YIELD }'}
 *   compile: {js: ({A, N}, c) => `${A}.slice(0, ${N})`}
 *
 * - sync:    the function never returns a promise and never calls util.yield / yieldTick / startBranch,
 *            so the script need not be a generator and custom blocks containing it may be inlined.
 * - returns: 'number' | 'string' | 'boolean'; the value is used without another conversion and a
 *            variable set from it can live in a numeric slot.
 * - pure:    the result depends only on the arguments; constant arguments are folded at compile time.
 * - raw:     substitute arguments exactly as the block function would receive them, skipping the
 *            ArgumentType conversion. For templates that wrap existing code verbatim.
 * - js:      the block body as JavaScript. A string template is expanded in place; placeholders are
 *            `$NAME` for arguments (converted per ArgumentType), `$$` for the extension instance,
 *            `$target` `$stage` `$runtime` `$thread`, and for CONDITIONAL / LOOP blocks `$SUBSTACK`,
 *            `$SUBSTACK2`… (the compiled branches) and `$YIELD` (the loop yield of the enclosing
 *            script). A function receives the argument sources and a small helper object and returns
 *            source, which may itself use the placeholders.
 *
 * Everything here is validated when the extension registers; anything that does not pass is reported
 * once and ignored, and the block keeps the plain fast path. The interpreter never looks at it.
 */

const log = require('../util/log');
const BlockType = require('../extension-support/block-type');
const StringUtil = require('../util/string-util');

const RETURNS = new Set(['number', 'string', 'boolean']);
const CONTEXT = new Set(['target', 'stage', 'runtime', 'thread']);
const PLACEHOLDER = /\$(\$|[A-Za-z_][A-Za-z0-9_]*)/g;
const TEMPLATE_TYPES = new Set([
    BlockType.COMMAND, BlockType.REPORTER, BlockType.BOOLEAN, BlockType.HAT,
    BlockType.CONDITIONAL, BlockType.LOOP
]);

/**
 * How each argument is converted before it is substituted into a template, by ArgumentType.
 * Anything not listed is substituted as-is (the same value the block function would receive).
 * @param {object} argumentInfo The entry of blockInfo.arguments.
 * @returns {'number'|'string'|'boolean'|'color'|'unknown'} Conversion kind.
 */
const argumentKind = argumentInfo => {
    const type = argumentInfo && argumentInfo.type;
    if (argumentInfo && argumentInfo.menu) return 'unknown';
    switch (type) {
    case 'number':
    case 'angle':
    case 'note':
        return 'number';
    case 'string':
        return 'string';
    case 'Boolean':
    case 'boolean':
        return 'boolean';
    case 'color':
        return 'color';
    default:
        return 'unknown';
    }
};

/**
 * List the placeholders a string template uses.
 * @param {string} template The template.
 * @returns {string[]} Placeholder names, `$` for the instance.
 */
const placeholdersOf = template => {
    const names = [];
    template.replace(PLACEHOLDER, (m, name) => {
        names.push(name);
        return m;
    });
    return names;
};

/**
 * Check a string template's syntax by expanding every placeholder to something harmless.
 * @param {string} template The template.
 * @param {boolean} isExpression True for reporter / boolean / hat blocks.
 * @returns {string|null} An error message, or null when it parses.
 */
const syntaxError = (template, isExpression) => {
    const dummy = template.replace(PLACEHOLDER, (m, name) => {
        if (name.startsWith('SUBSTACK') || name === 'YIELD') return ';';
        return '(0)';
    });
    try {
        // eslint-disable-next-line no-new-func
        const parsed = new Function(isExpression ? `return (${dummy});` : `${dummy};`);
        return parsed ? null : 'did not parse';
    } catch (e) {
        return String(e && e.message);
    }
};

/**
 * Validate the `compile` field of a block and turn it into the form the compiler reads.
 * @param {object} blockInfo The block's info from getInfo(), after the extension manager's defaults.
 * @param {string} extensionId The extension's id, for messages.
 * @returns {object|null} The normalised spec, or null when there is nothing usable.
 */
const normalize = (blockInfo, extensionId) => {
    let raw = blockInfo.compile;
    if (typeof raw === 'undefined' || raw === null || raw === false) return null;
    if (raw === 'sync') raw = {sync: true};
    const where = `${extensionId}.${blockInfo.opcode}`;
    const reject = why => {
        log.warn(`compile: ignoring on ${where}: ${why}`);
        return null;
    };
    if (typeof raw !== 'object') return reject(`expected an object or 'sync', got ${typeof raw}`);

    const blockType = blockInfo.blockType || BlockType.COMMAND;
    const spec = {
        sync: Boolean(raw.sync),
        pure: Boolean(raw.pure),
        // raw: substitute arguments exactly as the block function would receive them, without the
        // ArgumentType conversion. For templates that wrap existing code (Number(x), String(x)...).
        raw: Boolean(raw.raw),
        returns: null,
        js: null,
        args: {}
    };
    if (typeof raw.returns !== 'undefined') {
        if (!RETURNS.has(raw.returns)) return reject(`returns must be number, string or boolean, got ${raw.returns}`);
        spec.returns = raw.returns;
    }
    if (blockType === BlockType.BOOLEAN && !spec.returns) spec.returns = 'boolean';
    for (const name of Object.keys(blockInfo.arguments || {})) {
        spec.args[name] = argumentKind(blockInfo.arguments[name]);
    }

    if (typeof raw.js !== 'undefined') {
        if (!TEMPLATE_TYPES.has(blockType)) return reject(`js is not supported on ${blockType} blocks`);
        if (blockInfo.isDynamic) return reject('js is not supported on dynamic blocks');
        const branching = blockType === BlockType.CONDITIONAL || blockType === BlockType.LOOP;
        const isExpression = blockType === BlockType.REPORTER || blockType === BlockType.BOOLEAN ||
            blockType === BlockType.HAT;
        if (typeof raw.js === 'function') {
            spec.js = raw.js;
        } else if (typeof raw.js === 'string') {
            for (const name of placeholdersOf(raw.js)) {
                if (name === '$' || CONTEXT.has(name)) continue;
                if (name === 'YIELD' || /^SUBSTACK\d*$/.test(name)) {
                    if (!branching) return reject(`$${name} is only for conditional and loop blocks`);
                    continue;
                }
                if (!Object.prototype.hasOwnProperty.call(spec.args, name)) {
                    return reject(`$${name} is not an argument of this block`);
                }
            }
            const error = syntaxError(raw.js, isExpression);
            if (error) return reject(`template does not parse: ${error}`);
            spec.js = raw.js;
        } else {
            return reject(`js must be a string or a function, got ${typeof raw.js}`);
        }
        spec.branching = branching;
        spec.isExpression = isExpression;
        // A template has no util to yield through; only a branch can, through its own blocks.
        if (!branching) spec.sync = true;
    }

    if (!spec.sync && !spec.pure && !spec.returns && !spec.js) return null;
    return spec;
};

/**
 * Find the block info the runtime registered for an opcode such as "strmani_length".
 * @param {object} runtime The runtime.
 * @param {string} fullOpcode The full opcode.
 * @returns {object|null} The registered block (with `.info`), or null.
 */
const lookupBlockInfo = (runtime, fullOpcode) => {
    const [category, opcode] = StringUtil.splitFirst(fullOpcode, '_');
    if (!category || !opcode) return null;
    const categoryInfo = runtime._blockInfo.find(ci => ci.id === category);
    const block = categoryInfo && categoryInfo.blocks.find(b => b.info && b.info.opcode === opcode);
    if (block) return block;
    // 扩展 id 允许下划线，不能把合法的已注册 opcode 误拆成另一分类；只认注册元数据，不猜块型。
    for (const info of runtime._blockInfo) {
        if (!fullOpcode.startsWith(`${info.id}_`)) continue;
        const registered = info.blocks.find(b => b.info && `${info.id}_${b.info.opcode}` === fullOpcode);
        if (registered) return registered;
    }
    return null;
};

/**
 * The compile spec of an opcode, or null.
 * @param {object} runtime The runtime.
 * @param {string} fullOpcode The full opcode.
 * @returns {object|null} The spec.
 */
const specOf = (runtime, fullOpcode) => {
    const block = lookupBlockInfo(runtime, fullOpcode);
    return (block && block.info && block.info.compileSpec) || null;
};

module.exports = {
    /** Master switch: false makes the compiler ignore every `compile` field. */
    enabled: true,
    normalize,
    lookupBlockInfo,
    specOf,
    placeholdersOf,
    PLACEHOLDER,
    CONTEXT
};
