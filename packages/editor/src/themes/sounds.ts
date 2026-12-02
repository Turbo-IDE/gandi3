/**
 * 主题里的音效。
 *
 * 一套主题可以给编辑器的几个时刻各配一段声音：积木接上、删除、拿起、放下，点绿旗、
 * 点停止，保存，出错，撤销、重做，切换角色。全部**默认没有**：主题里没配的那一刻
 * 就安静，内置的十一套一段都不带。积木接上和删除这两个原本由积木库自己放
 * click.wav / delete.wav，主题配了就换成主题的；设置里那两个开关照样管它们。
 *
 * 播放走 Web Audio：文件从 IndexedDB 读出来解码一次，按引用缓存，之后每次只是
 * 起一个 BufferSource，拖十下积木不会解码十次。主题应用时预先解码，第一声才不迟。
 * 同一个事件一秒最多十次，跟积木库自己的 SOUND_LIMIT 一个量级 —— 框选一片删掉，
 * 不该是一串爆竹。
 *
 * 挂钩的地方：积木库那几个走原型补丁（installThemeBlockSounds，装积木音效开关时
 * 一起装）；绿旗 / 停止 / 保存 / 切换角色在 vm/engine.ts 里直接调 playThemeSound；
 * 出错听 ui/toast 的 onToastShown。
 */

import {getSettings} from '@/settings';
import {onToastShown} from '@/ui/toast';
import {appliedTheme, onThemeApplied} from './apply';
import {assetBlob} from './assets';
import {SoundEvent, ThemeDoc, ThemeSound} from './model';
import {tm} from '@/i18n';

/** 面板上那一列：顺序、中文名、一句提示。键在 model.ts 的 SOUND_EVENTS 里。 */
export const SOUND_EVENT_ROWS: Array<{key: SoundEvent; label: string; hint: string}> = [
    {key: 'connect', label: tm('积木接上'), hint: tm('替换积木库自带的那一声')},
    {key: 'delete', label: tm('积木删除'), hint: tm('替换积木库自带的那一声')},
    {key: 'pickup', label: tm('拿起积木'), hint: tm('开始拖动')},
    {key: 'drop', label: tm('放下积木'), hint: tm('拖动结束；删除时不播放')},
    {key: 'greenFlag', label: tm('点击绿旗'), hint: ''},
    {key: 'stop', label: tm('点击停止'), hint: ''},
    {key: 'save', label: tm('保存作品'), hint: tm('保存到电脑')},
    {key: 'error', label: tm('出错提示'), hint: tm('右上角出现红色提示时')},
    {key: 'undo', label: tm('撤销'), hint: tm('工作区里的撤销')},
    {key: 'redo', label: tm('重做'), hint: tm('工作区里的重做')},
    {key: 'switchTarget', label: tm('切换角色'), hint: ''}
];

/** 同一个事件两次之间至少隔这么久。 */
const MIN_GAP_MS = 100;

let ctx: AudioContext | null = null;

const context = (): AudioContext | null => {
    if (ctx) {
        return ctx;
    }
    try {
        ctx = new AudioContext();
    } catch {
        return null;
    }
    return ctx;
};

/* 按引用缓存的解码结果；解码失败记成 null，别每次都重试。 */
const buffers = new Map<string, Promise<AudioBuffer | null>>();

const bufferFor = (src: string): Promise<AudioBuffer | null> => {
    const hit = buffers.get(src);
    if (hit) {
        return hit;
    }
    const c = context();
    if (!c) {
        return Promise.resolve(null);
    }
    const p = assetBlob(src)
        .then(blob => (blob ? blob.arrayBuffer() : null))
        .then(bytes => (bytes ? c.decodeAudioData(bytes) : null))
        .catch(() => null);
    buffers.set(src, p);
    return p;
};

const playBuffer = async (src: string, volume: number): Promise<void> => {
    const c = context();
    if (!c) {
        return;
    }
    if (c.state === 'suspended') {
        // 建在用户第一次点之前的上下文是挂起的；到这里已经是用户的动作了。
        void c.resume().catch(() => undefined);
    }
    const buffer = await bufferFor(src);
    if (!buffer) {
        return;
    }
    const gain = c.createGain();
    gain.gain.value = Math.min(1, Math.max(0, volume));
    const node = c.createBufferSource();
    node.buffer = buffer;
    node.connect(gain);
    gain.connect(c.destination);
    node.onended = () => {
        node.disconnect();
        gain.disconnect();
    };
    node.start();
};

/** 当前主题给这个事件配的声音；没有就 null。 */
export const themeSoundFor = (event: SoundEvent): ThemeSound | null => appliedTheme()?.sounds?.[event] ?? null;

/** 设置里的两个开关：关了的话主题配的那一段也不放（但也不落回积木库自带的）。 */
const allowedBySettings = (event: SoundEvent): boolean => {
    const s = getSettings();
    if (event === 'connect') {
        return s.blockConnectSound;
    }
    if (event === 'delete') {
        return s.blockDeleteSound;
    }
    return true;
};

const lastAt = new Map<SoundEvent, number>();

