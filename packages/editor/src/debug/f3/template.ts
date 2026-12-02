/**
 * 行模板：`生命 {生命} / {生命上限}    状态 {状态}`。
 *
 * 两个以上的空格把一行分成几项（像 Minecraft 的 F3 那样一行装多项）；每一项里第一个 `{` 前面的字是
 * 标签（界面字体、灰），后面是数值：花括号里是数据，其余照写（淡一号）。
 */
import {t} from '@/i18n';
import {resolve, type Ctx, type Reader, type Reading, type ReadOpts, type Tone} from './sources';
import type {Row} from './layout';

/**
 * 模板里照写的字按当前语言翻：默认布局里的标签存的是中文原文（tm 标过），用户自己写的字 t() 找不到
 * 译文就原样返回。前后的空格留着。
 */
export const tr = (s: string): string => {
    const m = s.match(/^(\s*)([^]*?)(\s*)$/);
    return m ? m[1] + (m[2] ? t(m[2]) : '') + m[3] : s;
};

export interface Seg {
    text?: string;
    ref?: string;
    read?: Reader;
}

export interface Pair {
    label: string;
    segs: Seg[];
}

const parsePart = (part: string, refs: Record<string, string> | undefined): Pair => {
    const brace = part.indexOf('{');
    const label = (brace < 0 ? part : part.slice(0, brace)).trim();
    const segs: Seg[] = [];
    if (brace >= 0) {
        const rest = part.slice(brace);
        const re = /\{([^{}]+)\}/g;
        let last = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(rest))) {
            if (m.index > last) segs.push({text: rest.slice(last, m.index)});
            const name = m[1].trim();
            const ref = refs?.[name] ?? name;
            segs.push({ref, read: resolve(ref)});
            last = m.index + m[0].length;
        }
        if (last < rest.length) segs.push({text: rest.slice(last)});
    }
    return {label, segs};
};

export const parseTemplate = (text: string, refs?: Record<string, string>): Pair[] =>
    text.split(/\s{2,}|\t/).map(s => s.trim()).filter(Boolean).map(p => parsePart(p, refs));

/** 只取引用（画曲线、判断条件用）。 */
export const refsIn = (text: string, refs?: Record<string, string>): string[] => {
    const out: string[] = [];
    for (const m of text.matchAll(/\{([^{}]+)\}/g)) {
        const name = m[1].trim();
        out.push(refs?.[name] ?? name);
    }
    return out;
};

export interface Evaluated {
    /** 每个引用一项，按出现的顺序 */
    vals: {text: string; unit: string}[];
    /** 整项写成一串（复制文本用） */
    text: string;
    tone: Tone;
    empty: boolean;
}

/** 算出一项此刻的样子：每个引用读出来的字和单位、整项的颜色。 */
export const evalPair = (pair: Pair, ctx: Ctx, opts: ReadOpts): Evaluated => {
    const vals: {text: string; unit: string}[] = [];
    let text = '';
    let tone: Tone = '';
    let empty = true;
    for (const seg of pair.segs) {
        if (seg.text !== undefined) {
            text += tr(seg.text);
            continue;
        }
        let r: Reading | null = null;
        try {
            r = seg.read ? seg.read(ctx, opts) : null;
        } catch {
            r = null;
        }
        const v = {text: r ? r.text : '–', unit: r?.unit ? ` ${r.unit}` : ''};
        vals.push(v);
        text += v.text + v.unit;
        if (r && r.text !== '' && r.text !== '–') empty = false;
        if (r?.tone && !tone) tone = r.tone;
    }
    return {vals, text, tone, empty};
};

export const evalText = (text: string, refs: Record<string, string> | undefined, ctx: Ctx, opts: ReadOpts = {}): string =>
    parseTemplate(text, refs).map(p => {
        const v = p.segs.length ? evalPair(p, ctx, opts).text : '';
        return p.label ? (v ? `${tr(p.label)} ${v}` : tr(p.label)) : v;
    }).join('  ');

/* ---- 变色条件：`{生命} <= 1` -------------------------------------------- */

const OPS: Record<string, (a: number, b: number) => boolean> = {
    '<=': (a, b) => a <= b, '≤': (a, b) => a <= b, '>=': (a, b) => a >= b, '≥': (a, b) => a >= b,
    '<': (a, b) => a < b, '>': (a, b) => a > b, '==': (a, b) => a === b, '=': (a, b) => a === b,
    '!=': (a, b) => a !== b, '≠': (a, b) => a !== b
};

const operand = (s: string, refs: Record<string, string> | undefined, ctx: Ctx, opts: ReadOpts): number | null => {
    const m = s.trim().match(/^\{([^{}]+)\}$/);
    if (m) {
        const name = m[1].trim();
        const r = resolve(refs?.[name] ?? name)(ctx, opts);
        const n = r?.num ?? (r ? Number(r.text) : NaN);
        return Number.isFinite(n) ? Number(n) : null;
    }
    const n = Number(s.trim());
    return Number.isFinite(n) ? n : null;
};

/** 条件成立就是这一行该变的颜色；不成立、写不对都是空。 */
export const evalWhen = (row: Row, ctx: Ctx): Tone => {
    if (!row.when || !row.tone) return '';
    const m = row.when.match(/^(.+?)\s*(<=|>=|!=|==|≤|≥|≠|<|>|=)\s*(.+)$/);
    if (!m) return '';
    const opts = {fmt: row.fmt, clone: row.clone};
    const a = operand(m[1], row.refs, ctx, opts);
    const b = operand(m[3], row.refs, ctx, opts);
    if (a === null || b === null) return '';
    return OPS[m[2]](a, b) ? row.tone : '';
};
