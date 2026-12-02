/*
 * WAV 编解码 —— sound2 的源数据就藏在这里（设计文档 D2）。
 *
 * VM 的资源模型只认音频字节：一首曲子渲染成 WAV 之后，谱子本身没有地方放。
 * 办法是 WAV 本来就是 RIFF chunk 容器，`fmt ` / `data` 之后可以追加任意多个
 * 私有 chunk，浏览器的 `decodeAudioData` 会把不认识的直接跳过。所以我们在后面
 * 挂三个自己的 chunk（内容是 gzip 过的 JSON）：
 *
 *   gsco  乐谱源
 *   gclp  波形的剪辑链 + 频谱操作表 + 效果链
 *   gins  音色定义（WavChunks 里的字段叫 ginst，见下面 IDS 的注释）
 *
 * 这么做的收益：sb3 打包只是原样搬字节、不重编码，源数据就跟着资源走 —— 拖到
 * 别的角色、导出再导入、发给同学，都还能改；别的 Scratch 编辑器打开它听到的是
 * 正常的声音，只是不能编辑，优雅降级。
 *
 * 压缩用浏览器原生的 `CompressionStream`（契约第 0 节：不许加依赖），它是异步的，
 * 所以带 chunk 的编码只能是 async。同步的 `encodeWav` 保留下来给不带 chunk 的
 * 调用方 —— `src/sound/audio.ts` 和 `RecordModal` 都依赖它是同步的。
 */

import type {Clip, Instrument, Score, WavChunks} from '../model/types';

/**
 * chunk id 在 RIFF 里**恰好是四个字节**，所以 `ginst` 这个名字进不去文件。
 *
 * 字段名（对外的 WavChunks）保持设计文档里的 `ginst`，文件里写的是 `gins`，
 * 换算只发生在这一张表上。别在别处硬写这四个字母。
 */
const IDS = {
    gsco: 'gsco',
    gclp: 'gclp',
    ginst: 'gins'
} as const;

/** 一个待写入的私有 chunk：id 四字节，body 是压好的字节。 */
interface Extra {
    id: string;
    body: Uint8Array;
}

/** scan 找到的原始 chunk 体，还没解压。 */
interface Found {
    gsco?: Uint8Array;
    gclp?: Uint8Array;
    ginst?: Uint8Array;
}

/* ======================================================================
 * gzip 与 JSON
 * ==================================================================== */

/**
 * 把一段字节推过一个压缩/解压流。
 *
 * 写和读必须交错着来：先 `await` 写完再读，输入稍大一点就会卡在背压上死锁 ——
 * 转换流的写端要等读端把数据取走才放行。所以写是一条不等的 Promise，读完之后
 * 再回头 await 它（这样它出错也有人接）。
 */
const pump = async (
    input: Uint8Array,
    stream: CompressionStream | DecompressionStream
): Promise<Uint8Array> => {
    const writer = stream.writable.getWriter();
    const written = (async (): Promise<void> => {
        // lib.dom 把 write 的参数收窄成"背后必须是 ArrayBuffer"的视图，把
        // SharedArrayBuffer 排除在外；运行时两种都能写，这里只是把类型对上。
        await writer.write(input as unknown as BufferSource);
        await writer.close();
    })();
    const reader = stream.readable.getReader();
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
        const {done, value} = await reader.read();
        if (done) {
            break;
        }
        const part = value as Uint8Array;
        parts.push(part);
        total += part.length;
    }
    await written;
    const out = new Uint8Array(total);
    let at = 0;
    for (const part of parts) {
        out.set(part, at);
        at += part.length;
    }
    return out;
};

/** Float32Array 在 JSON 里的标记键。 */
const F32 = '$f32';

/**
 * JSON 化时把 Float32Array 换成带标记的数组。
 *
 * 套索区域的 `polygon` 和笔刷的 `points` 都是 Float32Array，直接 stringify 会
 * 变成 `{"0":1,"1":2,...}` 这种对象，读回来就不是类型数组了 —— 频谱操作表存进去
 * 再读出来必须还能用。
 */
const replacer = (_key: string, value: unknown): unknown =>
    (value instanceof Float32Array ? {[F32]: Array.from(value)} : value);

