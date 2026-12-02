/* eslint-disable no-undef */
/**
 * @fileoverview
 * Object representing a Scratch variable.
 */
const uid = require('../util/uid');
const xmlEscape = require('../util/xml-escape');
// Resolve the issue of "globalThis is not defined" error in a low version client.
require('../util/global-this-shim');

/**
 * 场景变量占位实例共用的数字槽。编译器给「整个作品只写数字」的变量走 `_slot.v` 那条路，
 * 占位实例在**真实例进了槽模式时**也得有一个，否则跨场景角色的编译产物在别的场景里会读到
 * `undefined._slot`。反过来也一样：真实例没进槽模式时占位实例也不能有，不然编译产物在
 * 变量自己那个场景里会读到 `undefined.v`。所以 `_slot` 是个跟着真实例走的取值器，见下面。
 */
const GHOST_SLOT = {
    get v () {
        return 0;
    },
    set v (_value) {
        // 写进占位实例的值不落地
    }
};

/**
 * 写入版本号的计数器，全作品一个往上数：换了一个 Variable 对象（重开作品、切场景、复制角色）
 * 也不会撞上旧对象用过的号。见 `Variable#version`。
 */
let writeVersion = 0;

class Variable {
    /**
     * @param {string} id Id of the variable.
     * @param {string} name Name of the variable.
     * @param {string} type Type of the variable, one of '' or 'list'
     * @param {boolean} isCloud Whether the variable is stored in the cloud.
     * @constructor
     */
    constructor (id, name, type, isCloud, targetId) {
        this.id = id || uid();
        this.name = name;
        this.type = type;
        this.isCloud = isCloud;
        this.targetId = targetId;
        // 写入标记与版本号，见 `version`。构造时就给齐，免得编译产物第一次写标记时换对象形状
        this._monitorUpToDate = false;
        this._version = 0;

        switch (this.type) {
        case Variable.SCALAR_TYPE:
            this.value = 0;
            break;
        case Variable.LIST_TYPE:
            this.value = [];
            break;
        case Variable.BROADCAST_MESSAGE_TYPE:
            this.value = this.name;
            break;
        default:
            throw new Error(`Invalid variable type: ${this.type}`);
        }
        if (global.$monitoringVariable) {
            // Broadcast the event after creating it to avoid the target
            // from being unable to retrieve the corresponding variable instance.
            setTimeout(() => {
                global.dispatchEvent(new CustomEvent('createVariable', {detail:
                    {...this}
                }));
            }, 1);
        }
    }

    /**
     * 写入版本号（只读）：列表上一次被读版本号之后只要被写过（原地改一项、加删、整张换掉），
     * 这次读到的就是一个新号；没写过就还是原来那个。号全作品唯一（换了 Variable 对象也不会撞上），
     * 只增不减，不进存档。监视器（`getListContents`）和数据面板都拿它判「列表变没变」，不复制、不抽样。
     *
     * 写入那一侧什么都不用加：改列表的每一处（解释器的列表积木、编译产物、`setVariableValue`、
     * 编辑器、社区扩展）本来就照 Scratch 的老规矩写 `list._monitorUpToDate = false`，这里在读的时候
     * 看这个标记、换号、把标记收回来。换号放在读这一侧，是因为编译产物里那一句是普通的字段写入，
     * 在写入时做任何事（哪怕是一个取值器）都会让每帧几千次的列表操作变慢三成。
     *
     * `_monitorUpToDate` 因此只归这里读：别的地方要知道「变没变」就读 `version`，别再直接读这个标记
     * 或把它设回 true，否则会吞掉别人还没看到的那次写入。只改 `value` 又不清标记的写法看不见。
     * @type {number}
     */
    get version () {
        if (!this._monitorUpToDate) {
            this._monitorUpToDate = true;
            this._version = ++writeVersion;
        }
        return this._version;
    }

    toXML (isLocal) {
        isLocal = (isLocal === true);
        return `<variable type="${this.type}" id="${this.id}" islocal="${isLocal
        }" iscloud="${this.isCloud}">${xmlEscape(this.name)}</variable>`;
    }

    /**
     * Type representation for scalar variables.
     * This is currently represented as ''
     * for compatibility with blockly.
     * @const {string}
     */
    static get SCALAR_TYPE () {
        return ''; // used by compiler
    }

    /**
     * Type representation for list variables.
     * @const {string}
     */
    static get LIST_TYPE () {
        return 'list'; // used by compiler
    }

    /**
     * Type representation for list variables.
     * @const {string}
     */
    static get BROADCAST_MESSAGE_TYPE () {
        return 'broadcast_msg';
    }

    /**
     * 「这个 id 是场景变量，但不属于这个场景」时放进舞台变量表的占位实例。
     *
     * 读出来是空（标量空字符串、列表每次都是一个新的空数组，往里 push 也就丢了），写进去不落地。
     * 舞台表里用**不可枚举**的键放它，于是 `Object.keys` / `for...in` / `Object.assign` /
     * 序列化一律看不见它（积木栏、监视器列表、存盘因此自动只剩本场景的），而编译器判「这个 id
     * 是不是舞台变量」用的 `hasOwnProperty` 在每个场景仍然一致 —— 编译产物按 Blocks 容器缓存、
     * 跨场景复用，判据一分叉就会在别的场景里读到 undefined。见 scene-manager.js 的说明。
     * @param {string} id 变量 id
     * @param {string} name 变量名
     * @param {string} type 类型（'' 或 'list'）
     * @param {?string} targetId 归属舞台 id
     * @param {?function} resolveReal 取「这个 id 在它自己那个场景里的真实例」；没有就当没进槽模式
     * @returns {Variable} 占位实例
     */
    static makeSceneGhost (id, name, type, targetId, resolveReal) {
        const listType = type === Variable.LIST_TYPE;
        const ghost = new Variable(id, name, listType ? Variable.LIST_TYPE : Variable.SCALAR_TYPE, false, targetId);
        Object.defineProperty(ghost, 'value', {
            get: () => (listType ? [] : ''),
            set: () => {
                // 写进去不保存：这份数据属于别的场景
            },
            enumerable: true,
            configurable: true
        });
        /*
         * `irgen` 用 `!!varObj._slot` 判「读这个变量该走 `.value` 还是 `._slot.v`」，编译产物按
         * Blocks 容器缓存、跨场景复用 —— 占位实例与真实例的答案一分叉，同一份产物换个场景跑就
         * 会读到 `undefined`。所以这里照着真实例回答。编译前 `NumericVariables.ensure` 刚把所有
         * 真实例的槽模式定下来，这一问一答是同一时刻的。
         */
        Object.defineProperty(ghost, '_slot', {
            get: () => {
                const real = resolveReal ? resolveReal() : null;
                return real && real._slot ? GHOST_SLOT : null;
            },
            set: () => {
                // 槽模式跟着真实例走，占位实例自己不进不出
            },
            enumerable: false,
            configurable: true
        });
        ghost.isSceneGhost = true;
        return ghost;
    }

    /**
     * @param {*} variable 变量
     * @returns {boolean} 是不是场景变量占位实例
     */
    static isSceneGhost (variable) {
        return Boolean(variable) && variable.isSceneGhost === true;
    }
}

module.exports = Variable;
