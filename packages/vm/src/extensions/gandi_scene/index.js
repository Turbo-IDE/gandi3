const BlockType = require('../../extension-support/block-type');
const ArgumentType = require('../../extension-support/argument-type');
const TargetType = require('../../extension-support/target-type');
const Cast = require('../../util/cast');
const log = require('../../util/log');
const {expandedValues, expandedSlots} = require('../../extension-support/expandable-blocks');

const EXT_ID = 'gandiScene';

/**
 * 「广播 [消息]」用的核心 hat。跨场景广播最终也是靠它派发，
 * 所以这里直接复用，而不是再造一套场景专属的广播 hat。
 * @type {string}
 */
const BROADCAST_HAT = 'event_whenbroadcastreceived';

/** 「当收到场景消息」的完整 opcode。 */
const SCENE_MESSAGE_HAT = `${EXT_ID}_whenSceneMessage`;

/**
 * 两个 hat 上那个椭圆参数的 key。
 *
 * **积木上显示的字就是这个 key**（`runtime.js` 的 `_convertPlaceholders` 对
 * `CCW_HAT_PARAMETER` 直接拿占位符名当默认值），所以中文界面上它显示的是
 * `PARAMS` / `DATA` 而不是中文。
 *
 * 中文 key 是**实测能用的**（W10：积木栏画得出来、拖得进工作区、`toJSON` 里 input 名
 * 和椭圆字段都是原样的中文、回读之后解释器和编译器两条路都读得到值）。仍然保持英文，
 * 是因为另外两件事：
 *  - `PARAMS` 同时写死在 `src/engine/scene-manager.js` 的 `SCENE_HAT_PARAMS_KEY`，
 *    两边得一起改，而那是场景引擎的文件；
 *  - `DATA` 一改，老作品里**已经拖到脚本体里的那颗椭圆**（字段值还是 `DATA`）就会读到
 *    空值 —— 除非派发时把新旧两个键都塞一份，那等于把这个契约变成两份。
 * 一颗椭圆中文、另一颗英文比两颗都英文更糟，所以两颗都留英文，椭圆是什么写进 tooltip。
 */
const HAT_PARAMS_KEY = 'PARAMS';

/**
 * 「当场景开始，参数 (关卡) (难度)」那块 hat 上每颗椭圆的 input 名前缀。
 *
 * 椭圆是 `ccw_hat_parameter`：它上面那个 `field_label_serializable` 里写的**字**
 * 就是取值用的键（解释器 `scratch3_procedures.ccwHatParameter` 走
 * `util.getHatParam(args.VALUE)`，编译器 `irgen` 走
 * `thread.hatParam[block.fields.VALUE.value]`）。所以「椭圆叫什么」和「取哪个参数」
 * 天生是同一件事 —— 给它改名就是给参数改名，两条执行路径都不用改一个字。
 * @type {string}
 */
const HAT_PARAM_SLOT = 'PARAM';
const HAT_DATA_KEY = 'DATA';

/** 角色菜单里「自己」的值。两头带下划线，和核心「克隆 [自己]」一样，不会和角色名撞。 */
const MYSELF = '_myself_';

/**
 * 积木栏那颗「管理场景…」按下去发的事件。GUI 听 runtime 上这一条把场景面板拉出来。
 * **不能 `require('../../engine/runtime')`**：runtime 会经 extension-manager 反过来
 * require 本文件，循环依赖拿到的是半个模块。
 */
const SCENE_MANAGE_EVENT = 'GANDI_SCENE_MANAGE';

/** 「打开文档」按钮指向的地址。**占位**，等文档站上线后换掉（只放行 http/https）。 */
const DOCS_URI = 'https://gandi.kuke.ink/docs/scenes';

// 积木左侧的图标：两张错位叠放的卡片，画在紫色积木上，所以只用白色。
// eslint-disable-next-line max-len
const blockIconURI = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40"><rect x="7" y="10" width="20" height="15" rx="3" fill="none" stroke="#fff" stroke-width="2.5"/><rect x="13" y="16" width="20" height="15" rx="3" fill="#fff" fill-opacity=".25" stroke="#fff" stroke-width="2.5"/></svg>')}`;

// 积木栏分类菜单的图标：同一个图形的紫色实心版，底色是白色圆圈。
// eslint-disable-next-line max-len
const menuIconURI = `data:image/svg+xml;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20" viewBox="0 0 20 20"><rect x="2" y="3.5" width="11" height="8.5" rx="2" fill="#7B61FF" fill-opacity=".45"/><rect x="7" y="8" width="11" height="8.5" rx="2" fill="#7B61FF"/></svg>')}`;

/**
 * 危险操作（停止、卸载）的配色：比分类色深一档，在积木栏里一眼看得出来。
 * @type {object}
 */
const DANGER_COLORS = {
    color1: '#5A45C2',
    color2: '#4A38A6',
    color3: '#3D2E8C'
};

/**
 * 文案表：[key, 中文, 英文]。
 * 两套翻译从同一张表生成，保证 id 集合完全一致——format-message 的
 * namespace 对缺失的 id 会 console.warn，且 zh-cn 表缺项时会回落成英文。
 *
 * 写法上守三条：
 *  - 积木上不出现「线程」「解码」「待传」这类实现词，要说就在 tooltip 里换成
 *    「脚本」「图片和声音」「攒着还没送出去的」；
 *  - tooltip 不复述积木上的字，只说**什么时候用它 / 它和旁边那块差在哪**，
 *    没有实义就不写；
 *  - 被取代的老积木（`hideFromPalette`）的 tooltip 头一句就是「老积木：」，
 *    再指出现在该用哪块 —— 老作品打开时它还在，这句话是唯一的迁移说明。
 * @type {Array.<Array.<string>>}
 */
