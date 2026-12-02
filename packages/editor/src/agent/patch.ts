/**
 * apply_patch 的补丁格式（和 Gandi 2 的 AI 助手同一种写法，AI 不用重学）：
 *
 *     *** Begin Patch
 *     *** Add File: /自动化/scripts/gen.js
 *     +async function main() {}
 *     *** Update File: /场景1/角色1/main.js
 *     @@ when.flagclicked(() => {
 *     -    motion.movesteps(10);
 *     +    motion.movesteps(20);
 *     *** Delete File: /代码/old.txt
 *     *** End Patch
 *
 * - Add File：后面每行以 `+` 开头（Gandi 2 的写法），或者整段原样（不带 `+`）。
 * - Update File：带 `@@` 的是片段替换（`-` 删、`+` 加、空格开头是上下文）；没有 `@@` 的是整篇替换。
 *   可以跟一行 `*** Move to: <新路径>`（目前只有能删能建的文件支持，其余报错）。
 * - Delete File：删文件。
 * 每个 Update / Delete 可以在同名参数 baseRevs 里给读到的版本号；不给就用补丁开始时读到的当前版本。
 */
import {FileError} from './virtualFiles';

export interface Hunk {
    /** `@@` 后面的定位文字（可以空） */
    anchor: string;
    lines: Array<{kind: ' ' | '-' | '+'; text: string}>;
}

export type PatchOp =
    | {op: 'add'; path: string; content: string}
    | {op: 'update'; path: string; moveTo?: string; replace?: string; hunks?: Hunk[]}
    | {op: 'delete'; path: string};

const HEADER = /^\*\*\* (Add File|Update File|Delete File|Move to): (.+)$/;

export const parsePatch = (text: string): PatchOp[] => {
    const lines = text.replace(/\r\n/g, '\n').split('\n');
    let at = 0;
    while (at < lines.length && !lines[at].trim()) at++;
    if (lines[at]?.trim() !== '*** Begin Patch') throw new FileError('E_PATCH', 'Patch must start with *** Begin Patch');
    at++;
    const ops: PatchOp[] = [];
    let ended = false;
    while (at < lines.length) {
        const line = lines[at];
        if (line.trim() === '*** End Patch') {
            ended = true;
            break;
        }
        const header = HEADER.exec(line);
        if (!header) {
            if (!line.trim()) { at++; continue; }
            throw new FileError('E_PATCH', `Line ${at + 1}: expected *** Add File / Update File / Delete File, got: ${line.slice(0, 80)}`);
        }
        const [, kind, rawPath] = header;
        const path = rawPath.trim();
        at++;
        // 本段的内容一直到下一个 *** 开头的行
        const body: string[] = [];
        while (at < lines.length && !/^\*\*\* (Add File|Update File|Delete File|End Patch)/.test(lines[at]) &&
            !(kind === 'Update File' && /^\*\*\* Move to: /.test(lines[at]) && body.length)) {
            body.push(lines[at]);
            at++;
        }
        if (kind === 'Move to') throw new FileError('E_PATCH', `*** Move to must follow *** Update File (${path})`);
        if (kind === 'Delete File') {
            if (body.some(item => item.trim())) throw new FileError('E_PATCH', `Delete File takes no content (${path})`);
            ops.push({op: 'delete', path});
            continue;
        }
        if (kind === 'Add File') {
            // 全部以 + 开头就去掉 +（Gandi 2 写法），否则整段原样
            const trimmed = trimTrailingEmpty(body);
            const plus = trimmed.length > 0 && trimmed.every(item => item.startsWith('+'));
            ops.push({op: 'add', path, content: (plus ? trimmed.map(item => item.slice(1)) : trimmed).join('\n') + '\n'});
            continue;
        }
        let moveTo: string | undefined;
        const rest = [...body];
        if (rest[0] && /^\*\*\* Move to: /.test(rest[0])) moveTo = rest.shift()!.slice('*** Move to: '.length).trim();
        // Move to 也可能被上面的循环留在下一行
        if (!moveTo && /^\*\*\* Move to: /.test(lines[at] ?? '')) {
            moveTo = lines[at].slice('*** Move to: '.length).trim();
            at++;
            while (at < lines.length && !/^\*\*\* (Add File|Update File|Delete File|End Patch)/.test(lines[at])) {
                rest.push(lines[at]);
                at++;
            }
        }
        if (rest.some(item => item.startsWith('@@'))) {
            ops.push({op: 'update', path, moveTo, hunks: parseHunks(rest, path)});
        } else {
            const trimmed = trimTrailingEmpty(rest);
            ops.push({op: 'update', path, moveTo, ...(trimmed.length || !moveTo ? {replace: trimmed.join('\n') + '\n'} : {})});
        }
    }
    if (!ended) throw new FileError('E_PATCH', 'Patch must end with *** End Patch');
    if (!ops.length) throw new FileError('E_PATCH', 'Patch has no file operations');
    return ops;
};

