import * as tp from 'tiny-pinyin';

/**
 * 把一段字拼成拼音，连同「拼音里第几个字母来自原文第几个字」的对照表。
 *
 * 搜「yidong」「yd」都要能命中「移动 10 步」，命中之后还要把「移动」两个字高亮 ——
 * 所以不只要拼音串，还要能从拼音里的位置找回原文的位置。汉字之外的字符原样放进
 * 拼音串（数字、英文、标点），这样「yidong10」这种混着打的也对得上。
 *
 * tiny-pinyin 靠浏览器的 Intl 排序表推字典，一个字一个音，不认多音字；积木上常见
 * 的那几个多音字（重复、角色、执行……）按词在下面 WORDS 里钉死，别的照字典。不支持
 * 的环境里退成原文小写，拼音搜不到但别的照旧。
 */

export interface Spelled {
    /** 一个字一节：汉字是它的拼音，别的字符是它自己（小写）。下标就是原文的下标。 */
    parts: string[];
    /** 每个字是不是汉字：拼音匹配只能从汉字起头。 */
    han: boolean[];
    /** 全拼，小写，不带分隔：'yidong10bu'。 */
    full: string;
    /** full 里每个字符来自原文的下标。 */
    fullMap: number[];
    /** 首字母：'yd10b'。 */
    initials: string;
    initialsMap: number[];
}

const supported = ((): boolean => {
    try {
        return tp.isSupported();
    } catch {
        return false;
    }
})();

const HAN = /[㐀-鿿]/;

/**
 * 按词钉死的读音：字典按字给音，这些词里的字会给错。
 *
 * 只收积木和编辑器里真会出现的：重复执行、角色、滑行、隐藏……。加词就加一行，
 * 音节数要和字数一样。
 */
const WORDS: Record<string, string[]> = {
    重复: ['chong', 'fu'],
    重新: ['chong', 'xin'],
    重置: ['chong', 'zhi'],
    重启: ['chong', 'qi'],
    重播: ['chong', 'bo'],
    角色: ['jue', 'se'],
    长度: ['chang', 'du'],
    反弹: ['fan', 'tan'],
    执行: ['zhi', 'xing'],
    滑行: ['hua', 'xing'],
    进行: ['jin', 'xing'],
    运行: ['yun', 'xing'],
    行为: ['xing', 'wei'],
    隐藏: ['yin', 'cang'],
    藏起: ['cang', 'qi'],
    参数: ['can', 'shu'],
    得分: ['de', 'fen'],
    得到: ['de', 'dao'],
    相差: ['xiang', 'cha'],
    切换: ['qie', 'huan'],
    还原: ['huan', 'yuan'],
    调整: ['tiao', 'zheng'],
    音调: ['yin', 'diao'],
    处理: ['chu', 'li'],
    朝向: ['chao', 'xiang'],
    转向: ['zhuan', 'xiang'],
    背景: ['bei', 'jing'],
    暂停: ['zan', 'ting'],
    发送: ['fa', 'song']
};

/** 按首字分好的词表，查起来一步到位。 */
const WORDS_BY_HEAD = ((): Map<string, Array<[string, string[]]>> => {
    const map = new Map<string, Array<[string, string[]]>>();
    for (const word of Object.keys(WORDS)) {
        const list = map.get(word[0]) ?? [];
        list.push([word, WORDS[word]]);
        map.set(word[0], list);
    }
    return map;
})();

const cache = new Map<string, Spelled>();

const plain = (text: string): Spelled => {
    const lower = text.toLowerCase();
    const map = Array.from({length: lower.length}, (_, i) => i);
    return {parts: lower.split(''), han: map.map(() => false), full: lower, fullMap: map, initials: lower, initialsMap: map.slice()};
};

/** 有没有汉字；没有的话拼音就是原文，不用查表。 */
export const hasHan = (text: string): boolean => HAN.test(text);

/** 每个字符一节：汉字是它的拼音，别的是它自己（小写）。 */
const syllables = (text: string): string[] => {
    const out: string[] = new Array(text.length);
    let tokens: Array<{type: number; source: string; target: string}> = [];
    try {
        tokens = tp.parse(text);
    } catch {
        tokens = [{type: 1, source: text, target: text}];
    }
    let at = 0;
    for (const token of tokens) {
        const source = token.source ?? '';
        if (token.type === 2 && token.target && source.length === 1) {
            out[at] = token.target.toLowerCase();
            at += 1;
            continue;
        }
        for (let k = 0; k < source.length; k++) {
            out[at + k] = source[k].toLowerCase();
        }
        at += source.length;
    }
    for (let i = 0; i < text.length; i++) {
        if (out[i] === undefined) {
            out[i] = text[i].toLowerCase();
        }
    }
    // 多音字按词改过来。
    for (let i = 0; i < text.length; i++) {
        const candidates = WORDS_BY_HEAD.get(text[i]);
        if (!candidates) {
            continue;
        }
        for (const [word, sounds] of candidates) {
            if (text.startsWith(word, i)) {
                for (let k = 0; k < word.length; k++) {
                    out[i + k] = sounds[k];
                }
                i += word.length - 1;
                break;
            }
        }
    }
    return out;
};

export const spell = (text: string): Spelled => {
    const hit = cache.get(text);
    if (hit) {
        return hit;
    }
    let out: Spelled;
    if (!supported || !hasHan(text)) {
        out = plain(text);
    } else {
        const parts = syllables(text);
        let full = '';
        let initials = '';
        const fullMap: number[] = [];
        const initialsMap: number[] = [];
        for (let i = 0; i < parts.length; i++) {
            const part = parts[i];
            for (let k = 0; k < part.length; k++) {
                full += part[k];
                fullMap.push(i);
            }
            if (part.length) {
                initials += part[0];
                initialsMap.push(i);
            }
        }
        out = {parts, han: text.split('').map(hasHan), full, fullMap, initials, initialsMap};
    }
    if (cache.size > 20000) {
        cache.clear();
    }
    cache.set(text, out);
    return out;
};

/** 拼音串里 [a, b) 那一段对应原文的哪一段。 */
export const spanOf = (map: number[], a: number, b: number): [number, number] => {
    const start = map[a] ?? 0;
    const end = (map[b - 1] ?? start) + 1;
    return [start, end];
};

/** 这个词是不是可能是拼音：只有英文字母和数字。 */
export const looksPinyin = (word: string): boolean => /^[a-z0-9]+$/i.test(word);