const STRINGS = [
    ['name', '场景', 'Scenes'],
    ['warningTip', '同时跑多个场景、按需卸载都是新能力，行为见文档',
        'Running several scenes at once and unloading them are new; see the docs'],
    ['button.manage', '管理场景…', 'Manage scenes…'],

    /*
     * 积木栏怎么排：**最常用的七块直接铺在最上面，不带分组标题**，剩下四十块
     * 分五组、全部默认折起；其中六块被 `hideFromPalette` 收起来 —— 积木栏里不
     * 出现，老作品里照常在、照常跑。
     *
     * 分组标题上的 `|fold` / `|fold-closed` 是给编辑器看的后缀（`fold-closed` 是
     * 「默认折起」），编辑器把它剥掉再画成一行可点的标题 —— 见
     * `gandi-gui-3.0/src/blocks/foldGroups.ts`；别的宿主拿到的仍然是一条普通标题。
     *
     * 折叠是用来**把复杂度藏起来**的，不是给每一组都戴顶帽子：一进这个分类第一眼
     * 就要看见积木，而不是一排灰条。所以第一组没有标题。
     */

    // ---- 最常用（不分组，直接露出来）----
    ['whenSceneStarts', '当场景开始', 'when scene starts'],
    ['whenSceneStarts.tooltip', '每次进入本场景都跑一遍，从别的场景回来也算一次',
        'Runs every time this scene is entered, including when you come back to it'],
    ['whenSceneEnds', '当离开本场景', 'when leaving this scene'],
    ['whenSceneEnds.tooltip', '切换真正发生之前跑，最多给它 3 秒 —— 存分数、收尾放这里',
        'Runs before the switch actually happens, for up to 3 seconds: save the score or tidy up here'],
    ['switchTo', '切换到场景 [SCENE]', 'switch to scene [SCENE]'],
    ['switchTo.tooltip', '本场景其它脚本立即停止，画面换过去；要捎带数值用「切换与参数」里那块',
        'Other scripts in this scene stop at once and the stage changes; to carry a value along, ' +
        'use the block in Switching & parameters'],
    ['goBack', '返回上一个场景', 'go back to the previous scene'],
    ['goBack.tooltip', '回到切进本场景之前的那一个；还没切过场景就什么都不做',
        'Goes back to whichever scene you came from; does nothing before the first switch'],
    ['restart', '重新开始本场景', 'restart this scene'],
    ['restart.tooltip', '克隆体和脚本全部清掉重来，「当离开本场景」不会跑',
        'Clears the clones and scripts and starts over; "when leaving this scene" does not run'],
    ['currentScene', '当前场景', 'current scene'],
    ['currentScene.tooltip', '报告场景的名字，可以直接拿去和文字比',
        'Reports the scene name, so you can compare it with text'],
    ['isCurrent', '当前场景是 [SCENE]？', 'current scene is [SCENE]?'],

    ['group.params', '切换与参数', 'Switching & parameters'],
    ['whenEnteredFrom', '当从场景 [SCENE] 进入本场景', 'when entering this scene from [SCENE]'],
    ['whenEnteredFrom.tooltip', '只有上一个场景是它时才跑；选「任意场景」就每次进入都跑',
        'Runs only when the previous scene was that one; pick "any scene" to run on every entry'],
    ['switchToWithParams', '切换到场景 [SCENE]，[EXPAND]', 'switch to scene [SCENE][EXPAND]'],
    ['switchToWithParams.tooltip', '到了那边用「场景参数 [关卡]」把值取出来；点右下角的加号可以一次多带几个',
        'On the other side, read the values back with "scene parameter"; the plus carries more of them at once'],
    ['switchToWithParams.prefix0', '不带参数', ' with no parameters'],
    ['switchToWithParams.prefix', '参数 ', ' with '],
    ['switchToWithParam', '切换到场景 [SCENE]，参数 [KEY] = [VALUE]', 'switch to scene [SCENE] with [KEY] = [VALUE]'],
    ['switchToWithParam.tooltip', '老积木：上面那块可以加减参数，一次带几个都行',
        'Older block: the one above adds and removes parameters, so it can carry several at once'],
    ['getParam', '场景参数 [KEY]', 'scene parameter [KEY]'],
    ['getParam.tooltip', '取切进本场景时带来的值；没带这个参数时是空',
        'The value carried in when this scene was entered; empty when none was sent'],
    ['hasParam', '有场景参数 [KEY]？', 'has scene parameter [KEY]?'],
    ['hasParam.tooltip', '用来分清「没带这个参数」和「带的是空字符串」',
        'Tells "not sent" apart from "sent as an empty string"'],
    ['setParam', '设置场景参数 [KEY] 为 [VALUE]', 'set scene parameter [KEY] to [VALUE]'],
    ['setParam.tooltip', '攒着，下一次切换时一起送过去；只带一个参数的话上面那块就够了',
        'Piles parameters up for the next switch to deliver; for a single one, the block above is enough'],
    ['clearParams', '清空场景参数', 'clear scene parameters'],
    ['clearParams.tooltip', '把攒着还没送出去的丢掉；当前场景已经收到的不受影响',
        'Throws away what is piled up and not yet sent; what this scene already received is untouched'],
    ['whenSceneStartsWithParams', '当场景开始[EXPAND]', 'when scene starts[EXPAND]'],
    ['whenSceneStartsWithParams.tooltip',
        '点右下角的加号加一颗参数椭圆，右键给它改名 —— 名字就是「场景参数 [关卡]」里那个名字。' +
        '椭圆拖出来直接当值用',
        'The plus adds a parameter oval; right-click the block to rename one. The name is the same name ' +
        '"scene parameter" uses. Drag an oval out and use it as a value'],
    ['whenSceneStartsWithParams.prefix0', '', ''],
    ['whenSceneStartsWithParams.prefix', '，参数', ' with'],
    ['whenSceneStartsWithParam', `当场景开始，带参数 [${HAT_PARAMS_KEY}]`, `when scene starts with [${HAT_PARAMS_KEY}]`],
    ['whenSceneStartsWithParam.tooltip',
        '老积木：改用上面那块「当场景开始，参数 (…)」，每颗椭圆是一个具名参数。这一块的椭圆里是全部参数拼成的一串 JSON',
        'Older block: use "when scene starts with …" above, where each oval is one named parameter. ' +
        'This one\'s oval holds every parameter as a single JSON string'],
    ['getParamsJSON', '全部场景参数 JSON', 'all scene parameters as JSON'],
    ['getParamsJSON.tooltip', '老积木：这里没有拆 JSON 的积木，逐个取用「场景参数 [关卡]」',
        'Older block: nothing here can take JSON apart; read the values one by one with "scene parameter"'],

    ['group.message', '场景之间通信', 'Between scenes'],
    ['broadcastTo', '向场景 [SCENE] 广播 [MESSAGE]', 'broadcast [MESSAGE] to scene [SCENE]'],
    ['broadcastTo.tooltip', '那边用普通的「当接收到 [消息]」接；它休眠着就先排队，等它下次开始再送到',
        'The ordinary "when I receive" blocks pick it up over there; it queues while that scene is ' +
        'dormant and arrives when it next starts'],
    ['broadcastAll', '向所有场景广播 [MESSAGE]', 'broadcast [MESSAGE] to all scenes'],
    ['broadcastAll.tooltip', '每个场景都收，包括当前这个', 'Every scene receives it, this one included'],
    ['sendToScene', '向场景 [SCENE] 发送 [MESSAGE] 数据 [DATA]', 'send [MESSAGE] with data [DATA] to scene [SCENE]'],
    ['sendToScene.tooltip', '比广播多带一份数据，只有下面那块接得到；对方得正在运行，休眠的和暂停的都收不到',
        'Unlike a broadcast it carries a piece of data, and only the block below picks it up; the other ' +
        'scene has to be running, a dormant or paused one hears nothing'],
    ['whenSceneMessage', `当收到场景消息 [MESSAGE]，数据 [${HAT_DATA_KEY}]`,
        `when I receive scene message [MESSAGE], data [${HAT_DATA_KEY}]`],
    ['whenSceneMessage.tooltip',
        `椭圆 ${HAT_DATA_KEY} 里是发送方随消息带来的那份数据，拖出来就能当值用；上一条还没跑完时不会重复触发`,
        `The ${HAT_DATA_KEY} oval holds whatever the sender attached: drag it out and use it as a value. ` +
        'Will not fire again while the previous run is still going'],
    ['moveSpriteToScene', '把 [SPRITE] 移到场景 [SCENE]', 'move [SPRITE] to scene [SCENE]'],
    ['moveSpriteToScene.tooltip',
        '角色要换到另一个场景里接着出场时用；那个场景没装入就先装好再移。作品停止后角色回到原来的场景',
        'Use it when a sprite should carry on in another scene; a scene that is not loaded is loaded first. ' +
        'The sprite goes back to its own scene when the project stops'],

    ['group.process', '同时运行多个场景', 'Several scenes at once'],
    // 组里的小标题：不带折叠后缀，所以它属于组的内容，不会把组切断。
    ['group.run', '运行与停止', 'Run & stop'],
    ['runScene', '在后台运行场景 [SCENE] [MODE]', 'run scene [SCENE] in the background [MODE]'],
    ['runScene.tooltip', '脚本和声音照常执行，舞台仍显示当前场景。「从头开始」：先停止正在运行的，再重新启动并触发其中的「当绿旗被点击」',
        'Its scripts and sounds run while the stage keeps showing the current scene. "From the start" ' +
        'stops it if running, then starts it again and triggers its "when green flag clicked" scripts'],
    ['menu.runKeep', '保持进度', 'keep progress'],
    ['menu.runRestart', '从头开始', 'from the start'],
    ['runScenes', '在后台运行场景 [EXPAND]', 'run scenes [EXPAND] in the background'],
    ['runScenes.tooltip', '一次起好几个，点右下角的加号再加一个',
        'Starts several at once; the plus at the end adds another slot'],
    ['stopScene', '停止场景 [SCENE]', 'stop scene [SCENE]'],
    ['stopScene.tooltip', '脚本、克隆体、声音全部收掉，场景回到休眠；再运行它是从头开始',
        'Stops its scripts, clones and sounds and puts the scene back to sleep; running it again starts from the top'],
    ['pauseScene', '暂停场景 [SCENE]', 'pause scene [SCENE]'],
    ['pauseScene.tooltip', '脚本停在原地等「继续场景」；声音停掉，继续时不续播',
        'Its scripts freeze where they are until "resume scene"; its sounds stop and do not pick up again'],
    ['resumeScene', '继续场景 [SCENE]', 'resume scene [SCENE]'],
    ['showScene', '显示场景 [SCENE]', 'show scene [SCENE]'],
    ['showScene.tooltip', '把它换到画面上，原来那个转到后台接着跑（「切换到场景」是把原来那个停掉）',
        'Puts it on the stage and lets the old one keep running in the background ' +
        '("switch to scene" would stop it instead)'],
    ['setSceneInput', '场景 [SCENE] 响应按键 [ONOFF]', 'scene [SCENE] responds to key presses [ONOFF]'],
    ['setSceneInput.tooltip', '画面上那个场景一直响应，这个开关只对后台场景有意义',
        'The scene on stage always responds; this switch only matters for background scenes'],
    ['group.state', '查询状态', 'Status'],
    ['sceneIsRunning', '场景 [SCENE] 正在运行？', 'scene [SCENE] is running?'],
    ['sceneIsRunning.tooltip', '在场上而且没有暂停；休眠的、卸载掉的都算不在跑',
        'On stage and not paused; dormant and unloaded scenes count as not running'],
    ['runningSceneCount', '正在运行的场景数', 'number of running scenes'],
    ['runningSceneCount.tooltip', '画面上那个也算一个', 'The scene on stage counts as one of them'],
    ['sceneState', '场景 [SCENE] 的状态', 'state of scene [SCENE]'],
    ['sceneState.tooltip', '老积木：它报的是一串中文字，得拿去跟中文比；判断在不在跑用「场景 [X] 正在运行？」',
        'Older block: it reports a word you then have to compare against; use "scene is running?" instead'],
    ['sceneThreadCount', '场景 [SCENE] 的线程数', 'number of threads in scene [SCENE]'],
    ['sceneThreadCount.tooltip', '老积木：调试用的，报的是这个场景里正在跑的脚本条数',
        'Older block: a debugging read-out of how many scripts are running in that scene'],

    ['group.memory', '按需装入与卸载', 'Loading & unloading'],
    ['group.load', '装入', 'Loading'],
    ['loadSceneThen', '加载场景 [SCENE] 完成后', 'after scene [SCENE] is loaded'],
    ['loadSceneThen.tooltip', '装好之前脚本停在这里，装好了才跑里面那一段；已经装着就直接往下走',
        'Waits here until the scene is loaded, then runs the blocks inside; carries straight on if it is loaded already'],
    ['preload', '预加载场景 [SCENE]', 'preload scene [SCENE]'],
    ['preload.tooltip', '把它装回内存，装好之前脚本在这里等；装好也不会让它跑起来',
        'Loads it back into memory, and the script waits here until it is; loading does not start it running'],
    ['preloadScenes', '预加载场景 [EXPAND]', 'preload scenes [EXPAND]'],
    ['preloadScenes.tooltip', '一次装好几个，而且不等：脚本立刻往下跑，装载在后台进行',
        'Loads several at once and does not wait: the script carries on while loading goes on in the background'],
    ['isSceneLoaded', '场景 [SCENE] 已装入？', 'scene [SCENE] is loaded?'],
    ['isSceneLoaded.tooltip', '卸载过、还没装回来的是假；休眠着但还在内存里的是真',
        'False once it has been unloaded and not loaded back; a dormant scene that is still in memory is true'],
    ['isReady', '场景 [SCENE] 的造型和声音已解码？', 'costumes and sounds of scene [SCENE] are decoded?'],
    ['isReady.tooltip', '老积木：要等资源就绪直接用「加载场景 [X] 完成后」，不用自己反复问',
        'Older block: to wait for the assets, use "after scene is loaded" instead of polling this'],
    ['group.unload', '卸载', 'Unloading'],
    ['unloadScene', '卸载场景 [SCENE]', 'unload scene [SCENE]'],
    ['unloadScene.tooltip', '放掉它的图片和声音占的内存；画面上那个和入口场景卸不掉',
        'Frees the memory its pictures and sounds take up; the scene on stage and the entry scene cannot be unloaded'],
    ['unloadScenes', '卸载场景 [EXPAND]', 'unload scenes [EXPAND]'],
    ['unloadScenes.tooltip', '一次卸好几个，卸不掉的跳过',
        'Unloads several at once, skipping the ones that cannot be unloaded'],
    ['unloadIdleScenes', '卸载闲置场景', 'unload idle scenes'],
    ['unloadIdleScenes.tooltip', '休眠着、没有脚本在跑、又不是画面上那个或入口场景的，全部卸掉',
        'Unloads every scene that is dormant, has no scripts running, and is neither on stage nor the entry scene'],

    ['group.query', '场景清单', 'All scenes'],
    ['sceneCount', '场景数量', 'number of scenes'],
    ['sceneNameAt', '第 [INDEX] 个场景', 'scene # [INDEX]'],
    ['sceneNameAt.tooltip', '报告它的名字；顺序就是场景面板里从上到下的顺序',
        'Reports its name; the order is the one in the scenes panel'],
    ['sceneExists', '存在场景 [SCENE]？', 'scene [SCENE] exists?'],
    ['previousScene', '上一个场景', 'previous scene'],
    ['previousScene.tooltip', '切进本场景之前的那一个，「返回上一个场景」去的就是它',
        'Whichever scene you came from; this is where "go back" would take you'],
    ['entryScene', '入口场景', 'entry scene'],
    ['entryScene.tooltip', '点绿旗时从这个场景开始', 'The scene the green flag starts from'],
    ['sceneNamesJSON', '所有场景名称 JSON', 'all scene names as JSON'],
    ['sceneNamesJSON.tooltip', '老积木：这里没有拆 JSON 的积木，用「场景数量」加「第 [1] 个场景」逐个取',
        'Older block: nothing here can take JSON apart; walk the list with "number of scenes" and "scene #"'],

    ['state.unloaded', '未加载', 'not loaded'],
    ['state.loading', '加载中', 'loading'],
    ['state.dormant', '休眠', 'dormant'],
    ['state.ready', '就绪', 'ready'],
    ['state.running', '运行中', 'running'],
    ['state.paused', '已暂停', 'paused'],

    ['menu.noScene', '（没有场景）', '(no scene)'],
    ['menu.anyScene', '任意场景', 'any scene'],
    ['menu.defaultScene', '主场景', 'Main Scene'],
    ['menu.on', '开', 'on'],
    ['menu.off', '关', 'off'],
    ['menu.myself', '自己', 'myself'],
    ['menu.noSprite', '（没有角色）', '(no sprite)'],
    ['default.key', '关卡', 'level'],
    ['default.key2', '难度', 'difficulty'],
    ['default.param', '参数', 'param'],
    ['default.message', '消息1', 'message1'],
    ['default.data', '数据', 'data'],

    // ---- 场景画面（角色把别的场景的实时画面当造型穿）----
    ['group.view', '场景画面', 'Scene views'],
    ['showSceneAsCostume', '把我的造型设为场景 [SCENE] 的画面 [MASK] [INPUT]',
        'show scene [SCENE] as my costume [MASK] [INPUT]'],
    ['showSceneAsCostume.tooltip',
        '小地图、画中画、传送门。场景未运行时自动启动（同绿旗）；点停止后换回原来的造型',
        'For minimaps, picture-in-picture or portals. If that scene is not running it starts as if its green flag ' +
        'was clicked; stopping the project puts the costume back'],
    ['setSceneViewInput', '让场景画面 [INPUT]', 'set scene view to [INPUT]'],
    ['setSceneViewInput.tooltip', '「可以操作」：那个场景收得到按键，点画面等于点那个场景里的角色',
        'When playable, that scene gets key presses, and clicking the picture clicks the sprites inside it'],
    ['setSceneViewCamera', '把场景画面的镜头设为 x: [X] y: [Y] 缩放: [ZOOM] %',
        'set scene view camera to x: [X] y: [Y] zoom: [ZOOM] %'],
    ['setSceneViewCamera.tooltip', '看那个场景的哪一块：x、y 是画面中心，缩放 100 是整个舞台',
        'Which part of that scene to show: x and y are the centre; zoom 100 shows the whole stage'],
    ['restoreCostume', '恢复我的造型', 'restore my costume'],
    ['restoreCostume.tooltip', '不再显示场景画面，换回当前造型',
        'Stops showing the scene and wears the current costume again'],
    ['menu.mask', '按造型裁切', 'clipped to costume'],
    ['menu.noMask', '不裁切', 'unclipped'],
    ['menu.view', '只看画面', 'view only'],
    ['menu.play', '可以操作', 'playable']
];

