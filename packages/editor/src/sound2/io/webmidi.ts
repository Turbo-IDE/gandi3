/*
 * Web MIDI：把插在电脑上的 MIDI 键盘接进编谱器（设计文档 §7.6）。
 *
 * 这个模块的立场是**没有键盘才是常态**。浏览器不支持、用户拒绝授权、系统里
 * 一个设备都没有 —— 三种情况一律安静地返回空列表，绝不抛错。界面那边据此
 * 决定要不要显示"MIDI 输入"这一栏，用户不该因为没插琴看见一个红色报错。
 *
 * 只解析音符消息。弯音轮、踏板、触后我们的模型里都没有地方放，读进来也只能
 * 扔掉，不如不读。
 */

import type {Midi} from '../model/types';

/** note on / note off 的状态字节高四位。 */
const NOTE_ON = 0x90;
const NOTE_OFF = 0x80;

/**
 * 列出可用的 MIDI 输入设备。
 *
 * **任何情况下都不抛错**：浏览器没有 Web MIDI（Safari 长期没有）、用户拒了
 * 授权、页面不在安全上下文里，统统返回空数组。调用方只要判断 `length`。
 *
 * 注意这个调用会弹权限框，所以别在打开编辑器时就调 —— 等用户点开"MIDI 输入"
 * 那一栏再调。
 *
 * @returns 设备的 id 和名字；id 拿去给 `openInput` 用。
 */
export const listInputs = async (): Promise<{id: string; name: string}[]> => {
    const access = await requestAccess();
    if (!access) {
        return [];
    }
    const out: {id: string; name: string}[] = [];
    access.inputs.forEach(port => {
        out.push({id: port.id, name: port.name ?? port.id});
    });
    return out;
};

/**
 * 订阅一个 MIDI 输入设备的音符消息。
 *
 * **签名是同步的，但拿设备是异步的**（`requestMIDIAccess` 返回 Promise），所以
 * 这里立刻返回退订函数，订阅在后台接上。在接上之前就退订也是安全的：那时会
 * 记下"已经不要了"，接上之后马上断开。这样界面可以在 effect 里直接
 * `return openInput(...)`，不用管时序。
 *
 * `velocity` 是 MIDI 原样的 0~127（和 `Note.velocity` 同一套刻度）。velocity
 * 为 0 的 note on 按 MIDI 的老规矩当 note off 报上来 —— 大部分键盘松键发的
 * 就是它，不认这条会得到一串永远不松的音。
 *
 * @param id 从 `listInputs` 拿到的设备 id。
 * @param onNote 每来一个音符调一次；`on` 为假表示松键。
 * @returns 退订函数。重复调用无害。
 */
export const openInput = (
    id: string,
    onNote: (pitch: Midi, velocity: number, on: boolean) => void
): (() => void) => {
    let port: MIDIInput | null = null;
    let cancelled = false;

    const handler = (event: Event): void => {
        const data = (event as MIDIMessageEvent).data;
        // data 可能是 null（规范里是可空的），也可能是不带数据字节的实时消息。
        if (!data || data.length < 3) {
            return;
        }
        const kind = data[0] & 0xf0;
        if (kind !== NOTE_ON && kind !== NOTE_OFF) {
            return;
        }
        const pitch = data[1] & 0x7f;
        const velocity = data[2] & 0x7f;
        onNote(pitch, velocity, kind === NOTE_ON && velocity > 0);
    };

    void (async () => {
        const access = await requestAccess();
        if (!access || cancelled) {
            return;
        }
        port = access.inputs.get(id) ?? null;
        port?.addEventListener('midimessage', handler);
    })();

    return () => {
        cancelled = true;
        port?.removeEventListener('midimessage', handler);
        port = null;
    };
};

/**
 * 拿 MIDIAccess，拿不到就 null。
 *
 * 不缓存：用户可能在权限框上点了拒绝之后又去设置里放开，缓存一个 null 会让
 * 他必须刷新页面。重复调用只是再问一次浏览器，很便宜。
 */
const requestAccess = async (): Promise<MIDIAccess | null> => {
    if (typeof navigator === 'undefined' || typeof navigator.requestMIDIAccess !== 'function') {
        return null;
    }
    try {
        // sysex 一律不要：要了权限框会变成吓人的"允许发送和接收系统级消息"。
        return await navigator.requestMIDIAccess({sysex: false});
    } catch {
        return null;
    }
};
