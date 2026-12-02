/*
 * Gandi 3.0 扩展示例：一份能跑的参考。
 * =====================================================================
 *
 * 这不是一个有用的扩展，是一份**照着抄**的清单：Gandi 3.0 里写扩展能用到的东西，
 * 每样在这里都有一块最小的、真的能跑的积木。装上它，把积木栏拉一遍，看见哪块好用
 * 就回来看它的声明。
 *
 * 怎么装：扩展库 →「自定义扩展」→「安装」，填这个文件的地址，比如开发时是
 *   http://localhost:5181/examples/gandi-showcase.js
 *
 * 积木栏里从上往下（每一条标题都能点着折起来）：
 *
 *   最上面几块  积木栏按钮、带参数的 hat、模板编译的「加」、判断 Gandi 3.0、
 *              C 形积木上拖出参数的「对 i 从 1 到 10」、舞台上的 HTML 面板
 *   积木的种类  REPORTER（能勾选监视）/ COMMAND / BOOLEAN / 边沿触发的 HAT /
 *              没有下接口的 COMMAND（isTerminal）/ 单块换色 / 积木栏里预搭的一段（XML）
 *   编译模式    `compile` 三档：声明、模板（字符串和函数两种）、条件和循环
 *   C 形积木    LOOP、CONDITIONAL、两个口的 CONDITIONAL（text 写成数组），
 *              点 ➕ 多一整条「否则如果」的 C 形积木（可扩展段的槽里放一张口），
 *              C 形积木上能拖出来的参数（CCW_HAT_PARAMETER + startBranch 第三个参数），
 *              C 形 + 可扩展参数 + 拖出参数
 *   可扩展参数  积木上那对 ➕➖：单输入、键值对、夹在中间、一块上好几段、逐槽选类型、
 *              带参数的 hat（参数个数和名字都由用户定）
 *   舞台覆盖层  Scratch.gandi.stage.*：卡片、网页、收起、量尺寸
 *   数据面板    Scratch.gandi.data.registerProvider：给角色 / 克隆体加字段、自己的一组数据、
 *              认得自己的值类型（「示例点」）
 *   参数与菜单  颜色、角度、音符、点阵、造型、声音、内联图片、布尔、放哪都行的 reporter，
 *              字段菜单、能塞 reporter 的菜单、动态菜单；Scratch.Color
 *   运行时      帧间隔、实际帧率、Scratch.Patcher、返回 Promise 的积木、
 *              存进作品的数据（extensionStorage，作品级和角色级）、只给角色的积木（filter）、
 *              界面语言
 *   编辑器接口  window.__gandi3Engine：顶栏抽屉里的面板、调试面板里的一张卡
 *   看不见的    hideFromPalette：被取代的老积木留着，老作品照常跑
 *
 * 另外：`colorGradient` 让整个扩展的积木带渐变，积木文字全部走 `Scratch.translate`
 * （中文是原文，英文在下面的 EN 表里）。
 *
 * 通篇只用 `Scratch.*`（编辑器接口那一节用 `window.__gandi3Engine`，那是宿主公开的
 * 接口），**没有引任何工具、没有碰 Blockly、没有遍历页面找 DOM**。这正是重点：这些
 * 能力是平台给的，不是靠 hack 出来的。
 *
 * 文档：gandi-gui-3.0/docs/features/extension-api.md、expandable-args.md、engine-api.md。
 */