/** replacer 的反面。 */
const reviver = (_key: string, value: unknown): unknown => {
    if (value && typeof value === 'object') {
        const tagged = (value as Record<string, unknown>)[F32];
        if (Array.isArray(tagged)) {
            return new Float32Array(tagged as number[]);
        }
    }
    return value;
};

const pack = async (value: unknown): Promise<Uint8Array> =>
    pump(new TextEncoder().encode(JSON.stringify(value, replacer)), new CompressionStream('gzip'));

/**
 * 解开一个 chunk。坏了就返回 null，而不是让整个文件读不出来 —— 别的编辑器可能
 * 把字节截断过，一个 chunk 报废不该连累另外两个。
 */
const unpack = async <T>(body: Uint8Array): Promise<T | null> => {
    try {
        const raw = await pump(body, new DecompressionStream('gzip'));
        return JSON.parse(new TextDecoder().decode(raw), reviver) as T;
    } catch {
        return null;
    }
};

/* ======================================================================
 * 读
 * ==================================================================== */

const asBytes = (bytes: ArrayBuffer | Uint8Array): Uint8Array =>
    (bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes));

const ascii = (bytes: Uint8Array, at: number, length: number): string => {
    let s = '';
    for (let i = 0; i < length; i++) {
        s += String.fromCharCode(bytes[at + i]);
    }
    return s;
};

/**
 * 走一遍 chunk 表，把我们自己那几个的字节位置挑出来。
 *
 * 三种情况都得活着回来：普通 WAV（没有我们的 chunk）、chunk 顺序任意、根本不是
 * WAV（比如 MP3 资源）。所以任何看不懂的地方都是 `return`/`break`，不抛错。
 */
const scan = (bytes: Uint8Array): Found => {
    const found: Found = {};
    if (bytes.length < 12 || ascii(bytes, 0, 4) !== 'RIFF' || ascii(bytes, 8, 4) !== 'WAVE') {
        return found;
    }
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let at = 12;
    while (at + 8 <= bytes.length) {
        const id = ascii(bytes, at, 4);
        const size = view.getUint32(at + 4, true);
        const body = at + 8;
        // 长度字段撑出文件外：文件被截断，或者写它的人填了流式占位值。停下，
        // 已经找到的照样有效。
        if (size > bytes.length - body) {
            break;
        }
        if (id === IDS.gsco) {
            found.gsco = bytes.subarray(body, body + size);
        } else if (id === IDS.gclp) {
            found.gclp = bytes.subarray(body, body + size);
        } else if (id === IDS.ginst) {
            found.ginst = bytes.subarray(body, body + size);
        }
        // 奇数长度后面跟一个填充字节（RIFF 规范），不跳过的话后面全部错位。
        at = body + size + (size & 1);
    }
    return found;
};

/**
 * 有没有 sound2 的私有 chunk。
 *
 * 只扫 chunk 头，不解压 —— 声音列表要给每个资源标个图标（采样 / 乐曲 / 音色），
 * 那是几十次调用，不该为此 gzip 解几十次。
 */
export const hasChunks = (bytes: ArrayBuffer | Uint8Array): boolean => {
    const found = scan(asBytes(bytes));
    return Boolean(found.gsco ?? found.gclp ?? found.ginst);
};

/**
 * 读出藏在 WAV 里的源数据。
 *
 * 传什么都安全：普通 WAV、MP3、空字节、乱码，一律返回 `{}`，不抛错。单个 chunk
 * 解不开时只丢那一个。
 *
 * **和契约第 3 节的签名不同：这里是 async**，因为解压是 `DecompressionStream`，
 * 没有同步的办法（且不许加依赖）。
 */
export const readChunks = async (bytes: ArrayBuffer | Uint8Array): Promise<WavChunks> => {
    const found = scan(asBytes(bytes));
    const out: WavChunks = {};
    if (found.gsco) {
        const score = await unpack<Score>(found.gsco);
        if (score) {
            out.gsco = score;
        }
    }
    if (found.gclp) {
        const clips = await unpack<NonNullable<WavChunks['gclp']>>(found.gclp);
        if (clips) {
            out.gclp = clips;
        }
    }
    if (found.ginst) {
        const instrument = await unpack<Instrument>(found.ginst);
        if (instrument) {
            out.ginst = instrument;
        }
    }
    return out;
};

/* ======================================================================
 * 写
 * ==================================================================== */

