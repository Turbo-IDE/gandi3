/*
 * music 积木 → 乐谱（设计文档 §7.6 最后一行、§10.2 的反向路径）。
 *
 * 和 io/blocksOut.ts 合起来是一个闭环：选中一堆「播放音符」积木 → 转成乐谱 →
 * 在卷帘上改 → 再生成回积木。孩子已经写好的曲子不用重敲一遍，这是这条路的
 * 全部意义。
 *
 * 三个前提决定了这份代码的形状：
 *
 * 1. **时间靠累加**。music 的积木都是"演奏 N 拍"，一条接一条串行走，没有绝对
 *    时刻这回事。所以播放头从 0 开始，播放音符、播放鼓声、休止都往前推。
 *
 * 2. **只认字面量**。参数槽里插了变量或者 `(x) + (1)`，那条积木的值要跑起来
 *    才知道；猜一个值会得到一份"看起来对、听起来不对"的乐谱，不如跳过并说明。
 *
 * 3. **用户的角色里全是别的积木**。移动、造型、广播……认不出的一律跳过，
 *    按类型合并计数报一条，不是每块报一条 —— 报一百条等于没报。
 *
 * XML 这里自己扫，不用 `DOMParser`：一来这样在 Worker 和测试脚本里都能跑（
 * DOMParser 只有主线程有），二来我们只认 Blockly 自己序列化出来的那种规整
 * XML，一个几十行的扫描器足够，还省掉了"浏览器把 HTML 实体解释成别的东西"
 * 这类惊喜。
 */

import {beatsToBar} from '../model/time';
import {defaultTrackEffects, newRegion} from '../model/score';
import type {Beats, Instrument, Note, Score, TempoChange, Track} from '../model/types';
import {t as i18nT} from '@/i18n';

/** 循环展开的上限。再多就不是"一首曲子"而是"一段程序"了，展开只会卡死界面。 */
const MAX_REPEAT = 64;

/** 循环套循环的深度上限。 */
const MAX_DEPTH = 8;

/** 音符总数上限，防止 64 层嵌套循环把内存吃光。 */
const MAX_NOTES = 20000;

/** 积木上没有力度这一栏，读回来的音符统一给一个中等力度。 */
const DEFAULT_VELOCITY = 100;

/** Scratch 的默认演奏速度就是 60，不是 120。 */
const DEFAULT_BPM = 60;

/* ======================================================================
 * 一个够用的 XML 扫描器
 * ==================================================================== */

interface XNode {
    tag: string;
    attrs: Record<string, string>;
    children: XNode[];
    /** 只有 `<field>` 这类叶子用得上。 */
    text: string;
}

const ENTITIES: Record<string, string> = {
    amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '
};

