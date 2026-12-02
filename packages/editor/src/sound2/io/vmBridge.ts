/*
 * sound2 和 scratch-vm 之间唯一的门。
 *
 * 别的模块一律不 import engine：VM 那边是没有类型的 JS，一旦到处 `any`，改一个
 * 字段名要满仓库找。这里把它收成一小撮有类型的函数 —— 拿 buffer、拿原始字节、
 * 写回去、新增一个声音。`src/vm/engine.ts` 对整个 GUI 做的也是这件事。
 *
 * 写回 VM 要**两样东西**：新的 AudioBuffer（正在播的立刻听到）和同一段音频的
 * WAV 字节（保存进 sb3 的是它）。后者由 io/wav.ts 编，sound2 的源数据就藏在
 * 那些字节的私有 chunk 里（设计文档 D2），所以"存回去"和"存源数据"是一件事，
 * 不是两件。
 */

import {engine} from '@/vm/engine';
import {addSoundInto} from '@/files/assets';
import type {WavChunks} from '../model/types';
import {encodeWav, encodeWavAsync} from './wav';
import {t} from '@/i18n';

// VM 是没有类型的 JS，边界上只能这样；和 src/sound/audio.ts 一致。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const targetOf = (targetId: string): Any =>
    engine.vm.runtime.getTargetById(targetId) ??
    engine.vm.runtime.scenes?.getTargetInAnyScene?.(targetId) ?? null;

/**
 * VM 自己的 AudioContext。
 *
 * 一定要复用它，不要另开一个：AudioBuffer 是绑在创建它的 context 上的，两个
 * context 之间既不能共享 buffer 也对不上时间轴。项目没跑起来时是 null。
 */
export const audioContext = (): AudioContext | null =>
    engine.vm.runtime.audioEngine?.audioContext ?? null;

/**
 * 第 index 个声音解码后的采样。
 *
 * 资源还没解码完、或者角色不存在时返回 null。
 */
export const soundBuffer = (targetId: string, index: number): AudioBuffer | null => {
    const target = targetOf(targetId);
    const sound = target?.sprite?.sounds?.[index];
    if (!sound?.soundId) {
        return null;
    }
    return target.sprite.soundBank.getSoundPlayer(sound.soundId)?.buffer ?? null;
};

/**
 * 第 index 个声音的**原始资源字节**，给 `readChunks` 用。
 *
 * 注意这不一定是 WAV —— 素材库和上传进来的可能是 MP3，`readChunks` 认得出来
 * 并且返回空。打包播放器模式下 VM 会把 asset 清成 null（`runtime.isPackaged`），
 * 那时也是 null。
 */
export const soundBytes = (targetId: string, index: number): Uint8Array | null => {
    const data = targetOf(targetId)?.sprite?.sounds?.[index]?.asset?.data;
    if (!data) {
        return null;
    }
    return data instanceof Uint8Array ? data : new Uint8Array(data);
};

/**
 * **刚加进去的那个声音**，同步读。
 *
 * `vm.addSound` 是往列表尾巴上追加的，所以最后一个就是它。要同步读是因为
 * `useSounds` 那份是 React state，要等 VM 的事件绕一圈才更新 —— 而"传进来
 * 之后马上把它放到轨道上"这件事等不了那一圈。
 *
 * @returns 序号、soundId、名字、秒数；列表是空的返回 null
 */
export const lastSound = (targetId: string): {
    index: number; soundId: string; name: string; seconds: number;
} | null => {
    const list = targetOf(targetId)?.sprite?.sounds;
    if (!list?.length) {
        return null;
    }
    const index = list.length - 1;
    const sound = list[index];
    if (!sound?.soundId) {
        return null;
    }
    const rate = sound.rate ?? 0;
    return {
        index,
        soundId: sound.soundId,
        name: sound.name ?? t('声音 {p}', {p: index + 1}),
        seconds: rate > 0 ? (sound.sampleCount ?? 0) / rate : 0
    };
};

/** 第 index 个声音在 soundBank 里的 id。采样器按 id 引用别的资源，见 D2 的例外条款。 */
export const soundIdOf = (targetId: string, index: number): string | null =>
    targetOf(targetId)?.sprite?.sounds?.[index]?.soundId ?? null;

/**
 * 第 index 个声音**对象**的 id（`sound.id`，随 sb3 保存的那个）。
 *
 * 和 `soundIdOf` 不是一回事：那个是 soundBank 里播放器的 id，只在内存里活着；
 * 这个才是 VM 按 id 找声音（`updateSoundBufferById`）、`SOUNDS_CHANGED` 事件
 * 里报的那个。编辑器记「我打开的是哪一条」记的是它 —— 序号会因为别处删掉前面
 * 一条而整体挪位，存回时写错对象。
 */
