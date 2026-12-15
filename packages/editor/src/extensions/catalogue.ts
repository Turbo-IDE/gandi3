import musicIcon from './library/music/music.png';
import musicInset from './library/music/music-small.svg';
import penIcon from './library/pen/pen.png';
import penInset from './library/pen/pen-small.svg';
import videoSensingIcon from './library/videoSensing/video-sensing.png';
import videoSensingInset from './library/videoSensing/video-sensing-small.svg';
import text2speechIcon from './library/text2speech/text2speech.png';
import text2speechInset from './library/text2speech/text2speech-small.svg';
import translateIcon from './library/translate/translate.png';
import translateInset from './library/translate/translate-small.png';
import makeymakeyIcon from './library/makeymakey/makeymakey.png';
import makeymakeyInset from './library/makeymakey/makeymakey-small.svg';
import microbitIcon from './library/microbit/microbit.png';
import microbitInset from './library/microbit/microbit-small.svg';
import ev3Icon from './library/ev3/ev3.png';
import ev3Inset from './library/ev3/ev3-small.svg';
import boostIcon from './library/boost/boost.png';
import boostInset from './library/boost/boost-small.svg';
import wedo2Icon from './library/wedo2/wedo.png';
import wedo2Inset from './library/wedo2/wedo-small.svg';
import gdxforIcon from './library/gdxfor/gdxfor.png';
import gdxforInset from './library/gdxfor/gdxfor-small.svg';
import gandiSceneIcon from './library/gandiScene/gandiScene.svg';
import gandiSceneInset from './library/gandiScene/gandiScene-small.svg';
import gandiTilemapIcon from './library/gandiTilemap/gandiTilemap.svg';
import gandiTilemapInset from './library/gandiTilemap/gandiTilemap-small.svg';
import gandiAnimationIcon from './library/gandiAnimation/gandiAnimation.svg';
import gandiAnimationInset from './library/gandiAnimation/gandiAnimation-small.svg';
import gandiInputIcon from './library/gandiInput/gandiInput.svg';
import gandiInputInset from './library/gandiInput/gandiInput-small.svg';
import gandiLightingIcon from './library/gandiLighting/gandiLighting.svg';
import gandiLightingInset from './library/gandiLighting/gandiLighting-small.svg';
import gandiParticlesIcon from './library/gandiParticles/gandiParticles.svg';
import gandiParticlesInset from './library/gandiParticles/gandiParticles-small.svg';
import gandiPhysicsIcon from './library/gandiPhysics/gandiPhysics.svg';
import gandiPhysicsInset from './library/gandiPhysics/gandiPhysics-small.svg';
import gandiKameraIcon from './library/gandiKamera/gandiKamera.svg';
import interpolationIcon from './library/interpolation/interpolation.svg';
import interpolationInset from './library/interpolation/interpolation-small.svg';
import customCover from './library/custom/cover.jpg';
import {tm} from '@/i18n';
import {assetUrl} from '@/embed/assetBase';

/**
 * The extensions the library offers.
 *
 * Three sources end up in one list:
 *
 *   - these, which are compiled into the VM and always available;
 *   - Gandi's official ones, which arrive from an extension service over the
 *     network -- the VM fetches and describes them, and they appear here as
 *     soon as it says so (see `officialEntries`);
 *   - whatever the user loads from a URL, which the VM likewise remembers.
 *
 * Entries carry what the cards need to say: who made it, whether it wants
 * Bluetooth or a network, and where to read more.
 */

/**
 * The categories Gandi 2.0 sorts extensions into.  An extension states its own
 * in `tags`; the first one is the category it files under.
 */
export type ExtensionTag =
    | 'scratch' | 'gandi' | 'developer' | 'custom' | 'developing' | 'experimental';