/**
 * 「可以点 ➕➖ 加减场景」的那几块积木共用的声明。
 *
 * 一个可重复单元就是一个场景菜单槽，段排在积木文本里 `[EXPAND]` 的位置。
 * 声明在 `_prepareBlockInfo` 里被摊平（`extension-support/expandable-blocks.js`），
 * 展开成起始槽数那么多个具体参数，再由编辑器侧的
 * `gandi-gui-3.0/src/blocks/expandableBlocks.ts` 长出 ➕➖。
 *
 * VM 自己不读这份声明 —— 运行时只从 `args` 的键名反推有几个槽
 * （见 `_variadicSceneIds`）。
 *
 * 不写 `defaultValue`：菜单字段的构造函数本来就会选中第一项，这和从积木栏拖出
 * 来的那一份完全一致（`_convertPlaceholders` 只在参数有 `defaultValue` 时才往
 * XML 里写 `<field>`）。菜单必须是 `acceptReporters` 的，否则它在积木上是一个
 * 下拉**字段**而不是插槽，加减号那套按 input 名增删的机制对它无效。
 * @type {object}
 */
const EXPANDABLE_SCENES = {
    slot: [{name: 'SCENE', type: ArgumentType.STRING, menu: 'scenes'}],
    between: ' ',
    min: 1,
    max: 16,
    start: 2
};

const MESSAGES = {'zh-cn': {}, 'en': {}};
for (const [key, zh, en] of STRINGS) {
    MESSAGES['zh-cn'][`${EXT_ID}.${key}`] = zh;
    MESSAGES.en[`${EXT_ID}.${key}`] = en;
}

/**
 * 场景积木。扩展实例自己不存任何状态：一切都在 runtime.scenes
 * （src/engine/scene-manager.js）上，换作品时实例会被重新 new。
 */
class GandiSceneBlocks {
    /**
     * @param {Runtime} runtime - 实例化本扩展的 runtime
     */
    constructor (runtime) {
        /**
         * The runtime instantiating this block package.
         * @type {Runtime}
         */
        this.runtime = runtime;
        // 独立的 format-message namespace：全局 locale 变了会自己重新 setup。
        this.formatMessage = runtime.getFormatMessage(MESSAGES);
        /**
         * 已经抱怨过一次的「场景管理器还没有这个动词」，按方法名去重。
         * 占位积木每帧都可能被跑到，不去重的话控制台会被刷满。
         * @type {Set.<string>}
         */
        this._warnedMissingVerbs = new Set();
        /**
         * 「当收到场景消息」正在派发的消息名。EVENT/HAT 都没法按 input 匹配
         * （见 `whenSceneMessage` 的注释），所以谓词自己拿它比。
         * `startHats` 是同步把 hat 积木跑完的，所以这个值不会跨帧存活。
         * @type {?string}
         */
        this._dispatchingMessage = null;
        /** 「移到场景」装不回目标场景时只警告一次。 */
        this._warnedMoveLoad = false;
    }

    /**
     * @param {string} key - 不带 `gandiScene.` 前缀的文案 key
     * @returns {string} 当前语言的文案（中文兜底）
     */
    t (key) {
        const id = `${EXT_ID}.${key}`;
        return this.formatMessage({id, default: MESSAGES['zh-cn'][id]});
    }

    /**
     * 只通过 getter 访问：runtime.dispose 会重置场景管理器，缓存引用会失效。
     * @returns {SceneManager|null} 场景管理器
     */
    get scenes () {
        return this.runtime.scenes;
    }

