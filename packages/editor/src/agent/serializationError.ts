/**
 * 后台舞台装载作品时，scratch-parser 的校验失败会带着几十条 JSON Schema 原文，位置只有 dataPath 里的积木 id
 * （`.targets[1].blocks["id"].inputs["COLOR"][2]`）。AI 和人都没法从中看出是哪个角色的哪一页。
 *
 * 这里把原文压成最多 5 条，每条用积木 id 回查宿主 VM（后台装的就是宿主这份作品），附上 {target, page, blockId, opcode}。
 */
import {FileError} from './virtualFiles';

type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any

export interface Sb3Problem {
    path: string;
    /** 积木位置才有；costumes / monitors 等非积木位置没有 */
    blockId?: string;
    /** dataPath 里积木（或非积木位置的分类）之后的那一段，如 inputs["COLOR"][2] */
    where: string;
    /** 非积木位置的分类：costumes / sounds / monitors / variables ... */
    kind?: string;
    /** dataPath 里的 targets[N] */
    targetIndex?: number;
    target?: string;
    page?: string;
    pageFileId?: string;
    opcode?: string;
}

export const MAX_SB3_PROBLEMS = 5;
const SB3_ERROR = /valid SB[23]|SB2 or SB3|Could not parse as a valid/i;
const BLOCKS_PREFIX = /^\.?targets\[(\d+)\]\.blocks\[(['"])/;
const TARGET_PREFIX = /^\.?targets\[(\d+)\]((?:\.[A-Za-z_]\w*|\[[^\]]*\])*)/;
// 旧的纯文本格式：`.targets[1].blocks["abc"].inputs["COLOR"][2]`，也认被 JSON 转义过的引号
const LEGACY_BLOCK_PATH = /\.?targets\[(\d+)\]\.blocks\[\\*["']([^"'\\\]]+)\\*["']\]((?:\[[^\]\s]*\]|\.[A-Za-z_][\w]*)*)/g;

const allTargets = (vm: Any): Any[] => {
    const targets: Any[] = [...(vm?.runtime?.targets ?? [])];
    for (const scene of vm?.getScenes?.() ?? []) {
        for (const info of scene.targets ?? []) {
            const target = vm.runtime.scenes?.getTargetInAnyScene?.(info.id);
            if (target && !targets.includes(target)) targets.push(target);
        }
    }
    return targets;
};

const locateBlock = (vm: Any, blockId: string): Pick<Sb3Problem, 'target' | 'page' | 'pageFileId' | 'opcode'> => {
    for (const target of allTargets(vm)) {
        const blocks = target?.blocks?._blocks ?? {};
        const block = blocks[blockId];
        if (!block) continue;
        let top = block;
        for (let hops = 0; top.parent && blocks[top.parent] && hops < 10000; hops++) top = blocks[top.parent];
        const files: Any[] = target.codeFiles?.files ?? [];
        const sorted = files.slice().sort((a, b) => a.order - b.order);
        const fileId: string | undefined = target.codeFiles?.assign?.[top.id] ?? sorted[0]?.id;
        const file = files.find(item => item.id === fileId);
        return {target: target.getName?.() ?? target.sprite?.name, page: file?.path || 'main',
            ...(file ? {pageFileId: `blocks:${target.id}:${file.id}`} : {}), opcode: block.opcode};
    }
    return {};
};

const knownBlock = (vm: Any, blockId: string): boolean =>
    allTargets(vm).some(target => Object.prototype.hasOwnProperty.call(target?.blocks?._blocks ?? {}, blockId));

/**
 * `rest` 是 `.blocks['` 之后的部分（id 之后跟 `']` 再跟余下路径）。不猜 id 的边界：
 * 每个「引号+]」的位置都是候选切点，取宿主 VM 里真有这个 id 的最长前缀；VM 里都没有才退回第一个后面跟着 . / [ / 结尾的切点。
 */
const splitBlockId = (rest: string, quote: string, vm: Any): {id: string; tail: string} | null => {
    const close = `${quote}]`;
    const cuts: number[] = [];
    for (let at = rest.indexOf(close); at >= 0; at = rest.indexOf(close, at + 1)) cuts.push(at);
    if (!cuts.length) return null;
    for (let i = cuts.length - 1; i >= 0; i--) {
        const id = rest.slice(0, cuts[i]);
        if (id && knownBlock(vm, id)) return {id, tail: rest.slice(cuts[i] + 2)};
    }
    const plain = cuts.find(at => /^(?:$|[.[])/.test(rest.slice(at + 2)));
    const at = plain ?? cuts[0];
    return rest.slice(0, at) ? {id: rest.slice(0, at), tail: rest.slice(at + 2)} : null;
};

/** 错误文本里的结构化部分：JSON.stringify({validationError, sb3Errors, sb2Errors}) 整串，或前面带了文字。 */
const parseStructured = (message: string): string[] | null => {
    const candidates = [message];
    const brace = message.indexOf('{');
    if (brace > 0) candidates.push(message.slice(brace));
    for (const text of candidates) {
        try {
            const value = JSON.parse(text);
            if (value && typeof value === 'object' && !Array.isArray(value) && (value.sb3Errors || value.sb2Errors)) {
                const list: Any[] = Array.isArray(value.sb3Errors) && value.sb3Errors.length ? value.sb3Errors : (value.sb2Errors ?? []);
                return list.map(item => item?.dataPath).filter((path): path is string => typeof path === 'string' && !!path);
            }
        } catch { /* 不是 JSON：走旧的文本格式 */ }
    }
    return null;
};

const guessTargetName = (vm: Any, index: number): string | undefined => {
    try {
        if (index === 0) return vm.runtime.getTargetForStage?.()?.getName?.();
        const originals = (vm.runtime.targets ?? []).filter((target: Any) => target.isOriginal)
            .sort((a: Any, b: Any) => (a.getLayerOrder?.() ?? 0) - (b.getLayerOrder?.() ?? 0));
        return originals[index]?.getName?.();
    } catch { return undefined; }
};

/** 从错误文本里挑出最多 max 条不同的位置并回查（按积木 id 去重，total 是不同位置数）；不是 SB3 校验错误则返回 null。 */
export const summarizeSb3Error = (message: string, vm: Any, max = MAX_SB3_PROBLEMS):
    {problems: Sb3Problem[]; total: number} | null => {
    if (!SB3_ERROR.test(message)) return null;
    const seen = new Map<string, Sb3Problem>();
    const paths = parseStructured(message);
    if (paths) {
        for (const path of paths) {
            const blocks = BLOCKS_PREFIX.exec(path);
            if (blocks) {
                const split = splitBlockId(path.slice(blocks[0].length), blocks[2], vm);
                if (!split || seen.has(`block:${split.id}`)) continue;
                seen.set(`block:${split.id}`, {path, blockId: split.id, where: split.tail, targetIndex: Number(blocks[1]),
                    ...locateBlock(vm, split.id)});
                continue;
            }
            const other = TARGET_PREFIX.exec(path);
            const kind = other ? /^\.([A-Za-z_]\w*)/.exec(other[2])?.[1] ?? 'target' : path.replace(/^\./, '').split(/[.[]/)[0] || 'project';
            const where = other ? other[2].replace(/^\.[A-Za-z_]\w*/, '') : path.replace(/^\.?[A-Za-z_]\w*/, '');
            const key = `other:${other?.[1] ?? '-'}:${kind}:${path}`;
            if (seen.has(key)) continue;
            const targetIndex = other ? Number(other[1]) : undefined;
            const target = targetIndex === undefined ? undefined : guessTargetName(vm, targetIndex);
            seen.set(key, {path, kind, where: where || path, ...(targetIndex === undefined ? {} : {targetIndex}),
                ...(target ? {target} : {})});
        }
    } else {
        for (const match of message.matchAll(LEGACY_BLOCK_PATH)) {
            const path = match[0].replace(/\\/g, '');
            if (seen.has(`block:${match[2]}`)) continue;
            seen.set(`block:${match[2]}`, {path, blockId: match[2], where: match[3].replace(/\\/g, ''),
                targetIndex: Number(match[1]), ...locateBlock(vm, match[2])});
        }
    }
    const all = [...seen.values()];
    return {problems: all.slice(0, max), total: all.length};
};

/** 把装载失败的原始错误换成带位置的短错误；认不出来就还给调用方原样抛。 */
export const describeSb3Error = (error: unknown, vm: Any): FileError | null => {
    const message = String((error as Any)?.message ?? error ?? '');
    const summary = summarizeSb3Error(message, vm);
    if (!summary || !summary.total) return null; // no block locations: keep the original error untouched
    const first = summary.problems[0];
    const where = first ? `${first.target ? `${first.target}/` : ''}${first.page ?? ''} ${first.opcode ?? first.kind ?? ''}`.trim() : '';
    return new FileError((error as Any)?.code ?? 'E_SB3_INVALID',
        `Project failed SB3 validation${summary.total ? ` at ${summary.total} location(s)` : ''}` +
        `${where ? `; first: ${where} (${first.blockId ? `block ${first.blockId}` : first.kind ?? first.path}${first.where ? ` ${first.where}` : ''})` : ''}. ` +
        'Open that block and fix the invalid field/input value; details lists up to 5 locations.',
        undefined, {problems: summary.problems, total: summary.total, truncated: summary.total > summary.problems.length,
            // 原文只留开头：完整的几十条 schema 错误没有额外信息
            originalStart: message.slice(0, 300)});
};
