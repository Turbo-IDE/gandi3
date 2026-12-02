/**
 * 按造型名认片段和外观组（设计稿 4.3、第 7 节）。纯函数，编辑器经 `runtime.animation.describe` 用同一份。
 *
 *  - 同一个文件夹里、名字以数字结尾的（`跑1 跑2 跑3`）是一个片段「跑」，按数字排；
 *  - 没有数字的单张（`站`、`跳`）是一帧的片段；
 *  - 外观组：物体下面第一级的几个文件夹里，有两个以上同名的片段对得上，这几个文件夹就是外观组
 *    （马里奥的 小 / 大 / 火），片段名不带外观前缀；
 *  - 外观组下面（或没有外观组时物体下面）再有子文件夹，这个子文件夹整个算一个片段，按造型顺序。
 */

const SEP = '//';
const NUMBERED = /^(.*?)[\s_-]*(\d+)$/;
/**
 * 默认名（新建角色的「造型1」、自动建的「造型」文件夹、导入的 costume1）认出来的片段叫「造型」，没有意思：
 * 不当片段。真要用这几张就自己建片段，或者把造型按动作改名。
 */
const GENERIC = /^(造型|背景|角色|costume|backdrop|sprite)$/i;
const meaningful = c => !GENERIC.test(String(c.name).trim());

/**
 * 一个容器里的造型认成片段。
 *
 * 直接放着的造型按名字认（数字结尾的归成一组）。子文件夹先往里认：里面认出两个以上的片段（`造型//站`、
 * `造型//跑1 跑2`，新建角色的造型都在自动建的「造型」文件夹里），就把这几个片段拿出来；只认出一个
 * （`走//走1 走2`）或者全是编号（`走//1 2 3`），整个文件夹算一个片段、用文件夹的名字。
 * @param {Array.<{rel: Array.<string>, full: string}>} items 造型：相对路径各段、全名。
 * @returns {Map<string, Array.<string>>} 片段名 → 帧（全名），保持第一次出现的先后。
 */
const clipsIn = items => {
    // 先按「直接放着的名字组 / 子文件夹」分好，记住第一次出现的先后
    const order = [];
    const groups = new Map();
    const take = (key, make) => {
        if (!groups.has(key)) {
            groups.set(key, make());
            order.push(key);
        }
        return groups.get(key);
    };
    for (const it of items) {
        if (it.rel.length > 1) {
            take(`d:${it.rel[0]}`, () => ({kind: 'dir', name: it.rel[0], items: []})).items.push({full: it.full, rel: it.rel.slice(1)});
            continue;
        }
        const leaf = it.rel[0];
        const m = NUMBERED.exec(leaf);
        const name = m && m[1] ? m[1] : leaf;
        take(`n:${name}`, () => ({kind: 'name', name, frames: []})).frames.push({n: m && m[1] ? Number(m[2]) : 0, full: it.full});
    }
    const result = new Map();
    const put = (name, list) => {
        if (!result.has(name)) result.set(name, list);
    };
    for (const key of order) {
        const g = groups.get(key);
        if (g.kind === 'name') {
            // 稳定排序：同号保持原顺序
            put(g.name, g.frames.map((x, i) => [x, i]).sort((a, b) => (a[0].n - b[0].n) || (a[1] - b[1])).map(([x]) => x.full));
            continue;
        }
        const inner = clipsIn(g.items);
        const onlyNumbers = g.items.every(x => x.rel.length === 1 && /^\d+$/.test(x.rel[0]));
        if (inner.size >= 2 && !onlyNumbers) {
            for (const [name, list] of inner) put(name, list);
        } else {
            // 一个文件夹一个片段：按名字里的编号排（全是编号的也是），没有编号的按造型顺序
            const frames = g.items.map((x, i) => {
                const m = NUMBERED.exec(x.rel[x.rel.length - 1]);
                return {n: m ? Number(m[2]) : 0, i, full: x.full, numbered: Boolean(m)};
            });
            const allNumbered = frames.every(f => f.numbered);
            const sorted = allNumbered ? frames.sort((a, b) => (a.n - b.n) || (a.i - b.i)) : frames;
            put(g.name, sorted.map(f => f.full));
        }
    }
    return result;
};

/**
 * @param {Array.<string>} frames 这个物体的造型全名，按顺序。
 * @param {string} objectPath 物体的文件夹路径（默认物体是 ''）。
 * @returns {{variants: Array.<string>, clips: Array.<{name: string, frames: Object.<string, Array.<string>>}>}}
 *   没有外观组时 variants 是 []，每个片段只有 '' 一组帧。
 */
const detectClips = (frames, objectPath) => {
    const prefix = objectPath ? objectPath.split(SEP).length : 0;
    const items = [];
    for (const full of frames) {
        const rel = String(full).split(SEP).slice(prefix);
        if (rel.length > 0 && rel[rel.length - 1] !== '') items.push({full, rel});
    }
    const byFolder = new Map();
    for (const it of items) {
        if (it.rel.length > 1) {
            if (!byFolder.has(it.rel[0])) byFolder.set(it.rel[0], []);
            byFolder.get(it.rel[0]).push({full: it.full, rel: it.rel.slice(1)});
        }
    }
    const perFolder = new Map();
    for (const [k, v] of byFolder) perFolder.set(k, clipsIn(v));
    const folders = [...perFolder.keys()];
    const shared = (a, b) => {
        let n = 0;
        for (const k of perFolder.get(a).keys()) if (perFolder.get(b).has(k)) n++;
        return n;
    };
    const variants = folders.length >= 2 ?
        folders.filter(f => folders.some(g => g !== f && shared(f, g) >= 2)) : [];

    if (variants.length >= 2) {
        const names = [];
        const clips = new Map();
        for (const v of variants) {
            for (const [name, list] of perFolder.get(v)) {
                if (!clips.has(name)) {
                    clips.set(name, {});
                    names.push(name);
                }
                clips.get(name)[v] = list;
            }
        }
        return {variants, clips: names.map(name => ({name, frames: clips.get(name)})).filter(meaningful)};
    }
    const all = clipsIn(items);
    return {variants: [], clips: [...all].map(([name, list]) => ({name, frames: {'': list}})).filter(meaningful)};
};

/**
 * 片段在某个外观组里的帧；这一组没有就回退到第一个有的组。
 * @param {{frames: object}} clip 片段
 * @param {string} variant 外观组（没有外观组是 ''）
 * @param {Array.<string>} variants 全部外观组
 * @returns {{frames: Array, fallback: ?string}} 帧，以及借用了哪一组（没借是 null）
 */
const framesFor = (clip, variant, variants) => {
    const own = clip && clip.frames && clip.frames[variant];
    if (own && own.length) return {frames: own, fallback: null};
    const order = variants && variants.length ? variants : [''];
    for (const v of order) {
        const list = clip && clip.frames && clip.frames[v];
        if (list && list.length) return {frames: list, fallback: v};
    }
    // 有外观组的物体里自己建的片段（从造型条存的、导入的）帧可能记在 '' 下：谁都能用
    const shared = clip && clip.frames && clip.frames[''];
    if (shared && shared.length) return {frames: shared, fallback: null};
    return {frames: [], fallback: null};
};

module.exports = {detectClips, framesFor};
