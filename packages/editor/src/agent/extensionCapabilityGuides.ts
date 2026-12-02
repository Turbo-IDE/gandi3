/**
 * F11/F12 按需指南素材，供 Lead 接 get_guide/CLI 文档；本模块不安装扩展、不自动写作品。
 * rig 示例字段来自当前引擎 defaults；用前必须以编辑器 read_file 的 $fields 为准。
 * 路径里的 <scene>/<sprite> 是 list_files 返回的完整目录，不要自己拼名字或丢掉 ID 后缀。
 */
export const extensionCapabilityGuides = {
    workflow: {
        title: '任务 → 能力 → 装配 → 效果', // @i18n-ignore non-UI agent recipe / search alias data
        steps: [
            '用 list_extensions {query:"physics"}（或 camera/particle/light/中文任务词）找候选。count=0 且 catalogue.complete=false 不代表能力不存在；已知精确 ID 用 lookup_extension {extensionId:"…"}，unknown=true 保持未知。', // @i18n-ignore non-UI agent recipe / search alias data
            'add_extension {extensionId:"…"} 需要用户批准，不能把安装成功当作能力已经用于作品。超时先查 list_extensions 的 loaded 和 runner_status，不盲目重复安装。', // @i18n-ignore non-UI agent recipe / search alias data
            '安装后 get_blocks_help {query:"gandiPhysics",paged:true,offset:0,limit:100}，继续分页到结束；实际 example/inputs/fields 是该编辑器当前 schema。未查到就报告未知，不造 opcode。', // @i18n-ignore non-UI agent recipe / search alias data
            'list_files {kind:"rig"} 找当前场景和角色装配；read_file {ref:"完整路径或文件ID"} 取得 rev、content.$fields、value。没列出的节先检查相应扩展是否安装，不往虚构路径写。', // @i18n-ignore non-UI agent recipe / search alias data
            'write_file {ref:"读取的ref",content:"JSON字符串",baseRev:"读取的rev"}。单份设置和列表都整份替换：合并原 value 再写；保留已有列表条目/id，新条目不带id，遗漏条目会删除。E_REV_CONFLICT 停下重读并重新决定，不自动换 rev 重试。', // @i18n-ignore non-UI agent recipe / search alias data
            '积木页先读真实 target 的现有页，check {ref:"该页",content:"草稿DSL"}；check 不执行第三方扩展。验证后 write_file 带原 rev，再读回确认 opcode、装配和页结构。', // @i18n-ignore non-UI agent recipe / search alias data
            'run 使用默认后台舞台；read_state/assert/view 必须同 runner，若要 host-stage 明确写 runner。不要拿 host read_logs 的克隆数证明后台没有对象。view 是 renderer-only，最终还要人工看监视器、气泡和 HUD。', // @i18n-ignore non-UI agent recipe / search alias data
            '分别验证运行效果、停止/重启、上限与清理、正常保存/重开后 rig/页/真实扩展依赖仍在。临时 setup 是受控状态，不等价于玩家输入；记录 fps/frameMs，不把帧数当真实秒数。' // @i18n-ignore non-UI agent recipe / search alias data
        ],
        toolExamples: [
            {tool: 'list_extensions', args: {query: 'physics'}},
            {tool: 'lookup_extension', args: {extensionId: 'gandiPhysics'}},
            {tool: 'add_extension', args: {extensionId: 'gandiPhysics'}},
            {tool: 'get_blocks_help', args: {query: 'gandiPhysics', paged: true, offset: 0, limit: 100}},
            {tool: 'list_files', args: {kind: 'rig'}},
            {tool: 'read_file', args: {ref: '<exact-rig-ref-from-list_files>'}},
            {tool: 'write_file', args: {ref: '<exact-rig-ref-from-read_file>',
                content: '{"value":{"on":true,"type":"dynamic"}}', baseRev: '<rev-from-read_file>'}},
            {tool: 'run', args: {frames: 30, greenFlag: true, runner: 'background', read: {sprites: ['Ball']}}},
            {tool: 'run', args: {frames: 90, greenFlag: false, runner: 'background', read: {sprites: ['Ball']}}},
            {tool: 'read_state', args: {runner: 'background', sprites: ['Ball']}},
            {tool: 'view', args: {runner: 'background', width: 480, height: 360}}
        ],
        integration: '本模块尚未接入 get_guide 或 CLI cookbook；由 Lead 在共享入口选择按需展示，不塞进系统提示词。' // @i18n-ignore non-UI agent recipe / search alias data
    },
    physics: {
        title: '先做一个真实掉落体与一块静止地面', // @i18n-ignore non-UI agent recipe / search alias data
        extensionId: 'gandiPhysics',
        helpQueries: ['gandiPhysics.myValue', 'gandiPhysics.isTouching', 'gandiPhysics.setVel',
            'gandiPhysics.teleportTo', 'gandiPhysics.platformer'],
        rigExamples: [
            {path: '<scene>/stage/场景设置/场景.json', section: 'world', // @i18n-ignore non-UI agent recipe / search alias data
                value: {view: 'side'}},
            {path: '<scene>/stage/场景设置/物理世界.json', section: 'physicsWorld', // @i18n-ignore non-UI agent recipe / search alias data
                value: {gravityY: -980, boundary: 'none', clock: 'frame'}},
            {path: '<scene>/<ball>/装配/@角色/物理.json', section: 'physics', // @i18n-ignore non-UI agent recipe / search alias data
                value: {on: true, type: 'dynamic', mass: 1, friction: 0.3, restitution: 0.2}},
            {path: '<scene>/<ball>/装配/@角色/碰撞体.json', section: 'hull', // @i18n-ignore non-UI agent recipe / search alias data
                value: [{name: 'ball', on: true, source: 'circle', radius: 16}]},
            {path: '<scene>/<floor>/装配/@角色/物理.json', section: 'physics', // @i18n-ignore non-UI agent recipe / search alias data
                value: {on: true, type: 'static'}},
            {path: '<scene>/<floor>/装配/@角色/碰撞体.json', section: 'hull', // @i18n-ignore non-UI agent recipe / search alias data
                value: [{name: 'floor', on: true, source: 'box', width: 400, height: 20}]}
        ],
        steps: [
            '先准备名为 Ball/Floor 的可见角色，用读回的 sprite.json 或核心 DSL 帮助把 Ball 放 (0,100)、Floor 放 (0,-140)，造型大小与碰撞体匹配。不要一开始造60对象池或完整平台游戏。', // @i18n-ignore non-UI agent recipe / search alias data
            '依次读每份 rig，检查 $fields，合并上述 value 再 CAS 写。身体默认 on:false，必须显式 on:true；空 hull 自动按造型轮廓，不等于关闭碰撞。', // @i18n-ignore non-UI agent recipe / search alias data
            '视角在 场景.json 的 view（side 横版 | topdown 俯视 | oblique 斜俯视），光照、物理、粒子、瓦片地图共用这一个，不在物理世界.json 里。俯视和斜俯视没有向下的重力，动态角色不会往下掉。', // @i18n-ignore non-UI agent recipe / search alias data
            'gravityY 是舞台单位/秒²，负数向下；hull 的 dx/dy 是角色本地单位，dy 正值向下，与舞台 y 的方向相反。先零偏移验证，后做多个地图碰撞体。', // @i18n-ignore non-UI agent recipe / search alias data
            '物理积木都作用在「我」身上，没有对象参数：写在哪个角色的积木页里就是哪个角色。绿旗让引擎接管位置，不再每帧同时手写 integrate/gotoxy。用当前 myValue 帮助取得 x 速度 / y 速度等读数写入调试变量；跑30/120帧查 Ball.y 下降并停在地面上方约 -114，不能只查 loaded。', // @i18n-ignore non-UI agent recipe / search alias data
            '地面使用 boundary:none，确保确实撞到了静止角色而不是默认舞台地板。再测试 teleportTo 重置、接触帽子或 isTouching；菜单值以 get_blocks_help 为准。', // @i18n-ignore non-UI agent recipe / search alias data
            '第二级才改身体 type:character，并查询 platformer / isOnGround / charValue / setFeel；手感参数不要沿用手写物理的每帧单位。' // @i18n-ignore non-UI agent recipe / search alias data
        ],
        evidence: '字段来自 gandi-engine/packages/physics/src/rig.js，积木名来自 2026-10-12 重做后的 physics/src/blocks.js；效果验收尚需 Lead 在真实编辑器执行。' // @i18n-ignore non-UI agent recipe / search alias data
    },
    particles: {
        title: '给移动角色挂一个真正的火花发射器', // @i18n-ignore non-UI agent recipe / search alias data
        extensionId: 'gandiParticles',
        helpQueries: ['gandiParticles.play', 'gandiParticles.burstEmitter', 'gandiParticles.controlEmitter',
            'gandiParticles.emitterValue', 'gandiParticles.setEmitter'],
        rigExamples: [
            {path: '<scene>/<sprite>/装配/@角色/粒子.json', section: 'emitter', // @i18n-ignore non-UI agent recipe / search alias data
                value: [{name: 'spark', on: true, effect: 'sparks', when: 'always', order: 'front', amount: 100}]}
        ],
        steps: [
            '先让一个可见角色每次输入移动，再追加上述挂件（新挂件不指定id），读回生成id。不要以 pen 轨迹或角色名叫粒子替代原生效果。', // @i18n-ignore non-UI agent recipe / search alias data
            'when:"always" 是角色显示着就发，"manual" 是停着等积木（另有 moving / appear / disappear）。amount/size/color/direction/opacity 五项不写就是按效果本身；amount、size、opacity 是百分比（100 = 效果原样），不是每秒颗数。通过 $fields 确认当前允许的键。', // @i18n-ignore non-UI agent recipe / search alias data
            '运行后用 emitterValue 的帮助示例把粒子数读到变量，并截取移动前后画面，确认挂点跟随。effect 填效果 id：内置模板 fire/smoke/sparks/explosion 等（火花是 sparks，不是 spark），或作品里自己做的效果的 id，不猜。', // @i18n-ignore non-UI agent recipe / search alias data
            '第二级改 when:"manual"，查询 burstEmitter 参数后由键盘/接触事件喷出有限颗数，再查询 controlEmitter 的各个动作（以菜单为准）。停止只是不再发，飞着的放完；验证停止后存量消亡、清空后数为0。一次性的效果（爆炸、拾取）不用挂件，直接用 play / playAt 在某一点放。', // @i18n-ignore non-UI agent recipe / search alias data
            '最后才加克隆、拖尾、碰撞或与光照联动，逐级验证总数和回收。装配挂件由克隆继承，不用为每只克隆造同名发射器；积木对发射器的改动只在这次运行里生效，不写进作品。' // @i18n-ignore non-UI agent recipe / search alias data
        ],
        evidence: '字段来自 particles/src/rig.js（EMITTER_DEFAULTS），积木名来自 2026-10-12 重做后的 particles/src/blocks.js；本轮只有源码/字段验证，未宣称实际画面已验收。' // @i18n-ignore non-UI agent recipe / search alias data
    },
    lighting: {
        title: '一盏挂件灯 + 一面真正挡光的墙', // @i18n-ignore non-UI agent recipe / search alias data
        extensionId: 'gandiLighting',
        helpQueries: ['gandiLighting', 'brightness'],
        rigExamples: [
            {path: '<scene>/stage/场景设置/场景.json', section: 'world', // @i18n-ignore non-UI agent recipe / search alias data
                value: {view: 'side'}},
            {path: '<scene>/stage/场景设置/光照.json', section: 'lighting', // @i18n-ignore non-UI agent recipe / search alias data
                value: {on: true, ambientColor: '#18243a', ambientIntensity: 15, quality: 'balanced'}},
            {path: '<scene>/<player>/装配/@角色/光源.json', section: 'light', // @i18n-ignore non-UI agent recipe / search alias data
                value: [{name: 'torch', on: true, type: 'point', color: '#ffc27a', intensity: 140,
                    radius: 200, shadows: true}]},
            {path: '<scene>/<wall>/装配/@角色/材质.json', section: 'lighting', // @i18n-ignore non-UI agent recipe / search alias data
                value: {cast: 'wall', shape: 'costume', receive: 100}},
            {path: '<scene>/<hud>/装配/@角色/材质.json', section: 'lighting', // @i18n-ignore non-UI agent recipe / search alias data
                value: {receive: 0, emission: 100, cast: 'none'}}
        ],
        steps: [
            '先移动灯所在角色，确认明暗真的跟随，查询亮度读数把值写入变量；再加墙做遮挡对比，不从“灯安装了”推断玩法成立。', // @i18n-ignore non-UI agent recipe / search alias data
            '灯和粒子的颜色键都是 color。intensity、halo 是百分比（100 = 白色环境光那么亮），不是倍数。若用 shape:hull，先安装物理扩展并读真实碰撞体文件；不装物理也可先 shape:costume 验证。', // @i18n-ignore non-UI agent recipe / search alias data
            '视角在 场景.json 的 view（side | topdown | oblique），不在光照.json 里。切换灯挂件 on 时 CAS 合并整列而非删掉其它灯；查看同runner两张图和实际亮度变化，再做潜行阈值。HUD 材质 receive:0 不受光照，和相机屏幕固定是两个独立设置。', // @i18n-ignore non-UI agent recipe / search alias data
            '积木对灯和画面的改动（颜色、强度、在几秒内变成某个风格）只在这次运行里生效，停止后回到装配里存的样子；要永久改就写 rig 文件。' // @i18n-ignore non-UI agent recipe / search alias data
        ],
        evidence: '字段来自 lighting/src/rig.js（2026-10-12 重做后的 v2 数据）。' // @i18n-ignore non-UI agent recipe / search alias data
    },
    cameraHud: {
        title: '固定屏幕 HUD：unfollow，不是追随玩家', // @i18n-ignore non-UI agent recipe / search alias data
        extensionId: 'GandiKamera',
        helpQueries: ['GandiKamera.setFixedOneSprite', 'GandiKamera.setBoth', 'GandiKamera.setZoom'],
        dslExample: 'when.flagclicked(() => {\n    GandiKamera.setFixedOneSprite("__myself__", "unfollow");\n    motion.gotoxy(0, 149);\n    looks.gotofrontback("front");\n});\n',
        steps: [
            '安装后先查 help 的参数顺序和菜单；本例放 HUD 角色的积木页，__myself__ 才指 HUD。舞台页不能假装自己是该角色。', // @i18n-ignore non-UI agent recipe / search alias data
            'follow 表示该角色跟随相机的世界变换（滚屏时画面位置会变），不是“固定屏幕HUD跟着相机”。本轮实测固定HUD使用 unfollow。不要每帧再手写减相机坐标，否则双重偏移。', // @i18n-ignore non-UI agent recipe / search alias data
            '把相机在 zoom:100 时从(0,0)移到(120,0)，用同runner两张图检查HUD保持(0,149)处，世界对象移动；再测缩放、重启和重新打开。不仅断言target.x/y不变，因为显示变换不一定改target坐标。', // @i18n-ignore non-UI agent recipe / search alias data
            '气泡、原生监视器、画笔/画布可能各有自己的相机菜单，不从角色unfollow推断所有叠层固定。最终完整GUI复验，renderer-only不能证明监视器不挡HUD。' // @i18n-ignore non-UI agent recipe / search alias data
        ],
        evidence: 'DSL/opcode与unfollow结果来自本轮project-a公开读回和report F12；当前工作树无相机源bundle，不能把其实现细节或所有相机模式扩展成保证。' // @i18n-ignore non-UI agent recipe / search alias data
    }
} as const;
