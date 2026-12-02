import {hasHan, looksPinyin, spell} from './pinyin';

/**
 * 一段字对一个查询算分。全局搜索和积木栏网格模式的搜索共用这一套，两边命中的
 * 口径一致：原文里有 > 拼音（整音节）> 拼音缩写（首字母、半个音节）> 汉字顺序模糊。
 *
 * 拼音按音节对：查询从某个字开始，每个字的拼音得被查询接着的那一段**从头**盖住
 * —— 整个盖住（yi）或只盖住开头（y、yi 的 y）都行，但不能跳字、不能从音节中间起。
 * 所以 yidong、yid、yd、ydong 都找得到「移动」，而「播放声音直到」这种字母顺序上
 * 碰巧含着 y-i-d-o-n-g 的不算。起头必须是汉字（原文里的字母数字不能充当拼音的头），
 * 字与字之间的空格和标点跳过去，yidong10 也对得上「移动 10 步」。
 *
 * 查询按空格拆成词，每个词都得在某个字段里命中，整条才算；主字段（积木上的字）
 * 走完整的一套并给出高亮区间，副字段（opcode、角色名）只看包含不包含，各有各的
 * 固定分。整个相等最值钱，开头命中其次，中间再次。
 */

export interface WordHit {
    score: number;
    /** 主字段里命中的区间 [起, 止)；模糊命中没有区间。 */
    range: [number, number] | null;
}

const ALNUM = /[a-z0-9]/;

interface Span {
    /** 命中到哪个字（不含）。 */
    end: number;
    /** 中间有没有只盖住一半的音节（最后一个不算，那是还没打完）。 */
    abbrev: boolean;
}

/**
 * 从第 i 个字起、查询从 pos 起，能不能把查询剩下的部分对到接下来的音节上。
 * 先试整个音节，再试短的前缀 —— 整音节的命中分高，先找到先用。
 */
const eat = (parts: string[], word: string, i: number, pos: number): Span | null => {
    if (pos === word.length) {
        return {end: i, abbrev: false};
    }
    if (i >= parts.length) {
        return null;
    }
    const s = parts[i];
    if (!s || !ALNUM.test(s[0])) {
        // 空格、标点：跳过去，不算字。
        return eat(parts, word, i + 1, pos);
    }
    const max = Math.min(s.length, word.length - pos);
    for (let k = max; k >= 1; k--) {
        if (word.startsWith(s.slice(0, k), pos)) {
            const rest = eat(parts, word, i + 1, pos + k);
            if (rest) {
                const partial = k < s.length && pos + k < word.length;
                return {end: rest.end, abbrev: rest.abbrev || partial};
            }
        }
    }
    return null;
};

/** 拼音对上了的话：从哪个字到哪个字，是不是缩写。 */
const pinyinHit = (text: string, word: string): {start: number; end: number; abbrev: boolean} | null => {
    const sp = spell(text);
    const parts = sp.parts;
    const head = word[0];
    for (let i = 0; i < parts.length; i++) {
        const s = parts[i];
        // 只从汉字起头：原文里恰好有个字母 s，再接一个「大」的 d，凑出 sd 不算拼音命中。
        if (!s || !sp.han[i] || s[0] !== head) {
            continue;
        }
        const got = eat(parts, word, i, 0);
        if (got) {
            return {start: i, end: got.end, abbrev: got.abbrev};
        }
    }
    return null;
};

const subsequence = (text: string, word: string): boolean => {
    let at = 0;
    for (const ch of word) {
        at = text.indexOf(ch, at);
        if (at === -1) {
            return false;
        }
        at += 1;
    }
    return true;
};

const firstAlnum = (text: string): number => {
    for (let i = 0; i < text.length; i++) {
        if (ALNUM.test(text[i].toLowerCase()) || hasHan(text[i])) {
            return i;
        }
    }
    return 0;
};

/** 一个词在主字段里怎么命中；命不中返回 null。 */
export const matchWord = (text: string, lower: string, word: string): WordHit | null => {
    const at = lower.indexOf(word);
    if (at !== -1) {
        return {score: lower === word ? 100 : at === 0 ? 72 : 52, range: [at, at + word.length]};
    }
    if (looksPinyin(word) && hasHan(text)) {
        const hit = pinyinHit(text, word);
        if (hit) {
            const head = hit.start === firstAlnum(text);
            const score = hit.abbrev ? (head ? 40 : 30) : (head ? 58 : 44);
            return {score, range: [hit.start, hit.end]};
        }
        return null;
    }
    // 汉字的顺序模糊：「移步」对「移动 10 步」。只对全是汉字的词，别的只会捞噪音。
    if (word.length >= 2 && !looksPinyin(word) && subsequence(lower, word)) {
        return {score: 8, range: null};
    }
    return null;
};

export interface Field {
    text: string;
    /** 在这个字段里包含就得这么多分。 */
    score: number;
}

export interface QueryHit {
    score: number;
    ranges: Array<[number, number]>;
}

/** 把查询拆成词：空格分开，小写，去空。 */
export const tokenize = (query: string): string[] =>
    query.trim().toLowerCase().split(/\s+/).filter(Boolean);

const merge = (ranges: Array<[number, number]>): Array<[number, number]> => {
    const sorted = ranges.slice().sort((a, b) => a[0] - b[0]);
    const out: Array<[number, number]> = [];
    for (const r of sorted) {
        const last = out[out.length - 1];
        if (last && r[0] <= last[1]) {
            last[1] = Math.max(last[1], r[1]);
        } else {
            out.push([r[0], r[1]]);
        }
    }
    return out;
};

/**
 * 整条查询对一条记录算分。
 *
 * @param words 拆好的词（tokenize）
 * @param text 主字段
 * @param extras 副字段，只看包含
 */
export const matchQuery = (words: string[], text: string, extras: Field[] = []): QueryHit | null => {
    if (words.length === 0) {
        return null;
    }
    const lower = text.toLowerCase();
    const lowers = extras.map(f => f.text.toLowerCase());
    let score = 0;
    const ranges: Array<[number, number]> = [];
    for (const word of words) {
        const main = matchWord(text, lower, word);
        if (main) {
            score += main.score;
            if (main.range) {
                ranges.push(main.range);
            }
            continue;
        }
        let got = 0;
        for (let i = 0; i < extras.length; i++) {
            if (lowers[i].includes(word)) {
                got = Math.max(got, extras[i].score);
            }
        }
        if (!got) {
            return null;
        }
        score += got;
    }
    return {score, ranges: merge(ranges)};
};
