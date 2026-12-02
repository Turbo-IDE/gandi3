import {t} from '@/i18n';
/*
 * radix-2 迭代 FFT，外加 Hann 窗表。
 *
 * 这是整个频谱编辑器最底下的一块砖：stft.ts 靠它，spectral.ts 靠 stft.ts，
 * 频谱显示、降噪、修复、提取全都压在这条链上。所以这里只做一件事，做到快
 * 且不出错，别的什么都不管 —— 不认识采样率，不认识帧，不分配返回值。
 *
 * 为什么自己写而不引库（设计文档 §6.2）：整个 sound2 除 React 外零新增依赖，
 * 而 radix-2 就这么点东西，库带来的打包体积和维护面都不划算。
 *
 * 三张表按 size 缓存（位反转、旋转因子、Hann 窗）。一分钟单声道在 N=2048 下
 * 是五千多次 FFT，每次现算 2048 个 sin/cos 的话，三角函数本身就要花掉比蝶形
 * 还多的时间。size 只有四个合法取值，缓存永远不会长。
 */

/** 一个 size 对应的位反转表和旋转因子表。 */
interface Tables {
    /** rev[i] 是 i 的位反转，用来做码位倒置置换。 */
    rev: Uint32Array;
    /** cos(-2πk/n)，k 取 0..n/2-1。 */
    cos: Float64Array;
    /** sin(-2πk/n)，同上。 */
    sin: Float64Array;
}

/**
 * 旋转因子用 Float64 存而不是 Float32。
 *
 * 蝶形的中间运算在 JS 里本来就是双精度，只有写回 Float32Array 时才截断一次；
 * 表若也存成 Float32，等于在每一级蝶形上多引入一次舍入，N=8192 有 13 级，
 * 误差会累到看得见。表很小（size 只有四档），多这点内存无所谓。
 */
const tableCache = new Map<number, Tables>();

const hannCache = new Map<number, Float32Array>();

const isPowerOfTwo = (n: number): boolean => n > 0 && (n & (n - 1)) === 0;

const tablesFor = (n: number): Tables => {
    const hit = tableCache.get(n);
    if (hit) {
        return hit;
    }

    const rev = new Uint32Array(n);
    // 逐位搬：rev[i] 由 rev[i >> 1] 右移一位再补上 i 的最低位得到，
    // 比对每个 i 单独循环 log2(n) 次快一截，也不用知道位宽。
    const shift = Math.log2(n) - 1;
    for (let i = 1; i < n; i++) {
        rev[i] = (rev[i >> 1] >>> 1) | ((i & 1) << shift);
    }

    const half = n >> 1;
    const cos = new Float64Array(half);
    const sin = new Float64Array(half);
    for (let k = 0; k < half; k++) {
        const angle = (-2 * Math.PI * k) / n;
        cos[k] = Math.cos(angle);
        sin[k] = Math.sin(angle);
    }

    const made: Tables = {rev, cos, sin};
    tableCache.set(n, made);
    return made;
};

/**
 * 原地正向 FFT。
 *
 * @param re 实部，长度必须是 2 的幂；就地被结果覆盖。
 * @param im 虚部，长度必须和 re 一样；纯实数输入就传一条全零的。
 * @throws 长度不是 2 的幂，或者两条数组不等长。
 *
 * 不做任何缩放 —— 正变换不除 N，除 N 在 {@link ifft} 里。所以 |X[k]| 的量级
 * 跟 N 成正比，画频谱要转 dB 的人记得自己归一化。
 */
export const fft = (re: Float32Array, im: Float32Array): void => {
    const n = re.length;
    if (n !== im.length) {
        throw new Error(t('fft: 实部虚部长度不一致（{n} vs {length}）', {n, length: im.length}));
    }
    if (!isPowerOfTwo(n)) {
        throw new Error(t('fft: 长度必须是 2 的幂，收到 {n}', {n}));
    }
    if (n === 1) {
        return;
    }

    const {rev, cos, sin} = tablesFor(n);

    // 码位倒置置换。只在 i < rev[i] 时交换，否则会换回去。
    for (let i = 0; i < n; i++) {
        const j = rev[i];
        if (i < j) {
            const tr = re[i];
            re[i] = re[j];
            re[j] = tr;
            const ti = im[i];
            im[i] = im[j];
            im[j] = ti;
        }
    }

    // 自底向上的蝶形。len 是当前这一级的子变换长度。
    for (let len = 2; len <= n; len <<= 1) {
        const halfLen = len >> 1;
        // 这一级要的旋转因子是全表里每隔 step 取一个，所以一张表够所有级用。
        const step = n / len;
        for (let base = 0; base < n; base += len) {
            for (let j = 0, k = 0; j < halfLen; j++, k += step) {
                const wr = cos[k];
                const wi = sin[k];
                const a = base + j;
                const b = a + halfLen;
                const br = re[b];
                const bi = im[b];
                const tr = (br * wr) - (bi * wi);
                const ti = (br * wi) + (bi * wr);
                re[b] = re[a] - tr;
                im[b] = im[a] - ti;
                re[a] += tr;
                im[a] += ti;
            }
        }
    }
};

/**
 * 原地逆向 FFT，含 1/N 缩放。
 *
 * @param re 实部，长度必须是 2 的幂；就地被结果覆盖。
 * @param im 虚部，同上。实信号的逆变换做完之后 im 会是数值噪声量级的零。
 * @throws 同 {@link fft}。
 *
 * 走的是共轭技巧：conj → 正变换 → conj → 除以 N。少写一份蝶形，也就少一处
 * 可能和正变换走散的代码。
 */
export const ifft = (re: Float32Array, im: Float32Array): void => {
    const n = re.length;
    if (n !== im.length) {
        throw new Error(t('ifft: 实部虚部长度不一致（{n} vs {length}）', {n, length: im.length}));
    }

    for (let i = 0; i < n; i++) {
        im[i] = -im[i];
    }

    fft(re, im);

    const scale = 1 / n;
    for (let i = 0; i < n; i++) {
        re[i] *= scale;
        im[i] *= -scale;
    }
};

/**
 * Hann 窗，`w[n] = 0.5 * (1 - cos(2πn/N))`。
 *
 * @param size 窗长，必须是 2 的幂。
 * @returns 长度为 size 的窗，**共享的缓存实例，调用方不许改**。
 * @throws size 不是 2 的幂。
 *
 * 分母用 N 不用 N-1（周期版而不是对称版）：只有周期版才满足
 * `Σ w²(n - mN/4) = 1.5` 这个常数条件，而 WOLA 的整个重建精度就压在这上面
 * （设计文档 §6.2）。差一个样本，边缘就会出现周期性的幅度起伏。
 */
export const hann = (size: number): Float32Array => {
    if (!isPowerOfTwo(size)) {
        throw new Error(t('hann: 窗长必须是 2 的幂，收到 {size}', {size}));
    }
    const hit = hannCache.get(size);
    if (hit) {
        return hit;
    }
    const w = new Float32Array(size);
    for (let i = 0; i < size; i++) {
        w[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / size));
    }
    hannCache.set(size, w);
    return w;
};
