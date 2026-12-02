/**
 * 打开 TurboWarp 作品时，把它引用的扩展换成 Gandi 扩展库里的同一个。
 *
 * TurboWarp 作品把扩展写成一条 `https://extensions.turbowarp.org/...` 的地址，打开时
 * 照着地址去装。这些实现是按 TurboWarp 写的，有相当一部分在 Gandi 里跑不起来 —— 它们
 * 伸手去拿 TurboWarp 渲染器的内部字段，或者等自己的依赖下载完再注册：
 *
 *   - `text`（艺术字）：`Cannot read properties of undefined (reading 'gl')`
 *   - `griffpatch`（Box2D 物理引擎）：`call extensions.register too late`
 *   - `xeltallivclipblend`（裁剪与混合）：`reading '_drawThese'`
 *
 * 而这三个 Gandi 扩展库里都有移植版，积木一块不少。所以导入时把地址那条路断掉，改用
 * 库里的 id —— 装得上、能跑，也跟着 Gandi 一起更新。
 *
 * **只做单向。** 转换发生在反序列化之前，存回去写的就是 Gandi 的 id，不往回换。
 *
 * 换与不换有两条硬规矩：
 *
 *   - 地址得是 turbowarp.org 的。自己从别处装的扩展哪怕 id 撞上了也不动它。
 *   - 目标 id 得是 Gandi 真认得的（扩展库里的官方扩展，或者 VM 自带的那几个）。认不得
 *     就原样留着走地址那条路 —— 换了反而会从「能装上」变成「扩展不存在」，那是整个
 *     作品都打不开的错。
 */

import {loadExtensionServices} from '@/extensions/services';
import {toast} from '@/ui/toast';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

/**
 * id 不一样的那几个：TurboWarp 的 id → Gandi 扩展库的 id。
 *
 * 大多数扩展两边 id 是一样的（Gandi 移植时留了作者原本的 id），那些不用写在这儿 ——
 * 下面的通用规则自己认得出来。这张表只管改过名的。
 *
 * **每一条都要在 Gandi 里真装一遍、对过积木 id 再往上加。** 指错了比不指更糟：积木会
 * 变成一排白块，而且是在用户的作品里。
 */
const ALIAS: Record<string, string> = {
    // griffpatch 的 Box2D 物理引擎，Gandi 那份叫「物理引擎」。
    griffpatch: 'box2d',
    // -SIPC- 的控制台。
    sipcconsole: 'Consoles',
    // 0832 的 rxFS2。注意不是 `Project0832`，那是同一个作者的另一个扩展，没有这些积木。
    '0832rxfs2': 'rxfs'
};

/** 扩展表最多等这么久。等不到就按「没有扩展库」处理，作品照常打开。 */
const WAIT_MS = 8000;

/** 这条地址是 TurboWarp 的吗。 */
const fromTurboWarp = (url: unknown): boolean => {
    if (typeof url !== 'string') {
        return false;
    }
    try {
        return /(^|\.)turbowarp\.org$/i.test(new URL(url).hostname);
    } catch {
        return false;
    }
};

/** 这个 id Gandi 认得吗。 */
const knownHere = (manager: Any, id: string): boolean =>
    Boolean(manager?._officialExtensionInfo?.[id] ?? manager?.builtinExtensions?.[id]);

/**
 * 把一串积木里的 opcode 前缀换掉。
 *
 * `blocks` 里除了积木对象还有「压缩过的」数组（变量、列表那种一格就是一个数组），
 * 跳过它们。
 * @param targets 一批角色。
 * @param rename 旧 id → 新 id。
 */
const renameInTargets = (targets: Any[], rename: Map<string, string>): void => {
    for (const target of targets ?? []) {
        for (const block of Object.values(target?.blocks ?? {}) as Any[]) {
            if (!block || typeof block !== 'object' || Array.isArray(block)) {
                continue;
            }
            if (typeof block.opcode === 'string') {
                block.opcode = swapPrefix(block.opcode, rename);
            }
        }
    }
};

/**
 * `扩展id_积木id` 里的前半截换成新 id。
 * @param opcode 原来的 opcode。
 * @param rename 旧 id → 新 id。
 * @return 换过的 opcode；不在表里就原样退回。
 */