export const soundItemId = (targetId: string, index: number): string | null =>
    targetOf(targetId)?.sprite?.sounds?.[index]?.id ?? null;

/** 按对象 id 或 soundBank id 找到那条声音。两种 id 在不同地方各有用处，都认。 */
const soundByAnyId = (targetId: string, soundId: string): Any | null => {
    const list: Any[] = targetOf(targetId)?.sprite?.sounds ?? [];
    return list.find(s => s.id === soundId || s.soundId === soundId) ?? null;
};

/**
 * 一条声音属于资源库的哪个条目。
 *
 * `soundId` 收 `sound.id` 或 soundBank id 都行。没有条目（作品还没建库、打包
 * 模式）返回 null，调用方按「独用」处理就对了。
 */
export const soundLibraryId = (targetId: string, soundId: string): string | null =>
    soundByAnyId(targetId, soundId)?.libraryId ?? null;

/** 这条声音现在的 assetId（md5）。存回之后读一次，好认出别处改动。 */
export const soundAssetId = (targetId: string, soundId: string): string | null =>
    soundByAnyId(targetId, soundId)?.assetId ?? null;

/** 这条声音在列表里现在的序号，找不到（已被删）是 -1。 */
export const soundIndexOf = (targetId: string, soundId: string): number => {
    const list: Any[] = targetOf(targetId)?.sprite?.sounds ?? [];
    return list.findIndex(s => s.id === soundId || s.soundId === soundId);
};

/** 角色现在有几条声音。资源库拖进来之后靠「多了一条」认出新来的那个。 */
export const soundCount = (targetId: string): number =>
    targetOf(targetId)?.sprite?.sounds?.length ?? 0;

/** 角色的名字，舞台就叫「舞台」。拖放浮标上要写「加到 玩家」。 */
export const targetName = (targetId: string): string => {
    const target = targetOf(targetId);
    if (!target) {
        return '';
    }
    return target.isStage ? t('舞台') : String(target.getName?.() ?? '');
};

/** 资源库里一处用法：哪个角色（哪个场景）的哪条声音 / 造型。 */
export interface LibraryUsage {
    targetId: string;
    targetName: string;
    sceneId?: string;
    sceneName?: string;
    kind: 'costume' | 'sound';
    itemId: string;
    name: string;
}

/**
 * 一个条目叫什么、被几处用、都是谁在用。三选一对话框要说的话全在这儿。
 *
 * 没有资源库（打包 / 播放器模式）返回 null。只在问的那一下读一次，不是每格都读。
 */
export const libraryInfo = (
    libraryId: string
): {name: string; uses: number; usages: LibraryUsage[]} | null => {
    const library = engine.vm.library;
    if (!library) {
        return null;
    }
    return {
        name: String(library.get?.(libraryId)?.name ?? ''),
        uses: Number(library.usesOf?.(libraryId) ?? 0),
        usages: (library.usages?.(libraryId) ?? []) as LibraryUsage[]
    };
};

/**
 * 把这一个用法变成资源库里的独立副本。
 *
 * 条目被好几处共用时，编辑器存回之前问过「只改这个角色」就走这条；条目本来就
 * 只有这一处在用时 VM 什么都不做。`soundId` 是 `sound.id`。
 */
export const forkSound = (targetId: string, soundId: string): void => {
    engine.vm.forkSoundUse?.(targetId, soundId);
};

/**
 * 订阅 VM 的 `SOUNDS_CHANGED`。
 *
 * 负载是 `(targetId, [op, soundId, data])`；`data.origin` 说明是谁改的：编辑器
 * 自己存回是 `'editor'`，资源库替换 / 传播是 `'library'`。返回取消订阅的函数。
 */
export const onSoundsChanged = (
    fn: (targetId: string, change: [string, string, Any?]) => void
): (() => void) => {
    const runtime = engine.vm.runtime;
    runtime.on('SOUNDS_CHANGED', fn);
    return () => {
        runtime.off('SOUNDS_CHANGED', fn);
    };
};

/**
 * 按 soundId 取采样。
 *
 * 采样器的音区存的是 soundId 而不是序号 —— 序号会因为删掉前面一个声音而整体
 * 挪位，id 不会。
 */
export const bufferBySoundId = (targetId: string, soundId: string): AudioBuffer | null =>
    targetOf(targetId)?.sprite?.soundBank?.getSoundPlayer(soundId)?.buffer ?? null;