const decode = (s: string): string => s.replace(/&([a-zA-Z#0-9]+);/g, (all, code: string) => {
    if (code.charAt(0) === '#') {
        const hex = code.charAt(1) === 'x' || code.charAt(1) === 'X';
        const n = parseInt(hex ? code.slice(2) : code.slice(1), hex ? 16 : 10);
        return Number.isFinite(n) ? String.fromCodePoint(n) : all;
    }
    return ENTITIES[code] ?? all;
});

/** 空白：不写 [ tab 换行 ] 那种转义，直接按码位判，省得被工具链改写。 */
const isSpace = (ch: string): boolean => ch <= ' ';

/**
 * 扫成一棵树。
 *
 * 容错优先：碰上读不懂的东西就跳过它继续往下扫，绝不抛错 —— 上游传进来的
 * 可能是用户从别处粘的一段 XML。
 */
const parseXml = (xml: string): XNode => {
    const root: XNode = {tag: '#root', attrs: {}, children: [], text: ''};
    const stack: XNode[] = [root];
    let at = 0;
    while (at < xml.length) {
        const lt = xml.indexOf('<', at);
        if (lt < 0) {
            break;
        }
        if (lt > at) {
            const chunk = xml.slice(at, lt);
            if (chunk.trim()) {
                stack[stack.length - 1].text += decode(chunk);
            }
        }
        if (xml.startsWith('<!--', lt)) {
            const end = xml.indexOf('-->', lt);
            at = end < 0 ? xml.length : end + 3;
            continue;
        }
        if (xml.startsWith('<?', lt) || xml.startsWith('<!', lt)) {
            const end = xml.indexOf('>', lt);
            at = end < 0 ? xml.length : end + 1;
            continue;
        }
        if (xml.startsWith('</', lt)) {
            const end = xml.indexOf('>', lt);
            if (stack.length > 1) {
                stack.pop();
            }
            at = end < 0 ? xml.length : end + 1;
            continue;
        }

        // 开标签。扫到收尾的 '>'，引号里的 '>' 不算（mutation 的属性里有 JSON）。
        let i = lt + 1;
        let quote = '';
        while (i < xml.length) {
            const ch = xml.charAt(i);
            if (quote) {
                if (ch === quote) {
                    quote = '';
                }
            } else if (ch === '"' || ch === "'") {
                quote = ch;
            } else if (ch === '>') {
                break;
            }
            i++;
        }
        const raw = xml.slice(lt + 1, i);
        const selfClose = raw.endsWith('/');
        const body = selfClose ? raw.slice(0, -1) : raw;

        let p = 0;
        while (p < body.length && !isSpace(body.charAt(p))) {
            p++;
        }
        const node: XNode = {tag: body.slice(0, p), attrs: {}, children: [], text: ''};
        while (p < body.length) {
            while (p < body.length && isSpace(body.charAt(p))) {
                p++;
            }
            const nameFrom = p;
            while (p < body.length && !isSpace(body.charAt(p)) && body.charAt(p) !== '=') {
                p++;
            }
            const name = body.slice(nameFrom, p);
            if (!name) {
                break;
            }
            while (p < body.length && isSpace(body.charAt(p))) {
                p++;
            }
            if (body.charAt(p) !== '=') {
                node.attrs[name] = '';
                continue;
            }
            p++;
            while (p < body.length && isSpace(body.charAt(p))) {
                p++;
            }
            const q = body.charAt(p);
            if (q === '"' || q === "'") {
                const end = body.indexOf(q, p + 1);
                node.attrs[name] = decode(body.slice(p + 1, end < 0 ? body.length : end));
                p = end < 0 ? body.length : end + 1;
            } else {
                const from = p;
                while (p < body.length && !isSpace(body.charAt(p))) {
                    p++;
                }
                node.attrs[name] = decode(body.slice(from, p));
            }
        }

        stack[stack.length - 1].children.push(node);
        if (!selfClose) {
            stack.push(node);
        }
        at = i < xml.length ? i + 1 : xml.length;
    }
    return root;
};

/* ======================================================================
 * 取积木上的东西
 * ==================================================================== */

const childByTag = (node: XNode, tag: string): XNode | null =>
    node.children.find(c => c.tag === tag) ?? null;

const childByName = (node: XNode, tag: string, name: string): XNode | null =>
    node.children.find(c => c.tag === tag && c.attrs.name === name) ?? null;

/** 一摞积木的下一块。 */
const nextOf = (block: XNode): XNode | null => {
    const next = childByTag(block, 'next');
    return next ? childByTag(next, 'block') : null;
};

/** 语句槽里的第一块积木（`<shadow>` 不算，那是自定义积木的原型）。 */
const substackOf = (block: XNode, name: string): XNode | null => {
    const slot = childByName(block, 'statement', name);
    return slot ? childByTag(slot, 'block') : null;
};

/**
 * 读一个参数槽里的**字面量**。
 *
 * 槽里插了真积木（变量、运算、报告器）就返回 null —— 那个值要运行时才知道。
 * 影子积木里的字段名各不相同（math_number 是 NUM、note 是 NOTE、菜单是菜单名），
 * 所以不认字段名，直接取影子里的第一个 `<field>`。
 */
const literal = (block: XNode, name: string): number | null => {
    const slot = childByName(block, 'value', name);
    if (slot) {
        if (childByTag(slot, 'block')) {
            return null;   // 槽被别的积木占了
        }
        const shadow = childByTag(slot, 'shadow');
        const field = shadow ? childByTag(shadow, 'field') : null;
        if (!field) {
            return null;
        }
        const n = Number(field.text.trim());
        return Number.isFinite(n) ? n : null;
    }
    // 不接受报告器的菜单是直接挂在积木上的 `<field>`。
    const field = childByName(block, 'field', name);
    if (!field) {
        return null;
    }
    const n = Number(field.text.trim());
    return Number.isFinite(n) ? n : null;
};

/* ======================================================================
 * 走一摞积木
 * ==================================================================== */

let seq = 0;
const noteId = (): string => `b${(seq += 1).toString(36)}`;

/** 一段脚本走下来的账。 */
interface Ctx {
    /** 旋律音符。 */
    notes: Note[];
    /** 鼓声。和旋律共用一条播放头，最后各自成一轨。 */
    drums: Note[];
    cursor: Beats;
    /** 第一次「设定乐器」说了什么，0 起算。 */
    instrument: number | null;
    /** 中途又换了乐器 —— 我们一轨只有一个乐器，得说一声。 */
    instrumentChanged: boolean;
    /** 全曲共用的变速点，脚本之间会合并。 */
    tempo: {beat: Beats; bpm: number}[];
    /** 认不出的积木，按类型计数。 */
    unknown: Map<string, number>;
    /** 参数不是字面量而被跳过的积木数。 */
    dynamic: number;
    /** 循环相关的说明，去重后再报。 */
    overflow: boolean;
    loops: Set<string>;
}

/** 把拍数收进 VM 认的范围（`BEAT_RANGE` 是 0~100）。 */
const clampBeats = (beats: number): Beats => Math.min(100, Math.max(0, beats));

const handle = (block: XNode, ctx: Ctx, depth: number): void => {
    const type = block.attrs.type ?? '';
    switch (type) {
    case 'music_playNoteForBeats': {
        const pitch = literal(block, 'NOTE');
        const beats = literal(block, 'BEATS');
        if (pitch === null || beats === null) {
            ctx.dynamic++;
            return;
        }
        const length = clampBeats(beats);
        if (ctx.notes.length + ctx.drums.length >= MAX_NOTES) {
            ctx.overflow = true;
            return;
        }
        if (length > 0) {
            ctx.notes.push({
                id: noteId(),
                start: ctx.cursor,
                length,
                pitch: Math.min(130, Math.max(0, Math.round(pitch))),
                velocity: DEFAULT_VELOCITY
            });
        }
        ctx.cursor += length;
        return;
    }
    case 'music_playDrumForBeats': {
        const drum = literal(block, 'DRUM');
        const beats = literal(block, 'BEATS');
        if (drum === null || beats === null) {
            ctx.dynamic++;
            return;
        }
        const length = clampBeats(beats);
        if (ctx.notes.length + ctx.drums.length >= MAX_NOTES) {
            ctx.overflow = true;
            return;
        }
        if (length > 0) {
            ctx.drums.push({
                id: noteId(),
                start: ctx.cursor,
                length,
                // 积木上的鼓号和模型里的一样是 1~18，VM 超出范围是绕回来的。
                pitch: (((Math.round(drum) - 1) % 18) + 18) % 18 + 1,
                velocity: DEFAULT_VELOCITY
            });
        }
        ctx.cursor += length;
        return;
    }
    case 'music_restForBeats': {
        const beats = literal(block, 'BEATS');
        if (beats === null) {
            ctx.dynamic++;
            return;
        }
        ctx.cursor += clampBeats(beats);
        return;
    }
    case 'music_setInstrument': {
        const value = literal(block, 'INSTRUMENT');
        if (value === null) {
            ctx.dynamic++;
            return;
        }
        // 积木上是 1~21，模型里是 0~20；VM 对超范围的是绕回来的。
        const index = (((Math.round(value) - 1) % 21) + 21) % 21;
        if (ctx.instrument === null) {
            ctx.instrument = index;
        } else if (ctx.instrument !== index) {
            ctx.instrumentChanged = true;
        }
        return;
    }
    case 'music_setTempo': {
        const bpm = literal(block, 'TEMPO');
        if (bpm === null) {
            ctx.dynamic++;
            return;
        }
        // VM 的 TEMPO_RANGE。
        ctx.tempo.push({beat: ctx.cursor, bpm: Math.min(500, Math.max(20, Math.round(bpm)))});
        return;
    }
    case 'control_repeat': {
        const times = literal(block, 'TIMES');
        const body = substackOf(block, 'SUBSTACK');
        if (times === null) {
            ctx.loops.add('次数不是写死的数字的「重复执行」没有展开。');
            return;
        }
        if (depth >= MAX_DEPTH) {
            ctx.loops.add(`循环套得太深（超过 ${MAX_DEPTH} 层），里面的没有展开。`);
            return;
        }
        const n = Math.round(times);
        if (n > MAX_REPEAT) {
            ctx.loops.add(
                `有「重复执行 ${n} 次」超过了 ${MAX_REPEAT} 次的展开上限，这一段没有展开。`
            );
            return;
        }
        for (let i = 0; i < n && !ctx.overflow; i++) {
            walk(body, ctx, depth + 1);
        }
        return;
    }
    case 'control_forever':
        ctx.loops.add('「重复执行」（无限循环）没法展开成有头有尾的乐谱，跳过了。');
        return;
    case 'control_repeat_until':
    case 'control_while':
        ctx.loops.add('带条件的循环要跑起来才知道循环几次，跳过了。');
        return;
    default:
        ctx.unknown.set(type, (ctx.unknown.get(type) ?? 0) + 1);
    }
};

/** 从 block 开始沿着 next 一路走到底。 */
const walk = (block: XNode | null, ctx: Ctx, depth: number): void => {
    let node = block;
    let guard = 0;
    while (node && guard++ < 100000) {
        handle(node, ctx, depth);
        node = nextOf(node);
    }
};

/* ======================================================================
 * 入口
 * ==================================================================== */

/** 自定义积木的名字。`%s` `%b` `%n` 是参数占位符，显示时要去掉。 */
const procName = (definition: XNode): string | null => {
    const slot = childByName(definition, 'statement', 'custom_block');
    const proto = slot ? (childByTag(slot, 'shadow') ?? childByTag(slot, 'block')) : null;
    const mutation = proto ? childByTag(proto, 'mutation') : null;
    const code = mutation?.attrs.proccode;
    if (!code) {
        return null;
    }
    const name = code.replace(/%[sbn]/g, '').replace(/ +/g, ' ').trim();
    // 我们自己生成的名字是"播放 xxx"，认出来就把前缀摘掉，来回一趟不会越滚越长。
    return name.startsWith('播放 ') ? name.slice(3).trim() || name : name;
};

/** 顶层的帽子积木本身不发声，从它下面开始走。 */
const isHat = (type: string): boolean =>
    type.startsWith('event_when') || type === 'control_start_as_clone' ||
    type === 'procedures_definition';

/**
 * 把一堆积木的 XML 读成乐谱。
 *
 * 吃的是 `Blockly.Xml.domToText(Blockly.Xml.workspaceToDom(ws))` 那种整页 XML，
 * 也吃单独一棵 `procedures_definition` 子树 —— 顶层有几摞就看几摞。
 *
 * **一个自定义积木 = 一条轨道**，轨道名取自定义积木的名字（我们自己生成的
 * "播放 xxx" 会把前缀摘掉）。挂在「当绿旗被点击」这类帽子下面的、或者散着的
 * 一摞，也各算一轨，名字给"脚本 1、脚本 2"。同一摞里既有音符又有鼓声时会拆成
 * 两轨（旋律一轨、鼓一轨），因为一条 Track 只能有一个乐器。
 *
 * 时间是**累加**出来的：播放音符 / 播放鼓声 / 休止都把播放头往前推，这正是
 * music 积木的语义。参数不是写死的数字（插了变量或者运算）就跳过那一条并计数；
 * `重复执行 n 次` 会展开（上限 64 次、8 层）；无限循环和带条件的循环
 * 跳过；认不出的积木按类型合并报一条。**任何情况下都不抛错**。
 *
 * 读不回来的东西：力度（积木上没有，统一给 100）、拍号（一律 4/4）、调号、
 * 摇摆、声像音量。这些都会在 warnings 里说明。
 *
 * @param xml 积木的 XML 文本。
 * @returns `score` 至少是一份合法的空乐谱；`warnings` 是给用户看的中文。
 */
export const blocksToScore = (xml: string): {score: Score; warnings: string[]} => {
    const warnings: string[] = [];
    const root = parseXml(xml);

    // 顶层可能直接是一串 <block>，也可能裹在 <xml> 里。
    const tops: XNode[] = [];
    for (const node of root.children) {
        if (node.tag === 'block') {
            tops.push(node);
        } else if (node.tag === 'xml') {
            for (const inner of node.children) {
                if (inner.tag === 'block') {
                    tops.push(inner);
                }
            }
        }
    }

    const tempo: {beat: Beats; bpm: number}[] = [];
    const unknown = new Map<string, number>();
    const loops = new Set<string>();
    const tracks: Track[] = [];
    let dynamic = 0;
    let scripts = 0;
    let instrumentChanged = false;
    let full = false;

    for (const top of tops) {
        const type = top.attrs.type ?? '';
        const ctx: Ctx = {
            notes: [], drums: [], cursor: 0, instrument: null, instrumentChanged: false,
            tempo, unknown, dynamic: 0, overflow: false, loops
        };
        walk(isHat(type) ? nextOf(top) : top, ctx, 0);
        dynamic += ctx.dynamic;
        instrumentChanged = instrumentChanged || ctx.instrumentChanged;
        full = full || ctx.overflow;
        if (!ctx.notes.length && !ctx.drums.length) {
            continue;   // 一摞普通脚本，跟音乐没关系
        }

        scripts++;
        const named = type === 'procedures_definition' ? procName(top) : null;
        const name = named ?? i18nT('脚本 {scripts}', {scripts});
        if (ctx.notes.length) {
            const instrument: Instrument = {type: 'builtin', index: ctx.instrument ?? 0};
            tracks.push(makeTrack(`s${tracks.length}`, name, instrument, ctx.notes, tracks.length));
        }
        if (ctx.drums.length) {
            tracks.push(makeTrack(
                `s${tracks.length}`,
                ctx.notes.length ? i18nT('{name} · 鼓', {name}) : name,
                {type: 'drums'}, ctx.drums, tracks.length
            ));
        }
    }

    // 变速点是全曲共用的：几摞脚本在同一拍设了同一个速度，只留一条。
    tempo.sort((a, b) => a.beat - b.beat);
    const meter = [{bar: 0, num: 4, den: 4}];
    const tempoMap: TempoChange[] = [];
    for (const t of tempo) {
        const bar = beatsToBar(meter, t.beat).bar;
        if (tempoMap.length && tempoMap[tempoMap.length - 1].bar === bar) {
            tempoMap[tempoMap.length - 1] = {bar, bpm: t.bpm};
        } else {
            tempoMap.push({bar, bpm: t.bpm});
        }
    }
    const bpm = tempoMap.length && tempoMap[0].bar === 0 ? tempoMap[0].bpm : DEFAULT_BPM;

    if (!tracks.length) {
        warnings.push(i18nT('积木中未找到「播放音符」或「播放鼓声」，无可转换为乐谱的内容。'));
    } else {
        warnings.push(
            i18nT('积木不含「力度」信息，读回的音符统一设为中等力度；拍号按 4/4 处理') +
            i18nT('（积木中无此信息），如需调整请在乐谱中修改。')
        );
    }
    if (dynamic > 0) {
        warnings.push(
            i18nT('有 {dynamic} 块积木的参数不是固定数值（含变量或运算），已跳过。', {dynamic}) +
            i18nT('这些值需在运行时才能确定，估算会导致乐谱不准确。')
        );
    }
    for (const line of loops) {
        warnings.push(line);
    }
    if (instrumentChanged) {
        warnings.push(
            i18nT('有脚本在中途更换了乐器。一条轨道只能有一个乐器，现按第一次设定的乐器处理；') +
            i18nT('如需区分，请将其拆分为两个自定义积木后重新转换。')
        );
    }
    if (tempoMap.length > 1) {
        warnings.push(i18nT('中途的「设定演奏速度」已转为变速点，位置对齐到小节。'));
    }
    if (full) {
        warnings.push(i18nT('音符数超过 {MAX_NOTES}，其后的音符未读取，可能是循环展开过多。', {MAX_NOTES}));
    }
    if (unknown.size) {
        const top = [...unknown.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
        const total = [...unknown.values()].reduce((s, n) => s + n, 0);
        warnings.push(
            i18nT('跳过了 {total} 块不是 music 的积木（{p}', {total, p: top.map(([t, n]) => `${t}×${n}`).join('、')}) +
            `${unknown.size > top.length ? i18nT(' 等') : ''}）。`
        );
    }

    return {
        score: {
            bpm,
            tempoMap: tempoMap.length > 1 ? tempoMap : [],
            meter,
            key: [{bar: 0, tonic: 0, mode: 'major'}],
            swing: 0,
            tracks,
            loop: null
        },
        warnings
    };
};

const makeTrack = (
    id: string, name: string, instrument: Instrument, notes: Note[], colour: number
): Track => ({
    id,
    name,
    instrument,
    /*
     * 积木是一条从头到尾的音符流，没有片段这个概念（ARRANGE-SPEC §1）。
     * 和导入 MIDI 同一个处理：整轨一个从 0 开始的片段，长度盖住最后一个音符。
     *
     * 不按乐句自动切分 —— 切错比不切更难收拾，用户在编曲台上自己拖开就行。
     */
    regions: [newRegion(
        0,
        Math.max(4, notes.reduce((end, n) => Math.max(end, n.start + n.length), 0)),
        notes
    )],
    volume: 1,
    pan: 0,
    mute: false,
    solo: false,
    /* 和新建的轨道一样挂一点混响，理由见 model/score.ts 的 defaultTrackEffects。 */
    effects: defaultTrackEffects(),
    colour
});