    /**
     * 注册时被调两次，之后每次换语言、换编辑目标都会再跑：
     * 只拼字面量和 t()，动态内容一律放进菜单函数。
     * @returns {object} 扩展与积木的元数据
     */
    getInfo () {
        const sceneArg = {
            SCENE: {
                type: ArgumentType.STRING,
                menu: 'scenes'
            }
        };
        const sceneOrAnyArg = {
            SCENE: {
                type: ArgumentType.STRING,
                menu: 'scenesOrAny'
            }
        };
        const keyArg = {
            type: ArgumentType.STRING,
            defaultValue: this.t('default.key')
        };
        /*
         * 可扩展参数段里第 i 个槽的参数名默认叫什么。
         *
         * 前两个给具体的（「关卡」「难度」），再往后是「参数3」「参数4」——「按下标
         * 给默认值」这条能力就是为这个：一串同类的槽，头几个说人话，后面按序号接着排。
         * 平台会在 `_prepareBlockInfo` 里把这个函数求值成数组，所以远程 / 沙箱扩展也
         * 拿得到（函数过不了结构化克隆）。
         */
        const paramName = i => {
            if (i === 1) return this.t('default.key');
            if (i === 2) return this.t('default.key2');
            return `${this.t('default.param')}${i}`;
        };
        const valueArg = {
            type: ArgumentType.STRING,
            defaultValue: '1'
        };
        const messageArg = {
            type: ArgumentType.STRING,
            defaultValue: this.t('default.message')
        };

        return {
            id: EXT_ID,
            name: this.t('name'),
            color1: '#7B61FF',
            color2: '#6A4FE0',
            color3: '#5B41C9',
            menuIconURI: menuIconURI,
            blockIconURI: blockIconURI,
            // 分类头上的警示条。这一段没有被 xmlEscape，别往里写引号。
            warningTipText: this.t('warningTip'),
            docsURI: DOCS_URI,
            blocks: [
                {
                    /*
                     * 积木栏按钮，**放在最前面**：flyout 比它的宿主容器高出约 29px，
                     * 排在最后的东西滚到底也只露出几个像素，鼠标够不着。分类头下面
                     * 第一眼就能看见，也正是「管理场景」该待的位置。
                     *
                     * `func` 参与拼 id（`gandiScene_MANAGE_SCENES`），必须稳定 —— 不能用
                     * `onClick`，那条路径每次转换都生成一个带随机数的 id，`getInfo`
                     * 一重跑就往 map 里多塞一份。
                     *
                     * 这里**不写 callFunc**：extension-manager 对 BUTTON 会把它无条件改写成
                     * `dispatch.call(serviceName, blockInfo.func)`，写了也是摆设，真正被叫到的
                     * 是类上那个同名方法（见下面的 MANAGE_SCENES）。
                     */
                    func: 'MANAGE_SCENES',
                    blockType: BlockType.BUTTON,
                    text: this.t('button.manage')
                },
                /*
                 * 裸露的七块：一个多场景作品最少需要的全套 —— 进场、离场、切走、
                 * 回上一个、重开、我是谁、我是不是它。除此之外的四十块都在下面
                 * 五个默认折起的组里。
                 *
                 * hat：都显式关掉边沿触发，否则 _step 每帧都会 startHats，
                 * EVENT 型没有原语，整段脚本会每帧跑一次。
                 */
                {
                    opcode: 'whenSceneStarts',
                    blockType: BlockType.EVENT,
                    isEdgeActivated: false,
                    shouldRestartExistingThreads: true,
                    text: this.t('whenSceneStarts'),
                    tooltip: this.t('whenSceneStarts.tooltip')
                },
                {
                    opcode: 'whenSceneEnds',
                    blockType: BlockType.EVENT,
                    isEdgeActivated: false,
                    shouldRestartExistingThreads: true,
                    text: this.t('whenSceneEnds'),
                    tooltip: this.t('whenSceneEnds.tooltip')
                },
                {
                    opcode: 'switchTo',
                    blockType: BlockType.COMMAND,
                    text: this.t('switchTo'),
                    tooltip: this.t('switchTo.tooltip'),
                    arguments: sceneArg
                },
                {
                    opcode: 'goBack',
                    blockType: BlockType.COMMAND,
                    text: this.t('goBack'),
                    tooltip: this.t('goBack.tooltip')
                },
                {
                    opcode: 'restart',
                    blockType: BlockType.COMMAND,
                    text: this.t('restart'),
                    tooltip: this.t('restart.tooltip')
                },
                {
                    /*
                     * 「当前场景」跟着生命周期走，不放在「场景清单」里。
                     *
                     * 它是这个扩展里被读得最多的一块 —— 判断「现在在哪一关」几乎
                     * 都用它 —— 而清单组是默认折起的，埋在里面等于没有。
                     * 无参数 reporter → 积木栏里自带监视器勾选框。
                     */
                    opcode: 'currentScene',
                    blockType: BlockType.REPORTER,
                    text: this.t('currentScene'),
                    tooltip: this.t('currentScene.tooltip')
                },
                {
                    /*
                     * 和「当前场景」一对：那块是报名字的，这块是直接能塞进「如果」
                     * 的六边形。写「现在是不是第三关」用它，不用再套一个等号。
                     */
                    opcode: 'isCurrent',
                    blockType: BlockType.BOOLEAN,
                    text: this.t('isCurrent'),
                    arguments: sceneArg
                },
                /*
                 * 下面五组默认全折起来：上面那七块够做出一个能跑的多场景作品了，
                 * 剩下的都是「知道自己要什么」的人才会去点开的。
                 *
                 * 组是**容器**不是标题：组里还能再写小标题（下面「同时运行多个场景」
                 * 和「按需装入与卸载」就分了小节），折起来的时候整段一起消失。
                 *
                 * 切换与参数：怎么切进来（从哪个场景）、切换时怎么捎带数值。
                 */
                `---${this.t('group.params')}|fold-closed`,
                {
                    // 谓词 hat：scene-manager 用 startHats('gandiScene_whenEnteredFrom') 不带字段
                    // 匹配来触发，由下面的谓词过滤。acceptReporters 菜单的 shadow 字段名是菜单名
                    // 而不是 SCENE，拖入 reporter 后字段匹配会直接 TypeError，所以不能走字段匹配。
                    opcode: 'whenEnteredFrom',
                    blockType: BlockType.HAT,
                    isEdgeActivated: false,
                    shouldRestartExistingThreads: true,
                    text: this.t('whenEnteredFrom'),
                    tooltip: this.t('whenEnteredFrom.tooltip'),
                    arguments: sceneOrAnyArg
                },
                {
                    /*
                     * 这一组的主力：一块积木就是「切过去 + 把值带过去」，而且要带几个
                     * 就点几下加号。
                     *
                     * 可扩展段夹在积木**中间**（场景菜单在它前面），一个可重复单元由
                     * 三项组成：`[键] = [值]`。前缀那句话随槽数变 —— 减到 0 个槽时说
                     * 的是「不带参数」，这时它和上面那块「切换到场景」是同一件事，只
                     * 是多一个加号在那里等着。
                     */
                    opcode: 'switchToWithParams',
                    blockType: BlockType.COMMAND,
                    text: this.t('switchToWithParams'),
                    tooltip: this.t('switchToWithParams.tooltip'),
                    arguments: {
                        SCENE: sceneArg.SCENE
                    },
                    expandable: {
                        slot: [
                            {
                                name: 'KEY',
                                type: ArgumentType.STRING,
                                defaultValue: paramName
                            },
                            {text: '='},
                            {name: 'VALUE', type: ArgumentType.STRING, defaultValue: i => String(i)}
                        ],
                        between: '，',
                        prefixText: n => (n === 0 ?
                            this.t('switchToWithParams.prefix0') : this.t('switchToWithParams.prefix')),
                        min: 0,
                        max: 12,
                        start: 1
                    }
                },
                {
                    // 收起来的老积木：只带一对参数。opcode 一个字都没动，老作品照常跑。
                    opcode: 'switchToWithParam',
                    blockType: BlockType.COMMAND,
                    hideFromPalette: true,
                    text: this.t('switchToWithParam'),
                    tooltip: this.t('switchToWithParam.tooltip'),
                    arguments: {
                        SCENE: sceneArg.SCENE,
                        KEY: keyArg,
                        VALUE: valueArg
                    }
                },
                {
                    opcode: 'getParam',
                    blockType: BlockType.REPORTER,
                    text: this.t('getParam'),
                    tooltip: this.t('getParam.tooltip'),
                    arguments: {
                        KEY: keyArg
                    }
                },
                {
                    opcode: 'hasParam',
                    blockType: BlockType.BOOLEAN,
                    text: this.t('hasParam'),
                    tooltip: this.t('hasParam.tooltip'),
                    arguments: {
                        KEY: keyArg
                    }
                },
                {
                    opcode: 'setParam',
                    blockType: BlockType.COMMAND,
                    text: this.t('setParam'),
                    tooltip: this.t('setParam.tooltip'),
                    arguments: {
                        KEY: keyArg,
                        VALUE: valueArg
                    }
                },
                {
                    opcode: 'clearParams',
                    blockType: BlockType.COMMAND,
                    text: this.t('clearParams'),
                    tooltip: this.t('clearParams.tooltip')
                },
                {
                    /*
                     * 「当场景开始，参数 (关卡) (难度)」——每颗椭圆是一个**具名**参数，
                     * 名字由作者给默认、用户右键改。
                     *
                     * 这块积木成立的全部理由都在椭圆自己身上：`ccw_hat_parameter` 上那
                     * 个 `field_label_serializable` 里写的字**就是**取值的键（解释器
                     * `util.getHatParam(args.VALUE)`、编译器
                     * `thread.hatParam[fields.VALUE.value]`）。所以只要 SceneManager 派
                     * 发时把随行参数原样当 `parameters` 传过来（见 scene-manager 的
                     * `_fireStartedWithParams`），椭圆拖出来就是那个参数的值，两条执行
                     * 路径都不用改一个字。
                     *
                     * 起始 0 个槽：hat 一开始就是干净的「当场景开始」，要哪几个参数自己
                     * 加 —— 和自制积木「添加输入项」是同一个手势。
                     */
                    opcode: 'whenSceneStartsWithParams',
                    blockType: BlockType.EVENT,
                    isEdgeActivated: false,
                    shouldRestartExistingThreads: true,
                    text: this.t('whenSceneStartsWithParams'),
                    tooltip: this.t('whenSceneStartsWithParams.tooltip'),
                    expandable: {
                        slot: [
                            {
                                name: HAT_PARAM_SLOT,
                                type: ArgumentType.CCW_HAT_PARAMETER,
                                defaultValue: paramName
                            }
                        ],
                        between: ' ',
                        prefixText: n => (n === 0 ?
                            this.t('whenSceneStartsWithParams.prefix0') :
                            this.t('whenSceneStartsWithParams.prefix')),
                        min: 0,
                        max: 8,
                        start: 0,
                        rename: true
                    }
                },
                {
                    /*
                     * **收起来的老积木**（`hideFromPalette`：积木栏里不出现，老作品里
                     * 照常在、照常跑，opcode 一个字都没动）。
                     *
                     * 它等于「当场景开始」加一块「场景参数 [关卡]」，而且那个椭圆在中文
                     * 界面上写的是英文 PARAMS（`CCW_HAT_PARAMETER` 拿参数名当显示文字），
                     * 里面装的又是一串 JSON —— 这门语言里没有拆 JSON 的积木。
                     *
                     * 触发方是 SceneManager 的 `_fireStartedWithParams`：它与不带参数
                     * 那块 hat 在同一处发出，切换和后台启动两条路都盖到。EVENT 型没有
                     * 原语，编译器（`irgen.walkHat`）直接走 next，零开销。
                     */
                    opcode: 'whenSceneStartsWithParam',
                    blockType: BlockType.EVENT,
                    hideFromPalette: true,
                    isEdgeActivated: false,
                    shouldRestartExistingThreads: true,
                    text: this.t('whenSceneStartsWithParam'),
                    tooltip: this.t('whenSceneStartsWithParam.tooltip'),
                    arguments: {
                        [HAT_PARAMS_KEY]: {
                            type: ArgumentType.CCW_HAT_PARAMETER
                        }
                    }
                },
                {
                    // 收起来的老积木：Scratch 里没有拆 JSON 的积木，给了也是死的。
                    opcode: 'getParamsJSON',
                    blockType: BlockType.REPORTER,
                    hideFromPalette: true,
                    text: this.t('getParamsJSON'),
                    tooltip: this.t('getParamsJSON.tooltip')
                },
                // 场景之间通信：广播和点对点消息，跨场景说话才需要。
                `---${this.t('group.message')}|fold-closed`,
                {
                    opcode: 'broadcastTo',
                    blockType: BlockType.COMMAND,
                    text: this.t('broadcastTo'),
                    tooltip: this.t('broadcastTo.tooltip'),
                    arguments: {
                        SCENE: sceneArg.SCENE,
                        MESSAGE: messageArg
                    }
                },
                {
                    opcode: 'broadcastAll',
                    blockType: BlockType.COMMAND,
                    text: this.t('broadcastAll'),
                    tooltip: this.t('broadcastAll.tooltip'),
                    arguments: {
                        MESSAGE: messageArg
                    }
                },
                {
                    opcode: 'sendToScene',
                    blockType: BlockType.COMMAND,
                    text: this.t('sendToScene'),
                    tooltip: this.t('sendToScene.tooltip'),
                    arguments: {
                        SCENE: sceneArg.SCENE,
                        MESSAGE: messageArg,
                        DATA: {
                            type: ArgumentType.STRING,
                            defaultValue: this.t('default.data')
                        }
                    }
                },
                {
                    /*
                     * 这一块**必须**是谓词 HAT 而不是 EVENT。
                     *
                     * 消息名是 input（扩展积木的 STRING 参数一律是 input，不是
                     * field），而 `startHats` 的字段匹配只认 field，传进去
                     * `hatFields[k].value` 会直接 TypeError。所以匹配只能自己在
                     * 谓词里比 —— 和 `whenEnteredFrom` 一样。
                     *
                     * `shouldRestartExistingThreads` 特意留 false：为真时
                     * `startHats` 会先重启**所有**这个 opcode 的脚本，谓词再把不
                     * 匹配的那些判死，正在跑的别人家消息处理器就被顺手杀了。
                     */
                    opcode: 'whenSceneMessage',
                    blockType: BlockType.HAT,
                    isEdgeActivated: false,
                    shouldRestartExistingThreads: false,
                    text: this.t('whenSceneMessage'),
                    tooltip: this.t('whenSceneMessage.tooltip'),
                    arguments: {
                        MESSAGE: messageArg,
                        [HAT_DATA_KEY]: {
                            type: ArgumentType.CCW_HAT_PARAMETER
                        }
                    }
                },
                {
                    /*
                     * 运行时把一个角色（本体，不是克隆体）搬到别的场景，停止 / 绿旗时搬回去 ——
                     * 存盘里角色属于哪个场景不会因为「跑过一遍」而变。编辑器右键菜单里的搬家才是
                     * 作品改动。见 scene-manager 的 `moveSpriteByScript`。
                     *
                     * 目标场景卸载着要先装回来，脚本在这块积木上等（yield 轮询，和
                     * 「加载场景完成后」同一个写法，解释器与编译器兼容层都认），所以不能 compile sync。
                     */
                    opcode: 'moveSpriteToScene',
                    blockType: BlockType.COMMAND,
                    text: this.t('moveSpriteToScene'),
                    tooltip: this.t('moveSpriteToScene.tooltip'),
                    arguments: {
                        SPRITE: {
                            type: ArgumentType.STRING,
                            menu: 'spritesOrMyself',
                            defaultValue: MYSELF
                        },
                        SCENE: sceneArg.SCENE
                    }
                },
                /*
                 * 同时运行多个场景：让别的场景在后台跑起来 —— 这个扩展里最难、也最少
                 * 人用的一块。十一块积木一屏都快装不下，所以组里再分两小节。
                 */
                `---${this.t('group.process')}|fold-closed`,
                `---${this.t('group.run')}`,
                {
                    opcode: 'runScene',
                    blockType: BlockType.COMMAND,
                    text: this.t('runScene'),
                    tooltip: this.t('runScene.tooltip'),
                    // MODE 是后加的：老作品里这块积木没有它，读到 undefined 按「保持进度」
                    arguments: Object.assign({}, sceneArg, {
                        MODE: {type: ArgumentType.STRING, menu: 'runMode'}
                    })
                },
                {
                    // 可变参数：右下角的 ➕➖ 加减场景。
                    opcode: 'runScenes',
                    blockType: BlockType.COMMAND,
                    text: this.t('runScenes'),
                    tooltip: this.t('runScenes.tooltip'),
                    expandable: EXPANDABLE_SCENES
                },
                Object.assign({
                    opcode: 'stopScene',
                    blockType: BlockType.COMMAND,
                    text: this.t('stopScene'),
                    tooltip: this.t('stopScene.tooltip'),
                    arguments: sceneArg
                }, DANGER_COLORS),
                {
                    opcode: 'pauseScene',
                    blockType: BlockType.COMMAND,
                    text: this.t('pauseScene'),
                    tooltip: this.t('pauseScene.tooltip'),
                    arguments: sceneArg
                },
                {
                    opcode: 'resumeScene',
                    blockType: BlockType.COMMAND,
                    text: this.t('resumeScene'),
                    arguments: sceneArg
                },
                {
                    opcode: 'showScene',
                    blockType: BlockType.COMMAND,
                    text: this.t('showScene'),
                    tooltip: this.t('showScene.tooltip'),
                    arguments: sceneArg
                },
                {
                    // 输入定域是项目级的开关，放在舞台上
                    opcode: 'setSceneInput',
                    blockType: BlockType.COMMAND,
                    text: this.t('setSceneInput'),
                    tooltip: this.t('setSceneInput.tooltip'),
                    filter: [TargetType.STAGE],
                    arguments: {
                        SCENE: sceneArg.SCENE,
                        ONOFF: {
                            type: ArgumentType.STRING,
                            menu: 'onOff'
                        }
                    }
                },
                `---${this.t('group.state')}`,
                {
                    opcode: 'sceneIsRunning',
                    blockType: BlockType.BOOLEAN,
                    text: this.t('sceneIsRunning'),
                    tooltip: this.t('sceneIsRunning.tooltip'),
                    arguments: sceneArg
                },
                {
                    // 无参数 reporter → 积木栏里自带监视器勾选框
                    opcode: 'runningSceneCount',
                    blockType: BlockType.REPORTER,
                    text: this.t('runningSceneCount'),
                    tooltip: this.t('runningSceneCount.tooltip')
                },
                {
                    /*
                     * 收起来的老积木：报的是一串中文状态词，用户得拿它去跟中文比。
                     * 「正在运行？」「已装入？」两块谓词把它日常用得到的部分都覆盖了。
                     * 有参数的 reporter 本来也没有监视器勾选框（runtime 只给 inputList
                     * 为空的 reporter 加 checkboxInFlyout）。
                     */
                    opcode: 'sceneState',
                    blockType: BlockType.REPORTER,
                    hideFromPalette: true,
                    text: this.t('sceneState'),
                    tooltip: this.t('sceneState.tooltip'),
                    arguments: sceneArg
                },
                {
                    // 收起来的老积木：调试用的读数，「线程」这个词也不该出现在积木栏里。
                    opcode: 'sceneThreadCount',
                    blockType: BlockType.REPORTER,
                    hideFromPalette: true,
                    text: this.t('sceneThreadCount'),
                    tooltip: this.t('sceneThreadCount.tooltip'),
                    arguments: sceneArg
                },
                // 按需装入与卸载：手动管图片和声音的内存占用，大作品才顾得上。
                `---${this.t('group.memory')}|fold-closed`,
                `---${this.t('group.load')}`,
                {
                    /*
                     * C 形，排这一组第一块：三块「装入」里最好用的一块 —— 不用自己
                     * 判断装好没有，装好了才跑里面那一段。branchCount 1 → 一个 SUBSTACK。
                     */
                    opcode: 'loadSceneThen',
                    blockType: BlockType.CONDITIONAL,
                    branchCount: 1,
                    text: this.t('loadSceneThen'),
                    tooltip: this.t('loadSceneThen.tooltip'),
                    arguments: sceneArg
                },
                {
                    // 返回 Promise：线程会等它 resolve（「等」写在 tooltip 里，不写进名字）。
                    opcode: 'preload',
                    blockType: BlockType.COMMAND,
                    text: this.t('preload'),
                    tooltip: this.t('preload.tooltip'),
                    arguments: sceneArg
                },
                {
                    // 可变参数。不返回 Promise，脚本不等 —— 这条差别只能靠 tooltip 说。
                    opcode: 'preloadScenes',
                    blockType: BlockType.COMMAND,
                    text: this.t('preloadScenes'),
                    tooltip: this.t('preloadScenes.tooltip'),
                    expandable: EXPANDABLE_SCENES
                },
                {
                    opcode: 'isSceneLoaded',
                    blockType: BlockType.BOOLEAN,
                    text: this.t('isSceneLoaded'),
                    tooltip: this.t('isSceneLoaded.tooltip'),
                    arguments: sceneArg
                },
                {
                    /*
                     * 收起来的老积木：「已装入内存」和「造型和声音已解码」是两件事，
                     * 但差别细到只有写加载器的人分得清，而且要等就该用 C 形那块。
                     */
                    opcode: 'isReady',
                    blockType: BlockType.BOOLEAN,
                    hideFromPalette: true,
                    text: this.t('isReady'),
                    tooltip: this.t('isReady.tooltip'),
                    arguments: sceneArg
                },
                `---${this.t('group.unload')}`,
                Object.assign({
                    opcode: 'unloadScene',
                    blockType: BlockType.COMMAND,
                    text: this.t('unloadScene'),
                    tooltip: this.t('unloadScene.tooltip'),
                    filter: [TargetType.STAGE],
                    arguments: sceneArg
                }, DANGER_COLORS),
                Object.assign({
                    opcode: 'unloadScenes',
                    blockType: BlockType.COMMAND,
                    text: this.t('unloadScenes'),
                    tooltip: this.t('unloadScenes.tooltip'),
                    filter: [TargetType.STAGE],
                    expandable: EXPANDABLE_SCENES
                }, DANGER_COLORS),
                Object.assign({
                    opcode: 'unloadIdleScenes',
                    blockType: BlockType.COMMAND,
                    text: this.t('unloadIdleScenes'),
                    tooltip: this.t('unloadIdleScenes.tooltip'),
                    filter: [TargetType.STAGE]
                }, DANGER_COLORS),
                // 场景清单：数一数、按序号取名字、存不存在，写工具型脚本时才用得到。
                `---${this.t('group.query')}|fold-closed`,
                {
                    opcode: 'sceneCount',
                    blockType: BlockType.REPORTER,
                    text: this.t('sceneCount')
                },
                {
                    opcode: 'sceneNameAt',
                    blockType: BlockType.REPORTER,
                    text: this.t('sceneNameAt'),
                    tooltip: this.t('sceneNameAt.tooltip'),
                    arguments: {
                        INDEX: {
                            type: ArgumentType.NUMBER,
                            defaultValue: '1'
                        }
                    }
                },
                {
                    opcode: 'sceneExists',
                    blockType: BlockType.BOOLEAN,
                    text: this.t('sceneExists'),
                    arguments: sceneArg
                },
                {
                    opcode: 'previousScene',
                    blockType: BlockType.REPORTER,
                    text: this.t('previousScene'),
                    tooltip: this.t('previousScene.tooltip')
                },
                {
                    opcode: 'entryScene',
                    blockType: BlockType.REPORTER,
                    text: this.t('entryScene'),
                    tooltip: this.t('entryScene.tooltip')
                },
                {
                    // 收起来的老积木：同样是没人拆得开的 JSON。
                    opcode: 'sceneNamesJSON',
                    blockType: BlockType.REPORTER,
                    hideFromPalette: true,
                    text: this.t('sceneNamesJSON'),
                    tooltip: this.t('sceneNamesJSON.tooltip')
                },
                /*
                 * 场景画面：角色把另一个场景的实时画面当造型穿。只在运行时有效（停止 / 绿旗换回造型），
                 * 记账在 runtime.scenes.views（engine/scene-view.js）。舞台不能穿。
                 * MASK / INPUT 菜单的值（none / mask、view / play）上线后不能改。
                 */
                `---${this.t('group.view')}|fold-closed`,
                {
                    opcode: 'showSceneAsCostume',
                    blockType: BlockType.COMMAND,
                    text: this.t('showSceneAsCostume'),
                    tooltip: this.t('showSceneAsCostume.tooltip'),
                    filter: [TargetType.SPRITE],
                    arguments: {
                        SCENE: sceneArg.SCENE,
                        MASK: {
                            type: ArgumentType.STRING,
                            menu: 'viewMask',
                            defaultValue: 'none'
                        },
                        INPUT: {
                            type: ArgumentType.STRING,
                            menu: 'viewInput',
                            defaultValue: 'view'
                        }
                    }
                },
                {
                    opcode: 'setSceneViewInput',
                    blockType: BlockType.COMMAND,
                    text: this.t('setSceneViewInput'),
                    tooltip: this.t('setSceneViewInput.tooltip'),
                    filter: [TargetType.SPRITE],
                    arguments: {
                        INPUT: {
                            type: ArgumentType.STRING,
                            menu: 'viewInput',
                            defaultValue: 'play'
                        }
                    }
                },
                {
                    opcode: 'setSceneViewCamera',
                    blockType: BlockType.COMMAND,
                    text: this.t('setSceneViewCamera'),
                    tooltip: this.t('setSceneViewCamera.tooltip'),
                    filter: [TargetType.SPRITE],
                    arguments: {
                        X: {type: ArgumentType.NUMBER, defaultValue: 0},
                        Y: {type: ArgumentType.NUMBER, defaultValue: 0},
                        ZOOM: {type: ArgumentType.NUMBER, defaultValue: 100}
                    }
                },
                {
                    opcode: 'restoreCostume',
                    blockType: BlockType.COMMAND,
                    text: this.t('restoreCostume'),
                    tooltip: this.t('restoreCostume.tooltip'),
                    filter: [TargetType.SPRITE]
                }
            ],
            menus: {
                scenes: {
                    acceptReporters: true,
                    items: 'getSceneMenuItems'
                },
                scenesOrAny: {
                    acceptReporters: true,
                    items: 'getSceneOrAnyMenuItems'
                },
                onOff: {
                    acceptReporters: true,
                    items: 'getOnOffMenuItems'
                },
                spritesOrMyself: {
                    acceptReporters: true,
                    items: 'getSpriteOrMyselfMenuItems'
                },
                viewMask: {
                    acceptReporters: false,
                    items: 'getViewMaskMenuItems'
                },
                viewInput: {
                    acceptReporters: true,
                    items: 'getViewInputMenuItems'
                },
                runMode: {
                    acceptReporters: false,
                    items: 'getRunModeMenuItems'
                }
            }
        };
    }