const swapPrefix = (opcode: string, rename: Map<string, string>): string => {
    // 扩展 id 自己可以带下划线：取表里最长的、后面紧跟下划线的那个旧 id
    let best = '';
    for (const id of rename.keys()) {
        if (id.length > best.length && opcode.length > id.length && opcode.startsWith(`${id}_`)) best = id;
    }
    const to = best ? rename.get(best) : undefined;
    return to ? to + opcode.slice(best.length) : opcode;
};

/**
 * 把作品里能换的扩展换成扩展库里的那一份。**就地改** `json`。
 * @param json 反序列化之前的作品 JSON。
 * @param manager VM 的扩展管理器，用来问「这个 id 认得吗」。
 * @return 换掉的那几个，`from` 是作品里原本写的 id。
 */
export const gandifyExtensions = (
    json: Any, manager: Any
): Array<{from: string; to: string}> => {
    const urls = json?.extensionURLs;
    if (!urls || typeof urls !== 'object') {
        return [];
    }
    const done: Array<{from: string; to: string}> = [];
    const rename = new Map<string, string>();
    for (const [id, url] of Object.entries(urls)) {
        if (!fromTurboWarp(url)) {
            continue;
        }
        const to = ALIAS[id] ?? id;
        if (!knownHere(manager, to)) {
            continue;
        }
        delete urls[id];
        done.push({from: id, to});
        if (to !== id) {
            rename.set(id, to);
        }
    }
    if (!done.length) {
        return [];
    }
    // 用到的扩展那张单子：换过名的改名，顺序不动。
    if (Array.isArray(json.extensions)) {
        json.extensions = json.extensions.map((id: string) => rename.get(id) ?? id);
    }
    if (json.extensionEnvs && typeof json.extensionEnvs === 'object') {
        for (const [from, to] of rename) {
            if (from in json.extensionEnvs) {
                json.extensionEnvs[to] = json.extensionEnvs[from];
                delete json.extensionEnvs[from];
            }
        }
    }
    if (rename.size) {
        renameInTargets(json.targets, rename);
        // 多场景作品：休眠场景各带一份角色。
        for (const scene of json.scenes ?? []) {
            renameInTargets(scene?.targets, rename);
        }
        for (const monitor of json.monitors ?? []) {
            if (monitor && typeof monitor.opcode === 'string') {
                monitor.opcode = swapPrefix(monitor.opcode, rename);
            }
        }
    }
    return done;
};

/**
 * 装上去：每次反序列化作品之前先过一遍。
 *
 * 挂在 `deserializeProject` 上而不是 `loadProject` 上，因为这一层拿到的已经是解析好的
 * JSON —— 装在外面就得把 sb3 解压、改完再压回去。
 * @param vm 要装的那个 VM。
 */
export const installTurboWarpCompat = (vm: Any): void => {
    const inner = vm.deserializeProject.bind(vm);
    vm.deserializeProject = async (json: Any, ...rest: Any[]): Promise<Any> => {
        const manager = vm.extensionManager;
        /*
         * 扩展表是异步拉的，而作品可以在它到之前就打开（见 engine 的
         * warmExtensionServices）。表没到就问不出「这个 id 认得吗」，所以这里等一下 ——
         * 但只等这么久，拉不到照样打开，那时候什么都不换，跟没装这一层一样。
         */
        try {
            await Promise.race([
                loadExtensionServices(manager),
                new Promise(done => setTimeout(done, WAIT_MS))
            ]);
            const done = gandifyExtensions(json, manager);
            if (done.length) {
                console.info('[TurboWarp 兼容] 换成扩展库里的版本：',
                    done.map(one => (one.from === one.to ? one.to : `${one.from}→${one.to}`)).join('、'));
                toast.info(`${done.length} 个扩展换成了扩展库里的版本`);
            }
        } catch (err) {
            // 换不成不能拦住作品打开：原样交给 VM，它照着地址装，跟以前一个样。
            console.warn('[TurboWarp 兼容] 这次没换成：', err);
        }
        return inner(json, ...rest);
    };
};
