const BlockType = require('../../extension-support/block-type');
const ArgumentType = require('../../extension-support/argument-type');
const TargetType = require('../../extension-support/target-type');
const Cast = require('../../util/cast');

const EXT_ID = 'gandiAnimation';

/** 积木栏那颗「打开动画编辑器」按下去发的事件，编辑器听 runtime 上这一条。 */
const OPEN_EDITOR_EVENT = 'GANDI_ANIMATION_OPEN';

// 积木左侧的图标：一条胶片
// eslint-disable-next-line max-len
const ICON_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><rect x="6" y="8" width="28" height="24" rx="4" fill="#d9558c"/><rect x="11" y="13" width="18" height="14" rx="2" fill="#ffe3ef"/><g fill="#ffe3ef"><rect x="7.5" y="10" width="2" height="2" rx="0.5"/><rect x="7.5" y="16" width="2" height="2" rx="0.5"/><rect x="7.5" y="22" width="2" height="2" rx="0.5"/><rect x="7.5" y="28" width="2" height="2" rx="0.5"/><rect x="30.5" y="10" width="2" height="2" rx="0.5"/><rect x="30.5" y="16" width="2" height="2" rx="0.5"/><rect x="30.5" y="22" width="2" height="2" rx="0.5"/><rect x="30.5" y="28" width="2" height="2" rx="0.5"/></g><path d="M17.5 16.5v7l6-3.5z" fill="#d9558c"/></svg>';
const blockIconURI = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(ICON_SVG)}`;

/**
 * 文案表：[key, 中文, 英文]。
 *
 * opcode、参数名、菜单的键上线后不能改（作品里存的、文本写法里写的都是它们）；字可以改，
 * **但 [参数] 在一句话里的先后不能动，中英文必须一样**：代码模式里参数的顺序就是 arguments 的键序
 * （gandi-gui-3.0/src/dsl/schema.ts），getInfo 里 arguments 的键也按这个先后写。
 * @type {Array.<Array.<string>>}
 */
const STRINGS = [
    ['name', '动画', 'Animation'],
    ['button.open', '打开动画编辑器', 'Open the animation editor'],

    ['play', '播放动画 [NAME] [MODE]', 'play animation [NAME] [MODE]'],
    ['play.tooltip', '循环的片段记成平时播的那个；只播一次的（攻击、受伤）盖在上面播，播完自动回到平时那个。已经在播的不会从头来，选「从头」才会',
        'A looping clip becomes the one played normally; a play-once clip (attack, hurt) plays over it and then goes back. A clip that is already playing keeps going unless you choose "from start"'],
    ['playAndWait', '播放动画 [NAME] 并等待播完', 'play animation [NAME] until done'],
    ['playAndWait.tooltip', '循环的片段播完一遍就往下走', 'For a looping clip, continues after one loop'],
    ['stop', '停止动画', 'stop animation'],
    ['stop.tooltip', '停在当前这一帧，动画机也不再走，直到下一次播放或「继续动画」',
        'Stays on the current frame and the state machine stops until the next play or "resume animation"'],
    ['pause', '暂停动画', 'pause animation'],
    ['resume', '继续动画', 'resume animation'],
    ['resume.tooltip', '用积木换过造型、暂停过、停止过，都从这里接着播；有动画机的交回动画机',
        'Continues after costume blocks, pause or stop; hands control back to the state machine if there is one'],
    ['setSpeed', '把动画速度设为 [VALUE] %', 'set animation speed to [VALUE] %'],
    ['setSpeed.tooltip', '100 是原速，负数倒放', '100 is normal speed; negative plays backwards'],
    ['setFrame', '跳到动画第 [VALUE] 帧', 'go to animation frame [VALUE]'],

    ['setParam', '把动画参数 [NAME] 设为 [VALUE]', 'set animation parameter [NAME] to [VALUE]'],
    ['trigger', '触发 [NAME]', 'trigger [NAME]'],
    ['trigger.tooltip', '动画机里的转移用掉它就熄灭；0.1 秒内没被用掉也熄灭',
        'Goes off when a transition uses it, or after 0.1 seconds if none does'],
    ['travel', '[MODE] 到状态 [NAME]', '[MODE] to state [NAME]'],
    ['travel.tooltip', '「走过去」沿动画机里的转移一段一段走过去（每一段照它自己的时机），走不通就直接切',
        '"Walk" follows the transitions one by one, each at its own timing; jumps straight there if there is no path'],
    ['setVariant', '把外观设为 [NAME]', 'set look to [NAME]'],
    ['setVariant.tooltip', '同一套动画换一组帧（小 / 大 / 火），接着当前的进度', 'Switches to another set of frames for the same animations, keeping progress'],
    ['setLayerWeight', '把动画层 [NAME] 的权重设为 [VALUE] %', 'set animation layer [NAME] weight to [VALUE] %'],
    ['setLayerWeight.tooltip', '0 是不叠，100 是照动画层里配的全叠上；停止后回到动画编辑器里设的',
        '0 adds nothing, 100 adds the layer fully; goes back to the editor setting when the project stops'],

    ['clipValue', '动画的 [PROP]', 'animation [PROP]'],
    ['paramValue', '动画参数 [NAME]', 'animation parameter [NAME]'],
    ['isPlaying', '正在播放 [NAME]？', 'playing [NAME]?'],
    ['isInState', '在状态 [NAME]？', 'in state [NAME]?'],

    ['whenFinished', '当动画 [NAME] 播完', 'when animation [NAME] finishes'],
    ['whenFinished.tooltip', '循环的片段每播完一遍一次', 'Once per loop for a looping clip'],
    ['whenEvent', '当到达动画事件 [EVENT]', 'when animation event [EVENT]'],
    ['whenEvent.tooltip', '事件在动画编辑器的时间轴上加，只在播到它的那只角色或克隆体上触发',
        'Events are added on the timeline in the animation editor; runs only on the sprite or clone that reached it'],
    ['waitEvent', '等待动画事件 [EVENT]', 'wait for animation event [EVENT]'],
    ['waitEvent.tooltip', '等到这只角色的动画播到这个事件；动画停了就不再等', 'Waits until this sprite\'s animation reaches the event; stops waiting if the animation stops'],
    ['whenEnter', '当进入状态 [NAME]', 'when entering state [NAME]'],
    ['whenExit', '当离开状态 [NAME]', 'when leaving state [NAME]'],

    ['group.machine', '动画机', 'State machine'],
    ['group.read', '读数', 'Readings'],
    ['group.events', '事件', 'Events'],

    ['menu.carry', '接着', 'continue'],
    ['menu.restart', '从头', 'from start'],
    ['menu.walk', '走过去', 'walk'],
    ['menu.jump', '直接切', 'jump'],
    ['menu.clip', '当前动画', 'clip'],
    ['menu.state', '当前状态', 'state'],
    ['menu.variant', '当前外观', 'look'],
    ['menu.frame', '当前帧', 'frame'],
    ['menu.progress', '进度', 'progress'],
    ['menu.any', '任意', 'any'],
    ['menu.none', '（无）', '(none)']
];

const MESSAGES = {'zh-cn': {}, 'en': {}};
for (const [key, zh, en] of STRINGS) {
    MESSAGES['zh-cn'][`${EXT_ID}.${key}`] = zh;
    MESSAGES.en[`${EXT_ID}.${key}`] = en;
}

/** 定死的下拉：菜单名 → [[键, 文案的 key], …]。键存进作品，上线后不能改。 */
const FIXED_MENUS = {
    playModes: [['carry', 'menu.carry'], ['restart', 'menu.restart']],
    travelModes: [['walk', 'menu.walk'], ['jump', 'menu.jump']],
    props: [['clip', 'menu.clip'], ['state', 'menu.state'], ['variant', 'menu.variant'], ['frame', 'menu.frame'], ['progress', 'menu.progress']]
};

/** 定死的下拉的值认成键：键本身、两种语言的字都认（把下拉拖进变量再填回来、别的界面语言存的）。 */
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

const ANY = '_any_';

/**
 * 动画积木。实例不存状态：数据在角色的引擎存档里，播放状态在 target._anim，读写都走 runtime.animation
 * （engine/animation/manager.js）。所有积木都只管「我」：舞台上不显示。
 */
class GandiAnimationBlocks {
    constructor (runtime) {
        this.runtime = runtime;
        this.formatMessage = runtime.getFormatMessage(MESSAGES);
    }

    t (key) {
        const id = `${EXT_ID}.${key}`;
        return this.formatMessage({id, default: MESSAGES['zh-cn'][id]});
    }

    get anim () {
        return this.runtime.animation;
    }

    _fixedMenu (name) {
        return {
            acceptReporters: false,
            items: FIXED_MENUS[name].map(([value, textKey]) => ({text: this.t(textKey), value}))
        };
    }

    getInfo () {
        const number = defaultValue => ({type: ArgumentType.NUMBER, defaultValue});
        const menu = (name, defaultValue) => (typeof defaultValue === 'undefined' ?
            {type: ArgumentType.STRING, menu: name} : {type: ArgumentType.STRING, menu: name, defaultValue});
        const sprite = {filter: [TargetType.SPRITE]};
        const sync = returns => (returns ? {sync: true, returns} : 'sync');
        const command = (opcode, args, extra) => Object.assign({
            opcode, blockType: BlockType.COMMAND, text: this.t(opcode), arguments: args || {}, compile: sync()
        }, sprite, extra);
        const reporter = (opcode, args, returns, extra) => Object.assign({
            opcode, blockType: BlockType.REPORTER, text: this.t(opcode), arguments: args || {},
            disableMonitor: true, compile: sync(returns)
        }, sprite, extra);
        const boolean = (opcode, args, extra) => Object.assign({
            opcode, blockType: BlockType.BOOLEAN, text: this.t(opcode), arguments: args || {},
            disableMonitor: true, compile: sync('boolean')
        }, sprite, extra);
        const hat = (opcode, args, extra) => Object.assign({
            opcode, blockType: BlockType.HAT, text: this.t(opcode), arguments: args || {},
            isEdgeActivated: false, shouldRestartExistingThreads: false
        }, sprite, extra);
        const tip = opcode => ({tooltip: this.t(`${opcode}.tooltip`)});
        // 积木拖出来就是这个角色真有的名字
        const first = items => (items.length ? items[0].value : '');
        const clip = first(this.clipMenu());
        const state = first(this.stateMenu());
        const param = first(this.paramMenu());
        const trig = first(this.triggerMenu());
        const variant = first(this.variantMenu());
        const event = first(this.eventMenu());
        const layer = first(this.layerMenu());

        return {
            id: EXT_ID,
            name: this.t('name'),
            color1: '#d9558c',
            color2: '#c2487c',
            color3: '#a83c6b',
            menuIconURI: blockIconURI,
            blockIconURI,
            blocks: [
                {func: 'OPEN_EDITOR', blockType: BlockType.BUTTON, text: this.t('button.open')},
                command('play', {NAME: menu('clips', clip), MODE: menu('playModes', 'carry')}, tip('play')),
                Object.assign(command('playAndWait', {NAME: menu('clips', clip)}, tip('playAndWait')), {compile: null}),
                command('stop', {}, tip('stop')),
                command('pause'),
                command('resume', {}, tip('resume')),
                command('setSpeed', {VALUE: number(100)}, tip('setSpeed')),
                command('setFrame', {VALUE: number(1)}),
                reporter('clipValue', {PROP: menu('props', 'clip')}, null),
                boolean('isPlaying', {NAME: menu('clips', clip)}),
                hat('whenFinished', {NAME: menu('clipsAny', ANY)}, tip('whenFinished')),
                hat('whenEvent', {EVENT: menu('events', event)}, tip('whenEvent')),
                Object.assign(command('waitEvent', {EVENT: menu('eventsWait', event)}, tip('waitEvent')), {compile: null}),

                `---${this.t('group.machine')}`,
                command('setParam', {NAME: menu('params', param), VALUE: number(0)}),
                command('trigger', {NAME: menu('triggers', trig)}, tip('trigger')),
                command('travel', {MODE: menu('travelModes', 'walk'), NAME: menu('states', state)}, tip('travel')),
                command('setVariant', {NAME: menu('variants', variant)}, tip('setVariant')),
                command('setLayerWeight', {NAME: menu('layers', layer), VALUE: number(100)}, tip('setLayerWeight')),
                reporter('paramValue', {NAME: menu('params', param)}, null),
                boolean('isInState', {NAME: menu('states', state)}),
                hat('whenEnter', {NAME: menu('statesHat', state)}),
                hat('whenExit', {NAME: menu('statesHat', state)})
            ],
            menus: Object.assign({
                // 能塞积木的：名字上线后不能改（存成影子积木 gandiAnimation_menu_<名>）
                clips: {acceptReporters: true, items: 'clipMenu'},
                params: {acceptReporters: true, items: 'paramMenu'},
                triggers: {acceptReporters: true, items: 'triggerMenu'},
                states: {acceptReporters: true, items: 'stateMenu'},
                variants: {acceptReporters: true, items: 'variantMenu'},
                layers: {acceptReporters: true, items: 'layerMenu'},
                eventsWait: {acceptReporters: true, items: 'eventMenu'},
                // 帽子上的：存成字段
                clipsAny: {acceptReporters: false, items: 'clipAnyMenu'},
                events: {acceptReporters: false, items: 'eventMenu'},
                statesHat: {acceptReporters: false, items: 'stateMenu'}
            }, Object.keys(FIXED_MENUS).reduce((all, name) => {
                all[name] = this._fixedMenu(name);
                return all;
            }, {}))
        };
    }

    /** 积木栏的按钮。必须是类上的真方法（extension-manager 会把 callFunc 改写成按 func 派发）。 */
    OPEN_EDITOR () {
        this.runtime.emit(OPEN_EDITOR_EVENT);
    }

    // ------------------------------------------------------------------ 菜单（看正在编辑的角色）

    _editing () {
        const target = this.runtime.getEditingTarget && this.runtime.getEditingTarget();
        return target && !target.isStage && this.anim ? this.anim.describe(target) : null;
    }

    _orNone (items) {
        return items.length ? items : [{text: this.t('menu.none'), value: ''}];
    }

    clipMenu () {
        const d = this._editing();
        return this._orNone(d ? d.clips.map(c => ({text: c.name, value: c.name})) : []);
    }

    clipAnyMenu () {
        const d = this._editing();
        return [{text: this.t('menu.any'), value: ANY}].concat(d ? d.clips.map(c => ({text: c.name, value: c.name})) : []);
    }

    stateMenu () {
        const d = this._editing();
        return this._orNone(d && d.machine ? d.machine.states.map(s => ({text: s.name, value: s.name})) : []);
    }

    paramMenu () {
        const d = this._editing();
        return this._orNone(d && d.machine ? (d.machine.params || []).filter(p => p.type !== 'trigger')
            .map(p => ({text: p.name, value: p.name})) : []);
    }

    triggerMenu () {
        const d = this._editing();
        return this._orNone(d && d.machine ? (d.machine.params || []).filter(p => p.type === 'trigger')
            .map(p => ({text: p.name, value: p.name})) : []);
    }

    variantMenu () {
        const d = this._editing();
        return this._orNone(d ? d.variants.map(v => ({text: v, value: v})) : []);
    }

    layerMenu () {
        const d = this._editing();
        const layers = d && d.machine && Array.isArray(d.machine.layers) ? d.machine.layers : [];
        return this._orNone(layers.map(l => ({text: String(l.name), value: String(l.name)})));
    }

    eventMenu () {
        const d = this._editing();
        const seen = new Set();
        const items = [];
        for (const c of d ? d.clips : []) {
            for (const e of c.events) {
                if (seen.has(e.name)) continue;
                seen.add(e.name);
                items.push({text: e.name, value: e.name});
            }
        }
        return this._orNone(items);
    }

    // ------------------------------------------------------------------ 积木

    play (args, util) {
        this.anim.play(util.target, Cast.toString(args.NAME), keyOf('playModes', args.MODE) === 'restart');
    }

    playAndWait (args, util) {
        const frame = util.stackFrame;
        const name = Cast.toString(args.NAME);
        if (!frame.animWait) {
            const mark = this.anim.waitMark(util.target);
            if (!this.anim.play(util.target, name, false)) return;
            frame.animWait = mark;
            util.yield();
            return;
        }
        if (this.anim.finishedOnce(util.target, name, frame.animWait)) {
            frame.animWait = null;
            return;
        }
        util.yield();
    }

    stop (args, util) {
        this.anim.stop(util.target);
    }

    pause (args, util) {
        this.anim.pause(util.target);
    }

    resume (args, util) {
        this.anim.resume(util.target);
    }

    setSpeed (args, util) {
        this.anim.setSpeed(util.target, args.VALUE);
    }

    setFrame (args, util) {
        this.anim.setFrame(util.target, args.VALUE);
    }

    setParam (args, util) {
        this.anim.setParam(util.target, args.NAME, args.VALUE, false);
    }

    trigger (args, util) {
        this.anim.trigger(util.target, args.NAME);
    }

    travel (args, util) {
        this.anim.travel(util.target, args.NAME, keyOf('travelModes', args.MODE) !== 'jump');
    }

    setVariant (args, util) {
        this.anim.setVariant(util.target, args.NAME);
    }

    setLayerWeight (args, util) {
        this.anim.setLayerWeight(util.target, args.NAME, args.VALUE);
    }

    waitEvent (args, util) {
        const frame = util.stackFrame;
        const name = Cast.toString(args.EVENT);
        if (typeof frame.animEvent !== 'number') {
            frame.animEvent = this.anim.eventCount(util.target, name);
            util.yield();
            return;
        }
        if (this.anim.eventCount(util.target, name) > frame.animEvent || this.anim.isIdle(util.target)) {
            frame.animEvent = null;
            return;
        }
        util.yield();
    }

    clipValue (args, util) {
        const info = this.anim.info(util.target);
        switch (keyOf('props', args.PROP)) {
        case 'clip': return info.clip;
        case 'state': return info.state;
        case 'variant': return info.variant;
        case 'frame': return info.frame;
        case 'progress': return info.progress;
        default: return '';
        }
    }

    paramValue (args, util) {
        return this.anim.paramValue(util.target, args.NAME);
    }

    isPlaying (args, util) {
        const info = this.anim.info(util.target);
        return info.playing && info.clip === Cast.toString(args.NAME);
    }

    isInState (args, util) {
        return this.anim.inState(util.target, args.NAME);
    }

    // 帽子由 manager 在事情发生时对那一只角色发（startHats 带 hatParam），这里只认是不是说的这一个
    _event (util) {
        return util.thread && util.thread.hatParam && util.thread.hatParam.animation;
    }

    whenFinished (args, util) {
        const ev = this._event(util);
        if (!ev || typeof ev.clip !== 'string') return false;
        const want = Cast.toString(args.NAME);
        return want === ANY || want === ev.clip;
    }

    whenEvent (args, util) {
        const ev = this._event(util);
        return Boolean(ev && typeof ev.event === 'string' && ev.event === Cast.toString(args.EVENT));
    }

    whenEnter (args, util) {
        const ev = this._event(util);
        return Boolean(ev && ev.enter === Cast.toString(args.NAME));
    }

    whenExit (args, util) {
        const ev = this._event(util);
        return Boolean(ev && ev.exit === Cast.toString(args.NAME));
    }
}

module.exports = GandiAnimationBlocks;
