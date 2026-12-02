const BlockType = require('../../extension-support/block-type');
const ArgumentType = require('../../extension-support/argument-type');
const Cast = require('../../util/cast');

const EXT_ID = 'gandiInput';
const ANY = '_any_';

/** 积木栏「管理动作…」按下去发的事件，编辑器听 runtime 上这一条打开输入面板。 */
const OPEN_PANEL_EVENT = 'GANDI_INPUT_OPEN';
/** 「打开键位设置」发的事件，播放器 / 编辑器的舞台听它弹出键位设置页。 */
const OPEN_SETTINGS_EVENT = 'GANDI_INPUT_OPEN_SETTINGS';
/** 「等待玩家改键」默认等几秒。 */
const LISTEN_SECONDS = 10;

// 积木左侧的图标：一个手柄
// eslint-disable-next-line max-len
const ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><path d="M12 12h16c4.4 0 7.4 3.6 8 8l1 6.5c.5 3.3-3.6 5.3-6 3L27 26H13l-4 3.5c-2.4 2.3-6.5.3-6-3L4 20c.6-4.4 3.6-8 8-8z" fill="#3f8ee6"/><g fill="#e8f2ff"><rect x="10" y="17" width="2.6" height="8" rx="1"/><rect x="7.3" y="19.7" width="8" height="2.6" rx="1"/><circle cx="27" cy="18" r="1.9"/><circle cx="30.6" cy="21.6" r="1.9"/><circle cx="23.4" cy="21.6" r="1.9"/><circle cx="27" cy="25.2" r="1.9"/></g></svg>';
const blockIconURI = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(ICON_SVG)}`;

/**
 * 文案表：[key, 中文, 英文]。
 *
 * 上线后不能改的：扩展 id、opcode、参数名、[参数] 在一句话里的先后（中英文一样）、能塞积木的菜单名
 * （`actions` `actionsAny` `vectors` `groups`，存成影子积木）、定死的菜单的键、`_any_`。字可以改。
 * @type {Array.<Array.<string>>}
 */
const STRINGS = [
    ['name', '输入', 'Input'],
    ['lang', 'zh', 'en'],
    ['button.manage', '管理动作…', 'Manage actions…'],

    ['whenAction', '当 [ACTION] 被 [EVENT]', 'when [ACTION] [EVENT]'],
    ['whenAction.tooltip', '按一次只触发一次，按住不会像打字那样连发。要在按住期间一直做什么，用「重复执行」加「如果 [ ] 按住?」',
        'Runs once per press; holding does not auto-repeat like typing. To keep doing something while held, use "forever" with "if [ ] held?"'],
    ['actionIs', '[ACTION] [STATE]?', '[ACTION] [STATE]?'],
    ['actionIs.tooltip', '「刚按下」只在按下那一帧为真；动作设了缓冲时间时，在缓冲时间内都为真。摇杆、扳机推过一半算按住',
        '"just pressed" is true only on the frame it was pressed, or within the action\'s buffer time. Sticks and triggers count as held past halfway'],
    ['moveInput', '移动输入 [AXIS]', 'move input [AXIS]'],
    ['moveInput.tooltip', '由「上」「下」「左」「右」四个动作合成：x = 右 − 左，y = 上 − 下，−1 到 1。斜着走不会更快；摇杆推一半是 0.5。删掉这几个动作时是 0',
        'Built from the Up, Down, Left and Right actions: x = right − left, y = up − down, from −1 to 1. Diagonals are not faster; half a stick push gives 0.5. Gives 0 if those actions are deleted'],
    ['vector', '方向 [ACTION] 的 [AXIS]', 'direction [ACTION] [AXIS]'],
    ['vector.tooltip', '老积木：改用「移动输入」。按老的方向动作拆出来的四个动作算，规则和「移动输入」一样',
        'Legacy block: use "move input" instead. Computed from the four actions the old direction action was split into, the same way as "move input"'],

    ['group.read', '更多', 'More'],
    ['axis', '输入轴 从 [NEG] 到 [POS]', 'input axis from [NEG] to [POS]'],
    ['axis.tooltip', '正方向动作的力度减负方向动作的力度，−1 到 1。比如从「左」到「右」', 'Strength of the positive action minus the negative one, from −1 to 1. For example from Left to Right'],
    ['value', '[ACTION] 的力度', 'strength of [ACTION]'],
    ['value.tooltip', '0 到 1：键盘、手柄按键按下是 1；摇杆的一个方向、扳机按推了多少', '0 to 1: keys and buttons give 1; a stick direction or a trigger gives how far it is pushed'],
    ['heldTime', '[ACTION] 按住了几秒', 'seconds [ACTION] held'],
    ['consume', '把 [ACTION] 这次按下标记为已处理', 'mark this press of [ACTION] as handled'],
    ['consume.tooltip', '之后「刚按下」和缓冲都不再算这次按下：这一帧后面的脚本、之后的帧都读不到，一次按键只跳一次。已经由「当 [ ] 被按下」启动的脚本不受影响',
        'After this, "just pressed" and the buffer no longer count this press, for the rest of this frame and later frames: one press, one jump. Scripts already started by "when [ ] pressed" are not affected'],
    ['keyName', '[ACTION] 的按键名称', 'key name of [ACTION]'],
    ['keyName.tooltip', '随当前设备变：键盘是「空格」，Xbox 手柄是「A」，PS 手柄是「✕」',
        'Follows the current device: "Space" on keyboard, "A" on Xbox, "✕" on PlayStation'],
    ['deviceIs', '当前设备是 [DEVICE]?', 'current device is [DEVICE]?'],
    ['deviceIs.tooltip', '玩家最近一次有效操作用的设备', 'The device the player used most recently'],
    ['whenDeviceChanged', '当切换设备', 'when input device changes'],

    ['group.groups', '按键组', 'Input groups'],
    ['enableGroup', '启用按键组 [GROUP]', 'enable input group [GROUP]'],
    ['enableGroup.tooltip', '下一帧开始生效；停止或点绿旗时回到输入面板里设的', 'Takes effect next frame; goes back to the panel setting when the project stops'],
    ['disableGroup', '停用按键组 [GROUP]', 'disable input group [GROUP]'],
    ['groupEnabled', '按键组 [GROUP] 启用?', 'input group [GROUP] enabled?'],

    ['group.rebind', '改键', 'Rebinding'],
    ['listen', '等待玩家给 [ACTION] 改 [DEVICE] 键，限时 [SECS] 秒', 'wait for player to rebind [ACTION] on [DEVICE] with [SECS] s timeout'],
    ['listen.tooltip', '替换这一列的第一个键；新键已经给了别的动作时两者交换。Esc 取消；限时填 0 表示一直等。取消或超时时键位不变，脚本接着往下走。手柄上推摇杆录的是那一个方向',
        'Replaces the first key in this column and swaps with another action that already uses the new key. Esc cancels; a timeout of 0 waits forever. If cancelled or timed out, keys stay as they were and the script continues. On a gamepad, pushing a stick records that one direction'],
    ['resetAction', '恢复 [ACTION] 的默认键位', 'reset [ACTION] to default keys'],
    ['resetAll', '恢复全部默认键位', 'reset all keys to default'],
    ['openSettings', '打开键位设置', 'open key settings'],
    ['openSettings.tooltip', '弹出播放器自带的键位设置页', 'Opens the built-in key settings page'],

    ['group.save', '存档', 'Saving'],
    ['whenBindingsChanged', '当键位改变', 'when key bindings change'],
    ['whenBindingsChanged.tooltip', '玩家改键、恢复默认、载入键位配置都会触发；在这里把「键位配置」存起来',
        'Runs after rebinding, resetting or loading; save "key bindings JSON" here'],
    ['bindingsJSON', '键位配置', 'key bindings JSON'],
    ['bindingsJSON.tooltip', '只含玩家改过的部分。用本地存储、云数据之类的扩展存起来，下次交给「载入键位配置」',
        'Only what the player changed. Save it with a storage or cloud data extension and pass it back to "load key bindings JSON"'],
    ['loadBindings', '载入键位配置 [JSON]', 'load key bindings JSON [JSON]'],
    ['loadBindings.tooltip', '内容不对时什么都不做；空的等于恢复全部默认', 'Does nothing if the text is not valid; empty text resets all keys'],

    ['group.touch', '触屏与手柄', 'Touch and gamepad'],
    ['simulateTap', '模拟点一下 [ACTION]', 'simulate a tap on [ACTION]'],
    ['simulateTap.tooltip', '这一帧按下，下一帧自动松开。用角色自己画按钮时，点角色就调这块',
        'Pressed this frame, released the next. Use it when a sprite is your own on-screen button'],
    ['simulate', '模拟 [ACTION] [MODE]', 'simulate [ACTION] [MODE]'],
    ['simulate.tooltip', '记得配一块「松开」，否则动作会一直按着；点绿旗或停止时自动松开',
        'Pair it with "release", or the action stays held; released when the green flag is clicked or the project stops'],
    ['touchControls', '[MODE] 触屏控件', '[MODE] touch controls'],
    ['rumble', '手柄振动 强度 [STRENGTH]% 持续 [SECS] 秒', 'rumble gamepad at [STRENGTH]% for [SECS] seconds'],
    ['rumble.tooltip', '强度 0 到 100；不支持振动的手柄和浏览器什么都不做', 'Strength 0 to 100; does nothing where rumble is not supported'],

    ['menu.any', '任意动作', 'any action'],
    ['menu.none', '（无）', '(none)'],
    ['menu.press', '按下', 'pressed'],
    ['menu.release', '松开', 'released'],
    ['menu.held', '按住', 'held'],
    ['menu.pressed', '刚按下', 'just pressed'],
    ['menu.released', '刚松开', 'just released'],
    ['menu.x', 'x', 'x'],
    ['menu.y', 'y', 'y'],
    ['menu.angle', '角度', 'angle'],
    ['menu.size', '大小', 'size'],
    ['menu.key', '键盘鼠标', 'keyboard & mouse'],
    ['menu.pad', '手柄', 'gamepad'],
    ['menu.touch', '触屏', 'touch'],
    ['menu.keyOnly', '键盘', 'keyboard'],
    ['menu.hold', '按住', 'hold'],
    ['menu.let', '松开', 'release'],
    ['menu.show', '显示', 'show'],
    ['menu.hide', '隐藏', 'hide']
];

const MESSAGES = {'zh-cn': {}, 'en': {}};
for (const [key, zh, en] of STRINGS) {
    MESSAGES['zh-cn'][`${EXT_ID}.${key}`] = zh;
    MESSAGES.en[`${EXT_ID}.${key}`] = en;
}

/** 定死的下拉：菜单名 → [[键, 文案的 key], …]。键存进作品，上线后不能改。 */
const FIXED_MENUS = {
    events: [['press', 'menu.press'], ['release', 'menu.release']],
    states: [['held', 'menu.held'], ['pressed', 'menu.pressed'], ['released', 'menu.released']],
    axes: [['x', 'menu.x'], ['y', 'menu.y'], ['angle', 'menu.angle'], ['size', 'menu.size']],
    moveAxes: [['x', 'menu.x'], ['y', 'menu.y']],
    devices: [['key', 'menu.key'], ['pad', 'menu.pad'], ['touch', 'menu.touch']],
    listenDevices: [['key', 'menu.keyOnly'], ['pad', 'menu.pad']],
    simModes: [['hold', 'menu.hold'], ['release', 'menu.let']],
    showModes: [['show', 'menu.show'], ['hide', 'menu.hide']]
};

/** 定死的下拉的值认成键：键本身、两种语言的字都认（下拉拖进变量再填回来、别的界面语言存的）。 */
const LOOKUP = {};
for (const name of Object.keys(FIXED_MENUS)) {
    const map = new Map();
    for (const [key, textKey] of FIXED_MENUS[name]) {
        map.set(key, key);
        for (const language of Object.keys(MESSAGES)) {
            const text = MESSAGES[language][`${EXT_ID}.${textKey}`];
            if (text && !map.has(text)) map.set(text, key);
        }
    }
    LOOKUP[name] = map;
}
const keyOf = (menu, value) => LOOKUP[menu].get(Cast.toString(value).trim()) || null;

/**
 * 输入积木。实例不存状态，全走 runtime.input（engine/input/manager.js）。
 * 积木栏：最常用的三块（对应原版的「当按下键」「按下键?」和方向键移动）裸露在最上面，其余五组默认折起。
 */
class GandiInputBlocks {
    constructor (runtime) {
        this.runtime = runtime;
        this.formatMessage = runtime.getFormatMessage(MESSAGES);
        // 装上扩展才开始记键盘、读手柄：没用到输入积木的作品零开销
        if (runtime.input) runtime.input.active = true;
    }

    t (key) {
        const id = `${EXT_ID}.${key}`;
        return this.formatMessage({id, default: MESSAGES['zh-cn'][id]});
    }

    get input () {
        return this.runtime.input;
    }

    _lang () {
        return this.t('lang') === 'en' ? 'en' : 'zh';
    }

    _fixedMenu (name) {
        return {
            acceptReporters: false,
            items: FIXED_MENUS[name].map(([value, textKey]) => ({text: this.t(textKey), value}))
        };
    }

    getInfo () {
        const number = defaultValue => ({type: ArgumentType.NUMBER, defaultValue});
        const menu = (name, defaultValue) => ({type: ArgumentType.STRING, menu: name, defaultValue});
        const sync = returns => (returns ? {sync: true, returns} : 'sync');
        const tip = opcode => ({tooltip: this.t(`${opcode}.tooltip`)});
        const command = (opcode, args, extra) => Object.assign({
            opcode, blockType: BlockType.COMMAND, text: this.t(opcode), arguments: args || {}, compile: sync()
        }, extra);
        const reporter = (opcode, args, returns, extra) => Object.assign({
            opcode, blockType: BlockType.REPORTER, text: this.t(opcode), arguments: args || {},
            disableMonitor: true, compile: sync(returns)
        }, extra);
        const boolean = (opcode, args, extra) => Object.assign({
            opcode, blockType: BlockType.BOOLEAN, text: this.t(opcode), arguments: args || {},
            disableMonitor: true, compile: sync('boolean')
        }, extra);
        const hat = (opcode, args, extra) => Object.assign({
            opcode, blockType: BlockType.HAT, text: this.t(opcode), arguments: args || {},
            isEdgeActivated: false, shouldRestartExistingThreads: false
        }, extra);

        /*
         * 默认值按此刻配置里真有的取：「跳跃」或第一个动作、最后一个组；输入轴默认从「左」到「右」。没有配置
         * （播放器还没装好、老作品、单测）也要能出积木定义；什么都没有时给 ''，运行时认不出就什么都不做。
         */
        const cfg = this._config();
        const has = id => cfg.actions.some(a => a.id === id);
        const first = cfg.actions.length ? cfg.actions[0].id : '';
        const button = has('jump') ? 'jump' : first;
        const vector = this._vectorIds()[0] || '';
        const group = cfg.groups.length ? cfg.groups[cfg.groups.length - 1].id : '';
        const ACTION = id => menu('actions', id);

        return {
            id: EXT_ID,
            name: this.t('name'),
            color1: '#3f8ee6',
            color2: '#3479c7',
            color3: '#2b65a8',
            menuIconURI: blockIconURI,
            blockIconURI,
            blocks: [
                {func: 'MANAGE', blockType: BlockType.BUTTON, text: this.t('button.manage')},
                hat('whenAction', {ACTION: menu('actionsHat', button || ANY), EVENT: menu('events', 'press')}, tip('whenAction')),
                boolean('actionIs', {ACTION: menu('actionsAny', button || ANY), STATE: menu('states', 'held')}, tip('actionIs')),
                reporter('moveInput', {AXIS: menu('moveAxes', 'x')}, 'number', tip('moveInput')),
                // 老积木：方向动作没了，按迁移出来的四个动作算
                reporter('vector', {ACTION: menu('vectors', vector), AXIS: menu('axes', 'x')}, 'number',
                    Object.assign(tip('vector'), {hideFromPalette: true})),

                `---${this.t('group.read')}|fold-closed`,
                reporter('axis', {NEG: ACTION(has('left') ? 'left' : first), POS: ACTION(has('right') ? 'right' : first)}, 'number', tip('axis')),
                reporter('value', {ACTION: ACTION(button)}, 'number', tip('value')),
                reporter('heldTime', {ACTION: ACTION(button)}, 'number'),
                command('consume', {ACTION: ACTION(button)}, tip('consume')),
                reporter('keyName', {ACTION: ACTION(button)}, null, tip('keyName')),
                boolean('deviceIs', {DEVICE: menu('devices', 'pad')}, tip('deviceIs')),
                hat('whenDeviceChanged'),

                `---${this.t('group.groups')}|fold-closed`,
                command('enableGroup', {GROUP: menu('groups', group)}, tip('enableGroup')),
                command('disableGroup', {GROUP: menu('groups', group)}),
                boolean('groupEnabled', {GROUP: menu('groups', group)}),

                `---${this.t('group.rebind')}|fold-closed`,
                Object.assign(command('listen', {
                    ACTION: ACTION(button), DEVICE: menu('listenDevices', 'key'), SECS: number(LISTEN_SECONDS)
                }, tip('listen')), {compile: null}),
                command('resetAction', {ACTION: ACTION(button)}),
                command('resetAll'),
                command('openSettings', {}, tip('openSettings')),

                `---${this.t('group.touch')}|fold-closed`,
                command('simulateTap', {ACTION: ACTION(button)}, tip('simulateTap')),
                command('simulate', {ACTION: ACTION(button), MODE: menu('simModes', 'hold')}, tip('simulate')),
                command('touchControls', {MODE: menu('showModes', 'show')}),
                command('rumble', {STRENGTH: number(50), SECS: number(0.2)}, tip('rumble')),

                `---${this.t('group.save')}|fold-closed`,
                hat('whenBindingsChanged', {}, tip('whenBindingsChanged')),
                reporter('bindingsJSON', {}, null, tip('bindingsJSON')),
                command('loadBindings', {JSON: {type: ArgumentType.STRING, defaultValue: ''}}, tip('loadBindings'))
            ],
            menus: Object.assign({
                // 能塞积木的：名字上线后不能改（存成影子积木 gandiInput_menu_<名>）
                actions: {acceptReporters: true, items: 'actionMenu'},
                actionsAny: {acceptReporters: true, items: 'actionAnyMenu'},
                vectors: {acceptReporters: true, items: 'vectorMenu'},
                groups: {acceptReporters: true, items: 'groupMenu'},
                // 帽子上的：存成字段
                actionsHat: {acceptReporters: false, items: 'actionAnyMenu'}
            }, Object.keys(FIXED_MENUS).reduce((all, name) => {
                all[name] = this._fixedMenu(name);
                return all;
            }, {}))
        };
    }

    /** 积木栏的按钮。必须是类上的真方法（extension-manager 会把 callFunc 改写成按 func 派发）。 */
    MANAGE () {
        this.runtime.emit(OPEN_PANEL_EVENT);
    }

    // ------------------------------------------------------------------ 菜单

    /** 此刻的配置；没有输入系统、配置还没装好时是空的（菜单和默认值照样能算）。 */
    _config () {
        const cfg = this.input && this.input.config;
        return {
            actions: cfg && Array.isArray(cfg.actions) ? cfg.actions : [],
            groups: cfg && Array.isArray(cfg.groups) ? cfg.groups : []
        };
    }

    _orNone (items) {
        return items.length ? items : [{text: this.t('menu.none'), value: ''}];
    }

    actionMenu () {
        return this._orNone(this._config().actions.map(a => ({text: a.name, value: a.id})));
    }

    actionAnyMenu () {
        return [{text: this.t('menu.any'), value: ANY}].concat(this._config().actions.map(a => ({text: a.name, value: a.id})));
    }

    /** 老方向动作的 id（迁移后只剩别名）。 */
    _vectorIds () {
        const input = this.input;
        const al = input && input.config && input.config.aliases;
        return al ? Object.keys(al).filter(id => input.aliasOf(id)) : [];
    }

    /** 老「方向」积木的下拉：只有老作品迁移出来的别名，写的是原来的 id。 */
    vectorMenu () {
        return this._orNone(this._vectorIds().map(id => ({text: id, value: id})));
    }

    groupMenu () {
        return this._orNone(this._config().groups.map(g => ({text: g.name, value: g.id})));
    }

    // ------------------------------------------------------------------ 积木

    _hatEvents (util) {
        const p = util && util.thread && util.thread.hatParam;
        return p && Array.isArray(p.gandiInput) ? p.gandiInput : null;
    }

    whenAction (args, util) {
        const events = this._hatEvents(util);
        if (!events) return false;
        const event = keyOf('events', args.EVENT) || 'press';
        const want = Cast.toString(args.ACTION);
        // 「任意动作」只看真动作的事件，老方向动作的别名（`move`）不重复算
        if (want === ANY) return events.some(e => e.event === event && !e.alias);
        const id = this.input.refId(want);
        if (!id) return false;
        return events.some(e => e.event === event && e.action === id);
    }

    actionIs (args) {
        return this.input.is(Cast.toString(args.ACTION), keyOf('states', args.STATE) || 'held');
    }

    moveInput (args) {
        return this.input.moveInput(keyOf('moveAxes', args.AXIS) || 'x');
    }

    vector (args) {
        return this.input.vector(Cast.toString(args.ACTION), keyOf('axes', args.AXIS) || 'x');
    }

    axis (args) {
        return this.input.axis(Cast.toString(args.NEG), Cast.toString(args.POS));
    }

    value (args) {
        return this.input.strength(Cast.toString(args.ACTION));
    }

    heldTime (args) {
        return this.input.heldTime(Cast.toString(args.ACTION));
    }

    consume (args) {
        this.input.consume(Cast.toString(args.ACTION));
    }

    keyName (args) {
        return this.input.keyName(Cast.toString(args.ACTION), this._lang());
    }

    deviceIs (args) {
        return this.input.isDevice(keyOf('devices', args.DEVICE));
    }

    whenDeviceChanged () {
        return true;
    }

    enableGroup (args) {
        this.input.setGroupOn(Cast.toString(args.GROUP), true);
    }

    disableGroup (args) {
        this.input.setGroupOn(Cast.toString(args.GROUP), false);
    }

    groupEnabled (args) {
        return this.input.groupOn(Cast.toString(args.GROUP));
    }

    listen (args, util) {
        const frame = util.stackFrame;
        if (!frame.inputListen) {
            // 老积木没有限时这一格：按默认的算
            const secs = args.SECS === undefined ? LISTEN_SECONDS : Math.max(0, Cast.toNumber(args.SECS));
            frame.inputListen = this.input.listen(Cast.toString(args.ACTION), keyOf('listenDevices', args.DEVICE) || 'key', secs);
        }
        if (frame.inputListen.state === 'waiting') {
            util.yield();
            return;
        }
        frame.inputListen = null;
    }

    resetAction (args) {
        this.input.resetAction(Cast.toString(args.ACTION));
    }

    resetAll () {
        this.input.resetAll();
    }

    openSettings () {
        this.runtime.emit(OPEN_SETTINGS_EVENT);
    }

    whenBindingsChanged () {
        return true;
    }

    bindingsJSON () {
        return this.input.exportJSON();
    }

    loadBindings (args) {
        this.input.loadJSON(Cast.toString(args.JSON));
    }

    simulateTap (args) {
        this.input.simulateTap(Cast.toString(args.ACTION));
    }

    simulate (args) {
        this.input.simulateHold(Cast.toString(args.ACTION), keyOf('simModes', args.MODE) !== 'release');
    }

    touchControls (args) {
        this.input.setTouchVisible(keyOf('showModes', args.MODE) !== 'hide');
    }

    rumble (args) {
        // 积木上是百分比
        this.input.rumble(Math.max(0, Math.min(100, Cast.toNumber(args.STRENGTH))) / 100, Cast.toNumber(args.SECS));
    }
}

module.exports = GandiInputBlocks;