    /**
     * 积木栏那颗「管理场景…」。
     *
     * **必须是类上的真方法**：extension-manager 对 `BlockType.BUTTON` 会把 blockInfo 里
     * 写的 `callFunc` 无条件改写成 `dispatch.call(serviceName, blockInfo.func)`，
     * 只写 callFunc 的话点下去是 `undefined.apply`。
     */
    MANAGE_SCENES () {
        this.runtime.emit(SCENE_MANAGE_EVENT);
    }

    // ------------------------------------------------------------------
    // 菜单
    // ------------------------------------------------------------------

    /**
     * 动态菜单项：value 用 id，改名不会让已放置的积木失效；text 用名字给人看。
     * @returns {Array.<{text: string, value: string}>} 现有场景，可能为空
     */
    _sceneItems () {
        const list = this.scenes ? this.scenes.list() : [];
        // 只有 VM 的默认名显示成译文；用户起的名字原样。
        return list.map(scene => ({text: scene.name === '主场景' ? this.t('menu.defaultScene') : scene.name, value: scene.id}));
    }

    /**
     * 菜单 `scenes`。Blockly 建字段和每次打开下拉都会调；
     * 返回空数组会让扩展管理器抛错、积木栏空白，所以没有场景时也给一个占位项。
     * @returns {Array.<{text: string, value: string}>} 菜单项，永远非空
     */
    getSceneMenuItems () {
        const items = this._sceneItems();
        if (items.length === 0) {
            return [{text: this.t('menu.noScene'), value: ''}];
        }
        return items;
    }