const trimTrailingEmpty = (lines: string[]): string[] => {
    const out = [...lines];
    while (out.length && !out[out.length - 1].trim()) out.pop();
    return out;
};

const parseHunks = (lines: string[], path: string): Hunk[] => {
    const hunks: Hunk[] = [];
    let current: Hunk | null = null;
    lines.forEach((line, index) => {
        if (line.startsWith('@@')) {
            current = {anchor: line.slice(2).trim(), lines: []};
            hunks.push(current);
            return;
        }
        if (!current) {
            if (!line.trim()) return;
            throw new FileError('E_PATCH', `${path}: content before the first @@ (line ${index + 1})`);
        }
        if (line === '') {
            current.lines.push({kind: ' ', text: ''});
            return;
        }
        const kind = line[0];
        if (kind !== ' ' && kind !== '-' && kind !== '+') {
            throw new FileError('E_PATCH', `${path}: hunk lines start with space, - or + (got: ${line.slice(0, 60)})`);
        }
        current.lines.push({kind, text: line.slice(1)});
    });
    return hunks;
};

/**
 * 把片段套到原文上。每个片段的「旧内容」（上下文 + 删掉的行）必须在原文里唯一出现
 * （从上一个片段之后、@@ 定位行之后开始找），否则报错，不猜位置。
 */
export const applyHunks = (source: string, hunks: Hunk[], path: string): string => {
    const lines = source.replace(/\r\n/g, '\n').split('\n');
    const trailing = lines.length > 1 && lines[lines.length - 1] === '';
    if (trailing) lines.pop();
    let cursor = 0;
    for (const hunk of hunks) {
        const old = hunk.lines.filter(line => line.kind !== '+').map(line => line.text);
        const replacement = hunk.lines.filter(line => line.kind !== '-').map(line => line.text);
        let from = cursor;
        if (hunk.anchor) {
            const anchorAt = lines.findIndex((line, index) => index >= cursor && line.includes(hunk.anchor));
            if (anchorAt < 0) throw new FileError('E_PATCH', `${path}: @@ anchor not found: ${hunk.anchor}`, path);
            // 定位行自己也可能是旧内容的第一行
            from = old.length && lines[anchorAt].trim() === old[0].trim() ? anchorAt : anchorAt + 1;
        }
        const matches = (start: number, loose: boolean): boolean => old.every((text, k) =>
            loose ? lines[start + k]?.trim() === text.trim() : lines[start + k] === text);
        const find = (loose: boolean): number[] => {
            const found: number[] = [];
            for (let start = from; start + old.length <= lines.length; start++) {
                if (matches(start, loose)) found.push(start);
            }
            return found;
        };
        if (!old.length) {
            // 纯插入：插在定位行之后（没有定位就插在末尾）
            const at = hunk.anchor ? from : lines.length;
            lines.splice(at, 0, ...replacement);
            cursor = at + replacement.length;
            continue;
        }
        let found = find(false);
        if (!found.length) found = find(true); // 缩进不一致时按去掉首尾空白比
        if (!found.length) {
            // 指出最接近的位置：整个文件里「从头开始连续对上最多行」的起点，以及第一处对不上的行
            let best = -1, bestRun = -1;
            for (let start = 0; start < lines.length; start++) {
                let run = 0;
                while (run < old.length && lines[start + run]?.trim() === old[run].trim()) run++;
                if (run > bestRun) { best = start; bestRun = run; }
            }
            const nearest = best < 0 || bestRun <= 0 ? '' : `\nClosest place: line ${best + 1} (${bestRun}/${old.length} lines match)` +
                (bestRun < old.length ? `; first difference at file line ${best + bestRun + 1}:\n  patch: ${old[bestRun].slice(0, 120)}\n  file : ${(lines[best + bestRun] ?? '(end of file)').slice(0, 120)}` : '') +
                (best < cursor ? '\nThat is before the previous hunk: hunks must be in file order' : '');
            throw new FileError('E_PATCH', `${path}: hunk does not match the file:\n${old.slice(0, 3).join('\n')}${nearest}`, path);
        }
        if (found.length > 1) {
            throw new FileError('E_PATCH', `${path}: hunk matches ${found.length} places; add context or an @@ anchor`, path);
        }
        lines.splice(found[0], old.length, ...replacement);
        cursor = found[0] + replacement.length;
    }
    return lines.join('\n') + (trailing ? '\n' : '');
};
