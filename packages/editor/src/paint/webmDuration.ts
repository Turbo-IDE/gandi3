/** MediaRecorder omits Duration; repeated last images may be deduplicated by the encoder.
 * Add the intended timeline duration to Segment/Info so the last frame is held in players.
 * This changes metadata only, not frame pixels, timestamps, or fps.
 */
interface ElementHeader {
    id: number;
    start: number;
    sizeAt: number;
    sizeWidth: number;
    body: number;
    end: number;
    unknown: boolean;
}

const header = (bytes: Uint8Array, start: number, limit: number): ElementHeader => {
    let idWidth = 1;
    while (idWidth <= 4 && !(bytes[start] & (1 << (8 - idWidth)))) idWidth++;
    if (idWidth > 4) throw new Error('Invalid WebM element');
    let id = 0;
    for (let i = 0; i < idWidth; i++) id = id * 256 + bytes[start + i];
    const sizeAt = start + idWidth;
    let sizeWidth = 1;
    while (sizeWidth <= 8 && !(bytes[sizeAt] & (1 << (8 - sizeWidth)))) sizeWidth++;
    if (sizeWidth > 8 || sizeAt + sizeWidth > limit) throw new Error('Invalid WebM size');
    const mask = (1 << (8 - sizeWidth)) - 1;
    let size = bytes[sizeAt] & mask;
    let unknown = size === mask;
    for (let i = 1; i < sizeWidth; i++) {
        size = size * 256 + bytes[sizeAt + i];
        unknown = unknown && bytes[sizeAt + i] === 255;
    }
    const body = sizeAt + sizeWidth;
    const end = unknown ? limit : body + size;
    if (end > limit || end < body) throw new Error('Invalid WebM bounds');
    return {id, start, sizeAt, sizeWidth, body, end, unknown};
};

const writeSize = (bytes: Uint8Array, at: number, width: number, size: number): void => {
    if (!Number.isSafeInteger(size) || size >= 2 ** (7 * width) - 1) throw new Error('WebM size overflow');
    for (let i = width - 1; i >= 0; i--) {
        bytes[at + i] = size % 256;
        size = Math.floor(size / 256);
    }
    bytes[at] |= 1 << (8 - width);
};

export const withWebmDuration = async (blob: Blob, durationMs: number): Promise<Blob> => {
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let segment: ElementHeader | undefined;
    for (let at = 0; at < bytes.length;) {
        const item = header(bytes, at, bytes.length);
        if (item.id === 0x18538067) { segment = item; break; }
        at = item.end;
    }
    if (!segment) throw new Error('WebM Segment missing');
    let info: ElementHeader | undefined;
    for (let at = segment.body; at < segment.end;) {
        const item = header(bytes, at, segment.end);
        if (item.id === 0x1549a966) { info = item; break; }
        at = item.end;
    }
    if (!info || info.unknown) throw new Error('WebM Info missing');
    let scale = 1_000_000;
    let duration: ElementHeader | undefined;
    for (let at = info.body; at < info.end;) {
        const item = header(bytes, at, info.end);
        if (item.id === 0x2ad7b1) {
            scale = 0;
            for (let i = item.body; i < item.end; i++) scale = scale * 256 + bytes[i];
        }
        if (item.id === 0x4489) duration = item;
        at = item.end;
    }
    if (!Number.isFinite(scale) || !(scale > 0) || !Number.isFinite(durationMs) || !(durationMs > 0)) {
        throw new Error('Invalid WebM duration');
    }
    const entry = new Uint8Array(11);
    entry.set([0x44, 0x89, 0x88]);
    new DataView(entry.buffer).setFloat64(3, durationMs * 1_000_000 / scale);
    const start = duration?.start ?? info.end;
    const end = duration?.end ?? info.end;
    const delta = entry.length - (end - start);
    const out = new Uint8Array(bytes.length + delta);
    out.set(bytes.subarray(0, start));
    out.set(entry, start);
    out.set(bytes.subarray(end), start + entry.length);
    writeSize(out, info.sizeAt, info.sizeWidth, info.end - info.body + delta);
    if (!segment.unknown) writeSize(out, segment.sizeAt, segment.sizeWidth, segment.end - segment.body + delta);
    return new Blob([out], {type: 'video/webm'});
};
