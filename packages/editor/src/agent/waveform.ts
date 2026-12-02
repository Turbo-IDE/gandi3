/** 按图片列分桶，保留每桶的正负峰值；短片段也铺满请求的宽度。 */
export const waveformBins = (channel: Float32Array, start: number, end: number, width: number):
    Array<{min: number; max: number}> => {
    const per = (end - start) / width;
    return Array.from({length: width}, (_, x) => {
        const a = start + Math.floor(x * per);
        const b = Math.min(channel.length, end, Math.max(a + 1, start + Math.floor((x + 1) * per)));
        let min = 1, max = -1;
        for (let i = a; i < b; i++) {
            min = Math.min(min, channel[i]);
            max = Math.max(max, channel[i]);
        }
        return {min, max};
    });
};