    /**
     * 菜单 `scenesOrAny`：首项「任意场景」的 value 是空串，谓词 hat 据此放行。
     * @returns {Array.<{text: string, value: string}>} 菜单项，永远非空
     */
    getSceneOrAnyMenuItems () {
        return [{text: this.t('menu.anyScene'), value: ''}].concat(this._sceneItems());
    }

    /**
     * @returns {Array.<{text: string, value: string}>} 开 / 关
     */
    getOnOffMenuItems () {
        return [
            {text: this.t('menu.on'), value: 'on'},
            {text: this.t('menu.off'), value: 'off'}
        ];
    }

    /**
     * 菜单 `spritesOrMyself`：「自己」（只在角色里有）+ 编辑场景里的其它角色。值是角色名，
     * 和核心的侦测 / 克隆菜单一样，运行时按名字在脚本所在的场景里找。永远非空。
     * @param {?string} editingTargetId 正在编辑的 target
     * @returns {Array.<{text: string, value: string}>} 菜单项
     */
    getSpriteOrMyselfMenuItems (editingTargetId) {
        const runtime = this.runtime;
        const scenes = this.scenes;
        const editing = (editingTargetId && scenes && scenes.getTargetInAnyScene(editingTargetId)) ||
            runtime.getEditingTarget();
        const pool = scenes && typeof scenes.editingPanelTargets === 'function' ?
            scenes.editingPanelTargets() : runtime.targets;
        const items = editing && !editing.isStage ? [{text: this.t('menu.myself'), value: MYSELF}] : [];
        pool.forEach(target => {
            if (!target.isOriginal || target.isStage || target === editing || !target.sprite) return;
            items.push({text: target.getName(), value: target.getName()});
        });
        return items.length > 0 ? items : [{text: this.t('menu.noSprite'), value: ''}];
    }

    // ------------------------------------------------------------------
    // 公用小工具
    // ------------------------------------------------------------------

    /**
     * @param {*} idOrName - 积木参数：场景 id（菜单）或场景名（手打 / reporter）
     * @returns {object|null} 场景记录
     */
    _findScene (idOrName) {
        if (!this.scenes) return null;
        return this.scenes.get(Cast.toString(idOrName));
    }

    /**
     * @param {string|null} sceneId - 场景 id
     * @returns {string} 场景名；没有该场景返回空串
     */
    _sceneName (sceneId) {
        if (!sceneId || !this.scenes) return '';
        const scene = this.scenes.get(sceneId);
        return scene ? scene.name : '';
    }

    /**
     * 场景管理器上还没有这个动词时，说一声就算了 —— 别抛。
     *
     * 占位积木要跟着能用的积木一起发布（它们同属一个积木栏），运行时抛异常会把
     * 整条脚本停掉，用户看到的是「别的积木也不动了」。
     *
     * @param {string} verb - SceneManager 上的方法名
     * @returns {boolean} 能用吗
     */
    _hasSceneVerb (verb) {
        if (this.scenes && typeof this.scenes[verb] === 'function') return true;
        if (!this._warnedMissingVerbs.has(verb)) {
            this._warnedMissingVerbs.add(verb);
            log.warn(`gandiScene: 运行时还没有 SceneManager.${verb}()，相关积木暂时什么都不做`);
        }
        return false;
    }

    /**
     * 机器可读的状态表。对外那六种字符串由 `sceneState` 翻译，这里只取原始字段。
     * @returns {Array.<object>} 每个场景一条；管理器还没有 states() 时是空数组
     */
    _states () {
        if (!this.scenes || typeof this.scenes.states !== 'function') return [];
        return this.scenes.states();
    }

    /**
     * @param {*} idOrName - 积木参数
     * @returns {?object} 这个场景的状态记录
     */
    _stateOf (idOrName) {
        const scene = this._findScene(idOrName);
        if (!scene) return null;
        return this._states().find(state => state.id === scene.id) || null;
    }

    /**
     * 可扩展参数积木的参数怎么读。
     *
     * **不要读 `args.mutation`**：解释器（`execute.js` 的 `_argValues`）无条件
     * 把 mutation 塞进 args，但编译器（`compiler/irgen.js`）只在
     * `mutation.blockInfo.isDynamic` 为真时才传 —— 我们这块积木的 mutation 只
     * 有 `items="3"` 和 `prefix="SCENE"`，开了编译器的作品里根本拿不到。那是一
     * 个「解释器对、编译器少算一个参数、还不报错」的分叉。
     *
     * 改成从 `args` 的键名反推（`expandedValues` 就是平台提供的那个帮手）：编译器
     * 的 `descendCompatLayer` 遍历的是全部 `block.inputs`，解释器也是，两条路径在
     * 这一点上完全一致。它已经按序号排好（`Object.keys` 的顺序不该被依赖，而且
     * `SCENE10` 按字典序会排到 `SCENE2` 前面），这里只再去一次重（同一个场景选两遍
     * 只算一次）。
     *
     * @param {object} args - 积木参数
     * @returns {Array.<string>} 按槽的顺序排好的场景 id；空槽和不存在的场景已剔除
     */
    _variadicSceneIds (args) {
        const seen = new Set();
        const ids = [];
        for (const value of expandedValues(args, 'SCENE')) {
            const scene = this._findScene(Cast.toString(value));
            if (!scene || seen.has(scene.id)) continue;
            seen.add(scene.id);
            ids.push(scene.id);
        }
        return ids;
    }

    // ------------------------------------------------------------------
    // 生命周期
    // ------------------------------------------------------------------

    /**
     * 谓词 hat：只在刚从指定场景切过来时放行；「任意场景」对每次进入都放行。
     * @param {object} args - 积木参数
     * @returns {boolean} 脚本是否运行
     */
    whenEnteredFrom (args) {
        if (!this.scenes) return false;
        const key = Cast.toString(args.SCENE);
        if (key === '') return true;
        const scene = this.scenes.get(key);
        return Boolean(scene) && scene.id === this.scenes.previousId;
    }

    /**
     * 延迟切换：管理器会停掉本场景全部线程（含调用者），跑完离开脚本后再切。
     * @param {object} args - 积木参数
     */
    switchTo (args) {
        if (!this.scenes) return;
        this.scenes.requestSwitch(Cast.toString(args.SCENE));
    }

    /**
     * 切换并把一串「键 = 值」带过去。
     *
     * 参数从 `args` 的键名读（`expandedSlots` → `[{KEY, VALUE}, …]`），不读
     * `args.mutation` —— 编译器不传 mutation，读它会在开了编译器的作品里静默少算。
     * 键为空的那一组跳过：用户加了一格还没填，不该在那边留一个空名字的参数。
     *
     * 先确认目标场景存在再记参数，免得切换失败时参数滞留到下一次切换。
     * @param {object} args - 积木参数
     */
    switchToWithParams (args) {
        const scene = this._findScene(args.SCENE);
        if (!scene) return;
        for (const slot of expandedSlots(args, ['KEY', 'VALUE'])) {
            const key = Cast.toString(slot.KEY);
            if (key === '') continue;
            this.scenes.setParam(key, Cast.toString(slot.VALUE));
        }
        this.scenes.requestSwitch(scene.id);
    }

    /**
     * 老积木：只带一对参数。留着是因为老作品里还有它。
     * @param {object} args - 积木参数
     */
    switchToWithParam (args) {
        const scene = this._findScene(args.SCENE);
        if (!scene) return;
        this.scenes.setParam(Cast.toString(args.KEY), Cast.toString(args.VALUE));
        this.scenes.requestSwitch(scene.id);
    }

    /**
     * @param {object} args - 积木参数
     */
    setParam (args) {
        if (!this.scenes) return;
        this.scenes.setParam(Cast.toString(args.KEY), Cast.toString(args.VALUE));
    }

    /**
     * 只清还没送出去的参数，当前场景已收到的不受影响。
     */
    clearParams () {
        if (!this.scenes) return;
        this.scenes.clearPendingParams();
    }

    /**
     * 没有上一个场景（比如绿旗后还没切过）就什么都不做。
     */
    goBack () {
        if (!this.scenes || !this.scenes.previousId) return;
        this.scenes.requestSwitch(this.scenes.previousId);
    }