export interface ExtensionEntry {
    id: string;
    name: string;
    description: string;
    /** The card's picture. */
    iconURL: string;
    /** The small mark shown over it. */
    insetIconURL?: string;
    collaborator?: string;
    /**
     * 署名（可能不止一个人），带各自的主页。
     *
     * 官方扩展表里就是这个形状（`collaboratorList`）：一条 `{collaborator, collaboratorURL}`。
     * 有主页的署名在卡片上是可以点进去的链接；没有的就是一行字。
     */
    collaborators?: Array<{name: string; url?: string}>;
    bluetoothRequired?: boolean;
    internetConnectionRequired?: boolean;
    helpLink?: string;
    tag: ExtensionTag;
    /** For the load-from-URL card, which has no id until one is typed. */
    promptForUrl?: boolean;
    /** Where a URL-loaded extension came from. */
    extensionURL?: string;
    /** Documentation, if the extension names any. */
    docURL?: string;
    /**
     * Not for the library.
     *
     * Gandi's own bundle ships a handful of extensions that are not meant to be
     * browsed: verification rigs, block containers marked 「非专业人员请勿打开」,
     * things half-built.  They are still real extensions -- a project that
     * already uses one has to keep working -- so they are loaded and listed by
     * the VM as usual and only kept out of the shelf.  The flag is the
     * extension's own `onlyVisibleOnShortcut`; see `read` in ./library.
     */
    hidden?: boolean;
}

// VM 只认绝对地址（http / https / data）；相对的 /engine/… 会被当成扩展 id 去找，报「Extension not found」
const ENGINE_BASE = assetUrl('engine/');

// kukemc 的署名：引擎三件套和场景、插值、地图都用它。
const KUKEMC = {name: 'kukemc', url: 'https://github.com/kukemc'};

/* 引擎三件套的署名。 */
const ENGINE_AUTHORS = [
    {name: tm('白猫'), url: 'https://github.com/little-starts'},
    KUKEMC
];

export const ENGINE_EXTENSIONS: ExtensionEntry[] = [
    {
        id: 'gandiLighting',
        name: tm('光照'),
        description: tm('点光、聚光、日月光，支持软阴影与法线贴图，适用于横版和俯视。光源装配在物体上，克隆体自动继承。'),
        iconURL: gandiLightingIcon,
        insetIconURL: gandiLightingInset,
        collaborator: tm('白猫'),
        collaborators: ENGINE_AUTHORS,
        tag: 'gandi',
        extensionURL: `${ENGINE_BASE}gandi-lighting.js`
    },
    {
        id: 'gandiParticles',
        name: tm('粒子'),
        description: tm('发射器、拖尾、弹幕，可与光照联动。发射器装配在物体上。'),
        iconURL: gandiParticlesIcon,
        insetIconURL: gandiParticlesInset,
        collaborator: tm('白猫'),
        collaborators: ENGINE_AUTHORS,
        tag: 'gandi',
        extensionURL: `${ENGINE_BASE}gandi-particles.js`
    },
    {
        id: 'gandiPhysics',
        name: tm('物理'),
        description: tm('刚体、关节、液体、软体、绳。碰撞体装配在物体上。'),
        iconURL: gandiPhysicsIcon,
        insetIconURL: gandiPhysicsInset,
        collaborator: tm('白猫'),
        collaborators: ENGINE_AUTHORS,
        tag: 'gandi',
        extensionURL: `${ENGINE_BASE}gandi-physics.js`
    },
    {
        id: 'GandiKamera',
        name: tm('G-Kamera v0.2'),
        description: tm('本地兼容实现：相机移动、跟随、缩放、边界和文件夹工具。'),
        iconURL: gandiKameraIcon,
        insetIconURL: gandiKameraIcon,
        collaborators: [
            {name: 'Shawn', url: 'https://www.ccw.site/student/59fff36eefd0bf7679686631'},
            {name: 'DT'}
        ],
        docURL: 'https://getgandi.com/extensions/g-kamera',
        tag: 'gandi',
        extensionURL: `${ENGINE_BASE}gandi-kamera.js`
    }
];

/**
 * Official-service extensions this deployment keeps off the shelf because
 * their core feature needs a CCW backend: they fetch a ccw.site/cocrea.world
 * endpoint directly, or they read a host out of
 * `ccwAPI.getOnlineExtensionsConfig().hosts` / a service API out of
 * `ccwAPI` and stop working without it (cloud DB, MMO/voice rooms, AI host,
 * achievements/leaderboard, economy, CCW community/user/coins).
 *
 * This is a display filter only (see `read` in ./library): the bundle stays
 * intact and the VM registry keeps every id, so a project that already uses
 * one of these still opens and runs whatever works without its backend.
 * Audited chunk-by-chunk against the mirrored service bundle
 * (scripts/sync-extension-service.mjs); re-audit on every re-sync.
 * Extensions that merely link to ccw.site docs, or only use ccwAPI in a
 * guarded/optional way (guest fallback, optional media list, desktop-local
 * project UUID), are deliberately NOT here.
 */