/**
 * 剪辑链里不能带采样。
 *
 * `Clip.source` 是每声道一条 Float32Array，几 MB —— 它是**音频本身**，已经在
 * `data` chunk 里了，再序列化一遍既荒唐又会把文件撑爆。类型上 `WavChunks.gclp`
 * 已经 Omit 掉了，但调用方常常是把手里的真 Clip 直接塞进来，所以这里再删一次。
 */
const stripSources = (
    gclp: NonNullable<WavChunks['gclp']>
): NonNullable<WavChunks['gclp']> => ({
    ...gclp,
    clips: gclp.clips.map(clip => {
        const rest: Record<string, unknown> = {...clip};
        delete rest.source;
        return rest as unknown as Omit<Clip, 'source'>;
    })
});

/**
 * 拼出完整的字节：RIFF 头 + fmt + data + 我们的 chunk。
 *
 * 16-bit PCM，和 `src/sound/audio.ts` 里那份逐字节一致 —— VM 只认这个格式。
 */
const build = (buffer: AudioBuffer, extras: Extra[]): Uint8Array => {
    const channels = buffer.numberOfChannels;
    const frames = buffer.length;
    const dataSize = frames * channels * 2;
    let extraSize = 0;
    for (const extra of extras) {
        // 8 是 chunk 头；奇数长度要补一个填充字节，且它算进 RIFF 总长。
        extraSize += 8 + extra.body.length + (extra.body.length & 1);
    }
    // 44 = 12（RIFF 头）+ 24（fmt chunk）+ 8（data chunk 头）
    const total = 44 + dataSize + extraSize;
    const bytes = new ArrayBuffer(total);
    const view = new DataView(bytes);
    const out = new Uint8Array(bytes);
    const text = (offset: number, s: string): void => {
        for (let i = 0; i < s.length; i++) {
            view.setUint8(offset + i, s.charCodeAt(i));
        }
    };

    text(0, 'RIFF');
    // 总长减去 'RIFF' 和它自己这 8 个字节。私有 chunk 也算在内，不然读到 data
    // 就以为文件结束了。
    view.setUint32(4, total - 8, true);
    text(8, 'WAVE');
    text(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, buffer.sampleRate, true);
    view.setUint32(28, buffer.sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    text(36, 'data');
    view.setUint32(40, dataSize, true);

    const data: Float32Array[] = [];
    for (let c = 0; c < channels; c++) {
        data.push(buffer.getChannelData(c));
    }
    let at = 44;
    for (let i = 0; i < frames; i++) {
        for (let c = 0; c < channels; c++) {
            // 夹住：效果链会把样本推出满幅，不夹会绕回去变成爆音。
            const sample = Math.max(-1, Math.min(1, data[c][i]));
            view.setInt16(at, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
            at += 2;
        }
    }

    for (const extra of extras) {
        text(at, extra.id);
        view.setUint32(at + 4, extra.body.length, true);
        out.set(extra.body, at + 8);
        at += 8 + extra.body.length;
        if (extra.body.length & 1) {
            // 填充字节。ArrayBuffer 出生就是 0，只用往后挪。
            at += 1;
        }
    }
    return out;
};

/**
 * 编成 16-bit PCM WAV，不带私有 chunk。
 *
 * 保持同步是有意的：录音、导出这些现成的调用方都当它是同步的。要把乐谱/剪辑链
 * 一起写进去，用 `encodeWavAsync`。
 */
export const encodeWav = (buffer: AudioBuffer): Uint8Array => build(buffer, []);

/**
 * 编成 WAV，并把 sound2 的源数据挂在后面。
 *
 * 异步是因为 gzip 只有流式 API。`chunks` 省略或者三个字段都没有时，结果和
 * `encodeWav` 逐字节相同。`gclp.clips[].source` 会被剔除。
 */
export const encodeWavAsync = async (
    buffer: AudioBuffer,
    chunks?: WavChunks
): Promise<Uint8Array> => {
    const extras: Extra[] = [];
    if (chunks?.gsco) {
        extras.push({id: IDS.gsco, body: await pack(chunks.gsco)});
    }
    if (chunks?.gclp) {
        extras.push({id: IDS.gclp, body: await pack(stripSources(chunks.gclp))});
    }
    if (chunks?.ginst) {
        extras.push({id: IDS.ginst, body: await pack(chunks.ginst)});
    }
    return build(buffer, extras);
};