(function (Scratch) {
    'use strict';

    /*
     * 把自己这一份 Scratch 闭包住。
     *
     * 加载器装完一个扩展之后会把 `global.Scratch` 上的 vm / runtime / renderer 清成
     * null，装下一个扩展时还会整个换掉 `global.Scratch`。运行期再去读
     * `window.Scratch.xxx`，拿到的是别人那一份。所以：要么像这里一样闭包住，要么
     * 在构造函数里存下来 —— 千万别在积木实现里读全局。
     */
    const {ArgumentType, BlockType, TargetType, Cast, Color} = Scratch;
    const runtime = Scratch.vm.runtime;

    const ID = 'gandiShowcase';

    // =====================================================================
    // 多语言
    // =====================================================================
    /*
     * 积木上的字都走 `Scratch.translate`：中文写在原地当默认值，别的语言放在一张表里。
     * 每个扩展拿到的 translate 是自己一份，互不串。换界面语言时编辑器会重新调
     * getInfo()，所以**翻译一定要在 getInfo() 里调**，不能在文件顶上算好存起来。
     *
     * Gandi 3.0 的界面语言现在是 zh-cn 和 en 两门。
     *
     * 注意 `'zh-cn': {}` 那张空表**不能省**：format-message 在当前语言没有表时会退到
     * `en` 那张，省了它中文界面上显示的就是英文。有了空表，中文查不到就用原地的默认值。
     */
    const EN = {
        name: 'Example: Gandi 3.0 at a glance',
        warning: 'An example extension. Play with it and copy from it; do not ship it in a real project',
        readme: 'Open the notes on the stage',
        whenStarts: 'when the demo starts (time [n])',
        startDemo: 'start the demo',
        add: '[A] plus [B]',
        isGandi3: 'running in Gandi 3.0?',
        forRange: 'for [i] from [FROM] to [TO]',
        showPanel: 'show panel [TITLE] [TEXT] on the stage',

        gKinds: 'Kinds of blocks',
        count: 'counter',
        changeCount: 'change counter by [N]',
        setCount: 'set counter to [N]',
        countAbove: 'counter > [N]?',
        whenCountAbove: 'when counter > [N]',
        resetCount: 'reset counter',
        stopScript: 'stop this script',

        gCompile: 'Compiler (compile field)',
        hypot: '√([A]² + [B]²)',
        clamp: 'clamp [X] between [MIN] and [MAX]',
        head: 'first [N] letters of [S]',
        fastRepeat: 'repeat [N] (compiled loop)',
        chance: 'with chance [P]%',
        chanceElse: 'else',

        gC: 'C blocks',
        repeatTimes: 'repeat [N]',
        ifGandi3: 'if running in Gandi 3.0',
        ifElse: 'if [COND] then',
        ifElse2: 'else',
        ifChain: 'if [COND] then',
        ifChainElse: '[EXPAND] else',
        elif: 'else if',
        elifThen: 'then',
        addElif: 'add an else if',
        removeElif: 'remove the last else if',
        gCParams: 'Parameters you can drag out',
        forEachItem: 'for each [item] [index] of [LIST]',
        withValue: 'let [value] = [V]',
        eachOf: 'for [item] in [EXPAND]',

        gExpand: 'Expandable arguments ➕➖',
        joinAll: 'join [EXPAND]',
        joinAnd: 'and',
        remember: 'remember[EXPAND]',
        rememberNothing: ' (nothing)',
        addOne: 'one more',
        removeOne: 'one less',
        recall: 'recall [KEY]',
        wrap: 'wrap [EXPAND] in [LEFT] and [RIGHT]',
        callWith: 'call [NAME] with [EXPAND:ARGS] tags [EXPAND:TAGS]',
        segArgs: 'arguments',
        segTags: 'tags',
        gTypes: 'Pick a type per slot',
        pack: 'pack [EXPAND]',
        gHatParams: 'Hats with parameters',
        whenEvent: 'when demo event[EXPAND]',
        fireEvent: 'fire demo event[EXPAND]',
        withParams: ', params',
        level: 'level',
        param: 'param',

        gStage: 'Stage overlay',
        showCard: 'show card [TEXT] at x [X] y [Y]',
        showPage: 'show web page [URL] on the stage',
        clearStage: 'clear the stage overlay',
        overlayShown: 'overlay showing?',
        stageSize: 'stage size on screen',
        stageMounted: 'stage panel open?',

        gArgs: 'Arguments and menus',
        showColor: 'colour [COLOR]',
        mixColor: 'mix [A] and [B]',
        showAngle: 'angle [ANGLE]',
        showNote: 'note [NOTE]',
        showMatrix: 'matrix [MATRIX]',
        showAsset: 'names of costume [COSTUME] and sound [SOUND]',
        withIcon: 'a block with an inline image [ICON]',
        setMode: 'set mode to [MODE]',
        mode: 'mode',
        dirAngle: 'angle of [DIR]',
        spriteX: 'x of [SPRITE]',
        anyValue: 'as is [V]',
        noSprites: '(no sprites)',
        normal: 'normal',
        quiet: 'quiet',
        loud: 'loud',
        up: 'up',
        right: 'right',
        down: 'down',
        left: 'left',

        gRuntime: 'Runtime and saving',
        deltaTime: 'frame time (s)',
        framerate: 'measured frame rate',
        frames: 'frames since installed',
        later: '[V] after a moment',
        saveProject: 'save [V] in the project',
        projectValue: 'value saved in the project',
        saveSprite: 'save [V] on this sprite',
        spriteValue: 'value saved on this sprite',
        language: 'editor language',

        gEditor: 'Editor interface',
        openPanel: 'Open the example panel',
        hasEditor: 'editor interface available?',
        panelTitle: 'Example panel',
        panelHint: 'The example extension\'s own panel',
        panelBody: 'Counter',
        debugLabel: 'Example extension',

        cardTitle: 'Gandi 3.0 extension example',
        cardBody: 'This card is a stage overlay: it covers the canvas but never the variable monitors. ' +
            'Every heading in the palette folds.',
        close: 'Close',
        notGandi: 'This needs Gandi 3.0: Scratch.gandi.stage.addOverlay()',

        gData: 'Data panel',
        makePoint: 'example point x [X] y [Y]',
        hasDataPanel: 'editor has a data panel?',
        dataName: 'Example extension',
        fieldDist: 'distance from center',
        valCount: 'counter',
        valStarts: 'times started',
        valFrames: 'frames so far',
        pointType: 'Example point'
    };

    const translate = Scratch.translate;
    translate.setup({'zh-cn': {}, en: Object.fromEntries(Object.entries(EN).map(([k, v]) => [`${ID}.${k}`, v]))});
    /** 一条文案：key 查英文表，zh 是原文。 */
    const t = (key, zh) => translate({id: `${ID}.${key}`, default: zh});

    /** 积木上那个小图标（分类头上的是 menuIconURI）。用 data URI，不额外发请求。 */
    const svgIcon = (fill, stroke) => `data:image/svg+xml;base64,${btoa(
        '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40">' +
        `<rect x="4" y="4" width="32" height="32" rx="8" fill="${fill}" opacity=".92"/>` +
        `<path d="M12 20h16M20 12v16" stroke="${stroke}" stroke-width="4" stroke-linecap="round"/>` +
        '</svg>')}`;
    const ICON = svgIcon('#fff', '#E8663D');
    const ICON_ALT = svgIcon('#fff', '#C0392B');

    /** 舞台坐标（原点在中心、y 向上）→ scale 覆盖层里的坐标（原点在左上、y 向下）。 */
    const stageToLayer = (x, y, layer) => {
        const w = layer.offsetWidth || 480;
        const h = layer.offsetHeight || 360;
        return {left: (w / 2) + x, top: (h / 2) - y};
    };

    /**
     * 扩展自己的值类型：「示例点」积木返回它，存进变量里也是它。监视器上按 toString 显示；
     * 数据面板认得它（见构造函数里的 describeValue），显示成「示例点 (3, 4)」并能展开看 x、y。
     */
    class ShowcasePoint {
        constructor (x, y) {
            this.x = x;
            this.y = y;
        }

        toString () {
            return `(${this.x}, ${this.y})`;
        }
    }

    class GandiShowcase {
        constructor () {
            /** 「计数」那一组积木共用的数。编译模板里写 `$$.count` 读的就是它。 */
            this.count = 0;
            /** 「让示例开始」触发了几次，交给 hat 上的参数椭圆。 */
            this.starts = 0;
            /** 「记住」那块积木写进来的东西，给「想起」读。 */
            this.memory = new Map();
            this.mode = 'normal';
            /** 上一次要来的舞台覆盖层，收起时用。 */
            this.layer = null;
            /** 编辑器那一半装上之后拿到的上下文（打开面板用），不是 Gandi 3.0 就一直是 null。 */
            this.editor = null;

            /*
             * Scratch.Patcher：往运行时的方法前后挂钩子。
             *
             * 自己包一层 `runtime._step = function () { … orig.call(this) }` 的写法，几个扩展
             * 一起包就层层套娃，而且谁都没法干净地撤掉。Patcher 把所有扩展的钩子收在一处，
             * 同一个 id 重复 patch 是覆盖（扩展重装不会叠两份）。这里只数帧，不改返回值。
             *
             * 字段名别和积木方法同名：写成 `this.frames = 0` 会把下面的 frames() 盖掉，
             * 那块积木就找不到函数了。
             */
            this.frameCount = 0;

            /*
             * Scratch.gandi.data：往编辑器的「数据」面板里加数据。三样都是可选的：
             * - fields：每个角色 / 克隆体多一列（角色页的实例表和实例详情里）；
             * - values：扩展自己的一组数据（变量页里一个以扩展命名的分组，只读）；
             * - describeValue：认得自己的值类型，变量里存着它时显示成可以展开的结构。
             * 回调都要便宜：面板开着时每秒会调十次左右。没有数据面板的宿主上这一句什么都不做。
             */
            this.dataReg = Scratch.gandi && Scratch.gandi.data ? Scratch.gandi.data.registerProvider({
                id: ID,
                name: t('dataName', '示例扩展'),
                fields: [{
                    id: 'distance',
                    label: t('fieldDist', '离舞台中心'),
                    get: target => (target.isStage ? undefined : Math.round(Math.hypot(target.x, target.y)))
                }],
                values: () => [
                    {id: 'count', label: t('valCount', '计数'), value: this.count},
                    {id: 'starts', label: t('valStarts', '开始次数'), value: this.starts},
                    {id: 'frames', label: t('valFrames', '已过帧数'), value: this.frameCount}
                ],
                describeValue: v => (v instanceof ShowcasePoint
                    ? {type: t('pointType', '示例点'), summary: String(v), children: [['x', v.x], ['y', v.y]]}
                    : null)
            }) : null;

            this.patcher = new Scratch.Patcher(ID);
            this.patcher.patch(runtime, '_step', {
                after: () => {
                    this.frameCount++;
                }
            });
        }

        // =================================================================
        // getInfo：一切都在这里声明
        // =================================================================
        getInfo () {
            return {
                id: ID,
                name: t('name', '示例：Gandi 3.0 能力一览'),

                /*
                 * 三个颜色分别是积木底色、边框和输入框。分类头上那个圆点用 color1。
                 *
                 * colorGradient 是 Gandi 3.0 加的：给了它，这个扩展的积木从 color1 沿对角线
                 * 渐变到它。**要轻** —— 同一色相压暗一档或往邻近色偏一点就够，差太多积木栏
                 * 会很吵。别的编辑器不认这个字段，积木照旧是纯色。
                 */
                color1: '#E8663D',
                color2: '#D1552F',
                color3: '#B84A29',
                colorGradient: '#D9484F',
                menuIconURI: ICON,
                blockIconURI: ICON,

                /*
                 * 分类头上的一条提示，和积木栏最上面的「打开文档」按钮。
                 * warningTipText 那一段**不会被转义**，别往里写引号或尖括号。
                 */
                warningTipText: t('warning', '这是一份示例扩展，装着玩、照着抄，别用在正式作品里'),
                docsURI: 'https://gandi.kuke.ink/docs/extension-api',

                blocks: [
                    /*
                     * ------------------------------------------------------
                     * 裸露的几块：不装进任何一节，直接铺在最上面。
                     *
                     * 这是**积木栏分组的规矩**：一进分类第一眼要看见积木，不是一排灰条。
                     * 折叠是用来把复杂度藏起来的，不是给每一节都戴顶帽子。最常用的
                     * 五到八块留在外面，其余的收进下面的组里。
                     * ------------------------------------------------------
                     */
                    {
                        /*
                         * 积木栏按钮。`func` 参与拼 id，必须是稳定的字符串（别用匿名函数）；
                         * 按下时被叫到的是类上那个同名方法。
                         */
                        func: 'SHOW_README',
                        blockType: BlockType.BUTTON,
                        text: t('readme', '在舞台上打开说明')
                    },
                    {
                        opcode: 'whenDemoStarts',
                        blockType: BlockType.EVENT,
                        /*
                         * hat 两件事必须写清楚：
                         *   isEdgeActivated: false —— 这块 hat 由代码 startHats 触发，
                         *     不是每帧去问一个条件。不写的话 runtime 每帧都会评估它。
                         *   shouldRestartExistingThreads —— 再次触发时是重开还是让它跑完。
                         *
                         * `[n]` 是一颗能拖出去的参数椭圆（CCW_HAT_PARAMETER），椭圆上的字就是
                         * 参数名，也是取值的键。触发方用 startHatsWithParams 把值送进来。
                         */
                        isEdgeActivated: false,
                        shouldRestartExistingThreads: true,
                        text: t('whenStarts', '当示例开始（第 [n] 次）'),
                        arguments: {
                            n: {type: ArgumentType.CCW_HAT_PARAMETER}
                        }
                    },
                    {
                        opcode: 'startDemo',
                        blockType: BlockType.COMMAND,
                        text: t('startDemo', '让示例开始')
                    },
                    {
                        opcode: 'add',
                        blockType: BlockType.REPORTER,
                        text: t('add', '[A] 加 [B]'),
                        arguments: {
                            A: {type: ArgumentType.NUMBER, defaultValue: 1},
                            B: {type: ArgumentType.NUMBER, defaultValue: 2}
                        },
                        /*
                         * 编译模式的提示（可选，只有 Gandi 3.0 认；别的编辑器忽略这个字段）。
                         * `js` 是积木本体的 JS 模板：$A、$B 已按 ArgumentType 转成数字，
                         * 编译器把它原地写进生成的代码，下面那个 add() 方法就不再被调用 ——
                         * 解释器和别的编辑器还是调它，所以**两边的结果必须一样**。
                         */
                        compile: {returns: 'number', pure: true, js: '$A + $B'}
                    },
                    {
                        opcode: 'isGandi3',
                        blockType: BlockType.BOOLEAN,
                        text: t('isGandi3', '现在是 Gandi 3.0 吗？')
                    },
                    {
                        /*
                         * C 形积木上能拖出来的参数：`[i]` 声明成 CCW_HAT_PARAMETER，积木上就是
                         * 一颗椭圆，拖一份放进身体里，读到的是这一轮的值。值由 forRange() 里
                         * `util.startBranch(1, true, {i})` 的第三个参数交出去。
                         */
                        opcode: 'forRange',
                        blockType: BlockType.LOOP,
                        text: t('forRange', '对 [i] 从 [FROM] 到 [TO]'),
                        arguments: {
                            i: {type: ArgumentType.CCW_HAT_PARAMETER},
                            FROM: {type: ArgumentType.NUMBER, defaultValue: 1},
                            TO: {type: ArgumentType.NUMBER, defaultValue: 10}
                        }
                    },
                    {
                        opcode: 'showPanel',
                        blockType: BlockType.COMMAND,
                        text: t('showPanel', '在舞台上显示面板 [TITLE] [TEXT]'),
                        arguments: {
                            TITLE: {type: ArgumentType.STRING, defaultValue: t('cardTitle', 'Gandi 3.0 扩展示例')},
                            TEXT: {type: ArgumentType.STRING, defaultValue: 'Hello!'}
                        }
                    },

                    /*
                     * ======================================================
                     * 一节：积木的种类
                     *
                     * `'---组名|fold'` 开一节、默认展开；`'|fold-closed'` 默认折起。
                     * 一节管到下一条同级标题、一条 `'---'`、或者分类结束为止。
                     * 后缀是编辑器剥掉的，别的宿主拿到的仍然是一条普通标题。
                     * ======================================================
                     */
                    `---${t('gKinds', '积木的种类')}|fold-closed`,
                    {
                        /*
                         * 没有参数的 REPORTER / BOOLEAN 在积木栏里自带一个勾选框，勾上就是舞台上
                         * 的监视器。不想要就写 `disableMonitor: true`（见「方向的角度」那块）。
                         */
                        opcode: 'getCount',
                        blockType: BlockType.REPORTER,
                        text: t('count', '计数')
                    },
                    {
                        opcode: 'changeCount',
                        blockType: BlockType.COMMAND,
                        text: t('changeCount', '计数加 [N]'),
                        arguments: {N: {type: ArgumentType.NUMBER, defaultValue: 1}},
                        // command 的模板是一段**语句**；`$$` 是扩展实例本身
                        compile: {js: '$$.count += $N'}
                    },
                    {
                        opcode: 'setCount',
                        blockType: BlockType.COMMAND,
                        text: t('setCount', '把计数设为 [N]'),
                        arguments: {N: {type: ArgumentType.NUMBER, defaultValue: 0}}
                    },
                    {
                        opcode: 'countAbove',
                        blockType: BlockType.BOOLEAN,
                        text: t('countAbove', '计数 > [N]？'),
                        arguments: {N: {type: ArgumentType.NUMBER, defaultValue: 5}}
                    },
                    {
                        /*
                         * HAT（不是 EVENT）：isEdgeActivated 默认就是 true，运行时每帧问一次
                         * countAbove 这个函数，由假变真的那一帧启动下面的脚本。
                         *
                         * 它也能写编译模板（一个表达式），每帧那一问就不用调函数了。
                         */
                        opcode: 'whenCountAbove',
                        blockType: BlockType.HAT,
                        func: 'countAbove',
                        text: t('whenCountAbove', '当计数 > [N]'),
                        arguments: {N: {type: ArgumentType.NUMBER, defaultValue: 5}},
                        compile: {js: '$$.count > $N'}
                    },
                    {
                        /*
                         * 单独一块换颜色和图标：积木上的 color1 / color2 / color3 / blockIconURI
                         * 盖过扩展那一份。拿来标出「危险」的操作正合适。
                         */
                        opcode: 'resetCount',
                        blockType: BlockType.COMMAND,
                        text: t('resetCount', '把计数清零'),
                        color1: '#C0392B',
                        color2: '#A93226',
                        color3: '#922B21',
                        blockIconURI: ICON_ALT
                    },
                    {
                        /* isTerminal：下面没有接口，什么都接不上 —— 就像原版的「停止全部」。 */
                        opcode: 'stopScript',
                        blockType: BlockType.COMMAND,
                        text: t('stopScript', '停止这段脚本'),
                        isTerminal: true
                    },
                    {
                        /*
                         * XML：直接往积木栏里塞一段 toolbox XML。拿来放一段**预先搭好的脚本**
                         * 最合适：这里是「对 i 从 1 到 3 { 说 i 0.5 秒 }」，拖出来就能点。
                         * 身体里那颗 i 是一块普通的（非影子）ccw_hat_parameter。
                         */
                        blockType: BlockType.XML,
                        xml: `<block type="${ID}_forRange">` +
                            '<value name="i"><shadow type="ccw_hat_parameter"><field name="VALUE">i</field></shadow></value>' +
                            '<value name="FROM"><shadow type="math_number"><field name="NUM">1</field></shadow></value>' +
                            '<value name="TO"><shadow type="math_number"><field name="NUM">3</field></shadow></value>' +
                            '<statement name="SUBSTACK"><block type="looks_sayforsecs">' +
                            '<value name="MESSAGE"><shadow type="text"><field name="TEXT">Hello!</field></shadow>' +
                            '<block type="ccw_hat_parameter"><field name="VALUE">i</field></block></value>' +
                            '<value name="SECS"><shadow type="math_number"><field name="NUM">0.5</field></shadow></value>' +
                            '</block></statement></block>'
                    },

                    /*
                     * ======================================================
                     * 一节：编译模式（compile 字段）
                     *
                     * 三档，每一档都可选；不写的积木照旧，解释器根本不看这个字段。
                     * 上面「加」「计数加」「当计数 >」也写了模板。
                     * ======================================================
                     */
                    `---${t('gCompile', '编译模式（compile 字段）')}|fold-closed`,
                    {
                        /*
                         * 第一档：只声明。函数照常被调用，但编译器知道它
                         *   sync   —— 不返回 Promise、不让出：含它的自制积木可以内联；
                         *   returns —— 返回值一定是数字：不用再转一次；
                         *   pure   —— 结果只由参数决定：参数全是常量时编译期直接算好。
                         * 承诺错了不会崩，按声明的类型强转，控制台警告一次。
                         */
                        opcode: 'hypot',
                        blockType: BlockType.REPORTER,
                        text: t('hypot', '√([A]² + [B]²)'),
                        arguments: {
                            A: {type: ArgumentType.NUMBER, defaultValue: 3},
                            B: {type: ArgumentType.NUMBER, defaultValue: 4}
                        },
                        compile: {sync: true, returns: 'number', pure: true}
                    },
                    {
                        // 第二档：字符串模板。reporter 的模板是一个**表达式**。
                        opcode: 'clamp',
                        blockType: BlockType.REPORTER,
                        text: t('clamp', '把 [X] 限制在 [MIN] 到 [MAX]'),
                        arguments: {
                            X: {type: ArgumentType.NUMBER, defaultValue: 150},
                            MIN: {type: ArgumentType.NUMBER, defaultValue: 0},
                            MAX: {type: ArgumentType.NUMBER, defaultValue: 100}
                        },
                        compile: {returns: 'number', pure: true, js: 'Math.min(Math.max($X, $MIN), $MAX)'}
                    },
                    {
                        /*
                         * 第二档的函数形式：收到的是参数**的 JS 源码**，返回一段源码。
                         * `c.constant('N')` 是编译期常量（不是常量时 undefined），能按它分支。
                         * 函数形式只有页面里加载的扩展能用（Gandi 3.0 的都是）。
                         */
                        opcode: 'head',
                        blockType: BlockType.REPORTER,
                        text: t('head', '[S] 的前 [N] 个字'),
                        arguments: {
                            S: {type: ArgumentType.STRING, defaultValue: 'Gandi 3.0'},
                            N: {type: ArgumentType.NUMBER, defaultValue: 5}
                        },
                        compile: {
                            returns: 'string',
                            pure: true,
                            js: ({S, N}, c) => {
                                const n = c.constant('N');
                                return typeof n === 'number' ?
                                    `${S}.slice(0, ${Math.max(0, Math.floor(n))})` :
                                    `${S}.slice(0, Math.max(0, Math.floor(${N})))`;
                            }
                        }
                    },
                    {
                        /*
                         * 第三档：循环。$SUBSTACK 是编译好的积木堆，$YIELD 是这条脚本该有的让出
                         * （普通脚本每轮让一次，「不刷新屏幕」里卡住了才让）。编出来的代码和原生
                         * 「重复执行」一样，fastRepeat() 只剩解释器在调。
                         */
                        opcode: 'fastRepeat',
                        blockType: BlockType.LOOP,
                        text: t('fastRepeat', '重复 [N] 次（编译成原生循环）'),
                        arguments: {N: {type: ArgumentType.NUMBER, defaultValue: 10}},
                        compile: {js: 'for (let i = Math.round($N); i > 0; i--) { $SUBSTACK $YIELD }'}
                    },
                    {
                        // 第三档：条件，两个口。第二个口是 $SUBSTACK2；text 写成数组就是每个口上面那一行。
                        opcode: 'chance',
                        blockType: BlockType.CONDITIONAL,
                        branchCount: 2,
                        text: [t('chance', '以 [P]% 的概率'), t('chanceElse', '否则')],
                        arguments: {P: {type: ArgumentType.NUMBER, defaultValue: 50}},
                        compile: {js: 'if (Math.random() * 100 < $P) { $SUBSTACK } else { $SUBSTACK2 }'}
                    },

                    /*
                     * ======================================================
                     * 一节：C 形积木
                     * ======================================================
                     */
                    `---${t('gC', 'C 形积木')}|fold-closed`,
                    {
                        /*
                         * LOOP：里面那段跑完会**回到这块积木**再问一次，所以循环的计数要存在
                         * `util.stackFrame` 上（每次进入这一层都是同一个 frame），不能存在
                         * 扩展实例上 —— 两条线程同时跑就串了。
                         */
                        opcode: 'repeatTimes',
                        blockType: BlockType.LOOP,
                        text: t('repeatTimes', '重复 [N] 次'),
                        arguments: {N: {type: ArgumentType.NUMBER, defaultValue: 3}}
                    },
                    {
                        /* CONDITIONAL：自己决定进不进那个口，进完就往下走。 */
                        opcode: 'ifGandi3',
                        blockType: BlockType.CONDITIONAL,
                        text: t('ifGandi3', '如果是 Gandi 3.0')
                    },
                    {
                        // 两个口：branchCount 2 → SUBSTACK 和 SUBSTACK2；text 数组的第二行写在两个口中间
                        opcode: 'ifElse',
                        blockType: BlockType.CONDITIONAL,
                        branchCount: 2,
                        text: [t('ifElse', '如果 [COND] 那么'), t('ifElse2', '否则')],
                        arguments: {COND: {type: ArgumentType.BOOLEAN}}
                    },
                    {
                        /*
                         * **能加口的 C 形积木**：可扩展段的一个槽里放一张口（`{branch: true}`），
                         * 点 ➕ 就多一整条「否则如果 ⟨ ⟩ 那么 { }」。
                         *
                         * 口的编号接在积木固定的那几张后面：这块积木 branchCount 是 2
                         * （「那么」一张、「否则」一张），所以第 i 条「否则如果」的口是第 2 + i 号，
                         * 进去照常 `util.startBranch(号)`。编译模式和解释器走的是同一套分支编号。
                         *
                         * 带口的段要是最后一段、那一行里它后面不能再有参数；text 写成数组时
                         * `[EXPAND]` 放在哪一行，那几条就长在哪张口后面。
                         */
                        opcode: 'ifChain',
                        blockType: BlockType.CONDITIONAL,
                        branchCount: 2,
                        text: [t('ifChain', '如果 [COND] 那么'), t('ifChainElse', '[EXPAND] 否则')],
                        arguments: {COND: {type: ArgumentType.BOOLEAN}},
                        expandable: {
                            slot: [
                                {text: t('elif', '否则如果')},
                                {name: 'C', type: ArgumentType.BOOLEAN},
                                {text: t('elifThen', '那么')},
                                {branch: true}
                            ],
                            min: 0,
                            max: 16,
                            start: 1,
                            addTooltip: t('addElif', '再加一条否则如果'),
                            removeTooltip: t('removeElif', '少一条否则如果')
                        }
                    },
                    // 一节**里面**的普通标题就是小节（第二层），它自己也能折
                    `---${t('gCParams', '能拖出来的参数')}`,
                    {
                        // 一块积木上可以有几颗椭圆，一次 startBranch 把几个值一起交出去
                        opcode: 'forEachItem',
                        blockType: BlockType.LOOP,
                        text: t('forEachItem', '对 [item] [index] 逐项 [LIST]'),
                        arguments: {
                            item: {type: ArgumentType.CCW_HAT_PARAMETER},
                            index: {type: ArgumentType.CCW_HAT_PARAMETER},
                            LIST: {type: ArgumentType.STRING, defaultValue: 'a,b,c'}
                        }
                    },
                    {
                        // CONDITIONAL 也能带：身体只跑一次，里面读到这块积木交的值
                        opcode: 'withValue',
                        blockType: BlockType.CONDITIONAL,
                        text: t('withValue', '令 [value] = [V]'),
                        arguments: {
                            value: {type: ArgumentType.CCW_HAT_PARAMETER},
                            V: {type: ArgumentType.STRING, defaultValue: 'x'}
                        }
                    },
                    {
                        /*
                         * **C 形 + 可扩展参数 + 拖出参数**，三样一起用。
                         *
                         * `[EXPAND]` 在积木自己那一行，分支排在它后面；点 ➕ 加出来的槽插在段里，
                         * 不会跑到口后面去。槽照常用 `expandedValues` 读，分支照常 `startBranch`。
                         */
                        opcode: 'eachOf',
                        blockType: BlockType.LOOP,
                        text: t('eachOf', '对 [item] 依次取 [EXPAND]'),
                        arguments: {
                            item: {type: ArgumentType.CCW_HAT_PARAMETER}
                        },
                        expandable: {
                            slot: [{name: 'X', type: ArgumentType.STRING, defaultValue: i => String(i)}],
                            between: '、',
                            min: 1,
                            max: 10,
                            start: 3
                        }
                    },
                    '---',

                    /*
                     * ======================================================
                     * 一节：可扩展参数
                     * ======================================================
                     */
                    `---${t('gExpand', '可扩展参数 ➕➖')}|fold-closed`,
                    {
                        /*
                         * 最简单的一种：一个槽只有一个输入。
                         * `[EXPAND]` 就是可重复段的位置，`between` 是槽与槽之间的字。
                         */
                        opcode: 'joinAll',
                        blockType: BlockType.REPORTER,
                        text: t('joinAll', '把 [EXPAND] 连起来'),
                        expandable: {
                            slot: [{
                                name: 'ITEM',
                                type: ArgumentType.STRING,
                                // 默认值可以按下标给：第 i 个槽拿到 i（下标从 1 起）
                                defaultValue: i => (i === 1 ? 'Gandi' : ' 3.0')
                            }],
                            between: t('joinAnd', '和'),
                            min: 1,
                            max: 10,
                            start: 2
                        }
                    },
                    {
                        /*
                         * 一个槽由**多个**输入组成：键值对是最典型的。
                         * `prefixText` 让前缀随槽数变（它的下标是槽数，从 0 起）。
                         */
                        opcode: 'remember',
                        blockType: BlockType.COMMAND,
                        text: t('remember', '记住[EXPAND]'),
                        expandable: {
                            slot: [
                                {name: 'KEY', type: ArgumentType.STRING,
                                    defaultValue: i => (i === 1 ? t('level', '关卡') : `${t('param', '参数')}${i}`)},
                                {text: '='},
                                {name: 'VALUE', type: ArgumentType.STRING, defaultValue: i => String(i)}
                            ],
                            between: '，',
                            prefixText: n => (n === 0 ? t('rememberNothing', '（什么都不记）') : '：'),
                            min: 0,
                            max: 12,
                            start: 1,
                            addTooltip: t('addOne', '再记一条'),
                            removeTooltip: t('removeOne', '少记一条')
                        }
                    },
                    {
                        opcode: 'recall',
                        blockType: BlockType.REPORTER,
                        text: t('recall', '想起 [KEY]'),
                        arguments: {KEY: {type: ArgumentType.STRING, defaultValue: t('level', '关卡')}}
                    },
                    {
                        // 可扩展段可以夹在积木**中间**：前后都能有固定文字和固定参数
                        opcode: 'wrap',
                        blockType: BlockType.REPORTER,
                        text: t('wrap', '用 [LEFT] 和 [RIGHT] 括住 [EXPAND]'),
                        arguments: {
                            LEFT: {type: ArgumentType.STRING, defaultValue: '('},
                            RIGHT: {type: ArgumentType.STRING, defaultValue: ')'}
                        },
                        expandable: {
                            slot: [{name: 'PART', type: ArgumentType.STRING, defaultValue: 'x'}],
                            between: '、',
                            min: 1,
                            max: 8,
                            start: 2
                        }
                    },
                    {
                        /*
                         * 一块积木上**好几段**：`[EXPAND]` 写几次就写几段声明，每段自己一对 ➕➖。
                         * 两段起就把名字写上（`[EXPAND:ARGS]` 对 `id: 'ARGS'`），改文案时两段才
                         * 不会悄悄换位；`label` 是右键菜单上这一段的叫法。
                         */
                        opcode: 'callWith',
                        blockType: BlockType.REPORTER,
                        text: t('callWith', '调用 [NAME]，参数 [EXPAND:ARGS]，标签 [EXPAND:TAGS]'),
                        arguments: {NAME: {type: ArgumentType.STRING, defaultValue: 'f'}},
                        expandable: [
                            {
                                id: 'ARGS',
                                label: t('segArgs', '参数'),
                                slot: [{name: 'ARG', type: ArgumentType.STRING, defaultValue: i => `a${i}`}],
                                between: '，',
                                min: 0,
                                max: 8,
                                start: 2
                            },
                            {
                                id: 'TAGS',
                                label: t('segTags', '标签'),
                                slot: [{name: 'TAG', type: ArgumentType.STRING, defaultValue: i => `t${i}`}],
                                between: '、',
                                min: 1,
                                max: 8,
                                start: 1
                            }
                        ]
                    },
                    `---${t('gTypes', '逐槽选类型')}`,
                    {
                        /*
                         * `types` 一写，点 ➕ 先问「加一个什么」，每个槽右键也能换成文本 / 数字 /
                         * 布尔，形状跟着变。选的类型跟着作品存盘，不是声明的一部分。
                         */
                        opcode: 'pack',
                        blockType: BlockType.REPORTER,
                        text: t('pack', '打包 [EXPAND]'),
                        expandable: {
                            slot: [{name: 'VAL', type: ArgumentType.STRING, defaultValue: 'a'}],
                            between: '，',
                            types: ['string', 'number', 'boolean'],
                            min: 1,
                            max: 8,
                            start: 2
                        }
                    },
                    `---${t('gHatParams', '带参数的 hat')}`,
                    {
                        /*
                         * 参数个数由**用户**定的 hat：可扩展段里的槽是 CCW_HAT_PARAMETER，
                         * `rename: true` 让用户右键给椭圆改名（和自制积木「添加输入项」同一个手势）。
                         * start: 0 —— 一开始是干净的「当示例事件发生」，要哪几个参数自己加。
                         */
                        opcode: 'whenDemoEvent',
                        blockType: BlockType.EVENT,
                        isEdgeActivated: false,
                        shouldRestartExistingThreads: true,
                        text: t('whenEvent', '当示例事件发生[EXPAND]'),
                        expandable: {
                            slot: [{
                                name: 'PARAM',
                                type: ArgumentType.CCW_HAT_PARAMETER,
                                defaultValue: i => (i === 1 ? t('level', '关卡') : `${t('param', '参数')}${i}`)
                            }],
                            between: ' ',
                            prefixText: n => (n === 0 ? '' : t('withParams', '，参数')),
                            min: 0,
                            max: 8,
                            start: 0,
                            rename: true
                        }
                    },
                    {
                        opcode: 'fireDemoEvent',
                        blockType: BlockType.COMMAND,
                        text: t('fireEvent', '发出示例事件[EXPAND]'),
                        expandable: {
                            slot: [
                                {name: 'KEY', type: ArgumentType.STRING,
                                    defaultValue: i => (i === 1 ? t('level', '关卡') : `${t('param', '参数')}${i}`)},
                                {text: '='},
                                {name: 'VALUE', type: ArgumentType.STRING, defaultValue: i => String(i)}
                            ],
                            between: '，',
                            prefixText: n => (n === 0 ? '' : t('withParams', '，参数')),
                            min: 0,
                            max: 8,
                            start: 1
                        }
                    },
                    '---',

                    /*
                     * ======================================================
                     * 一节：舞台覆盖层（Scratch.gandi.stage）
                     * ======================================================
                     */
                    `---${t('gStage', '舞台覆盖层')}|fold-closed`,
                    {
                        opcode: 'showCard',
                        blockType: BlockType.COMMAND,
                        text: t('showCard', '在舞台上放一张卡片 [TEXT]，位置 x [X] y [Y]'),
                        arguments: {
                            TEXT: {type: ArgumentType.STRING, defaultValue: 'Hi'},
                            X: {type: ArgumentType.NUMBER, defaultValue: 0},
                            Y: {type: ArgumentType.NUMBER, defaultValue: 0}
                        }
                    },
                    {
                        opcode: 'showPage',
                        blockType: BlockType.COMMAND,
                        text: t('showPage', '在舞台上显示网页 [URL]'),
                        arguments: {URL: {type: ArgumentType.STRING, defaultValue: 'https://example.com'}}
                    },
                    {
                        opcode: 'clearStage',
                        blockType: BlockType.COMMAND,
                        text: t('clearStage', '收起舞台覆盖层')
                    },
                    {
                        opcode: 'overlayShown',
                        blockType: BlockType.BOOLEAN,
                        text: t('overlayShown', '覆盖层显示着吗？')
                    },
                    {
                        opcode: 'stageSize',
                        blockType: BlockType.REPORTER,
                        text: t('stageSize', '舞台在屏幕上的尺寸')
                    },
                    {
                        opcode: 'stageMounted',
                        blockType: BlockType.BOOLEAN,
                        text: t('stageMounted', '舞台面板开着吗？')
                    },
                    '---',

                    /*
                     * ======================================================
                     * 一节：数据面板（Scratch.gandi.data）
                     * ======================================================
                     */
                    `---${t('gData', '数据面板')}|fold-closed`,
                    {
                        opcode: 'makePoint',
                        blockType: BlockType.REPORTER,
                        text: t('makePoint', '示例点 x [X] y [Y]'),
                        arguments: {
                            X: {type: ArgumentType.NUMBER, defaultValue: 3},
                            Y: {type: ArgumentType.NUMBER, defaultValue: 4}
                        }
                    },
                    {
                        opcode: 'hasDataPanel',
                        blockType: BlockType.BOOLEAN,
                        text: t('hasDataPanel', '编辑器有数据面板吗？')
                    },
                    '---',

                    /*
                     * ======================================================
                     * 一节：参数类型与菜单
                     * ======================================================
                     */
                    `---${t('gArgs', '参数类型与菜单')}|fold-closed`,
                    {
                        opcode: 'showColor',
                        blockType: BlockType.REPORTER,
                        text: t('showColor', '颜色 [COLOR]'),
                        arguments: {COLOR: {type: ArgumentType.COLOR, defaultValue: '#E8663D'}}
                    },
                    {
                        // Scratch.Color：hex / rgb / hsv 互转和混色，和原版颜色积木是同一套
                        opcode: 'mixColor',
                        blockType: BlockType.REPORTER,
                        text: t('mixColor', '把 [A] 和 [B] 混合'),
                        arguments: {
                            A: {type: ArgumentType.COLOR, defaultValue: '#ff0000'},
                            B: {type: ArgumentType.COLOR, defaultValue: '#0000ff'}
                        }
                    },
                    {
                        opcode: 'showAngle',
                        blockType: BlockType.REPORTER,
                        text: t('showAngle', '角度 [ANGLE]'),
                        arguments: {ANGLE: {type: ArgumentType.ANGLE, defaultValue: 45}}
                    },
                    {
                        opcode: 'showNote',
                        blockType: BlockType.REPORTER,
                        text: t('showNote', '音符 [NOTE]'),
                        arguments: {NOTE: {type: ArgumentType.NOTE, defaultValue: 60}}
                    },
                    {
                        opcode: 'showMatrix',
                        blockType: BlockType.REPORTER,
                        text: t('showMatrix', '点阵 [MATRIX]'),
                        arguments: {MATRIX: {type: ArgumentType.MATRIX, defaultValue: '0101010101100010101000100'}}
                    },
                    {
                        // 这两种参数自动列出当前角色的造型 / 声音
                        opcode: 'showAsset',
                        blockType: BlockType.REPORTER,
                        text: t('showAsset', '造型 [COSTUME] 和声音 [SOUND] 的名字'),
                        arguments: {
                            COSTUME: {type: ArgumentType.COSTUME},
                            SOUND: {type: ArgumentType.SOUND}
                        }
                    },
                    {
                        // 内联图片：不是输入，是画在积木文字里的一张图。写 `dataURI`，不写 `defaultValue`。
                        opcode: 'withIcon',
                        blockType: BlockType.COMMAND,
                        text: t('withIcon', '带一张内联图片 [ICON] 的积木'),
                        arguments: {ICON: {type: ArgumentType.IMAGE, dataURI: ICON}}
                    },
                    {
                        // 菜单**不** acceptReporters：画出来是积木上的下拉字段，塞不进 reporter
                        opcode: 'setMode',
                        blockType: BlockType.COMMAND,
                        text: t('setMode', '把模式设成 [MODE]'),
                        arguments: {MODE: {type: ArgumentType.STRING, menu: 'modes', defaultValue: 'loud'}}
                    },
                    {
                        opcode: 'getMode',
                        blockType: BlockType.REPORTER,
                        text: t('mode', '模式')
                    },
                    {
                        // acceptReporters 的静态菜单：圆角槽，既能下拉选，也能塞一块 reporter
                        opcode: 'dirAngle',
                        blockType: BlockType.REPORTER,
                        text: t('dirAngle', '[DIR] 的角度'),
                        disableMonitor: true,
                        arguments: {DIR: {type: ArgumentType.STRING, menu: 'dirs', defaultValue: 'right'}}
                    },
                    {
                        // 动态菜单：items 写方法名，每次打开都问一次
                        opcode: 'spriteX',
                        blockType: BlockType.REPORTER,
                        text: t('spriteX', '[SPRITE] 的 x 坐标'),
                        arguments: {SPRITE: {type: ArgumentType.STRING, menu: 'sprites'}}
                    },
                    {
                        /*
                         * allowDropAnywhere：reporter 本来放不进六边形的布尔槽，写了它就哪儿都能放。
                         * 给「返回什么类型要看参数」的积木用。
                         */
                        opcode: 'anyValue',
                        blockType: BlockType.REPORTER,
                        text: t('anyValue', '原样返回 [V]'),
                        allowDropAnywhere: true,
                        arguments: {V: {type: ArgumentType.STRING, defaultValue: 'true'}}
                    },
                    '---',

                    /*
                     * ======================================================
                     * 一节：运行时与存档
                     * ======================================================
                     */
                    `---${t('gRuntime', '运行时与存档')}|fold-closed`,
                    {
                        /*
                         * 帧间隔（秒）：作品跑多少帧都一样的速度，就拿「每秒多少」乘它。
                         * 规则见 docs/features/delta-time.md。
                         */
                        opcode: 'deltaTime',
                        blockType: BlockType.REPORTER,
                        text: t('deltaTime', '帧间隔（秒）')
                    },
                    {
                        opcode: 'framerate',
                        blockType: BlockType.REPORTER,
                        text: t('framerate', '实际帧率')
                    },
                    {
                        // 构造函数里用 Scratch.Patcher 挂在 runtime._step 后面数出来的
                        opcode: 'frames',
                        blockType: BlockType.REPORTER,
                        text: t('frames', '装上以来跑了几帧')
                    },
                    {
                        /*
                         * 返回 Promise 的积木：线程停在这里等它，编译和解释两条路都一样。
                         * 能同步算完的积木别这么写 —— 至少要多等一帧。
                         */
                        opcode: 'later',
                        blockType: BlockType.REPORTER,
                        text: t('later', '过一会儿返回 [V]'),
                        arguments: {V: {type: ArgumentType.STRING, defaultValue: 'OK'}}
                    },
                    {
                        /*
                         * extensionStorage：跟着作品存进 .sb3 的数据。`runtime.extensionStorage[扩展id]`
                         * 是作品一份，`target.extensionStorage[扩展id]` 是每个角色一份。
                         * 键必须是扩展 id，作品里没用到这个扩展的积木时存档会把它丢掉。
                         */
                        opcode: 'saveProject',
                        blockType: BlockType.COMMAND,
                        text: t('saveProject', '把 [V] 存进作品'),
                        arguments: {V: {type: ArgumentType.STRING, defaultValue: '42'}}
                    },
                    {
                        opcode: 'projectValue',
                        blockType: BlockType.REPORTER,
                        text: t('projectValue', '作品里存的值')
                    },
                    {
                        // filter：只在选中角色时出现在积木栏里（舞台上看不见这两块）
                        opcode: 'saveSprite',
                        blockType: BlockType.COMMAND,
                        text: t('saveSprite', '把 [V] 存在这个角色上'),
                        filter: [TargetType.SPRITE],
                        arguments: {V: {type: ArgumentType.STRING, defaultValue: 'hero'}}
                    },
                    {
                        opcode: 'spriteValue',
                        blockType: BlockType.REPORTER,
                        text: t('spriteValue', '这个角色上存的值'),
                        filter: [TargetType.SPRITE]
                    },
                    {
                        opcode: 'language',
                        blockType: BlockType.REPORTER,
                        text: t('language', '界面语言')
                    },
                    '---',

                    /*
                     * ======================================================
                     * 一节：编辑器接口（window.__gandi3Engine）
                     *
                     * 文件最底下那一段把「编辑器那一半」交给宿主：顶栏抽屉「扩展」一组里的
                     * 一块面板，和调试面板「引擎」页里的一张卡。积木只负责把面板打开。
                     * ======================================================
                     */
                    `---${t('gEditor', '编辑器接口')}|fold-closed`,
                    {
                        func: 'OPEN_PANEL',
                        blockType: BlockType.BUTTON,
                        text: t('openPanel', '打开示例面板')
                    },
                    {
                        opcode: 'hasEditor',
                        blockType: BlockType.BOOLEAN,
                        text: t('hasEditor', '编辑器接口在吗？')
                    },
                    '---',

                    /*
                     * hideFromPalette：积木栏里不出现，**老作品里照常在、照常跑**。
                     *
                     * 换了更好的写法时用它：opcode 一个字都别动，老积木留着，新积木露出来。
                     * 直接删 opcode 会让老作品打开时变成一块灰色的占位块。
                     *
                     * 下面这两对都是被取代的：「连起来」有了可扩展的版本；「依次交给下面这段 /
                     * 当前这一项」把当前项存在扩展实例上，两条线程同时跑就串 —— 现在用
                     * 「对 [item] 依次取」的拖出参数。
                     */
                    {
                        opcode: 'joinTwo',
                        blockType: BlockType.REPORTER,
                        hideFromPalette: true,
                        text: '把 [A] 和 [B] 连起来',
                        arguments: {
                            A: {type: ArgumentType.STRING, defaultValue: 'a'},
                            B: {type: ArgumentType.STRING, defaultValue: 'b'}
                        }
                    },
                    {
                        opcode: 'forEach',
                        blockType: BlockType.LOOP,
                        hideFromPalette: true,
                        text: '依次把 [EXPAND] 交给下面这段',
                        expandable: {
                            slot: [{name: 'ITEM', type: ArgumentType.STRING, defaultValue: i => String(i)}],
                            between: '、',
                            min: 1,
                            max: 10,
                            start: 2
                        }
                    },
                    {
                        opcode: 'currentItem',
                        blockType: BlockType.REPORTER,
                        hideFromPalette: true,
                        text: '当前这一项'
                    }
                ],

                menus: {
                    // 静态菜单，不 acceptReporters：积木上是个下拉字段
                    modes: {
                        acceptReporters: false,
                        items: [
                            {text: t('normal', '普通'), value: 'normal'},
                            {text: t('quiet', '安静'), value: 'quiet'},
                            {text: t('loud', '吵闹'), value: 'loud'}
                        ]
                    },
                    /*
                     * acceptReporters: true —— 这个槽也能塞进一块 reporter。那时传进来的是
                     * 用户拖进去的值，**不一定在菜单里**，实现里要能应付。
                     * 显示的字可以翻译，value 留英文给积木和存档用。
                     */
                    dirs: {
                        acceptReporters: true,
                        items: [
                            {text: t('up', '上'), value: 'up'},
                            {text: t('right', '右'), value: 'right'},
                            {text: t('down', '下'), value: 'down'},
                            {text: t('left', '左'), value: 'left'}
                        ]
                    },
                    // 动态菜单：items 写方法名
                    sprites: {
                        acceptReporters: true,
                        items: 'getSpriteMenu'
                    }
                }
            };
        }

        // =================================================================
        // 菜单
        // =================================================================
        getSpriteMenu () {
            const names = runtime.targets
                .filter(target => target.isOriginal && !target.isStage)
                .map(target => target.getName());
            // 一个都没有时也要给一项，空菜单在编辑器里是打不开的
            return names.length ? names : [t('noSprites', '（没有角色）')];
        }

        // =================================================================
        // 最上面几块
        // =================================================================
        startDemo (args, util) {
            this.starts++;
            /*
             * 键对上 hat 上那颗椭圆的名字（`n`），拖出来的椭圆就读到值。
             * 多场景作品里默认只触发**发起这块积木的线程所在场景**的 hat，扩展不用管场景。
             */
            util.startHatsWithParams(`${ID}_whenDemoStarts`, {parameters: {n: this.starts}});
        }

        add (args) {
            // Cast 是平台给的，别自己写 Number()：Scratch 的类型转换有它自己的规矩
            return Cast.toNumber(args.A) + Cast.toNumber(args.B);
        }

        isGandi3 () {
            // 别家编辑器里 Scratch.gandi 是 undefined，所以每次访问都带上保护
            return Boolean(Scratch.gandi && Scratch.gandi.isGandi3);
        }

        forRange (args, util) {
            const frame = util.stackFrame; // 这一次执行这块积木的状态，每一轮都是同一个
            if (typeof frame.i === 'undefined') {
                frame.i = Cast.toNumber(args.FROM);
                frame.to = Cast.toNumber(args.TO);
            } else {
                frame.i++;
            }
            if (frame.i > frame.to) {
                return; // 不开分支，循环结束
            }
            // 第三个参数：这一轮交给身体的值，键是参数名
            util.startBranch(1, true, {i: frame.i});
        }

        showPanel (args) {
            const layer = this._ensureLayer();
            if (!layer) {
                return;
            }
            layer.replaceChildren();
            const panel = document.createElement('div');
            Object.assign(panel.style, {
                position: 'absolute', left: '24px', top: '24px', width: '300px',
                padding: '14px 16px', borderRadius: '12px', fontSize: '14px', lineHeight: '1.6',
                color: '#fff', background: 'rgba(20, 22, 30, .88)', boxShadow: '0 6px 24px rgba(0,0,0,.3)'
            });
            const title = document.createElement('b');
            title.textContent = Cast.toString(args.TITLE);
            const body = document.createElement('div');
            body.textContent = Cast.toString(args.TEXT);
            body.style.margin = '8px 0 12px';
            const close = document.createElement('button');
            close.textContent = t('close', '关闭');
            Object.assign(close.style, {
                border: '0', borderRadius: '6px', padding: '4px 12px', cursor: 'pointer',
                background: '#E8663D', color: '#fff', font: 'inherit'
            });
            // interactive: true 的层才收得到这一下
            close.addEventListener('click', () => this.clearStage());
            panel.append(title, body, close);
            layer.appendChild(panel);
        }

        /** 积木栏那个按钮按下时叫的就是这个方法（名字对上 `func`）。 */
        SHOW_README () {
            if (!this._ensureLayer()) {
                // eslint-disable-next-line no-alert
                window.alert(t('notGandi', '这块要 Gandi 3.0 才有：Scratch.gandi.stage.addOverlay()'));
                return;
            }
            this.showPanel({
                TITLE: t('cardTitle', 'Gandi 3.0 扩展示例'),
                TEXT: t('cardBody', '这张卡片是一层舞台覆盖层：它盖在画布上，但盖不住变量监视器。' +
                    '积木栏里每一条标题都能点着折起来。')
            });
        }

        // =================================================================
        // 积木的种类
        // =================================================================
        getCount () {
            return this.count;
        }

        changeCount (args) {
            this.count += Cast.toNumber(args.N);
        }

        setCount (args) {
            this.count = Cast.toNumber(args.N);
        }

        countAbove (args) {
            // HAT「当计数 >」也是它：func 写成这个方法名，两块积木共用一份实现
            return this.count > Cast.toNumber(args.N);
        }

        resetCount () {
            this.count = 0;
        }

        stopScript (args, util) {
            util.stopThisScript();
        }

        // =================================================================
        // 编译模式
        // =================================================================
        hypot (args) {
            return Math.hypot(Cast.toNumber(args.A), Cast.toNumber(args.B));
        }

        clamp (args) {
            return Math.min(Math.max(Cast.toNumber(args.X), Cast.toNumber(args.MIN)), Cast.toNumber(args.MAX));
        }

        head (args) {
            return Cast.toString(args.S).slice(0, Math.max(0, Math.floor(Cast.toNumber(args.N))));
        }

        // 编译模式下这两个不会被调用，解释器和别的编辑器还是调它们 —— 行为要和模板一致
        fastRepeat (args, util) {
            this.repeatTimes(args, util);
        }

        chance (args, util) {
            util.startBranch(Math.random() * 100 < Cast.toNumber(args.P) ? 1 : 2, false);
        }

        // =================================================================
        // C 形积木
        // =================================================================
        repeatTimes (args, util) {
            if (typeof util.stackFrame.left === 'undefined') {
                util.stackFrame.left = Math.round(Cast.toNumber(args.N));
            }
            if (util.stackFrame.left > 0) {
                util.stackFrame.left--;
                // 第二个参数 true：这一段跑完回到本块积木，再问一次
                util.startBranch(1, true);
            }
        }

        ifGandi3 (args, util) {
            if (this.isGandi3()) {
                // false：跑完就往下走，不回来
                util.startBranch(1, false);
            }
        }

        ifElse (args, util) {
            util.startBranch(Cast.toBoolean(args.COND) ? 1 : 2, false);
        }

        ifChain (args, util) {
            if (Cast.toBoolean(args.COND)) {
                util.startBranch(1, false);
                return;
            }
            /*
             * 按 `slot.index` 找口，别按数组下标：空着的布尔槽不进 args，后面的槽会顶上来，
             * 下标就错位了。index 是第几条「否则如果」，口是 branchCount + index。
             */
            for (const slot of Scratch.expandedSlots(args, ['C'])) {
                if (Cast.toBoolean(slot.C)) {
                    util.startBranch(2 + slot.index, false);
                    return;
                }
            }
            util.startBranch(2, false);
        }

        forEachItem (args, util) {
            const frame = util.stackFrame;
            if (typeof frame.items === 'undefined') {
                frame.items = Cast.toString(args.LIST).split(',');
                frame.n = 0;
            }
            if (frame.n >= frame.items.length) {
                return;
            }
            frame.n++;
            util.startBranch(1, true, {item: frame.items[frame.n - 1], index: frame.n});
        }

        withValue (args, util) {
            util.startBranch(1, false, {value: args.V}); // 不是循环：身体跑一次
        }

        eachOf (args, util) {
            const frame = util.stackFrame;
            if (typeof frame.items === 'undefined') {
                // 单输入的槽用 expandedValues(args, 槽名)，一列值
                frame.items = Scratch.expandedValues(args, 'X');
                frame.n = 0;
            }
            if (frame.n >= frame.items.length) {
                return;
            }
            util.startBranch(1, true, {item: frame.items[frame.n++]});
        }

        // =================================================================
        // 可扩展参数
        // =================================================================
        /*
         * 怎么把槽读回来：`Scratch.expandedSlots(args)` 返回一个数组，一个槽一项，键名就是
         * 声明里写的 `name`；只要一列值时用 `Scratch.expandedValues(args, 名字)`。
         *
         * **别读 `args.mutation`。** 解释器无条件把 mutation 塞进 args，编译器不塞 ——
         * 开了编译器的作品里它是 undefined，那是一个「解释器对、编译器少算一组、还不报错」
         * 的分叉。`expandedSlots` 只认键名，两条路径完全一致。
         */
        joinAll (args) {
            return Scratch.expandedValues(args, 'ITEM').join('');
        }

        remember (args) {
            for (const slot of Scratch.expandedSlots(args)) {
                this.memory.set(Cast.toString(slot.KEY), slot.VALUE);
            }
        }

        recall (args) {
            const value = this.memory.get(Cast.toString(args.KEY));
            return typeof value === 'undefined' ? '' : value;
        }

        wrap (args) {
            return `${args.LEFT}${Scratch.expandedValues(args, 'PART').join('')}${args.RIGHT}`;
        }

        callWith (args) {
            // 好几段时名字那个参数不是可选的：不传的话两段的第 1 格都是序号 1，会被并进同一组
            const list = Scratch.expandedValues(args, 'ARG').join(', ');
            const tags = Scratch.expandedValues(args, 'TAG').join('#');
            return `${args.NAME}(${list}) #${tags}`;
        }

        pack (args) {
            // 选成布尔的槽传进来就是布尔值，选成数字的是数字
            return JSON.stringify(Scratch.expandedValues(args, 'VAL'));
        }

        fireDemoEvent (args, util) {
            const parameters = {};
            for (const slot of Scratch.expandedSlots(args)) {
                parameters[Cast.toString(slot.KEY)] = slot.VALUE;
            }
            util.startHatsWithParams(`${ID}_whenDemoEvent`, {parameters});
        }

        // =================================================================
        // 舞台覆盖层
        // =================================================================
        /**
         * 要一层，要不到就返回 null。
         *
         * 每次都问一遍 `Scratch.gandi?.stage`：舞台面板可以被关掉、可以换布局、可以进出
         * 全屏，接口本身会处理这些，但**这个扩展不能假定它一定拿得到**。
         * @returns {?HTMLElement} 覆盖层
         */
        _ensureLayer () {
            const stage = Scratch.gandi && Scratch.gandi.stage;
            if (!stage || typeof stage.addOverlay !== 'function') {
                return null;
            }
            if (!this.layer) {
                this.layer = stage.addOverlay({
                    // 内部坐标系固定成舞台原生尺寸，按舞台坐标摆就行，缩放交给编辑器
                    scale: true,
                    // 要能点（面板上的「关闭」），默认是穿透的
                    interactive: true,
                    // 写进 data-overlay，方便排查「这层是谁加的」
                    name: ID
                });
                if (this.layer) {
                    this.layer.style.fontFamily = 'sans-serif';
                }
            }
            return this.layer;
        }

        showCard (args) {
            const layer = this._ensureLayer();
            if (!layer) {
                return;
            }
            const card = document.createElement('div');
            card.textContent = Cast.toString(args.TEXT);
            const {left, top} = stageToLayer(Cast.toNumber(args.X), Cast.toNumber(args.Y), layer);
            Object.assign(card.style, {
                position: 'absolute', left: `${left}px`, top: `${top}px`,
                padding: '6px 10px', borderRadius: '8px', fontSize: '14px',
                color: '#fff', background: 'rgba(232, 102, 61, .92)',
                transform: 'translate(-50%, -50%)', whiteSpace: 'nowrap'
            });
            layer.appendChild(card);
        }

        showPage (args) {
            const layer = this._ensureLayer();
            if (!layer) {
                return;
            }
            layer.replaceChildren();
            const frame = document.createElement('iframe');
            frame.src = Cast.toString(args.URL);
            Object.assign(frame.style, {
                position: 'absolute', left: '40px', top: '30px', width: 'calc(100% - 80px)',
                height: 'calc(100% - 60px)', border: '0', borderRadius: '6px', background: '#fff'
            });
            layer.appendChild(frame);
        }

        clearStage () {
            const stage = Scratch.gandi && Scratch.gandi.stage;
            if (this.layer && stage) {
                stage.removeOverlay(this.layer);
            }
            this.layer = null;
        }

        overlayShown () {
            return Boolean(this.layer && this.layer.childElementCount > 0);
        }

        stageSize () {
            // getCanvas() 拿来量尺寸、读像素可以，别改它的样式、别把它搬走
            const canvas = Scratch.gandi && Scratch.gandi.stage.getCanvas();
            if (!canvas) {
                return '';
            }
            const box = canvas.getBoundingClientRect();
            return `${Math.round(box.width)}×${Math.round(box.height)}`;
        }

        /** 返回一个对象，不是数字或文本：存进变量后数据面板按 describeValue 显示它。 */
        makePoint (args) {
            return new ShowcasePoint(Cast.toNumber(args.X), Cast.toNumber(args.Y));
        }

        hasDataPanel () {
            return Boolean(Scratch.gandi && Scratch.gandi.data && typeof Scratch.gandi.data.registerProvider === 'function');
        }

        stageMounted () {
            // getContainer() 是画布和监视器共处的盒子；舞台面板没挂载时是 null
            return Boolean(Scratch.gandi && Scratch.gandi.stage.getContainer());
        }

        // =================================================================
        // 参数类型与菜单
        // =================================================================
        showColor (args) {
            return Cast.toString(args.COLOR);
        }

        mixColor (args) {
            const mixed = Color.mixRgb(Cast.toRgbColorObject(args.A), Cast.toRgbColorObject(args.B), 0.5);
            // mixRgb 给的是小数，rgbToHex 不取整
            return Color.rgbToHex({r: Math.round(mixed.r), g: Math.round(mixed.g), b: Math.round(mixed.b)});
        }

        showAngle (args) {
            return Cast.toNumber(args.ANGLE);
        }

        showNote (args) {
            return Cast.toNumber(args.NOTE);
        }

        showMatrix (args) {
            return Cast.toString(args.MATRIX);
        }

        showAsset (args) {
            return `${args.COSTUME} / ${args.SOUND}`;
        }

        withIcon () {
            // 内联图片没有值，这块积木就是个摆设
        }

        setMode (args) {
            this.mode = Cast.toString(args.MODE);
        }

        getMode () {
            return this.mode;
        }

        dirAngle (args) {
            const angles = {up: 0, right: 90, down: 180, left: -90};
            const dir = Cast.toString(args.DIR);
            // 塞进来的 reporter 值不在菜单里：数字就当角度用，别的返回空
            if (Object.prototype.hasOwnProperty.call(angles, dir)) {
                return angles[dir];
            }
            return isNaN(Number(dir)) || dir === '' ? '' : Number(dir);
        }

        spriteX (args) {
            // 菜单里可能塞着一块 reporter，传进来的名字不一定有这个角色 —— 找不到就返回空，别抛异常
            const target = runtime.getSpriteTargetByName(Cast.toString(args.SPRITE));
            return target ? target.x : '';
        }

        anyValue (args) {
            return args.V;
        }

        // =================================================================
        // 运行时与存档
        // =================================================================
        deltaTime () {
            return runtime.deltaTime;
        }

        framerate () {
            return Math.round(runtime.measuredFramerate || 0);
        }

        frames () {
            return this.frameCount;
        }

        later (args) {
            return new Promise(resolve => setTimeout(() => resolve(args.V), 100));
        }

        saveProject (args) {
            runtime.extensionStorage[ID] = {value: Cast.toString(args.V)};
        }

        projectValue () {
            const saved = runtime.extensionStorage[ID];
            return saved ? saved.value : '';
        }

        saveSprite (args, util) {
            util.target.extensionStorage[ID] = {value: Cast.toString(args.V)};
        }

        spriteValue (args, util) {
            const saved = util.target.extensionStorage[ID];
            return saved ? saved.value : '';
        }

        language () {
            return translate.language;
        }

        // =================================================================
        // 编辑器接口
        // =================================================================
        OPEN_PANEL () {
            if (this.editor) {
                // 第二个参数 true：开成浮窗，不挤占现有布局
                this.editor.openPanel('panel', true);
            }
        }

        hasEditor () {
            return Boolean(this.editor);
        }

        // =================================================================
        // 被取代的老积木：留着，不显示
        // =================================================================
        joinTwo (args) {
            return `${args.A}${args.B}`;
        }

        forEach (args, util) {
            if (!util.stackFrame.queue) {
                util.stackFrame.queue = Scratch.expandedValues(args, 'ITEM');
            }
            if (util.stackFrame.queue.length > 0) {
                this.current = util.stackFrame.queue.shift();
                util.startBranch(1, true);
            }
        }

        currentItem () {
            return typeof this.current === 'undefined' ? '' : this.current;
        }
    }

    const extension = new GandiShowcase();
    Scratch.extensions.register(extension);

    // =====================================================================
    // 编辑器那一半：window.__gandi3Engine（docs/features/engine-api.md）
    // =====================================================================
    /*
     * 积木归 VM，编辑器里长出来的东西归这一半。宿主准备好了就装，还没准备好先排队；
     * 不是 Gandi 3.0（没有这个全局）就整个跳过，积木照常工作。
     *
     * setup 里注册的东西由宿主记账，同一个 id 再装一次会先把上一次的撤掉。
     */
    const editorHalf = {
        id: ID,
        name: t('name', '示例：Gandi 3.0 能力一览'),
        setup (ctx) {
            extension.editor = ctx;

            // 顶栏抽屉「扩展」一组里的一块面板。render 返回的函数在面板关掉时被调用。
            ctx.registerPanelWith('panel', t('panelTitle', '示例面板'), host => {
                const box = document.createElement('div');
                box.style.cssText = 'padding:16px;font-size:14px;line-height:1.8';
                host.appendChild(box);
                const paint = () => {
                    box.textContent = `${t('panelBody', '计数')}: ${extension.count}`;
                };
                paint();
                const timer = setInterval(paint, 200);
                return () => {
                    clearInterval(timer);
                    box.remove();
                };
            }, {icon: '示', hint: t('panelHint', '示例扩展自己的面板'), bar: true});

            // 调试面板「引擎」页里的一张卡：这一帧花了多少时间和一句状态
            ctx.registerDebugRow({
                id: 'showcase',
                label: t('debugLabel', '示例扩展'),
                tint: '#E8663D',
                sample: () => ({ms: 0, note: `${t('panelBody', '计数')} ${extension.count}`})
            });

            return () => {
                extension.editor = null;
            };
        }
    };
    if (window.__gandi3Engine) {
        window.__gandi3Engine.install(editorHalf);
    } else {
        (window.__gandi3EngineQueue = window.__gandi3EngineQueue || []).push(editorHalf);
    }
})(window.Scratch);