export const CCW_DEPENDENT_EXTENSIONS: Record<string, string> = {
    CCWData: 'cloud DB via ccwAPI hosts.cloudDBHost',
    CCWMMO: 'multiplayer rooms via ccwAPI hosts.mmoHost',
    GandiAIHub: 'AI calls via ccwAPI hosts.gandiMainHost',
    WitCatGameVoice: 'voice rooms via ccwAPI hosts.gandiMainHost',
    GandiAchievementAndLeaderboard: 'achievements/leaderboard via host service api',
    GandiEconomy: 'economy/smart contracts via host service api',
    community: 'CCW community/user/coins/likes via ccwAPI',
    cocreaFetch: 'hard-coded fetch to api.cocrea.world',
    moreSensing: 'cloud-time block fetches community-web.ccw.site/base/dateTime'
};

export const BUILTIN: ExtensionEntry[] = [
    {
        id: 'music',
        name: tm('音乐'),
        description: tm('演奏乐器和鼓。'),
        iconURL: musicIcon,
        insetIconURL: musicInset,
        tag: 'scratch'
    },
    {
        id: 'pen',
        name: tm('画笔'),
        description: tm('让你的角色画画。'),
        iconURL: penIcon,
        insetIconURL: penInset,
        tag: 'scratch'
    },
    {
        id: 'videoSensing',
        name: tm('视频侦测'),
        description: tm('用摄像头侦测动作。'),
        iconURL: videoSensingIcon,
        insetIconURL: videoSensingInset,
        internetConnectionRequired: true,
        tag: 'scratch'
    },
    {
        id: 'text2speech',
        name: tm('文字朗读'),
        description: tm('让你的作品开口说话。'),
        iconURL: text2speechIcon,
        insetIconURL: text2speechInset,
        collaborator: 'Amazon Web Services',
        internetConnectionRequired: true,
        tag: 'scratch'
    },
    {
        id: 'translate',
        name: tm('翻译'),
        description: tm('将文字翻译为多种语言。'),
        iconURL: translateIcon,
        insetIconURL: translateInset,
        collaborator: 'Google',
        internetConnectionRequired: true,
        tag: 'scratch'
    },
    {
        id: 'makeymakey',
        name: 'Makey Makey',
        description: tm('把任何东西变成按键。'),
        iconURL: makeymakeyIcon,
        insetIconURL: makeymakeyInset,
        collaborator: 'JoyLabz',
        tag: 'scratch'
    },
    {
        id: 'microbit',
        name: 'micro:bit',
        description: tm('将你的作品与世界相连。'),
        iconURL: microbitIcon,
        insetIconURL: microbitInset,
        collaborator: 'micro:bit',
        bluetoothRequired: true,
        internetConnectionRequired: true,
        helpLink: 'https://scratch.mit.edu/microbit',
        tag: 'scratch'
    },
    {
        id: 'ev3',
        name: 'LEGO MINDSTORMS EV3',
        description: tm('制作互动机器人等。'),
        iconURL: ev3Icon,
        insetIconURL: ev3Inset,
        collaborator: 'LEGO',
        bluetoothRequired: true,
        internetConnectionRequired: true,
        helpLink: 'https://scratch.mit.edu/ev3',
        tag: 'scratch'
    },
    {
        id: 'boost',
        name: 'LEGO BOOST',
        description: tm('让机器人动起来。'),
        iconURL: boostIcon,
        insetIconURL: boostInset,
        collaborator: 'LEGO',
        bluetoothRequired: true,
        internetConnectionRequired: true,
        helpLink: 'https://scratch.mit.edu/boost',
        tag: 'scratch'
    },
    {
        id: 'wedo2',
        name: 'LEGO Education WeDo 2.0',
        description: tm('用马达和传感器搭建。'),
        iconURL: wedo2Icon,
        insetIconURL: wedo2Inset,
        collaborator: 'LEGO',
        bluetoothRequired: true,
        internetConnectionRequired: true,
        helpLink: 'https://scratch.mit.edu/wedo',
        tag: 'scratch'
    },
    {
        id: 'gdxfor',
        name: tm('Go Direct 力与加速度'),
        description: tm('感受推、拉、运动和旋转。'),
        iconURL: gdxforIcon,
        insetIconURL: gdxforInset,
        collaborator: 'Vernier',
        bluetoothRequired: true,
        internetConnectionRequired: true,
        helpLink: 'https://scratch.mit.edu/vernier',
        tag: 'scratch'
    },
    /*
     * 场景是 VM 内置的（scratch-vm 的 gandiScene），新建第二个场景时会自动装上；
     * 列在这里是让人在只有一个场景时也能先把积木拿出来用。
     */
    {
        id: 'gandiScene',
        name: tm('场景'),
        description: tm('将作品分为多个场景，支持切换、传参和跨场景广播。'),
        iconURL: gandiSceneIcon,
        insetIconURL: gandiSceneInset,
        docURL: 'https://gandi.kuke.ink/docs/scenes',
        collaborator: 'kukemc',
        collaborators: [KUKEMC],
        tag: 'gandi'
    },
    /*
     * 补帧（动画插值）不是扩展，是引擎自带的一类积木，跟着作品设置里的「动画插值」出现。
     * 列在这里是为了在扩展库里找得到：「添加」= 打开那个设置（积木栏随之出现「插值」类别），
     * 作品里还在用这些积木时卸不掉。见 library.ts 的 install / uninstall。
     */
    {
        id: 'interpolation',
        name: tm('插值'),
        description: tm('使角色的位移、转向、大小和特效在帧与帧之间平滑过渡，并可指定哪些变化直接切换。同时提供「项目帧率」。'),
        iconURL: interpolationIcon,
        insetIconURL: interpolationInset,
        docURL: 'https://gandi.kuke.ink/docs/interpolation.html',
        collaborator: 'kukemc',
        collaborators: [KUKEMC],
        tag: 'gandi'
    },
    /*
     * 瓦片地图也是内置的（scratch-vm 的 gandiTilemap）：地图本身是角色的一部分，不装这个也能画、
     * 能碰、能存；它只提供积木。作品里有了地图会自动装上。
     */
    {
        id: 'gandiTilemap',
        name: tm('地图'),
        description: tm('瓦片地图积木：读写格子、按标志判断碰撞对象、切换地图、调整图层。地图在「地图」页中绘制。'),
        iconURL: gandiTilemapIcon,
        insetIconURL: gandiTilemapInset,
        docURL: 'https://gandi.kuke.ink/docs/tilemap.html',
        collaborator: 'kukemc',
        collaborators: [KUKEMC],
        tag: 'gandi'
    },
    /*
     * 动画也是内置的（scratch-vm 的 gandiAnimation）：片段和动画机存在角色的引擎存档里，不装这个也能在
     * 装配的「动画」页里配、作品里照样跑；它只提供积木。作品里有动画数据会自动装上。
     */
    {
        id: 'gandiAnimation',
        name: tm('动画'),
        description: tm('帧动画积木：播放片段、设动画机参数、按状态和事件触发脚本。片段和动画机在装配的「动画」页中配置。'),
        iconURL: gandiAnimationIcon,
        insetIconURL: gandiAnimationInset,
        docURL: 'https://gandi.kuke.ink/docs/animation.html',
        collaborator: 'kukemc',
        collaborators: [KUKEMC],
        tag: 'gandi'
    },
    /*
     * 输入也是内置的（scratch-vm 的 gandiInput）：动作、按键组、绑定在 runtime.input 里，
     * 作品没改过就用自带的一套默认动作；装上它才开始读键盘和手柄。
     */
    {
        id: 'gandiInput',
        name: tm('输入'),
        description: tm('按动作读输入：一套脚本同时支持键盘、鼠标和手柄，支持按键组、组合键和玩家改键，键位配置可导出为 JSON 自行保存。'),
        iconURL: gandiInputIcon,
        insetIconURL: gandiInputInset,
        collaborator: 'kukemc',
        collaborators: [KUKEMC],
        tag: 'gandi'
    },
    /*
     * 引擎层的三个扩展。
     *
     * 产物在 public/engine/ 下（gandi-engine 仓库 npm run build 打出来再拷过来）。
     * 一个文件两边装：VM 拿积木，编辑器那一半（装配工具、检查器分节）由脚本自己
     * 交给 window.__gandi3Engine。
     */
    ...ENGINE_EXTENSIONS
];

/** 问用户要一个地址或 id，而不是加载某个已知的扩展。 */
export const FROM_URL: ExtensionEntry = {
    id: '',
    name: tm('自定义扩展'),
    description: tm('按网址加载扩展。'),
    iconURL: customCover,
    internetConnectionRequired: true,
    promptForUrl: true,
    tag: 'custom'
};