/**
 * 放主题给这个事件配的声音。
 *
 * 返回「主题管了这个事件」：有配声音就是 true，哪怕这一次因为设置关着或者太密
 * 没响 —— 调用方（积木库的补丁）据此决定要不要放它自带的那一声。
 */
export const playThemeSound = (event: SoundEvent): boolean => {
    const sound = themeSoundFor(event);
    if (!sound) {
        return false;
    }
    // 明确静音：压掉自定义和内置默认音效（#740）
    if (sound.muted) {
        return true;
    }
    // 未上传自定义音频（仅调节默认音效音量）：交给积木库自带音频按 sound.volume 播放
    if (!sound.src) {
        return false;
    }
    if (!allowedBySettings(event)) {
        return true;
    }
    const now = performance.now();
    if (now - (lastAt.get(event) ?? 0) < MIN_GAP_MS) {
        return true;
    }
    lastAt.set(event, now);
    void playBuffer(sound.src, sound.volume ?? 1);
    return true;
};

/** 面板上的试听：不看设置、不限频。 */
export const previewThemeSound = (sound: ThemeSound): Promise<void> => (
    sound.src ? playBuffer(sound.src, sound.volume ?? 1) : Promise.resolve()
);

/** 主题应用了：把它的声音先解码好，不再用的丢掉。 */
const preload = (doc: ThemeDoc): void => {
    const keep = new Set<string>();
    for (const sound of Object.values(doc.sounds ?? {})) {
        if (sound?.src) {
            keep.add(sound.src);
            void bufferFor(sound.src);
        }
    }
    for (const src of [...buffers.keys()]) {
        if (!keep.has(src)) {
            buffers.delete(src);
        }
    }
};

/** 改过某一段声音（换了文件）之后叫一声，让下次播放重新解码。 */
export const forgetThemeSound = (src: string): void => {
    buffers.delete(src);
};

let installed = false;

const install = (): void => {
    if (installed) {
        return;
    }
    installed = true;
    onThemeApplied(preload);
    const now = appliedTheme();
    if (now) {
        preload(now);
    }
    onToastShown(kind => {
        if (kind === 'error') {
            playThemeSound('error');
        }
    });
};

install();

/* --- 积木库 -------------------------------------------------------------- */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
const blockly = (): Any => (window as unknown as {Blockly?: Any}).Blockly;

let blocklyPatched = false;

/**
 * 把主题音效挂到积木库上。原型补丁，装一次管所有工作区，之后新建的也在内。
 *
 * - `WorkspaceAudio.play('click' | 'delete')`：主题配了接上 / 删除就换成主题的，
 *   没配就原样（积木库自带的 wav，设置里的开关它自己认）。
 * - `BlockDragger.startBlockDrag` / `endBlockDrag`：拿起 / 放下。落在垃圾桶上那一下
 *   只算删除，不再响放下。
 * - `Workspace.undo(redo)`：栈里有东西才响。
 *
 * 积木库还没加载时什么也不做；装积木音效开关那一刻（每个工作区注入时）会再来。
 */
export const installThemeBlockSounds = (): void => {
    const B = blockly();
    if (blocklyPatched || !B) {
        return;
    }
    const audio = B.WorkspaceAudio?.prototype;
    const dragger = B.BlockDragger?.prototype;
    const workspace = B.Workspace?.prototype;
    if (!audio || !dragger || !workspace) {
        return;
    }
    blocklyPatched = true;

    const origPlay = audio.play as (name: string, volume?: number) => void;
    audio.play = function (this: Any, name: string, volume?: number): void {
        const event: SoundEvent | null = name === 'click' ? 'connect' : name === 'delete' ? 'delete' : null;
        if (event && playThemeSound(event)) {
            return;
        }
        const defVol = event ? themeSoundFor(event)?.volume : undefined;
        const scaled = defVol !== undefined ? Math.min(1, Math.max(0, defVol * (volume ?? 1))) : volume;
        if (scaled === 0) {
            return;
        }
        origPlay.call(this, name, scaled);
    };

    const origStart = dragger.startBlockDrag as (...args: Any[]) => Any;
    dragger.startBlockDrag = function (this: Any, ...args: Any[]): Any {
        playThemeSound('pickup');
        return origStart.apply(this, args);
    };
    const origEnd = dragger.endBlockDrag as (...args: Any[]) => Any;
    dragger.endBlockDrag = function (this: Any, ...args: Any[]): Any {
        // 先记下来：原方法跑完这个标记还在，但删除的那一声由它自己放，这里不再叠一声放下。
        const deleting = !!this.wouldDeleteBlock_;
        const out = origEnd.apply(this, args);
        if (!deleting) {
            playThemeSound('drop');
        }
        return out;
    };

    const origUndo = workspace.undo as (redo?: boolean) => void;
    workspace.undo = function (this: Any, redo?: boolean): void {
        const stack = redo ? this.redoStack_ : this.undoStack_;
        const had = Array.isArray(stack) && stack.length > 0;
        origUndo.call(this, redo);
        if (had) {
            playThemeSound(redo ? 'redo' : 'undo');
        }
    };
};