    /**
     * 不发「当离开本场景」，只清克隆体、停脚本，再跑一遍「当场景开始」。
     */
    restart () {
        if (!this.scenes) return;
        this.scenes.restartCurrent();
    }

    // ------------------------------------------------------------------
    // 进程
    // ------------------------------------------------------------------

    /**
     * 后台起一个场景：脚本和声音照跑，但没有 drawable，画不出来。
     * @param {object} args - 积木参数
     */
    runScene (args) {
        const scene = this._findScene(args.SCENE);
        if (!scene || !this._hasSceneVerb('startScene')) return;
        if (Cast.toString(args.MODE) === 'restart') {
            this._startLikeFlag(scene.id);
            return;
        }
        this.scenes.startScene(scene.id);
    }

    /**
     * 后台从头起一个场景，并发「当绿旗被点击」。正在运行的先停掉（前台的不碰：那是舞台在演的，停它就是停作品）。
     * @param {string} sceneId 场景 id
     */
    _startLikeFlag (sceneId) {
        const state = this._stateOf(sceneId);
        if (state && state.state === 'live' && sceneId !== this.scenes.currentId && this._hasSceneVerb('stopScene')) {
            this.scenes.stopScene(sceneId);
        }
        if (sceneId === this.scenes.currentId) return;
        this.scenes.startScene(sceneId, {greenFlag: true});
    }

    /**
     * 一次起好几个场景，都在后台。
     * @param {object} args - 积木参数（SCENE1、SCENE2…）
     */
    runScenes (args) {
        const ids = this._variadicSceneIds(args);
        if (ids.length === 0 || !this._hasSceneVerb('startScene')) return;
        for (const id of ids) {
            this.scenes.startScene(id);
        }
    }

    /**
     * @param {object} args - 积木参数
     */
    stopScene (args) {
        const scene = this._findScene(args.SCENE);
        if (!scene || !this._hasSceneVerb('stopScene')) return;
        this.scenes.stopScene(scene.id);
    }

    /**
     * @param {object} args - 积木参数
     */
    pauseScene (args) {
        const scene = this._findScene(args.SCENE);
        if (!scene || !this._hasSceneVerb('pauseScene')) return;
        this.scenes.pauseScene(scene.id);
    }

    /**
     * @param {object} args - 积木参数
     */
    resumeScene (args) {
        const scene = this._findScene(args.SCENE);
        if (!scene || !this._hasSceneVerb('resumeScene')) return;
        this.scenes.resumeScene(scene.id);
    }

    /**
     * 换前台。`showScene` 要求目标已经在场，还没在场的顺手起起来 —— 用户写这块
     * 积木要的就是「让我看见这个场景」，多写一块「运行场景」是白费劲。
     * @param {object} args - 积木参数
     */
    showScene (args) {
        const scene = this._findScene(args.SCENE);
        if (!scene || !this._hasSceneVerb('showScene')) return;
        const state = this._stateOf(scene.id);
        if (state && state.state === 'live') {
            this.scenes.showScene(scene.id);
        } else if (this._hasSceneVerb('startScene')) {
            this.scenes.startScene(scene.id, {background: false});
        }
    }

    /**
     * 六种可读状态，由 state + paused + threadCount 推出来（设计文档第一节的映射表）。
     * @param {object} args - 积木参数
     * @returns {string} 未加载 / 加载中 / 休眠 / 已暂停 / 运行中 / 就绪；场景不存在时空串
     */
    sceneState (args) {
        const state = this._stateOf(args.SCENE);
        if (!state) return '';
        if (state.state === 'unloaded') return this.t('state.unloaded');
        if (state.state === 'loading') return this.t('state.loading');
        if (state.state !== 'live') return this.t('state.dormant');
        if (state.paused) return this.t('state.paused');
        return state.threadCount > 0 ? this.t('state.running') : this.t('state.ready');
    }

    /**
     * @param {object} args - 积木参数
     * @returns {boolean} 在场上而且没有暂停
     */
    sceneIsRunning (args) {
        const state = this._stateOf(args.SCENE);
        return Boolean(state) && state.state === 'live' && !state.paused;
    }

    /**
     * @returns {number} 在场且没有暂停的场景数
     */
    runningSceneCount () {
        return this._states().filter(state => state.state === 'live' && !state.paused).length;
    }

    /**
     * @param {object} args - 积木参数
     * @returns {number} 这个场景当前有几条线程；跨场景角色的线程不计入任何场景
     */
    sceneThreadCount (args) {
        const state = this._stateOf(args.SCENE);
        return state ? state.threadCount : 0;
    }

    /**
     * @param {object} args - 积木参数
     */
    setSceneInput (args) {
        const scene = this._findScene(args.SCENE);
        if (!scene || !this._hasSceneVerb('setSceneReceivesInput')) return;
        const raw = Cast.toString(args.ONOFF);
        // 菜单给的是 on / off，但它 acceptReporters，塞进来的可能是 1 / true / 任意串
        let on;
        if (raw === 'on') {
            on = true;
        } else if (raw === 'off') {
            on = false;
        } else {
            on = Cast.toBoolean(raw);
        }
        this.scenes.setSceneReceivesInput(scene.id, on);
    }

    // ------------------------------------------------------------------
    // 内存
    // ------------------------------------------------------------------

    /**
     * @param {object} args - 积木参数
     * @returns {Promise} 场景资源就绪（或超时、或场景不存在）后 resolve；永不 reject
     */
    preload (args) {
        if (!this.scenes) return Promise.resolve();
        return Promise.resolve(this.scenes.preload(Cast.toString(args.SCENE))).catch(err => {
            // 预加载只是优化，失败也不该让脚本卡住或报错。
            log.warn('gandiScene: preload failed', err);
        });
    }

    /**
     * 一次预加载好几个场景，**不等待** —— 命令积木立刻往下走，加载在后台排队。
     *
     * 要等就用「预加载场景 [X] 并等待」那一块（它返回 Promise）。
     *
     * @param {object} args - 积木参数（SCENE1、SCENE2…）
     */
    preloadScenes (args) {
        if (!this.scenes) return;
        for (const id of this._variadicSceneIds(args)) {
            Promise.resolve(this.scenes.preload(id)).catch(err => {
                // 预加载只是优化，失败也不该让脚本卡住或报错。
                log.warn('gandiScene: preloadScenes failed', err);
            });
        }
    }

    /**
     * C 形积木：装好之后才跑里面那一段。
     *
     * 不能直接返回 Promise —— 返回 Promise 的积木在 resolve 之后走的是「下一
     * 块」，分支就被跳过了。所以用 `util.yield()` 把自己重跑一遍，装好那一帧再
     * `startBranch`。`util.stackFrame` 在解释器里是这块积木的执行上下文、在编译
     * 器的兼容层里是 `branchInfo.stackFrame`，两边都能跨 yield 存活。
     *
     * @param {object} args - 积木参数
     * @param {BlockUtility} util - 积木工具
     */
    loadSceneThen (args, util) {
        const frame = util.stackFrame;
        if (!frame.gandiSceneLoading) {
            const scene = this._findScene(args.SCENE);
            const pending = {done: false};
            frame.gandiSceneLoading = pending;
            const settle = () => {
                pending.done = true;
            };
            if (scene && this._hasSceneVerb('loadScene')) {
                Promise.resolve(this.scenes.loadScene(scene.id)).then(settle, err => {
                    // 装不回来也要放行，否则这条脚本就永远停在这块积木上了
                    log.warn('gandiScene: loadSceneThen failed', err);
                    settle();
                });
            } else {
                settle();
            }
        }
        if (!frame.gandiSceneLoading.done) {
            util.yield();
            return;
        }
        util.startBranch(1, false);
    }

    /**
     * 卸载一个场景。前台场景、入口场景、正在加载的场景都会抛错，接住就好 ——
     * 积木抛异常会把整条脚本停掉。
     * @param {object} args - 积木参数
     */
    unloadScene (args) {
        const scene = this._findScene(args.SCENE);
        if (!scene || !this._hasSceneVerb('unloadScene')) return;
        try {
            this.scenes.unloadScene(scene.id);
        } catch (err) {
            log.warn('gandiScene: unloadScene refused', err);
        }
    }

    /**
     * 卸载好几个场景，把它们的造型皮肤、解码后的音频和积木图放掉。
     *
     * 卸不掉的（前台场景、入口场景）只是跳过：`unloadScene` 对它们抛的是给开发者看的
     * 中文 Error，让它冒出去就等于一块积木把整条用户脚本打断了。一趟下来只警告一次，
     * 免得放在「重复执行」里刷满控制台。
     * @param {object} args - 积木参数（SCENE1、SCENE2…）
     */
    unloadScenes (args) {
        const ids = this._variadicSceneIds(args);
        if (ids.length === 0 || !this._hasSceneVerb('unloadScene')) return;
        const skipped = [];
        for (const id of ids) {
            try {
                this.scenes.unloadScene(id);
            } catch (err) {
                const scene = this._findScene(id);
                skipped.push(`${(scene && scene.name) || id}（${err && err.message}）`);
            }
        }
        if (skipped.length > 0) {
            log.warn(`gandiScene: 这几个场景卸不掉，已跳过：${skipped.join('、')}`);
        }
    }

    /**
     * @param {object} args - 积木参数
     * @returns {boolean} 装载着吗（休眠也算装载着）
     */
    isSceneLoaded (args) {
        const scene = this._findScene(args.SCENE);
        if (!scene || !this._hasSceneVerb('isSceneLoaded')) return false;
        return Boolean(this.scenes.isSceneLoaded(scene.id));
    }

    /**
     * @param {object} args - 积木参数
     * @returns {boolean} 该场景的造型皮肤和声音是否都已加载好
     */
    isReady (args) {
        if (!this.scenes) return false;
        return Boolean(this.scenes.isSceneReady(Cast.toString(args.SCENE)));
    }

    /**
     * 休眠着、没有线程、又不是前台或入口的场景全部卸掉。
     */
    unloadIdleScenes () {
        if (!this._hasSceneVerb('unloadIdleScenes')) return;
        try {
            this.scenes.unloadIdleScenes();
        } catch (err) {
            log.warn('gandiScene: unloadIdleScenes failed', err);
        }
    }

    // ------------------------------------------------------------------
    // 通信
    // ------------------------------------------------------------------

    /**
     * 当前场景直接起广播 hat（用 util 版本以恢复调用者的线程上下文）；
     * 其它场景交给管理器排队，等它下次开始时派发。
     * @param {object} args - 积木参数
     * @param {BlockUtility} util - 积木工具
     */
    broadcastTo (args, util) {
        const scene = this._findScene(args.SCENE);
        if (!scene) return;
        const message = Cast.toString(args.MESSAGE);
        if (scene.id === this.scenes.currentId) {
            util.startHats(BROADCAST_HAT, {BROADCAST_OPTION: message});
        } else {
            this.scenes.broadcastTo(scene.id, message);
        }
    }

