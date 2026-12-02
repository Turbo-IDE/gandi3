/**
 * The assets the editor cannot open without, carried rather than fetched.
 *
 * A new project is a stage with `backdrop1` on it and Moo standing on it; a new
 * sprite is an empty costume, which is `backdrop1`'s bytes again (Scratch does
 * the same).  The cat is carried for the projects that still name it.  None of
 * the three is in the .sb3 -- they are named by md5
 * like any other asset -- so each was a network round trip on the actions a
 * user takes most often, and the first two happen before the editor has
 * finished starting.  Together they are 20 KB: smaller than the requests that
 * fetched them.
 *
 * They go into storage's builtin helper, which is the first place `load` looks
 * and the only one that answers without a promise on the wire.  The ids are the
 * real md5s of these exact bytes -- checked, not assumed -- so a project that
 * names them, one saved elsewhere or one made here, finds them already in hand.
 * Anything else still goes to the network as before; see assetHosts.
 */

import catA from './cat-a.svg?raw';
import backdrop1 from './backdrop1.svg?raw';
import moo from './moo.svg?raw';
import {tm} from '@/i18n';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

interface BuiltinAsset {
    /** The md5 of the bytes below, which is the id every project uses. */
    id: string;
    ext: string;
    svg: string;
}

/** `costume1` of a new sprite, `backdrop1` of a new project, and Moo. */
const BUILTIN: BuiltinAsset[] = [
    {id: 'bcf454acf82e4504149f7ffe07081dbc', ext: 'svg', svg: catA},
    {id: 'cd21514d0531fdffb22204e0ec5ed84a', ext: 'svg', svg: backdrop1},
    {id: '3b9d82418377858b9d35a52c3f95f47c', ext: 'svg', svg: moo}
];

/** Scratch 的猫。新角色不再用它（见下面的 BLANK_COSTUME），留着给还引用它的地方。 */
export const CAT_COSTUME = {
    name: tm('造型1'),
    dataFormat: 'svg',
    assetId: BUILTIN[0].id,
    md5ext: `${BUILTIN[0].id}.svg`,
    rotationCenterX: 48,
    rotationCenterY: 50
};

/**
 * 空白造型：「画一个新角色」「空白角色」新建出来的那一张，见 vm/sprites。
 *
 * 和原版 Scratch 的 `emptyCostume` 一样：字节就是下面 backdrop1 那张 2×2 的空 SVG
 * （viewBox 从 -1 起，所以旋转中心 (0, 0) 正好在图中间），不发任何请求。
 */
export const BLANK_COSTUME = {
    name: tm('造型1'),
    dataFormat: 'svg',
    assetId: BUILTIN[1].id,
    md5ext: `${BUILTIN[1].id}.svg`,
    bitmapResolution: 1,
    rotationCenterX: 0,
    rotationCenterY: 0
};

/** The empty backdrop, as a new project's only one; see vm/engine. */
export const DEFAULT_BACKDROP = {
    name: 'backdrop1',
    dataFormat: 'svg',
    assetId: BUILTIN[1].id,
    md5ext: `${BUILTIN[1].id}.svg`,
    rotationCenterX: 240,
    rotationCenterY: 180
};

/**
 * Moo：Gandi 2.0 新作品里站在舞台上的那个形象。
 *
 * 旋转中心是 122.27 × 198.79 那张图的正中，抄的是 Gandi 2.0 自己的默认工程
 * （`gandi-gui/src/@xigua/lib/default-project/project-data.js`），不是估的。
 */
export const MOO_COSTUME = {
    name: tm('造型1'),
    dataFormat: 'svg',
    assetId: BUILTIN[2].id,
    md5ext: `${BUILTIN[2].id}.svg`,
    bitmapResolution: 1,
    rotationCenterX: 61.086482371673526,
    rotationCenterY: 99.39553372576503
};

/**
 * 新作品自带的那个角色。
 *
 * 空舞台配一个空角色栏，等于每次新建都得先点一下「加角色」才能开始动手 ——
 * 而一个作品几乎不可能只有舞台。Scratch 给一只猫，Gandi 2.0 换成了 Moo，这里
 * 跟 2.0 走：同一个 assetId、同一个旋转中心，2.0 存的作品拿到这里、这里存的
 * 拿回 2.0，指的都是同一张图。
 *
 * 名字是「角色1」而不是「Moo」—— 2.0 也是这么叫的（`messages.sprite`），Moo
 * 是这个形象的名字，不是这个角色的名字。
 *
 * 造型的字节内联在上面，所以新建作品一次网络请求都不发；存进 .sb3 之后它只是
 * 个普通的 md5 引用，别的编辑器照样打得开。
 */
export const DEFAULT_SPRITE = {
    name: tm('角色1'),
    isStage: false,
    x: 0,
    y: 0,
    size: 100,
    direction: 90,
    visible: true,
    draggable: false,
    rotationStyle: 'all around',
    currentCostume: 0,
    costumes: [MOO_COSTUME],
    sounds: [],
    blocks: {},
    variables: {},
    lists: {},
    broadcasts: {},
    comments: {},
    volume: 100,
    layerOrder: 1
};

/**
 * Put them in storage, under the ids projects name them by.
 *
 * @param storage The ScratchStorage the VM is using.
 */
export const cacheBuiltinAssets = (storage: Any): void => {
    const encoder = new TextEncoder();
    for (const asset of BUILTIN) {
        storage.builtinHelper._store(
            storage.AssetType.ImageVector,
            storage.DataFormat.SVG,
            encoder.encode(asset.svg),
            asset.id
        );
    }
};
