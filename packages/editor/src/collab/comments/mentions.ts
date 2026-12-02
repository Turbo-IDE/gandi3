/** 输入框以范围记住提及身份，不能按名字全局替换：同名成员可以同时出现。 */
export interface MentionSpan {
    from: number;
    to: number;
    name: string;
    uid: string;
}

export const decodeMentions = (wire: string): {text: string; spans: MentionSpan[]} => {
    let text = '';
    let last = 0;
    const spans: MentionSpan[] = [];
    for (const m of wire.matchAll(/@\[([^\]]*)\]\(([^)\s]+)\)/g)) {
        text += wire.slice(last, m.index);
        const from = text.length;
        text += `@${m[1]}`;
        spans.push({from, to: text.length, name: m[1], uid: m[2]});
        last = m.index! + m[0].length;
    }
    return {text: text + wire.slice(last), spans};
};

/** 一次输入只保留未被改动的提及；被剪断或改名的退回普通文字。 */
export const shiftMentions = (before: string, after: string, spans: MentionSpan[]): MentionSpan[] => {
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    let end = before.length;
    let nextEnd = after.length;
    while (end > start && nextEnd > start && before[end - 1] === after[nextEnd - 1]) {
        end--;
        nextEnd--;
    }
    const delta = after.length - before.length;
    return spans.flatMap(s => {
        if (s.to <= start) return [s];
        if (s.from >= end) return [{...s, from: s.from + delta, to: s.to + delta}];
        return [];
    });
};

export const encodeMentions = (text: string, spans: MentionSpan[]): string => {
    let out = '';
    let last = 0;
    for (const s of [...spans].sort((a, b) => a.from - b.from)) {
        if (s.from < last || text.slice(s.from, s.to) !== `@${s.name}`) continue;
        out += text.slice(last, s.from) + `@[${s.name}](${s.uid})`;
        last = s.to;
    }
    return out + text.slice(last);
};