    /**
     * @param {object} args - 积木参数
     * @param {BlockUtility} util - 积木工具
     */
    broadcastAll (args, util) {
        if (!this.scenes) return;
        const message = Cast.toString(args.MESSAGE);
        util.startHats(BROADCAST_HAT, {BROADCAST_OPTION: message});
        const currentId = this.scenes.currentId;
        for (const scene of this.scenes.list()) {
            if (scene.id !== currentId) {
                this.scenes.broadcastTo(scene.id, message);
            }
        }
    }

    /**
     * 带数据的定向消息：只有目标场景里的「当收到场景消息」会跑。
     *
     * 比广播强的地方有两处：数据随消息一起送到（走 `hatParam`，不用中转变量），
     * 以及 `startHats` 的第五参把 hat 限定在一个场景里 —— 普通广播只会发给发起
     * 线程自己那个场景。
     *
     * @param {object} args - 积木参数
     * @param {BlockUtility} util - 积木工具
     */
    sendToScene (args, util) {
        const scene = this._findScene(args.SCENE);
        if (!scene) return;
        const message = Cast.toString(args.MESSAGE);
        const previous = this._dispatchingMessage;
        this._dispatchingMessage = message;
        try {
            // startHats 是同步把 hat 积木跑完的，谓词能在 finally 之前读到这个值
            util.startHatsWithParams(
                SCENE_MESSAGE_HAT,
                {parameters: {[HAT_DATA_KEY]: args.DATA}},
                null,
                scene.id
            );
        } finally {
            this._dispatchingMessage = previous;
        }
    }

    /**
     * 谓词：消息名对得上才放行。见 getInfo 里这块积木的注释（为什么不能用字段匹配）。
     * @param {object} args - 积木参数
     * @returns {boolean} 脚本是否运行
     */
    whenSceneMessage (args) {
        if (this._dispatchingMessage === null) return false;
        return Cast.toString(args.MESSAGE) === this._dispatchingMessage;
    }

    /**
     * 「自己」或角色名 → 要搬的那个本体。克隆体说「自己」不算数（搬本体会先删掉它自己）。
     * @param {*} value 菜单值
     * @param {BlockUtility} util 积木工具
     * @returns {?RenderedTarget} 角色本体；舞台、找不到时 null
     */
    _spriteFromMenu (value, util) {
        const key = Cast.toString(value);
        let target = null;
        if (key === MYSELF) {
            target = util && util.target;
            if (target && !target.isOriginal) return null;
        } else if (key !== '') {
            target = this.runtime.getSpriteTargetByName(key) || null;
        }
        if (!target || target.isStage || !target.isOriginal) return null;
        return target;
    }

    /**
     * 把角色搬到场景。运行时有效，作品停止时搬回去（scene-manager 的 `moveSpriteByScript`）。
     *
     * 目标场景卸载着：先 `loadScene`，脚本停在这块积木上等。用 `util.yield()` 自己重跑、
     * 状态记在 `util.stackFrame` 上（和 `loadSceneThen` 一样）—— 不返回 Promise，因为搬的可能
     * 正是这条脚本的角色，搬进休眠场景会把这条脚本停掉，停掉之后不该再有 Promise 回调来摆弄它。
     * 装不回来就什么都不做，只警告一次。
     * @param {object} args 积木参数
     * @param {BlockUtility} util 积木工具
     */
    moveSpriteToScene (args, util) {
        const frame = util.stackFrame;
        let pending = frame.gandiSceneMove;
        if (!pending) {
            const scene = this._findScene(args.SCENE);
            const target = this._spriteFromMenu(args.SPRITE, util);
            if (!scene || !target || !this._hasSceneVerb('moveSpriteByScript')) return;
            if (this.scenes.isSceneLoaded(scene.id) || !this._hasSceneVerb('loadScene')) {
                this.scenes.moveSpriteByScript(target.id, scene.id);
                return;
            }
            pending = {done: false, ok: false, targetId: target.id, sceneId: scene.id};
            frame.gandiSceneMove = pending;
            Promise.resolve(this.scenes.loadScene(scene.id)).then(loaded => {
                pending.ok = loaded !== false;
                pending.done = true;
            }, err => {
                if (!this._warnedMoveLoad) {
                    this._warnedMoveLoad = true;
                    log.warn('gandiScene: 目标场景装不回来，角色没有移动', err);
                }
                pending.done = true;
            });
        }
        if (!pending.done) {
            util.yield();
            return;
        }
        frame.gandiSceneMove = null;
        if (pending.ok && this.scenes) this.scenes.moveSpriteByScript(pending.targetId, pending.sceneId);
    }

    // ------------------------------------------------------------------
    // 查询
    // ------------------------------------------------------------------

    /**
     * @returns {string} 活动场景的名字
     */
    currentScene () {
        const scene = this.scenes ? this.scenes.current() : null;
        return scene ? scene.name : '';
    }

    /**
     * @returns {string} 上一个场景的名字；没有则空串
     */
    previousScene () {
        return this._sceneName(this.scenes ? this.scenes.previousId : null);
    }

    /**
     * @returns {string} 入口场景的名字
     */
    entryScene () {
        return this._sceneName(this.scenes ? this.scenes.entryId : null);
    }

    /**
     * @param {object} args - 积木参数
     * @returns {*} 当前场景收到的参数值；没有则空串
     */
    getParam (args) {
        if (!this.scenes) return '';
        const key = Cast.toString(args.KEY);
        if (!this.scenes.hasParam(key)) return '';
        return this.scenes.getParam(key);
    }

    /**
     * @returns {string} 当前场景收到的全部参数，JSON 对象
     */
    getParamsJSON () {
        if (!this.scenes) return '{}';
        return JSON.stringify(this.scenes.getParams() || {});
    }

    /**
     * @returns {number} 场景数量
     */
    sceneCount () {
        return this.scenes ? this.scenes.list().length : 0;
    }

    /**
     * 序号从 1 起，和列表积木一致；越界返回空串。
     * @param {object} args - 积木参数
     * @returns {string} 场景名
     */
    sceneNameAt (args) {
        const list = this.scenes ? this.scenes.list() : [];
        const index = Math.floor(Cast.toNumber(args.INDEX));
        if (index < 1 || index > list.length) return '';
        return list[index - 1].name;
    }

    /**
     * @returns {string} 按顺序排列的全部场景名，JSON 数组
     */
    sceneNamesJSON () {
        return JSON.stringify(this._sceneItems().map(item => item.text));
    }

    /**
     * @param {object} args - 积木参数
     * @returns {boolean} 是否存在该 id 或名字的场景
     */
    sceneExists (args) {
        return Boolean(this._findScene(args.SCENE));
    }

    /**
     * @param {object} args - 积木参数
     * @returns {boolean} 该场景是否就是活动场景
     */
    isCurrent (args) {
        const scene = this._findScene(args.SCENE);
        return Boolean(scene) && scene.id === this.scenes.currentId;
    }

    /**
     * @param {object} args - 积木参数
     * @returns {boolean} 当前场景是否收到了该参数
     */
    hasParam (args) {
        if (!this.scenes) return false;
        return Boolean(this.scenes.hasParam(Cast.toString(args.KEY)));
    }

    // ------------------------------------------------------------------
    // 场景画面
    // ------------------------------------------------------------------

    /**
     * @returns {Array.<{text: string, value: string}>} 不裁切 / 按造型裁切
     */
    getViewMaskMenuItems () {
        return [
            {text: this.t('menu.noMask'), value: 'none'},
            {text: this.t('menu.mask'), value: 'mask'}
        ];
    }

    /**
     * @returns {Array.<{text: string, value: string}>} 只看画面 / 可以操作
     */
    getRunModeMenuItems () {
        return [
            {text: this.t('menu.runKeep'), value: 'keep'},
            {text: this.t('menu.runRestart'), value: 'restart'}
        ];
    }

    /**
     * @returns {Array<{text: string, value: string}>} 「只看画面 / 可以操作」
     */
    getViewInputMenuItems () {
        return [
            {text: this.t('menu.view'), value: 'view'},
            {text: this.t('menu.play'), value: 'play'}
        ];
    }

    /**
     * @returns {?object} scenes.views；管理器还没有时 null（只警告一次）
     */
    _views () {
        if (this.scenes && this.scenes.views) return this.scenes.views;
        this._hasSceneVerb('views');
        return null;
    }

    /**
     * 菜单值 -> 'view' | 'play'。它 acceptReporters，塞进来的可能是中文、1 / 0、true / false。
     * @param {*} value 参数
     * @returns {string} 输入模式
     */
    _viewInputOf (value) {
        const raw = Cast.toString(value).trim();
        const play = `${EXT_ID}.menu.play`;
        const view = `${EXT_ID}.menu.view`;
        // 两种语言的菜单字都认：作品可能是在另一种界面语言下拼出来的
        if (raw === 'play' || raw === MESSAGES['zh-cn'][play] || raw.toLowerCase() === MESSAGES.en[play]) return 'play';
        if (raw === 'view' || raw === MESSAGES['zh-cn'][view] || raw.toLowerCase() === MESSAGES.en[view] ||
            raw === '') return 'view';
        return Cast.toBoolean(raw) ? 'play' : 'view';
    }

    /**
     * @param {object} args 积木参数
     * @param {BlockUtility} util 积木工具
     */
    showSceneAsCostume (args, util) {
        const views = this._views();
        const scene = this._findScene(args.SCENE);
        if (!views || !scene || !util.target || util.target.isStage) return;
        // 要看的场景没在运行：像点了它的绿旗一样拉起来，不然画面是空的（作者多半没想到要先「运行」）
        const state = this._stateOf(scene.id);
        if (scene.id !== this.scenes.currentId && (!state || state.state !== 'live') && this._hasSceneVerb('startScene')) {
            this._startLikeFlag(scene.id);
        }
        views.show(util.target, scene.id, {
            mask: Cast.toString(args.MASK) === 'mask',
            input: this._viewInputOf(args.INPUT)
        });
    }

    /**
     * @param {object} args 积木参数
     * @param {BlockUtility} util 积木工具
     */
    setSceneViewInput (args, util) {
        const views = this._views();
        if (!views || !util.target) return;
        views.setInput(util.target, this._viewInputOf(args.INPUT));
    }

    /**
     * @param {object} args 积木参数
     * @param {BlockUtility} util 积木工具
     */
    setSceneViewCamera (args, util) {
        const views = this._views();
        if (!views || !util.target) return;
        views.setCamera(util.target, Cast.toNumber(args.X), Cast.toNumber(args.Y), Cast.toNumber(args.ZOOM) / 100);
    }

    /**
     * @param {object} args 积木参数
     * @param {BlockUtility} util 积木工具
     */
    restoreCostume (args, util) {
        const views = this._views();
        if (!views || !util.target) return;
        views.restore(util.target);
    }
}

module.exports = GandiSceneBlocks;