/**
 * 把改过的声音交还给 VM，连同它的源数据。
 *
 * **和契约第 3 节的签名不同：这里返回 Promise**。带 chunks 时要 gzip，没有同步
 * 的办法；调用方不 await 也能用（写回照样会发生），但想在写完之后刷新界面就得
 * await。不带 chunks 时走同步编码，VM 在本次调用内就更新完了。
 *
 * 按 `sound.id` 定位，不按序号：编码那一步是异步的，等它回来时资源面板可能已经
 * 在别的面板里删掉了前面一条，序号指到别人头上。声音已经不在了 VM 会
 * throw「声音已被删除」，原样抛给调用方。
 *
 * `propagate`：条目被别的角色共用时，`true` 让所有用法一起换（「全部更新」），
 * `false`（缺省）让这一个用法变成独立副本（「只改这个角色」）。只有一处在用时
 * 两者没有区别。
 */
export const storeSound = async (
    targetId: string,
    soundId: string,
    buffer: AudioBuffer,
    chunks?: WavChunks,
    options: {propagate?: boolean} = {}
): Promise<void> => {
    const bytes = chunks ? await encodeWavAsync(buffer, chunks) : encodeWav(buffer);
    if (!targetOf(targetId)) {
        const scenes = engine.vm.runtime.scenes;
        const scene = scenes?.scenes?.find((entry: Any) => entry.targetIds?.includes(targetId));
        if (!scene) throw new Error(t('声音已被删除'));
        const {collabSync} = await import('@/collab/session');
        const sync = collabSync();
        if (sync && !sync.doc.getMap('targets').has(targetId)) throw new Error(t('声音已被删除'));
        await sync?.prepareUnloadedAssets(scene.id);
        if (sync) {
            const serialized = JSON.parse(engine.vm.toJSON()).scenes?.find((entry: Any) => entry.id === scene.id);
            if (serialized?.targets) {
                scene.json = JSON.stringify(serialized);
                scene.targetIds = serialized.targets.map((target: Any) => target.id);
            }
        }
        await scenes.loadScene(scene.id);
        if (!targetOf(targetId)) throw new Error(t('声音已被删除'));
    }
    engine.vm.updateSoundBufferById(
        targetId, soundId, buffer, bytes, {propagate: !!options.propagate}
    );
};

/**
 * 新增一个声音，返回它在角色声音列表里的序号。
 *
 * 走的是和上传、录音完全一样的路：字节先进 storage 换一个 assetId，再把描述对象
 * 交给 `vm.addSound`（它负责解码、放进 soundBank、通知界面）。名字可能被 VM 改掉
 * （重名会自动加后缀），所以序号要回头去列表里找，不能想当然。
 *
 * `folder` 是要落进的文件夹，见 `addSoundInto`；不给就按 VM 的默认规则放。
 */
export const addSound = async (
    targetId: string,
    name: string,
    buffer: AudioBuffer,
    chunks?: WavChunks,
    folder = ''
): Promise<number> => {
    const bytes = chunks ? await encodeWavAsync(buffer, chunks) : encodeWav(buffer);
    const storage = engine.storage;
    // 最后一个参数是"顺便算 md5"，资源就是靠它认身份的。
    const asset = storage.createAsset(storage.AssetType.Sound, 'wav', bytes, null, true);
    const vmSound: Any = {
        name,
        dataFormat: 'wav',
        asset,
        md5: `${asset.assetId}.wav`,
        assetId: asset.assetId
    };
    return addSoundInto(vmSound, targetId, folder);
};

/* ======================================================================
 * 只存乐谱，不渲染音频
 * ==================================================================== */

/**
 * 一段"还没渲染"的占位音频：**一帧静音**。
 *
 * 乐谱是我们的工程文件，它本身就该能存进 sb3 —— 而 Scratch 的资源必须是一个
 * 能播的音频文件，所以拿一帧静音当壳，真正的内容在后面挂着的 `gsco` 数据块里。
 *
 * 一帧是刻意的：`audio/render.ts` 渲出来的音频结尾一定留了两秒尾巴，所以
 * **长度 ≤ 1 帧 ⟺ 还没渲染**，不用另外加标记字段，也不会和"整首都是静音的曲子"
 * 混淆（那种也有两秒尾巴）。
 */
export const placeholderAudio = (): AudioBuffer =>
    new AudioBuffer({length: 1, numberOfChannels: 1, sampleRate: 44100});

/** 这条音频是不是占位（乐谱存了但还没渲染）。 */
export const isPlaceholder = (buffer: AudioBuffer | null): boolean =>
    !!buffer && buffer.length <= 1;
